/**
 * Peer-to-peer energy trading API (#879).
 *
 *   GET  /api/p2p/stats                         — trading volume stats
 *   GET  /api/p2p/offers                        — open offers (filter: ?direction=sell|buy)
 *   POST /api/p2p/offers                        — create a sell or buy offer
 *   GET  /api/p2p/offers/:id                    — get a single offer
 *   DELETE /api/p2p/offers/:id                  — cancel an offer
 *   GET  /api/p2p/user/:userId/offers           — user's own offers
 *   GET  /api/p2p/user/:userId/matches          — user's trade matches
 *   POST /api/p2p/match                         — run matching algorithm (admin)
 *   GET  /api/p2p/matches/:id                   — get a match
 *   POST /api/p2p/matches/:id/settle            — settle a match
 *   POST /api/p2p/matches/:id/dispute           — raise a dispute
 *   POST /api/p2p/matches/:id/rate              — buyer rates seller (#1408)
 *   GET  /api/p2p/sellers/:userId/reputation    — seller rating + reviews (#1408)
 *   GET  /api/p2p/island/trades                 — list island-restricted trades
 *   POST /api/p2p/island/trades                 — create an island-restricted trade
 */
import { Router, Request, Response } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAdminKey } from "../middleware/adminAuth.js";
import {
  createOffer,
  cancelOffer,
  getOpenOffers,
  getOffer,
  refreshOfferStatus,
  getUserOffers,
  getUserMatches,
  runMatchingAlgorithm,
  settleMatch,
  raiseDispute,
  getMatch,
  getTradingStats,
  createIslandTrade,
  getIslandTrades,
} from "../lib/p2pTrading.js";
import { getSellerReputation, getSellerReviews, rateSeller, RatingError } from "../lib/sellerReputation.js";

export const p2pTradingRouter = Router();

p2pTradingRouter.post(
  "/matches/:id/rate",
  asyncHandler(async (req: Request, res: Response) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: "Trade not found", code: "TradeNotFound" });
    const sell = getOffer(match.sellOfferId);
    const buy = getOffer(match.buyOfferId);
    const { buyer, score, comment } = req.body ?? {};
    try {
      const reputation = rateSeller({
        tradeId: match.id,
        buyer: String(buyer ?? ""),
        seller: sell?.userId ?? "",
        tradeBuyer: buy?.userId ?? "",
        tradeCompleted: match.status === "settled",
        score: Number(score),
        comment: typeof comment === "string" ? comment : "",
      });
      res.status(201).json({ trade_id: match.id, reputation });
    } catch (err) {
      if (err instanceof RatingError) {
        const status = err.code === "AlreadyRated" ? 409 : err.code === "NotTradeBuyer" ? 403 : 422;
        return res.status(status).json({ error: err.message, code: err.code });
      }
      throw err;
    }
  }),
);

p2pTradingRouter.get("/sellers/:userId/reputation", (req: Request, res: Response) => {
  res.json({ ...getSellerReputation(req.params.userId), reviews: getSellerReviews(req.params.userId) });
});

p2pTradingRouter.get(
  "/stats",
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(getTradingStats());
  }),
);

p2pTradingRouter.get(
  "/offers",
  asyncHandler(async (req: Request, res: Response) => {
    const dir = req.query.direction as "sell" | "buy" | undefined;
    if (dir && dir !== "sell" && dir !== "buy") {
      return res.status(400).json({ error: "direction must be sell or buy" });
    }
    // #1408 — attach seller reputation; filter by ?min_rating, sort by ?sort=rating
    const minRating = req.query.min_rating !== undefined ? Number(req.query.min_rating) : 0;
    if (!Number.isFinite(minRating) || minRating < 0 || minRating > 5) {
      return res.status(400).json({ error: "min_rating must be between 0 and 5" });
    }
    let offers = getOpenOffers(dir)
      .map((o) => ({ ...o, sellerReputation: getSellerReputation(o.userId) }))
      .filter((o) => minRating === 0 || o.sellerReputation.rating >= minRating);
    if (req.query.sort === "rating") {
      offers = offers.sort((a, b) => b.sellerReputation.rating - a.sellerReputation.rating);
    }
    res.json({ offers });
  }),
);

p2pTradingRouter.post(
  "/offers",
  asyncHandler(async (req: Request, res: Response) => {
    const { userId, direction, energyKwh, pricePerKwh, minKwh, ttlMs, meterId, location, sellerEmail } =
      req.body as {
        userId?: string;
        direction?: string;
        energyKwh?: number;
        pricePerKwh?: number;
        minKwh?: number;
        ttlMs?: number;
        meterId?: string;
        location?: string;
        sellerEmail?: string;
      };
    if (sellerEmail !== undefined && (typeof sellerEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sellerEmail))) {
      return res.status(400).json({ error: "sellerEmail must be a valid email address" });
    }

    if (!userId) return res.status(400).json({ error: "userId is required" });
    if (direction !== "sell" && direction !== "buy") {
      return res.status(400).json({ error: "direction must be sell or buy" });
    }
    const kwh = Number(energyKwh);
    const price = Number(pricePerKwh);
    if (!Number.isFinite(kwh) || kwh <= 0) {
      return res.status(400).json({ error: "energyKwh must be a positive number" });
    }
    if (!Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ error: "pricePerKwh must be a positive number" });
    }

    const offer = createOffer({ userId, direction, energyKwh: kwh, pricePerKwh: price, minKwh, ttlMs, meterId, location, sellerEmail });
    res.status(201).json(offer);
  }),
);

p2pTradingRouter.get(
  "/offers/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const offer = refreshOfferStatus(req.params.id);
    if (!offer) return res.status(404).json({ error: "Offer not found" });
    res.json(offer);
  }),
);

p2pTradingRouter.delete(
  "/offers/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { userId } = req.body as { userId?: string };
    if (!userId) return res.status(400).json({ error: "userId is required" });
    try {
      const offer = cancelOffer(req.params.id, userId);
      res.json(offer);
    } catch (err: any) {
      const status = err.code === "NOT_FOUND" ? 404 : err.code === "FORBIDDEN" ? 403 : 409;
      res.status(status).json({ error: err.message });
    }
  }),
);

p2pTradingRouter.get(
  "/user/:userId/offers",
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ offers: getUserOffers(req.params.userId) });
  }),
);

p2pTradingRouter.get(
  "/user/:userId/matches",
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ matches: getUserMatches(req.params.userId) });
  }),
);

p2pTradingRouter.post(
  "/match",
  requireAdminKey,
  asyncHandler(async (_req: Request, res: Response) => {
    const newMatches = runMatchingAlgorithm();
    res.json({ matched: newMatches.length, matches: newMatches });
  }),
);

p2pTradingRouter.get(
  "/matches/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: "Match not found" });
    res.json(match);
  }),
);

p2pTradingRouter.post(
  "/matches/:id/settle",
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const match = settleMatch(req.params.id);
      res.json(match);
    } catch (err: any) {
      const status = err.code === "NOT_FOUND" ? 404 : 409;
      res.status(status).json({ error: err.message });
    }
  }),
);

p2pTradingRouter.post(
  "/matches/:id/dispute",
  asyncHandler(async (req: Request, res: Response) => {
    const { reason } = req.body as { reason?: string };
    if (!reason) return res.status(400).json({ error: "reason is required" });
    try {
      const match = raiseDispute(req.params.id, reason);
      res.json(match);
    } catch (err: any) {
      const status = err.code === "NOT_FOUND" ? 404 : 409;
      res.status(status).json({ error: err.message });
    }
  }),
);

p2pTradingRouter.get(
  "/island/trades",
  asyncHandler(async (req: Request, res: Response) => {
    const islandId = req.query.islandId as string | undefined;
    const status = req.query.status as string | undefined;
    res.json({ trades: getIslandTrades({ islandId, status }) });
  }),
);

p2pTradingRouter.post(
  "/island/trades",
  asyncHandler(async (req: Request, res: Response) => {
    const { islandId, sellerId, buyerId, energyKwh, pricePerKwh, meterId } = req.body as {
      islandId?: string;
      sellerId?: string;
      buyerId?: string;
      energyKwh?: number;
      pricePerKwh?: number;
      meterId?: string;
    };

    if (!islandId) return res.status(400).json({ error: "islandId is required" });
    if (!sellerId) return res.status(400).json({ error: "sellerId is required" });
    if (!buyerId) return res.status(400).json({ error: "buyerId is required" });
    if (sellerId === buyerId) {
      return res.status(400).json({ error: "sellerId and buyerId must differ" });
    }
    const kwh = Number(energyKwh);
    const price = Number(pricePerKwh);
    if (!Number.isFinite(kwh) || kwh <= 0) {
      return res.status(400).json({ error: "energyKwh must be a positive number" });
    }
    if (!Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ error: "pricePerKwh must be a positive number" });
    }

    try {
      const trade = createIslandTrade({
        islandId,
        sellerId,
        buyerId,
        energyKwh: kwh,
        pricePerKwh: price,
        meterId,
      });
      res.status(201).json(trade);
    } catch (err: any) {
      const status = err.code === "NOT_FOUND" ? 404 : err.code === "FORBIDDEN" ? 403 : 409;
      res.status(status).json({ error: err.message });
    }
  }),
);
