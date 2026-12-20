/**
 * Meter payment history from indexed meter_events (#1411).
 */
import path from "node:path";
import { mkdirSync } from "node:fs";
import Database from "better-sqlite3";
import { registerDatabase } from "./databaseLifecycle.js";

const DB_PATH =
  process.env.METER_EVENTS_DB_PATH ?? path.resolve(process.cwd(), "data", "meter-events.sqlite");

export type PaymentRecord = {
  payment_id: string;
  amount_stroops: string;
  plan: string;
  tx_hash: string;
  paid_at: string;
};

let db: Database.Database | null = null;

function getDb(): Database.Database {
  if (db) return db;
  if (DB_PATH !== ":memory:") mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS meter_events (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      meter_id   TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload    TEXT NOT NULL,
      tx_hash    TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_meter_events_tx ON meter_events(meter_id, event_type, tx_hash);
    CREATE INDEX IF NOT EXISTS idx_meter_events_meter ON meter_events(meter_id, event_type, id);
  `);
  return db;
}

registerDatabase("meter-events", () => {
  db?.close();
  db = null;
});

export function recordPaymentEvent(e: {
  meter_id: string;
  amount_stroops: string | number | bigint;
  plan: string;
  tx_hash: string;
  paid_at?: string;
}): void {
  getDb()
    .prepare(
      `INSERT OR IGNORE INTO meter_events (meter_id, event_type, payload, tx_hash, created_at) VALUES (?, 'payment:received', ?, ?, ?)`,
    )
    .run(
      e.meter_id,
      JSON.stringify({ amount_stroops: String(e.amount_stroops), plan: e.plan }),
      e.tx_hash,
      e.paid_at ?? new Date().toISOString(),
    );
}

/** Newest first; cursor is the last payment_id seen. */
export function listPayments(
  meterId: string,
  limit: number,
  cursor?: string,
): { payments: PaymentRecord[]; next_cursor: string | null } {
  const cursorId = cursor ? Number(cursor) : Number.MAX_SAFE_INTEGER;
  const rows = getDb()
    .prepare(
      `SELECT id, payload, tx_hash, created_at FROM meter_events
       WHERE meter_id = ? AND event_type = 'payment:received' AND id < ?
       ORDER BY id DESC LIMIT ?`,
    )
    .all(meterId, Number.isFinite(cursorId) ? cursorId : Number.MAX_SAFE_INTEGER, limit + 1) as {
    id: number;
    payload: string;
    tx_hash: string | null;
    created_at: string;
  }[];

  const page = rows.slice(0, limit);
  const payments = page.map((r) => {
    const p = JSON.parse(r.payload) as { amount_stroops?: string; plan?: string };
    return {
      payment_id: String(r.id),
      amount_stroops: p.amount_stroops ?? "0",
      plan: p.plan ?? "unknown",
      tx_hash: r.tx_hash ?? "",
      paid_at: r.created_at,
    };
  });
  return { payments, next_cursor: rows.length > limit ? String(page[page.length - 1].id) : null };
}
