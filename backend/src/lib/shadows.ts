/**
 * Meter device shadows (#1081). See backend/SHADOWS.md.
 *
 * Each meter keeps a `desired` state (written by the backend/users) and a
 * `reported` state (written by the device). While the device is offline the
 * desired changes accumulate; when it reconnects `syncOnConnect` returns the
 * delta to push. Conflicts are resolved per key using versioned timestamps.
 */

import { z } from "zod";
import * as StellarSdk from "@stellar/stellar-sdk";
import { contractQuery } from "./stellar.js";
import { auditLog } from "./audit.js";
import { getMqttClient } from "../iot/mqttClient.js";
import { recordMeterEventSafely } from "./meterEvents.js";
import { logger } from "./logger.js";
import { auditLog } from "./audit.js";
import { publishRecoveryResult } from "../iot/mqttClient.js";
import { contractQuery } from "./stellar.js";
import * as StellarSdk from "@stellar/stellar-sdk";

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
  /** Integrity checksum recomputed on every mutation and verified on every read. */
  checksum: string;
}

export interface ShadowHistoryEntry {
  version: number;
  at: string;
  source: "desired" | "reported" | "sync" | "conflict";
  changes: ShadowState;
  note?: string;
}

/** Zod schema validating the in-memory shadow shape (#1303). */
export const ShadowSchema = z.object({
  meterId: z.string(),
  desired: z.record(z.string(), z.unknown()),
  reported: z.record(z.string(), z.unknown()),
  desiredMeta: z.record(z.string(), z.object({ updatedAt: z.number() })),
  reportedMeta: z.record(z.string(), z.object({ updatedAt: z.number() })),
  version: z.number().int().nonnegative(),
  online: z.boolean(),
  lastSeenAt: z.string().nullable(),
  checksum: z.string(),
});

const shadows = new Map<string, Shadow>();
const history = new Map<string, ShadowHistoryEntry[]>();
const MAX_HISTORY = 500;
const FLOAT_EPSILON = 1e-9;

/** Meters currently undergoing async corruption recovery (avoids duplicate work). */
const recovering = new Set<string>();

function shadowChecksum(s: Shadow): string {
  const payload = JSON.stringify({ desired: s.desired, reported: s.reported, version: s.version });
  let hash = 0;
  for (let i = 0; i < payload.length; i++) {
    hash = ((hash << 5) - hash + payload.charCodeAt(i)) | 0;
  }
  return String(hash);
}

function applyChecksum(s: Shadow): void {
  s.checksum = shadowChecksum({ ...s, checksum: "" });
}

/** Validate a shadow in sync. Returns true when shape + checksum are intact. */
function shadowIsIntact(s: Shadow): boolean {
  return ShadowSchema.safeParse(s).success && s.checksum === shadowChecksum({ ...s, checksum: "" });
}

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
    s = { meterId, desired: {}, reported: {}, desiredMeta: {}, reportedMeta: {}, version: 0, online: false, lastSeenAt: null, checksum: "" };
    applyChecksum(s);
    shadows.set(meterId, s);
    return s;
  }
  // #1303: validate on every read; on corruption, snapshot before/after,
  // reinitialise from on-chain state, publish the recovery result, and return
  // a clean shadow synchronously while async recovery completes in background.
  if (!shadowIsIntact(s) && !recovering.has(meterId)) {
    recovering.add(meterId);
    void recoverShadow(meterId, s);
    const clean = { meterId, desired: {}, reported: {}, desiredMeta: {}, reportedMeta: {}, version: 0, online: false, lastSeenAt: null, checksum: "" };
    applyChecksum(clean);
    shadows.set(meterId, clean);
    return clean;
  }
  return s;
}

/** #1288: structural integrity check run on every shadow read. */
export function validateShadowIntegrity(s: Shadow): string | null {
  if (!s || typeof s !== "object") return "shadow is not an object";
  if (typeof s.meterId !== "string" || !s.meterId) return "meterId missing";
  if (!s.desired || typeof s.desired !== "object" || Array.isArray(s.desired)) return "desired state corrupted";
  if (!s.reported || typeof s.reported !== "object" || Array.isArray(s.reported)) return "reported state corrupted";
  if (!s.desiredMeta || typeof s.desiredMeta !== "object") return "desiredMeta corrupted";
  if (!s.reportedMeta || typeof s.reportedMeta !== "object") return "reportedMeta corrupted";
  if (typeof s.version !== "number" || !Number.isFinite(s.version) || s.version < 0) return "version corrupted";
  if (typeof s.online !== "boolean") return "online flag corrupted";
  if (s.lastSeenAt !== null && typeof s.lastSeenAt !== "string") return "lastSeenAt corrupted";
  return null;
}

function snapshot(s: Shadow): Shadow {
  return JSON.parse(JSON.stringify(s)) as Shadow;
}

/**
 * #1288: rebuild a corrupted shadow from last known on-chain state
 * (get_usage + check_access), publish a recovery command and audit it.
 */
export async function recoverShadow(meterId: string, reason: string): Promise<Shadow> {
  const before = shadows.has(meterId) ? snapshot(shadows.get(meterId) as Shadow) : null;
  let usage: unknown = null;
  let active: unknown = null;
  try {
    const usageResult = await contractQuery("get_usage", [StellarSdk.nativeToScVal(meterId, { type: "symbol" })]);
    usage = StellarSdk.scValToNative(usageResult);
  } catch (err) {
    logger.warn("Shadow recovery: get_usage failed", { meterId, err });
  }
  try {
    const accessResult = await contractQuery("check_access", [StellarSdk.nativeToScVal(meterId, { type: "symbol" })]);
    active = StellarSdk.scValToNative(accessResult);
  } catch (err) {
    logger.warn("Shadow recovery: check_access failed", { meterId, err });
  }

  const now = Date.now();
  const at = new Date(now).toISOString();
  const fresh: Shadow = {
    meterId,
    desired: {},
    reported: { onChainUsage: usage, active },
    desiredMeta: {},
    reportedMeta: { onChainUsage: { updatedAt: now }, active: { updatedAt: now } },
    version: 0,
    online: false,
    lastSeenAt: null,
  };
  shadows.set(meterId, fresh);
  history.delete(meterId);
  log(meterId, { at, source: "sync", changes: fresh.reported, note: `self-heal recovery: ${reason}` });

  publishRecoveryResult(meterId, { meterId, recoveredAt: at, reason, usage, active });
  auditLog({
    timestamp: at,
    method: "SYSTEM",
    path: `shadow/recovery/${meterId}`,
    params: { meterId, reason, before, after: snapshot(fresh) },
    ip: "internal",
    keyHint: "self-heal",
  });
  recordMeterEventSafely({
    meterId,
    eventType: "shadow_recovery",
    dedupeKey: `shadow-recovery:${meterId}:${at}`,
    createdAt: at,
    payload: { reason, before, after: snapshot(fresh) },
  });
  return fresh;
}

/** #1288: read a shadow, validating integrity and self-healing on corruption. */
export async function readShadow(meterId: string): Promise<Shadow> {
  const s = getShadow(meterId);
  const problem = validateShadowIntegrity(s);
  if (!problem) return s;
  logger.warn("Corrupted meter shadow detected; recovering", { meterId, problem });
  return recoverShadow(meterId, problem);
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
  applyChecksum(s);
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
  applyChecksum(s);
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
  applyChecksum(s);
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
  applyChecksum(s);
  return { meterId, delta: d, version: s.version };
}

export function markOffline(meterId: string): void {
  const s = getShadow(meterId);
  s.online = false;
  applyChecksum(s);
}

/** Meter IDs that currently have a shadow (used by the twin divergence monitor, #1309). */
export function listShadowMeterIds(): string[] {
  return [...shadows.keys()];
}

export function getHistory(meterId: string, limit = 100): ShadowHistoryEntry[] {
  return (history.get(meterId) ?? []).slice(-limit).reverse();
}

/** #1303: recover a corrupted shadow by flushing and reinitialising from on-chain state. */
async function recoverShadow(meterId: string, corrupt: Shadow): Promise<void> {
  try {
    const before = { desired: corrupt.desired, reported: corrupt.reported, version: corrupt.version };
    const now = new Date().toISOString();
    auditLog({
      timestamp: now,
      method: "SYSTEM",
      path: `shadows/${meterId}`,
      params: { action: "shadow_recovery_before", meterId, before },
      ip: "-",
      keyHint: "",
    });

    // Flush the corrupted shadow.
    const flushed: Shadow = {
      meterId,
      desired: {},
      reported: {},
      desiredMeta: {},
      reportedMeta: {},
      version: 0,
      online: false,
      lastSeenAt: null,
      checksum: "",
    };
    applyChecksum(flushed);
    shadows.set(meterId, flushed);

    // Reinitialise from on-chain state (get_usage + check_access).
    let desired: ShadowState = {};
    let reported: ShadowState = {};
    const meterArg = StellarSdk.nativeToScVal(meterId, { type: "symbol" });
    try {
      const [usage, access] = await Promise.all([
        contractQuery("get_usage", [meterArg]),
        contractQuery("check_access", [meterArg]),
      ]);
      reported = { usage, access, recoveredAt: Date.now() };
      desired = { access };
    } catch (err) {
      logger.warn("Shadow on-chain reinit failed; leaving empty shadow", { meterId, error: err });
    }

    const recovered: Shadow = {
      ...flushed,
      desired,
      reported,
      version: 1,
      online: false,
      lastSeenAt: null,
      checksum: "",
    };
    applyChecksum(recovered);
    shadows.set(meterId, recovered);

    const after = { desired: recovered.desired, reported: recovered.reported, version: recovered.version };
    const now = new Date().toISOString();
    auditLog({
      timestamp: now,
      method: "SYSTEM",
      path: `shadows/${meterId}`,
      params: { action: "shadow_recovery_after", meterId, before, after },
      ip: "-",
      keyHint: "",
    });

    // Publish recovery result to the meter's recovery topic.
    try {
      const mqtt = getMqttClient();
      const payload = JSON.stringify({
        meterId,
        recovered: true,
        version: recovered.version,
        desired,
        reported,
        timestamp: Date.now(),
      });
      mqtt.publish(`solargrid/meters/${meterId}/recovery/result`, payload, { qos: 1 });
    } catch (err) {
      logger.warn("Failed to publish shadow recovery result", { meterId, error: err });
    }

    recordMeterEventSafely({
      meterId,
      eventType: "shadow_flush",
      dedupeKey: `shadow-recovery:${meterId}:${recovered.version}`,
      createdAt: new Date().toISOString(),
      payload: { version: recovered.version, reason: "corruption_recovery", before, after },
    });
  } catch (err) {
    logger.error("Shadow recovery failed", { meterId, error: err });
  } finally {
    recovering.delete(meterId);
  }
}

export function _resetShadows(): void {
  shadows.clear();
  history.clear();
}
