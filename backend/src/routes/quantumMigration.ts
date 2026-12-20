import { Router, Request, Response } from "express";
import * as StellarSdk from "@stellar/stellar-sdk";
import { requireAdminKey } from "../middleware/adminAuth.js";
import {
  computeQuantumMigrationStatus,
  migrationDeadlineFromEnv,
  MeterMigrationRecord,
} from "../lib/quantumMigration.js";

/**
 * Issue #1327 — GET /api/admin/meters/quantum-migration-status
 * Admin-only. Reports percentage of meters migrated to post-quantum keys.
 */
export function createQuantumMigrationRouter(
  fetchMeters: () => Promise<MeterMigrationRecord[]>,
  migrationDeadline: number = migrationDeadlineFromEnv(),
) {
  const router = Router();
  router.get(
    "/meters/quantum-migration-status",
    requireAdminKey,
    async (_req: Request, res: Response) => {
      try {
        const meters = await fetchMeters();
        const ledgerParam = Number(_req.query.current_ledger);
        const currentLedger =
          Number.isFinite(ledgerParam) && ledgerParam > 0
            ? Math.floor(ledgerParam)
            : null;
        res.json(
          computeQuantumMigrationStatus(meters, migrationDeadline, currentLedger),
        );
      } catch (err: any) {
        res.status(502).json({
          error: err?.message ?? "Failed to fetch meters",
          code: "QUANTUM_MIGRATION_STATUS_FAILED",
        });
      }
    },
  );
  return router;
}

/** Default router wired to the on-chain meter registry. */
export function quantumMigrationRouter(stellar: {
  query: (method: string, args: unknown[]) => Promise<unknown>;
}) {
  return createQuantumMigrationRouter(async () => {
    const result = await stellar.query("get_all_meters", []);
    return (StellarSdk.scValToNative(result as any) as MeterMigrationRecord[]) ?? [];
  });
}
