import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../src/lib/meterEvents.js", () => ({
  recordMeterEventSafely: vi.fn(),
}));

import {
  _resetShadows,
  _setRawShadowForTest,
  computeShadowChecksum,
  configureShadowRecovery,
  getHistory,
  getShadow,
  getShadowRecoveryAuditLog,
  getShadowValidated,
  markOffline,
  resetShadowRecoveryConfig,
  shadowRecoveryTopic,
  syncOnConnect,
  updateDesired,
  updateReported,
  validateShadow,
  type ShadowRecoveryAuditRecord,
  type ShadowRecoveryResult,
} from "../src/lib/shadows.js";

describe("Meter shadow self-healing validation & recovery (#1303)", () => {
  beforeEach(() => {
    _resetShadows();
    resetShadowRecoveryConfig();
  });

  it("maintains valid Zod schema and SHA-256 checksum across all normal shadow mutations", async () => {
    const { shadow: afterDesired } = updateDesired("MTR-100", { active: true, limitKwh: 50 }, 1_700_000_000_000);
    expect(validateShadow(afterDesired).valid).toBe(true);
    expect(afterDesired.checksum).toBe(computeShadowChecksum(afterDesired));

    const { shadow: afterReported } = updateReported(
      "MTR-100",
      { active: true, limitKwh: 50, usage: 12.5 },
      "desired_wins",
      1_700_000_005_000,
    );
    expect(validateShadow(afterReported).valid).toBe(true);

    syncOnConnect("MTR-100", 1_700_000_010_000);
    markOffline("MTR-100");

    const checked = await getShadowValidated("MTR-100");
    expect(checked.recovered).toBe(false);
    expect(validateShadow(checked.shadow).valid).toBe(true);
    expect(checked.shadow.online).toBe(false);
  });

  it("detects schema corruption on read, flushes, reinitializes from on-chain state, publishes MQTT result, and audits before/after snapshots", async () => {
    const published: Array<{ topic: string; payload: ShadowRecoveryResult }> = [];
    const audited: ShadowRecoveryAuditRecord[] = [];
    const onChainCalls: string[] = [];

    configureShadowRecovery({
      fetchOnChainState: async (meterId) => {
        onChainCalls.push(meterId);
        return { usage: 318.5, hasAccess: true };
      },
      publishRecoveryResult: (topic, payload) => {
        published.push({ topic, payload });
      },
      writeAuditTrail: (record) => {
        audited.push(record);
      },
    });

    const corrupted = {
      meterId: "MTR-200",
      desired: null, // schema violation from concurrent write corruption
      reported: { usage: -999 },
      desiredMeta: { active: { updatedAt: Number.NaN } },
      reportedMeta: {},
      version: -3,
      online: true,
      lastSeenAt: "2026-12-20T00:00:00.000Z",
      checksum: "not-a-sha256",
    };
    _setRawShadowForTest("MTR-200", corrupted);

    const validationBefore = validateShadow(corrupted);
    expect(validationBefore.valid).toBe(false);
    expect(validationBefore.reason).toBe("schema_invalid");

    const { shadow, recovered, recovery } = await getShadowValidated("MTR-200");

    expect(recovered).toBe(true);
    expect(onChainCalls).toEqual(["MTR-200"]);
    expect(validateShadow(shadow).valid).toBe(true);
    expect(shadow.desired).toEqual({ usage: 318.5, active: true });
    expect(shadow.reported).toEqual({ usage: 318.5, active: true });

    expect(published).toHaveLength(1);
    expect(published[0].topic).toBe("solargrid/meters/MTR-200/recovery/result");
    expect(published[0].topic).toBe(shadowRecoveryTopic("MTR-200"));
    expect(published[0].payload.recovered).toBe(true);
    expect(published[0].payload.onChainSynced).toBe(true);
    expect(published[0].payload.checksum).toBe(shadow.checksum);
    expect(recovery).toEqual(published[0].payload);

    expect(audited).toHaveLength(1);
    expect(audited[0].meterId).toBe("MTR-200");
    expect(audited[0].before).toMatchObject({ meterId: "MTR-200", version: -3 });
    expect(audited[0].after).toMatchObject({
      meterId: "MTR-200",
      desired: { usage: 318.5, active: true },
      reported: { usage: 318.5, active: true },
      checksum: shadow.checksum,
    });
    expect(getShadowRecoveryAuditLog("MTR-200")).toHaveLength(1);
    expect(getHistory("MTR-200")[0].source).toBe("recovery");
  });

  it("detects checksum mismatch from split-brain mutation and reinitializes from on-chain state", async () => {
    const published: Array<{ topic: string; payload: ShadowRecoveryResult }> = [];
    const audited: ShadowRecoveryAuditRecord[] = [];

    updateDesired("MTR-300", { active: true, usage: 10 }, 1_700_000_000_000);
    // Simulate silent out-of-band mutation leaving a stale checksum
    const live = getShadow("MTR-300");
    live.desired.active = false;

    const validation = validateShadow(live);
    expect(validation.valid).toBe(false);
    expect(validation.reason).toBe("checksum_mismatch");

    const { shadow, recovered } = await getShadowValidated("MTR-300", {
      fetchOnChainState: async () => ({ usage: 42.25, hasAccess: false }),
      publishRecoveryResult: (topic, payload) => {
        published.push({ topic, payload });
      },
      writeAuditTrail: (record) => {
        audited.push(record);
      },
    });

    expect(recovered).toBe(true);
    expect(validateShadow(shadow).valid).toBe(true);
    expect(shadow.desired).toEqual({ usage: 42.25, active: false });
    expect(shadow.reported).toEqual({ usage: 42.25, active: false });
    expect(published[0].topic).toBe("solargrid/meters/MTR-300/recovery/result");
    expect(published[0].payload.reason).toBe("checksum_mismatch");
    expect(audited[0].reason).toBe("checksum_mismatch");
  });

  it("flushes corrupted shadow synchronously on getShadow() and recovers cleanly even if on-chain RPC fails", async () => {
    const published: Array<{ topic: string; payload: ShadowRecoveryResult }> = [];
    const audited: ShadowRecoveryAuditRecord[] = [];

    configureShadowRecovery({
      fetchOnChainState: async () => {
        throw new Error("Soroban RPC timeout");
      },
      publishRecoveryResult: (topic, payload) => {
        published.push({ topic, payload });
      },
      writeAuditTrail: (record) => {
        audited.push(record);
      },
    });

    _setRawShadowForTest("MTR-400", { meterId: "MTR-400", corrupted: true });

    const immediate = getShadow("MTR-400");
    expect(validateShadow(immediate).valid).toBe(true);
    expect(immediate.desired).toEqual({});

    // Wait for async recovery task to finish publishing + auditing
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(published).toHaveLength(1);
    expect(published[0].payload.onChainSynced).toBe(false);
    expect(published[0].payload.error).toMatch(/Soroban RPC timeout/);
    expect(audited).toHaveLength(1);
    expect(audited[0].onChainSynced).toBe(false);
  });
});
