/**
 * MQTT dead-letter queue admin API (#1375).
 *
 *   GET    /api/admin/mqtt/dlq?limit=50&offset=0 — newest first (received_at desc)
 *   POST   /api/admin/mqtt/dlq/:id/retry         — replay through the full bridge pipeline
 *   DELETE /api/admin/mqtt/dlq/:id               — discard after root-cause analysis
 */
import { Router, Request, Response } from "express";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { auditLog, buildAuditEntry } from "../lib/audit.js";
import {
  MqttPayloadRejectedError,
  deleteDlqEntry,
  dlqAlertThreshold,
  getDlqEntry,
  listDlqEntries,
  markDlqRetried,
} from "../lib/mqttDlq.js";

export const adminMqttDlqRouter = Router();
adminMqttDlqRouter.use(requireAdminKey);

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

adminMqttDlqRouter.get("/", (req: Request, res: Response) => {
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    return res.status(400).json({ error: "limit must be an integer between 1 and 500" });
  }
  if (!Number.isInteger(offset) || offset < 0) {
    return res.status(400).json({ error: "offset must be a non-negative integer" });
  }
  const page = listDlqEntries({ limit, offset });
  res.json({ ...page, alertThreshold: dlqAlertThreshold() });
});

adminMqttDlqRouter.post("/:id/retry", async (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "id must be a positive integer" });
  const entry = getDlqEntry(id);
  if (!entry) return res.status(404).json({ error: "DLQ entry not found" });

  const { processMqttMessage } = await import("../iot/bridge.js");
  let error: string | undefined;
  try {
    await processMqttMessage(entry.topic, Buffer.from(entry.raw_payload, "utf8"), { replay: true });
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    if (!(err instanceof MqttPayloadRejectedError)) error = `Processing error: ${error}`;
  }
  const updated = markDlqRetried(id, { error });
  auditLog({ ...buildAuditEntry(req as any), params: { action: "mqtt_dlq:retry", id, success: !error } });
  res.status(error ? 422 : 200).json({ success: !error, error: error ?? null, entry: updated });
});

adminMqttDlqRouter.delete("/:id", (req: Request, res: Response) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "id must be a positive integer" });
  if (!deleteDlqEntry(id)) return res.status(404).json({ error: "DLQ entry not found" });
  auditLog({ ...buildAuditEntry(req as any), params: { action: "mqtt_dlq:delete", id } });
  res.status(204).end();
});
