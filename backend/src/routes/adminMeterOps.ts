/**
 * Admin per-meter operations.
 *
 *   GET  /api/admin/meters/:id/tamper-history  — recent tamper events (#1308)
 *   GET  /api/admin/meters/:id/mqtt-stats      — MQTT rate-limit counters (#1310)
 *   POST /api/admin/meters/:id/mqtt-resume     — lift an MQTT auto-suspension (#1310)
 */
import { Router } from "express";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { getTamperHistory } from "../lib/tamperDetection.js";
import { getMqttStats, resumeMeterChannel } from "../lib/mqttRateLimit.js";

export const adminMeterOpsRouter = Router();

adminMeterOpsRouter.get("/:id/tamper-history", requireAdminKey, (req, res) => {
  const requested = Number(req.query.limit ?? 100);
  const limit = Number.isFinite(requested) ? requested : 100;
  const events = getTamperHistory(req.params.id, limit);
  res.json({ meter_id: req.params.id, count: events.length, events });
});

adminMeterOpsRouter.get("/:id/mqtt-stats", requireAdminKey, (req, res) => {
  res.json(getMqttStats(req.params.id));
});

adminMeterOpsRouter.post("/:id/mqtt-resume", requireAdminKey, (req, res) => {
  const resumed = resumeMeterChannel(req.params.id);
  if (!resumed) {
    return res.status(409).json({ error: "MQTT channel is not suspended", code: "NOT_SUSPENDED" });
  }
  res.json({ meter_id: req.params.id, suspended: false });
});
