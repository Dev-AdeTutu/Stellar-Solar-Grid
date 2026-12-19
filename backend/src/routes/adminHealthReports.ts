import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { buildHealthDigest, sendHealthDigest } from "../lib/healthDigest.js";
import { requireAdminKey } from "../middleware/adminAuth.js";

export const adminHealthReportsRouter = Router();
const PreviewSchema = z.object({ to: z.string().email().max(254) });

adminHealthReportsRouter.post(
  "/reports/health/preview",
  requireAdminKey,
  asyncHandler(async (req, res) => {
    const parsed = PreviewSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "A valid preview recipient in `to` is required", code: "VALIDATION_ERROR" });
    }
    const report = await buildHealthDigest();
    const result = await sendHealthDigest(parsed.data.to, report);
    // Preview sends never claim or update the scheduled weekly digest ledger.
    return res.json({ preview: true, delivered: result.email.delivered, provider: result.email.provider, report: result.report });
  }),
);
