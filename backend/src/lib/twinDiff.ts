/**
 * Digital twin diff (#1309).
 *
 * The "twin" of a meter is its device shadow (`shadows.ts`): `desired` is what
 * the backend wants, `reported` is what the live meter last said. This module
 * compares the two, classifies the divergence, and runs a scheduled check that
 * raises an alert when a meter stays diverged for over an hour.
 */
import { delta, getShadow, listShadowMeterIds, type ShadowState } from "./shadows.js";
import { recordMeterEventSafely } from "./meterEvents.js";
import { logger } from "./logger.js";

export type TwinSyncStatus = "green" | "amber" | "red";

export type TwinDiff = {
  meterId: string;
  desired: ShadowState;
  reported: ShadowState;
  delta: ShadowState;
  diverged: boolean;
  divergedFields: string[];
  /** Share of desired fields that differ from reported, 0-100. */
  divergencePct: number;
  thresholdPct: number;
  /** green: in sync · amber: diverged within the threshold · red: beyond it. */
  status: TwinSyncStatus;
  divergedSince: string | null;
};

const divergedSince = new Map<string, number>();
const alerted = new Set<string>();

export function twinDivergenceThresholdPct(): number {
  const raw = Number(process.env.TWIN_DIVERGENCE_THRESHOLD_PCT ?? 20);
  return Number.isFinite(raw) && raw >= 0 ? raw : 20;
}

export function computeTwinDiff(meterId: string): TwinDiff {
  const shadow = getShadow(meterId);
  const d = delta(meterId);
  const divergedFields = Object.keys(d);
  const desiredKeys = Object.keys(shadow.desired).length;
  const divergencePct = desiredKeys === 0 ? 0 : Math.round((divergedFields.length / desiredKeys) * 1000) / 10;
  const thresholdPct = twinDivergenceThresholdPct();
  const diverged = divergedFields.length > 0;
  const status: TwinSyncStatus = !diverged ? "green" : divergencePct > thresholdPct ? "red" : "amber";
  const since = divergedSince.get(meterId);
  return {
    meterId,
    desired: shadow.desired,
    reported: shadow.reported,
    delta: d,
    diverged,
    divergedFields,
    divergencePct,
    thresholdPct,
    status,
    divergedSince: diverged && since !== undefined ? new Date(since).toISOString() : null,
  };
}

export const TWIN_CHECK_INTERVAL_MS = 15 * 60 * 1000;
export const TWIN_ALERT_AFTER_MS = 60 * 60 * 1000;

/**
 * One pass of the scheduled check. Tracks when each meter first diverged and
 * alerts once per episode when it has stayed diverged for more than an hour.
 * Returns the meter IDs alerted on this pass.
 */
export function runTwinDivergenceCheck(now = Date.now()): string[] {
  const alertedNow: string[] = [];
  for (const meterId of listShadowMeterIds()) {
    const diff = computeTwinDiff(meterId);
    if (!diff.diverged) {
      divergedSince.delete(meterId);
      alerted.delete(meterId);
      continue;
    }
    if (!divergedSince.has(meterId)) divergedSince.set(meterId, now);
    const since = divergedSince.get(meterId)!;
    if (now - since > TWIN_ALERT_AFTER_MS && !alerted.has(meterId)) {
      alerted.add(meterId);
      alertedNow.push(meterId);
      logger.warn("Meter twin diverged for over 1 hour", {
        event: "twin_diverged",
        meterId,
        divergedFields: diff.divergedFields,
        divergedSince: new Date(since).toISOString(),
      });
      recordMeterEventSafely({
        meterId,
        eventType: "twin_diverged",
        dedupeKey: `twin_diverged:${meterId}:${since}`,
        payload: { divergedFields: diff.divergedFields, divergedSince: new Date(since).toISOString() },
      });
    }
  }
  return alertedNow;
}

let timer: NodeJS.Timeout | undefined;

export function startTwinDivergenceMonitor(): void {
  if (timer) return;
  timer = setInterval(() => {
    try {
      runTwinDivergenceCheck();
    } catch (error) {
      logger.error("Twin divergence check failed", { error });
    }
  }, TWIN_CHECK_INTERVAL_MS);
  timer.unref();
}

export function stopTwinDivergenceMonitor(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}

export function _resetTwinDiffState(): void {
  divergedSince.clear();
  alerted.clear();
}
