/**
 * Bucketing for historical meter telemetry (#1390).
 *
 * Usage rows are summed into hour, day or week buckets (UTC). Each bucket
 * reports the units consumed inside it and the balance after its last row.
 */
export type TelemetryInterval = "HOUR" | "DAY" | "WEEK";

export type TelemetryRow = { timestamp: string; units: number; balance_after: number };

export type TelemetryPoint = { timestamp: string; units_consumed: number; balance: number };

export const MAX_TELEMETRY_BUCKETS = Number(process.env.TELEMETRY_MAX_BUCKETS ?? 2000);

const BUCKET_MS: Record<TelemetryInterval, number> = {
  HOUR: 60 * 60 * 1000,
  DAY: 24 * 60 * 60 * 1000,
  WEEK: 7 * 24 * 60 * 60 * 1000,
};

/** Start of the bucket containing `ms`. Weeks start on Monday (UTC). */
function bucketStart(ms: number, interval: TelemetryInterval): number {
  if (interval === "WEEK") {
    const day = new Date(ms);
    const dayStart = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
    const offset = (new Date(dayStart).getUTCDay() + 6) % 7; // Mon = 0
    return dayStart - offset * BUCKET_MS.DAY;
  }
  return Math.floor(ms / BUCKET_MS[interval]) * BUCKET_MS[interval];
}

/**
 * Bucket rows (any order) into ascending points. Throws when the range would
 * produce more than MAX_TELEMETRY_BUCKETS points, so a caller cannot ask for
 * an unbounded response.
 */
export function bucketTelemetry(rows: TelemetryRow[], interval: TelemetryInterval): TelemetryPoint[] {
  const sorted = [...rows].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const points = new Map<number, TelemetryPoint>();
  for (const row of sorted) {
    const start = bucketStart(Date.parse(row.timestamp), interval);
    const existing = points.get(start);
    if (existing) {
      existing.units_consumed += row.units;
      existing.balance = row.balance_after;
    } else {
      points.set(start, {
        timestamp: new Date(start).toISOString(),
        units_consumed: row.units,
        balance: row.balance_after,
      });
    }
  }
  const result = [...points.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p);
  if (result.length > MAX_TELEMETRY_BUCKETS) {
    throw new TelemetryRangeError(
      `Requested range produces ${result.length} ${interval.toLowerCase()} buckets; the limit is ${MAX_TELEMETRY_BUCKETS}. Narrow the range or use a coarser interval.`,
    );
  }
  return result;
}

export class TelemetryRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelemetryRangeError";
  }
}
