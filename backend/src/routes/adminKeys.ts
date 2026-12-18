import { Router } from "express";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { getActiveAdminKeys, rotateOldestAdminKey } from "../lib/adminKeys.js";
import { getApiKey, updateApiKeyLimits } from "../lib/apiKeys.js";
import { isTier } from "../lib/tieredRateLimit.js";

export const adminKeysRouter = Router();

adminKeysRouter.post("/keys/rotate", requireAdminKey, async (_req, res) => {
  try {
    const result = await rotateOldestAdminKey();
    res.json({ rotated: true, ...result, activeKeyCount: getActiveAdminKeys().length });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Unable to rotate admin key" });
  }
});

adminKeysRouter.patch("/keys/:id/limits", requireAdminKey, (req, res) => {
  const { tier, custom_read_limit, custom_write_limit } = req.body ?? {};
  if (tier !== undefined && !isTier(tier)) return res.status(400).json({ error: "invalid tier" });
  for (const value of [custom_read_limit, custom_write_limit]) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      return res.status(400).json({ error: "custom limits must be non-negative integers" });
    }
  }
  if (!getApiKey(req.params.id)) return res.status(404).json({ error: "API key not found" });
  res.json(updateApiKeyLimits(req.params.id, { tier, custom_read_limit, custom_write_limit }));
});
