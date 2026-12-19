import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-meter-events-"));
process.env.METER_EVENTS_DB_PATH = path.join(tempDir, "events.sqlite");

const storePromise = import("../meterEvents.js");

describe("meter event store", () => {
  let store: Awaited<typeof storePromise>;

  beforeAll(async () => {
    store = await storePromise;
  });

  afterAll(() => {
    store.closeMeterEventsStore();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("persists events newest-first and paginates using an opaque before cursor", () => {
    for (let index = 1; index <= 5; index += 1) {
      store.recordMeterEvent({ meterId: "meter-1", eventType: "payment", payload: { index } });
    }

    const first = store.getMeterEvents({ meterId: "meter-1", limit: 2 });
    expect(first.events.map((event) => event.payload.index)).toEqual([5, 4]);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBeTruthy();

    const second = store.getMeterEvents({ meterId: "meter-1", limit: 2, before: first.nextCursor! });
    expect(second.events.map((event) => event.payload.index)).toEqual([3, 2]);
    expect(second.hasMore).toBe(true);

    const third = store.getMeterEvents({ meterId: "meter-1", limit: 2, before: second.nextCursor! });
    expect(third.events.map((event) => event.payload.index)).toEqual([1]);
    expect(third.hasMore).toBe(false);
    expect(third.nextCursor).toBeNull();
  });

  it("deduplicates writes and never returns another meter's events", () => {
    const first = store.recordMeterEvent({ meterId: "meter-2", eventType: "activation", payload: { state: "on" }, dedupeKey: "activation:meter-2" });
    const duplicate = store.recordMeterEvent({ meterId: "meter-2", eventType: "activation", payload: { state: "duplicate" }, dedupeKey: "activation:meter-2" });
    store.recordMeterEvent({ meterId: "meter-3", eventType: "tamper_alert" });

    expect(duplicate?.id).toBe(first?.id);
    expect(duplicate?.payload).toEqual({ state: "on" });
    expect(store.getMeterEvents({ meterId: "meter-2" }).events).toHaveLength(1);
  });

  it("rejects malformed cursors", () => {
    expect(() => store.getMeterEvents({ meterId: "meter-1", before: "not-a-cursor" })).toThrow("Invalid before cursor");
  });
});
