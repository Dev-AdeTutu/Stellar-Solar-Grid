import { describe, it, expect, beforeEach, vi } from "vitest";
import * as StellarSdk from "@stellar/stellar-sdk";

vi.mock("../src/lib/stellar", () => ({
  StellarService: class {},
  server: {},
  stellarService: { invoke: vi.fn(), query: vi.fn() },
}));

const usage = vi.hoisted(() => ({ totalCost: "100000" }));
vi.mock("../src/lib/usageEvents", () => ({
  getUsageHistory: vi.fn(() => ({
    events: [{ cost: usage.totalCost }],
    page: 1,
    pageSize: 10_000,
    total: 1,
    hasMore: false,
  })),
  getTypicalWeeklyUsageStroops: vi.fn(() => 0),
  persistAndSubmitUsageEvent: vi.fn(),
  initUsageEventStore: vi.fn(),
}));

vi.mock("../src/lib/meterNotes", () => ({
  addMeterNote: vi.fn(),
  getLatestMeterNotes: vi.fn(() => []),
  getAllMeterNotes: vi.fn(() => []),
  deleteMeterNote: vi.fn(),
}));

vi.mock("../src/lib/adminAuth", () => ({
  adminAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../src/middleware/adminAuth", () => ({
  requireAdminKey: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock("../src/iot/mqttClient", () => ({ getMqttClient: vi.fn(() => null) }));
vi.mock("../src/lib/redisCache", () => ({
  RedisCache: class {},
  CACHE_TTL: { METER: 60 },
}));
vi.mock("../src/middleware/cache", () => ({
  cacheFor: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  invalidateCache: vi.fn(),
  etagFor: vi.fn(),
}));
vi.mock("../src/lib/meterMetadataIndex", () => ({
  indexMeterLocation: vi.fn(),
  searchMetersByLocationIndex: vi.fn(() => []),
  extractLocation: vi.fn(() => null),
}));
vi.mock("../src/lib/batteryStats", () => ({ getBatteryStats: vi.fn() }));
vi.mock("../src/lib/edgeComputing", () => ({ getEdgeStatus: vi.fn() }));
vi.mock("../src/lib/tamperDetection", () => ({ getTamperHistory: vi.fn(() => []) }));

import { createMeterRouter, getOwnershipTransferEvents } from "../src/routes/meters";
import {
  accruedCostShare,
  calculateCoOwnerBalance,
  requiredSettlementForTransfer,
  evaluateTransferSettlement,
} from "../src/lib/coOwnershipBalance";

const stellar = {
  query: vi.fn(async () => ({})),
  invoke: vi.fn(async () => "tx-hash"),
} as never;

function handler(router: any, path: string, method: string) {
  const layer = router.stack.find(
    (l: any) => l.route?.path === path && l.route?.methods[method],
  );
  if (!layer) throw new Error(`handler not found: ${method} ${path}`);
  return layer.route.stack.slice(-1)[0].handle;
}

async function call(router: any, path: string, method: string, req: any) {
  const res: any = { statusCode: 200, body: undefined };
  res.status = vi.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  await handler(router, path, method)({ headers: {}, body: {}, params: {}, query: {}, ...req }, res, () => {});
  // asyncHandler does not return its inner promise; flush microtasks.
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
  return res;
}

const addr = () => StellarSdk.Keypair.random().publicKey();
let meterSeq = 0;

async function seed(router: any, seller: string, shareBps: number) {
  const meterId = `meter-1326-${++meterSeq}`;
  // Seller acquired shares before any cost accumulated in these tests by
  // seeding with zero accumulated cost, then restoring the cost total.
  const saved = usage.totalCost;
  usage.totalCost = "0";
  const added = await call(router, "/:id/shareholders", "post", {
    params: { id: meterId },
    body: { address: seller, share_bps: shareBps },
  });
  usage.totalCost = saved;
  expect(added.statusCode, JSON.stringify(added.body)).toBe(201);
  return meterId;
}

describe("coOwnershipBalance (#1326)", () => {
  it("computes pro-rata accrued share, rounding up", () => {
    expect(accruedCostShare(100_000n, 6_000)).toBe(60_000n);
    expect(accruedCostShare(101n, 3_333)).toBe(34n);
    expect(accruedCostShare(0n, 10_000)).toBe(0n);
  });

  it("outstanding = accrued + assumed - settled, floored at zero", () => {
    const balance = calculateCoOwnerBalance({
      accumulatedCostStroops: 100_000n,
      shareBps: 5_000,
      assumedDebtStroops: 10_000n,
      settledStroops: 25_000n,
    });
    expect(balance.outstandingBalanceStroops).toBe(35_000n);
    expect(
      calculateCoOwnerBalance({
        accumulatedCostStroops: 100n,
        shareBps: 10_000,
        settledStroops: 500n,
      }).outstandingBalanceStroops,
    ).toBe(0n);
  });

  it("required settlement is full balance on exit, pro-rata on partial", () => {
    expect(requiredSettlementForTransfer(60_000n, 6_000, 6_000)).toBe(60_000n);
    expect(requiredSettlementForTransfer(60_000n, 6_000, 3_000)).toBe(30_000n);
    expect(evaluateTransferSettlement({ requiredSettlementStroops: 10n }).allowed).toBe(false);
    expect(
      evaluateTransferSettlement({ requiredSettlementStroops: 10n, buyerAssumesDebt: true }),
    ).toEqual({ allowed: true, settledAmountStroops: 10n, debtAssumed: true });
  });
});

describe("co-ownership balance + transfer settlement routes (#1326)", () => {
  let router: any;
  beforeEach(() => {
    usage.totalCost = "100000";
    router = createMeterRouter(stellar);
  });

  it("GET balance returns seller's outstanding pro-rata balance", async () => {
    const seller = addr();
    const meterId = await seed(router, seller, 6_000);
    const res = await call(router, "/:id/co-owners/:address/balance", "get", {
      params: { id: meterId, address: seller },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      meter_id: meterId,
      address: seller,
      share_bps: 6_000,
      accumulated_cost_stroops: "100000",
      accrued_cost_share_stroops: "60000",
      outstanding_balance_stroops: "60000",
      has_outstanding_balance: true,
    });
  });

  it("blocks transfer with outstanding balance and no settlement/assumption", async () => {
    const seller = addr();
    const buyer = addr();
    const meterId = await seed(router, seller, 6_000);
    const res = await call(router, "/:id/shareholders/transfer", "post", {
      params: { id: meterId },
      body: { from: seller, to: buyer, share_bps: 6_000 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({
      code: "OUTSTANDING_BALANCE",
      outstanding_balance_stroops: "60000",
      required_settlement_stroops: "60000",
    });
  });

  it("allows transfer after settlement and emits OwnershipTransferred", async () => {
    const seller = addr();
    const buyer = addr();
    const meterId = await seed(router, seller, 6_000);
    const res = await call(router, "/:id/shareholders/transfer", "post", {
      params: { id: meterId },
      body: { from: seller, to: buyer, share_bps: 6_000, settlement_amount_stroops: "60000" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.settled_amount_stroops).toBe("60000");
    expect(res.body.debt_assumed_by_buyer).toBe(false);
    expect(res.body.event).toMatchObject({
      type: "OwnershipTransferred",
      meterId,
      oldOwner: seller,
      newOwner: buyer,
      settledAmountStroops: "60000",
    });
    expect(getOwnershipTransferEvents(meterId)).toHaveLength(1);

    const sellerBalance = await call(router, "/:id/co-owners/:address/balance", "get", {
      params: { id: meterId, address: seller },
    });
    expect(sellerBalance.body.outstanding_balance_stroops).toBe("0");
    const buyerBalance = await call(router, "/:id/co-owners/:address/balance", "get", {
      params: { id: meterId, address: buyer },
    });
    expect(buyerBalance.body.outstanding_balance_stroops).toBe("0");
  });

  it("allows buyer debt assumption and carries the debt to the buyer", async () => {
    const seller = addr();
    const buyer = addr();
    const meterId = await seed(router, seller, 5_000);
    const res = await call(router, "/:id/shareholders/transfer", "post", {
      params: { id: meterId },
      body: { from: seller, to: buyer, share_bps: 5_000, buyer_assumes_debt: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.debt_assumed_by_buyer).toBe(true);
    expect(res.body.settled_amount_stroops).toBe("50000");

    const buyerBalance = await call(router, "/:id/co-owners/:address/balance", "get", {
      params: { id: meterId, address: buyer },
    });
    expect(buyerBalance.body).toMatchObject({
      assumed_debt_stroops: "50000",
      outstanding_balance_stroops: "50000",
    });
  });
});
