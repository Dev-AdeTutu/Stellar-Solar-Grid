/**
 * OTA firmware progress (#1304).
 *
 *   GET  /api/meters/:id/firmware/status — current progress + latest update
 *   POST /api/meters/:id/firmware/retry  — re-send a failed update (admin)
 */
import { Router } from "express";
import {
  getFirmwareProgress,
  getFirmwareVersion,
  getLatestUpdate,
  retryFailedUpdate,
} from "../lib/firmware.js";
import { getMqttClient } from "../iot/mqttClient.js";
import { requireAdminKey } from "../middleware/adminAuth.js";

export const meterFirmwareRouter = Router();

meterFirmwareRouter.get("/:id/firmware/status", (req, res) => {
  const update = getLatestUpdate(req.params.id);
  const progress = getFirmwareProgress(req.params.id);
  const version = update ? getFirmwareVersion(update.firmware_version_id) : null;
  res.json({
    meter_id: req.params.id,
    status: update?.status ?? "idle",
    target_version: version?.version ?? null,
    percent: update?.status === "success" ? 100 : (progress?.percent ?? 0),
    stage: progress?.stage ?? null,
    error: update?.error ?? progress?.error ?? null,
    started_at: update?.started_at ?? null,
    completed_at: update?.completed_at ?? null,
    updated_at: progress?.updated_at ?? null,
  });
});

meterFirmwareRouter.post("/:id/firmware/retry", requireAdminKey, (req, res) => {
  const update = retryFailedUpdate(req.params.id);
  if (!update) {
    return res.status(409).json({ error: "No failed firmware update to retry", code: "NOTHING_TO_RETRY" });
  }
  const version = getFirmwareVersion(update.firmware_version_id);
  try {
    getMqttClient().publish(
      `solargrid/meters/${req.params.id}/firmware/command`,
      JSON.stringify({
        type: "firmware_update",
        meterId: req.params.id,
        versionId: update.firmware_version_id,
        version: version?.version ?? null,
        checksum: version?.checksum ?? null,
        issuedAt: new Date().toISOString(),
      }),
      { qos: 1 },
    );
  } catch {
    return res.status(502).json({ error: "Could not reach the MQTT broker", code: "MQTT_UNAVAILABLE" });
  }
  res.status(202).json({ update });
});
