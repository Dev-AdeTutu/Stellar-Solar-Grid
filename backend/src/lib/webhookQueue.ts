/**
 * #1383 — Durable webhook delivery queue with exponential back-off and
 * dead-lettering.
 *
 * Every dispatch is written to the `webhook_queue` table *before* the HTTP
 * call is made, so a crash or a provider outage never silently drops a
 * notification. Failed deliveries are retried on a fixed schedule
 * (1m → 5m → 15m → 1h → 6h, ±10% jitter). After the fifth failed retry the
 * row is marked `failed` and an admin notification email is sent. Admins can
 * inspect the queue and force an immediate retry via the admin routes.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { logger } from "./logger.js";
import { sendEmail } from "./mailer.js";
import { webhookDeliveryLatency } from "./metrics.js";
import { SIGNATURE_HEADER, signWebhookPayload } from "./webhookSignature.js";
import { registerDatabase } from "./databaseLifecycle.js";

export type WebhookQueueStatus = "pending" | "delivering" | "delivered" | "failed";

export interface WebhookQueueRow {
  id: number;
  url: string;
  event_type: string;
  payload: string;
  status: WebhookQueueStatus;
  attempt_count: number;
  next_attempt_at: number | null;
  last_error: string | null;
  created_at: string;
  correlation_id: string | null;
}

/** Delay (ms) before attempt N+1 after N failed attempts. */
export const RETRY_SCHEDULE_MS = [
  60_000, // 1 min
  5 * 60_000, // 5 min
  15 * 60_000, // 15 min
  60 * 60_000, // 1 hr
  6 * 60 * 60_000, // 6 hr
] as const;

/** Scheduled retries after the initial dispatch (one per schedule step). */
export const MAX_RETRIES = RETRY_SCHEDULE_MS.length;
export const JITTER_RATIO = 0.1;
const POLL_INTERVAL_MS = Number(process.env.WEBHOOK_QUEUE_POLL_MS ?? 15_000);
const REQUEST_TIMEOUT_MS = 10_000;

const DB_PATH =
  process.env.WEBHOOKS_DB_PATH ?? path.resolve(process.cwd(), "data", "webhooks.sqlite");

let db: Database.Database | undefined;
let pollTimer: NodeJS.Timeout | null = null;
const inFlight = new Set<number>();

function getDb(): Database.Database {
  if (db) return db;
  if (DB_PATH !== ":memory:") fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER,
      last_error TEXT,
      created_at TEXT NOT NULL,
      correlation_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_queue_due
      ON webhook_queue (status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_webhook_queue_event_type
      ON webhook_queue (event_type);
  `);
  // Rows left mid-delivery by a crash are put back on the schedule.
  db.prepare(
    "UPDATE webhook_queue SET status = 'pending', next_attempt_at = COALESCE(next_attempt_at, ?) WHERE status = 'delivering'",
  ).run(Date.now());
  registerDatabase("webhook_queue", () => closeWebhookQueue());
  return db;
}

export function closeWebhookQueue(): void {
  stopWebhookQueueWorker();
  if (db?.open) db.close();
  db = undefined;
}

/**
 * Compute the back-off delay after `failedAttempts` failures, with ±10%
 * jitter. `random` is injectable for deterministic tests.
 */
export function computeBackoffMs(failedAttempts: number, random: () => number = Math.random): number {
  const idx = Math.min(Math.max(failedAttempts, 1), RETRY_SCHEDULE_MS.length) - 1;
  const base = RETRY_SCHEDULE_MS[idx];
  const jitter = (random() * 2 - 1) * JITTER_RATIO; // [-0.1, +0.1)
  return Math.round(base * (1 + jitter));
}

/** Best-effort extraction of an event type from a JSON payload. */
export function inferEventType(payload: string): string {
  try {
    const parsed = JSON.parse(payload);
    const t = parsed?.event_type ?? parsed?.event ?? parsed?.type;
    if (typeof t === "string" && t.length > 0) return t.slice(0, 100);
  } catch {
    /* non-JSON payload */
  }
  return "unknown";
}

function lookupSecret(url: string): string | null {
  try {
    const row = getDb().prepare("SELECT secret FROM webhooks WHERE url = ?").get(url) as
      | { secret: string | null }
      | undefined;
    if (row?.secret) return row.secret;
  } catch {
    /* webhooks table may not exist yet */
  }
  return process.env.WEBHOOK_SECRET ?? null;
}

/** Mirror each attempt into the registry's delivery log when the URL is registered. */
function recordRegistryDelivery(url: string, succeeded: boolean, httpStatus: number | null, error: string | null): void {
  try {
    const database = getDb();
    const hook = database.prepare("SELECT id FROM webhooks WHERE url = ?").get(url) as { id: number } | undefined;
    if (!hook) return;
    const at = new Date().toISOString();
    database
      .prepare(
        "INSERT INTO webhook_deliveries (webhook_id, attempted_at, status, http_status, error) VALUES (?, ?, ?, ?, ?)",
      )
      .run(hook.id, at, succeeded ? "success" : "failed", httpStatus, error);
    database
      .prepare(
        `UPDATE webhooks SET last_triggered_at = ?${succeeded ? "" : ", failure_count = failure_count + 1"} WHERE id = ?`,
      )
      .run(at, hook.id);
  } catch {
    /* registry tables not initialised — nothing to mirror */
  }
}

function getRow(id: number): WebhookQueueRow | undefined {
  return getDb().prepare("SELECT * FROM webhook_queue WHERE id = ?").get(id) as WebhookQueueRow | undefined;
}

async function notifyAdminOfFailure(row: WebhookQueueRow): Promise<void> {
  const to = process.env.ADMIN_ALERT_EMAIL ?? process.env.ADMIN_EMAIL;
  if (!to) {
    logger.warn("Webhook dead-lettered but ADMIN_ALERT_EMAIL is not configured", { id: row.id });
    return;
  }
  try {
    await sendEmail({
      to,
      subject: `[SolarGrid] Webhook delivery failed permanently (#${row.id})`,
      text: [
        `A webhook delivery exhausted all ${MAX_RETRIES} retries and was marked failed.`,
        "",
        `Queue id:   ${row.id}`,
        `URL:        ${row.url}`,
        `Event type: ${row.event_type}`,
        `Created:    ${row.created_at}`,
        `Last error: ${row.last_error ?? "n/a"}`,
        "",
        `Retry manually: POST /api/admin/webhooks/queue/${row.id}/retry`,
      ].join("\n"),
    });
  } catch (err: any) {
    logger.error("Failed to send webhook dead-letter admin email", { id: row.id, error: err?.message });
  }
}

/** Perform one HTTP delivery attempt for a queued row and update its state. */
export async function attemptDelivery(id: number): Promise<WebhookQueueRow | undefined> {
  if (inFlight.has(id)) return getRow(id);
  const row = getRow(id);
  if (!row || row.status === "delivered") return row;

  inFlight.add(id);
  const database = getDb();
  database.prepare("UPDATE webhook_queue SET status = 'delivering' WHERE id = ?").run(id);

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (row.correlation_id) headers["X-Request-ID"] = row.correlation_id;
  headers["X-Webhook-Event"] = row.event_type;
  headers["X-Webhook-Delivery"] = String(row.id);
  const secret = lookupSecret(row.url);
  if (secret) headers[SIGNATURE_HEADER] = signWebhookPayload(secret, row.payload);

  const started = Date.now();
  const attemptCount = row.attempt_count + 1;
  let httpStatus: number | null = null;
  try {
    const response = await fetch(row.url, {
      method: "POST",
      headers,
      body: row.payload,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    httpStatus = response.status;
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);

    webhookDeliveryLatency.observe({ event_type: row.event_type, outcome: "success" }, Date.now() - started);
    database
      .prepare(
        "UPDATE webhook_queue SET status = 'delivered', attempt_count = ?, next_attempt_at = NULL, last_error = NULL WHERE id = ?",
      )
      .run(attemptCount, id);
    recordRegistryDelivery(row.url, true, httpStatus, null);
  } catch (err: any) {
    webhookDeliveryLatency.observe({ event_type: row.event_type, outcome: "failure" }, Date.now() - started);
    const message = String(err?.message ?? err).slice(0, 1000);
    recordRegistryDelivery(row.url, false, httpStatus, message);
    // attempt_count includes the initial dispatch; fail once all scheduled
    // retries have also failed.
    if (attemptCount > MAX_RETRIES) {
      database
        .prepare(
          "UPDATE webhook_queue SET status = 'failed', attempt_count = ?, next_attempt_at = NULL, last_error = ? WHERE id = ?",
        )
        .run(attemptCount, message, id);
      logger.error("Webhook delivery dead-lettered after max attempts", {
        id,
        url: row.url,
        eventType: row.event_type,
        attempts: attemptCount,
        error: message,
      });
      const failed = getRow(id);
      if (failed) void notifyAdminOfFailure(failed);
    } else {
      const nextAt = Date.now() + computeBackoffMs(attemptCount);
      database
        .prepare(
          "UPDATE webhook_queue SET status = 'pending', attempt_count = ?, next_attempt_at = ?, last_error = ? WHERE id = ?",
        )
        .run(attemptCount, nextAt, message, id);
      logger.warn("Webhook delivery failed, retry scheduled", {
        id,
        url: row.url,
        attempt: attemptCount,
        nextAttemptAt: new Date(nextAt).toISOString(),
        error: message,
      });
    }
  } finally {
    inFlight.delete(id);
  }
  return getRow(id);
}

/**
 * Persist a webhook dispatch and make the first delivery attempt.
 * The row is committed to SQLite before any network I/O happens.
 */
export async function enqueueWebhook(
  url: string,
  payload: string,
  options: { eventType?: string; correlationId?: string } = {},
): Promise<WebhookQueueRow | undefined> {
  const eventType = options.eventType ?? inferEventType(payload);
  const info = getDb()
    .prepare(
      `INSERT INTO webhook_queue (url, event_type, payload, status, attempt_count, next_attempt_at, created_at, correlation_id)
       VALUES (?, ?, ?, 'pending', 0, ?, ?, ?)`,
    )
    .run(url, eventType, payload, Date.now(), new Date().toISOString(), options.correlationId ?? null);
  ensureWebhookQueueWorker();
  return attemptDelivery(Number(info.lastInsertRowid));
}

/** Deliver every pending row whose next_attempt_at has passed. */
export async function processDueWebhooks(now: number = Date.now()): Promise<number> {
  const due = getDb()
    .prepare(
      "SELECT id FROM webhook_queue WHERE status = 'pending' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 100",
    )
    .all(now) as { id: number }[];
  await Promise.allSettled(due.map((r) => attemptDelivery(r.id)));
  return due.length;
}

export function listWebhookQueue(
  filters: { status?: string; eventType?: string; limit?: number; offset?: number } = {},
): { total: number; items: WebhookQueueRow[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters.status) {
    where.push("status = ?");
    params.push(filters.status);
  }
  if (filters.eventType) {
    where.push("event_type = ?");
    params.push(filters.eventType);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(200, Math.max(1, filters.limit ?? 50));
  const offset = Math.max(0, filters.offset ?? 0);
  const database = getDb();
  const { total } = database.prepare(`SELECT COUNT(*) AS total FROM webhook_queue ${clause}`).get(...params) as {
    total: number;
  };
  const items = database
    .prepare(`SELECT * FROM webhook_queue ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as WebhookQueueRow[];
  return { total, items };
}

/** Reset attempt_count and fire the delivery immediately. */
export async function retryWebhookNow(id: number): Promise<WebhookQueueRow | undefined> {
  const row = getRow(id);
  if (!row) return undefined;
  getDb()
    .prepare(
      "UPDATE webhook_queue SET status = 'pending', attempt_count = 0, next_attempt_at = ?, last_error = NULL WHERE id = ?",
    )
    .run(Date.now(), id);
  return attemptDelivery(id);
}

export function ensureWebhookQueueWorker(): void {
  if (pollTimer || process.env.NODE_ENV === "test") return;
  pollTimer = setInterval(() => {
    processDueWebhooks().catch((err) =>
      logger.error("Webhook queue worker tick failed", { error: err?.message }),
    );
  }, POLL_INTERVAL_MS);
  pollTimer.unref?.();
}

export function stopWebhookQueueWorker(): void {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

export const WEBHOOK_QUEUE_STATUSES: readonly WebhookQueueStatus[] = [
  "pending",
  "delivering",
  "delivered",
  "failed",
];
