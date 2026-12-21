/**
 * Post-recovery smoke test (#1377).
 *
 * Self-healing used to mark a recovery complete as soon as the restart command
 * was acknowledged. Now every recovery opens a verification window of
 * RECOVERY_VERIFY_TIMEOUT_MS (default 60 s) during which the recovered meter
 * must send BOTH a heartbeat and a valid usage payload:
 *
 *   pending ──(heartbeat + usage in window)──▶ verified
 *   pending ──(timeout, a signal missing)───▶ unverified ──▶ escalated (technician notified)
 *
 * Every transition is written to the audit trail with the recovery command
 * timestamp and both confirmation timestamps. Bridge-level recoveries (no
 * specific meter) use meterId "*", which any meter's signals satisfy.
 */
import { logger } from "../lib/logger.js";
import { recordAudit } from "../lib/auditTrail.js";
import { recordMeterEventSafely } from "../lib/meterEvents.js";
import { createAlert } from "../lib/adminAlerts.js";
import { sendEmail } from "../lib/mailer.js";

export type RecoveryStatus = "pending" | "verified" | "unverified" | "escalated";
export type RecoverySignal = "heartbeat" | "usage";

export interface RecoveryRecord {
  id: string;
  meterId: string;
  action: string;
  status: RecoveryStatus;
  commandAt: number;
  deadline: number;
  heartbeatAt: number | null;
  usageAt: number | null;
  verifiedAt: number | null;
  escalatedAt: number | null;
  transitions: { status: RecoveryStatus; at: number }[];
}

export const ANY_METER = "*";
const MAX_RECORDS = 1_000;

export function recoveryVerifyTimeoutMs(): number {
  const n = Number(process.env.RECOVERY_VERIFY_TIMEOUT_MS ?? 60_000);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 60_000;
}

const records = new Map<string, RecoveryRecord>();
const timers = new Map<string, NodeJS.Timeout>();
let seq = 0;

function snapshot(r: RecoveryRecord): RecoveryRecord {
  return { ...r, transitions: [...r.transitions] };
}

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function audit(record: RecoveryRecord): void {
  try {
    recordAudit({
      providerId: "system",
      action: `self_healing_recovery_${record.status}`,
      actor: "self-healing",
      meterId: record.meterId === ANY_METER ? null : record.meterId,
      details: {
        recoveryId: record.id,
        action: record.action,
        status: record.status,
        recoveryCommandAt: iso(record.commandAt),
        heartbeatAt: iso(record.heartbeatAt),
        usageAt: iso(record.usageAt),
        deadline: iso(record.deadline),
      },
    });
  } catch (err) {
    logger.warn("Failed to write recovery verification audit entry", { recoveryId: record.id, err });
  }
}

function transition(record: RecoveryRecord, status: RecoveryStatus, at: number): void {
  record.status = status;
  record.transitions.push({ status, at });
  audit(record);
}

/** Open a verification window after a recovery command was published. */
export function startRecoveryVerification(input: { meterId?: string; action: string; commandAt?: number; timeoutMs?: number }): RecoveryRecord {
  const commandAt = input.commandAt ?? Date.now();
  const timeoutMs = input.timeoutMs ?? recoveryVerifyTimeoutMs();
  const record: RecoveryRecord = {
    id: `rec-${commandAt}-${++seq}`,
    meterId: input.meterId?.trim() || ANY_METER,
    action: input.action,
    status: "pending",
    commandAt,
    deadline: commandAt + timeoutMs,
    heartbeatAt: null,
    usageAt: null,
    verifiedAt: null,
    escalatedAt: null,
    transitions: [],
  };
  records.set(record.id, record);
  if (records.size > MAX_RECORDS) {
    for (const [id, r] of records) {
      if (r.status !== "pending") {
        records.delete(id);
        break;
      }
    }
  }
  transition(record, "pending", commandAt);
  const timer = setTimeout(() => {
    void expire(record.id);
  }, timeoutMs);
  timer.unref?.();
  timers.set(record.id, timer);
  logger.info("Recovery verification window opened", { recoveryId: record.id, meterId: record.meterId, timeoutMs });
  return snapshot(record);
}

/**
 * Called by the MQTT bridge for every valid heartbeat / usage payload. Moves
 * matching pending recoveries to `verified` once both signals arrived.
 */
export function noteRecoverySignal(meterId: string | undefined, kind: RecoverySignal, at = Date.now()): void {
  if (!meterId || records.size === 0) return;
  for (const record of records.values()) {
    if (record.status !== "pending") continue;
    if (record.meterId !== ANY_METER && record.meterId !== meterId) continue;
    if (at < record.commandAt || at > record.deadline) continue;
    if (kind === "heartbeat" && record.heartbeatAt === null) record.heartbeatAt = at;
    if (kind === "usage" && record.usageAt === null) record.usageAt = at;
    if (record.heartbeatAt !== null && record.usageAt !== null) {
      clearTimer(record.id);
      record.verifiedAt = at;
      transition(record, "verified", at);
      recordMeterEventSafely({
        meterId: meterId,
        eventType: "self_healing_recovery",
        dedupeKey: `recovery-verified:${record.id}`,
        payload: { recoveryId: record.id, status: "verified", action: record.action, recoveryCommandAt: iso(record.commandAt), heartbeatAt: iso(record.heartbeatAt), usageAt: iso(record.usageAt) },
      });
      logger.info("Recovery verified: meter is fully operational", { recoveryId: record.id, meterId });
    }
  }
}

async function notifyTechnician(record: RecoveryRecord): Promise<void> {
  const missing = [record.heartbeatAt === null ? "heartbeat" : null, record.usageAt === null ? "usage payload" : null].filter(Boolean).join(" and ");
  const message = `Recovery ${record.id} (${record.action}) for meter ${record.meterId} is unverified: no ${missing} within ${record.deadline - record.commandAt}ms of the recovery command.`;
  try {
    createAlert({
      id: `recovery-unverified:${record.id}`,
      meter_id: record.meterId === ANY_METER ? null : record.meterId,
      type: "recovery_unverified",
      severity: "high",
      message,
    });
  } catch (err) {
    logger.warn("Failed to create technician alert for unverified recovery", { recoveryId: record.id, err });
  }
  const to = process.env.TECHNICIAN_ALERT_EMAIL;
  if (to) {
    try {
      await sendEmail({ to, subject: `[SolarGrid] Unverified recovery for meter ${record.meterId}`, text: message });
    } catch (err) {
      logger.error("Failed to email technician about unverified recovery", { recoveryId: record.id, err });
    }
  }
  recordMeterEventSafely({
    meterId: record.meterId === ANY_METER ? "bridge" : record.meterId,
    eventType: "self_healing_escalation",
    dedupeKey: `recovery-unverified:${record.id}`,
    payload: { recoveryId: record.id, status: "unverified", action: record.action, recoveryCommandAt: iso(record.commandAt), heartbeatAt: iso(record.heartbeatAt), usageAt: iso(record.usageAt) },
  });
}

async function expire(id: string, at = Date.now()): Promise<void> {
  timers.delete(id);
  const record = records.get(id);
  if (!record || record.status !== "pending") return;
  transition(record, "unverified", at);
  logger.warn("Recovery unverified: meter did not confirm heartbeat and usage in time", {
    recoveryId: record.id,
    meterId: record.meterId,
    heartbeatAt: iso(record.heartbeatAt),
    usageAt: iso(record.usageAt),
  });
  await notifyTechnician(record);
  record.escalatedAt = Date.now();
  transition(record, "escalated", record.escalatedAt);
}

function clearTimer(id: string): void {
  const t = timers.get(id);
  if (t) clearTimeout(t);
  timers.delete(id);
}

export function getRecoveryRecord(id: string): RecoveryRecord | null {
  const r = records.get(id);
  return r ? snapshot(r) : null;
}

export function listRecoveryRecords(): RecoveryRecord[] {
  return [...records.values()].map(snapshot).reverse();
}

export function _resetRecoveryVerification(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  records.clear();
}
