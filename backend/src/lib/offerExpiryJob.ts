/**
 * Background job that expires unmatched P2P offers (#1388).
 *
 * Runs every OFFER_EXPIRY_INTERVAL_MS (default 10 minutes). Each open offer
 * past its expiresAt becomes "expired", and an "order:expired" event is
 * logged for it. Notification delivery is left to listeners of tradeEvents.
 */
import { logger } from "./logger.js";
import { auditLog } from "./audit.js";
import { expireStaleOffers, getOfferSellerEmail, tradeEvents, type TradeOffer } from "./p2pTrading.js";
import { sendPushToOwner } from "./pushNotifications.js";
import { sendNotificationEmail } from "./emailNotifications.js";

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;

let timer: ReturnType<typeof setInterval> | null = null;

/**
 * Handles every "order:expired" event, whether the job or a GET expired the
 * offer. Writes an audit entry and tells the seller by push and, when an
 * address was given at creation, by email. Delivery failures are logged, not thrown.
 */
export function handleOrderExpired(offer: TradeOffer): void {
  auditLog({
    timestamp: new Date().toISOString(),
    method: "SYSTEM",
    path: "order:expired",
    params: { offerId: offer.id, userId: offer.userId, remainingKwh: offer.remainingKwh, expiresAt: offer.expiresAt },
    ip: "internal",
    keyHint: "",
  });

  sendPushToOwner(offer.userId, {
    title: "Offer expired",
    body: `Your offer ${offer.id} for ${offer.remainingKwh} kWh expired without a match.`,
    tag: `offer-expired-${offer.id}`,
    url: "/p2p",
  }).catch((err: any) => logger.warn("P2P expiry push failed", { offerId: offer.id, err: err?.message }));

  const email = getOfferSellerEmail(offer.id);
  if (email) {
    sendNotificationEmail({
      to: email,
      event: "trades",
      subject: "Your energy offer expired",
      text: `Your offer ${offer.id} for ${offer.remainingKwh} kWh expired without a match. No energy was sold.`,
      html: `<p>Your offer <strong>${offer.id}</strong> for ${offer.remainingKwh} kWh expired without a match. No energy was sold.</p>`,
    }).catch((err: any) => logger.warn("P2P expiry email failed", { offerId: offer.id, err: err?.message }));
  }
}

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
