/**
 * Admin alerts store with bulk resolution (#1409).
 */
import path from "node:path";
import { mkdirSync } from "node:fs";
import Database from "better-sqlite3";
import { registerDatabase } from "./databaseLifecycle.js";

const DB_PATH =
  process.env.ADMIN_ALERTS_DB_PATH ?? path.resolve(process.cwd(), "data", "admin-alerts.sqlite");

export const MAX_RESOLUTION_REASON = 500;

export type AdminAlert = {
  id: string;
  meter_id: string | null;
  type: string;
  severity: string;
  message: string;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution_reason: string | null;
};

let db: Database.Database | null = null;

function getDb(): Database.Database {
  if (db) return db;
  if (DB_PATH !== ":memory:") mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_alerts (
      id                TEXT PRIMARY KEY,
      meter_id          TEXT,
      type              TEXT NOT NULL,
      severity          TEXT NOT NULL DEFAULT 'warning',
      message           TEXT NOT NULL,
      created_at        TEXT NOT NULL,
      resolved_at       TEXT,
      resolved_by       TEXT,
      resolution_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_admin_alerts_open ON admin_alerts(resolved_at);
  `);
  return db;
}

registerDatabase("admin-alerts", () => {
  db?.close();
  db = null;
});

export function createAlert(a: { id: string; meter_id?: string | null; type: string; severity?: string; message: string }): void {
  getDb()
    .prepare(
      `INSERT INTO admin_alerts (id, meter_id, type, severity, message, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(a.id, a.meter_id ?? null, a.type, a.severity ?? "warning", a.message, new Date().toISOString());
}

export function listActiveAlerts(limit = 500): AdminAlert[] {
  return getDb()
    .prepare(`SELECT * FROM admin_alerts WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as AdminAlert[];
}

/** Resolves all given alerts atomically. Returns IDs that were resolved. */
export function bulkResolveAlerts(ids: string[], reason: string, actor: string): string[] {
  const conn = getDb();
  const now = new Date().toISOString();
  const update = conn.prepare(
    `UPDATE admin_alerts SET resolved_at = ?, resolved_by = ?, resolution_reason = ?
     WHERE id = ? AND resolved_at IS NULL`,
  );
  const tx = conn.transaction((list: string[]) => {
    const resolved: string[] = [];
    for (const id of list) {
      if (update.run(now, actor, reason, id).changes > 0) resolved.push(id);
    }
    return resolved;
  });
  return tx(Array.from(new Set(ids)));
}
