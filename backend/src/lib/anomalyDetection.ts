/**
 * Backend side of the per-meter consumption anomaly model (#1398).
 *
 * - After each batch is submitted, the current hour's energy per meter is scored
 *   by the ML service (POST /anomaly/score). Flagged readings are written to
 *   meter_events as `consumption_anomaly` and published on the fleet stream.
 * - Weekly, each meter with enough history is retrained (POST /anomaly/fit).
 *
 * Disabled unless ANOMALY_SERVICE_URL is set. Scoring never throws into the
 * submission path: a failed score is logged and skipped.
 */
import { db } from "./usageEvents.js";
import { recordMeterEventSafely } from "./meterEvents.js";
import { logger } from "./logger.js";

export const ANOMALY_MIN_HISTORY_DAYS = 30;
const TRAINING_WINDOW_DAYS = 90;
const REQUEST_TIMEOUT_MS = Number(process.env.ANOMALY_REQUEST_TIMEOUT_MS ?? 3000);
const DEFAULT_RETRAIN_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export type AnomalyScore = {
  is_anomaly: boolean;
  anomaly_score: number;
  expected_range: [number, number];
  threshold: number;
};

export function anomalyServiceUrl(): string | null {
  const raw = process.env.ANOMALY_SERVICE_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : null;
}

/** Start of the UTC hour containing `now`, as an ISO string. */
export function hourStart(now: Date): string {
  const d = new Date(now);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

/** Energy submitted for one meter in the hour that starts at `hour`, in kWh (units are milli-kWh). */
export function currentHourKwh(meterId: string, hour: string): number {
  const row = db()
    .prepare(`
      SELECT COALESCE(SUM(units), 0) AS units FROM usage_events
      WHERE meter_id = ? AND status = 'submitted' AND received_at >= ?
    `)
    .get(meterId, hour) as { units: number };
  return Number(row.units) / 1000;
}

async function postJson(path: string, body: unknown): Promise<{ status: number; json: any } | null> {
  const base = anomalyServiceUrl();
  if (!base) return null;
  try {
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const json = await response.json().catch(() => ({}));
    return { status: response.status, json };
  } catch (err) {
    logger.warn("Anomaly service request failed", { path, err: String(err) });
    return null;
  }
}

/** Score one meter's energy for the current hour. Returns null when no model exists or the service is unavailable. */
export async function scoreMeterHour(meterId: string, now: Date): Promise<AnomalyScore | null> {
  const hour = hourStart(now);
  const result = await postJson("/anomaly/score", {
    meter_id: meterId,
    timestamp: hour,
    value: currentHourKwh(meterId, hour),
  });
  if (!result || result.status !== 200) return null;
  return result.json as AnomalyScore;
}

/**
 * Score each distinct meter in a submitted batch and record flagged hours.
 * Dedupe is per meter and hour, so repeated batches in one hour record once.
 */
export async function scoreSubmittedMeters(meterIds: string[], now = new Date()): Promise<number> {
  if (!anomalyServiceUrl()) return 0;
  let flagged = 0;
  for (const meterId of new Set(meterIds)) {
    try {
      const score = await scoreMeterHour(meterId, now);
      if (!score?.is_anomaly) continue;
      const hour = hourStart(now);
      recordMeterEventSafely({
        meterId,
        eventType: "consumption_anomaly",
        dedupeKey: `anomaly:${meterId}:${hour}`,
        createdAt: now.toISOString(),
        payload: {
          anomaly_score: score.anomaly_score,
          expected_range: score.expected_range,
          threshold: score.threshold,
          energy_kwh: currentHourKwh(meterId, hour),
          hour,
        },
      });
      flagged += 1;
    } catch (err) {
      logger.warn("Anomaly scoring failed for meter", { meterId, err: String(err) });
    }
  }
  return flagged;
}

/** Hourly energy (kWh) for hours with submitted usage, over the training window. Zero-filled hours are excluded. */
export function trainingReadings(meterId: string, now = new Date()): Array<{ timestamp: string; value: number }> {
  const cutoff = new Date(now.getTime() - TRAINING_WINDOW_DAYS * 86_400_000).toISOString();
  const rows = db()
    .prepare(`
      SELECT substr(received_at, 1, 13) AS hour, SUM(units) AS units
      FROM usage_events
      WHERE meter_id = ? AND status = 'submitted' AND received_at >= ?
      GROUP BY hour ORDER BY hour ASC
    `)
    .all(meterId, cutoff) as Array<{ hour: string; units: number }>;
  return rows.map((r) => ({ timestamp: `${r.hour}:00:00Z`, value: Number(r.units) / 1000 }));
}

function distinctMeters(now: Date): string[] {
  const rows = db()
    .prepare(`SELECT DISTINCT meter_id FROM usage_events WHERE status = 'submitted' AND received_at >= ?`)
    .all(new Date(now.getTime() - TRAINING_WINDOW_DAYS * 86_400_000).toISOString()) as Array<{ meter_id: string }>;
  return rows.map((r) => r.meter_id);
}

/** Retrain every meter with at least ANOMALY_MIN_HISTORY_DAYS of history. Returns counts by outcome. */
export async function retrainAnomalyModels(now = new Date()): Promise<{ trained: number; skipped: number; failed: number }> {
  const counts = { trained: 0, skipped: 0, failed: 0 };
  if (!anomalyServiceUrl()) return counts;
  for (const meterId of distinctMeters(now)) {
    const readings = trainingReadings(meterId, now);
    const days = new Set(readings.map((r) => r.timestamp.slice(0, 10))).size;
    if (days < ANOMALY_MIN_HISTORY_DAYS) {
      counts.skipped += 1;
      continue;
    }
    const result = await postJson("/anomaly/fit", { meter_id: meterId, readings: readings.slice(-24 * 366) });
    if (result?.status === 200) counts.trained += 1;
    else if (result?.status === 422) counts.skipped += 1;
    else counts.failed += 1;
  }
  logger.info("Anomaly model retraining finished", counts);
  return counts;
}

let retrainTimer: NodeJS.Timeout | undefined;

/** Weekly retraining. Does nothing unless ANOMALY_SERVICE_URL is set. */
export function startAnomalyRetraining(intervalMs = Number(process.env.ANOMALY_RETRAIN_INTERVAL_MS ?? DEFAULT_RETRAIN_INTERVAL_MS)): void {
  if (!anomalyServiceUrl() || retrainTimer) return;
  retrainTimer = setInterval(() => {
    retrainAnomalyModels().catch((err) => logger.error("Anomaly retraining failed", { err: String(err) }));
  }, intervalMs);
  retrainTimer.unref();
}

export function stopAnomalyRetraining(): void {
  if (retrainTimer) clearInterval(retrainTimer);
  retrainTimer = undefined;
}
