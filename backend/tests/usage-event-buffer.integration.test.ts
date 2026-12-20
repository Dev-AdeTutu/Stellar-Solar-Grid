import fs from "node:fs";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it, vi } from "vitest";

const { tempDir, dbPath, loggerError } = vi.hoisted(() => {
  const tempDir = `${(process as any).env.TMPDIR ?? "/tmp"}/usage-buffer-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const dbPath = `${tempDir}/usage-events.sqlite`;
  process.env.USAGE_EVENTS_DB_PATH = dbPath;
  process.env.SQLITE_BUSY_TIMEOUT_MS = "25";
  process.env.BUFFERED_USAGE_RETRY_INTERVAL_MS = "60000";
  return { tempDir, dbPath, loggerError: vi.fn() };
});

vi.mock("../src/lib/stellar.js", () => ({
  adminInvoke: vi.fn().mockResolvedValue("MOCK_TX_HASH"),
  contractQuery: vi.fn(),
  stellarService: { query: vi.fn(), invoke: vi.fn() },
}));
vi.mock("../src/lib/auditTrail.js", () => ({ recordAudit: vi.fn() }));
vi.mock("../src/lib/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: loggerError, debug: vi.fn() },
}));

import {
  closeUsageEventStore,
  db,
  flushBufferedUsageEvents,
  getBufferedUsageEventCount,
  persistAndSubmitUsageEvent,
} from "../src/lib/usageEvents.js";

const lockDb = new Database(dbPath);
lockDb.pragma("busy_timeout = 0");

afterAll(() => {
  closeUsageEventStore();
  lockDb.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("usage-event buffering under SQLite WAL write contention", () => {
  it("retains and logs a blocked reading, then replays it after the writer lock is released", async () => {
    lockDb.exec("BEGIN IMMEDIATE");

    const result = await persistAndSubmitUsageEvent({
      meterId: "METER_WAL_LOCK",
      units: 27,
      cost: 8100,
      sourceTopic: "solargrid/meters/METER_WAL_LOCK/usage",
    });

    expect(result).toBeNull();
    expect(getBufferedUsageEventCount()).toBe(1);
    expect(loggerError).toHaveBeenCalledWith(
      "SQLite write path is blocked; usage event buffered in memory for replay",
      expect.objectContaining({ meterId: "METER_WAL_LOCK", queuedCount: 1 }),
    );

    // A failed replay must keep the same item queued instead of dropping it.
    expect(await flushBufferedUsageEvents()).toBe(0);
    expect(getBufferedUsageEventCount()).toBe(1);

    lockDb.exec("ROLLBACK");
    expect(await flushBufferedUsageEvents()).toBe(1);
    expect(getBufferedUsageEventCount()).toBe(0);

    const persisted = db()
      .prepare("SELECT meter_id, units, cost, status FROM usage_events WHERE meter_id = ?")
      .get("METER_WAL_LOCK") as { meter_id: string; units: number; cost: string; status: string } | undefined;
    expect(persisted).toEqual({
      meter_id: "METER_WAL_LOCK",
      units: 27,
      cost: "8100",
      status: "pending",
    });
  });
});
