import { Router } from "express";
import { dataLake } from "../lake/dataLake.js";
import { requireAdminKey } from "../middleware/adminAuth.js";

export const lakeRouter = Router();
export const adminLakeRouter = Router();

const q = (req: any) => ({
  from: req.query.from as string | undefined,
  to: req.query.to as string | undefined,
  meterId: req.query.meterId as string | undefined,
});

const TELEMETRY_PAGE_SIZE = 10_000;

const parseOffset = (value: unknown): number => {
  if (value === undefined || value === null || value === "") return 0;
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.floor(parsed);
};

lakeRouter.get("/partitions", (_req, res) => res.json(dataLake.listPartitions()));
lakeRouter.get("/telemetry", (req, res) => {
  const all = dataLake.query(q(req));
  const offset = parseOffset(req.query.cursor ?? req.query.offset);
  const page = all.slice(offset, offset + TELEMETRY_PAGE_SIZE);
  const nextOffset = offset + page.length;
  const truncated = nextOffset < all.length;

  if (truncated) {
    res.setHeader("X-Truncated", "true");
    res.setHeader("X-Total-Count", String(all.length));
    res.setHeader("X-Page-Size", String(TELEMETRY_PAGE_SIZE));
    res.setHeader("X-Next-Cursor", String(nextOffset));
  } else {
    res.setHeader("X-Truncated", "false");
    res.setHeader("X-Total-Count", String(all.length));
  }

  res.json({
    rows: page,
    truncated,
    cursor: truncated ? String(nextOffset) : null,
    nextCursor: truncated ? String(nextOffset) : null,
    offset,
    total: all.length,
    pageSize: TELEMETRY_PAGE_SIZE,
  });
});
lakeRouter.get("/summary", (req, res) => res.json(dataLake.summarize(q(req))));

const MUTATING_SQL = /\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|MERGE|COPY|CALL|INSTALL|LOAD|EXPORT|ATTACH|DETACH|VACUUM|PRAGMA)\b/i;

/** Read-only SQL-shaped access to the Hive telemetry table for administrators. */
adminLakeRouter.post("/lake/query", requireAdminKey, (req, res) => {
  const started = Date.now();
  const sql = typeof req.body?.sql === "string" ? req.body.sql.trim() : "";
  if (!sql) return res.status(400).json({ error: "sql is required" });
  if (!/^SELECT\b/i.test(sql) || MUTATING_SQL.test(sql)) {
    return res.status(400).json({ error: "Only read-only SELECT queries are allowed" });
  }
  if (!/\bFROM\s+(?:meter_telemetry|telemetry)\b/i.test(sql)) {
    return res.status(400).json({ error: "Queries must select from meter_telemetry" });
  }

  // Partition pruning: restrict the scan to partitions overlapping the requested range.
  const from = typeof req.body?.from === "string" ? req.body.from : sql.match(/received_at\s*>=?\s*['"]([^'"]+)['"]/i)?.[1];
  const to = typeof req.body?.to === "string" ? req.body.to : sql.match(/received_at\s*<=?\s*['"]([^'"]+)['"]/i)?.[1];
  const rows = dataLake.query({ from, to });
  const limitMatch = sql.match(/\bLIMIT\s+(\d+)/i);
  const limit = Math.min(Number(limitMatch?.[1] ?? 10_000), 10_000);
  const meterMatch = sql.match(/meter_id\s*=\s*['"]([^'"]+)['"]/i);
  const filtered = meterMatch ? rows.filter((row) => row.meter_id === meterMatch[1]) : rows;
  const selected = filtered.slice(0, limit);
  return res.json({
    rows: selected,
    rowCount: selected.length,
    truncated: filtered.length > selected.length,
    executionTimeMs: Date.now() - started,
    engine: "hive-ndjson-read-only",
    partitionPruning: Boolean(from || to),
  });
});

/** Browse the lake partition metadata registry. */
adminLakeRouter.get("/lake/partitions", requireAdminKey, (req, res) => {
  if (!dataLake.registry) return res.status(503).json({ error: "Partition registry not initialised" });
  const partitions = dataLake.registeredPartitions(
    dataLake.registry,
    req.query.from as string | undefined,
    req.query.to as string | undefined,
  );
  return res.json({ partitions, count: partitions.length });
});
