/**
 * Contract emergency pause admin endpoints (#1381).
 *
 *   POST /api/admin/contract/pause    — invoke the contract's admin-only `pause`
 *   POST /api/admin/contract/unpause  — invoke the contract's admin-only `unpause`
 *
 * While paused, `make_payment`, `update_usage` and `batch_update_usage`
 * return `ContractPaused`; read-only methods keep working. The current flag
 * is exposed on GET /api/health as `contractPaused`.
 */
import { Router } from "express";
import * as StellarSdk from "@stellar/stellar-sdk";
import { requireAdminKey } from "../middleware/adminAuth.js";

export interface ContractPauseClient {
  invoke(method: string, args: StellarSdk.xdr.ScVal[]): Promise<string>;
  query(method: string, args: StellarSdk.xdr.ScVal[]): Promise<unknown>;
}

/** Contract error codes from `ContractError` in contracts/solar_grid. */
const ALREADY_PAUSED = 22;
const NOT_PAUSED = 23;

let cachedPaused: { value: boolean; at: number } | null = null;
const CACHE_TTL_MS = Number(process.env.CONTRACT_PAUSE_CACHE_MS ?? 10_000);

/** Read `is_paused` from the contract (cached briefly). Returns null when unreachable. */
export async function getContractPaused(client: ContractPauseClient): Promise<boolean | null> {
  if (cachedPaused && Date.now() - cachedPaused.at < CACHE_TTL_MS) return cachedPaused.value;
  try {
    const retval = await client.query("is_paused", []);
    const value = retval ? Boolean(StellarSdk.scValToNative(retval as StellarSdk.xdr.ScVal)) : false;
    cachedPaused = { value, at: Date.now() };
    return value;
  } catch {
    return cachedPaused?.value ?? null;
  }
}

export function resetContractPauseCache(): void {
  cachedPaused = null;
}

function contractErrorCode(err: unknown): number | null {
  const match = /Error\(Contract, #(\d+)\)/.exec(String((err as Error)?.message ?? err));
  return match ? Number(match[1]) : null;
}

export function createAdminContractPauseRouter(client: ContractPauseClient): Router {
  const router = Router();

  const handler = (method: "pause" | "unpause") => async (_req: any, res: any) => {
    try {
      const txHash = await client.invoke(method, []);
      cachedPaused = { value: method === "pause", at: Date.now() };
      res.json({
        contractPaused: method === "pause",
        txHash,
        actor: process.env.ADMIN_ID ?? "admin",
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      const code = contractErrorCode(err);
      if (code === ALREADY_PAUSED) {
        return res.status(409).json({ error: "Contract is already paused", code: "ALREADY_PAUSED" });
      }
      if (code === NOT_PAUSED) {
        return res.status(409).json({ error: "Contract is not paused", code: "NOT_PAUSED" });
      }
      res.status(502).json({ error: (err as Error)?.message ?? "Contract invocation failed" });
    }
  };

  router.post("/contract/pause", requireAdminKey, handler("pause"));
  router.post("/contract/unpause", requireAdminKey, handler("unpause"));
  return router;
}
