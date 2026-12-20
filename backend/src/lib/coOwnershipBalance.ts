/**
 * Pro-rata co-owner balance / debt-settlement calculations (Issue #1326).
 *
 * A co-owner's outstanding balance is their share (in basis points) of the
 * meter's accumulated usage cost, plus any debt they assumed from a seller,
 * minus amounts they have already settled. All amounts are integer stroops
 * handled as bigint so large accumulated costs never lose precision.
 */

export const TOTAL_SHARES_BPS = 10_000n;

export type CoOwnerBalance = {
  /** Total accumulated usage cost for the meter, in stroops. */
  accumulatedCostStroops: bigint;
  /** This owner's pro-rata share of the accumulated cost, in stroops. */
  accruedCostShareStroops: bigint;
  /** Debt assumed from a previous owner, in stroops. */
  assumedDebtStroops: bigint;
  /** Amounts already settled by (or on behalf of) this owner, in stroops. */
  settledStroops: bigint;
  /** Amount still owed: accrued + assumed - settled, floored at zero. */
  outstandingBalanceStroops: bigint;
};

function assertNonNegative(name: string, value: bigint): void {
  if (value < 0n) throw new Error(`${name} must not be negative`);
}

/**
 * Pro-rata share of `accumulatedCostStroops` for `shareBps` basis points.
 * Rounds up so a seller never leaves a fraction of a stroop unsettled.
 */
export function accruedCostShare(accumulatedCostStroops: bigint, shareBps: number): bigint {
  assertNonNegative("accumulatedCostStroops", accumulatedCostStroops);
  if (!Number.isInteger(shareBps) || shareBps < 0 || shareBps > Number(TOTAL_SHARES_BPS)) {
    throw new Error(`invalid share_bps: ${shareBps}`);
  }
  if (accumulatedCostStroops === 0n || shareBps === 0) return 0n;
  const numerator = accumulatedCostStroops * BigInt(shareBps);
  return (numerator + TOTAL_SHARES_BPS - 1n) / TOTAL_SHARES_BPS;
}

export function calculateCoOwnerBalance(input: {
  accumulatedCostStroops: bigint;
  shareBps: number;
  assumedDebtStroops?: bigint;
  settledStroops?: bigint;
  /**
   * Pro-rata cost already attributable to before this owner acquired their
   * shares (or transferred part away). Subtracted so owners only accrue
   * cost-share for the period/shares they actually held. May be negative
   * after a partial transfer away.
   */
  accruedBaselineStroops?: bigint;
}): CoOwnerBalance {
  const assumedDebtStroops = input.assumedDebtStroops ?? 0n;
  const settledStroops = input.settledStroops ?? 0n;
  assertNonNegative("assumedDebtStroops", assumedDebtStroops);
  assertNonNegative("settledStroops", settledStroops);

  const accruedCostShareStroops =
    accruedCostShare(input.accumulatedCostStroops, input.shareBps) -
    (input.accruedBaselineStroops ?? 0n);
  const owed = accruedCostShareStroops + assumedDebtStroops - settledStroops;

  return {
    accumulatedCostStroops: input.accumulatedCostStroops,
    accruedCostShareStroops,
    assumedDebtStroops,
    settledStroops,
    outstandingBalanceStroops: owed > 0n ? owed : 0n,
  };
}

/**
 * Portion of a seller's outstanding balance that must be settled (or assumed
 * by the buyer) before transferring `transferBps` of their `sellerShareBps`.
 * A full exit requires the whole balance; a partial transfer requires the
 * same fraction of the balance as the fraction of shares moving. Rounds up.
 */
export function requiredSettlementForTransfer(
  outstandingBalanceStroops: bigint,
  sellerShareBps: number,
  transferBps: number,
): bigint {
  assertNonNegative("outstandingBalanceStroops", outstandingBalanceStroops);
  if (!Number.isInteger(sellerShareBps) || sellerShareBps <= 0) {
    throw new Error(`invalid seller share_bps: ${sellerShareBps}`);
  }
  if (!Number.isInteger(transferBps) || transferBps <= 0 || transferBps > sellerShareBps) {
    throw new Error(`invalid transfer share_bps: ${transferBps}`);
  }
  if (outstandingBalanceStroops === 0n) return 0n;
  if (transferBps === sellerShareBps) return outstandingBalanceStroops;
  const numerator = outstandingBalanceStroops * BigInt(transferBps);
  const denominator = BigInt(sellerShareBps);
  return (numerator + denominator - 1n) / denominator;
}

export type SettlementDecision =
  | { allowed: true; settledAmountStroops: bigint; debtAssumed: boolean }
  | { allowed: false; requiredSettlementStroops: bigint };

/**
 * Decide whether a transfer may proceed: either there is nothing owed, the
 * seller settles at least the required amount, or the buyer explicitly
 * assumes the debt.
 */
export function evaluateTransferSettlement(input: {
  requiredSettlementStroops: bigint;
  settlementAmountStroops?: bigint;
  buyerAssumesDebt?: boolean;
}): SettlementDecision {
  const required = input.requiredSettlementStroops;
  assertNonNegative("requiredSettlementStroops", required);
  const settlement = input.settlementAmountStroops ?? 0n;
  assertNonNegative("settlementAmountStroops", settlement);

  if (required === 0n) {
    return { allowed: true, settledAmountStroops: settlement, debtAssumed: false };
  }
  if (settlement >= required) {
    return { allowed: true, settledAmountStroops: settlement, debtAssumed: false };
  }
  if (input.buyerAssumesDebt) {
    return { allowed: true, settledAmountStroops: required, debtAssumed: true };
  }
  return { allowed: false, requiredSettlementStroops: required };
}

/** OwnershipTransferred event emitted after a settled/assumed transfer. */
export type OwnershipTransferredEvent = {
  type: "OwnershipTransferred";
  meterId: string;
  oldOwner: string;
  newOwner: string;
  shareBps: number;
  /** Amount settled by the seller, or assumed by the buyer, in stroops. */
  settledAmountStroops: string;
  debtAssumedByBuyer: boolean;
  timestamp: string;
};

export function buildOwnershipTransferredEvent(input: {
  meterId: string;
  oldOwner: string;
  newOwner: string;
  shareBps: number;
  settledAmountStroops: bigint;
  debtAssumedByBuyer: boolean;
  timestamp?: string;
}): OwnershipTransferredEvent {
  return {
    type: "OwnershipTransferred",
    meterId: input.meterId,
    oldOwner: input.oldOwner,
    newOwner: input.newOwner,
    shareBps: input.shareBps,
    settledAmountStroops: input.settledAmountStroops.toString(),
    debtAssumedByBuyer: input.debtAssumedByBuyer,
    timestamp: input.timestamp ?? new Date().toISOString(),
  };
}
