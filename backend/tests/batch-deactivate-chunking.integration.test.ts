/**
 * Issue #1330: `batch_deactivate_meters` fails with resource exhaustion
 * above ~50 meters. The contract now caps one call at MAX_BATCH_SIZE (40)
 * and the backend auto-splits larger requests into sequential sub-batch
 * transactions, aggregating per-meter results with explicit partial
 * failure. These tests cover the chunking/aggregation helper, the request
 * schema. Route wiring is covered in tests/meters-batch-deactivate.test.ts
 * (kept beside the other meters route tests, outside the vitest include
 * pattern, because meters.ts currently imports modules that do not exist
 * in the tree — lib/batteryStats.js, lib/edgeComputing.js — so the router
 * cannot be collected until those land).
 */
import { describe, it, expect } from "vitest";

import {
  batchDeactivateMeters,
  chunkMeterIds,
  resolveMaxBatchSize,
  CONTRACT_MAX_BATCH_SIZE,
  type BatchDeactivateChunkSummary,
} from "../src/lib/batchDeactivate.js";
import { BatchDeactivateMetersSchema } from "../src/lib/validation.js";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `M${i}`);

/** Fake chunk invoker: every meter deactivated, hash per chunk. */
function okInvoker(calls: string[][]) {
  return async (chunk: string[]): Promise<BatchDeactivateChunkSummary> => {
    calls.push(chunk);
    return {
      hash: `hash-${calls.length}`,
      total: chunk.length,
      deactivated: chunk.length,
      skipped: 0,
      results: chunk.map((meter_id) => ({ meter_id, success: true, reason: "ok" })),
    };
  };
}

describe("chunkMeterIds (#1330)", () => {
  it("defaults to the contract cap of 40", () => {
    expect(CONTRACT_MAX_BATCH_SIZE).toBe(40);
    expect(chunkMeterIds(ids(95)).map((c) => c.length)).toEqual([40, 40, 15]);
  });

  it("keeps exactly-40 and smaller lists in a single chunk", () => {
    expect(chunkMeterIds(ids(40))).toHaveLength(1);
    expect(chunkMeterIds(ids(1))).toEqual([["M0"]]);
    expect(chunkMeterIds([])).toEqual([]);
  });

  it("preserves order and rejects a non-positive chunk size", () => {
    expect(chunkMeterIds(ids(5), 2)).toEqual([["M0", "M1"], ["M2", "M3"], ["M4"]]);
    expect(() => chunkMeterIds(ids(5), 0)).toThrow(/positive integer/);
  });

  it("clamps MAX_BATCH_SIZE env overrides to the contract cap", () => {
    expect(resolveMaxBatchSize(undefined)).toBe(40);
    expect(resolveMaxBatchSize("10")).toBe(10);
    expect(resolveMaxBatchSize("50")).toBe(40);
    expect(resolveMaxBatchSize("not-a-number")).toBe(40);
    expect(resolveMaxBatchSize("0")).toBe(40);
  });
});

describe("batchDeactivateMeters aggregation (#1330)", () => {
  it("splits >40 IDs into sequential 40-ID transactions and aggregates", async () => {
    const calls: string[][] = [];
    const aggregate = await batchDeactivateMeters(ids(95), okInvoker(calls));

    expect(calls.map((c) => c.length)).toEqual([40, 40, 15]);
    expect(aggregate.total).toBe(95);
    expect(aggregate.deactivated).toBe(95);
    expect(aggregate.skipped).toBe(0);
    expect(aggregate.failed).toBe(0);
    expect(aggregate.partial_failure).toBe(false);
    expect(aggregate.chunk_size).toBe(40);
    expect(aggregate.results).toHaveLength(95);
    expect(aggregate.results[94]).toEqual({ meter_id: "M94", success: true, reason: "ok" });
    expect(aggregate.chunks.map((c) => c.hash)).toEqual(["hash-1", "hash-2", "hash-3"]);
    expect(aggregate.chunks.every((c) => c.status === "submitted")).toBe(true);
  });

  it("aggregates contract skipped counts (inactive / not found)", async () => {
    const aggregate = await batchDeactivateMeters(["A", "B", "C"], async (chunk) => ({
      hash: "h",
      total: chunk.length,
      deactivated: 1,
      skipped: 2,
      results: [
        { meter_id: "A", success: true, reason: "ok" },
        { meter_id: "B", success: false, reason: "inactive" },
        { meter_id: "C", success: false, reason: "not_found" },
      ],
    }));
    expect(aggregate).toMatchObject({ total: 3, deactivated: 1, skipped: 2, failed: 0 });
  });

  it("reports partial failure explicitly and still submits later chunks", async () => {
    const calls: string[][] = [];
    let attempt = 0;
    const aggregate = await batchDeactivateMeters(ids(90), async (chunk) => {
      attempt += 1;
      calls.push(chunk);
      if (attempt === 2) throw new Error("tx timed out");
      return {
        hash: `hash-${attempt}`,
        total: chunk.length,
        deactivated: chunk.length,
        skipped: 0,
        results: chunk.map((meter_id) => ({ meter_id, success: true, reason: "ok" })),
      };
    });

    // All three chunks attempted despite the middle one failing.
    expect(calls.map((c) => c.length)).toEqual([40, 40, 10]);
    expect(aggregate.total).toBe(90);
    expect(aggregate.deactivated).toBe(50);
    expect(aggregate.failed).toBe(40);
    expect(aggregate.partial_failure).toBe(true);
    expect(aggregate.chunks[1]).toMatchObject({ status: "failed", failed: 40, error: "tx timed out" });
    expect(aggregate.results).toHaveLength(90);
    expect(aggregate.results[40]).toEqual({
      meter_id: "M40",
      success: false,
      reason: "chunk_failed: tx timed out",
    });
    expect(aggregate.results[89].success).toBe(true);
  });

  it("is not a partial failure when every chunk fails", async () => {
    const aggregate = await batchDeactivateMeters(ids(41), async () => {
      throw new Error("rpc down");
    });
    expect(aggregate.failed).toBe(41);
    expect(aggregate.deactivated).toBe(0);
    expect(aggregate.partial_failure).toBe(false);
    expect(aggregate.chunks.every((c) => c.status === "failed")).toBe(true);
  });
});

describe("BatchDeactivateMetersSchema (#1330)", () => {
  it("accepts more than 40 IDs (route chunks them) up to 1000", () => {
    expect(BatchDeactivateMetersSchema.safeParse({ meter_ids: ids(41) }).success).toBe(true);
    expect(BatchDeactivateMetersSchema.safeParse({ meter_ids: ids(1000) }).success).toBe(true);
    expect(BatchDeactivateMetersSchema.safeParse({ meter_ids: ids(1001) }).success).toBe(false);
    expect(BatchDeactivateMetersSchema.safeParse({ meter_ids: [] }).success).toBe(false);
  });
});
