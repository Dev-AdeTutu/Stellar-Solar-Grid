#!/usr/bin/env tsx
/**
 * Issue #1327 — CLI to plan/execute meter migration to post-quantum keys.
 *
 * Usage:
 *   npx tsx scripts/migrate-to-pq.ts --dry-run [--deadline <ledger>]
 *   ADMIN_API_KEY=... npx tsx scripts/migrate-to-pq.ts \
 *     --status-url http://localhost:3001/api/admin/meters/quantum-migration-status
 *
 * Dry-run (default) only prints the migration plan and current status; it
 * never prints secrets. Registering each meter's PQC key on-chain is done
 * by the meter owner via `register_pqc_key`; this script reports which
 * meters are still pending so operators can follow up before the deadline,
 * after which classical-only signatures are rejected.
 */
import {
  acceptsClassicalSignature,
  computeQuantumMigrationStatus,
} from "../backend/src/lib/quantumMigration.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const deadline = Number(
    arg("--deadline") ?? process.env.QUANTUM_MIGRATION_DEADLINE_LEDGER ?? 0,
  );
  const statusUrl = arg("--status-url") ?? process.env.QUANTUM_MIGRATION_STATUS_URL;
  const dryRun = !process.argv.includes("--execute");

  console.log(`Quantum migration ${dryRun ? "(dry-run)" : "(execute)"}`);
  console.log(`migration_deadline ledger: ${deadline || "not set"}`);
  if (deadline > 0) {
    console.log(
      `classical signatures accepted now: ${acceptsClassicalSignature(0, deadline)} (until ledger ${deadline})`,
    );
  }

  if (!statusUrl) {
    console.log(
      "No --status-url given; pass the admin status endpoint to list pending meters.",
    );
    console.log(
      "Plan: 1) owners register PQC keys (register_pqc_key) 2) dual-sign during transition 3) after deadline classical-only is rejected.",
    );
    return;
  }

  const headers: Record<string, string> = {};
  if (process.env.ADMIN_API_KEY) headers["x-admin-key"] = process.env.ADMIN_API_KEY;
  const res = await fetch(statusUrl, { headers });
  if (!res.ok) throw new Error(`status endpoint returned ${res.status}`);
  const status = (await res.json()) as ReturnType<
    typeof computeQuantumMigrationStatus
  >;
  console.log(JSON.stringify(status, null, 2));
  if (status.pending_meters > 0) {
    console.log(
      `${status.pending_meters} meter(s) still pending PQC registration before the deadline.`,
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
