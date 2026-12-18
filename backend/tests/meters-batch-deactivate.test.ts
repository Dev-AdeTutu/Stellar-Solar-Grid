/**
 * Issue #1330: POST /api/meters/batch-deactivate auto-splits >40 meter IDs
 * into sequential 40-ID `batch_deactivate_meters` transactions and
 * aggregates per-meter results with explicit partial failure.
 *
 * NOTE: like tests/meters-deactivate.test.ts this file sits outside the
 * vitest include pattern (tests/**/*.integration.test.ts). It also cannot
 * currently be collected at all: src/routes/meters.ts imports
 * ../lib/batteryStats.js and ../lib/edgeComputing.js, which do not exist
 * in the tree, and lib/stellar.ts imports a missing ./quantumCrypto.js
 * (all pre-existing). The chunking/aggregation logic itself is covered by
 * tests/batch-deactivate-chunking.integration.test.ts, which does run.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import * as StellarSdk from "@stellar/stellar-sdk";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `M${i}`);

// ── Route wiring ─────────────────────────────────────────────────────────────

// meters.ts imports StellarService/server from lib/stellar.js at module
// level; the route under test receives its stellar service by injection, so
// stub the module out (it also currently imports a missing
// ./quantumCrypto.js, which would fail collection for unrelated reasons).
vi.mock("../src/lib/stellar.js", () => ({
  StellarService: class {},
  server: {},
  stellarService: { invoke: vi.fn(), invokeWithResult: vi.fn(), query: vi.fn() },
}));

// Other meters.ts dependencies pull in better-sqlite3 / ioredis at module
// level; none of them are exercised by the batch-deactivate route, so stub
// them to keep this suite runnable without native bindings or services.
vi.mock("../src/lib/usageEvents.js", () => ({
  getUsageHistory: vi.fn(() => []),
  getTypicalWeeklyUsageStroops: vi.fn(() => 0),
  persistAndSubmitUsageEvent: vi.fn(),
  initUsageEventStore: vi.fn(),
}));
vi.mock("../src/lib/meterNotes.js", () => ({
  addMeterNote: vi.fn(),
  getLatestMeterNotes: vi.fn(() => []),
  getAllMeterNotes: vi.fn(() => []),
  deleteMeterNote: vi.fn(),
}));
vi.mock("../src/lib/redisCache.js", () => ({
  RedisCache: { getOrSet: vi.fn(), meterBalanceKey: (id: string) => id },
  CACHE_TTL: { METER_BALANCE: 1 },
}));
vi.mock("../src/lib/meterMetadataIndex.js", () => ({
  indexMeterLocation: vi.fn(),
  searchMetersByLocationIndex: vi.fn(() => []),
  extractLocation: vi.fn(() => null),
}));
vi.mock("../src/lib/tamperDetection.js", () => ({ getTamperHistory: vi.fn(() => []) }));
vi.mock("../src/lib/adminAuth.js", () => ({ adminAuth: (_req: any, _res: any, next: any) => next() }));
vi.mock("../src/middleware/adminAuth.js", () => ({
  requireAdminKey: (_req: any, _res: any, next: any) => next(),
}));

// meters.ts also imports lib/batteryStats.js and lib/edgeComputing.js,
// which do not exist in the tree (pre-existing); stub both.
vi.mock("../src/lib/batteryStats.js", () => ({ getBatteryStats: vi.fn(() => null) }));
vi.mock("../src/lib/edgeComputing.js", () => ({ getEdgeStatus: vi.fn(() => null) }));

const mockPublish = vi.fn();
vi.mock("../src/iot/mqttClient.js", () => ({
  getMqttClient: () => ({ publish: mockPublish }),
}));

import { createMeterRouter } from "../src/routes/meters.js";

function summaryScVal(chunk: string[]) {
  return StellarSdk.nativeToScVal({
    total: chunk.length,
    deactivated: chunk.length,
    skipped: 0,
    results: chunk.map((meter_id) => ({ meter_id, success: true, reason: "ok" })),
  });
}

describe("POST /api/meters/batch-deactivate (#1330)", () => {
  let jsonMock: any;
  let statusMock: any;
  let res: any;

  beforeEach(() => {
    vi.clearAllMocks();
    jsonMock = vi.fn().mockReturnValue({});
    statusMock = vi.fn().mockReturnValue({ json: jsonMock });
    res = { json: jsonMock, status: statusMock };
  });

  function handlerFor(stellar: any) {
    const router: any = createMeterRouter(stellar);
    const handler = router.stack.find(
      (layer: any) => layer.route?.path === "/batch-deactivate" && layer.route?.methods.post,
    )?.route?.stack.slice(-1)[0]?.handle;
    if (!handler) throw new Error("batch-deactivate handler not found");
    return handler;
  }

  it("auto-splits 85 IDs into 40/40/5 contract calls and aggregates", async () => {
    const invokeWithResult = vi.fn(async (_method: string, args: any[]) => {
      const chunk = StellarSdk.scValToNative(args[0]) as string[];
      return { hash: `hash-${chunk.length}`, returnValue: summaryScVal(chunk) };
    });
    const handler = handlerFor({ invokeWithResult, invoke: vi.fn(), query: vi.fn() });

    handler({ body: { meter_ids: ids(85) }, headers: {} }, res, () => {});
    await vi.waitFor(() => expect(jsonMock).toHaveBeenCalled());

    expect(invokeWithResult).toHaveBeenCalledTimes(3);
    expect(invokeWithResult.mock.calls.map((c: any[]) => c[0])).toEqual([
      "batch_deactivate_meters",
      "batch_deactivate_meters",
      "batch_deactivate_meters",
    ]);
    expect(
      invokeWithResult.mock.calls.map(
        (c: any[]) => (StellarSdk.scValToNative(c[1][0]) as string[]).length,
      ),
    ).toEqual([40, 40, 5]);

    expect(statusMock).toHaveBeenCalledWith(200);
    const body = jsonMock.mock.calls[0][0];
    expect(body).toMatchObject({
      total: 85,
      deactivated: 85,
      skipped: 0,
      failed: 0,
      partial_failure: false,
      chunk_size: 40,
    });
    expect(body.results).toHaveLength(85);
    expect(body.chunks).toHaveLength(3);
    // MQTT OFF published per deactivated meter, like the single route.
    expect(mockPublish).toHaveBeenCalledTimes(85);
  });

  it("returns 207 with explicit failed chunk on partial failure", async () => {
    let attempt = 0;
    const invokeWithResult = vi.fn(async (_method: string, args: any[]) => {
      attempt += 1;
      if (attempt === 1) throw new Error("simulation failed");
      const chunk = StellarSdk.scValToNative(args[0]) as string[];
      return { hash: "hash-ok", returnValue: summaryScVal(chunk) };
    });
    const handler = handlerFor({ invokeWithResult, invoke: vi.fn(), query: vi.fn() });

    handler({ body: { meter_ids: ids(41) }, headers: {} }, res, () => {});
    await vi.waitFor(() => expect(jsonMock).toHaveBeenCalled());

    expect(statusMock).toHaveBeenCalledWith(207);
    const body = jsonMock.mock.calls[0][0];
    expect(body).toMatchObject({ total: 41, deactivated: 1, failed: 40, partial_failure: true });
    expect(body.chunks[0]).toMatchObject({ status: "failed", error: "simulation failed" });
    expect(body.results[0].reason).toBe("chunk_failed: simulation failed");
  });
});
