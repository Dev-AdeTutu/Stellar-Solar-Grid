/**
 * MQTT dead-letter queue (#1375).
 *
 * Inbound MQTT payloads that fail JSON parsing or schema validation used to be
 * dropped with a log line. They are now written to the `mqtt_dlq` SQLite table
 * so operators can inspect them, fix the root cause and replay them through the
 * full bridge pipeline (see routes/adminMqttDlq.ts).
 *
 * The database lives in the backend data dir (data/mqtt-dlq.sqlite by default),
 * which scripts/backup.sh snapshots and scripts/dr-drill.sh restore-validates.
 */
import path from "node:path";
import { mkdirSync } from "node:fs";
import Database from "better-sqlite3";
import { registerDatabase } from "./databaseLifecycle.js";
import { logger } from "./logger.js";
import { sendEmail } from "./mailer.js";
import { createAlert } from "./adminAlerts.js";

export type MqttDlqEntry = {
  id: number;
  topic: string;
  raw_payload: string;
  error: string;
  received_at: string;
  retried_at: string | null;
  retry_count: number;
};

/** Thrown by the bridge pipeline in replay mode when a payload is still unprocessable. */
export class MqttPayloadRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MqttPayloadRejectedError";
  }
}

const MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_LIST_LIMIT = 500;

function dbPath(): string {
  return process.env.MQTT_DLQ_DB_PATH ?? path.resolve(process.cwd(), "data", "mqtt-dlq.sqlite");
}

export function dlqAlertThreshold(): number {
  const n = Number(process.env.MQTT_DLQ_ALERT_THRESHOLD ?? 100);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 100;
}

let db: Database.Database | null = null;
/** True once the depth alert has fired; re-armed when depth drops below the threshold. */
let depthAlertActive = false;

function getDb(): Database.Database {
  if (db) return db;
  const file = dbPath();
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  db = new Database(file);
  if (file !== ":memory:") db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS mqtt_dlq (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      topic       TEXT NOT NULL,
      raw_payload TEXT NOT NULL,
      error       TEXT NOT NULL,
      received_at TEXT NOT NULL,
      retried_at  TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_mqtt_dlq_received_at ON mqtt_dlq (received_at DESC, id DESC);
  `);
  registerDatabase("mqtt-dlq", () => closeMqttDlq());
  return db;
}

export function closeMqttDlq(): void {
  if (db) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
  db = null;
}

/** Test helper: drop all rows and re-arm the depth alert. */
export function _resetMqttDlq(): void {
  getDb().exec("DELETE FROM mqtt_dlq");
  depthAlertActive = false;
}

export function getDlqDepth(): number {
  const row = getDb().prepare("SELECT COUNT(*) AS c FROM mqtt_dlq").get() as { c: number };
  return row.c;
}

/**
 * Persist an unprocessable payload. Never throws: the DLQ must not take the
 * bridge down, so storage failures are logged and swallowed.
 */
export function recordDlqEntry(input: { topic: string; rawPayload: string | Buffer; error: string; receivedAt?: Date }): MqttDlqEntry | null {
  try {
    let raw = typeof input.rawPayload === "string" ? input.rawPayload : input.rawPayload.toString("utf8");
    if (Buffer.byteLength(raw, "utf8") > MAX_PAYLOAD_BYTES) raw = raw.slice(0, MAX_PAYLOAD_BYTES);
    const receivedAt = (input.receivedAt ?? new Date()).toISOString();
    const result = getDb()
      .prepare("INSERT INTO mqtt_dlq (topic, raw_payload, error, received_at) VALUES (?, ?, ?, ?)")
      .run(input.topic, raw, input.error || "unknown error", receivedAt);
    logger.warn("MQTT payload written to dead-letter queue", { topic: input.topic, error: input.error, dlqId: Number(result.lastInsertRowid) });
    checkDepthAlert();
    return getDlqEntry(Number(result.lastInsertRowid));
  } catch (err) {
    logger.error("Failed to write MQTT payload to dead-letter queue", { topic: input.topic, err });
    return null;
  }
}

export function getDlqEntry(id: number): MqttDlqEntry | null {
  return (getDb().prepare("SELECT * FROM mqtt_dlq WHERE id = ?").get(id) as MqttDlqEntry | undefined) ?? null;
}

/** Newest first (received_at desc), offset-paginated. */
export function listDlqEntries(input: { limit?: number; offset?: number } = {}): { entries: MqttDlqEntry[]; total: number; limit: number; offset: number } {
  const limit = Math.min(MAX_LIST_LIMIT, Math.max(1, Math.floor(input.limit ?? 50)));
  const offset = Math.max(0, Math.floor(input.offset ?? 0));
  const entries = getDb()
    .prepare("SELECT * FROM mqtt_dlq ORDER BY received_at DESC, id DESC LIMIT ? OFFSET ?")
    .all(limit, offset) as MqttDlqEntry[];
  return { entries, total: getDlqDepth(), limit, offset };
}

/** Record a replay attempt; `error` is set when the payload was rejected again. */
export function markDlqRetried(id: number, outcome: { error?: string }, at = new Date()): MqttDlqEntry | null {
  const database = getDb();
  if (outcome.error) {
    database
      .prepare("UPDATE mqtt_dlq SET retried_at = ?, retry_count = retry_count + 1, error = ? WHERE id = ?")
      .run(at.toISOString(), outcome.error, id);
  } else {
    database.prepare("UPDATE mqtt_dlq SET retried_at = ?, retry_count = retry_count + 1 WHERE id = ?").run(at.toISOString(), id);
  }
  return getDlqEntry(id);
}

export function deleteDlqEntry(id: number): boolean {
  const deleted = getDb().prepare("DELETE FROM mqtt_dlq WHERE id = ?").run(id).changes > 0;
  if (deleted && getDlqDepth() < dlqAlertThreshold()) depthAlertActive = false;
  return deleted;
}

function checkDepthAlert(): void {
  const threshold = dlqAlertThreshold();
  const depth = getDlqDepth();
  if (depth < threshold) {
    depthAlertActive = false;
    return;
  }
  if (depthAlertActive) return;
  depthAlertActive = true;
  const message = `MQTT dead-letter queue depth is ${depth} (threshold ${threshold}). Inspect via GET /api/admin/mqtt/dlq.`;
  logger.error("MQTT DLQ depth threshold exceeded", { depth, threshold });
  try {
    createAlert({ id: `mqtt-dlq-depth:${Date.now()}`, type: "mqtt_dlq_depth", severity: "high", message });
  } catch (err) {
    logger.warn("Failed to create admin alert for MQTT DLQ depth", { err });
  }
  const to = process.env.ADMIN_ALERT_EMAIL;
  if (to) {
    void sendEmail({ to, subject: "[SolarGrid] MQTT dead-letter queue threshold exceeded", text: message }).catch((err) =>
      logger.error("Failed to send MQTT DLQ depth alert email", { err }),
    );
  } else {
    logger.warn("ADMIN_ALERT_EMAIL not set; MQTT DLQ depth alert email skipped", { depth, threshold });
  }
}
