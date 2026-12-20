/**
 * Meter device shadows (#1081, #1303). See backend/SHADOWS.md.
 *
 * Each meter keeps a `desired` state (written by the backend/users) and a
 * `reported` state (written by the device). While the device is offline the
 * desired changes accumulate; when it reconnects `syncOnConnect` returns the
 * delta to push. Conflicts are resolved per key using versioned timestamps.
 *
 * Self-healing integrity (#1303):
 * Every read validates the shadow against a strict Zod schema and SHA-256
 * checksum. When corruption is detected (e.g. concurrent desired/reported
 * writes across a network split), the shadow is flushed, reinitialized from
 * on-chain state (`get_usage` + `check_access`), published to
 * `solargrid/meters/{id}/recovery/result`, and recorded with before/after
 * snapshots in the audit trail.
 */

import crypto from "node:crypto";
import { z } from "zod";
import { auditLog } from "./audit.js";
import { logger } from "./logger.js";
import { recordMeterEventSafely } from "./meterEvents.js";

export type ShadowState = Record<string, unknown>;
export type ConflictStrategy = "desired_wins" | "reported_wins" | "latest_wins";

export interface KeyMeta {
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
  checksum: string;
}

export interface ShadowHistoryEntry {
  version: number;
  at: string;
  source: "desired" | "reported" | "sync" | "conflict" | "recovery";
  changes: ShadowState;
  note?: string;
}

export interface ShadowValidationResult {
  valid: boolean;
  reason?: "schema_invalid" | "checksum_mismatch";
  expectedChecksum?: string;
  actualChecksum?: string;
  issues?: string[];
}

export interface OnChainMeterState {
  usage: number | string;
  hasAccess: boolean;
}

export interface ShadowRecoveryResult {
  meterId: string;
  recovered: boolean;
  reason: string;
  topic: string;
  timestamp: string;
  onChainSynced: boolean;
  version: number;
  checksum: string;
  error?: string;
}

export interface ShadowRecoveryAuditRecord {
  meterId: string;
  reason: string;
  timestamp: string;
  topic: string;
  onChainSynced: boolean;
  before: unknown;
  after: Shadow;
  error?: string;
}

export interface ShadowRecoveryDeps {
  fetchOnChainState?: (meterId: string) => Promise<OnChainMeterState>;
  publishRecoveryResult?: (topic: string, payload: ShadowRecoveryResult) => Promise<void> | void;
  writeAuditTrail?: (record: ShadowRecoveryAuditRecord) => void;
}

export const KeyMetaSchema = z.object({
  updatedAt: z.number().finite().nonnegative(),
});

export const ShadowSchema = z.object({
  meterId: z.string().min(1),
  desired: z.record(z.string(), z.unknown()),
  reported: z.record(z.string(), z.unknown()),
  desiredMeta: z.record(z.string(), KeyMetaSchema),
  reportedMeta: z.record(z.string(), KeyMetaSchema),
  version: z.number().int().nonnegative(),
  online: z.boolean(),
  lastSeenAt: z.string().nullable(),
  checksum: z.string().regex(/^[0-9a-f]{64}$/),
});

const shadows = new Map<string, Shadow>();
const history = new Map<string, ShadowHistoryEntry[]>();
const recoveryAuditTrail = new Map<string, ShadowRecoveryAuditRecord[]>();
const inFlightRecoveries = new Map<string, Promise<ShadowRecoveryResult>>();
const MAX_HISTORY = 500;
const MAX_AUDIT_PER_METER = 100;
const FLOAT_EPSILON = 1e-9;

let recoveryDeps: ShadowRecoveryDeps = {};

export function configureShadowRecovery(deps: Partial<ShadowRecoveryDeps>): void {
  recoveryDeps = { ...recoveryDeps, ...deps };
}

export function resetShadowRecoveryConfig(): void {
  recoveryDeps = {};
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .filter((k) => record[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalStringify(record[k])}`)
    .join(",")}}`;
}

export function computeShadowChecksum(shadow: Omit<Shadow, "checksum">): string {
  const payload = canonicalStringify({
    meterId: shadow.meterId,
    desired: shadow.desired,
    reported: shadow.reported,
    desiredMeta: shadow.desiredMeta,
    reportedMeta: shadow.reportedMeta,
    version: shadow.version,
    online: shadow.online,
    lastSeenAt: shadow.lastSeenAt,
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function safeCloneSnapshot(value: unknown): unknown {
  try {
    return JSON.parse(
      JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v)),
    );
  } catch {
    return { unserializable: true, summary: String(value) };
  }
}

function createFreshShadow(meterId: string, version = 0, now = Date.now(), initialState?: ShadowState): Shadow {
  const desired: ShadowState = initialState ? { ...initialState } : {};
  const reported: ShadowState = initialState ? { ...initialState } : {};
  const desiredMeta: Record<string, KeyMeta> = {};
  const reportedMeta: Record<string, KeyMeta> = {};
  if (initialState) {
    for (const key of Object.keys(initialState)) {
      desiredMeta[key] = { updatedAt: now };
      reportedMeta[key] = { updatedAt: now };
    }
  }
  const base: Omit<Shadow, "checksum"> = {
    meterId,
    desired,
    reported,
    desiredMeta,
    reportedMeta,
    version,
    online: false,
    lastSeenAt: null,
  };
  return { ...base, checksum: computeShadowChecksum(base) };
}

function refreshChecksum(shadow: Shadow): Shadow {
  shadow.checksum = computeShadowChecksum(shadow);
  return shadow;
}

export function validateShadow(shadow: unknown): ShadowValidationResult {
  const parsed = ShadowSchema.safeParse(shadow);
  if (!parsed.success) {
    return {
      valid: false,
      reason: "schema_invalid",
      issues: parsed.error.issues.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`),
    };
  }

  const expectedChecksum = computeShadowChecksum(parsed.data);
  const actualChecksum = parsed.data.checksum;
  const expectedBuf = Buffer.from(expectedChecksum, "utf8");
  const actualBuf = Buffer.from(actualChecksum, "utf8");
  const matches = expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

  if (!matches) {
    return {
      valid: false,
      reason: "checksum_mismatch",
      expectedChecksum,
      actualChecksum,
    };
  }

  return { valid: true };
}

export function shadowRecoveryTopic(meterId: string): string {
  return `solargrid/meters/${meterId}/recovery/result`;
}

async function defaultFetchOnChainState(meterId: string): Promise<OnChainMeterState> {
  const [{ default: stellarModule }, StellarSdk] = await Promise.all([
    import("./stellar.js").then((m) => ({ default: m })),
    import("@stellar/stellar-sdk"),
  ]);
  const stellar = (stellarModule as unknown as {
    stellarService?: { query: (method: string, args: unknown[]) => Promise<unknown> };
  }).stellarService;
  if (!stellar || typeof stellar.query !== "function") {
    throw new Error("Stellar service unavailable for shadow reinitialization");
  }
  const meterArg = StellarSdk.nativeToScVal(meterId, { type: "string" });
  const [usageRaw, accessRaw] = await Promise.all([
    stellar.query("get_usage", [meterArg]),
    stellar.query("check_access", [meterArg]),
  ]);
  const usage = typeof usageRaw === "bigint" ? Number(usageRaw) : Number(usageRaw ?? 0);
  const hasAccess = Boolean(accessRaw);
  return { usage: Number.isFinite(usage) ? usage : 0, hasAccess };
}

async function defaultPublishRecoveryResult(topic: string, payload: ShadowRecoveryResult): Promise<void> {
  try {
    const mqttModule = await import("../iot/mqttClient.js");
    if (!mqttModule.isMqttConnected()) return;
    const client = mqttModule.getMqttClient();
    await new Promise<void>((resolve) => {
      client.publish(topic, JSON.stringify(payload), { qos: 1 }, (err) => {
        if (err) logger.warn("Failed to publish shadow recovery result", { topic, err });
        resolve();
      });
    });
  } catch (err) {
    logger.warn("Skipping MQTT shadow recovery publish", { topic, err });
  }
}

function recordRecoveryAudit(record: ShadowRecoveryAuditRecord, customWriter?: ShadowRecoveryDeps["writeAuditTrail"]): void {
  const existing = recoveryAuditTrail.get(record.meterId) ?? [];
  existing.push(record);
  if (existing.length > MAX_AUDIT_PER_METER) existing.shift();
  recoveryAuditTrail.set(record.meterId, existing);

  if (customWriter) {
    customWriter(record);
    return;
  }

  auditLog({
    timestamp: record.timestamp,
    method: "SYSTEM",
    path: `/iot/shadows/${record.meterId}/recovery`,
    params: {
      meterId: record.meterId,
      reason: record.reason,
      topic: record.topic,
      onChainSynced: record.onChainSynced,
      before: record.before,
      after: record.after,
      ...(record.error ? { error: record.error } : {}),
    },
    ip: "127.0.0.1",
    keyHint: "self-heal",
  });

  recordMeterEventSafely({
    meterId: record.meterId,
    eventType: "self_healing_recovery",
    createdAt: record.timestamp,
    payload: {
      reason: record.reason,
      onChainSynced: record.onChainSynced,
      before: record.before,
      after: record.after,
    },
  });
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

/**
 * Flushes a corrupted shadow, reinitializes it from on-chain state
 * (`get_usage` + `check_access`), publishes the recovery outcome to
 * `solargrid/meters/{id}/recovery/result`, and records before/after snapshots
 * in the audit trail (#1303).
 */
export async function recoverCorruptedShadow(
  meterId: string,
  options: {
    beforeSnapshot?: unknown;
    reason?: string;
    deps?: ShadowRecoveryDeps;
    now?: number;
  } = {},
): Promise<{ shadow: Shadow; result: ShadowRecoveryResult }> {
  const now = options.now ?? Date.now();
  const timestamp = new Date(now).toISOString();
  const topic = shadowRecoveryTopic(meterId);
  const reason = options.reason ?? "corrupted_shadow";
  const before = options.beforeSnapshot !== undefined
    ? safeCloneSnapshot(options.beforeSnapshot)
    : safeCloneSnapshot(shadows.get(meterId));

  const mergedDeps: ShadowRecoveryDeps = { ...recoveryDeps, ...(options.deps ?? {}) };
  const fetcher = mergedDeps.fetchOnChainState ?? defaultFetchOnChainState;
  const publisher = mergedDeps.publishRecoveryResult ?? defaultPublishRecoveryResult;

  const priorVersion = typeof (shadows.get(meterId) as Partial<Shadow> | undefined)?.version === "number"
    && Number.isInteger((shadows.get(meterId) as Partial<Shadow>).version)
    && ((shadows.get(meterId) as Partial<Shadow>).version ?? 0) >= 0
    ? ((shadows.get(meterId) as Shadow).version + 1)
    : 1;

  // Flush the corrupted entry immediately.
  shadows.delete(meterId);

  let onChainSynced = false;
  let errorMessage: string | undefined;
  let hydratedState: ShadowState | undefined;

  try {
    const chainState = await fetcher(meterId);
    hydratedState = {
      usage: chainState.usage,
      active: chainState.hasAccess,
    };
    onChainSynced = true;
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : String(err);
    logger.warn("Shadow on-chain reinitialization failed; using clean baseline shadow", {
      meterId,
      error: errorMessage,
    });
  }

  const rebuilt = createFreshShadow(meterId, priorVersion, now, hydratedState);
  shadows.set(meterId, rebuilt);

  const list = history.get(meterId) ?? [];
  list.push({
    version: rebuilt.version,
    at: timestamp,
    source: "recovery",
    changes: hydratedState ?? {},
    note: `auto-cleared corrupted shadow (${reason})`,
  });
  if (list.length > MAX_HISTORY) list.shift();
  history.set(meterId, list);

  const result: ShadowRecoveryResult = {
    meterId,
    recovered: true,
    reason,
    topic,
    timestamp,
    onChainSynced,
    version: rebuilt.version,
    checksum: rebuilt.checksum,
    ...(errorMessage ? { error: errorMessage } : {}),
  };

  try {
    await publisher(topic, result);
  } catch (err) {
    logger.warn("Failed to publish shadow recovery notification", { meterId, topic, err });
  }

  recordRecoveryAudit(
    {
      meterId,
      reason,
      timestamp,
      topic,
      onChainSynced,
      before,
      after: safeCloneSnapshot(rebuilt) as Shadow,
      ...(errorMessage ? { error: errorMessage } : {}),
    },
    mergedDeps.writeAuditTrail,
  );

  return { shadow: rebuilt, result };
}

/**
 * Validates the shadow on read. If corruption is detected, flushes and
 * reinitializes from on-chain state (`get_usage` + `check_access`), publishes
 * the recovery result, and records before/after snapshots in the audit trail.
 */
export async function getShadowValidated(
  meterId: string,
  deps?: ShadowRecoveryDeps,
  now = Date.now(),
): Promise<{ shadow: Shadow; recovered: boolean; recovery?: ShadowRecoveryResult }> {
  const existing = shadows.get(meterId);
  if (!existing) {
    const fresh = createFreshShadow(meterId, 0, now);
    shadows.set(meterId, fresh);
    return { shadow: fresh, recovered: false };
  }

  const validation = validateShadow(existing);
  if (validation.valid) {
    return { shadow: existing, recovered: false };
  }

  const reason = validation.reason === "checksum_mismatch"
    ? "checksum_mismatch"
    : `schema_invalid:${(validation.issues ?? []).join("; ")}`;

  const { shadow, result } = await recoverCorruptedShadow(meterId, {
    beforeSnapshot: existing,
    reason,
    deps,
    now,
  });

  return { shadow, recovered: true, recovery: result };
}

export function getShadow(meterId: string): Shadow {
  const existing = shadows.get(meterId);
  if (!existing) {
    const fresh = createFreshShadow(meterId);
    shadows.set(meterId, fresh);
    return fresh;
  }

  const validation = validateShadow(existing);
  if (validation.valid) {
    return existing;
  }

  const beforeSnapshot = safeCloneSnapshot(existing);
  const reason = validation.reason === "checksum_mismatch"
    ? "checksum_mismatch"
    : `schema_invalid:${(validation.issues ?? []).join("; ")}`;

  // Flush synchronously so callers never observe corrupted state, and trigger
  // asynchronous on-chain reinitialization + MQTT publish + audit trail.
  const flushed = createFreshShadow(meterId, 1);
  shadows.set(meterId, flushed);

  if (!inFlightRecoveries.has(meterId)) {
    const promise = recoverCorruptedShadow(meterId, { beforeSnapshot, reason })
      .then((res) => res.result)
      .finally(() => {
        inFlightRecoveries.delete(meterId);
      });
    inFlightRecoveries.set(meterId, promise);
  }

  return flushed;
}

function log(meterId: string, entry: Omit<ShadowHistoryEntry, "version">): void {
  const s = getShadow(meterId);
  s.version += 1;
  refreshChecksum(s);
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
  refreshChecksum(s);
  log(meterId, { at: new Date(now).toISOString(), source: "desired", changes: patch });
  return { shadow: s, delta: delta(meterId), pending: !s.online };
}

/**
 * Device reports its state. A reported key that differs from a desired key is a
 * conflict; it is resolved using `strategy`:
 *   - desired_wins  — keep desired, device must converge (default)
 *   - reported_wins — adopt the device value into desired (e.g. manual override at the meter)
 *   - latest_wins   — whichever side was written most recently wins
 */
export function updateReported(meterId: string, patch: ShadowState, strategy: ConflictStrategy = "desired_wins", now = Date.now()) {
  const s = getShadow(meterId);
  apply(s.reported, s.reportedMeta, patch, now);
  s.online = true;
  s.lastSeenAt = new Date(now).toISOString();
  refreshChecksum(s);
  log(meterId, { at: s.lastSeenAt, source: "reported", changes: patch });
  const conflicts = resolveConflicts(meterId, Object.keys(patch), strategy, now);
  return { shadow: s, delta: delta(meterId), conflicts };
}

function resolveConflicts(meterId: string, keys: string[], strategy: ConflictStrategy, now: number) {
  const s = getShadow(meterId);
  const resolved: { key: string; desired: unknown; reported: unknown; winner: "desired" | "reported" }[] = [];
  for (const k of keys) {
    if (!(k in s.desired) || valuesEqual(s.desired[k], s.reported[k])) continue;
    const reportedNewer = (s.reportedMeta[k]?.updatedAt ?? 0) > (s.desiredMeta[k]?.updatedAt ?? 0);
    const winner = strategy === "reported_wins" || (strategy === "latest_wins" && reportedNewer) ? "reported" : "desired";
    resolved.push({ key: k, desired: s.desired[k], reported: s.reported[k], winner });
    if (winner === "reported") {
      s.desired[k] = s.reported[k];
      s.desiredMeta[k] = { updatedAt: now };
    }
  }
  if (resolved.length) {
    refreshChecksum(s);
    log(meterId, { at: new Date(now).toISOString(), source: "conflict", changes: Object.fromEntries(resolved.map((r) => [r.key, r.winner === "desired" ? r.desired : r.reported])), note: `strategy=${strategy}` });
  }
  return resolved;
}

/** Called when a meter comes online: returns the desired delta to push to the device. */
export function syncOnConnect(meterId: string, now = Date.now()) {
  const s = getShadow(meterId);
  s.online = true;
  s.lastSeenAt = new Date(now).toISOString();
  refreshChecksum(s);
  const d = delta(meterId);
  log(meterId, { at: s.lastSeenAt, source: "sync", changes: d, note: `${Object.keys(d).length} pending key(s) pushed` });
  recordMeterEventSafely({ meterId, eventType: "shadow_flush", dedupeKey: `shadow-flush:${meterId}:${s.version}`, createdAt: s.lastSeenAt, payload: { version: s.version, flushedKeys: Object.keys(d) } });
  return { meterId, delta: d, version: s.version };
}

export function markOffline(meterId: string): void {
  const s = getShadow(meterId);
  s.online = false;
  refreshChecksum(s);
}

/** Meter IDs that currently have a shadow (used by the twin divergence monitor, #1309). */
export function listShadowMeterIds(): string[] {
  return [...shadows.keys()];
}

export function getHistory(meterId: string, limit = 100): ShadowHistoryEntry[] {
  return (history.get(meterId) ?? []).slice(-limit).reverse();
}

export function getShadowRecoveryAuditLog(meterId: string): ShadowRecoveryAuditRecord[] {
  return [...(recoveryAuditTrail.get(meterId) ?? [])];
}

/** Test-only helper to inject a raw/corrupted shadow entry directly into the store. */
export function _setRawShadowForTest(meterId: string, raw: unknown): void {
  shadows.set(meterId, raw as Shadow);
}

export function _resetShadows(): void {
  shadows.clear();
  history.clear();
  recoveryAuditTrail.clear();
  inFlightRecoveries.clear();
}
