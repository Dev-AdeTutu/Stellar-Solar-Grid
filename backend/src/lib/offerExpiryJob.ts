/**
 * Background job that expires unmatched P2P offers (#1388).
 *
 * Runs every OFFER_EXPIRY_INTERVAL_MS (default 10 minutes). Each open offer
 * past its expiresAt becomes "expired", and an "order:expired" event is
 * logged for it. Notification delivery is left to listeners of tradeEvents.
 */
import { logger } from "./logger.js";
import { expireStaleOffers, tradeEvents, type TradeOffer } from "./p2pTrading.js";

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;

let timer: ReturnType<typeof setInterval> | null = null;

export function runOfferExpiryTick(now: Date = new Date()): TradeOffer[] {
  const expired = expireStaleOffers(now);
  for (const offer of expired) {
    logger.info("P2P offer expired", {
      offerId: offer.id,
      userId: offer.userId,
      remainingKwh: offer.remainingKwh,
      expiresAt: offer.expiresAt,
    });
  }
  return expired;
}

export function startOfferExpiryJob(intervalMs = Number(process.env.OFFER_EXPIRY_INTERVAL_MS) || DEFAULT_INTERVAL_MS): void {
  if (timer) return;
  timer = setInterval(() => {
    try {
      runOfferExpiryTick();
    } catch (err: any) {
      logger.error("P2P offer expiry tick failed", { err: err?.message });
    }
  }, intervalMs);
  timer.unref?.();
}

export function stopOfferExpiryJob(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export { tradeEvents };
