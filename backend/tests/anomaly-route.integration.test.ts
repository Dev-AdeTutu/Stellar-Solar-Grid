import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";


const dir = fs.mkdtempSync(path.join(os.tmpdir(), "anomaly-route-"));
process.env.METER_EVENTS_DB_PATH = path.join(dir, "meter-events.sqlite");
process.env.USAGE_EVENTS_DB_PATH = path.join(dir, "usage.sqlite");

let server: import("node:http").Server;
let baseUrl = "";

beforeAll(async () => {
  const meterEvents = await import("../src/lib/meterEvents.js");
  const { createMeterAnomaliesRouter } = await import("../src/routes/meterAnomalies.js");
  for (let i = 0; i < 3; i++) {
    meterEvents.recordMeterEvent({
      meterId: "meter-route",
      eventType: "consumption_anomaly",
      dedupeKey: `anomaly:meter-route:${i}`,
      payload: { anomaly_score: 0.9, expected_range: [0, 2], threshold: 0.65, energy_kwh: i + 1 },
    });
  }
  meterEvents.recordMeterEvent({ meterId: "meter-route", eventType: "payment", payload: {} });

  const app = express();
  app.use("/api/meters", createMeterAnomaliesRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const address = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/meters/:id/anomalies (#1398)", () => {
  it("returns only anomalies, newest first, with pagination fields", async () => {
    const res = await fetch(`${baseUrl}/api/meters/meter-route/anomalies?limit=2`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meter_id).toBe("meter-route");
    expect(body.anomalies).toHaveLength(2);
    expect(body.anomalies[0]).toMatchObject({ meter_id: "meter-route", energy_kwh: 3, threshold: 0.65 });
    expect(body.has_more).toBe(true);
    expect(typeof body.next_cursor).toBe("string");
  });

  it("follows the cursor to the next page", async () => {
    const first = await (await fetch(`${baseUrl}/api/meters/meter-route/anomalies?limit=2`)).json();
    const second = await (await fetch(`${baseUrl}/api/meters/meter-route/anomalies?limit=2&before=${encodeURIComponent(first.next_cursor)}`)).json();
    expect(second.anomalies).toHaveLength(1);
    expect(second.has_more).toBe(false);
  });

  it("rejects an out-of-range limit", async () => {
    const res = await fetch(`${baseUrl}/api/meters/meter-route/anomalies?limit=500`);
    expect(res.status).toBe(400);
  });

  it("rejects a malformed cursor", async () => {
    const res = await fetch(`${baseUrl}/api/meters/meter-route/anomalies?before=not-a-cursor!!`);
    expect(res.status).toBe(400);
  });
});
