import { describe, expect, it } from "vitest";
import { getCredit, issueCredit, retireCreditWithLedger } from "./carbonCredits.js";

describe("carbon credit ledger retirement", () => {
  it("restores local state when ledger settlement fails", async () => {
    const credit = issueCredit({ ownerId: "owner-rollback", kwhProduced: 2000 });
    await expect(retireCreditWithLedger(credit.id, "owner-rollback", async () => {
      throw new Error("ledger unavailable");
    })).rejects.toThrow("ledger unavailable");
    const restored = getCredit(credit.id);
    expect(restored?.status).toBe("issued");
    expect(restored?.retiredAt).toBeNull();
    expect(restored?.auditTrail.some((entry) => entry.action === "retired")).toBe(false);
  });
});

import { generateKeyPairSync, sign } from "node:crypto";
import {
  AUDIT_THRESHOLD_KWH,
  computeReadingHash,
  getAuditStatus,
  issueCredit as issueAuditedCredit,
  registerAuditor,
} from "./carbonCredits.js";

describe("auditor co-signature for large issuances (#1324)", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const rawPublicKey = publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const future = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();

  it("issues at/below threshold without co-signature", () => {
    const credit = issueAuditedCredit({ ownerId: "owner-small", kwhProduced: AUDIT_THRESHOLD_KWH });
    expect(credit.auditRequired).toBe(false);
    expect(getAuditStatus(credit.id).status).toBe("not_required");
  });

  it("rejects above-threshold issuance without co-signature", () => {
    expect(() =>
      issueAuditedCredit({ ownerId: "owner-large", kwhProduced: AUDIT_THRESHOLD_KWH + 1 }),
    ).toThrow(/auditor co-signature/);
  });

  it("issues above threshold with accredited auditor co-signature over reading hash", () => {
    registerAuditor({ auditorId: "auditor-1", publicKey: rawPublicKey, accreditationExpiry: future });
    const params = { ownerId: "owner-large", kwhProduced: AUDIT_THRESHOLD_KWH + 5000, meterId: "m-1", vintage: "2026" };
    const signature = sign(null, Buffer.from(computeReadingHash(params), "utf8"), privateKey).toString("hex");
    const credit = issueAuditedCredit({ ...params, auditorId: "auditor-1", auditorSignature: signature });
    expect(credit.auditRequired).toBe(true);
    expect(credit.auditorId).toBe("auditor-1");
    const status = getAuditStatus(credit.id);
    expect(status.status).toBe("co_signed");
    expect(status.coSigned).toBe(true);
    expect(status.thresholdKwh).toBe(AUDIT_THRESHOLD_KWH);
  });

  it("rejects expired auditor and bad signature", () => {
    registerAuditor({
      auditorId: "auditor-expired",
      publicKey: rawPublicKey,
      accreditationExpiry: new Date(Date.now() - 1000).toISOString(),
    });
    const params = { ownerId: "owner-large", kwhProduced: AUDIT_THRESHOLD_KWH + 1 };
    const signature = sign(null, Buffer.from(computeReadingHash(params), "utf8"), privateKey).toString("hex");
    expect(() =>
      issueAuditedCredit({ ...params, auditorId: "auditor-expired", auditorSignature: signature }),
    ).toThrow(/not registered or accreditation has expired/);
    expect(() =>
      issueAuditedCredit({ ...params, auditorId: "auditor-1", auditorSignature: "00".repeat(64) }),
    ).toThrow(/verification failed/);
  });
});
