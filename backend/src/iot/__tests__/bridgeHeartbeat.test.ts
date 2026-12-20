import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../mqttClient.js", () => ({
  getMqttClient: vi.fn(() => ({ reconnect: vi.fn(), once: vi.fn(), removeListener: vi.fn() })),
  isMqttConnected: vi.fn(() => true),
}));
vi.mock("../../lib/audit.js", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("../../lib/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../lib/meterEvents.js", () => ({ recordMeterEventSafely: vi.fn() }));
vi.mock("../bridge.js", () => ({
  getIoTBridgeHeartbeatLastSeen: vi.fn(async () => Date.now() - 30_001),
  isIoTBridgeStarted: vi.fn(() => true),
  restartIoTBridge: vi.fn(async () => undefined),
}));

import * as bridge from "../bridge.js";
import * as meterEvents from "../../lib/meterEvents.js";
import { startSelfHealing, stopSelfHealing, getHealthStatus } from "../selfHealing.js";

describe("bridge heartbeat self-healing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(bridge.getIoTBridgeHeartbeatLastSeen).mockResolvedValue(Date.now() - 30_001);
    vi.mocked(bridge.isIoTBridgeStarted).mockReturnValue(true);
    vi.mocked(bridge.restartIoTBridge).mockResolvedValue(undefined);
  });

  afterEach(() => {
    stopSelfHealing();
    vi.useRealTimers();
  });

  it("restarts a bridge after its heartbeat becomes stale and records the recovery", async () => {
    startSelfHealing();
    await vi.advanceTimersByTimeAsync(0);

    expect(bridge.restartIoTBridge).toHaveBeenCalledOnce();
    expect(bridge.isIoTBridgeStarted).toHaveBeenCalled();
    expect(getHealthStatus().find((check) => check.name === "bridge_heartbeat")?.status).toBe("critical");
    expect(meterEvents.recordMeterEventSafely).toHaveBeenCalledWith(expect.objectContaining({
      meterId: "bridge",
      eventType: "self_healing_recovery",
    }));
  });
});
