import { db as usageEventsDb } from "./usageEvents.js";

export type BaselineHistoryRecord = {
  meterId: string;
  peakEventId: string;
  oldBaseline: number;
  newBaseline: number;
  recalculatedAt: string;
};

type BaselineHistoryRow = {
  meter_id: string;
  peak_event_id: string;
  old_baseline: number;
  new_baseline: number;
  recalculated_at: string;
};

function ensureBaselineHistorySchema(): void {
  usageEventsDb().exec(`
    CREATE TABLE IF NOT EXISTS demand_response_baseline_history (
      meter_id TEXT NOT NULL,
      peak_event_id TEXT NOT NULL,
      old_baseline REAL NOT NULL,
      new_baseline REAL NOT NULL,
      recalculated_at TEXT NOT NULL,
      PRIMARY KEY (meter_id, peak_event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_dr_baseline_history_meter
      ON demand_response_baseline_history (meter_id, recalculated_at DESC);
  `);
}

/** Latest known baseline for a meter, excluding the event currently processed. */
export function getPreviousBaseline(meterId: string, peakEventId: string): number | null {
  ensureBaselineHistorySchema();
  const row = usageEventsDb()
    .prepare(`
      SELECT new_baseline
      FROM demand_response_baseline_history
      WHERE meter_id = ? AND peak_event_id <> ?
      ORDER BY recalculated_at DESC
      LIMIT 1
    `)
    .get(meterId, peakEventId) as { new_baseline: number } | undefined;
  return row ? Number(row.new_baseline) : null;
}

/** Store the first calculation for each meter/event; retries do not duplicate or rewrite it. */
export function recordBaselineHistory(record: BaselineHistoryRecord): void {
  ensureBaselineHistorySchema();
  usageEventsDb()
    .prepare(`
      INSERT INTO demand_response_baseline_history (
        meter_id, peak_event_id, old_baseline, new_baseline, recalculated_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(meter_id, peak_event_id) DO NOTHING
    `)
    .run(
      record.meterId,
      record.peakEventId,
      record.oldBaseline,
      record.newBaseline,
      record.recalculatedAt,
    );
}

/** Baseline audit history, newest recalculation first. */
export function getBaselineHistory(meterId: string): BaselineHistoryRecord[] {
  ensureBaselineHistorySchema();
  const rows = usageEventsDb()
    .prepare(`
      SELECT meter_id, peak_event_id, old_baseline, new_baseline, recalculated_at
      FROM demand_response_baseline_history
      WHERE meter_id = ?
      ORDER BY recalculated_at DESC, peak_event_id DESC
    `)
    .all(meterId) as BaselineHistoryRow[];

  return rows.map((row) => ({
    meterId: row.meter_id,
    peakEventId: row.peak_event_id,
    oldBaseline: Number(row.old_baseline),
    newBaseline: Number(row.new_baseline),
    recalculatedAt: row.recalculated_at,
  }));
}
