import * as StellarSdk from "@stellar/stellar-sdk";
import type { StellarService } from "./stellar.js";

/**
 * Paginated access to the contract's meter registry (Issue #1325).
 *
 * `get_all_meters(offset, limit)` no longer returns every `Meter` struct in
 * one call (that exceeded Soroban read-entry limits at scale). It returns
 * one page of meter IDs plus a `has_more` flag:
 *
 *   get_all_meters(offset: u32, limit: u32) -> (Vec<String>, bool)
 *
 * `limit == 0` selects the contract default page size (50) and values above
 * 100 are capped at 100. Callers that need meter fields fetch each meter
 * with `get_meter(meter_id)`; the helpers below hide that fan-out so route
 * handlers keep working with plain meter objects.
 */

/** Page size used when aggregating the whole registry. */
export const METER_PAGE_SIZE = 50;
/** Contract-side cap on a single page. */
export const METER_PAGE_MAX = 100;

/** Anything with a StellarService-compatible `query` (allows test fakes). */
export type MeterQueryClient = Pick<StellarService, "query">;

export interface MeterIdPage {
  ids: string[];
  hasMore: boolean;
  offset: number;
  /** Effective limit sent to the contract (after defaulting/capping). */
  limit: number;
}

function effectiveLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return METER_PAGE_SIZE;
  return Math.min(METER_PAGE_MAX, Math.floor(limit));
}

/** Fetch one page of meter IDs via `get_all_meters(offset, limit)`. */
export async function fetchMeterIdPage(
  stellar: MeterQueryClient,
  offset = 0,
  limit = METER_PAGE_SIZE,
): Promise<MeterIdPage> {
  const safeOffset = Math.max(0, Math.floor(offset) || 0);
  const safeLimit = effectiveLimit(limit);
  const result = await stellar.query("get_all_meters", [
    StellarSdk.nativeToScVal(safeOffset, { type: "u32" }),
    StellarSdk.nativeToScVal(safeLimit, { type: "u32" }),
  ]);
  const native = StellarSdk.scValToNative(result) as unknown;
  // Contract returns a (Vec<String>, bool) tuple, decoded as [ids, hasMore].
  if (
    Array.isArray(native) &&
    native.length === 2 &&
    Array.isArray(native[0]) &&
    typeof native[1] === "boolean"
  ) {
    return {
      ids: native[0].map((id) => String(id)),
      hasMore: native[1],
      offset: safeOffset,
      limit: safeLimit,
    };
  }
  throw new Error(
    "Unexpected get_all_meters response: expected (Vec<String>, bool) tuple",
  );
}

/** Aggregate every registered meter ID, paging at `pageSize` (default 50). */
export async function fetchAllMeterIds(
  stellar: MeterQueryClient,
  pageSize = METER_PAGE_SIZE,
): Promise<string[]> {
  const ids: string[] = [];
  let offset = 0;
  for (;;) {
    const page = await fetchMeterIdPage(stellar, offset, pageSize);
    ids.push(...page.ids);
    // Stop on has_more=false; the empty-page guard also protects against a
    // contract that reports has_more=true with no progress.
    if (!page.hasMore || page.ids.length === 0) return ids;
    offset += page.ids.length;
  }
}

/**
 * Fetch full meter structs for the given IDs via `get_meter`, preserving
 * order. Each returned object gains `id` / `meter_id` (the on-chain Meter
 * struct itself carries neither). IDs whose meter no longer exists are
 * skipped; other query errors propagate.
 */
export async function fetchMetersByIds(
  stellar: MeterQueryClient,
  ids: string[],
): Promise<any[]> {
  const meters: any[] = [];
  // Bounded fan-out: one simulation per meter, 10 at a time.
  const CONCURRENCY = 10;
  for (let i = 0; i < ids.length; i += CONCURRENCY) {
    const batch = ids.slice(i, i + CONCURRENCY);
    const fetched = await Promise.all(
      batch.map(async (id) => {
        const result = await stellar.query("get_meter", [
          StellarSdk.nativeToScVal(id, { type: "string" }),
        ]);
        const meter = StellarSdk.scValToNative(result) as any;
        if (!meter || typeof meter !== "object") return null;
        return { ...meter, id, meter_id: id };
      }),
    );
    for (const meter of fetched) {
      if (meter) meters.push(meter);
    }
  }
  return meters;
}

/**
 * Replacement for the old unbounded `get_all_meters()` call: pages through
 * the registry at `pageSize` (default 50) and returns every meter struct.
 * Prefer `fetchMeterIdPage` + `fetchMetersByIds` where the API itself is
 * paginated, so a request does not fan out over the whole registry.
 */
export async function fetchAllMeters(
  stellar: MeterQueryClient,
  pageSize = METER_PAGE_SIZE,
): Promise<any[]> {
  const ids = await fetchAllMeterIds(stellar, pageSize);
  return fetchMetersByIds(stellar, ids);
}
