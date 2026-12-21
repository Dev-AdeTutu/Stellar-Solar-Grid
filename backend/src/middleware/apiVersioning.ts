/**
 * #1384 — API versioning.
 *
 * Every router in index.ts is mounted at `/api/...`. Rather than mount each
 * router three times, this middleware runs before them and rewrites the URL:
 *
 *   /api/v1/<path>  →  /api/<path>   (no behavioural change; Deprecation + Sunset headers)
 *   /api/<path>     →  unchanged     (deprecated alias of v1; same headers)
 *   /api/v2/<path>  →  /api/<path>   (response body reshaped by `v2Transform`)
 *
 * v2 response rules:
 *   - object keys are snake_case
 *   - timestamps are ISO 8601 strings (Date objects, epoch numbers and
 *     parseable date strings in timestamp-like fields)
 *   - top-level JSON arrays become `{ data: [...], meta: { total, cursor, has_more } }`
 *     paginated with `?limit=` (default 50, max 500) and an opaque `?cursor=`
 */
import type { NextFunction, Request, Response } from "express";

export const V1_SUNSET = process.env.API_V1_SUNSET ?? "Wed, 30 Jun 2027 00:00:00 GMT";
// RFC 9745: Deprecation is a structured-field date (@<unix seconds>).
export const V1_DEPRECATED_AT = process.env.API_V1_DEPRECATED_AT ?? "2026-12-20T00:00:00Z";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 500;

export type ApiVersion = "v1" | "v2";

declare module "express-serve-static-core" {
  interface Request {
    apiVersion?: ApiVersion;
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

export function toSnakeCase(key: string): string {
  if (/^[A-Z0-9_]+$/.test(key)) return key; // constants / already upper-snake
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

const TIMESTAMP_KEY = /(^|_)(at|time|timestamp|date|since|until|expires|expiry|deadline)$/;

function isTimestampKey(snakeKey: string): boolean {
  return TIMESTAMP_KEY.test(snakeKey);
}

/** Converts a value found under a timestamp-like key to ISO 8601, or returns it unchanged. */
export function toIsoTimestamp(value: unknown): unknown {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? value : value.toISOString();
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // Heuristic: < 1e11 is unix seconds (covers up to year 5138), otherwise ms.
    const ms = value < 1e11 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? value : d.toISOString();
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) {
    // Date-only strings (YYYY-MM-DD) are already ISO 8601; leave them alone.
    if (value.length === 10) return value;
    const d = new Date(value.replace(" ", "T"));
    return Number.isNaN(d.getTime()) ? value : d.toISOString();
  }
  return value;
}

export function transformV2Value(value: unknown, parentKey?: string): unknown {
  if (value instanceof Date) return toIsoTimestamp(value);
  if (Array.isArray(value)) return value.map((v) => transformV2Value(v, parentKey));
  if (value && typeof value === "object") {
    if (Buffer.isBuffer(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const sk = toSnakeCase(k);
      out[sk] = transformV2Value(v, sk);
    }
    return out;
  }
  if (parentKey && isTimestampKey(parentKey)) return toIsoTimestamp(value);
  return value;
}

function encodeCursor(offset: number): string {
  return Buffer.from(`o:${offset}`, "utf8").toString("base64url");
}

export function decodeCursor(cursor: unknown): number {
  if (typeof cursor !== "string" || cursor.length === 0) return 0;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const m = /^o:(\d+)$/.exec(raw);
    return m ? Number(m[1]) : 0;
  } catch {
    return 0;
  }
}

function parseLimit(limit: unknown): number {
  const n = Number(limit);
  if (!Number.isInteger(n) || n <= 0) return DEFAULT_PAGE_SIZE;
  return Math.min(n, MAX_PAGE_SIZE);
}

export interface V2Envelope<T = unknown> {
  data: T[];
  meta: { total: number; cursor: string | null; has_more: boolean };
}

export function paginate<T>(items: T[], query: { limit?: unknown; cursor?: unknown }): V2Envelope<T> {
  const limit = parseLimit(query.limit);
  const offset = Math.min(decodeCursor(query.cursor), items.length);
  const page = items.slice(offset, offset + limit);
  const next = offset + page.length;
  const hasMore = next < items.length;
  return {
    data: page,
    meta: { total: items.length, cursor: hasMore ? encodeCursor(next) : null, has_more: hasMore },
  };
}

/** Full v2 body transform: snake_case + ISO timestamps + array envelope. */
export function v2Transform(body: unknown, query: { limit?: unknown; cursor?: unknown } = {}): unknown {
  const transformed = transformV2Value(body);
  if (Array.isArray(transformed)) return paginate(transformed, query);
  return transformed;
}

// ── Middleware ──────────────────────────────────────────────────────────────

function setDeprecationHeaders(res: Response, successorPath: string): void {
  const deprecatedAt = Math.floor(new Date(V1_DEPRECATED_AT).getTime() / 1000);
  res.setHeader("Deprecation", `@${deprecatedAt}`);
  res.setHeader("Sunset", V1_SUNSET);
  res.append("Link", `<${successorPath}>; rel="successor-version"`);
}

const VERSION_PREFIX = /^\/api\/(v1|v2)(?=\/|$|\?)/;

export function apiVersioning(req: Request, res: Response, next: NextFunction): void {
  if (!req.url.startsWith("/api")) return next();

  const match = VERSION_PREFIX.exec(req.url);
  const version: ApiVersion = (match?.[1] as ApiVersion | undefined) ?? "v1";
  const unversionedUrl = match ? "/api" + req.url.slice(match[0].length) : req.url;
  req.url = unversionedUrl;
  req.apiVersion = version;
  res.setHeader("API-Version", version);

  if (version === "v1") {
    const pathOnly = req.url.split("?")[0];
    setDeprecationHeaders(res, pathOnly.replace(/^\/api/, "/api/v2"));
    return next();
  }

  // v2: reshape JSON bodies. res.json is used by every router; res.send with an
  // object funnels through res.json in Express, so wrapping json is enough.
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    // Error bodies keep their shape (keys still snake_cased) and are never paginated.
    if (res.statusCode >= 400) return originalJson(transformV2Value(body));
    return originalJson(v2Transform(body, req.query as Record<string, unknown>));
  }) as Response["json"];
  next();
}
