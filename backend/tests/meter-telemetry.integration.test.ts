import { describe, it, expect } from "vitest";
import { buildSchema } from "graphql";
import { typeDefs } from "../src/graphql/typeDefs.js";
import { bucketTelemetry, TelemetryRangeError, MAX_TELEMETRY_BUCKETS } from "../src/lib/telemetryBuckets.js";

const rows = [
  { timestamp: "2026-12-01T00:10:00.000Z", units: 2, balance_after: 98 },
  { timestamp: "2026-12-01T00:40:00.000Z", units: 3, balance_after: 95 },
  { timestamp: "2026-12-01T01:05:00.000Z", units: 1, balance_after: 94 },
  { timestamp: "2026-12-02T09:00:00.000Z", units: 4, balance_after: 90 },
];

describe("meterTelemetry (#1390)", () => {
  it("is part of the published schema with the requested arguments", () => {
    const schema = buildSchema(typeDefs);
    const field = schema.getQueryType()!.getFields().meterTelemetry;
    expect(field).toBeDefined();
    expect(field.args.map((a) => a.name)).toEqual(["meter_id", "from", "to", "interval"]);
    expect(schema.getType("TelemetryInterval")).toBeDefined();
  });

  it("buckets by hour, summing units and taking the last balance", () => {
    const points = bucketTelemetry(rows, "HOUR");
    expect(points).toEqual([
      { timestamp: "2026-12-01T00:00:00.000Z", units_consumed: 5, balance: 95 },
      { timestamp: "2026-12-01T01:00:00.000Z", units_consumed: 1, balance: 94 },
      { timestamp: "2026-12-02T09:00:00.000Z", units_consumed: 4, balance: 90 },
    ]);
  });

  it("buckets by day in UTC", () => {
    const points = bucketTelemetry(rows, "DAY");
    expect(points.map((p) => [p.timestamp, p.units_consumed, p.balance])).toEqual([
      ["2026-12-01T00:00:00.000Z", 6, 94],
      ["2026-12-02T00:00:00.000Z", 4, 90],
    ]);
  });

  it("starts weeks on Monday", () => {
    // 2026-12-01 is a Tuesday, so its week starts Monday 2026-11-30.
    const points = bucketTelemetry(rows, "WEEK");
    expect(points).toHaveLength(1);
    expect(points[0]).toEqual({ timestamp: "2026-11-30T00:00:00.000Z", units_consumed: 10, balance: 90 });
  });

  it("returns an empty list for no rows", () => {
    expect(bucketTelemetry([], "DAY")).toEqual([]);
  });

  it("rejects a range that produces more buckets than the limit", () => {
    const many = Array.from({ length: MAX_TELEMETRY_BUCKETS + 1 }, (_, i) => ({
      timestamp: new Date(Date.UTC(2026, 0, 1) + i * 60 * 60 * 1000).toISOString(),
      units: 1,
      balance_after: 0,
    }));
    expect(() => bucketTelemetry(many, "HOUR")).toThrow(TelemetryRangeError);
  });
});
