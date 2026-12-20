/**
 * Admin alerts API (#1409).
 *
 *   GET  /api/admin/alerts               — list active (unresolved) alerts
 *   POST /api/admin/alerts/bulk-resolve  — { alert_ids: string[], reason: string }
 */
import { Router, Request, Response } from "express";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { auditLog, buildAuditEntry } from "../lib/audit.js";
import { bulkResolveAlerts, listActiveAlerts, MAX_RESOLUTION_REASON } from "../lib/adminAlerts.js";

export const adminAlertsRouter = Router();
adminAlertsRouter.use(requireAdminKey);

adminAlertsRouter.get("/", (_req: Request, res: Response) => {
  res.json({ alerts: listActiveAlerts() });
});

adminAlertsRouter.post("/bulk-resolve", (req: Request, res: Response) => {
  const { alert_ids, reason } = req.body ?? {};
  if (!Array.isArray(alert_ids) || alert_ids.length === 0 || !alert_ids.every((id) => typeof id === "string" && id)) {
    return res.status(422).json({ error: "alert_ids must be a non-empty array of strings" });
  }
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (!trimmed) return res.status(422).json({ error: "reason is required" });
  if (trimmed.length > MAX_RESOLUTION_REASON) {
    return res.status(422).json({ error: `reason must be at most ${MAX_RESOLUTION_REASON} characters` });
  }

  const entry = buildAuditEntry(req as any);
  const actor = entry.keyHint;
  const resolved = bulkResolveAlerts(alert_ids, trimmed, actor);

  auditLog({
    ...entry,
    params: { action: "alerts:bulk_resolved", actor, alert_ids: resolved, reason: trimmed },
  });

  res.json({ resolved, count: resolved.length });
});
