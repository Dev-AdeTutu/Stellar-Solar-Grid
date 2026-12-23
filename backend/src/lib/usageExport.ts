import ExcelJS from "exceljs";
import { db } from "./usageEvents.js";

export type UsageExportFormat = "csv" | "xlsx";

export type UsageExportRow = {
  id: number;
  meter_id: string;
  units: number;
  cost: string;
  received_at: string;
  status: string;
  on_chain_tx_hash: string | null;
};

const COLUMNS = [
  "id",
  "meter_id",
  "units",
  "cost",
  "received_at",
  "status",
  "on_chain_tx_hash",
] as const;

function csvEscape(value: unknown): string {
  const s = value == null ? "" : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildQuery(meterId: string, from?: string, to?: string): { sql: string; params: unknown[] } {
  const where = ["meter_id = ?"];
  const params: unknown[] = [meterId];
  if (from) {
    where.push("received_at >= ?");
    params.push(from);
  }
  if (to) {
    where.push("received_at <= ?");
    params.push(to);
  }
  const sql =
    `SELECT ${COLUMNS.join(", ")} FROM usage_events WHERE ${where.join(" AND ")} ` +
    "ORDER BY received_at ASC, id ASC";
  return { sql, params };
}

/**
 * Stream usage events for a meter as RFC 4180 CSV. Rows are pulled from
 * better-sqlite3's iterator and written to the response in chunks so large
 * datasets (>10k rows) never materialise in memory.
 */
export function streamUsageCsv(
  meterId: string,
  res: import("express").Response,
  from?: string,
  to?: string,
): void {
  const { sql, params } = buildQuery(meterId, from, to);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="meter-${meterId}-usage.csv"`,
  );

  res.write(COLUMNS.join(",") + "\r\n");

  let buffer = "";
  const FLUSH_AT = 64 * 1024;
  for (const row of db().prepare(sql).iterate(...params) as Iterable<UsageExportRow>) {
    buffer += COLUMNS.map((c) => csvEscape(row[c])).join(",") + "\r\n";
    if (buffer.length >= FLUSH_AT) {
      res.write(buffer);
      buffer = "";
    }
  }
  if (buffer.length > 0) res.write(buffer);
  res.end();
}

/**
 * Stream usage events for a meter as an XLSX workbook. ExcelJS's streaming
 * workbook writer keeps memory bounded for large exports.
 */
export async function streamUsageXlsx(
  meterId: string,
  res: import("express").Response,
  from?: string,
  to?: string,
): Promise<void> {
  const { sql, params } = buildQuery(meterId, from, to);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="meter-${meterId}-usage.xlsx"`,
  );

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res });
  workbook.creator = "SolarGrid";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("Usage");
  sheet.columns = COLUMNS.map((key) => ({ header: key, key, width: 20 }));

  for (const row of db().prepare(sql).iterate(...params) as Iterable<UsageExportRow>) {
    sheet.addRow(row).commit();
  }
  sheet.commit();
  await workbook.commit();
}
