/**
 * GET /api/meters/:id/anomalies?limit=20&before=cursor (#1398)
 *
 * Flagged consumption hours for one meter, newest first, as cursor pages.
 * Kept in its own router so it does not depend on routes/meters.ts.
 */
import { Router } from "express";
import { decodeMeterEventCursor, getMeterEvents } from "../lib/meterEvents.js";
import { logger } from "../lib/logger.js";

export function createMeterAnomaliesRouter(): Router {
  const router = Router();

  router.get("/:id/anomalies", (req, res) => {
    const meterId = req.params.id;
    const limit = Number(req.query.limit ?? 20);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({ error: "limit must be an integer between 1 and 100", code: "VALIDATION_ERROR" });
    }
    const before = req.query.before;
    if (before !== undefined && (typeof before !== "string" || before.length > 128 || decodeMeterEventCursor(before) === null)) {
      return res.status(400).json({ error: "before must be a valid cursor", code: "VALIDATION_ERROR" });
    }
    try {
      const page = getMeterEvents({ meterId, limit, before: before as string | undefined, eventType: "consumption_anomaly" });
      return res.json({
        meter_id: meterId,
        anomalies: page.events.map((event) => ({
          id: event.id,
          meter_id: event.meter_id,
          anomaly_score: event.payload.anomaly_score ?? null,
          expected_range: event.payload.expected_range ?? null,
          threshold: event.payload.threshold ?? null,
          energy_kwh: event.payload.energy_kwh ?? null,
          detected_at: event.created_at,
        })),
        next_cursor: page.nextCursor,
        has_more: page.hasMore,
      });
    } catch (error) {
      logger.error("Failed to load meter anomalies", { meterId, error });
      return res.status(500).json({ error: "Failed to load meter anomalies", code: "INTERNAL_ERROR" });
    }
  });

  return router;
}
