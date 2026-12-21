/**
 * #1384 — /api/v1 and /api/v2 namespaces.
 *
 * Exercises the versioning middleware against a small router mounted the same
 * way index.ts mounts every real router (at /api/...), and runs every
 * assertion against both version prefixes.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import {
  apiVersioning,
  decodeCursor,
  toIsoTimestamp,
  toSnakeCase,
  v2Transform,
} from "../src/middleware/apiVersioning.js";

const METERS = Array.from({ length: 7 }, (_, i) => ({
  meterId: `M-${i}`,
  ownerAddress: `G${i}`,
  createdAt: 1_700_000_000 + i, // unix seconds
  lastPaymentAt: new Date(Date.UTC(2026, 0, i + 1)),
}));

function buildApp() {
  const app = express();
  app.use(apiVersioning);
  const router = express.Router();
  router.get("/", (_req, res) => res.json(METERS));
  router.get("/:id", (req, res) => {
    const m = METERS.find((x) => x.meterId === req.params.id);
    if (!m) return res.status(404).json({ errorCode: "NOT_FOUND" });
    res.json(m);
  });
  app.use("/api/meters", router);
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  return app;
}

let server: Server;
let base = "";

beforeAll(async () => {
  server = buildApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function get(path: string) {
  const r = await fetch(base + path);
  const headers: Record<string, string> = {};
  r.headers.forEach((v, k) => (headers[k] = v));
  return { status: r.status, headers, body: await r.json() };
}

describe("v1 and the unversioned alias", () => {
  for (const prefix of ["/api", "/api/v1"]) {
    it(`${prefix} returns the original response unchanged`, async () => {
      const res = await get(`${prefix}/meters`);
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(7);
      expect(res.body[0].meterId).toBe("M-0");
      expect(res.body[0].createdAt).toBe(1_700_000_000);
    });

    it(`${prefix} sends Deprecation, Sunset and successor Link headers`, async () => {
      const res = await get(`${prefix}/meters/M-1`);
      expect(res.headers["api-version"]).toBe("v1");
      expect(res.headers.deprecation).toMatch(/^@\d+$/);
      expect(new Date(res.headers.sunset).getTime()).not.toBeNaN();
      expect(res.headers.link).toContain("</api/v2/meters/M-1>");
      expect(res.headers.link).toContain('rel="successor-version"');
    });

    it(`${prefix} keeps 404 behaviour`, async () => {
      const res = await get(`${prefix}/meters/missing`);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ errorCode: "NOT_FOUND" });
    });
  }
});

describe("v2", () => {
  it("returns snake_case keys and ISO 8601 timestamps", async () => {
    const res = await get("/api/v2/meters/M-2");
    expect(res.status).toBe(200);
    expect(res.headers["api-version"]).toBe("v2");
    expect(res.headers.deprecation).toBeUndefined();
    expect(res.body).toEqual({
      meter_id: "M-2",
      owner_address: "G2",
      created_at: new Date((1_700_000_000 + 2) * 1000).toISOString(),
      last_payment_at: "2026-01-03T00:00:00.000Z",
    });
  });

  it("wraps lists in a {data, meta} envelope with cursor pagination", async () => {
    const first = await get("/api/v2/meters?limit=3");
    expect(first.body.data).toHaveLength(3);
    expect(first.body.meta).toMatchObject({ total: 7, has_more: true });
    expect(first.body.data[0].meter_id).toBe("M-0");

    const second = await get(`/api/v2/meters?limit=3&cursor=${first.body.meta.cursor}`);
    expect(second.body.data.map((m: { meter_id: string }) => m.meter_id)).toEqual(["M-3", "M-4", "M-5"]);

    const last = await get(`/api/v2/meters?limit=3&cursor=${second.body.meta.cursor}`);
    expect(last.body.data).toHaveLength(1);
    expect(last.body.meta).toEqual({ total: 7, cursor: null, has_more: false });
  });

  it("does not paginate error bodies", async () => {
    const res = await get("/api/v2/meters/missing");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error_code: "NOT_FOUND" });
  });

  it("routes non-list endpoints like /health", async () => {
    const res = await get("/api/v2/health");
    expect(res.body).toEqual({ status: "ok" });
  });
});

describe("helpers", () => {
  it("toSnakeCase", () => {
    expect(toSnakeCase("meterId")).toBe("meter_id");
    expect(toSnakeCase("totalKWhUsed")).toBe("total_k_wh_used");
    expect(toSnakeCase("HTTPStatus")).toBe("http_status");
    expect(toSnakeCase("already_snake")).toBe("already_snake");
    expect(toSnakeCase("ADMIN_KEY")).toBe("ADMIN_KEY");
  });

  it("toIsoTimestamp handles seconds, ms, strings and leaves other values", () => {
    expect(toIsoTimestamp(0)).toBe(0);
    expect(toIsoTimestamp(1_700_000_000)).toBe("2023-11-14T22:13:20.000Z");
    expect(toIsoTimestamp(1_700_000_000_000)).toBe("2023-11-14T22:13:20.000Z");
    expect(toIsoTimestamp("2026-01-01 10:00:00Z")).toBe("2026-01-01T10:00:00.000Z");
    expect(toIsoTimestamp("2026-01-01")).toBe("2026-01-01");
    expect(toIsoTimestamp("not a date")).toBe("not a date");
  });

  it("leaves numbers outside timestamp keys alone", () => {
    expect(v2Transform({ balance: 1_700_000_000 })).toEqual({ balance: 1_700_000_000 });
  });

  it("decodeCursor rejects garbage", () => {
    expect(decodeCursor("%%%")).toBe(0);
    expect(decodeCursor(undefined)).toBe(0);
  });
});
