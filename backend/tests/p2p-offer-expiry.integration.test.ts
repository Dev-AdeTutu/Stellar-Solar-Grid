import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  createOffer,
  expireStaleOffers,
  getOffer,
  refreshOfferStatus,
  tradeEvents,
  defaultOfferTtlMs,
} from "../src/lib/p2pTrading.js";
import { runOfferExpiryTick } from "../src/lib/offerExpiryJob.js";

const HOUR = 60 * 60 * 1000;

describe("P2P offer expiry (#1388)", () => {
  const saved = process.env.ORDER_EXPIRY_HOURS;

  beforeEach(() => {
    delete process.env.ORDER_EXPIRY_HOURS;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.ORDER_EXPIRY_HOURS;
    else process.env.ORDER_EXPIRY_HOURS = saved;
    vi.useRealTimers();
    tradeEvents.removeAllListeners("order:expired");
  });

  it("defaults to 24 hours and honours ORDER_EXPIRY_HOURS", () => {
    expect(defaultOfferTtlMs()).toBe(24 * HOUR);
    process.env.ORDER_EXPIRY_HOURS = "6";
    expect(defaultOfferTtlMs()).toBe(6 * HOUR);
    process.env.ORDER_EXPIRY_HOURS = "not-a-number";
    expect(defaultOfferTtlMs()).toBe(24 * HOUR);
  });

  it("sets expiresAt from the configured TTL on every new offer", () => {
    process.env.ORDER_EXPIRY_HOURS = "2";
    const offer = createOffer({ userId: "seller-exp-1", direction: "sell", energyKwh: 10, pricePerKwh: 0.1 });
    const gap = new Date(offer.expiresAt).getTime() - new Date(offer.createdAt).getTime();
    expect(gap).toBe(2 * HOUR);
  });

  it("expires an unmatched offer after its window, returns its units, and emits order:expired", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    const offer = createOffer({ userId: "seller-exp-2", direction: "sell", energyKwh: 12, pricePerKwh: 0.1, ttlMs: HOUR });
    const seen: string[] = [];
    tradeEvents.on("order:expired", (o) => seen.push(o.id));

    expect(expireStaleOffers(new Date("2026-12-01T00:30:00Z")).map((o) => o.id)).not.toContain(offer.id);
    const expired = expireStaleOffers(new Date("2026-12-01T01:00:01Z"));

    expect(expired.map((o) => o.id)).toContain(offer.id);
    const stored = getOffer(offer.id)!;
    expect(stored.status).toBe("expired");
    expect(stored.remainingKwh).toBe(12);
    expect(seen).toContain(offer.id);
  });

  it("does not expire an offer twice", () => {
    const offer = createOffer({ userId: "seller-exp-3", direction: "sell", energyKwh: 5, pricePerKwh: 0.1, ttlMs: -1000 });
    expect(expireStaleOffers().map((o) => o.id)).toContain(offer.id);
    expect(expireStaleOffers().map((o) => o.id)).not.toContain(offer.id);
  });

  it("never expires a matched or cancelled offer", () => {
    const offer = createOffer({ userId: "seller-exp-4", direction: "sell", energyKwh: 5, pricePerKwh: 0.1, ttlMs: -1000 });
    getOffer(offer.id)!.status = "matched";
    expect(expireStaleOffers().map((o) => o.id)).not.toContain(offer.id);
    expect(getOffer(offer.id)!.status).toBe("matched");
  });

  it("GET-path refresh reports a lapsed offer as expired even before the job runs", () => {
    const offer = createOffer({ userId: "seller-exp-5", direction: "sell", energyKwh: 5, pricePerKwh: 0.1, ttlMs: -1000 });
    expect(refreshOfferStatus(offer.id)!.status).toBe("expired");
  });

  it("the scheduled tick expires offers and returns them", () => {
    const offer = createOffer({ userId: "seller-exp-6", direction: "sell", energyKwh: 5, pricePerKwh: 0.1, ttlMs: -1000 });
    expect(runOfferExpiryTick().map((o) => o.id)).toContain(offer.id);
  });
});
