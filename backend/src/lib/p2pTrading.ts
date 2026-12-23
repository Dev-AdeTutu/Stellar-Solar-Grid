/**
 * Peer-to-peer energy trading (#879).
 *
 * Producers post sell offers; consumers post buy offers. The matching
 * algorithm pairs compatible offers (price overlap, quantity) and
 * executes settlement automatically.
 */

export type TradeDirection = "sell" | "buy";
import { EventEmitter } from "node:events";

export type TradeStatus = "open" | "matched" | "settled" | "cancelled" | "disputed" | "expired";

export type TradeOffer = {
  id: string;
  userId: string;
  direction: TradeDirection;
  energyKwh: number;
  remainingKwh: number;
  pricePerKwh: number;
  minKwh: number;
  status: TradeStatus;
  createdAt: string;
  expiresAt: string;
  meterId: string | null;
  location: string | null;
  /** Island this offer is restricted to (island mode only). Null = grid-wide. */
  islandId: string | null;
};

export type TradeMatch = {
  id: string;
  sellOfferId: string;
  buyOfferId: string;
  energyKwh: number;
  pricePerKwh: number;
  totalXlm: number;
  fee: number;
  sellerNet: number;
  matchedAt: string;
  status: TradeStatus;
  settledAt: string | null;
  disputeReason: string | null;
};

// 0.5% platform fee on each trade
const PLATFORM_FEE_RATE = 0.005;
const DEFAULT_ORDER_EXPIRY_HOURS = 24;
// Derivative orders keep a fixed 24 h default; spot offers use defaultOfferTtlMs().
const DEFAULT_TTL_MS = DEFAULT_ORDER_EXPIRY_HOURS * 60 * 60 * 1000;

/**
 * Default lifetime of a new offer. ORDER_EXPIRY_HOURS overrides the 24 h
 * default. Read on each call so a change takes effect without a restart.
 */
export function defaultOfferTtlMs(): number {
  const hours = Number(process.env.ORDER_EXPIRY_HOURS);
  const effective = Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_ORDER_EXPIRY_HOURS;
  return effective * 60 * 60 * 1000;
}

/** Emits "order:expired" with the expired TradeOffer when an open offer lapses. */
export const tradeEvents = new EventEmitter();

const offers = new Map<string, TradeOffer>();
const matches = new Map<string, TradeMatch>();

let idSeq = 1;
function nextId(prefix: string): string {
  return `${prefix}-${Date.now()}-${idSeq++}`;
}

/** Seller contact for expiry email, kept off the offer so public reads never expose it. */
const offerSellerEmails = new Map<string, string>();

export function getOfferSellerEmail(offerId: string): string | null {
  return offerSellerEmails.get(offerId) ?? null;
}

export function createOffer(params: {
  userId: string;
  direction: TradeDirection;
  energyKwh: number;
  pricePerKwh: number;
  minKwh?: number;
  ttlMs?: number;
  meterId?: string;
  location?: string;
  islandId?: string;
  sellerEmail?: string;
}): TradeOffer {
  const id = nextId("OFFER");
  const now = new Date();
  const offer: TradeOffer = {
    id,
    userId: params.userId,
    direction: params.direction,
    energyKwh: params.energyKwh,
    remainingKwh: params.energyKwh,
    pricePerKwh: params.pricePerKwh,
    minKwh: params.minKwh ?? Math.max(1, params.energyKwh * 0.1),
    status: "open",
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + (params.ttlMs ?? defaultOfferTtlMs())).toISOString(),
    meterId: params.meterId ?? null,
    location: params.location ?? null,
    islandId: params.islandId ?? null,
  };
  offers.set(id, offer);
  if (params.sellerEmail) offerSellerEmails.set(id, params.sellerEmail);
  return offer;
}

// ---------------------------------------------------------------------------
// Island mode support (#1041)
//
// When the main grid is disconnected, meters form a self-sufficient island.
// P2P energy sharing is then restricted to meters within the same island and
// only allowed while both parties are operating in island mode.
// ---------------------------------------------------------------------------

export type IslandModeState = {
  islandId: string;
  active: boolean;
  members: Set<string>;
};

const islands = new Map<string, IslandModeState>();

function islandError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

/** Register (or update) an island and its member meters. */
export function registerIsland(islandId: string, memberMeterIds: string[] = []): IslandModeState {
  const existing = islands.get(islandId);
  const state: IslandModeState = existing ?? {
    islandId,
    active: false,
    members: new Set<string>(),
  };
  for (const meterId of memberMeterIds) state.members.add(meterId);
  islands.set(islandId, state);
  return state;
}

export function getIsland(islandId: string): IslandModeState | undefined {
  return islands.get(islandId);
}

/** Add a meter to an island. */
export function addMeterToIsland(islandId: string, meterId: string): IslandModeState {
  const state = islands.get(islandId) ?? registerIsland(islandId);
  state.members.add(meterId);
  return state;
}

/** Remove a meter from an island. */
export function removeMeterFromIsland(islandId: string, meterId: string): IslandModeState {
  const state = islands.get(islandId);
  if (!state) throw islandError("Island not found", "NOT_FOUND");
  state.members.delete(meterId);
  return state;
}

/** Enter island mode for the given island. */
export function enterIslandMode(islandId: string): IslandModeState {
  const state = islands.get(islandId) ?? registerIsland(islandId);
  state.active = true;
  return state;
}

/** Exit island mode (grid reconnected / resync). */
export function exitIslandMode(islandId: string): IslandModeState {
  const state = islands.get(islandId);
  if (!state) throw islandError("Island not found", "NOT_FOUND");
  state.active = false;
  return state;
}

export function isIslandActive(islandId: string): boolean {
  return islands.get(islandId)?.active === true;
}

export function isMeterInIsland(islandId: string, meterId: string): boolean {
  return islands.get(islandId)?.members.has(meterId) === true;
}

/**
 * Create an island-restricted P2P offer. Both the meter and the island must be
 * valid: the island must be active and the meter must belong to it.
 */
export function createIslandOffer(params: {
  userId: string;
  direction: TradeDirection;
  energyKwh: number;
  pricePerKwh: number;
  minKwh?: number;
  ttlMs?: number;
  meterId: string;
  location?: string;
  islandId: string;
}): TradeOffer {
  const state = islands.get(params.islandId);
  if (!state) throw islandError("Island not found", "NOT_FOUND");
  if (!state.active) throw islandError("Island is not in island mode", "CONFLICT");
  if (!state.members.has(params.meterId)) {
    throw islandError("Meter is not a member of this island", "FORBIDDEN");
  }
  return createOffer({ ...params, islandId: params.islandId });
}

/**
 * Validate that a sell and buy offer may trade with each other under island
 * rules. Grid-wide offers (islandId === null) are only allowed when neither
 * side is island-restricted.
 */
export function validateIslandTrade(sell: TradeOffer, buy: TradeOffer): void {
  if (sell.islandId === null && buy.islandId === null) return;

  if (sell.islandId !== buy.islandId) {
    throw islandError("Offers belong to different islands", "CONFLICT");
  }

  const islandId = sell.islandId as string;
  const state = islands.get(islandId);
  if (!state) throw islandError("Island not found", "NOT_FOUND");
  if (!state.active) throw islandError("Island is not in island mode", "CONFLICT");

  const sellMeter = sell.meterId;
  const buyMeter = buy.meterId;
  if (!sellMeter || !state.members.has(sellMeter)) {
    throw islandError("Seller meter is not a member of this island", "FORBIDDEN");
  }
  if (!buyMeter || !state.members.has(buyMeter)) {
    throw islandError("Buyer meter is not a member of this island", "FORBIDDEN");
  }
}

/** List open offers restricted to a given island. */
export function getIslandOffers(islandId: string, direction?: TradeDirection): TradeOffer[] {
  const now = new Date().toISOString();
  return [...offers.values()].filter(
    (o) =>
      o.islandId === islandId &&
      o.status === "open" &&
      o.expiresAt > now &&
      (direction === undefined || o.direction === direction),
  );
}

/** List matches that occurred within a given island. */
export function getIslandMatches(islandId: string): TradeMatch[] {
  return [...matches.values()].filter((m) => {
    const sell = offers.get(m.sellOfferId);
    const buy = offers.get(m.buyOfferId);
    return sell?.islandId === islandId || buy?.islandId === islandId;
  });
}

/** Expire one offer if its time has passed, so reads never show a lapsed offer as open. */
export function refreshOfferStatus(offerId: string, now: Date = new Date()): TradeOffer | undefined {
  const offer = offers.get(offerId);
  if (offer && offer.status === "open" && new Date(offer.expiresAt).getTime() <= now.getTime()) {
    offer.status = "expired";
    tradeEvents.emit("order:expired", offer);
  }
  return offer;
}

/**
 * Move every open offer whose expiresAt has passed to "expired", and emit
 * "order:expired" for each. Unmatched units are not locked by a match, so
 * the seller's remainingKwh is available again as soon as the status changes.
 * Returns the offers that expired in this call.
 */
export function expireStaleOffers(now: Date = new Date()): TradeOffer[] {
  const expired: TradeOffer[] = [];
  for (const offer of offers.values()) {
    if (offer.status === "open" && new Date(offer.expiresAt).getTime() <= now.getTime()) {
      offer.status = "expired";
      expired.push(offer);
      tradeEvents.emit("order:expired", offer);
    }
  }
  return expired;
}

export function cancelOffer(offerId: string, userId: string): TradeOffer {
  const offer = offers.get(offerId);
  if (!offer) throw Object.assign(new Error("Offer not found"), { code: "NOT_FOUND" });
  if (offer.userId !== userId) throw Object.assign(new Error("Not the owner"), { code: "FORBIDDEN" });
  if (offer.status !== "open") throw Object.assign(new Error("Only open offers can be cancelled"), { code: "CONFLICT" });
  offer.status = "cancelled";
  return offer;
}

export function getOpenOffers(direction?: TradeDirection): TradeOffer[] {
  const now = new Date().toISOString();
  return [...offers.values()].filter(
    (o) =>
      o.status === "open" &&
      o.expiresAt > now &&
      (direction === undefined || o.direction === direction),
  );
}

export function getOffer(offerId: string): TradeOffer | undefined {
  return offers.get(offerId);
}

export function getUserOffers(userId: string): TradeOffer[] {
  return [...offers.values()].filter((o) => o.userId === userId);
}

export function getUserMatches(userId: string): TradeMatch[] {
  const userOfferIds = new Set(
    [...offers.values()].filter((o) => o.userId === userId).map((o) => o.id),
  );
  return [...matches.values()].filter(
    (m) => userOfferIds.has(m.sellOfferId) || userOfferIds.has(m.buyOfferId),
  );
}

const matchingLocks = new Set<string>();

/**
 * Find compatible sell/buy offer pairs.
 * Matching criteria: buyer's maxPrice >= seller's askPrice, energy overlap.
 */
export function runMatchingAlgorithm(): TradeMatch[] {
  if (matchingLocks.has("global")) return [];
  matchingLocks.add("global");
  try {
    const now = new Date().toISOString();
    const sells = [...offers.values()].filter(
      (o) => o.direction === "sell" && o.status === "open" && o.expiresAt > now && o.remainingKwh > 0,
    );
    const buys = [...offers.values()].filter(
      (o) => o.direction === "buy" && o.status === "open" && o.expiresAt > now && o.remainingKwh > 0,
    );

    const newMatches: TradeMatch[] = [];

    for (const sell of sells) {
      if (sell.status !== "open" || sell.remainingKwh <= 0) continue;
      for (const buy of buys) {
        if (buy.status !== "open" || buy.remainingKwh <= 0) continue;
        if (buy.userId === sell.userId) continue;
        if (buy.pricePerKwh < sell.pricePerKwh) continue;
        // Island-restricted offers may only match within the same active island.
        if (sell.islandId !== null || buy.islandId !== null) {
          try {
            validateIslandTrade(sell, buy);
          } catch {
            continue;
          }
        }

        const tradableKwh = Math.min(sell.remainingKwh, buy.remainingKwh);
        if (tradableKwh < Math.max(sell.minKwh, buy.minKwh)) continue;

        const settlementPrice = (sell.pricePerKwh + buy.pricePerKwh) / 2;
        const totalXlm = tradableKwh * settlementPrice;
        const fee = totalXlm * PLATFORM_FEE_RATE;
        const sellerNet = totalXlm - fee;

        const match: TradeMatch = {
          id: nextId("MATCH"),
          sellOfferId: sell.id,
          buyOfferId: buy.id,
          energyKwh: Number(tradableKwh.toFixed(4)),
          pricePerKwh: Number(settlementPrice.toFixed(4)),
          totalXlm: Number(totalXlm.toFixed(4)),
          fee: Number(fee.toFixed(4)),
          sellerNet: Number(sellerNet.toFixed(4)),
          matchedAt: new Date().toISOString(),
          status: "matched",
          settledAt: null,
          disputeReason: null,
        };

        sell.remainingKwh = Number((sell.remainingKwh - tradableKwh).toFixed(4));
        buy.remainingKwh = Number((buy.remainingKwh - tradableKwh).toFixed(4));
        if (sell.remainingKwh <= 0) { sell.remainingKwh = 0; sell.status = "matched"; }
        if (buy.remainingKwh <= 0) { buy.remainingKwh = 0; buy.status = "matched"; }
        matches.set(match.id, match);
        newMatches.push(match);
        if (sell.remainingKwh <= 0) break;
      }
    }

    return newMatches;
  } finally {
    matchingLocks.delete("global");
  }
}

export function settleMatch(matchId: string): TradeMatch {
  const match = matches.get(matchId);
  if (!match) throw Object.assign(new Error("Match not found"), { code: "NOT_FOUND" });
  if (match.status !== "matched") throw Object.assign(new Error("Match is not in matched state"), { code: "CONFLICT" });

  match.status = "settled";
  match.settledAt = new Date().toISOString();

  const sell = offers.get(match.sellOfferId);
  const buy = offers.get(match.buyOfferId);
  if (sell?.remainingKwh === 0) sell.status = "settled";
  if (buy?.remainingKwh === 0) buy.status = "settled";

  return match;
}

export function raiseDispute(matchId: string, reason: string): TradeMatch {
  const match = matches.get(matchId);
  if (!match) throw Object.assign(new Error("Match not found"), { code: "NOT_FOUND" });
  if (match.status === "settled") throw Object.assign(new Error("Cannot dispute a settled trade"), { code: "CONFLICT" });

  match.status = "disputed";
  match.disputeReason = reason;
  return match;
}

export function getMatch(matchId: string): TradeMatch | undefined {
  return matches.get(matchId);
}

export function getTradingStats(): {
  openSellOffers: number;
  openBuyOffers: number;
  totalMatches: number;
  totalSettled: number;
  totalVolumeKwh: number;
  totalVolumeXlm: number;
} {
  const now = new Date().toISOString();
  let openSell = 0;
  let openBuy = 0;
  for (const o of offers.values()) {
    if (o.status === "open" && o.expiresAt > now) {
      if (o.direction === "sell") openSell++;
      else openBuy++;
    }
  }
  let totalMatches = 0;
  let totalSettled = 0;
  let totalVolumeKwh = 0;
  let totalVolumeXlm = 0;
  for (const m of matches.values()) {
    totalMatches++;
    if (m.status === "settled") {
      totalSettled++;
      totalVolumeKwh += m.energyKwh;
      totalVolumeXlm += m.totalXlm;
    }
  }
  return {
    openSellOffers: openSell,
    openBuyOffers: openBuy,
    totalMatches,
    totalSettled,
    totalVolumeKwh: Number(totalVolumeKwh.toFixed(4)),
    totalVolumeXlm: Number(totalVolumeXlm.toFixed(4)),
  };
}

export function getRecentMatches(limit = 50): TradeMatch[] {
  return [...matches.values()].sort((a, b) => b.matchedAt.localeCompare(a.matchedAt)).slice(0, limit);
}

/** Every recorded match, oldest first — used for market analytics price history (#999). */
export function getAllMatches(): TradeMatch[] {
  return [...matches.values()].sort((a, b) => a.matchedAt.localeCompare(b.matchedAt));
}
// ---------------------------------------------------------------------------
// Energy credit derivatives (#1062)
// ---------------------------------------------------------------------------

export type DerivativeKind = "future" | "call" | "put";
export type DerivativeStatus = "open" | "matched" | "settled" | "expired" | "liquidated" | "cancelled";

export type DerivativeOrder = {
  id: string;
  userId: string;
  kind: DerivativeKind;
  /** Underlying energy credits (kWh) covered by the contract. */
  quantityKwh: number;
  /** Strike price per kWh for options; forward price per kWh for futures. */
  strikePrice: number;
  /** Premium per kWh paid by the buyer (options only; 0 for futures). */
  premiumPerKwh: number;
  /** Initial margin required per kWh from each side. */
  marginPerKwh: number;
  status: DerivativeStatus;
  createdAt: string;
  expiresAt: string;
  /** Counterparty user id once matched. */
  counterpartyId: string | null;
  matchedAt: string | null;
  settledAt: string | null;
  settlementPrice: number | null;
  settlementXlm: number | null;
};

export type MarginAccount = {
  userId: string;
  balanceXlm: number;
  lockedXlm: number;
  updatedAt: string;
};

export type LiquidationCheck = {
  userId: string;
  balanceXlm: number;
  lockedXlm: number;
  requiredXlm: number;
  maintenanceXlm: number;
  healthy: boolean;
  shortfallXlm: number;
};

// Derivatives use the same platform fee rate and default TTL as spot trades.
const DERIVATIVE_MAINTENANCE_RATIO = 0.5; // maintenance margin = 50% of initial
const DEFAULT_DERIVATIVE_TTL_MS = DEFAULT_TTL_MS;

const derivativeOrders = new Map<string, DerivativeOrder>();
const marginAccounts = new Map<string, MarginAccount>();

function getOrCreateMarginAccount(userId: string): MarginAccount {
  let account = marginAccounts.get(userId);
  if (!account) {
    account = { userId, balanceXlm: 0, lockedXlm: 0, updatedAt: new Date().toISOString() };
    marginAccounts.set(userId, account);
  }
  return account;
}

export function depositMargin(userId: string, amountXlm: number): MarginAccount {
  if (!(amountXlm > 0)) throw Object.assign(new Error("Deposit must be positive"), { code: "INVALID" });
  const account = getOrCreateMarginAccount(userId);
  account.balanceXlm = Number((account.balanceXlm + amountXlm).toFixed(4));
  account.updatedAt = new Date().toISOString();
  return account;
}

export function getMarginAccount(userId: string): MarginAccount {
  return { ...getOrCreateMarginAccount(userId) };
}

export function createDerivativeOrder(params: {
  userId: string;
  kind: DerivativeKind;
  quantityKwh: number;
  strikePrice: number;
  premiumPerKwh?: number;
  marginPerKwh?: number;
  ttlMs?: number;
}): DerivativeOrder {
  if (!(params.quantityKwh > 0)) throw Object.assign(new Error("Quantity must be positive"), { code: "INVALID" });
  if (!(params.strikePrice > 0)) throw Object.assign(new Error("Strike price must be positive"), { code: "INVALID" });
  const premiumPerKwh = params.kind === "future" ? 0 : (params.premiumPerKwh ?? 0);
  if (premiumPerKwh < 0) throw Object.assign(new Error("Premium cannot be negative"), { code: "INVALID" });

  const marginPerKwh = params.marginPerKwh ?? Number((params.strikePrice * 0.1).toFixed(4));
  const requiredMargin = Number((marginPerKwh * params.quantityKwh).toFixed(4));

  const account = getOrCreateMarginAccount(params.userId);
  if (account.balanceXlm - account.lockedXlm < requiredMargin) {
    throw Object.assign(new Error("Insufficient margin"), { code: "INSUFFICIENT_MARGIN" });
  }
  account.lockedXlm = Number((account.lockedXlm + requiredMargin).toFixed(4));
  account.updatedAt = new Date().toISOString();

  const now = new Date();
  const order: DerivativeOrder = {
    id: nextId("DERIV"),
    userId: params.userId,
    kind: params.kind,
    quantityKwh: params.quantityKwh,
    strikePrice: params.strikePrice,
    premiumPerKwh,
    marginPerKwh,
    status: "open",
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + (params.ttlMs ?? DEFAULT_DERIVATIVE_TTL_MS)).toISOString(),
    counterpartyId: null,
    matchedAt: null,
    settledAt: null,
    settlementPrice: null,
    settlementXlm: null,
  };
  derivativeOrders.set(order.id, order);
  return order;
}

export function getDerivativeOrder(orderId: string): DerivativeOrder | undefined {
  return derivativeOrders.get(orderId);
}

export function getUserDerivativeOrders(userId: string): DerivativeOrder[] {
  return [...derivativeOrders.values()].filter(
    (o) => o.userId === userId || o.counterpartyId === userId,
  );
}

export function cancelDerivativeOrder(orderId: string, userId: string): DerivativeOrder {
  const order = derivativeOrders.get(orderId);
  if (!order) throw Object.assign(new Error("Derivative order not found"), { code: "NOT_FOUND" });
  if (order.userId !== userId) throw Object.assign(new Error("Not the owner"), { code: "FORBIDDEN" });
  if (order.status !== "open") throw Object.assign(new Error("Only open orders can be cancelled"), { code: "CONFLICT" });

  order.status = "cancelled";
  const account = getOrCreateMarginAccount(userId);
  const release = Number((order.marginPerKwh * order.quantityKwh).toFixed(4));
  account.lockedXlm = Number(Math.max(0, account.lockedXlm - release).toFixed(4));
  account.updatedAt = new Date().toISOString();
  return order;
}

/**
 * Match open derivative orders of the same kind and strike price.
 * Futures match on equal strike; options match on equal strike and premium.
 */
export function runDerivativeMatching(): DerivativeOrder[] {
  const now = new Date().toISOString();
  const open = [...derivativeOrders.values()].filter(
    (o) => o.status === "open" && o.expiresAt > now,
  );

  const matched: DerivativeOrder[] = [];

  for (const order of open) {
    if (order.status !== "open") continue;
    const counterparty = open.find(
      (o) =>
        o.id !== order.id &&
        o.status === "open" &&
        o.userId !== order.userId &&
        o.kind === order.kind &&
        o.strikePrice === order.strikePrice &&
        o.quantityKwh === order.quantityKwh &&
        (order.kind === "future" || o.premiumPerKwh === order.premiumPerKwh),
    );
    if (!counterparty) continue;

    const matchedAt = new Date().toISOString();
    order.status = "matched";
    order.counterpartyId = counterparty.userId;
    order.matchedAt = matchedAt;
    counterparty.status = "matched";
    counterparty.counterpartyId = order.userId;
    counterparty.matchedAt = matchedAt;

    matched.push(order, counterparty);
  }

  return matched;
}

/**
 * Compute the settlement value (XLM) of a derivative at a given underlying price.
 * Futures settle on the price difference; options settle on intrinsic value.
 */
export function computeDerivativeSettlement(order: DerivativeOrder, underlyingPrice: number): number {
  const diff =
    order.kind === "call"
      ? Math.max(0, underlyingPrice - order.strikePrice)
      : order.kind === "put"
        ? Math.max(0, order.strikePrice - underlyingPrice)
        : underlyingPrice - order.strikePrice;
  return Number((diff * order.quantityKwh).toFixed(4));
}

/**
 * Settle a matched derivative at expiry using the given underlying price.
 * Applies the platform fee and releases locked margin back to both parties.
 */
export function settleDerivative(orderId: string, underlyingPrice: number): DerivativeOrder {
  const order = derivativeOrders.get(orderId);
  if (!order) throw Object.assign(new Error("Derivative order not found"), { code: "NOT_FOUND" });
  if (order.status !== "matched") throw Object.assign(new Error("Order is not matched"), { code: "CONFLICT" });
  if (!(underlyingPrice > 0)) throw Object.assign(new Error("Underlying price must be positive"), { code: "INVALID" });

  const settlement = computeDerivativeSettlement(order, underlyingPrice);
  const fee = Number((Math.abs(settlement) * PLATFORM_FEE_RATE).toFixed(4));
  const net = Number((settlement - fee).toFixed(4));

  order.status = "settled";
  order.settledAt = new Date().toISOString();
  order.settlementPrice = underlyingPrice;
  order.settlementXlm = net;

  const release = Number((order.marginPerKwh * order.quantityKwh).toFixed(4));
  const account = getOrCreateMarginAccount(order.userId);
  account.lockedXlm = Number(Math.max(0, account.lockedXlm - release).toFixed(4));
  account.balanceXlm = Number((account.balanceXlm + net).toFixed(4));
  account.updatedAt = new Date().toISOString();

  if (order.counterpartyId) {
    const cp = getOrCreateMarginAccount(order.counterpartyId);
    cp.lockedXlm = Number(Math.max(0, cp.lockedXlm - release).toFixed(4));
    cp.balanceXlm = Number((cp.balanceXlm - net).toFixed(4));
    cp.updatedAt = new Date().toISOString();
  }

  return order;
}

/**
 * Check whether an account's margin is healthy against its open derivative exposure.
 */
export function checkLiquidation(userId: string): LiquidationCheck {
  const account = getOrCreateMarginAccount(userId);
  const openOrders = [...derivativeOrders.values()].filter(
    (o) =>
      (o.userId === userId || o.counterpartyId === userId) &&
      (o.status === "open" || o.status === "matched"),
  );
  const requiredXlm = Number(
    openOrders.reduce((sum, o) => sum + o.marginPerKwh * o.quantityKwh, 0).toFixed(4),
  );
  const maintenanceXlm = Number((requiredXlm * DERIVATIVE_MAINTENANCE_RATIO).toFixed(4));
  const equity = Number((account.balanceXlm - account.lockedXlm).toFixed(4));
  const healthy = equity >= maintenanceXlm;
  return {
    userId,
    balanceXlm: account.balanceXlm,
    lockedXlm: account.lockedXlm,
    requiredXlm,
    maintenanceXlm,
    healthy,
    shortfallXlm: healthy ? 0 : Number((maintenanceXlm - equity).toFixed(4)),
  };
}

/**
 * Liquidate an unhealthy account's open derivative positions.
 */
export function liquidateAccount(userId: string): DerivativeOrder[] {
  const check = checkLiquidation(userId);
  if (check.healthy) throw Object.assign(new Error("Account is healthy"), { code: "CONFLICT" });

  const liquidated: DerivativeOrder[] = [];
  for (const order of derivativeOrders.values()) {
    if (order.userId !== userId && order.counterpartyId !== userId) continue;
    if (order.status !== "open" && order.status !== "matched") continue;
    order.status = "liquidated";
    liquidated.push(order);
  }

  const account = getOrCreateMarginAccount(userId);
  account.lockedXlm = 0;
  account.updatedAt = new Date().toISOString();
  return liquidated;
}

// ---------------------------------------------------------------------------
// Auto-liquidation on margin breach (#1328)
// ---------------------------------------------------------------------------

/** Maintenance margin as a fraction of notional (DERIVATIVES.md: 10%). */
export const MAINTENANCE_MARGIN_RATIO = 0.1;

export type LiquidationTriggeredEvent = {
  positionId: string;
  marginRatio: number;
  liquidationPrice: number;
  proceedsXlm: number;
  triggeredAt: string;
};

export type MarginCheck = {
  positionId: string;
  markPrice: number;
  equityXlm: number;
  notionalXlm: number;
  marginRatio: number;
  maintenanceMarginRatio: number;
  liquidated: boolean;
  event: LiquidationTriggeredEvent | null;
};

const liquidationEvents: LiquidationTriggeredEvent[] = [];
const liquidationListeners = new Set<(event: LiquidationTriggeredEvent) => void>();

export function onLiquidationTriggered(
  listener: (event: LiquidationTriggeredEvent) => void,
): () => void {
  liquidationListeners.add(listener);
  return () => liquidationListeners.delete(listener);
}

export function getLiquidationEvents(): LiquidationTriggeredEvent[] {
  return [...liquidationEvents];
}

/**
 * Check one position's margin against the mark price (#1328).
 * Equity = locked initial margin + unrealized PnL at mark; margin ratio =
 * equity / notional (mark x quantity). Below MAINTENANCE_MARGIN_RATIO the
 * position is closed at the mark price: remaining equity is distributed to
 * the owner, the matched counterparty is settled for the opposite PnL, both
 * sides' locked margin is released, and LiquidationTriggered is emitted.
 */
export function checkMargin(positionId: string, markPrice: number): MarginCheck {
  const order = derivativeOrders.get(positionId);
  if (!order) throw Object.assign(new Error("Derivative order not found"), { code: "NOT_FOUND" });
  if (!(markPrice > 0)) throw Object.assign(new Error("Mark price must be positive"), { code: "INVALID" });

  const initialMargin = Number((order.marginPerKwh * order.quantityKwh).toFixed(4));
  const unrealized = computeDerivativeSettlement(order, markPrice);
  const equityXlm = Number((initialMargin + unrealized).toFixed(4));
  const notionalXlm = Number((markPrice * order.quantityKwh).toFixed(4));
  const marginRatio = notionalXlm > 0 ? Number((equityXlm / notionalXlm).toFixed(6)) : 0;
  const base: MarginCheck = {
    positionId,
    markPrice,
    equityXlm,
    notionalXlm,
    marginRatio,
    maintenanceMarginRatio: MAINTENANCE_MARGIN_RATIO,
    liquidated: false,
    event: null,
  };
  if (order.status !== "matched" || marginRatio >= MAINTENANCE_MARGIN_RATIO) return base;

  const proceedsXlm = Math.max(0, equityXlm);
  const now = new Date().toISOString();
  order.status = "liquidated";
  order.settledAt = now;
  order.settlementPrice = markPrice;
  order.settlementXlm = Number((proceedsXlm - initialMargin).toFixed(4));

  const account = getOrCreateMarginAccount(order.userId);
  account.lockedXlm = Number(Math.max(0, account.lockedXlm - initialMargin).toFixed(4));
  account.balanceXlm = Number((account.balanceXlm + order.settlementXlm).toFixed(4));
  account.updatedAt = now;

  if (order.counterpartyId) {
    const cpOrder = [...derivativeOrders.values()].find(
      (o) => o.id !== order.id && o.userId === order.counterpartyId &&
        o.counterpartyId === order.userId && o.status === "matched",
    );
    if (cpOrder) {
      cpOrder.status = "liquidated";
      cpOrder.settledAt = now;
      cpOrder.settlementPrice = markPrice;
      cpOrder.settlementXlm = Number((-order.settlementXlm).toFixed(4));
    }
    const cp = getOrCreateMarginAccount(order.counterpartyId);
    cp.lockedXlm = Number(Math.max(0, cp.lockedXlm - initialMargin).toFixed(4));
    cp.balanceXlm = Number((cp.balanceXlm - order.settlementXlm).toFixed(4));
    cp.updatedAt = now;
  }

  const event: LiquidationTriggeredEvent = {
    positionId,
    marginRatio,
    liquidationPrice: markPrice,
    proceedsXlm,
    triggeredAt: now,
  };
  liquidationEvents.push(event);
  for (const listener of liquidationListeners) listener(event);
  return { ...base, liquidated: true, event };
}

/**
 * Oracle price-update hook (#1328): check every matched position at the new
 * mark price and auto-liquidate any that breach maintenance margin.
 */
export function onOraclePriceUpdate(markPrice: number): MarginCheck[] {
  const matched = [...derivativeOrders.values()].filter((o) => o.status === "matched");
  const checks: MarginCheck[] = [];
  for (const order of matched) {
    if (order.status !== "matched") continue; // closed as a counterparty above
    checks.push(checkMargin(order.id, markPrice));
  }
  return checks;
}

export function getDerivativeStats(): {
  openOrders: number;
  matchedOrders: number;
  settledOrders: number;
  totalNotionalXlm: number;
} {
  let openOrders = 0;
  let matchedOrders = 0;
  let settledOrders = 0;
  let totalNotionalXlm = 0;
  for (const o of derivativeOrders.values()) {
    if (o.status === "open") openOrders++;
    else if (o.status === "matched") matchedOrders++;
    else if (o.status === "settled") settledOrders++;
    if (o.status === "open" || o.status === "matched" || o.status === "settled") {
      totalNotionalXlm += o.strikePrice * o.quantityKwh;
    }
  }
  return {
    openOrders,
    matchedOrders,
    settledOrders,
    totalNotionalXlm: Number(totalNotionalXlm.toFixed(4)),
  };
}
