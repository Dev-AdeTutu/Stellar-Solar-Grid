import { Router } from "express";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import {
  listWebhookQueue,
  retryWebhookNow,
  WEBHOOK_QUEUE_STATUSES,
  type WebhookQueueStatus,
} from "../lib/webhookQueue.js";

/** #1383 — admin inspection and manual replay of the webhook delivery queue. */
export const adminWebhookQueueRouter = Router();

/** GET /api/admin/webhooks/queue?status=&event_type=&limit=&offset= */
adminWebhookQueueRouter.get(
  "/",
  requireAdminKey,
  asyncHandler(async (req, res) => {
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    if (status && !WEBHOOK_QUEUE_STATUSES.includes(status as WebhookQueueStatus)) {
      return res.status(400).json({ error: `status must be one of ${WEBHOOK_QUEUE_STATUSES.join(", ")}` });
    }
    const eventType = typeof req.query.event_type === "string" ? req.query.event_type : undefined;
    const limit = Number(req.query.limit ?? 50) || 50;
    const offset = Number(req.query.offset ?? 0) || 0;
    const { total, items } = listWebhookQueue({ status, eventType, limit, offset });
    return res.json({ total, limit: Math.min(200, Math.max(1, limit)), offset: Math.max(0, offset), items });
  }),
);

/** POST /api/admin/webhooks/queue/:id/retry — reset attempts and deliver now. */
adminWebhookQueueRouter.post(
  "/:id/retry",
  requireAdminKey,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Invalid queue id" });
    const row = await retryWebhookNow(id);
    if (!row) return res.status(404).json({ error: "Queue item not found" });
    return res.json({ message: "Retry attempted", item: row });
  }),
);
