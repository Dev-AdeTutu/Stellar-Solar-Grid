/**
 * Read-side helpers for the DAO treasury multi-sig (#1329).
 *
 * TreasurySigners and pending large-spend approvals live in the
 * `multisig_wallet` contract (`get_treasury_signers`,
 * `get_pending_treasury_approvals`, `get_treasury_config`). This module reads
 * them via Soroban simulation, following the same view pattern as
 * `createStellarMultisigChain` in lib/multisig.ts, and normalizes the
 * `scValToNative` output (bigints, unit-enum arrays) into JSON-safe shapes.
 *
 * The contract id comes from `TREASURY_MULTISIG_CONTRACT_ID`; when it is not
 * configured the endpoint reports `configured: false` with empty lists
 * instead of failing, so dashboards can render before deployment.
 */
import * as StellarSdk from "@stellar/stellar-sdk";

export type TreasurySignerView = {
  address: string;
  appointedAt: string;
};

export type PendingTreasuryApprovalView = {
  id: string;
  daoProposalId: string;
  recipient: string;
  amount: string;
  approvals: string[];
  requiredApprovals: number;
  status: string;
  createdAt: string;
};

export type TreasurySignersView = {
  configured: boolean;
  contractId: string | null;
  thresholdAmount: string | null;
  requiredApprovals: number | null;
  governance: string | null;
  signers: TreasurySignerView[];
  pendingApprovals: PendingTreasuryApprovalView[];
};

/** Reads one no-arg contract view and returns its native (decoded) value. */
export type TreasuryViewReader = (contractId: string, fn: string) => Promise<unknown>;

const str = (v: unknown): string => String(v ?? "");
const num = (v: unknown): number => Number(v ?? 0);

/** Unit-variant contract enums decode to `[variant]`; accept plain strings too. */
function enumName(v: unknown): string {
  if (Array.isArray(v)) return str(v[0]);
  return str(v);
}

export function normalizeTreasuryView(
  contractId: string,
  signersRaw: unknown,
  pendingRaw: unknown,
  configRaw: unknown,
): TreasurySignersView {
  const signers = (Array.isArray(signersRaw) ? signersRaw : []).map((s: any) => ({
    address: str(s?.address),
    appointedAt: str(s?.appointed_at),
  }));
  const pendingApprovals = (Array.isArray(pendingRaw) ? pendingRaw : []).map((p: any) => ({
    id: str(p?.id),
    daoProposalId: str(p?.dao_proposal_id),
    recipient: str(p?.recipient),
    amount: str(p?.amount),
    approvals: (Array.isArray(p?.approvals) ? p.approvals : []).map(str),
    requiredApprovals: num(p?.required_approvals),
    status: enumName(p?.status),
    createdAt: str(p?.created_at),
  }));
  const config: any = configRaw ?? {};
  return {
    configured: true,
    contractId,
    thresholdAmount: config.threshold_amount == null ? null : str(config.threshold_amount),
    requiredApprovals: config.required_approvals == null ? null : num(config.required_approvals),
    governance: config.governance == null ? null : str(config.governance),
    signers,
    pendingApprovals,
  };
}

export function unconfiguredTreasuryView(): TreasurySignersView {
  return {
    configured: false,
    contractId: null,
    thresholdAmount: null,
    requiredApprovals: null,
    governance: null,
    signers: [],
    pendingApprovals: [],
  };
}

/**
 * Default reader: simulate the view against the configured RPC, with the
 * backend admin account as transaction source (fee payer only; views need
 * no authorization). Imported lazily so importing this module (e.g. in
 * tests) does not instantiate the Stellar service singleton.
 */
export const stellarTreasuryViewReader: TreasuryViewReader = async (contractId, fn) => {
  const { server, stellarService, NETWORK_PASSPHRASE } = await import("./stellar.js");
  const account = await server.getAccount(stellarService.adminKeypair.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new StellarSdk.Contract(contractId).call(fn))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (StellarSdk.SorobanRpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const retval = sim.result?.retval;
  if (!retval) throw new Error(`${fn} returned no value`);
  return StellarSdk.scValToNative(retval);
};

export async function getTreasurySigners(
  contractId: string | undefined,
  reader: TreasuryViewReader = stellarTreasuryViewReader,
): Promise<TreasurySignersView> {
  if (!contractId || !StellarSdk.StrKey.isValidContract(contractId)) {
    return unconfiguredTreasuryView();
  }
  const [signers, pending, config] = await Promise.all([
    reader(contractId, "get_treasury_signers"),
    reader(contractId, "get_pending_treasury_approvals"),
    reader(contractId, "get_treasury_config"),
  ]);
  return normalizeTreasuryView(contractId, signers, pending, config);
}
