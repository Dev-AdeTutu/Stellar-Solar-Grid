/**
 * Meter device shadows (#1081). See backend/SHADOWS.md.
 *
 * Each meter keeps a `desired` state (written by the backend/users) and a
 * `reported` state (written by the device). While the device is offline the
 * desired changes accumulate; when it reconnects `syncOnConnect` returns the
 * delta to push. Conflicts are resolved per key using versioned timestamps.
 */

import { recordMeterEventSafely } from "./meterEvents.js";
import { logger } from "./logger.js";

export type ShadowState = Record<string, unknown>;
/** Per-request strategies (?strategy=) from #1081. */
export type LegacyConflictStrategy = "desired_wins" | "reported_wins" | "latest_wins";
/**
 * Deployment-wide strategies selected with SHADOW_CONFLICT_STRATEGY (#1376):
 *   - last-write-wins (default) — per-key timestamps; most recent side wins
 *   - merge-additive            — numbers sum, booleans OR, strings/other prefer reported
 *   - report-wins               — the physical meter's reported state always wins
 */
export type ShadowConflictStrategy = "last-write-wins" | "merge-additive" | "report-wins";
export type ConflictStrategy = LegacyConflictStrategy | ShadowConflictStrategy;

export const SHADOW_CONFLICT_STRATEGIES: readonly ShadowConflictStrategy[] = ["last-write-wins", "merge-additive", "report-wins"];
export const CONFLICT_STRATEGIES: readonly ConflictStrategy[] = [...SHADOW_CONFLICT_STRATEGIES, "desired_wins", "reported_wins", "latest_wins"];
const DEFAULT_SHADOW_CONFLICT_STRATEGY: ShadowConflictStrategy = "last-write-wins";

export function isConflictStrategy(value: unknown): value is ConflictStrategy {
  return typeof value === "string" && (CONFLICT_STRATEGIES as readonly string[]).includes(value);
}

let warnedInvalidStrategy: string | null = null;

/** Strategy configured via SHADOW_CONFLICT_STRATEGY (read on every call so it can be changed at runtime/tests). */
export function getConfiguredConflictStrategy(): ShadowConflictStrategy {
  const raw = process.env.SHADOW_CONFLICT_STRATEGY?.trim();
  if (!raw) return DEFAULT_SHADOW_CONFLICT_STRATEGY;
  if ((SHADOW_CONFLICT_STRATEGIES as readonly string[]).includes(raw)) return raw as ShadowConflictStrategy;
  if (warnedInvalidStrategy !== raw) {
    warnedInvalidStrategy = raw;
    logger.warn("Invalid SHADOW_CONFLICT_STRATEGY; falling back to default", { value: raw, default: DEFAULT_SHADOW_CONFLICT_STRATEGY });
  }
  return DEFAULT_SHADOW_CONFLICT_STRATEGY;
}

/** merge-additive: numbers sum, booleans OR, anything else prefers reported. */
export function mergeAdditive(desired: unknown, reported: unknown): unknown {
  if (typeof desired === "number" && typeof reported === "number") return desired + reported;
  if (typeof desired === "boolean" && typeof reported === "boolean") return desired || reported;
  return reported;
}

export interface ConflictResolution {
  key: string;
  desired: unknown;
  reported: unknown;
  winner: "desired" | "reported" | "merged";
  value: unknown;
}

interface KeyMeta {
  updatedAt: number;
}

export interface Shadow {
  meterId: string;
  desired: ShadowState;
  reported: ShadowState;
  desiredMeta: Record<string, KeyMeta>;
  reportedMeta: Record<string, KeyMeta>;
  version: number;
  online: boolean;
  lastSeenAt: string | null;
}

export interface ShadowHistoryEntry {
  version: number;
  at: string;
  source: "desired" | "reported" | "sync" | "conflict";
  changes: ShadowState;
  note?: string;
}

const shadows = new Map<string, Shadow>();
const history = new Map<string, ShadowHistoryEntry[]>();
const MAX_HISTORY = 500;
const FLOAT_EPSILON = 1e-9;

function valuesEqual(left: unknown, right: unknown): boolean {
  if (typeof left === "number" && typeof right === "number") {
    return Math.abs(left - right) < FLOAT_EPSILON;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => valuesEqual(value, right[index]));
  }
  if (left && right && typeof left === "object" && typeof right === "object") {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const keys = Object.keys(leftRecord);
    return keys.length === Object.keys(rightRecord).length
      && keys.every((key) => Object.hasOwn(rightRecord, key) && valuesEqual(leftRecord[key], rightRecord[key]));
  }
  return left === right;
}

export function getShadow(meterId: string): Shadow {
  let s = shadows.get(meterId);
  if (!s) {
    s = { meterId, desired: {}, reported: {}, desiredMeta: {}, reportedMeta: {}, version: 0, online: false, lastSeenAt: null };
    shadows.set(meterId, s);
  }
  return s;
}

function log(meterId: string, entry: Omit<ShadowHistoryEntry, "version">): void {
  const s = getShadow(meterId);
  s.version += 1;
  const list = history.get(meterId) ?? [];
  list.push({ version: s.version, ...entry });
  if (list.length > MAX_HISTORY) list.shift();
  history.set(meterId, list);
}

function apply(target: ShadowState, meta: Record<string, KeyMeta>, patch: ShadowState, now: number): void {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) {
      delete target[k];
      delete meta[k];
    } else {
      target[k] = v;
      meta[k] = { updatedAt: now };
    }
  }
}

/** Keys where desired differs from reported. */
export function delta(meterId: string): ShadowState {
  const s = getShadow(meterId);
  const out: ShadowState = {};
  for (const [k, v] of Object.entries(s.desired)) {
    if (!valuesEqual(v, s.reported[k])) out[k] = v;
  }
  return out;
}

export function updateDesired(meterId: string, patch: ShadowState, now = Date.now()) {
  const s = getShadow(meterId);
  apply(s.desired, s.desiredMeta, patch, now);
  log(meterId, { at: new Date(now).toISOString(), source: "desired", changes: patch });
  return { shadow: s, delta: delta(meterId), pending: !s.online };
}

/**
 * Device reports its state. A reported key that differs from a desired key is a
 * conflict; it is resolved using `strategy` (defaults to SHADOW_CONFLICT_STRATEGY):
 *   - last-write-wins / latest_wins — whichever side was written most recently wins
 *   - merge-additive                — numbers sum, booleans OR, strings prefer reported
 *   - report-wins / reported_wins   — adopt the device value into desired
 *   - desired_wins                  — keep desired, device must converge
 * Every resolution logs the discarded delta to meter_events (`shadow_conflict`).
 */
export function updateReported(meterId: string, patch: ShadowState, strategy: ConflictStrategy = getConfiguredConflictStrategy(), now = Date.now()) {
  const s = getShadow(meterId);
  apply(s.reported, s.reportedMeta, patch, now);
  s.online = true;
  s.lastSeenAt = new Date(now).toISOString();
  log(meterId, { at: s.lastSeenAt, source: "reported", changes: patch });
  const conflicts = resolveConflicts(meterId, Object.keys(patch), strategy, now);
  return { shadow: s, delta: delta(meterId), conflicts, strategy };
}

function resolveConflicts(meterId: string, keys: string[], strategy: ConflictStrategy, now: number): ConflictResolution[] {
  const s = getShadow(meterId);
  const resolved: ConflictResolution[] = [];
  for (const k of keys) {
    if (!(k in s.desired) || !(k in s.reported) || valuesEqual(s.desired[k], s.reported[k])) continue;
    const desiredValue = s.desired[k];
    const reportedValue = s.reported[k];
    let winner: ConflictResolution["winner"];
    let value: unknown;
    switch (strategy) {
      case "report-wins":
      case "reported_wins":
        winner = "reported";
        value = reportedValue;
        break;
      case "merge-additive":
        winner = "merged";
        value = mergeAdditive(desiredValue, reportedValue);
        break;
      case "last-write-wins":
      case "latest_wins": {
        const reportedNewer = (s.reportedMeta[k]?.updatedAt ?? 0) > (s.desiredMeta[k]?.updatedAt ?? 0);
        winner = reportedNewer ? "reported" : "desired";
        value = reportedNewer ? reportedValue : desiredValue;
        break;
      }
      default:
        winner = "desired";
        value = desiredValue;
    }
    resolved.push({ key: k, desired: desiredValue, reported: reportedValue, winner, value });
    if (winner !== "desired") {
      s.desired[k] = value;
      s.desiredMeta[k] = { updatedAt: now };
    }
  }
  if (resolved.length) {
    const at = new Date(now).toISOString();
    log(meterId, { at, source: "conflict", changes: Object.fromEntries(resolved.map((r) => [r.key, r.value])), note: `strategy=${strategy}` });
    // #1376: persist what was thrown away so operators can audit/restore it.
    const discarded: Record<string, { side: "desired" | "reported" | "both"; value: unknown }> = {};
    for (const r of resolved) {
      if (r.winner === "desired") discarded[r.key] = { side: "reported", value: r.reported };
      else if (r.winner === "reported") discarded[r.key] = { side: "desired", value: r.desired };
      else discarded[r.key] = { side: "both", value: { desired: r.desired, reported: r.reported } };
    }
    recordMeterEventSafely({
      meterId,
      eventType: "shadow_conflict",
      dedupeKey: `shadow-conflict:${meterId}:${getShadow(meterId).version}`,
      createdAt: at,
      payload: { strategy, version: getShadow(meterId).version, discarded, resolved: Object.fromEntries(resolved.map((r) => [r.key, { winner: r.winner, value: r.value }])) },
    });
  }
  return resolved;
}

/** Called when a meter comes online: returns the desired delta to push to the device. */
export function syncOnConnect(meterId: string, now = Date.now()) {
  const s = getShadow(meterId);
  s.online = true;
  s.lastSeenAt = new Date(now).toISOString();
  const d = delta(meterId);
  log(meterId, { at: s.lastSeenAt, source: "sync", changes: d, note: `${Object.keys(d).length} pending key(s) pushed` });
  recordMeterEventSafely({ meterId, eventType: "shadow_flush", dedupeKey: `shadow-flush:${meterId}:${s.version}`, createdAt: s.lastSeenAt, payload: { version: s.version, flushedKeys: Object.keys(d) } });
  return { meterId, delta: d, version: s.version };
}

export function markOffline(meterId: string): void {
  getShadow(meterId).online = false;
}

/** Meter IDs that currently have a shadow (used by the twin divergence monitor, #1309). */
export function listShadowMeterIds(): string[] {
  return [...shadows.keys()];
}

export function getHistory(meterId: string, limit = 100): ShadowHistoryEntry[] {
  return (history.get(meterId) ?? []).slice(-limit).reverse();
}

export function _resetShadows(): void {
  shadows.clear();
  history.clear();
}
