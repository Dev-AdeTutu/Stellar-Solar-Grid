import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as audit from "../src/lib/audit.js";
import * as push from "../src/lib/pushNotifications.js";
import * as email from "../src/lib/emailNotifications.js";

vi.mock("../src/lib/audit.js", () => ({ auditLog: vi.fn() }));
vi.mock("../src/lib/pushNotifications.js", () => ({ sendPushToOwner: vi.fn(async () => undefined) }));
vi.mock("../src/lib/emailNotifications.js", () => ({
  sendNotificationEmail: vi.fn(async () => ({ delivered: true, provider: "test" })),
}));
import {
  createOffer,
  expireStaleOffers,
  getOffer,
  refreshOfferStatus,
  tradeEvents,
  defaultOfferTtlMs,
} from "../src/lib/p2pTrading.js";
import { runOfferExpiryTick, handleOrderExpired } from "../src/lib/offerExpiryJob.js";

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

describe("P2P offer expiry: seller notice and audit (#1388)", () => {
  beforeEach(() => {
    vi.mocked(audit.auditLog).mockClear();
    vi.mocked(push.sendPushToOwner).mockClear();
    vi.mocked(email.sendNotificationEmail).mockClear();
    tradeEvents.on("order:expired", handleOrderExpired);
  });

  afterEach(() => {
    tradeEvents.removeAllListeners("order:expired");
  });

  it("writes an audit entry and pushes the seller when the job expires an offer", () => {
    const offer = createOffer({ userId: "seller-notice-1", direction: "sell", energyKwh: 7, pricePerKwh: 0.1, ttlMs: -1000 });
    runOfferExpiryTick();

    expect(audit.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ path: "order:expired", params: expect.objectContaining({ offerId: offer.id }) }),
    );
    expect(push.sendPushToOwner).toHaveBeenCalledWith("seller-notice-1", expect.objectContaining({ tag: `offer-expired-${offer.id}` }));
    expect(email.sendNotificationEmail).not.toHaveBeenCalled();
  });

  it("emails the seller when an address was given at creation", () => {
    const offer = createOffer({
      userId: "seller-notice-2", direction: "sell", energyKwh: 4, pricePerKwh: 0.1, ttlMs: -1000, sellerEmail: "seller2@example.com",
    });
    runOfferExpiryTick();
    expect(email.sendNotificationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "seller2@example.com", event: "trades", text: expect.stringContaining(offer.id) }),
    );
  });

  it("also audits and notifies when a GET lapses the offer before the job runs", () => {
    const offer = createOffer({ userId: "seller-notice-3", direction: "sell", energyKwh: 3, pricePerKwh: 0.1, ttlMs: -1000 });
    expect(refreshOfferStatus(offer.id)!.status).toBe("expired");
    expect(audit.auditLog).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ offerId: offer.id }) }));
    expect(push.sendPushToOwner).toHaveBeenCalledTimes(1);
  });

  it("does not put the seller email on the public offer object", () => {
    const offer = createOffer({
      userId: "seller-notice-4", direction: "sell", energyKwh: 2, pricePerKwh: 0.1, sellerEmail: "private@example.com",
    });
    expect(JSON.stringify(getOffer(offer.id))).not.toContain("private@example.com");
  });
});
