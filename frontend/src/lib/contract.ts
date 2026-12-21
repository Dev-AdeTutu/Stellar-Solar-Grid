import * as StellarSdk from "@stellar/stellar-sdk";
import { useWalletStore } from "@/store/walletStore";
import { env } from "@/lib/env";
import { padResourceFee as padFee } from "@/lib/fees";

export interface MeterData {
  version: number;
  owner: string;
  active: boolean;
  units_used: bigint;
  plan: string;
  last_payment: bigint;
  expires_at: bigint;
  balance: bigint;
  grace_expires_at?: bigint | null;
  meter_id?: string;
  /** Max stroops deductible per day; 0 = unlimited (closes #758). */
  daily_limit?: bigint;
  /** Stroops spent in the current daily window (closes #758). */
  day_spent?: bigint;
  /** True (default) if exceeding daily_limit blocks usage; false = warn only. */
  auto_deactivate?: boolean;
}

const REQUEST_TIMEOUT_MS = env.NEXT_PUBLIC_REQUEST_TIMEOUT_MS;

/**
 * #762 — Pad the assembled transaction fee (classic fee + simulated resource
 * fee) by a safety margin before the wallet signs it. `simulateTransaction`'s
 * resource-fee estimate is a point-in-time snapshot; actual cost can drift
 * by submission time, and that drift scales with how many ledger entries the
 * operation touches — a fixed percentage margin therefore scales with it too.
 * Mirrors backend/src/lib/stellar.ts's padResourceFee.
 */
export function padResourceFee(assembledFee: string): string {
  return padFee(assembledFee, env.NEXT_PUBLIC_FEE_SAFETY_MARGIN_PCT);
}

export class ContractClient {
  private server: StellarSdk.SorobanRpc.Server;
  private contractId: string;
  private networkPassphrase: string;

  constructor(contractId: string, rpcUrl: string, networkPassphrase: string) {
    this.server = new StellarSdk.SorobanRpc.Server(rpcUrl);
    this.contractId = contractId;
    this.networkPassphrase = networkPassphrase;
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number = REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    return Promise.race([
      promise,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs),
      ),
    ]);
  }

  async query(method: string, args: StellarSdk.xdr.ScVal[]): Promise<StellarSdk.xdr.ScVal> {
    const contract = new StellarSdk.Contract(this.contractId);
    const keypair = StellarSdk.Keypair.random();
    const account = new StellarSdk.Account(keypair.publicKey(), "0");

    const tx = new StellarSdk.TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const sim = await this.withTimeout(this.server.simulateTransaction(tx));
    if (StellarSdk.SorobanRpc.Api.isSimulationError(sim)) {
      throw new Error(sim.error);
    }
    const retval = (sim as StellarSdk.SorobanRpc.Api.SimulateTransactionSuccessResponse).result
      ?.retval;
    if (!retval) throw new Error(`No result from ${method}`);
    return retval;
  }

  async invoke(
    sourceAddress: string,
    method: string,
    args: StellarSdk.xdr.ScVal[],
  ): Promise<string> {
    const contract = new StellarSdk.Contract(this.contractId);
    const account = await this.withTimeout(this.server.getAccount(sourceAddress));

    let tx = new StellarSdk.TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const sim = await this.withTimeout(this.server.simulateTransaction(tx));
    if (StellarSdk.SorobanRpc.Api.isSimulationError(sim)) {
      throw new Error(sim.error);
    }

    tx = StellarSdk.SorobanRpc.assembleTransaction(tx, sim).build();
    const paddedFee = padResourceFee(tx.fee);
    if (paddedFee !== tx.fee) {
      tx = StellarSdk.TransactionBuilder.cloneFrom(tx, { fee: paddedFee }).build();
    }

    const { signTransaction } = useWalletStore.getState();
    const signedXdr = await signTransaction(tx.toXDR());

    const signedTx = StellarSdk.TransactionBuilder.fromXDR(signedXdr, this.networkPassphrase);
    const result = await this.withTimeout(this.server.sendTransaction(signedTx));

    if (result.status === "ERROR") {
      throw new Error(`Transaction failed: ${result.errorResult}`);
    }
    return result.hash;
  }
}

export const client = new ContractClient(
  env.NEXT_PUBLIC_CONTRACT_ID,
  env.NEXT_PUBLIC_RPC_URL,
  env.NEXT_PUBLIC_NETWORK_PASSPHRASE,
);

export async function fetchMeter(meterId: string): Promise<MeterData> {
  const retval = await client.query("get_meter_full", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
  ]);
  const view = StellarSdk.scValToNative(retval) as {
    meter: Omit<MeterData, "balance">;
    balance: bigint;
  };
  return { ...view.meter, balance: view.balance } as MeterData;
}

export async function contractInvoke(
  sourceAddress: string,
  method: string,
  args: StellarSdk.xdr.ScVal[],
): Promise<string> {
  return client.invoke(sourceAddress, method, args);
}

export async function fetchMetersByOwner(ownerAddress: string): Promise<string[]> {
  const retval = await client.query("get_meters_by_owner", [
    StellarSdk.nativeToScVal(ownerAddress, { type: "address" }),
  ]);
  return StellarSdk.scValToNative(retval) as string[];
}

export async function checkMeterAccess(meterId: string): Promise<boolean> {
  const retval = await client.query("check_access", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
  ]);
  return StellarSdk.scValToNative(retval) as boolean;
}

/** Read the contract-wide emergency pause state for the global banner. */
export async function isContractPaused(): Promise<boolean> {
  const retval = await client.query("is_paused", []);
  return StellarSdk.scValToNative(retval) as boolean;
}

export async function fetchAllMeters(): Promise<MeterData[]> {
  const allMeters: MeterData[] = [];
  const pageSize = 50; // Fetch 50 meters per page to respect Soroban read limits
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    try {
      const pageIds = await fetchMetersPaginated(offset, pageSize);
      if (pageIds.length === 0) {
        hasMore = false;
        break;
      }

      // Fetch full meter details for each ID on this page
      const pageMeters = await Promise.all(
        pageIds.map(async (meterId) => {
          try {
            const meter = await fetchMeter(meterId);
            return meter;
          } catch (error) {
            console.warn(`Failed to fetch meter ${meterId}:`, error);
            return null;
          }
        }),
      );

      // Filter out failed fetches and add to results
      const validMeters = pageMeters.filter((m) => m !== null) as MeterData[];
      allMeters.push(...validMeters);

      // Check if we got less than a full page (means we reached the end)
      if (pageIds.length < pageSize) {
        hasMore = false;
      }

      offset += pageSize;
    } catch (error) {
      console.error("Error fetching meters page:", error);
      hasMore = false;
    }
  }

  return allMeters;
}

export async function fetchMetersPaginated(offset: number, limit: number): Promise<string[]> {
  const retval = await client.query("get_all_meters_paginated", [
    StellarSdk.nativeToScVal(offset, { type: "u32" }),
    StellarSdk.nativeToScVal(limit, { type: "u32" }),
  ]);
  return StellarSdk.scValToNative(retval) as string[];
}

export async function transferMeterOwnership(
  sourceAddress: string,
  meterId: string,
  newOwnerAddress: string,
): Promise<string> {
  return contractInvoke(sourceAddress, "transfer_meter_ownership", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    StellarSdk.nativeToScVal(newOwnerAddress, { type: "address" }),
  ]);
}

// ── Energy token staking (#899) ─────────────────────────────────────────────

const addrVal = (a: string) => StellarSdk.nativeToScVal(a, { type: "address" });
const i128Val = (v: bigint) => StellarSdk.nativeToScVal(v, { type: "i128" });

/** Stake `amount` (base units, 7 decimals) of the energy token. */
export function stakeTokens(staker: string, amount: bigint): Promise<string> {
  return contractInvoke(staker, "stake", [addrVal(staker), i128Val(amount)]);
}

/** Start the unstake cooldown for `amount`. */
export function requestUnstake(staker: string, amount: bigint): Promise<string> {
  return contractInvoke(staker, "request_unstake", [addrVal(staker), i128Val(amount)]);
}

/** Withdraw tokens whose cooldown has elapsed. */
export function withdrawUnstaked(staker: string): Promise<string> {
  return contractInvoke(staker, "withdraw_unstaked", [addrVal(staker)]);
}

/** Put cooling-down tokens back into the active stake. */
export function cancelUnstake(staker: string): Promise<string> {
  return contractInvoke(staker, "cancel_unstake", [addrVal(staker)]);
}

/** Claim all accrued staking rewards. */
export function claimStakingRewards(staker: string): Promise<string> {
  return contractInvoke(staker, "claim_staking_rewards", [addrVal(staker)]);
}

// ── Family/household account delegation (#981) ──────────────────────────────

/** Permission level granted to a delegate. */
export type DelegatePermission = "view" | "pay" | "admin";

export interface Delegate {
  delegated_address: string;
  permissions: DelegatePermission[];
  expiry: bigint;
}

/** List the delegates granted access to `meterId`. */
export async function fetchDelegates(meterId: string): Promise<Delegate[]> {
  const retval = await client.query("get_delegates", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
  ]);
  const native = StellarSdk.scValToNative(retval) as any[];
  if (!Array.isArray(native)) return [];
  return native.map((d) => ({
    delegated_address: d.delegated_address,
    permissions: Array.isArray(d.permissions)
      ? d.permissions
      : typeof d.permissions === "string"
        ? (d.permissions.split(",") as DelegatePermission[])
        : [d.permissions],
    expiry: d.expiry,
  }));
}

/** Owner-only: grant `delegate` access to `meterId` until `expiry`. */
export function addDelegate(
  sourceAddress: string,
  meterId: string,
  delegate: string,
  permissions: DelegatePermission,
  expiry: bigint,
): Promise<string> {
  return contractInvoke(sourceAddress, "add_delegate", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    addrVal(delegate),
    StellarSdk.nativeToScVal(permissions, { type: "symbol" }),
    StellarSdk.nativeToScVal(expiry, { type: "u64" }),
  ]);
}

/** Owner-only: revoke `delegate`'s access to `meterId`. */
export function removeDelegate(
  sourceAddress: string,
  meterId: string,
  delegate: string,
): Promise<string> {
  return contractInvoke(sourceAddress, "remove_delegate", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    addrVal(delegate),
  ]);
}

/** Make a payment on `meterId` using a delegate's pay permission. */
export function makeDelegatedPayment(
  sourceAddress: string,
  meterId: string,
  delegate: string,
  amountStroops: bigint,
  plan: string,
  memo: string,
): Promise<string> {
  return contractInvoke(sourceAddress, "make_delegated_payment", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    addrVal(delegate),
    i128Val(amountStroops),
    StellarSdk.nativeToScVal(plan, { type: "symbol" }),
    StellarSdk.nativeToScVal(memo, { type: "symbol" }),
  ]);
}

// ── Meter co-ownership (#1061) ──────────────────────────────────────────────

export interface MeterShareholder {
  address: string;
  /** Ownership share in basis points (1/100 of a percent); all shares sum to 10_000. */
  share_bps: number;
}

/** List the co-owners of `meterId` and their ownership shares. */
export async function fetchMeterShareholders(meterId: string): Promise<MeterShareholder[]> {
  const retval = await client.query("get_meter_shareholders", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
  ]);
  return StellarSdk.scValToNative(retval) as MeterShareholder[];
}

/** Owner-only: add `shareholder` as a co-owner of `meterId` with `shareBps` basis points. */
export function addMeterShareholder(
  sourceAddress: string,
  meterId: string,
  shareholder: string,
  shareBps: number,
): Promise<string> {
  return contractInvoke(sourceAddress, "add_meter_shareholder", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    addrVal(shareholder),
    StellarSdk.nativeToScVal(shareBps, { type: "u32" }),
  ]);
}

/** Transfer `shareBps` basis points of `meterId` from `from` to `to`. */
export function transferMeterShare(
  sourceAddress: string,
  meterId: string,
  from: string,
  to: string,
  shareBps: number,
): Promise<string> {
  return contractInvoke(sourceAddress, "transfer_meter_share", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    addrVal(from),
    addrVal(to),
    StellarSdk.nativeToScVal(shareBps, { type: "u32" }),
  ]);
}

// ── Seasonal pricing plans (#992) ───────────────────────────────────────────

export interface SeasonalRate {
  season: string;
  start_date: bigint;
  end_date: bigint;
  multiplier: bigint;
}

/** Fetch all configured seasonal rates. */
export async function fetchSeasonalRates(): Promise<SeasonalRate[]> {
  const retval = await client.query("get_seasonal_rates", []);
  return StellarSdk.scValToNative(retval) as SeasonalRate[];
}

/** Fetch the season currently in effect (and its rate). */
export async function fetchCurrentSeason(): Promise<SeasonalRate> {
  const retval = await client.query("get_current_season", []);
  return StellarSdk.scValToNative(retval) as SeasonalRate;
}

// ── Scheduled energy usage (#1001) ──────────────────────────────────────────

export interface Schedule {
  circuit_id: string;
  days: number;
  start_time: number;
  end_time: number;
  enabled: boolean;
}

export async function getCircuitSchedule(meterId: string, circuitId: string): Promise<Schedule> {
  const retval = await client.query("get_circuit_schedule", [
    StellarSdk.nativeToScVal(meterId, { type: "string" }),
    StellarSdk.nativeToScVal(circuitId, { type: "string" }),
  ]);
  return StellarSdk.scValToNative(retval) as Schedule;
}

export async function circuitShouldBeOn(meterId: string, circuitId: string, now: bigint): Promise<boolean> {
  const retval = await client.query("circuit_should_be_on", [
    StellarSdk.nativeToScVal(meterId, { type: "string" }),
    StellarSdk.nativeToScVal(circuitId, { type: "string" }),
    StellarSdk.nativeToScVal(now, { type: "u64" }),
  ]);
  return Boolean(StellarSdk.scValToNative(retval));
}

export async function setCircuitSchedule(
  sourceAddress: string,
  meterId: string,
  schedule: Schedule,
): Promise<string> {
  return contractInvoke(sourceAddress, "set_circuit_schedule", [
    StellarSdk.nativeToScVal(meterId, { type: "string" }),
    StellarSdk.nativeToScVal(schedule.circuit_id, { type: "string" }),
    StellarSdk.nativeToScVal(schedule.days, { type: "u32" }),
    StellarSdk.nativeToScVal(schedule.start_time, { type: "u32" }),
    StellarSdk.nativeToScVal(schedule.end_time, { type: "u32" }),
    StellarSdk.nativeToScVal(schedule.enabled, { type: "bool" }),
  ]);
}

export async function overrideCircuit(
  sourceAddress: string,
  meterId: string,
  circuitId: string,
  forcedState: boolean,
  until: bigint,
): Promise<string> {
  return contractInvoke(sourceAddress, "override_circuit", [
    StellarSdk.nativeToScVal(meterId, { type: "string" }),
    StellarSdk.nativeToScVal(circuitId, { type: "string" }),
    StellarSdk.nativeToScVal(forcedState, { type: "bool" }),
    StellarSdk.nativeToScVal(until, { type: "u64" }),
  ]);
}

export async function clearCircuitOverride(
  sourceAddress: string,
  meterId: string,
  circuitId: string,
): Promise<string> {
  return contractInvoke(sourceAddress, "clear_circuit_override", [
    StellarSdk.nativeToScVal(meterId, { type: "string" }),
    StellarSdk.nativeToScVal(circuitId, { type: "string" }),
  ]);
}

// ── Prepaid bundle packages (#965) ──────────────────────────────────────────

export interface PlanBundle {
  id: string;
  kwh_amount: bigint;
  price: bigint;
  discount_percent: number;
  expiry_days: number;
}

export interface BundleBalance {
  remaining_kwh: bigint;
  expires_at: bigint;
}

/** List all available prepaid bundles. */
export async function fetchBundles(): Promise<PlanBundle[]> {
  const retval = await client.query("get_bundles", []);
  const native = StellarSdk.scValToNative(retval) as any[];
  if (!Array.isArray(native)) return [];
  return native.map((b) => ({
    id: b.id,
    kwh_amount: BigInt(b.kwh_amount),
    price: BigInt(b.price),
    discount_percent: Number(b.discount_percent),
    expiry_days: Number(b.expiry_days),
  }));
}

/** Read a meter's remaining prepaid bundle units and expiry. */
export async function fetchBundleBalance(meterId: string): Promise<BundleBalance> {
  const retval = await client.query("get_bundle_balance", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
  ]);
  const native = StellarSdk.scValToNative(retval) as any;
  return {
    remaining_kwh: BigInt(native?.remaining_kwh ?? 0),
    expires_at: BigInt(native?.expires_at ?? 0),
  };
}

/** Purchase a prepaid bundle for `meterId`. */
export function purchaseBundle(
  sourceAddress: string,
  meterId: string,
  bundleId: string,
): Promise<string> {
  return contractInvoke(sourceAddress, "purchase_bundle", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    StellarSdk.nativeToScVal(bundleId, { type: "symbol" }),
  ]);
}


// ── Issue #1380: admin-configurable payment plans ──────────────────────────

/** Approximate ledger close time used to display plan durations. */
export const SECONDS_PER_LEDGER = 5;

export interface PlanConfig {
  planId: number;
  name: string;
  durationLedgers: number;
  units: number;
  priceStroops: bigint;
}

/** Fetch every admin-configured plan from the contract, in insertion order. */
export async function fetchPlans(): Promise<PlanConfig[]> {
  const retval = await client.query("get_plans", []);
  const native = StellarSdk.scValToNative(retval) as any[];
  if (!Array.isArray(native)) return [];
  return native.map((p) => ({
    planId: Number(p.plan_id),
    name: String(p.name),
    durationLedgers: Number(p.duration_ledgers),
    units: Number(p.units),
    priceStroops: BigInt(p.price_stroops),
  }));
}

/** Pay for a meter with an admin-configured plan (charged the plan price). */
export function makePaymentForPlan(
  sourceAddress: string,
  meterId: string,
  planId: number,
  memo?: string,
): Promise<string> {
  const trimmedMemo = memo?.trim();
  return contractInvoke(sourceAddress, "make_payment_for_plan", [
    StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    StellarSdk.nativeToScVal(sourceAddress, { type: "address" }),
    StellarSdk.nativeToScVal(planId, { type: "u32" }),
    trimmedMemo
      ? StellarSdk.nativeToScVal(trimmedMemo, { type: "string" })
      : StellarSdk.xdr.ScVal.scvVoid(),
  ]);
}
