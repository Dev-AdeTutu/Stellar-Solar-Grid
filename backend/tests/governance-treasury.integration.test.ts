/**
 * GET /api/governance/treasury/signers (#1329).
 *
 * The chain reader is injected, so no RPC is touched: it returns values in
 * the shape `scValToNative` produces for the multisig wallet views
 * (bigints for i128/u64, `[variant]` for unit enums).
 */
import { afterAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import * as StellarSdk from "@stellar/stellar-sdk";
import { createGovernanceRouter } from "../src/routes/governance";
import type { TreasuryViewReader } from "../src/lib/governanceTreasury";

const CONTRACT = StellarSdk.StrKey.encodeContract(crypto.randomBytes(32));
const SIGNER_A = StellarSdk.Keypair.random().publicKey();
const SIGNER_B = StellarSdk.Keypair.random().publicKey();
const RECIPIENT = StellarSdk.Keypair.random().publicKey();
const GOVERNANCE = StellarSdk.StrKey.encodeContract(crypto.randomBytes(32));

const servers: Server[] = [];
afterAll(() => servers.forEach((s) => s.close()));

async function getSigners(router: express.Router) {
  const app = express();
  app.use("/api/governance", router);
  const server = app.listen(0);
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/api/governance/treasury/signers`);
  return { status: res.status, body: await res.json() };
}

describe("GET /api/governance/treasury/signers", () => {
  it("reports configured:false with empty lists when no contract is set", async () => {
    const { status, body } = await getSigners(createGovernanceRouter({ contractId: "" }));
    expect(status).toBe(200);
    expect(body).toEqual({
      configured: false,
      contractId: null,
      thresholdAmount: null,
      requiredApprovals: null,
      governance: null,
      signers: [],
      pendingApprovals: [],
    });
  });

  it("returns signers, config and pending approvals from the contract", async () => {
    const reader: TreasuryViewReader = async (_contractId, fn) => {
      switch (fn) {
        case "get_treasury_signers":
          return [
            { address: SIGNER_A, appointed_at: 1_700_000_000n },
            { address: SIGNER_B, appointed_at: 1_700_000_100n },
          ];
        case "get_pending_treasury_approvals":
          return [
            {
              id: 3n,
              dao_proposal_id: 9n,
              recipient: RECIPIENT,
              amount: 25_000n,
              approvals: [SIGNER_A],
              required_approvals: 2,
              status: ["Pending"],
              created_at: 1_700_001_000n,
            },
          ];
        case "get_treasury_config":
          return {
            threshold_amount: 10_000n,
            required_approvals: 2,
            governance: GOVERNANCE,
          };
        default:
          throw new Error(`unexpected view ${fn}`);
      }
    };
    const { status, body } = await getSigners(
      createGovernanceRouter({ contractId: CONTRACT, reader }),
    );
    expect(status).toBe(200);
    expect(body.configured).toBe(true);
    expect(body.contractId).toBe(CONTRACT);
    expect(body.thresholdAmount).toBe("10000");
    expect(body.requiredApprovals).toBe(2);
    expect(body.governance).toBe(GOVERNANCE);
    expect(body.signers).toEqual([
      { address: SIGNER_A, appointedAt: "1700000000" },
      { address: SIGNER_B, appointedAt: "1700000100" },
    ]);
    expect(body.pendingApprovals).toEqual([
      {
        id: "3",
        daoProposalId: "9",
        recipient: RECIPIENT,
        amount: "25000",
        approvals: [SIGNER_A],
        requiredApprovals: 2,
        status: "Pending",
        createdAt: "1700001000",
      },
    ]);
  });

  it("returns 502 when the contract query fails", async () => {
    const reader: TreasuryViewReader = async () => {
      throw new Error("rpc unavailable");
    };
    const { status, body } = await getSigners(
      createGovernanceRouter({ contractId: CONTRACT, reader }),
    );
    expect(status).toBe(502);
    expect(body.code).toBe("TREASURY_QUERY_FAILED");
  });
});
