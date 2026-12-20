/**
 * Tests for the paginated get_all_meters helpers (Issue #1325).
 * Uses a fake query client that mimics the contract's
 * (Vec<String>, bool) tuple return and per-meter get_meter lookups.
 */
import { describe, it, expect, vi } from "vitest";
import * as StellarSdk from "@stellar/stellar-sdk";
import {
  fetchMeterIdPage,
  fetchAllMeterIds,
  fetchAllMeters,
  METER_PAGE_SIZE,
} from "./allMeters.js";

function fakeStellar(total: number) {
  const ids = Array.from({ length: total }, (_, i) => `METER_${i}`);
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const query = vi.fn(async (method: string, args: StellarSdk.xdr.ScVal[]) => {
    const nativeArgs = args.map((a) => StellarSdk.scValToNative(a));
    calls.push({ method, args: nativeArgs });
    if (method === "get_all_meters") {
      const [offset, limit] = nativeArgs as [number, number];
      const page = ids.slice(offset, offset + limit);
      // Soroban tuple (Vec<String>, bool) is an ScVal vec of [vec, bool];
      // nativeToScVal cannot encode heterogeneous arrays directly.
      return StellarSdk.xdr.ScVal.scvVec([
        StellarSdk.nativeToScVal(page),
        StellarSdk.nativeToScVal(offset + page.length < total),
      ]);
    }
    if (method === "get_meter") {
      const [id] = nativeArgs as [string];
      return StellarSdk.nativeToScVal({ owner: "GOWNER", active: true, units_used: 7 });
    }
    throw new Error(`unexpected method ${method}`);
  });
  return { client: { query } as any, calls, ids };
}

describe("fetchMeterIdPage", () => {
  it("passes offset/limit as u32 args and decodes has_more", async () => {
    const { client, calls } = fakeStellar(120);
    const page = await fetchMeterIdPage(client, 50, 50);
    expect(calls[0]).toEqual({ method: "get_all_meters", args: [50, 50] });
    expect(page.ids).toHaveLength(50);
    expect(page.ids[0]).toBe("METER_50");
    expect(page.hasMore).toBe(true);
  });

  it("defaults limit to 50 and caps it at 100", async () => {
    const { client, calls } = fakeStellar(500);
    await fetchMeterIdPage(client, 0, 0);
    await fetchMeterIdPage(client, 0, 10_000);
    expect(calls[0].args).toEqual([0, METER_PAGE_SIZE]);
    expect(calls[1].args).toEqual([0, 100]);
  });

  it("returns empty page with hasMore=false beyond the end", async () => {
    const { client } = fakeStellar(3);
    const page = await fetchMeterIdPage(client, 10, 50);
    expect(page.ids).toEqual([]);
    expect(page.hasMore).toBe(false);
  });
});

describe("fetchAllMeterIds / fetchAllMeters", () => {
  it("aggregates pages of 50 until has_more is false", async () => {
    const { client, calls, ids } = fakeStellar(125);
    const all = await fetchAllMeterIds(client);
    expect(all).toEqual(ids);
    const pageCalls = calls.filter((c) => c.method === "get_all_meters");
    expect(pageCalls.map((c) => c.args)).toEqual([
      [0, 50],
      [50, 50],
      [100, 50],
    ]);
  });

  it("handles an exactly-full final page without an extra empty fetch loop", async () => {
    const { client, calls } = fakeStellar(100);
    const all = await fetchAllMeterIds(client);
    expect(all).toHaveLength(100);
    expect(calls.filter((c) => c.method === "get_all_meters")).toHaveLength(2);
  });

  it("fetchAllMeters hydrates structs and attaches id/meter_id", async () => {
    const { client } = fakeStellar(3);
    const meters = await fetchAllMeters(client);
    expect(meters).toHaveLength(3);
    expect(meters[1]).toMatchObject({
      id: "METER_1",
      meter_id: "METER_1",
      active: true,
      units_used: 7n,
    });
  });

  it("empty registry yields no meters", async () => {
    const { client } = fakeStellar(0);
    await expect(fetchAllMeters(client)).resolves.toEqual([]);
  });
});
