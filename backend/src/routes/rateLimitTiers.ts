/**
 * Tiered rate limiting endpoints (#1080). See API.md.
 *
 *   GET /api/rate-limits/tiers              — tier definitions
 *   GET /api/rate-limits/usage              — real-time usage for the calling consumer
 *   PUT /api/rate-limits/subscriptions/:id  — admin: set a consumer's tier
 */
import { Router } from "express";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { consumerIdOf } from "../middleware/tieredRateLimit.js";
import { TIERS, getTier, getUsage, isTier, setTier } from "../lib/tieredRateLimit.js";

export const rateLimitTiersRouter = Router();

rateLimitTiersRouter.get("/tiers", (_req, res) => res.json({ tiers: TIERS }));

rateLimitTiersRouter.get("/usage", (req, res) => {
  const consumerId = consumerIdOf(req);
  // Read the persisted tier so usage reflects the DB-backed subscription.
  const tier = getTier(consumerId);
  res.json(getUsage(consumerId, tier));
});

rateLimitTiersRouter.put("/subscriptions/:consumerId", requireAdminKey, async (req, res) => {
  const { tier } = req.body ?? {};
  if (!isTier(tier)) return res.status(400).json({ error: `tier must be one of ${Object.keys(TIERS).join(", ")}` });
  const consumerId = req.params.consumerId;
  try {
    // Confirm the persisted write before responding so upgrades survive restarts.
    await setTier(consumerId, tier);
  } catch (err) {
    return res.status(500).json({ error: "failed to persist tier", detail: (err as Error).message });
  }
  const persistedTier = getTier(consumerId);
  res.json(getUsage(consumerId, persistedTier));
});
