/**
 * Issue #1327 — Quantum-resistant migration (dual-signing transition).
 *
 * Pure helpers shared by the admin status API and the migrate-to-pq CLI.
 * During the transition both classical (ECDSA/Ed25519) and post-quantum
 * (ML-DSA / SLH-DSA) signatures are accepted; after `migration_deadline`
 * (a ledger sequence) classical-only signatures are rejected.
 */

export interface MeterMigrationRecord {
  id?: string;
  meter_id?: string;
  owner?: string;
  /** Set by on-chain / registry sync when a PQC key is registered. */
  pqc_migrated?: boolean;
  is_pqc_migrated?: boolean;
  pqc_public_key?: string | null;
  quantum_migrated?: boolean;
}

export interface QuantumMigrationStatus {
  migration_deadline: number;
  current_ledger: number | null;
  transition_active: boolean;
  total_meters: number;
  migrated_meters: number;
  pending_meters: number;
  percentage_migrated: number;
}

export function isMeterMigrated(meter: MeterMigrationRecord): boolean {
  return Boolean(
    meter.pqc_migrated ??
      meter.is_pqc_migrated ??
      meter.quantum_migrated ??
      (meter.pqc_public_key ? true : false),
  );
}

/** Classical signatures are accepted until the deadline ledger passes. */
export function acceptsClassicalSignature(
  currentLedger: number,
  migrationDeadline: number,
): boolean {
  return migrationDeadline === 0 || currentLedger <= migrationDeadline;
}

export function computeQuantumMigrationStatus(
  meters: MeterMigrationRecord[],
  migrationDeadline: number,
  currentLedger: number | null = null,
): QuantumMigrationStatus {
  const migrated = meters.filter(isMeterMigrated).length;
  const total = meters.length;
  return {
    migration_deadline: migrationDeadline,
    current_ledger: currentLedger,
    transition_active:
      currentLedger === null
        ? true
        : acceptsClassicalSignature(currentLedger, migrationDeadline),
    total_meters: total,
    migrated_meters: migrated,
    pending_meters: total - migrated,
    percentage_migrated:
      total === 0 ? 0 : Math.round((migrated / total) * 10_000) / 100,
  };
}

export function migrationDeadlineFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.QUANTUM_MIGRATION_DEADLINE_LEDGER ?? "0";
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}
