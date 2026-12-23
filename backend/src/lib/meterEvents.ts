import path from "node:path";
import type Database from "better-sqlite3";
import { registerDatabase } from "./databaseLifecycle.js";
import { SqlitePool } from "./sqlitePool.js";
import { logger } from "./logger.js";
import { publishFleetEvent, type FleetEventType } from "./fleetEvents.js";

export type MeterEventType =
  | "payment"
  | "activation"
  | "deactivation"
  | "tamper_alert"
  | "firmware_update"
  | "shadow_flush"
  | "shadow_conflict"
  | "self_healing_recovery"
  | "self_healing_escalation"
  | "consumption_anomaly";

export type MeterEvent = {
  id: number;
  meter_id: string;
  event_type: MeterEventType;
  payload: Record<string, unknown>;
  created_at: string;
};

type MeterEventRow = Omit<MeterEvent, "payload"> & { payload_json: string };

const DB_PATH = process.env.METER_EVENTS_DB_PATH ?? path.resolve(process.cwd(), "data", "meter-events.sqlite");
const pool = new SqlitePool({
  filename: DB_PATH,
  min: Number(process.env.METER_EVENTS_POOL_MIN ?? 1),
  max: Number(process.env.METER_EVENTS_POOL_MAX ?? 5),
  onOpen: (database: Database) => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS meter_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        meter_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        dedupe_key TEXT UNIQUE,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_meter_events_meter_id_id
        ON meter_events (meter_id, id DESC);
    `);
  },
});

registerDatabase("meter-events", () => pool.drain());
pool.warm();

function decodeRow(row: MeterEventRow): MeterEvent {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.payload_json) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  } catch { /* tolerate an old malformed row without breaking the timeline */ }
  return { id: row.id, meter_id: row.meter_id, event_type: row.event_type, payload, created_at: row.created_at };
}

function encodeCursor(id: number): string {
  return Buffer.from(String(id), "utf8").toString("base64url");
}

export function decodeMeterEventCursor(cursor: string): number | null {
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    if (!/^\d+$/.test(decoded)) return null;
    const id = Number(decoded);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

export function recordMeterEvent(input: {
  meterId: string;
  eventType: MeterEventType;
  payload?: Record<string, unknown>;
  dedupeKey?: string;
  createdAt?: string;
}): MeterEvent | null {
  const meterId = input.meterId.trim();
  if (!meterId) throw new Error("meterId is required");
  const payloadJson = JSON.stringify(input.payload ?? {}, (_key, value) => typeof value === "bigint" ? value.toString() : value);
  const createdAt = input.createdAt ?? new Date().toISOString();
  const result = pool.withConnection((database) => database.prepare(`
    INSERT OR IGNORE INTO meter_events (meter_id, event_type, payload_json, dedupe_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(meterId, input.eventType, payloadJson, input.dedupeKey ?? null, createdAt));
  const id = Number(result.lastInsertRowid);
  if (!result.changes && input.dedupeKey) {
    const existing = pool.primaryDb().prepare("SELECT * FROM meter_events WHERE dedupe_key = ?").get(input.dedupeKey) as MeterEventRow | undefined;
    return existing ? decodeRow(existing) : null;
  }
  const row = pool.primaryDb().prepare("SELECT * FROM meter_events WHERE id = ?").get(id) as MeterEventRow | undefined;
  const fleetType = FLEET_EVENT_MAP[input.eventType];
  if (fleetType) {
    publishFleetEvent(fleetType, meterId, fleetSummary(input.eventType, meterId, input.payload), createdAt);
  }
  return row ? decodeRow(row) : null;
}

/** #1385 — meter events that are also pushed to the admin fleet stream. */
const FLEET_EVENT_MAP: Partial<Record<MeterEventType, FleetEventType>> = {
  payment: "payment_confirmed",
  deactivation: "meter_deactivated",
  tamper_alert: "tamper_alert",
  consumption_anomaly: "consumption_anomaly",
};

function fleetSummary(type: MeterEventType, meterId: string, payload?: Record<string, unknown>): string {
  switch (type) {
    case "payment":
      return `Payment confirmed for meter ${meterId}${payload?.amount !== undefined ? ` (${String(payload.amount)})` : ""}`;
    case "deactivation":
      return `Meter ${meterId} deactivated`;
    case "tamper_alert":
      return `Tamper alert on meter ${meterId}${payload?.reason ? `: ${String(payload.reason)}` : ""}`;
    case "consumption_anomaly":
      return `Unusual consumption on meter ${meterId}${payload?.energy_kwh !== undefined ? ` (${String(payload.energy_kwh)} kWh)` : ""}`;
    default:
      return `${type} on meter ${meterId}`;
  }
}

export function recordMeterEventSafely(input: Parameters<typeof recordMeterEvent>[0]): void {
  try {
    recordMeterEvent(input);
  } catch (error) {
    // Audit persistence is deliberately best-effort so it cannot roll back a
    // successful payment, device command, or firmware transition.
    logger.warn("Failed to persist meter event", { meterId: input.meterId, eventType: input.eventType, error });
  }
}

export function getMeterEvents(input: { meterId: string; limit?: number; before?: string; eventType?: MeterEventType }): {
  events: MeterEvent[];
  nextCursor: string | null;
  hasMore: boolean;
} {
  const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 50)));
  const beforeId = input.before ? decodeMeterEventCursor(input.before) : null;
  if (input.before && beforeId === null) throw new Error("Invalid before cursor");
  const typeFilter = input.eventType ? " AND event_type = ?" : "";
  const typeArgs: unknown[] = input.eventType ? [input.eventType] : [];
  const rows = (beforeId === null
    ? pool.primaryDb().prepare(`SELECT * FROM meter_events WHERE meter_id = ?${typeFilter} ORDER BY id DESC LIMIT ?`).all(input.meterId, ...typeArgs, limit + 1)
    : pool.primaryDb().prepare(`SELECT * FROM meter_events WHERE meter_id = ?${typeFilter} AND id < ? ORDER BY id DESC LIMIT ?`).all(input.meterId, ...typeArgs, beforeId, limit + 1)) as MeterEventRow[];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).map(decodeRow);
  return { events: page, nextCursor: hasMore && page.length ? encodeCursor(page[page.length - 1].id) : null, hasMore };
}

export function closeMeterEventsStore(): void {
  pool.drain();
}

export function initMeterEventsStore(): void {
  pool.primaryDb();
}
