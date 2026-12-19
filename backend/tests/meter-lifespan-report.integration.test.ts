import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import QRCode from "qrcode";
import {
  _resetLifespan,
  recordFailure,
  recordMaintenance,
  setInstallDate,
} from "../src/lib/lifespan.js";
import { meterLifespanReportRouter } from "../src/routes/meterLifespanReport.js";

const app = express();
app.use("/api/meters", meterLifespanReportRouter);

let server: Server;
let baseUrl: string;

function get(path: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    httpRequest(`${baseUrl}${path}`, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
    }).on("error", reject).end();
  });
}

beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(() => {
  _resetLifespan();
  vi.stubEnv("BRAND_NAME", "Acme Solar Operations");
  vi.stubEnv("BRAND_LOGO_URL", "");
  vi.stubEnv("PUBLIC_BASE_URL", "https://solar.example.test");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET /api/meters/:meterId/lifespan/report.pdf", () => {
  it("returns a multi-page PDF with all report sections and a meter QR image", async () => {
    const meterId = "METER-1312";
    setInstallDate(meterId, "2022-01-01T00:00:00.000Z");
    recordFailure({ meterId, cause: "overheating", occurredAt: "2026-01-12T00:00:00.000Z", downtimeHours: 3, repairCost: 120 });
    recordFailure({ meterId, cause: "moisture", occurredAt: "2026-03-05T00:00:00.000Z", downtimeHours: 2, repairCost: 75 });
    recordMaintenance(meterId, "clean-vents", "2026-05-10T00:00:00.000Z");

    const response = await get(`/api/meters/${meterId}/lifespan/report.pdf`);
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/pdf");
    expect(response.headers["content-disposition"]).toBe(`attachment; filename="meter-lifespan-${meterId}.pdf"`);
    expect(response.headers["cache-control"]).toBe("private, no-store");

    expect(response.body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const source = response.body.toString("latin1");
    for (const section of ["Executive Summary", "Health Score", "Maintenance Timeline", "Maintenance ROI", "Recommendations"]) {
      expect(source).toContain(section);
    }
    expect(source).toContain("Acme Solar Operations");
    expect(source).toContain("Clean vents and check enclosure airflow");
    expect(source).toContain("Scan to view meter");
    expect(source).toContain("/Count 4");
    expect(source).toMatch(/\/Subtype \/Image/);
  });

  it("loads and embeds a configured PNG brand logo without compromising report delivery", async () => {
    vi.stubEnv("BRAND_LOGO_URL", "https://assets.example.test/logo.png");
    const logoPng = await QRCode.toBuffer("brand-logo", { type: "png", width: 80 });
    const fetchMock = vi.fn(async () => new Response(logoPng, {
      status: 200,
      headers: { "content-type": "image/png", "content-length": String(logoPng.length) },
    }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await get("/api/meters/METER-LOGO/lifespan/report.pdf");
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
    const source = response.body.toString("latin1");
    expect(source).toContain("Acme Solar Operations");
    expect(source.match(/\/Subtype \/Image/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("rejects malformed meter IDs before generating a report", async () => {
    const response = await get("/api/meters/bad%21id/lifespan/report.pdf");
    expect(response.status).toBe(400);
    expect(response.body.toString("utf8")).toContain("VALIDATION_ERROR");
  });
});
