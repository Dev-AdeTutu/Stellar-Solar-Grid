import { env } from "@/lib/env";

/**
 * #1384 — versioned backend API helpers.
 *
 * The backend serves every route under /api/v1 (deprecated) and /api/v2.
 * `NEXT_PUBLIC_API_VERSION` (default "v2") picks which one the frontend calls.
 */

export type ApiVersion = "v1" | "v2";

export const API_VERSION: ApiVersion = env.NEXT_PUBLIC_API_VERSION;

/**
 * Turns an unversioned API path into the versioned one:
 *   apiPath("/api/meters")   → "/api/v2/meters"
 *   apiPath("meters/1")      → "/api/v2/meters/1"
 * A path that already carries a version is returned unchanged.
 */
export function apiPath(path: string, version: ApiVersion = API_VERSION): string {
  let p = path.startsWith("/") ? path : `/${path}`;
  if (/^\/api\/v\d+(\/|$|\?)/.test(p)) return p;
  if (p === "/api" || p.startsWith("/api/") || p.startsWith("/api?")) p = p.slice(4);
  return `/api/${version}${p}`;
}

/** Full URL for a backend API path, e.g. apiUrl("/api/meters"). */
export function apiUrl(path: string, base: string = env.NEXT_PUBLIC_API_URL): string {
  return `${base.replace(/\/+$/, "")}${apiPath(path)}`;
}

export interface V2Meta {
  total: number;
  cursor: string | null;
  has_more: boolean;
}

export interface V2ListEnvelope<T> {
  data: T[];
  meta: V2Meta;
}

export function isV2ListEnvelope(body: unknown): body is V2ListEnvelope<unknown> {
  if (!body || typeof body !== "object") return false;
  const b = body as Record<string, unknown>;
  const meta = b.meta as Record<string, unknown> | undefined;
  return (
    Array.isArray(b.data) &&
    !!meta &&
    typeof meta.total === "number" &&
    typeof meta.has_more === "boolean" &&
    (meta.cursor === null || typeof meta.cursor === "string")
  );
}
