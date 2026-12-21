/**
 * #1389 — Staking auto-compound preference and epoch keeper.
 *
 * Each staking position carries an `auto_compound` preference persisted in
 * SQLite. At every epoch distribution the keeper reinvests the accrued
 * rewards of opted-in positions straight into `staked_amount` (via the
 * contract's admin-only `compound_staking_rewards`) instead of leaving them
 * as claimable balance, and emits `stake:compounded`.
 */
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import Database from "better-sqlite3";
import * as StellarSdk from "@stellar/stellar-sdk";
import { logger } from "./logger.js";

const DB_PATH =
  process.env.STAKING_DB_PATH ?? path.resolve(process.cwd(), "data", "staking.sqlite");
const EPOCH_MS = Number(process.env.STAKING_EPOCH_MS ?? 24 * 60 * 60 * 1000);

export interface StakingPosition {
  id: number;
  address: string;
  auto_compound: boolean;
  created_at: string;
  updated_at: string;
}

export interface StakeCompoundedEvent {
  address: string;
  position_id: number;
  additional_amount: string;
  total_staked: string;
  timestamp: string;
}

/** Emits `stake:compounded` with a {@link StakeCompoundedEvent}. */
export const stakingEvents = new EventEmitter();
stakingEvents.setMaxListeners(100);

let db: Database.Database | undefined;

function getDb(): Database.Database {
  if (db) return db;
  if (DB_PATH !== ":memory:") fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS staking_positions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      address TEXT NOT NULL UNIQUE,
      auto_compound INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  return db;
}

export function closeStakingStore(): void {
  if (db?.open) db.close();
  db = undefined;
}

type Row = Omit<StakingPosition, "auto_compound"> & { auto_compound: number };
const decode = (r: Row): StakingPosition => ({ ...r, auto_compound: r.auto_compound === 1 });

/**
 * Return the staker's position record, creating it on first access. The
 * contract keeps a single stake position per address, so there is one row
 * per address.
 */
export function getOrCreatePosition(address: string): StakingPosition {
  const database = getDb();
  const now = new Date().toISOString();
  database
    .prepare(
      "INSERT OR IGNORE INTO staking_positions (address, auto_compound, created_at, updated_at) VALUES (?, 0, ?, ?)",
    )
    .run(address, now, now);
  return decode(database.prepare("SELECT * FROM staking_positions WHERE address = ?").get(address) as Row);
}

export function listPositions(address: string): StakingPosition[] {
  return [getOrCreatePosition(address)];
}

/**
 * Toggle auto-compound for a position. Only the preference changes; the
 * on-chain staked amount is untouched. Returns undefined if the position does
 * not belong to `address`.
 */
export function setAutoCompound(address: string, id: number, enabled: boolean): StakingPosition | undefined {
  const database = getDb();
  const result = database
    .prepare("UPDATE staking_positions SET auto_compound = ?, updated_at = ? WHERE id = ? AND address = ?")
    .run(enabled ? 1 : 0, new Date().toISOString(), id, address);
  if (result.changes === 0) return undefined;
  return decode(database.prepare("SELECT * FROM staking_positions WHERE id = ?").get(id) as Row);
}

export function listAutoCompoundPositions(): StakingPosition[] {
  return (getDb().prepare("SELECT * FROM staking_positions WHERE auto_compound = 1").all() as Row[]).map(decode);
}

// ── Pure reward math ─────────────────────────────────────────────────────────

export interface PositionBalances {
  stakedAmount: bigint;
  claimable: bigint;
}

/**
 * Apply one epoch's reward to a position: auto-compound positions grow their
 * staked amount, others accumulate claimable balance.
 */
export function applyEpochReward(
  balances: PositionBalances,
  reward: bigint,
  autoCompound: boolean,
): PositionBalances {
  return autoCompound
    ? { stakedAmount: balances.stakedAmount + reward, claimable: balances.claimable }
    : { stakedAmount: balances.stakedAmount, claimable: balances.claimable + reward };
}

/**
 * Simulate `epochs` distributions at `ratePerEpochBps` (basis points of the
 * staked amount per epoch). Returns total value (staked + claimable).
 */
export function projectBalance(
  principal: bigint,
  ratePerEpochBps: bigint,
  epochs: number,
  autoCompound: boolean,
): PositionBalances {
  let balances: PositionBalances = { stakedAmount: principal, claimable: 0n };
  for (let i = 0; i < epochs; i++) {
    const reward = (balances.stakedAmount * ratePerEpochBps) / 10_000n;
    balances = applyEpochReward(balances, reward, autoCompound);
  }
  return balances;
}

/** Annualised yield: simple APR vs compounded APY for a given epoch length. */
export function projectApy(aprPercent: number, epochMs: number = EPOCH_MS): { simple: number; compound: number } {
  const epochsPerYear = (365 * 24 * 60 * 60 * 1000) / epochMs;
  const r = aprPercent / 100 / epochsPerYear;
  return { simple: aprPercent, compound: (Math.pow(1 + r, epochsPerYear) - 1) * 100 };
}

// ── Epoch keeper ─────────────────────────────────────────────────────────────

type StakingContract = {
  invoke(method: string, args: StellarSdk.xdr.ScVal[]): Promise<string>;
};
type StakerReader = (address: string) => Promise<{ staked: string }>;

/**
 * Run one epoch distribution: compound rewards for every opted-in position.
 * Dependencies are injectable so the keeper can be exercised without a
 * network.
 */
export async function runCompoundEpoch(
  contract: StakingContract,
  readStaker: StakerReader,
): Promise<StakeCompoundedEvent[]> {
  const emitted: StakeCompoundedEvent[] = [];
  for (const position of listAutoCompoundPositions()) {
    try {
      const before = BigInt((await readStaker(position.address)).staked);
      if (before === 0n) continue;
      await contract.invoke("compound_staking_rewards", [
        StellarSdk.nativeToScVal(position.address, { type: "address" }),
      ]);
      const after = BigInt((await readStaker(position.address)).staked);
      const added = after - before;
      if (added <= 0n) continue;
      const event: StakeCompoundedEvent = {
        address: position.address,
        position_id: position.id,
        additional_amount: added.toString(),
        total_staked: after.toString(),
        timestamp: new Date().toISOString(),
      };
      stakingEvents.emit("stake:compounded", event);
      logger.info("stake:compounded", event);
      emitted.push(event);
    } catch (err: any) {
      logger.warn("Auto-compound failed for staking position", {
        address: position.address,
        positionId: position.id,
        error: err?.message,
      });
    }
  }
  return emitted;
}

let keeperTimer: NodeJS.Timeout | null = null;

export function startAutoCompoundKeeper(contract: StakingContract, readStaker: StakerReader): void {
  if (keeperTimer || process.env.STAKING_AUTO_COMPOUND_DISABLED === "true") return;
  keeperTimer = setInterval(() => {
    runCompoundEpoch(contract, readStaker).catch((err) =>
      logger.error("Auto-compound epoch failed", { error: err?.message }),
    );
  }, EPOCH_MS);
  keeperTimer.unref?.();
}

export function stopAutoCompoundKeeper(): void {
  if (keeperTimer) clearInterval(keeperTimer);
  keeperTimer = null;
}
