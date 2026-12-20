/**
 * Marketplace seller reputation (#1408). Mirrors the on-chain
 * `rate_seller` rules: buyer-only, one rating per trade, score 1-5,
 * reputation = recency-weighted average of the last 20 ratings (1 dp).
 */
import { logger } from "./logger.js";

export const REPUTATION_WINDOW = 20;

export type SellerRating = {
  tradeId: string;
  buyer: string;
  seller: string;
  score: number;
  comment: string;
  createdAt: string;
};

export type Reputation = { rating: number; reviewCount: number };

export class RatingError extends Error {
  constructor(public readonly code: "AlreadyRated" | "NotTradeBuyer" | "TradeNotCompleted" | "InvalidRating", msg: string) {
    super(msg);
  }
}

const ratingsByTrade = new Map<string, SellerRating>();
const ratingsBySeller = new Map<string, SellerRating[]>();

export function computeReputation(scores: number[]): number {
  const recent = scores.slice(-REPUTATION_WINDOW);
  let weighted = 0;
  let weights = 0;
  recent.forEach((s, i) => {
    weighted += s * (i + 1);
    weights += i + 1;
  });
  return weights === 0 ? 0 : Math.round((weighted / weights) * 10) / 10;
}

export function getSellerReputation(seller: string): Reputation {
  const list = ratingsBySeller.get(seller) ?? [];
  return { rating: computeReputation(list.map((r) => r.score)), reviewCount: list.length };
}

export function rateSeller(input: {
  tradeId: string;
  buyer: string;
  seller: string;
  tradeBuyer: string;
  tradeCompleted: boolean;
  score: number;
  comment?: string;
}): Reputation {
  if (!Number.isInteger(input.score) || input.score < 1 || input.score > 5) {
    throw new RatingError("InvalidRating", "score must be an integer between 1 and 5");
  }
  if (!input.tradeCompleted) throw new RatingError("TradeNotCompleted", "trade is not completed");
  if (input.buyer !== input.tradeBuyer) throw new RatingError("NotTradeBuyer", "only the buyer may rate this trade");
  if (ratingsByTrade.has(input.tradeId)) throw new RatingError("AlreadyRated", "trade has already been rated");

  const rating: SellerRating = {
    tradeId: input.tradeId,
    buyer: input.buyer,
    seller: input.seller,
    score: input.score,
    comment: (input.comment ?? "").slice(0, 500),
    createdAt: new Date().toISOString(),
  };
  ratingsByTrade.set(rating.tradeId, rating);
  const list = ratingsBySeller.get(rating.seller) ?? [];
  list.push(rating);
  ratingsBySeller.set(rating.seller, list);

  const event = { trade_id: rating.tradeId, buyer: rating.buyer, seller: rating.seller, score: rating.score };
  logger.info({ event: "rating:submitted", ...event }, "rating:submitted");

  return getSellerReputation(rating.seller);
}

export function getSellerReviews(seller: string, limit = 20): SellerRating[] {
  return (ratingsBySeller.get(seller) ?? []).slice(-limit).reverse();
}
