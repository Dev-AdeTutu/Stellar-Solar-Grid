/**
 * Client-side chunking for the contract's `batch_deactivate_meters`
 * (Issue #1330).
 *
 * A single Soroban transaction can only deactivate so many meters before it
 * exhausts the per-transaction instruction budget (batches above ~50 fail
 * with resource exhaustion), so the contract caps one call at
 * `MAX_BATCH_SIZE` (40) meter IDs and rejects larger batches with
 * `BatchTooLarge`. A contract invocation cannot split itself across
 * transactions — that has to happen here, client-side: split the ID list
 * into sub-batches of at most `MAX_BATCH_SIZE` and submit one transaction
 * per sub-batch, sequentially (sequential submission also avoids account
 * sequence-number contention between chunks).
 *
 * Partial failure is explicit, never silent: if one chunk's transaction
 * fails, every meter in that chunk is reported with
 * `success: false, reason: "chunk_failed: …"`, the remaining chunks are
 * still submitted, and the aggregate counts distinguish deactivated /
 * skipped (already inactive or not found, per the contract summary) /
 * failed (chunk transaction failed) meters.
 */

/**
 * Maximum meter IDs per `batch_deactivate_meters` transaction. Must match
 * `MAX_BATCH_SIZE` in contracts/solar_grid/src/lib.rs. Overridable via the
 * `MAX_BATCH_SIZE` env var (same convention as src/iot/bridge.ts), but
 * clamped to the contract cap — a larger value would just make every chunk
 * fail on-chain with `BatchTooLarge`.
 */
export const CONTRACT_MAX_BATCH_SIZE = 40;

export function resolveMaxBatchSize(
  envValue: string | undefined = process.env.MAX_BATCH_SIZE,
): number {
  const parsed = Number(envValue ?? CONTRACT_MAX_BATCH_SIZE);
  if (!Number.isFinite(parsed) || parsed < 1) return CONTRACT_MAX_BATCH_SIZE;
  return Math.min(Math.floor(parsed), CONTRACT_MAX_BATCH_SIZE);
}

export const MAX_BATCH_SIZE = resolveMaxBatchSize();

/** Per-meter outcome, mirroring the contract's `BatchDeactivateResult`. */
export interface BatchDeactivateMeterResult {
  meter_id: string;
  success: boolean;
  /** "ok" | "inactive" | "not_found" from the contract, or "chunk_failed: …". */
  reason: string;
}

/** Decoded contract `BatchDeactivateSummary` for one chunk, plus its tx hash. */
export interface BatchDeactivateChunkSummary {
  hash: string;
  total: number;
  deactivated: number;
  skipped: number;
  results: BatchDeactivateMeterResult[];
}

/** Submits ONE chunk (<= MAX_BATCH_SIZE IDs) as a single transaction. */
export type BatchDeactivateChunkInvoker = (
  meterIds: string[],
) => Promise<BatchDeactivateChunkSummary>;

export interface BatchDeactivateChunkOutcome {
  index: number;
  meter_ids: string[];
  status: "submitted" | "failed";
  hash?: string;
  deactivated: number;
  skipped: number;
  failed: number;
  error?: string;
}

export interface BatchDeactivateAggregate {
  total: number;
  deactivated: number;
  skipped: number;
  /** Meters whose chunk transaction failed (not attempted on-chain). */
  failed: number;
  /** True when at least one chunk failed but others were submitted. */
  partial_failure: boolean;
  chunk_size: number;
  chunks: BatchDeactivateChunkOutcome[];
  results: BatchDeactivateMeterResult[];
}

/** Split `ids` into consecutive chunks of at most `size`, preserving order. */
export function chunkMeterIds(ids: string[], size: number = MAX_BATCH_SIZE): string[][] {
  if (!Number.isInteger(size) || size < 1) {
    throw new Error(`chunk size must be a positive integer, received ${size}`);
  }
  const chunks: string[][] = [];
  for (let offset = 0; offset < ids.length; offset += size) {
    chunks.push(ids.slice(offset, offset + size));
  }
  return chunks;
}

/**
 * Deactivate any number of meters by submitting sequential
 * `batch_deactivate_meters` transactions of at most `chunkSize` IDs each
 * and aggregating the per-meter results. A failed chunk does not abort the
 * remaining chunks; its meters are reported as failed (see header).
 */
export async function batchDeactivateMeters(
  meterIds: string[],
  invokeChunk: BatchDeactivateChunkInvoker,
  chunkSize: number = MAX_BATCH_SIZE,
): Promise<BatchDeactivateAggregate> {
  const chunks = chunkMeterIds(meterIds, chunkSize);
  const aggregate: BatchDeactivateAggregate = {
    total: meterIds.length,
    deactivated: 0,
    skipped: 0,
    failed: 0,
    partial_failure: false,
    chunk_size: chunkSize,
    chunks: [],
    results: [],
  };

  for (const [index, chunk] of chunks.entries()) {
    try {
      const summary = await invokeChunk(chunk);
      aggregate.deactivated += summary.deactivated;
      aggregate.skipped += summary.skipped;
      aggregate.results.push(...summary.results);
      aggregate.chunks.push({
        index,
        meter_ids: chunk,
        status: "submitted",
        hash: summary.hash,
        deactivated: summary.deactivated,
        skipped: summary.skipped,
        failed: 0,
      });
    } catch (err: any) {
      const message = err?.message ?? String(err);
      aggregate.failed += chunk.length;
      aggregate.results.push(
        ...chunk.map((meter_id) => ({
          meter_id,
          success: false,
          reason: `chunk_failed: ${message}`,
        })),
      );
      aggregate.chunks.push({
        index,
        meter_ids: chunk,
        status: "failed",
        deactivated: 0,
        skipped: 0,
        failed: chunk.length,
        error: message,
      });
    }
  }

  aggregate.partial_failure =
    aggregate.failed > 0 && aggregate.chunks.some((c) => c.status === "submitted");
  return aggregate;
}
