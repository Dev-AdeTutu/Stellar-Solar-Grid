/**
 * POST /api/admin/meters/bulk-register — register many meters at once (#1306).
 *
 * Accepts either:
 *   - JSON `{ "csv": "<csv text>" }` (or a raw `text/csv` body), with the
 *     columns `meter_id, owner_address, location_lat, location_lng`
 *   - JSON `{ "meters": [{ meter_id, owner_address, location_lat?, location_lng? }] }`
 *     (used by the QR bulk-scan mode)
 *
 * Every row is validated with Zod; invalid rows are reported with their row
 * number and never block valid ones. `?dry_run=true` validates only (preview).
 * Each valid row triggers one on-chain `register_meter` call.
 */
import express, { Router } from "express";
import * as StellarSdk from "@stellar/stellar-sdk";
import { z } from "zod";
import { requireAdminKey } from "../middleware/adminAuth.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { resolveMeterLocation, saveMeterLocation, LocationError } from "../lib/meterGeo.js";
import { setGeofence, geofenceRadiusMeters } from "../lib/geofencing.js";
import { logger } from "../lib/logger.js";
import { stellarService as stellar } from "../lib/stellar.js";

const MAX_ROWS = 500;

const RowSchema = z.object({
  meter_id: z
    .string()
    .trim()
    .min(1, "meter_id is required")
    .max(12, "meter_id must be at most 12 characters")
    .regex(/^[A-Za-z0-9_]+$/, "meter_id may only contain letters, digits and underscores"),
  owner_address: z.string().trim().regex(/^G[A-Z2-7]{55}$/, "Invalid Stellar account address format"),
  location_lat: z.coerce.number().min(-90, "location_lat must be between -90 and 90").max(90, "location_lat must be between -90 and 90").optional(),
  location_lng: z.coerce.number().min(-180, "location_lng must be between -180 and 180").max(180, "location_lng must be between -180 and 180").optional(),
});

type Row = z.infer<typeof RowSchema>;
export type RowError = { row: number; meter_id: string | null; errors: string[] };

/** Minimal RFC-4180 style CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

function rowsFromCsv(csv: string): { rows: Record<string, unknown>[]; headerError?: string } {
  const table = parseCsv(csv);
  if (table.length === 0) return { rows: [], headerError: "CSV is empty" };
  const header = table[0].map((h) => h.trim().toLowerCase());
  for (const required of ["meter_id", "owner_address"]) {
    if (!header.includes(required)) return { rows: [], headerError: `CSV is missing the "${required}" column` };
  }
  const rows = table.slice(1).map((cells) => {
    const obj: Record<string, unknown> = {};
    header.forEach((name, idx) => {
      const v = (cells[idx] ?? "").trim();
      if (v !== "") obj[name] = v;
    });
    return obj;
  });
  return { rows };
}

export const adminBulkRegisterRouter = Router();

adminBulkRegisterRouter.post(
  "/bulk-register",
  requireAdminKey,
  express.text({ type: "text/csv", limit: "1mb" }),
  asyncHandler(async (req, res) => {
    let raw: Record<string, unknown>[];
    if (typeof req.body === "string") {
      const parsed = rowsFromCsv(req.body);
      if (parsed.headerError) return res.status(400).json({ error: parsed.headerError, code: "VALIDATION_ERROR" });
      raw = parsed.rows;
    } else if (typeof req.body?.csv === "string") {
      const parsed = rowsFromCsv(req.body.csv);
      if (parsed.headerError) return res.status(400).json({ error: parsed.headerError, code: "VALIDATION_ERROR" });
      raw = parsed.rows;
    } else if (Array.isArray(req.body?.meters)) {
      raw = req.body.meters;
    } else {
      return res.status(400).json({ error: "Provide a CSV (csv field or text/csv body) or a meters array", code: "VALIDATION_ERROR" });
    }
    if (raw.length === 0) return res.status(400).json({ error: "No meter rows found", code: "VALIDATION_ERROR" });
    if (raw.length > MAX_ROWS) {
      return res.status(400).json({ error: `At most ${MAX_ROWS} meters can be registered at once`, code: "VALIDATION_ERROR" });
    }

    // Per-row validation. `row` is the spreadsheet row number (header = 1).
    const valid: { row: number; data: Row }[] = [];
    const invalid: RowError[] = [];
    const seen = new Set<string>();
    raw.forEach((item, idx) => {
      const row = idx + 2;
      const parsed = RowSchema.safeParse(item);
      const id = typeof (item as { meter_id?: unknown })?.meter_id === "string" ? (item as { meter_id: string }).meter_id.trim() : null;
      if (!parsed.success) {
        invalid.push({ row, meter_id: id, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "row"}: ${i.message}`) });
        return;
      }
      const d = parsed.data;
      if ((d.location_lat === undefined) !== (d.location_lng === undefined)) {
        invalid.push({ row, meter_id: d.meter_id, errors: ["location_lat and location_lng must be provided together"] });
        return;
      }
      if (seen.has(d.meter_id)) {
        invalid.push({ row, meter_id: d.meter_id, errors: ["Duplicate meter_id in upload"] });
        return;
      }
      seen.add(d.meter_id);
      valid.push({ row, data: d });
    });

    if (req.query.dry_run === "true") {
      return res.json({ dry_run: true, valid: valid.map((v) => ({ row: v.row, ...v.data })), invalid });
    }

    const results: Array<{ row: number; meter_id: string; ok: boolean; hash?: string; error?: string }> = [];
    for (const { row, data } of valid) {
      try {
        const location =
          data.location_lat !== undefined ? await resolveMeterLocation(data.location_lat, data.location_lng) : undefined;
        const hash = await stellar.invoke("register_meter", [
          StellarSdk.nativeToScVal(data.meter_id, { type: "symbol" }),
          StellarSdk.nativeToScVal(data.owner_address, { type: "address" }),
        ]);
        if (location) {
          saveMeterLocation(data.meter_id, location);
          setGeofence({
            meterId: data.meter_id,
            latitude: location.lat,
            longitude: location.lng,
            radiusMeters: geofenceRadiusMeters(),
          });
        }
        results.push({ row, meter_id: data.meter_id, ok: true, hash });
      } catch (err) {
        const message = err instanceof LocationError ? err.message : err instanceof Error ? err.message : "Registration failed";
        logger.warn("Bulk meter registration row failed", { meterId: data.meter_id, row, err });
        results.push({ row, meter_id: data.meter_id, ok: false, error: message });
      }
    }
    for (const bad of invalid) {
      results.push({ row: bad.row, meter_id: bad.meter_id ?? "", ok: false, error: bad.errors.join("; ") });
    }
    results.sort((a, b) => a.row - b.row);

    const succeeded = results.filter((r) => r.ok).length;
    res.status(succeeded === 0 ? 400 : 200).json({
      total: raw.length,
      succeeded,
      failed: results.length - succeeded,
      results,
      invalid,
    });
  }),
);
