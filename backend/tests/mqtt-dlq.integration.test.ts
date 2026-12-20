/**
 * Integration test: MQTT dead-letter queue store (#1375).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.MQTT_DLQ_DB_PATH = ":memory:";
process.env.MQTT_DLQ_ALERT_THRESHOLD = "3";
process.env.ADMIN_ALERT_EMAIL = "ops@example.test";

const sendEmail = vi.fn().mockResolvedValue({ delivered: true, provider: "test" });
const createAlert = vi.fn();
vi.mock("../src/lib/mailer.js", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));
vi.mock("../src/lib/adminAlerts.js", () => ({ createAlert: (...a: unknown[]) => createAlert(...a) }));

const dlq = await import("../src/lib/mqttDlq.js");

describe("MQTT DLQ (#1375)", () => {
  beforeEach(() => {
    dlq._resetMqttDlq();
    sendEmail.mockClear();
    createAlert.mockClear();
  });

  it("stores the topic, raw payload and full error message", () => {
    const entry = dlq.recordDlqEntry({ topic: "solargrid/meters/M1/usage", rawPayload: Buffer.from("{bad"), error: "Invalid JSON: Unexpected token b" });
    expect(entry).toMatchObject({
      topic: "solargrid/meters/M1/usage",
      raw_payload: "{bad",
      error: "Invalid JSON: Unexpected token b",
      retried_at: null,
      retry_count: 0,
    });
    expect(typeof entry!.received_at).toBe("string");
  });

  it("lists newest first with pagination", () => {
    for (let i = 0; i < 5; i++) {
      dlq.recordDlqEntry({ topic: `t/${i}`, rawPayload: "{}", error: "e", receivedAt: new Date(Date.UTC(2026, 0, 1, 0, i)) });
    }
    const first = dlq.listDlqEntries({ limit: 2 });
    expect(first.total).toBe(5);
    expect(first.entries.map((e) => e.topic)).toEqual(["t/4", "t/3"]);
    const second = dlq.listDlqEntries({ limit: 2, offset: 2 });
    expect(second.entries.map((e) => e.topic)).toEqual(["t/2", "t/1"]);
  });

  it("records retries and updates the error when replay fails again", () => {
    const entry = dlq.recordDlqEntry({ topic: "t", rawPayload: "{}", error: "first" })!;
    const failed = dlq.markDlqRetried(entry.id, { error: "still bad" });
    expect(failed).toMatchObject({ retry_count: 1, error: "still bad" });
    expect(failed!.retried_at).not.toBeNull();
    const ok = dlq.markDlqRetried(entry.id, {});
    expect(ok).toMatchObject({ retry_count: 2, error: "still bad" });
  });

  it("deletes entries", () => {
    const entry = dlq.recordDlqEntry({ topic: "t", rawPayload: "{}", error: "e" })!;
    expect(dlq.deleteDlqEntry(entry.id)).toBe(true);
    expect(dlq.deleteDlqEntry(entry.id)).toBe(false);
    expect(dlq.getDlqDepth()).toBe(0);
  });

  it("fires the depth alert once at the threshold and re-arms after draining", () => {
    dlq.recordDlqEntry({ topic: "t", rawPayload: "1", error: "e" });
    dlq.recordDlqEntry({ topic: "t", rawPayload: "2", error: "e" });
    expect(sendEmail).not.toHaveBeenCalled();
    const third = dlq.recordDlqEntry({ topic: "t", rawPayload: "3", error: "e" })!;
    dlq.recordDlqEntry({ topic: "t", rawPayload: "4", error: "e" });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: "ops@example.test" });
    expect(createAlert).toHaveBeenCalledTimes(1);

    dlq.deleteDlqEntry(third.id);
    dlq.deleteDlqEntry(third.id + 1);
    dlq.recordDlqEntry({ topic: "t", rawPayload: "5", error: "e" });
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });
});
