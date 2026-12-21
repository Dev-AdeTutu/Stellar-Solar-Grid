/**
 * Integration test: post-recovery smoke test (#1377).
 * Simulates a recovery command followed by meter heartbeat/usage traffic and
 * checks every status transition and the audit trail payloads.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.RECOVERY_VERIFY_TIMEOUT_MS = "60000";
process.env.TECHNICIAN_ALERT_EMAIL = "tech@example.test";

const recordAudit = vi.fn();
const createAlert = vi.fn();
const sendEmail = vi.fn().mockResolvedValue({ delivered: true, provider: "test" });
const recordMeterEventSafely = vi.fn();
vi.mock("../src/lib/auditTrail.js", () => ({ recordAudit: (...a: unknown[]) => recordAudit(...a) }));
vi.mock("../src/lib/adminAlerts.js", () => ({ createAlert: (...a: unknown[]) => createAlert(...a) }));
vi.mock("../src/lib/mailer.js", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));
vi.mock("../src/lib/meterEvents.js", () => ({ recordMeterEventSafely: (...a: unknown[]) => recordMeterEventSafely(...a) }));

const rv = await import("../src/iot/recoveryVerification.js");

const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

describe("post-recovery smoke test (#1377)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    rv._resetRecoveryVerification();
    recordAudit.mockClear();
    createAlert.mockClear();
    sendEmail.mockClear();
    recordMeterEventSafely.mockClear();
  });
  afterEach(() => {
    rv._resetRecoveryVerification();
    vi.useRealTimers();
  });

  it("reads the timeout from RECOVERY_VERIFY_TIMEOUT_MS", () => {
    expect(rv.recoveryVerifyTimeoutMs()).toBe(60_000);
  });

  it("pending -> verified only after heartbeat AND usage arrive in the window", () => {
    const rec = rv.startRecoveryVerification({ meterId: "M1", action: "restart_service:iot_bridge", commandAt: T0 });
    expect(rec.status).toBe("pending");

    rv.noteRecoverySignal("M1", "heartbeat", T0 + 5_000);
    expect(rv.getRecoveryRecord(rec.id)!.status).toBe("pending");
    rv.noteRecoverySignal("OTHER", "usage", T0 + 6_000); // wrong meter
    expect(rv.getRecoveryRecord(rec.id)!.status).toBe("pending");
    rv.noteRecoverySignal("M1", "usage", T0 + 10_000);

    const done = rv.getRecoveryRecord(rec.id)!;
    expect(done.status).toBe("verified");
    expect(done.transitions.map((t) => t.status)).toEqual(["pending", "verified"]);

    const verifiedAudit = recordAudit.mock.calls.map((c) => c[0]).find((e) => e.action === "self_healing_recovery_verified");
    expect(verifiedAudit.details).toMatchObject({
      recoveryCommandAt: new Date(T0).toISOString(),
      heartbeatAt: new Date(T0 + 5_000).toISOString(),
      usageAt: new Date(T0 + 10_000).toISOString(),
    });

    // Timer was cleared: nothing escalates later.
    vi.advanceTimersByTime(120_000);
    expect(rv.getRecoveryRecord(rec.id)!.status).toBe("verified");
    expect(createAlert).not.toHaveBeenCalled();
  });

  it("pending -> unverified -> escalated when usage never arrives, and the technician is notified", async () => {
    const rec = rv.startRecoveryVerification({ meterId: "M2", action: "reconnect_network:mqtt", commandAt: T0 });
    rv.noteRecoverySignal("M2", "heartbeat", T0 + 1_000);

    await vi.advanceTimersByTimeAsync(60_000);

    const done = rv.getRecoveryRecord(rec.id)!;
    expect(done.transitions.map((t) => t.status)).toEqual(["pending", "unverified", "escalated"]);
    expect(done.status).toBe("escalated");
    expect(createAlert).toHaveBeenCalledWith(expect.objectContaining({ type: "recovery_unverified", meter_id: "M2" }));
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "tech@example.test" }));

    const actions = recordAudit.mock.calls.map((c) => c[0].action);
    expect(actions).toEqual([
      "self_healing_recovery_pending",
      "self_healing_recovery_unverified",
      "self_healing_recovery_escalated",
    ]);
    const unverified = recordAudit.mock.calls[1][0];
    expect(unverified.details).toMatchObject({ heartbeatAt: new Date(T0 + 1_000).toISOString(), usageAt: null });
  });

  it("ignores signals that pre-date the recovery command or arrive after the window", async () => {
    const rec = rv.startRecoveryVerification({ meterId: "M3", action: "restart_service:iot_bridge", commandAt: T0 });
    rv.noteRecoverySignal("M3", "heartbeat", T0 - 1);
    rv.noteRecoverySignal("M3", "usage", T0 + 60_001);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rv.getRecoveryRecord(rec.id)!.status).toBe("escalated");
  });

  it("bridge-level recoveries are satisfied by any meter's traffic", () => {
    const rec = rv.startRecoveryVerification({ action: "restart_service:iot_bridge", commandAt: T0 });
    expect(rec.meterId).toBe(rv.ANY_METER);
    rv.noteRecoverySignal("A", "heartbeat", T0 + 1);
    rv.noteRecoverySignal("B", "usage", T0 + 2);
    expect(rv.getRecoveryRecord(rec.id)!.status).toBe("verified");
  });
});
