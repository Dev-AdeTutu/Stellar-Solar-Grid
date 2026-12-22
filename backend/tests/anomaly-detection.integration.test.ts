import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";

// Upstream main: src/lib/stellar.ts imports a quantumCrypto.js that does not exist, and
// src/lib/auditTrail.ts has a merge-conflict marker. Neither is under test here.
vi.mock("../src/lib/stellar.js", () => ({ adminInvoke: vi.fn() }));
vi.mock("../src/lib/auditTrail.js", () => ({ recordAudit: vi.fn() }));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "anomaly-test-"));
process.env.USAGE_EVENTS_DB_PATH = path.join(dir, "usage.sqlite");
process.env.METER_EVENTS_DB_PATH = path.join(dir, "meter-events.sqlite");
process.env.ANOMALY_SERVICE_URL = "http://ml.test";

const usage = await import("../src/lib/usageEvents.js");
const meterEvents = await import("../src/lib/meterEvents.js");
const anomaly = await import("../src/lib/anomalyDetection.js");

const NOW = new Date("2026-03-10T12:30:00Z");

function insertUsage(meterId: string, receivedAt: string, units: number) {
  usage.db()
    .prepare("INSERT INTO usage_events (meter_id, units, cost, received_at, status) VALUES (?, ?, '0', ?, 'submitted')")
    .run(meterId, units, receivedAt);
}

function mockMl(handler: (path: string, body: any) => { status: number; json: unknown } | Error) {
  const fetchMock = vi.fn(async (url: string, init: { body: string }) => {
    const result = handler(new URL(url).pathname, JSON.parse(init.body));
    if (result instanceof Error) throw result;
    return new Response(JSON.stringify(result.json), { status: result.status, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeAll(() => {
  usage.initUsageEventStore();
});

beforeEach(() => {
  vi.unstubAllGlobals();
  usage.db().exec("DELETE FROM usage_events");
});

afterAll(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("scoreSubmittedMeters (#1398)", () => {
  it("writes a consumption_anomaly event when the service flags the hour", async () => {
    insertUsage("meter-a", "2026-03-10T12:05:00Z", 4000);
    const fetchMock = mockMl(() => ({
      status: 200,
      json: { is_anomaly: true, anomaly_score: 0.93, expected_range: [0.5, 2.5], threshold: 0.7 },
    }));

    const flagged = await anomaly.scoreSubmittedMeters(["meter-a"], NOW);
    expect(flagged).toBe(1);
    const sent = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(sent).toEqual({ meter_id: "meter-a", timestamp: "2026-03-10T12:00:00.000Z", value: 4 });

    const { events } = meterEvents.getMeterEvents({ meterId: "meter-a", eventType: "consumption_anomaly" });
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ anomaly_score: 0.93, energy_kwh: 4, hour: "2026-03-10T12:00:00.000Z" });
  });

  it("records one event per meter and hour, even if the batch is scored twice", async () => {
    insertUsage("meter-b", "2026-03-10T12:05:00Z", 4000);
    mockMl(() => ({ status: 200, json: { is_anomaly: true, anomaly_score: 0.8, expected_range: [0, 1], threshold: 0.7 } }));
    await anomaly.scoreSubmittedMeters(["meter-b"], NOW);
    await anomaly.scoreSubmittedMeters(["meter-b"], NOW);
    const { events } = meterEvents.getMeterEvents({ meterId: "meter-b", eventType: "consumption_anomaly" });
    expect(events).toHaveLength(1);
  });

  it("records nothing for a normal reading", async () => {
    insertUsage("meter-c", "2026-03-10T12:05:00Z", 1000);
    mockMl(() => ({ status: 200, json: { is_anomaly: false, anomaly_score: 0.2, expected_range: [0, 3], threshold: 0.7 } }));
    expect(await anomaly.scoreSubmittedMeters(["meter-c"], NOW)).toBe(0);
    expect(meterEvents.getMeterEvents({ meterId: "meter-c", eventType: "consumption_anomaly" }).events).toHaveLength(0);
  });

  it("skips a meter with no trained model (404) without throwing", async () => {
    mockMl(() => ({ status: 404, json: { code: "NO_MODEL" } }));
    await expect(anomaly.scoreSubmittedMeters(["meter-d"], NOW)).resolves.toBe(0);
  });

  it("does not throw when the ML service is unreachable", async () => {
    mockMl(() => new Error("connect ECONNREFUSED"));
    await expect(anomaly.scoreSubmittedMeters(["meter-e"], NOW)).resolves.toBe(0);
  });

  it("does nothing when ANOMALY_SERVICE_URL is unset", async () => {
    const saved = process.env.ANOMALY_SERVICE_URL;
    delete process.env.ANOMALY_SERVICE_URL;
    try {
      const fetchMock = mockMl(() => ({ status: 200, json: {} }));
      await expect(anomaly.scoreSubmittedMeters(["meter-f"], NOW)).resolves.toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      process.env.ANOMALY_SERVICE_URL = saved;
    }
  });
});

describe("training data and retraining (#1398)", () => {
  it("uses only hours with submitted usage, not zero-filled hours", () => {
    insertUsage("meter-t", "2026-03-10T10:05:00Z", 1500);
    insertUsage("meter-t", "2026-03-10T10:40:00Z", 500);
    insertUsage("meter-t", "2026-03-10T12:05:00Z", 2000);
    expect(anomaly.trainingReadings("meter-t", NOW)).toEqual([
      { timestamp: "2026-03-10T10:00:00Z", value: 2 },
      { timestamp: "2026-03-10T12:00:00Z", value: 2 },
    ]);
  });

  it("does not train a meter with fewer than 30 days of history", async () => {
    insertUsage("meter-short", "2026-03-10T10:05:00Z", 1000);
    const fetchMock = mockMl(() => ({ status: 200, json: { trained: true } }));
    const counts = await anomaly.retrainAnomalyModels(NOW);
    expect(counts.skipped).toBeGreaterThanOrEqual(1);
    const fitCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/anomaly/fit"));
    expect(fitCalls).toHaveLength(0);
  });

  it("trains a meter with 30 days of hourly history", async () => {
    for (let d = 0; d < 30; d++) {
      const day = new Date(Date.UTC(2026, 1, 9) + d * 86_400_000).toISOString().slice(0, 10);
      insertUsage("meter-full", `${day}T10:05:00Z`, 1000 + d);
    }
    mockMl(() => ({ status: 200, json: { trained: true } }));
    const counts = await anomaly.retrainAnomalyModels(new Date("2026-03-12T00:00:00Z"));
    expect(counts.trained).toBe(1);
  });
});

describe("anomaly timeline filter (#1398)", () => {
  it("returns only consumption_anomaly events for the anomalies endpoint, newest first", () => {
    meterEvents.recordMeterEvent({ meterId: "meter-filter", eventType: "payment", payload: { amount: 1 } });
    meterEvents.recordMeterEvent({
      meterId: "meter-filter",
      eventType: "consumption_anomaly",
      dedupeKey: "anomaly:meter-filter:a",
      payload: { anomaly_score: 0.9, expected_range: [0, 1], threshold: 0.65, energy_kwh: 5, hour: "2026-03-10T12:00:00.000Z" },
    });
    meterEvents.recordMeterEvent({ meterId: "meter-filter", eventType: "tamper_alert", payload: {} });
    meterEvents.recordMeterEvent({
      meterId: "meter-filter",
      eventType: "consumption_anomaly",
      dedupeKey: "anomaly:meter-filter:b",
      payload: { anomaly_score: 0.8, expected_range: [0, 2], threshold: 0.65, energy_kwh: 4, hour: "2026-03-10T13:00:00.000Z" },
    });

    const page = meterEvents.getMeterEvents({ meterId: "meter-filter", limit: 10, eventType: "consumption_anomaly" });
    expect(page.events.map((e) => e.event_type)).toEqual(["consumption_anomaly", "consumption_anomaly"]);
    expect(page.events[0].payload).toMatchObject({ energy_kwh: 4 });
    expect(page.hasMore).toBe(false);
  });

  it("pages through anomalies with the cursor", () => {
    for (let i = 0; i < 3; i++) {
      meterEvents.recordMeterEvent({
        meterId: "meter-page",
        eventType: "consumption_anomaly",
        dedupeKey: `anomaly:meter-page:${i}`,
        payload: { anomaly_score: 0.9, energy_kwh: i },
      });
    }
    const first = meterEvents.getMeterEvents({ meterId: "meter-page", limit: 2, eventType: "consumption_anomaly" });
    expect(first.events).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    const second = meterEvents.getMeterEvents({
      meterId: "meter-page",
      limit: 2,
      eventType: "consumption_anomaly",
      before: first.nextCursor ?? undefined,
    });
    expect(second.events).toHaveLength(1);
    expect(second.hasMore).toBe(false);
  });
});
