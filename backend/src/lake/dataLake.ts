import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

/**
 * Meter telemetry data lake (see backend/DATA_LAKE.md).
 *
 * Layout (Hive-style, S3-compatible):
 *   <root>/meter_telemetry/dt=YYYY-MM-DD/part-<batchId>.ndjson
 *   <root>/_watermark.json   — last usage_events.id exported
 *
 * Point LAKE_ROOT at a mounted bucket (s3fs / goofys / rclone mount) to store
 * the lake on S3 or any equivalent object store.
 */

export type TelemetryRow = {
  id: number;
  meter_id: string;
  units: number;
  cost: string;
  received_at: string;
  status: string;
  on_chain_tx_hash: string | null;
};

export type LakeQuery = {
  from?: string;
  to?: string;
  meterId?: string;
  /** Opaque continuation cursor: skip rows up to and including this id. */
  cursor?: string;
};

export type LakeSummary = {
  meterId: string;
  events: number;
  totalUnits: number;
  totalCost: string;
};

export type LakePartition = {
  partition_path: string;
  year: number;
  month: number;
  day: number;
  min_ts: string | null;
  max_ts: string | null;
  row_count: number;
  size_bytes: number;
};

const TABLE = "meter_telemetry";

/** Create the partition metadata registry table if missing. */
export function ensurePartitionRegistry(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS lake_partitions (
    partition_path TEXT PRIMARY KEY,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    day INTEGER NOT NULL,
    min_ts TEXT,
    max_ts TEXT,
    row_count INTEGER NOT NULL DEFAULT 0,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_lake_partitions_date ON lake_partitions(year, month, day);`);
}

export class DataLake {
  /** SQLite DB holding the lake_partitions registry (set by ETL/worker). */
  registry?: Database.Database;

  constructor(
    readonly root = process.env.LAKE_ROOT ?? path.resolve(process.cwd(), "data", "lake"),
    readonly retentionDays = Number(process.env.LAKE_RETENTION_DAYS ?? 730),
  ) {}

  private tableDir() {
    return path.join(this.root, TABLE);
  }

  private watermarkPath() {
    return path.join(this.root, "_watermark.json");
  }

  getWatermark(): number {
    try {
      return JSON.parse(fs.readFileSync(this.watermarkPath(), "utf8")).lastId ?? 0;
    } catch {
      return 0;
    }
  }

  private setWatermark(lastId: number) {
    fs.mkdirSync(this.root, { recursive: true });
    const tmp = `${this.watermarkPath()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ lastId, updatedAt: new Date().toISOString() }));
    fs.renameSync(tmp, this.watermarkPath());
  }

  /** ETL: copy new rows from the operational DB into date partitions. */
  runEtl(db: Database.Database, batchSize = 10_000): { exported: number; partitions: string[] } {
    const since = this.getWatermark();
    const rows = db
      .prepare(
        `SELECT id, meter_id, units, cost, received_at, status, on_chain_tx_hash
         FROM usage_events WHERE id > ? ORDER BY id ASC LIMIT ?`,
      )
      .all(since, batchSize) as TelemetryRow[];
    if (rows.length === 0) return { exported: 0, partitions: [] };

    const byDate = new Map<string, TelemetryRow[]>();
    for (const r of rows) {
      const dt = r.received_at.slice(0, 10);
      if (!byDate.has(dt)) byDate.set(dt, []);
      byDate.get(dt)!.push(r);
    }

    const batchId = `${since + 1}-${rows[rows.length - 1].id}`;
    for (const [dt, part] of byDate) {
      const dir = path.join(this.tableDir(), `dt=${dt}`);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `part-${batchId}.ndjson`);
      fs.writeFileSync(file, part.map((r) => JSON.stringify(r)).join("\n") + "\n");
    }
    this.setWatermark(rows[rows.length - 1].id);
    this.registry = db;
    for (const dt of byDate.keys()) this.registerPartition(db, dt);
    return { exported: rows.length, partitions: [...byDate.keys()].sort() };
  }

  /** Scan a partition directory and upsert its metadata into lake_partitions. */
  registerPartition(db: Database.Database, dt: string): LakePartition {
    ensurePartitionRegistry(db);
    const dir = path.join(this.tableDir(), `dt=${dt}`);
    let rowCount = 0;
    let sizeBytes = 0;
    let minTs: string | null = null;
    let maxTs: string | null = null;
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".ndjson"))) {
        const file = path.join(dir, f);
        sizeBytes += fs.statSync(file).size;
        for (const line of fs.readFileSync(file, "utf8").split("\n")) {
          if (!line) continue;
          const ts = (JSON.parse(line) as TelemetryRow).received_at;
          rowCount++;
          if (minTs === null || ts < minTs) minTs = ts;
          if (maxTs === null || ts > maxTs) maxTs = ts;
        }
      }
    }
    const [year, month, day] = dt.split("-").map(Number);
    const meta: LakePartition = {
      partition_path: `${TABLE}/dt=${dt}`,
      year,
      month,
      day,
      min_ts: minTs,
      max_ts: maxTs,
      row_count: rowCount,
      size_bytes: sizeBytes,
    };
    db.prepare(
      `INSERT INTO lake_partitions (partition_path, year, month, day, min_ts, max_ts, row_count, size_bytes, updated_at)
       VALUES (@partition_path, @year, @month, @day, @min_ts, @max_ts, @row_count, @size_bytes, datetime('now'))
       ON CONFLICT(partition_path) DO UPDATE SET min_ts = excluded.min_ts, max_ts = excluded.max_ts,
         row_count = excluded.row_count, size_bytes = excluded.size_bytes, updated_at = excluded.updated_at`,
    ).run(meta);
    return meta;
  }

  /** Register every partition currently on disk (backfill). */
  backfillPartitions(db: Database.Database): LakePartition[] {
    return this.listPartitions().map((dt) => this.registerPartition(db, dt));
  }

  /** Browse the registry, optionally restricted to [from, to] (dates or ISO timestamps). */
  registeredPartitions(db: Database.Database, from?: string, to?: string): LakePartition[] {
    ensurePartitionRegistry(db);
    const pathFrom = from ? `${TABLE}/dt=${from.slice(0, 10)}` : null;
    const pathTo = to ? `${TABLE}/dt=${to.slice(0, 10)}` : null;
    return db
      .prepare(
        `SELECT partition_path, year, month, day, min_ts, max_ts, row_count, size_bytes
         FROM lake_partitions
         WHERE (@pathFrom IS NULL OR partition_path >= @pathFrom)
           AND (@pathTo IS NULL OR partition_path <= @pathTo)
         ORDER BY partition_path ASC`,
      )
      .all({ pathFrom, pathTo }) as LakePartition[];
  }

  /** Partitions to scan for a range: registry-pruned when available, else directory listing. */
  private candidatePartitions(q: LakeQuery): string[] {
    if (this.registry && (q.from || q.to)) {
      try {
        const reg = this.registeredPartitions(this.registry, q.from, q.to);
        if (reg.length > 0) return reg.map((p) => p.partition_path.slice(TABLE.length + 4));
      } catch {
        /* fall back to directory listing */
      }
    }
    return this.listPartitions();
  }

  listPartitions(): string[] {
    if (!fs.existsSync(this.tableDir())) return [];
    return fs
      .readdirSync(this.tableDir())
      .filter((d) => d.startsWith("dt="))
      .map((d) => d.slice(3))
      .sort();
  }

  /**
   * Scan only partitions within [from, to] (partition pruning).
   *
   * Rows are returned in a stable order (ascending `id`). When `cursor` is set,
   * rows with `id <= cursor` are skipped so callers can page through results.
   */
  query(q: LakeQuery = {}): TelemetryRow[] {
    const out: TelemetryRow[] = [];
    const cursor = q.cursor !== undefined && q.cursor !== "" ? Number(q.cursor) : undefined;
    for (const dt of this.candidatePartitions(q)) {
      if (q.from && dt < q.from.slice(0, 10)) continue;
      if (q.to && dt > q.to.slice(0, 10)) continue;
      const dir = path.join(this.tableDir(), `dt=${dt}`);
      for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".ndjson"))) {
        for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
          if (!line) continue;
          const row = JSON.parse(line) as TelemetryRow;
          if (q.meterId && row.meter_id !== q.meterId) continue;
          if (q.from && row.received_at < q.from) continue;
          if (q.to && row.received_at.slice(0, q.to.length) > q.to) continue;
          if (cursor !== undefined && !Number.isNaN(cursor) && row.id <= cursor) continue;
          out.push(row);
        }
      }
    }
    out.sort((a, b) => a.id - b.id);
    return out;
  }

  /** Per-meter aggregates over a query range. */
  summarize(q: LakeQuery = {}): LakeSummary[] {
    const acc = new Map<string, { events: number; units: number; cost: bigint }>();
    for (const r of this.query(q)) {
      const a = acc.get(r.meter_id) ?? { events: 0, units: 0, cost: 0n };
      a.events += 1;
      a.units += r.units;
      a.cost += BigInt(r.cost);
      acc.set(r.meter_id, a);
    }
    return [...acc].map(([meterId, a]) => ({
      meterId,
      events: a.events,
      totalUnits: a.units,
      totalCost: a.cost.toString(),
    }));
  }

  /** Retention: drop partitions older than `retentionDays`. */
  applyRetention(now = new Date()): string[] {
    const cutoff = new Date(now.getTime() - this.retentionDays * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const removed = this.listPartitions().filter((dt) => dt < cutoff);
    for (const dt of removed) {
      fs.rmSync(path.join(this.tableDir(), `dt=${dt}`), { recursive: true, force: true });
      this.registry?.prepare("DELETE FROM lake_partitions WHERE partition_path = ?").run(`${TABLE}/dt=${dt}`);
    }
    return removed;
  }
}

export const dataLake = new DataLake();

/** Periodically run ETL + retention against the usage-events database. */
export function startDataLakeWorker(db: Database.Database) {
  const interval = Number(process.env.LAKE_ETL_INTERVAL_MS ?? 3_600_000);
  dataLake.registry = db;
  const tick = () => {
    try {
      let r;
      do r = dataLake.runEtl(db);
      while (r.exported > 0);
      dataLake.applyRetention();
    } catch (err) {
      console.error("data lake ETL failed", err);
    }
  };
  tick();
  return setInterval(tick, interval);
}
