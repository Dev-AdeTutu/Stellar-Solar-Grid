/**
 * Admin endpoints for credit-tier change webhooks (#1387).
 *
 *   POST   /api/admin/credit-webhooks       — register a partner; returns the id and secret (shown once)
 *   GET    /api/admin/credit-webhooks       — list registrations (no secrets)
 *   DELETE /api/admin/credit-webhooks/:id   — deregister
 *
 * See lib/creditTierWebhooks.ts for payload, signing and secret storage.
 */
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { validateRequest } from "../lib/validation.js";
import {
  deleteCreditTierWebhook,
  listCreditTierWebhooks,
  registerCreditTierWebhook,
} from "../lib/creditTierWebhooks.js";

export const creditTierWebhookRouter = Router();

creditTierWebhookRouter.use(requireAdminKey);

const RegisterBody = z.object({
  partner_name: z.string().trim().min(1).max(100),
  url: z
    .string()
    .url()
    .refine((u) => /^https?:\/\//.test(u), "url must be http or https"),
});

const IdParams = z.object({ id: z.coerce.number().int().positive() });

creditTierWebhookRouter.post(
  "/",
  validateRequest({ body: RegisterBody }),
  asyncHandler(async (req, res) => {
    const { partner_name, url } = req.body as z.infer<typeof RegisterBody>;
    const created = registerCreditTierWebhook(partner_name, url);
    res.status(201).json(created);
  }),
);

creditTierWebhookRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    res.json({ webhooks: listCreditTierWebhooks() });
  }),
);

creditTierWebhookRouter.delete(
  "/:id",
  validateRequest({ params: IdParams }),
  asyncHandler(async (req, res) => {
    const { id } = req.params as unknown as z.infer<typeof IdParams>;
    if (!deleteCreditTierWebhook(id)) {
      return res.status(404).json({ error: "Webhook not found", code: "NOT_FOUND" });
    }
    res.status(204).end();
  }),
);
