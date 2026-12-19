import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  process.env.HEARTBEAT_TIMEOUT_MS = "300";
  process.env.MAX_RESTART_RETRIES = "2";
  process.env.FL_TRAIN_INTERVAL_MS = "60000";
  process.env.EVENT_POLL_INTERVAL_MS = "60000";
  process.env.BRIDGE_FLUSH_INTERVAL_MS = "60000";
  const clients: Array<{ events: Map<string, (...args: any[]) => void>; end: ReturnType<typeof vi.fn> }> = [];
  const connect = vi.fn(() => {
    const events = new Map<string, (...args: any[]) => void>();
    const client = {
      events,
      end: vi.fn(),
      on: vi.fn((event: string, handler: (...args: any[]) => void) => events.set(event, handler)),
      subscribe: vi.fn(),
      publish: vi.fn(),
      options: {},
    };
    clients.push(client);
    return client;
  });
  return {
    clients,
    connect,
    error: vi.fn(),
    fatal: vi.fn(),
    reconnectExhausted: vi.fn(),
  };
});

vi.mock("mqtt", () => ({ default: { connect: (...args: unknown[]) => mocks.connect(...args) } }));
vi.mock("../src/lib/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: mocks.error, fatal: mocks.fatal },
}));
vi.mock("../src/lib/usageEvents.js", () => ({
  persistAndSubmitUsageEvent: vi.fn(),
  insertSubmittedUsageEvents: vi.fn(),
  recordGridExport: vi.fn(),
  getKV: vi.fn(() => null),
  setKV: vi.fn(),
  getTypicalWeeklyUsageStroops: vi.fn(() => 0),
}));
vi.mock("../src/lib/stellar.js", () => ({
  adminInvoke: vi.fn().mockResolvedValue("mock-tx"),
  contractQuery: vi.fn().mockResolvedValue(null),
  server: { getLatestLedger: vi.fn(), getEvents: vi.fn() },
  CONTRACT_ID: "CTEST",
}));
vi.mock("../src/lib/metrics.js", () => ({
  mqttMessages: { inc: vi.fn() },
  activeMeters: { set: vi.fn() },
  paymentVolume: { inc: vi.fn() },
  mqttReconnectExhausted: { set: mocks.reconnectExhausted },
  contractEventsProcessed: { inc: vi.fn() },
}));
vi.mock("../src/lib/frequencyRegulation.js", () => ({
  recordFrequencyReading: vi.fn(),
  setFrequencyRelaySender: vi.fn(),
}));
vi.mock("../src/iot/meterOperations.js", () => ({
  processOperationalMessage: vi.fn(), registeredMeter: vi.fn(), stopMeterOperations: vi.fn(),
}));
vi.mock("../src/iot/telemetrySchemas.js", () => ({
  DeviceIdSchema: { safeParse: vi.fn(() => ({ success: true })) },
  SourceUsageSchema: { safeParse: vi.fn(() => ({ success: false })) },
}));
vi.mock("../src/lib/meterHealth.js", () => ({ handleHeartbeatMessage: vi.fn() }));
vi.mock("../src/lib/deviceRegistry.js", () => ({ handleDeviceTelemetry: vi.fn() }));
vi.mock("../src/lib/battery.js", () => ({ handleBatteryTelemetry: vi.fn() }));
vi.mock("../src/lib/firmware.js", () => ({ handleFirmwareStatusMessage: vi.fn() }));
vi.mock("../src/lib/webhookRegistry.js", () => ({ getWebhookUrls: vi.fn(() => new Set()), fireWebhook: vi.fn() }));
vi.mock("../src/lib/tamperDetection.js", () => ({ processTamperEvent: vi.fn() }));
vi.mock("../src/lib/pushNotifications.js", () => ({ sendLowBalanceNotification: vi.fn() }));
vi.mock("../src/lib/billing.js", () => ({ emailLowBalance: vi.fn() }));
vi.mock("../src/lib/validation.js", () => ({ UsageUpdateSchema: { safeParse: vi.fn() } }));
vi.mock("../src/graphql/balanceEvents.js", () => ({ publishMeterBalanceUpdated: vi.fn() }));
vi.mock("../src/lib/geofencing.js", () => ({ verifyMeterLocation: vi.fn() }));
vi.mock("../src/iot/edgeRuntime.js", () => ({
  runEdgeInference: vi.fn(), flushEdgeResults: vi.fn(), isEdgeRuntimeAvailable: vi.fn(() => false),
  trainLocalModel: vi.fn(), applyGlobalModel: vi.fn(),
}));
vi.mock("../src/lib/demandResponse.js", () => ({
  getActiveDrEvent: vi.fn(), getDrEnrollment: vi.fn(), recordDrCurtailment: vi.fn(), listDrEnrollments: vi.fn(() => []),
}));

import { checkBridgeHeartbeat, recordBridgeHeartbeat, startIoTBridge, stopIoTBridge } from "../src/iot/bridge.js";

describe("IoT bridge heartbeat watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T10:00:00.000Z"));
    mocks.clients.length = 0;
    mocks.connect.mockReset();
    mocks.error.mockClear();
    mocks.fatal.mockClear();
    mocks.reconnectExhausted.mockClear();
    mocks.connect.mockImplementation(() => {
      const events = new Map<string, (...args: any[]) => void>();
      const client = {
        events,
        end: vi.fn(),
        on: vi.fn((event: string, handler: (...args: any[]) => void) => events.set(event, handler)),
        subscribe: vi.fn(),
        publish: vi.fn(),
        options: {},
      };
      mocks.clients.push(client);
      return client;
    });
  });

  afterEach(async () => {
    await stopIoTBridge();
    vi.useRealTimers();
  });

  it("restarts the MQTT bridge when its process heartbeat is older than the timeout", () => {
    startIoTBridge();
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(checkBridgeHeartbeat()).toBe(false);

    recordBridgeHeartbeat(Date.now() - 301);

    expect(checkBridgeHeartbeat()).toBe(true);
    expect(mocks.connect).toHaveBeenCalledTimes(2);
    expect(mocks.clients[0]!.end).toHaveBeenCalledWith(true);
    expect(mocks.error).toHaveBeenCalledWith(
      "IoT bridge heartbeat timed out; restarting MQTT bridge",
      expect.objectContaining({ event: "iot_bridge_heartbeat_timeout", timeoutMs: 300 }),
    );
  });

  it("escalates and exits after MAX_RESTART_RETRIES restart failures", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    startIoTBridge();
    mocks.connect.mockImplementation(() => {
      throw new Error("client initialization failed");
    });

    recordBridgeHeartbeat(Date.now() - 301);
    expect(checkBridgeHeartbeat()).toBe(false);
    vi.advanceTimersByTime(100);

    expect(mocks.reconnectExhausted).toHaveBeenCalledWith(1);
    expect(mocks.fatal).toHaveBeenCalledWith(
      "IoT bridge restart retries exhausted; exiting for supervisor recovery",
      expect.objectContaining({ attempts: 2 }),
    );
    expect(exit).toHaveBeenCalledWith(1);
    exit.mockRestore();
  });
});
