/**
 * Composite meter health score (#1373).
 *
 * A per-meter 0-100 score built from three weighted components:
 *
 *   heartbeat freshness  — 40 pts (full credit within 1h, linear decay to 0 at 48h)
 *   tamper events (7d)   — 30 pts (0 events = 30, 1 = 20, 2 = 10, 3+ = 0)
 *   firmware currency    — 30 pts (on latest version = 30, behind = 10, unknown = 0)
 *
 * Grades: A >= 90, B >= 75, C >= 60, F < 60.
 */
import { getAllMeterHealth, getMeterHealth } from "./meterHealth.js";
import { getTamperHistory } from "./tamperDetection.js";
import { getLatestUpdate, listFirmwareVersions } from "./firmware.js";
import { getMeterFirmwareVersion } from "./meterMetadataIndex.js";

export type HealthGrade = "A" | "B" | "C" | "F";

export type HealthScoreBreakdown = {
  heartbeat: number;
  tamper: number;
  firmware: number;
};

export type MeterHealthScore = {
  meterId: string;
  score: number;
  grade: HealthGrade;
  breakdown: HealthScoreBreakdown;
  computedAt: string;
};

export const HEARTBEAT_WEIGHT = 40;
export const TAMPER_WEIGHT = 30;
export const FIRMWARE_WEIGHT = 30;

const HEARTBEAT_FULL_MS = 60 * 60 * 1000;
const HEARTBEAT_ZERO_MS = 48 * 60 * 60 * 1000;
const TAMPER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Heartbeat freshness component: 40 pts at <=1h old, 0 pts at >=48h old. */
export function heartbeatComponent(ageMs: number | null): number {
  if (ageMs === null || !Number.isFinite(ageMs)) return 0;
  if (ageMs <= HEARTBEAT_FULL_MS) return HEARTBEAT_WEIGHT;
  if (ageMs >= HEARTBEAT_ZERO_MS) return 0;
  const ratio = (HEARTBEAT_ZERO_MS - ageMs) / (HEARTBEAT_ZERO_MS - HEARTBEAT_FULL_MS);
  return Math.round(HEARTBEAT_WEIGHT * ratio);
}

/** Tamper component: 30 pts with no events in the last 7 days, -10 per event. */
export function tamperComponent(eventsLast7Days: number): number {
  const count = Math.max(0, Math.trunc(eventsLast7Days));
  return Math.max(0, TAMPER_WEIGHT - count * 10);
}

/** Firmware component: 30 pts on the latest version, 10 pts behind, 0 if unknown. */
export function firmwareComponent(
  currentVersion: string | null,
  latestVersion: string | null,
): number {
  if (!currentVersion || !latestVersion) return 0;
  return currentVersion === latestVersion ? FIRMWARE_WEIGHT : 10;
}

export function gradeForScore(score: number): HealthGrade {
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  return "F";
}

function latestFirmwareVersion(): string | null {
  try {
    const versions = listFirmwareVersions();
    return versions.length > 0 ? versions[0].version : null;
  } catch {
    return null;
  }
}

function currentFirmwareVersion(meterId: string): string | null {
  const indexed = getMeterFirmwareVersion(meterId);
  if (indexed) return indexed;
  try {
    const update = getLatestUpdate(meterId);
    if (!update || update.status !== "success") return null;
    const versions = listFirmwareVersions();
    const match = versions.find((v) => v.id === update.firmware_version_id);
    return match?.version ?? null;
  } catch {
    return null;
  }
}

function tamperEventsLast7Days(meterId: string, now: number): number {
  try {
    const since = new Date(now - TAMPER_WINDOW_MS).toISOString();
    return getTamperHistory(meterId, 500).filter((e) => e.detected_at >= since).length;
  } catch {
    return 0;
  }
}

/** Compute the composite 0-100 health score for a single meter. */
export function computeMeterHealthScore(meterId: string, now = Date.now()): MeterHealthScore {
  const health = getMeterHealth(meterId, now);
  const ageMs = health ? now - Date.parse(health.lastHeartbeat) : null;

  const breakdown: HealthScoreBreakdown = {
    heartbeat: heartbeatComponent(ageMs),
    tamper: tamperComponent(tamperEventsLast7Days(meterId, now)),
    firmware: firmwareComponent(currentFirmwareVersion(meterId), latestFirmwareVersion()),
  };

  const score = Math.max(
    0,
    Math.min(100, breakdown.heartbeat + breakdown.tamper + breakdown.firmware),
  );

  return {
    meterId,
    score,
    grade: gradeForScore(score),
    breakdown,
    computedAt: new Date(now).toISOString(),
  };
}

export type FleetHealthSummary = {
  total: number;
  grades: Record<HealthGrade, number>;
  averageScore: number;
  meters: MeterHealthScore[];
};

/** Fleet-wide grade distribution (A/B/C/F buckets) across all known meters. */
export function computeFleetHealthSummary(now = Date.now()): FleetHealthSummary {
  const meterIds = new Set<string>();
  try {
    for (const m of getAllMeterHealth(now).meters) meterIds.add(m.meterId);
  } catch {
    // ignore — fall through with whatever we have
  }
  const meters = [...meterIds].map((id) => computeMeterHealthScore(id, now));
  const grades: Record<HealthGrade, number> = { A: 0, B: 0, C: 0, F: 0 };
  for (const m of meters) grades[m.grade] += 1;
  const averageScore =
    meters.length === 0
      ? 0
      : Math.round(meters.reduce((sum, m) => sum + m.score, 0) / meters.length);
  return { total: meters.length, grades, averageScore, meters };
}
