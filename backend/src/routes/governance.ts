/**
 * DAO governance API (#1329).
 *
 *   GET /api/governance/treasury/signers
 *     TreasurySigner list, M-of-N configuration and pending large-spend
 *     approvals from the multisig wallet contract. Returns
 *     `configured: false` with empty lists when
 *     TREASURY_MULTISIG_CONTRACT_ID is not set, rather than failing.
 */
import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import {
  getTreasurySigners,
  type TreasuryViewReader,
} from "../lib/governanceTreasury.js";

export function createGovernanceRouter(
  options: {
    contractId?: string;
    reader?: TreasuryViewReader;
  } = {},
): Router {
  const router = Router();

  router.get(
    "/treasury/signers",
    asyncHandler(async (_req, res) => {
      const contractId = options.contractId ?? process.env.TREASURY_MULTISIG_CONTRACT_ID;
      try {
        const view = await getTreasurySigners(contractId, options.reader);
        return res.json(view);
      } catch (err) {
        return res.status(502).json({
          error: "Failed to read treasury signers from contract",
          code: "TREASURY_QUERY_FAILED",
          details: err instanceof Error ? err.message : String(err),
        });
      }
    }),
  );

  return router;
}
