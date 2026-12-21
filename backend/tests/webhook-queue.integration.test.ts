/**
 * #1383 — durable webhook queue: persist-before-send, back-off schedule with
 * ±10% jitter, dead-letter + admin email, filtered listing and manual retry.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn(async () => ({ delivered: true, provider: "log" })) }));
vi.mock("../src/lib/mailer.js", () => ({ sendEmail }));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webhook-queue-"));
process.env.WEBHOOKS_DB_PATH = path.join(dir, "webhooks.sqlite");
process.env.ADMIN_ALERT_EMAIL = "ops@example.com";

type Queue = typeof import("../src/lib/webhookQueue.js");
let q: Queue;

beforeAll(async () => {
  q = await import("../src/lib/webhookQueue.js");
});

afterAll(() => {
  q.closeWebhookQueue();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("computeBackoffMs", () => {
  it("follows 1m/5m/15m/1h/6h within ±10% jitter", () => {
    q.RETRY_SCHEDULE_MS.forEach((base, i) => {
      expect(q.computeBackoffMs(i + 1, () => 0)).toBe(Math.round(base * 0.9));
      expect(q.computeBackoffMs(i + 1, () => 0.5)).toBe(base);
      const hi = q.computeBackoffMs(i + 1, () => 0.999999);
      expect(hi).toBeLessThanOrEqual(base * 1.1);
      expect(hi).toBeGreaterThan(base * 1.09);
    });
  });
});

describe("delivery against a 500 endpoint", () => {
  it("persists, retries on schedule, dead-letters and notifies the admin", async () => {
    let rowSeenBeforeFetch = false;
    const fetchMock = vi.fn(async () => {
      rowSeenBeforeFetch = q.listWebhookQueue({ eventType: "payment_confirmed" }).total === 1;
      return new Response("boom", { status: 500, statusText: "Internal Server Error" });
    });
    vi.stubGlobal("fetch", fetchMock);

    let attemptedAt = Date.now();
    let row = await q.enqueueWebhook("https://provider.example/hook", JSON.stringify({ event: "payment_confirmed" }));
    expect(rowSeenBeforeFetch).toBe(true);
    expect(row?.status).toBe("pending");
    expect(row?.attempt_count).toBe(1);

    for (const base of q.RETRY_SCHEDULE_MS) {
      const nextAt = row!.next_attempt_at as number;
      const delay = nextAt - attemptedAt;
      expect(delay).toBeGreaterThanOrEqual(Math.floor(base * 0.9));
      expect(delay).toBeLessThanOrEqual(Math.ceil(base * 1.1) + 1_000);
      // Not yet due: nothing fires.
      expect(await q.processDueWebhooks(nextAt - 1)).toBe(0);
      attemptedAt = Date.now();
      expect(await q.processDueWebhooks(nextAt)).toBe(1);
      row = q.listWebhookQueue({}).items.find((r) => r.id === row!.id);
    }

    expect(row?.status).toBe("failed");
    expect(row?.attempt_count).toBe(q.MAX_RETRIES + 1);
    expect(row?.last_error).toContain("HTTP 500");
    expect(fetchMock).toHaveBeenCalledTimes(q.MAX_RETRIES + 1);
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalledTimes(1));
  });

  it("filters by status and event_type and supports manual retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok", { status: 200 })));
    const failed = q.listWebhookQueue({ status: "failed", eventType: "payment_confirmed" });
    expect(failed.total).toBe(1);
    expect(q.listWebhookQueue({ status: "failed", eventType: "tamper_alert" }).total).toBe(0);

    const retried = await q.retryWebhookNow(failed.items[0].id);
    expect(retried?.status).toBe("delivered");
    expect(retried?.attempt_count).toBe(1);
  });
});
