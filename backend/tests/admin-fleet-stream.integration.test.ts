/**
 * #1385 — admin fleet SSE stream: headers, delivery of all five event types
 * within 500 ms, and the MAX_SSE_CONNECTIONS cap.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

process.env.MAX_SSE_CONNECTIONS = "2";
vi.mock("../src/middleware/adminAuth.js", () => ({
  requireAdminKey: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

const { adminFleetStreamRouter } = await import("../src/routes/adminFleetStream.js");
const { publishFleetEvent, FLEET_EVENT_TYPES } = await import("../src/lib/fleetEvents.js");

let server: http.Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use("/api/admin/fleet", adminFleetStreamRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, needle: string, timeoutMs: number) {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (!text.includes(needle)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`timed out waiting for ${needle}`);
    const chunk = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), remaining)),
    ]);
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

describe("GET /api/admin/fleet/stream", () => {
  it("streams every fleet event type within 500 ms and caps connections", async () => {
    const c1 = new AbortController();
    const res = await fetch(`${base}/api/admin/fleet/stream`, { signal: c1.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    const reader = res.body!.getReader();
    await readUntil(reader, "retry:", 500);

    for (const type of FLEET_EVENT_TYPES) {
      const started = Date.now();
      publishFleetEvent(type, "METER-1", `${type} summary`);
      const text = await readUntil(reader, `"event_type":"${type}"`, 500);
      expect(Date.now() - started).toBeLessThan(500);
      expect(text).toContain(`event: ${type}`);
      expect(text).toContain('"meter_id":"METER-1"');
    }

    const c2 = new AbortController();
    const second = await fetch(`${base}/api/admin/fleet/stream`, { signal: c2.signal });
    expect(second.status).toBe(200);
    const third = await fetch(`${base}/api/admin/fleet/stream`);
    expect(third.status).toBe(503);

    c1.abort();
    c2.abort();
  });
});
