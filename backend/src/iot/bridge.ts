/**
 * IoT Bridge — two responsibilities:
 *
 * Readings are buffered per flush interval and submitted as a single
 * batch_update_usage call to minimise transaction overhead.
 *
 * Expected MQTT topic:  solargrid/meters/{meter_id}/usage
 * Expected payload:     { "units": 100, "cost": 500000 }
 */

import { handleHeartbeatMessage } from "../lib/meterHealth.js";
import { handleDeviceTelemetry } from "../lib/deviceRegistry.js";
import { withEnvelopeTrace } from "../lib/mqttTraceContext.js";
import { handleBatteryTelemetry } from "../lib/battery.js";
import { handleFirmwareStatusMessage, handleFirmwareProgressMessage } from "../lib/firmware.js";
import { processOperationalMessage, registeredMeter, stopMeterOperations } from "./meterOperations.js";
import { DeviceIdSchema, SourceUsageSchema } from "./telemetrySchemas.js";
import mqtt from "mqtt";
import { logger } from "../lib/logger.js";
import { RedisCache } from "../lib/redisCache.js";
import {
  persistAndSubmitUsageEvent,
  insertSubmittedUsageEvents,
  recordGridExport,
  getKV,
  setKV,
  getTypicalWeeklyUsageStroops,
} from "../lib/usageEvents.js";
import { scoreSubmittedMeters } from "../lib/anomalyDetection.js";
import { getWebhookUrls, fireWebhook } from "../lib/webhookRegistry.js";
import { processTamperEvent } from "../lib/tamperDetection.js";
import { sendLowBalanceNotification } from "../lib/pushNotifications.js";
import { emailLowBalance } from "../lib/billing.js";
import { UsageUpdateSchema } from "../lib/validation.js";
import { MqttPayloadRejectedError, recordDlqEntry } from "../lib/mqttDlq.js";
import { noteRecoverySignal } from "./recoveryVerification.js";
import { checkMeterMessage, meterIdFromInboundTopic, rateLimitPerMeter } from "../lib/mqttRateLimit.js";
import {
  adminInvoke,
  contractQuery,
  server,
  CONTRACT_ID,
} from "../lib/stellar.js";
import * as StellarSdk from "@stellar/stellar-sdk";
import { publishMeterBalanceUpdated } from "../graphql/balanceEvents.js";
import { mqttMessages, activeMeters, paymentVolume, mqttReconnectExhausted, contractEventsProcessed } from "../lib/metrics.js";
import { recordFrequencyReading, setFrequencyRelaySender } from "../lib/frequencyRegulation.js";
import { verifyMeterLocation, getGeofence, geofenceRadiusMeters } from "../lib/geofencing.js";
import { recordMeterEventSafely } from "../lib/meterEvents.js";
import {
  runEdgeInference,
  flushEdgeResults,
  isEdgeRuntimeAvailable,
  trainLocalModel,
  applyGlobalModel,
} from "./edgeRuntime.js";
import {
  getActiveDrEvent,
  getDrEnrollment,
  recordDrCurtailment,
  listDrEnrollments,
} from "../lib/demandResponse.js";

const BROKER = process.env.MQTT_BROKER ?? "mqtt://localhost:1883";
const TOPIC = "solargrid/meters/+/usage";
// Issue #834: meters publish periodic heartbeats here.
const HEARTBEAT_TOPIC = "solargrid/meters/+/heartbeat";
// Issue #897: registered devices (panels, inverters, meters) publish performance telemetry here.
const DEVICE_TELEMETRY_TOPIC = "solargrid/devices/+/telemetry";
const FREQUENCY_TOPIC = "solargrid/meters/+/frequency";
const LOCATION_TOPIC = "solargrid/meters/+/location";
// Issue #1047: meters publish their actual curtailed load here during a DR event.
const DR_CURTAILMENT_TOPIC = "solargrid/meters/+/dr/curtailment";
const TAMPER_TOPIC = "solargrid/meters/+/tamper";
const FIRMWARE_PROGRESS_TOPIC = "solargrid/meters/+/firmware/progress";
const MAX_REPLAY_LEDGERS = Number(process.env.MAX_REPLAY_LEDGERS ?? 1000);

// Issue #1046: how often each meter trains locally and ships its update.
const FL_TRAIN_INTERVAL_MS = Number(process.env.FL_TRAIN_INTERVAL_MS ?? 300_000);
let flTrainIntervalHandle: ReturnType<typeof setInterval> | null = null;
const HEARTBEAT_TIMEOUT_MS = Math.max(1, Number(process.env.HEARTBEAT_TIMEOUT_MS ?? 30_000));
const MAX_RESTART_RETRIES = Math.max(1, Math.trunc(Number(process.env.MAX_RESTART_RETRIES ?? 3)));
const BRIDGE_HEARTBEAT_INTERVAL_MS = Math.max(
  10,
  Math.min(1_000, Math.floor(HEARTBEAT_TIMEOUT_MS / 3)),
);
let bridgeHeartbeatHandle: ReturnType<typeof setInterval> | null = null;
let bridgeWatchdogHandle: ReturnType<typeof setInterval> | null = null;
let lastBridgeHeartbeatAt: number | null = null;
let bridgeRestartFailures = 0;

/** Issue #993: remote diagnostic commands a technician can trigger. */
export const DIAGNOSTIC_COMMANDS = ["reboot", "self_test", "check_connectivity"] as const;
export type DiagnosticCommand = (typeof DIAGNOSTIC_COMMANDS)[number];

let mqttClient: mqtt.MqttClient | null = null;
export function getMqttClient() { return mqttClient; }

// ── Issue #1287: MQTT broker health detection ────────────────────────────────
// A periodic PING/PONG probe on a dedicated topic detects a broker that is
// still TCP-connected but no longer responsive. When no PONG arrives within
// MQTT_PROBE_TIMEOUT_MS the broker is marked unresponsive, the client is
// reconnected with exponential back-off (1s, 2s, 4s … capped at 60s) and
// outbound payloads are buffered in memory (up to MQTT_BUFFER_MAX) and
// replayed once the broker answers again.
const HEALTHCHECK_TOPIC = "solargrid/system/healthcheck";
const MQTT_PROBE_INTERVAL_MS = Math.max(100, Number(process.env.MQTT_PROBE_INTERVAL_MS ?? 15_000));
const MQTT_PROBE_TIMEOUT_MS = Math.max(50, Number(process.env.MQTT_PROBE_TIMEOUT_MS ?? 5_000));
const MQTT_BUFFER_MAX = Math.max(1, Math.trunc(Number(process.env.MQTT_BUFFER_MAX ?? 1_000)));
const MQTT_RECONNECT_BASE_MS = 1_000;
const MQTT_RECONNECT_MAX_MS = 60_000;

export interface MqttBrokerHealth {
  status: "connected" | "unresponsive" | "disconnected";
  responsive: boolean;
  connected: boolean;
  lastPongAt: number | null;
  lastProbeAt: number | null;
  consecutiveFailures: number;
  reconnectAttempts: number;
  nextReconnectDelayMs: number | null;
  bufferedPayloads: number;
  bufferMax: number;
  probeIntervalMs: number;
  probeTimeoutMs: number;
}

interface BufferedPayload {
  topic: string;
  payload: string;
  options: mqtt.IClientPublishOptions;
}

let brokerResponsive = false;
let lastPongAt: number | null = null;
let lastProbeAt: number | null = null;
let consecutiveProbeFailures = 0;
let brokerReconnectAttempts = 0;
let nextReconnectDelayMs: number | null = null;
let probeIntervalHandle: ReturnType<typeof setInterval> | null = null;
let probeTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
let reconnectHandle: ReturnType<typeof setTimeout> | null = null;
let probeSeq = 0;
const bufferedPayloads: BufferedPayload[] = [];

/** Snapshot of MQTT broker health, surfaced in GET /health. */
export function getMqttBrokerHealth(): MqttBrokerHealth {
  const isConnected = Boolean(mqttClient?.connected);
  return {
    status: !isConnected ? "disconnected" : brokerResponsive ? "connected" : "unresponsive",
    responsive: brokerResponsive,
    connected: isConnected,
    lastPongAt,
    lastProbeAt,
    consecutiveFailures: consecutiveProbeFailures,
    reconnectAttempts: brokerReconnectAttempts,
    nextReconnectDelayMs,
    bufferedPayloads: bufferedPayloads.length,
    bufferMax: MQTT_BUFFER_MAX,
    probeIntervalMs: MQTT_PROBE_INTERVAL_MS,
    probeTimeoutMs: MQTT_PROBE_TIMEOUT_MS,
  };
}

function clearProbeTimers(): void {
  if (probeIntervalHandle !== null) {
    clearInterval(probeIntervalHandle);
    probeIntervalHandle = null;
  }
  if (probeTimeoutHandle !== null) {
    clearTimeout(probeTimeoutHandle);
    probeTimeoutHandle = null;
  }
  if (reconnectHandle !== null) {
    clearTimeout(reconnectHandle);
    reconnectHandle = null;
  }
}

function nextBackoffDelay(): number {
  const delay = Math.min(MQTT_RECONNECT_BASE_MS * 2 ** brokerReconnectAttempts, MQTT_RECONNECT_MAX_MS);
  brokerReconnectAttempts++;
  nextReconnectDelayMs = delay;
  return delay;
}

function replayBufferedPayloads(): void {
  if (!mqttClient || bufferedPayloads.length === 0) return;
  const queued = bufferedPayloads.splice(0, bufferedPayloads.length);
  logger.info("Replaying buffered MQTT payloads after reconnect", { count: queued.length });
  for (const item of queued) {
    mqttClient.publish(item.topic, item.payload, item.options, (err) => {
      if (err) logger.error("Failed to replay buffered MQTT payload", { topic: item.topic, err });
    });
  }
}

function markBrokerUnresponsive(reason: string): void {
  if (!brokerResponsive && reconnectHandle !== null) return;
  brokerResponsive = false;
  consecutiveProbeFailures++;
  logger.warn("MQTT broker unresponsive; scheduling reconnect with exponential back-off", {
    reason,
    consecutiveFailures: consecutiveProbeFailures,
  });
  if (probeTimeoutHandle !== null) {
    clearTimeout(probeTimeoutHandle);
    probeTimeoutHandle = null;
  }
  if (reconnectHandle !== null) return;
  const delay = nextBackoffDelay();
  reconnectHandle = setTimeout(() => {
    reconnectHandle = null;
    if (!mqttClient) return;
    logger.info("Reconnecting to MQTT broker after unresponsiveness", {
      attempt: brokerReconnectAttempts,
      delayMs: delay,
    });
    try {
      mqttClient.reconnect();
    } catch (err) {
      logger.error("MQTT reconnect attempt failed", { err });
      markBrokerUnresponsive("reconnect_failed");
    }
  }, delay);
  reconnectHandle.unref?.();
}

function sendHealthcheckProbe(): void {
  if (!mqttClient || !mqttClient.connected) return;
  lastProbeAt = Date.now();
  const seq = ++probeSeq;
  mqttClient.publish(
    HEALTHCHECK_TOPIC,
    JSON.stringify({ type: "PING", seq, timestamp: lastProbeAt }),
    { qos: 0 },
    (err) => {
      if (err) logger.warn("Failed to publish MQTT healthcheck PING", { err });
    },
  );
  if (probeTimeoutHandle !== null) clearTimeout(probeTimeoutHandle);
  probeTimeoutHandle = setTimeout(() => {
    probeTimeoutHandle = null;
    markBrokerUnresponsive(`no_pong_within_${MQTT_PROBE_TIMEOUT_MS}ms`);
  }, MQTT_PROBE_TIMEOUT_MS);
  probeTimeoutHandle.unref?.();
}

function handleHealthcheckMessage(payload: Buffer): void {
  try {
    const data = JSON.parse(payload.toString());
    if (data?.type !== "PONG") return;
  } catch {
    return;
  }
  lastPongAt = Date.now();
  consecutiveProbeFailures = 0;
  brokerReconnectAttempts = 0;
  nextReconnectDelayMs = null;
  if (probeTimeoutHandle !== null) {
    clearTimeout(probeTimeoutHandle);
    probeTimeoutHandle = null;
  }
  if (!brokerResponsive) {
    brokerResponsive = true;
    logger.info("MQTT broker responded to healthcheck PONG", { lastPongAt });
  }
  replayBufferedPayloads();
}

function startBrokerHealthProbe(): void {
  clearProbeTimers();
  probeIntervalHandle = setInterval(sendHealthcheckProbe, MQTT_PROBE_INTERVAL_MS);
  probeIntervalHandle.unref?.();
}

/**
 * Publish a payload, buffering it in memory while the broker is unresponsive
 * or disconnected. Buffered payloads are replayed on the next PONG.
 */
export function publishWithBuffer(
  topic: string,
  payload: string,
  options: mqtt.IClientPublishOptions = { qos: 1 },
): boolean {
  if (mqttClient?.connected && brokerResponsive) {
    mqttClient.publish(topic, payload, options, (err) => {
      if (err) logger.error("Failed to publish MQTT payload", { topic, err });
    });
    return true;
  }
  if (bufferedPayloads.length >= MQTT_BUFFER_MAX) {
    logger.warn("MQTT buffer full; dropping payload", { topic, bufferMax: MQTT_BUFFER_MAX });
    return false;
  }
  bufferedPayloads.push({ topic, payload, options });
  return true;
}

/**
 * Issue #904: user-initiated relay control (voice assistants / energy
 * routines). Publishes to the same control topic as contract-driven ON/OFF,
 * tagged with its source so meter firmware and logs can tell them apart.
 * Returns false when the MQTT bridge is not connected.
 */
export function sendRelayCommand(meterId: string, command: "ON" | "OFF", source: string): boolean {
  if (!mqttClient?.connected) return false;
  const topic = `solargrid/meters/${meterId}/control`;
  logger.info({ event: "relay_command", meterId, command, topic, source }, "Sending user relay command");
  return publishWithBuffer(
    topic,
    JSON.stringify({ cmd: command, source, timestamp: new Date().toISOString() }),
    { qos: 1 },
  );
}
setFrequencyRelaySender(sendRelayCommand);

/**
 * Issue #993: publish a remote diagnostic command to a meter. Returns false
 * when the MQTT bridge is not connected so callers can surface a clear error
 * instead of silently dropping the request.
 */
export function sendDiagnosticCommand(meterId: string, command: DiagnosticCommand): boolean {
  if (!mqttClient?.connected) return false;
  const topic = `solargrid/meters/${meterId}/diagnostics`;
  const requestId = crypto.randomUUID();
  logger.info(
    { event: "diagnostic_command", meterId, command, topic, requestId },
    "Sending remote diagnostic command",
  );
  return publishWithBuffer(
    topic,
    JSON.stringify({ cmd: command, requestId, timestamp: new Date().toISOString() }),
    { qos: 1 },
  );
}

/**
 * Issue #1047: publish an automated load-curtailment command to a meter (or
 * the smart-home hub fronting its circuits). `targetKw` is the load the meter
 * should shed; `eventId` lets the meter tag its performance report back to the
 * right DR event. Returns false when the MQTT bridge is not connected.
 */
export function sendCurtailmentCommand(
  meterId: string,
  eventId: string,
  targetKw: number,
  source: string = "dr_automation",
): boolean {
  if (!mqttClient?.connected) return false;
  const topic = `solargrid/meters/${meterId}/control`;
  logger.info(
    { event: "dr_curtailment_command", meterId, eventId, targetKw, topic, source },
    "Sending automated DR curtailment command",
  );
  mqttClient.publish(
    topic,
    JSON.stringify({
      cmd: "CURTAIL",
      eventId,
      targetKw,
      source,
      timestamp: new Date().toISOString(),
    }),
    { qos: 1 },
    (err) => { if (err) logger.error({ meterId, eventId, err }, "Failed to publish CURTAIL command"); },
  );
  return true;
}

/**
 * Issue #1047: enforce the currently-active DR event across all opted-in
 * enrollments. Sends a curtailment command to each enrolled meter scaled by
 * its opt-in load preference. Safe to call repeatedly (e.g. on event start and
 * on each poll) — meters treat a repeated CURTAIL as idempotent.
 */
export async function enforceActiveDrEvent(): Promise<number> {
  const active = getActiveDrEvent();
  if (!active) return 0;
  let commanded = 0;
  for (const enrollment of listDrEnrollments()) {
    if (!enrollment.optedIn) continue;
    const targetKw = Math.max(0, enrollment.maxCurtailmentKw);
    if (targetKw <= 0) continue;
    if (sendCurtailmentCommand(enrollment.meterId, active.id, targetKw)) {
      commanded++;
    }
  }
  if (commanded > 0) {
    logger.info(
      { event: "dr_curtailment_dispatched", drEventId: active.id, commanded },
      "Automated DR curtailment dispatched",
    );
  }
  return commanded;
}

/**
 * Issue #1047: handle a meter's DR performance report. Payload:
 * `{ eventId, curtailedKw }`. The reported curtailment is fed back into the
 * demand-response library so incentive verification can score participation.
 */
export function handleDrCurtailmentMessage(meterId: string, payload: Buffer): void {
  let raw: unknown;
  try {
    raw = JSON.parse(payload.toString());
  } catch (err) {
    logger.error("Malformed DR curtailment payload (not JSON), skipping", {
      meterId,
      raw: payload.toString(),
      err,
    });
    return;
  }

  const { eventId, curtailedKw } = (raw ?? {}) as {
    eventId?: unknown;
    curtailedKw?: unknown;
  };

  if (
    typeof eventId !== "string" ||
    typeof curtailedKw !== "number" ||
    !Number.isFinite(curtailedKw) ||
    curtailedKw < 0
  ) {
    logger.error("Invalid DR curtailment payload, skipping", {
      meterId,
      raw: payload.toString(),
    });
    return;
  }

  try {
    const enrollment = getDrEnrollment(meterId);
    if (!enrollment) {
      logger.warn("DR curtailment report from unenrolled meter ignored", { meterId, eventId });
      return;
    }
    recordDrCurtailment(eventId, meterId, curtailedKw);
    logger.info("DR curtailment performance recorded", { meterId, eventId, curtailedKw });
  } catch (err) {
    logger.error("DR curtailment handling failed", { meterId, eventId, err });
  }
}

/**
 * Issue #993: route inbound diagnostic results to the diagnostic log store.
 * Returns true when the topic matched the diagnostics-result pattern.
 */
export function handleDiagnosticResultTopic(topic: string, payload: Buffer): boolean {
  const segments = topic.split("/");
  if (
    segments.length !== 4 ||
    segments[0] !== "solargrid" ||
    segments[1] !== "meters" ||
    segments[3] !== "diagnostics-result"
  ) {
    return false;
  }
  try {
    recordDiagnosticResult(segments[2], payload);
  } catch (err) {
    logger.error("Diagnostic result handling failed", { topic, err });
  }
  return true;
}

/**
 * Issue #988: handle a power-quality reading published by a meter.
 * Payload: { voltage, frequency, thd }. Malformed payloads are logged and
 * ignored so the bridge keeps running.
 */
export function handlePowerQualityMessage(meterId: string, payload: Buffer): void {
  let raw: unknown;
  try {
    raw = JSON.parse(payload.toString());
  } catch (err) {
    logger.error("Malformed power-quality MQTT payload (not JSON), skipping", {
      meterId,
      raw: payload.toString(),
      err,
    });
    return;
  }

  const { voltage, frequency, thd } = (raw ?? {}) as {
    voltage?: unknown;
    frequency?: unknown;
    thd?: unknown;
  };

  if (
    typeof voltage !== "number" || !Number.isFinite(voltage) ||
    typeof frequency !== "number" || !Number.isFinite(frequency) ||
    typeof thd !== "number" || !Number.isFinite(thd)
  ) {
    logger.error("Invalid power-quality MQTT payload (non-finite values), skipping", {
      meterId,
      raw: payload.toString(),
    });
    return;
  }

  try {
    recordPowerQualitySample(meterId, { voltage, frequency, thd });
    analyzePowerQuality(meterId);
    logger.info("Power quality sample recorded", { meterId, voltage, frequency, thd });
  } catch (err) {
    logger.error("Power quality handling failed", { meterId, err });
  }
}

export function handleDeviceTelemetryTopic(topic: string, payload: Buffer): boolean {
  const segments = topic.split("/");
  if (
    segments.length !== 4 ||
    segments[0] !== "solargrid" ||
    segments[1] !== "devices" ||
    segments[3] !== "telemetry"
  ) {
    return false;
  }
  try {
    handleDeviceTelemetry(segments[2], payload);
  } catch (err) {
    logger.error("Device telemetry handling failed", { topic, err });
  }
  return true;
}

/** Handle grid-service IoT topics without sending them through billing. */
export function handleGridServiceTelemetryTopic(topic: string, payload: Buffer): boolean {
  const segments = topic.split("/");
  if (segments.length !== 4 || segments[0] !== "solargrid" || segments[1] !== "meters") return false;
  const meterId = segments[2];
  try {
    const data = JSON.parse(payload.toString()) as Record<string, unknown>;
    if (segments[3] === "frequency") {
      recordFrequencyReading({ meterId, frequencyHz: Number(data.frequencyHz ?? data.frequency_hz), loadKw: Number(data.loadKw ?? data.load_kw) });
      return true;
    }
    if (segments[3] === "location") {
      const latitude = Number(data.latitude);
      const longitude = Number(data.longitude);
      const verification = verifyMeterLocation({ meterId, latitude, longitude });
      if (!verification.withinGeofence) {
        // #1374: GPS drift outside the registered boundary — alert + audit.
        const fence = getGeofence(meterId);
        const registered = fence
          ? { latitude: fence.latitude, longitude: fence.longitude }
          : null;
        const current = { latitude, longitude };
        recordMeterEventSafely({
          meterId,
          eventType: "geofence_breach",
          payload: {
            registered_lat: registered?.latitude ?? null,
            registered_lng: registered?.longitude ?? null,
            current_lat: current.latitude,
            current_lng: current.longitude,
            distance_m: verification.distanceMeters,
            radius_m: fence?.radiusMeters ?? geofenceRadiusMeters(),
          },
        });
        try {
          getMqttClient()?.publish(
            `solargrid/meters/${meterId}/alerts`,
            JSON.stringify({
              type: "geofence_breach",
              meterId,
              registered_location: registered,
              current_location: current,
              distance_m: verification.distanceMeters,
              radius_m: fence?.radiusMeters ?? geofenceRadiusMeters(),
              timestamp: Date.now(),
            }),
          );
        } catch (err) {
          logger.error("Geofence breach alert publish failed", { meterId, err });
        }
      }
      return true;
    }
    if (segments[3] === "dr") {
      // Issue #1047: solargrid/meters/{id}/dr/curtailment — performance report.
      if (segments.length === 5 && segments[4] === "curtailment") {
        handleDrCurtailmentMessage(meterId, payload);
        return true;
      }
    }
  } catch (err) { logger.warn("Grid-service telemetry rejected", { topic, err }); return true; }
  return false;
}
const FLUSH_INTERVAL_MS = Number(process.env.BRIDGE_FLUSH_INTERVAL_MS ?? process.env.BATCH_FLUSH_MS ?? 5_000);
const EVENT_POLL_INTERVAL_MS = Number(
  process.env.EVENT_POLL_INTERVAL_MS ?? 5_000,
);
// The on-chain `batch_update_usage` call rejects batches larger than 50
// entries (see contracts/solar_grid/src/lib.rs). Large in-memory queues
// (e.g. after MQTT broker downtime) are chunked to this size before being
// submitted so we never build a single oversized payload or hold the whole
// backlog in memory at once. Configurable, but capped at the contract limit.
const MAX_BATCH_SIZE = Math.min(
  Number(process.env.MAX_BATCH_SIZE ?? 50),
  50,
);

// Bridge initialization guards to prevent duplicate startup
let bridgeStarted = false;
const BRIDGE_HEARTBEAT_KEY = `iot:bridge:last-seen:${process.pid}`;
const configuredHeartbeatTimeout = Number(process.env.HEARTBEAT_TIMEOUT_MS ?? 30_000);
const BRIDGE_HEARTBEAT_TIMEOUT_MS = Number.isFinite(configuredHeartbeatTimeout) ? Math.max(1_000, configuredHeartbeatTimeout) : 30_000;
const BRIDGE_HEARTBEAT_INTERVAL_MS = Math.min(10_000, Math.max(1_000, BRIDGE_HEARTBEAT_TIMEOUT_MS / 3));
const BRIDGE_HEARTBEAT_TTL_SECONDS = Math.max(90, Math.ceil((BRIDGE_HEARTBEAT_TIMEOUT_MS * 3) / 1_000));
let bridgeHeartbeatHandle: ReturnType<typeof setInterval> | null = null;
let contractEventPollHandle: ReturnType<typeof setInterval> | null = null;

const FALLBACK_LOW_BALANCE_THRESHOLD = parseInt(
  process.env.USER_LOW_BALANCE_THRESHOLD ?? process.env.LOW_BALANCE_THRESHOLD ?? "500000",
); // 0.05 XLM in stroops

// Expose the MQTT-owned buffer to shutdown so restart never discards queued readings.
let flushIntervalHandle: ReturnType<typeof setInterval> | null = null;
let contractEventIntervalHandle: ReturnType<typeof setInterval> | null = null;
let mqttQueueFlush: (() => Promise<void>) | null = null;
let mqttQueueSize: () => number = () => 0;

async function flush() {
  if (mqttQueueFlush) await mqttQueueFlush();
}

export async function stopIoTBridge(): Promise<void> {
  stopMeterOperations();
  const pendingCount = mqttQueueSize();
  if (flushIntervalHandle !== null) {
    clearInterval(flushIntervalHandle);
    flushIntervalHandle = null;
  }
  if (flTrainIntervalHandle !== null) {
    clearInterval(flTrainIntervalHandle);
    flTrainIntervalHandle = null;
  }
  if (bridgeHeartbeatHandle !== null) {
    clearInterval(bridgeHeartbeatHandle);
    bridgeHeartbeatHandle = null;
  }
  if (bridgeWatchdogHandle !== null) {
    clearInterval(bridgeWatchdogHandle);
    bridgeWatchdogHandle = null;
  }
  if (contractEventIntervalHandle !== null) {
    clearInterval(contractEventIntervalHandle);
    contractEventIntervalHandle = null;
  }
  let flushed = false;
  if (pendingCount > 0) {
    await flush();
    flushed = true;
  }
  mqttQueueFlush = null;
  mqttQueueSize = () => 0;
  if (bridgeHeartbeatHandle !== null) {
    clearInterval(bridgeHeartbeatHandle);
    bridgeHeartbeatHandle = null;
  }
  if (contractEventPollHandle !== null) {
    clearInterval(contractEventPollHandle);
    contractEventPollHandle = null;
  }
  logger.info("IoT bridge shutting down", { pendingCount, flushed });
  mqttClient?.end(true);
  mqttClient = null;
  lastBridgeHeartbeatAt = null;
  bridgeRestartFailures = 0;
  bridgeStarted = false;
}

export async function restartIoTBridge(): Promise<void> {
  await stopIoTBridge();
  startIoTBridge();
}

export function isIoTBridgeStarted(): boolean {
  return bridgeStarted;
}

export async function getIoTBridgeHeartbeatLastSeen(): Promise<number | null> {
  return await RedisCache.get<number>(BRIDGE_HEARTBEAT_KEY);
}

// Note: shutdown is coordinated centrally in index.ts's SIGTERM/SIGINT
// handler, which awaits stopIoTBridge() before closing databases (closes
// #757) — registering separate signal listeners here would race the
// database close against this module's flush().

const LOW_BALANCE_THRESHOLD = parseInt(
  process.env.LOW_BALANCE_THRESHOLD ?? "1000000",
); // 0.1 XLM in stroops

interface Reading {
  meterId: string;
  units: number;
  cost: number;
  /** balance/daily_limit ratio at receive time; lower = more urgent (Issue #601). */
  priority: number;
  /** Ordering key so usage events that arrive out-of-order are resequenced
   * before submission (Issue #731). Prefer an explicit per-meter source
   * timestamp/counter when present; otherwise fall back to arrival time. */
  timestamp: number;
  sequence?: number;
}

/**
 * Issue #990: a bidirectional meter reports grid import and export
 * separately. A reading is treated as an export when it carries an explicit
 * `direction`/`export` marker, or when its `units` are negative (a negative
 * cumulative delta means the meter pushed energy back to the grid).
 */
function isGridExportReading(raw: Record<string, unknown>, units: number): boolean {
  const direction = raw.direction;
  if (typeof direction === "string") {
    const normalised = direction.toLowerCase();
    if (normalised === "export" || normalised === "out") return true;
    if (normalised === "import" || normalised === "in") return false;
  }
  if (raw.export === true) return true;
  if (raw.export === false) return false;
  return units < 0;
}

/**
 * Issue #990: submit a grid export reading to the contract's
 * `record_grid_export` entry point and persist it locally so the export
 * history endpoint can serve it. Returns the on-chain tx hash when the
 * submission succeeded.
 */
async function submitGridExport(
  meterId: string,
  units: number,
  cost: number,
  sourceTopic: string,
): Promise<string | null> {
  const exportUnits = Math.abs(units);
  let txHash: string | null = null;
  try {
    txHash = await adminInvoke("record_grid_export", [
      StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
      StellarSdk.nativeToScVal(BigInt(exportUnits), { type: "u64" }),
      StellarSdk.nativeToScVal(BigInt(cost), { type: "i128" }),
    ]);
    logger.info("Grid export recorded on-chain", {
      event: "grid_export_recorded",
      meterId,
      units: exportUnits,
      cost,
      txHash,
    });
  } catch (err) {
    logger.error("Grid export submission error", { meterId, units: exportUnits, err });
  }

  try {
    recordGridExport({
      meterId,
      units: exportUnits,
      cost,
      sourceTopic,
      onChainTxHash: txHash,
    });
  } catch (err) {
    logger.error("Failed to persist grid export to local DB", { meterId, err });
  }

  return txHash;
}

/**
 * Stable comparator that orders readings for on-chain submission.
 *
 * Issue #731: MQTT QoS 0/1 does not guarantee ordering, so a meter's usage
 * events can arrive out of order. Cumulative unit counts must be applied in
 * source order or the running total drifts (over/under-charging). This sort:
 *   1. groups by meter id, then
 *   2. orders each meter's readings by explicit `sequence`/`timestamp`.
 * A missing timestamp/sequence keeps the reading in its received position.
 */
function compareReadings(a: Reading, b: Reading): number {
  if (a.meterId !== b.meterId) {
    return a.meterId < b.meterId ? -1 : 1;
  }
  const aKey = a.sequence ?? a.timestamp;
  const bKey = b.sequence ?? b.timestamp;
  if (aKey === bKey) return 0;
  return aKey < bKey ? -1 : 1;
}

/** Sort a batch by meter, preserving each meter's source order (Issue #731). */
function orderBatch(batch: Reading[]): Reading[] {
  return [...batch].sort(compareReadings);
}

/**
 * Priority score for batch ordering: the meter's current balance/daily_limit
 * ratio. Meters near a zero balance relative to their daily budget get a
 * lower (more urgent) score and are processed first in the next batch.
 *
 * Meters with no daily limit configured (0 = unlimited) or that fail to
 * resolve have no meaningful ratio to prioritise on, so they sort last
 * rather than being assumed urgent.
 */
async function getPriority(meterId: string): Promise<number> {
  try {
    const result = await contractQuery("get_meter", [
      StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    ]);
    const meter = StellarSdk.scValToNative(result) as {
      balance: bigint;
      daily_limit: bigint;
      [key: string]: unknown;
    };
    const dailyLimit = Number(meter.daily_limit);
    if (dailyLimit <= 0) return Number.POSITIVE_INFINITY;
    return Number(meter.balance) / dailyLimit;
  } catch (err) {
    logger.warn("Failed to compute batch priority for meter, deprioritising", {
      meterId,
      err,
    });
    return Number.POSITIVE_INFINITY;
  }
}

/** Fire webhook notification when meter balance drops below threshold */
async function checkAndNotifyLowBalance(meterId: string) {
  // Read fresh each call — /api/webhooks/low-balance may register a URL
  // after this module was first loaded.
  const webhookUrl = process.env.PROVIDER_WEBHOOK_URL;
  const urls = getWebhookUrls();
  try {
    const result = await contractQuery("get_meter", [
      StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    ]);
    const meter = StellarSdk.scValToNative(result) as {
      balance: bigint;
      owner?: string;
      emergency_contact?: string | null;
      [key: string]: unknown;
    };
    const balance = Number(meter.balance);
    const weeklyTypicalStroops = getTypicalWeeklyUsageStroops(meterId);
    const dynamicThreshold =
      weeklyTypicalStroops > 0
        ? Math.max(1, Math.floor(weeklyTypicalStroops * 0.1))
        : FALLBACK_LOW_BALANCE_THRESHOLD;

    if (balance <= dynamicThreshold) {
      const ownerAddress = typeof meter.owner === "string" ? meter.owner : "";
      const body = JSON.stringify({
        event: "low_balance",
        meter_id: meterId,
        balance,
        threshold: dynamicThreshold,
        weekly_typical_stroops: weeklyTypicalStroops,
        timestamp: new Date().toISOString(),
      });

      const urls = getWebhookUrls();
      if (urls.size > 0) {
        // Fire webhooks with automatic retry
        await Promise.all([...urls].map((url) => fireWebhook(url, body)));
      }

      if (ownerAddress) {
        await sendLowBalanceNotification({
          ownerAddress,
          emergencyContactAddress:
            typeof meter.emergency_contact === "string" ? meter.emergency_contact : undefined,
          meterId,
          balanceStroops: balance,
          thresholdStroops: dynamicThreshold,
          weeklyTypicalStroops,
        });
      }
      await emailLowBalance({ meterId, balance, threshold: dynamicThreshold });
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      const secret = process.env.PROVIDER_WEBHOOK_SECRET;
      if (secret) {
        const signature = crypto
          .createHmac("sha256", secret)
          .update(body)
          .digest("hex");
        headers["X-SolarGrid-Signature"] = `sha256=${signature}`;
      }

      if (webhookUrl) {
        await fetch(webhookUrl, {
          method: "POST",
          headers,
          body,
        });
      }

      logger.info("Low balance notifications fired", { meterId, balance });
    }
  } catch (err) {
    logger.error("Low balance webhook check failed", { meterId, err });
  }
}

/** Encode a batch of readings as a Soroban Vec<(Symbol, u64, i128)>. */
function encodeBatch(readings: Reading[]): StellarSdk.xdr.ScVal {
  const entries = readings.map(({ meterId, units, cost }) =>
    StellarSdk.xdr.ScVal.scvVec([
      StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
      StellarSdk.nativeToScVal(BigInt(units), { type: "u64" }),
      StellarSdk.nativeToScVal(BigInt(cost), { type: "i128" }),
    ]),
  );
  return StellarSdk.xdr.ScVal.scvVec(entries);
}

// ── Duplicate message detection (Issue #765) ────────────────────────────────
//
// MQTT QoS 1/2 guarantees "at least once" delivery: if the broker never
// receives our PUBACK/PUBREC (dropped ack, network blip, reconnect mid-flight)
// it redelivers the same PUBLISH. Without a dedupe gate, a redelivered usage
// message is processed twice and the meter is billed twice for the same
// reading.
//
// Dedupe key is a hash of (topic, raw payload bytes) rather than the MQTT
// packet messageId: messageId is only unique within a single broker session
// and mqtt.js recycles it, so it can't reliably distinguish "same reading
// resent" from "different reading that happens to reuse an old id" across
// reconnects. Content hashing catches the actual duplicate regardless of
// session boundaries.
//
// Entries expire after MQTT_DEDUPE_TTL_MS so the map can't grow unbounded on
// a long-running bridge; a redelivery observed after the TTL window is
// treated as a new message (broker retries for an unacked QoS 1/2 message
// happen on the order of seconds, not minutes).
const MQTT_DEDUPE_TTL_MS = Number(process.env.MQTT_DEDUPE_TTL_MS ?? 60_000);
const recentMessageHashes = new Map<string, number>(); // hash -> expiresAt (ms)

function messageDedupeKey(topic: string, payload: Buffer): string {
  return crypto.createHash("sha1").update(topic).update(payload).digest("hex");
}

/**
 * Returns true (and records the message) if this exact (topic, payload) was
 * already processed within the TTL window; false if it's new.
 */
function isDuplicateMessage(topic: string, payload: Buffer): boolean {
  const now = Date.now();
  // Opportunistic cleanup — bounds map growth without a separate timer.
  for (const [key, expiresAt] of recentMessageHashes) {
    if (expiresAt <= now) recentMessageHashes.delete(key);
  }

  const key = messageDedupeKey(topic, payload);
  if (recentMessageHashes.has(key)) {
    return true;
  }
  recentMessageHashes.set(key, now + MQTT_DEDUPE_TTL_MS);
  return false;
}

async function processSourceUsage(topic: string, raw: unknown): Promise<boolean> {
  if (!raw || typeof raw !== "object" || !("energySource" in raw || "energySources" in raw || "readingId" in raw)) return false;
  const match = /^solargrid\/meters\/([^/]+)\/usage$/.exec(topic);
  const parsed = SourceUsageSchema.safeParse(raw);
  if (!match || !DeviceIdSchema.safeParse(match[1]).success || !parsed.success) {
    logger.warn({ topic }, "Invalid source-aware usage reading");
    return true;
  }
  const meterId = match[1];
  // Fail closed for new attribution data. Legacy payloads keep their existing path.
  const meter = await registeredMeter(meterId);
  if (!meter) return true;
  const reading = parsed.data;
  const energySources = reading.energySources ?? { solar: 0, grid: 0, battery: 0 };
  if (reading.energySource) energySources[reading.energySource] = reading.units;
  const event = await persistAndSubmitUsageEvent({ meterId, units: reading.units, cost: reading.cost,
    readingId: reading.readingId, energySources, sourceTopic: topic });
  if (!event) return true; // Buffered in memory by usageEvents until SQLite is writable.
  if (event.on_chain_tx_hash) void checkAndNotifyLowBalance(meterId);
  // Durable submission worker owns retries; never enqueue this reading again for batch billing.
  return true;
}

/** #1375: human-readable description of a schema validation failure for the DLQ. */
function describeSchemaErrors(fieldErrors: Record<string, string[] | undefined>, formErrors: string[] = []): string {
  const parts = Object.entries(fieldErrors)
    .filter(([, errs]) => errs && errs.length)
    .map(([field, errs]) => `${field}: ${errs!.join("; ")}`);
  return `Schema validation failed: ${[...formErrors, ...parts].join(" | ") || "invalid payload"}`;
}

/**
 * Full usage-payload pipeline. Unprocessable payloads (invalid JSON or schema
 * failures) are written to the MQTT dead-letter queue (#1375). With
 * `{ replay: true }` (DLQ retry) the duplicate check is skipped — the payload
 * was never processed — and a still-invalid payload throws
 * MqttPayloadRejectedError instead of being dead-lettered a second time.
 */
export async function processMqttMessage(topic: string, payload: Buffer, options: { replay?: boolean } = {}): Promise<void> {
  if (handleDiagnosticResultTopic(topic, payload)) return;

  const meterId = topic.split("/")[2];
  const rawStr = payload.toString();
  const reject = (error: string): void => {
    if (options.replay) throw new MqttPayloadRejectedError(error);
    recordDlqEntry({ topic, rawPayload: rawStr, error });
  };

  let raw: unknown;
  try {
    raw = JSON.parse(rawStr);
  } catch (err) {
    // Include the raw payload to aid debugging; do not rethrow so the bridge keeps running
    logger.error('Malformed MQTT payload, skipping', { topic, raw: rawStr, err });
    reject(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  if (await processSourceUsage(topic, raw)) return;
  if (!options.replay && isDuplicateMessage(topic, payload)) {
    logger.warn("Duplicate MQTT message ignored (already processed)", { topic });
    return;
  }
  // Merge meterId from the topic so the full { meterId, units, cost } triple is validated together
  const parsed = UsageUpdateSchema.safeParse(raw as object);
  if (!parsed.success) {
    const flat = parsed.error.flatten();
    logger.error("Invalid MQTT payload (schema validation failed)", {
      event: "mqtt_payload_invalid",
      topic,
      raw: rawStr,
      errors: flat.fieldErrors,
    });
    reject(describeSchemaErrors(flat.fieldErrors as Record<string, string[] | undefined>, flat.formErrors));
    return;
  }

  const { units, cost } = parsed.data;
  // #1377: a schema-valid usage payload confirms the meter is operational.
  noteRecoverySignal(meterId, "usage");

  if (isGridExportReading(raw as Record<string, unknown>, units)) {
    logger.info("Grid export received from IoT bridge", {
      event: "grid_export_received",
      meterId,
      units,
      cost,
    });
    await submitGridExport(meterId, units, cost, topic);
    return;
  }

  logger.info("Usage update received from IoT bridge", {
    meterId,
    units,
    cost,
  });

  // Issue #1069: run local edge inference / anomaly detection before cloud
  // submission. Edge failures must never block billing, so this is best-effort.
  await runEdgeInferenceSafely(meterId, { units, cost });

  const event = await persistAndSubmitUsageEvent({
    meterId,
    units,
    cost,
    sourceTopic: topic,
  });
  if (!event) return; // Buffered in memory by usageEvents until SQLite is writable.

  if (event.on_chain_tx_hash) {
    logger.info("Usage recorded on-chain", {
      meterId,
      eventId: event.id,
      txHash: event.on_chain_tx_hash,
    });
    // Check if balance is low after usage update
    void checkAndNotifyLowBalance(meterId);
  } else {
    logger.warn("Usage event queued for retry", {
      meterId,
      eventId: event.id,
    });
  }
}

/**
 * Issue #1069: invoke the edge runtime's local inference + anomaly detection
 * for a meter reading. Swallows all errors (including "edge runtime
 * unavailable") so the cloud billing path is never affected.
 */
async function runEdgeInferenceSafely(
  meterId: string,
  reading: { units: number; cost: number },
): Promise<void> {
  try {
    if (!isEdgeRuntimeAvailable()) return;
    await runEdgeInference(meterId, reading);
  } catch (err) {
    logger.warn("Edge inference failed, continuing with cloud processing", {
      meterId,
      err,
    });
  }
}

/**
 * Issue #1069: flush buffered edge results to the cloud after reconnect.
 * Best-effort — logs and swallows failures.
 */
function flushEdgeResultsSafely(): void {
  try {
    if (!isEdgeRuntimeAvailable()) return;
    void flushEdgeResults().catch((err) => {
      logger.warn("Edge result flush failed", { err });
    });
  } catch (err) {
    logger.warn("Edge result flush failed", { err });
  }
}

/**
 * Issue #1046: run one federated-learning round for a single meter. Training
 * happens entirely on the edge runtime; only the resulting model update
 * (weights/gradients + sample count) leaves the device — never raw readings.
 * Best-effort: any failure is logged and swallowed so billing is unaffected.
 */
async function runFederatedTrainingRound(meterId: string): Promise<void> {
  try {
    if (!isEdgeRuntimeAvailable()) return;
    const update = await trainLocalModel(meterId);
    if (!update) return;
    await submitFederatedUpdate(meterId, update);
    logger.info("Federated learning update submitted", {
      event: "fl_update_submitted",
      meterId,
      samples: update.sampleCount,
    });
  } catch (err) {
    logger.warn("Federated training round failed", { meterId, err });
  }
}

/**
 * Issue #1046: trigger a local training round for every meter currently
 * tracked by the bridge. Runs on FL_TRAIN_INTERVAL_MS.
 */
function runFederatedTrainingCycle(): void {
  const meterIds = new Set<string>();
  for (const reading of pending) meterIds.add(reading.meterId);
  if (meterIds.size === 0) return;
  for (const meterId of meterIds) {
    void runFederatedTrainingRound(meterId);
  }
}

/**
 * Issue #1046: handle a global-model distribution message from the
 * coordinator. Payload: { version, weights }. Applies the new model to the
 * edge runtime so subsequent local training starts from the global state.
 */
export function handleFederatedGlobalModelMessage(payload: Buffer): void {
  let raw: unknown;
  try {
    raw = JSON.parse(payload.toString());
  } catch (err) {
    logger.error("Malformed federated global-model payload (not JSON), skipping", { err });
    return;
  }
  const { version, weights } = (raw ?? {}) as { version?: unknown; weights?: unknown };
  if (typeof version !== "number" || !Array.isArray(weights)) {
    logger.error("Invalid federated global-model payload, skipping", {
      raw: payload.toString(),
    });
    return;
  }
  try {
    applyGlobalModel({ version, weights: weights as number[] });
    logger.info("Global federated model applied to edge runtime", { version });
  } catch (err) {
    logger.error("Failed to apply global federated model", { version, err });
  }
}

/**
 * Issue #1046: on (re)connect, pull the latest global model from the
 * coordinator so the meter trains from the current global state.
 */
async function syncGlobalModelSafely(): Promise<void> {
  try {
    if (!isEdgeRuntimeAvailable()) return;
    const model = await getLatestGlobalModel();
    if (!model) return;
    applyGlobalModel(model);
    logger.info("Synced latest global federated model", { version: model.version });
  } catch (err) {
    logger.warn("Global federated model sync failed", { err });
  }
}

export function startIoTBridge() {
  if (bridgeStarted) {
    logger.warn("IoT bridge already started, skipping duplicate initialization");
    return;
  }
  bridgeStarted = true;
  lastBridgeHeartbeatAt = Date.now();
  const heartbeat = () => { void RedisCache.set(BRIDGE_HEARTBEAT_KEY, Date.now(), BRIDGE_HEARTBEAT_TTL_SECONDS); };
  heartbeat();
  bridgeHeartbeatHandle = setInterval(heartbeat, BRIDGE_HEARTBEAT_INTERVAL_MS);
  bridgeHeartbeatHandle.unref?.();
  startMqttBridge();
  startContractEventListener();
  // Start the watchdog before its heartbeat source. If the event loop stalls,
  // the overdue watchdog observes the stale timestamp before the pulse refreshes it.
  bridgeWatchdogHandle = setInterval(() => checkBridgeHeartbeat(), BRIDGE_HEARTBEAT_INTERVAL_MS);
  bridgeHeartbeatHandle = setInterval(() => recordBridgeHeartbeat(), BRIDGE_HEARTBEAT_INTERVAL_MS);
  // Issue #1046: periodically train locally and publish model updates.
  flTrainIntervalHandle = setInterval(runFederatedTrainingCycle, FL_TRAIN_INTERVAL_MS);
}

/** Refresh the in-process heartbeat; the watchdog detects delayed event-loop ticks. */
export function recordBridgeHeartbeat(at = Date.now()): void {
  if (bridgeStarted) lastBridgeHeartbeatAt = at;
}

/** Check bridge process liveness and restart its MQTT client when stale. */
export function checkBridgeHeartbeat(now = Date.now()): boolean {
  if (!bridgeStarted || lastBridgeHeartbeatAt === null) return false;
  const ageMs = now - lastBridgeHeartbeatAt;
  if (ageMs <= HEARTBEAT_TIMEOUT_MS) return false;

  logger.error("IoT bridge heartbeat timed out; restarting MQTT bridge", {
    event: "iot_bridge_heartbeat_timeout",
    processId: process.pid,
    lastSeenAt: new Date(lastBridgeHeartbeatAt).toISOString(),
    ageMs,
    timeoutMs: HEARTBEAT_TIMEOUT_MS,
  });
  try {
    if (flushIntervalHandle !== null) {
      clearInterval(flushIntervalHandle);
      flushIntervalHandle = null;
    }
    mqttClient?.end(true);
    startMqttBridge();
    if (bridgeHeartbeatHandle === null) {
      bridgeHeartbeatHandle = setInterval(() => recordBridgeHeartbeat(), BRIDGE_HEARTBEAT_INTERVAL_MS);
    }
    return true;
  } catch (error) {
    // Do not let a healthy timer pulse mask a failed restart. The independent
    // watchdog will retry against the still-stale timestamp until recovery or
    // the configured retry limit is reached.
    if (bridgeHeartbeatHandle !== null) {
      clearInterval(bridgeHeartbeatHandle);
      bridgeHeartbeatHandle = null;
    }
    bridgeRestartFailures++;
    logger.error("IoT bridge restart attempt failed", {
      event: "iot_bridge_restart_failed",
      processId: process.pid,
      attempt: bridgeRestartFailures,
      maxRetries: MAX_RESTART_RETRIES,
      err: error,
    });
    if (bridgeRestartFailures >= MAX_RESTART_RETRIES) {
      mqttReconnectExhausted.set(1);
      logger.fatal("IoT bridge restart retries exhausted; exiting for supervisor recovery", {
        processId: process.pid,
        attempts: bridgeRestartFailures,
      });
      process.exit(1);
    }
    return false;
  }
}

function startMqttBridge() {
  mqttClient = mqtt.connect(BROKER, {
    reconnectPeriod: 1000,       // start at 1s
    connectTimeout: 10_000,
  });
  const client = mqttClient;

  const MAX_RECONNECT_ATTEMPTS = Number(process.env.MQTT_MAX_RECONNECT_ATTEMPTS ?? 10);
  let reconnectAttempts = 0;

  client.on('reconnect', () => {
    reconnectAttempts++;
    if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
      logger.error('Max MQTT reconnect attempts reached. IoT bridge stopped.', { maxAttempts: MAX_RECONNECT_ATTEMPTS });
      // #528: flip the Prometheus gauge so Grafana alerting can page on-call
      mqttReconnectExhausted.set(1);
      client.end(true, () => {
        // Exit the process so Docker's restart policy (restart: unless-stopped /
        // on-failure) can bring the service back cleanly rather than leaving it
        // in a permanently-broken, non-recovering state.
        logger.fatal('Exiting process after MQTT reconnect exhaustion — expecting Docker/supervisor restart');
        process.exit(1);
      });
      return;
    }
    const delay = Math.min(1000 * 2 ** reconnectAttempts, 30_000);
    client.options.reconnectPeriod = delay;
    logger.warn({ attempt: reconnectAttempts, nextDelayMs: delay }, 'MQTT reconnecting');
  });

  const flush = async () => {
    if (pending.length === 0) return;
    // Issue #731: resequence out-of-order MQTT arrivals before submission.
    const batch = orderBatch(pending.splice(0));
    logger.info(`Flushing batch of ${batch.length} meter update(s)`);

    // Process in fixed-size chunks so a large backlog (e.g. built up during
    // MQTT broker downtime) never produces a single oversized on-chain call
    // or keeps the entire backlog referenced in memory at once — each chunk
    // is submitted and released before the next one is sliced off.
    for (let offset = 0; offset < batch.length; offset += MAX_BATCH_SIZE) {
      const chunk = batch.slice(offset, offset + MAX_BATCH_SIZE);
      try {
        const hash = await adminInvoke("batch_update_usage", [
          encodeBatch(chunk),
        ]);
        logger.info(`Batch chunk recorded on-chain: ${hash}`, {
          chunkSize: chunk.length,
          offset,
          totalBatchSize: batch.length,
        });

        // Persist each reading locally with the on-chain tx hash for historical reporting
        try {
          insertSubmittedUsageEvents(
            chunk.map((b) => ({ meterId: b.meterId, units: b.units, cost: b.cost, sourceTopic: null })),
            hash,
          );
        } catch (err) {
          logger.error("Failed to persist batch usage events to local DB", { err });
        }
        // #1398: score the submitted hour per meter. Fire-and-forget, so scoring never delays submission.
        void scoreSubmittedMeters(chunk.map((b) => b.meterId)).catch((err) =>
          logger.warn("Anomaly scoring batch failed", { err: String(err) }));
        for (const reading of chunk) {
          contractQuery("get_meter_balance", [StellarSdk.nativeToScVal(reading.meterId, { type: "symbol" })])
            .then((value) => publishMeterBalanceUpdated({
              meterId: reading.meterId,
              balance: String(StellarSdk.scValToNative(value)),
              updatedAt: new Date().toISOString(),
            }))
            .catch((err) => logger.warn("Failed to publish meter balance update", { meterId: reading.meterId, err }));
        }
      } catch (err) {
        logger.error("Batch submission error", { err, offset, chunkSize: chunk.length });
      }
    }
  };

  mqttQueueFlush = flush;
  mqttQueueSize = () => pending.length;
  // Issue #601: submit near-zero-balance meters first within the batch.
  flushIntervalHandle = setInterval(flush, FLUSH_INTERVAL_MS);

  // Issue #1171: track topics we've already subscribed to so a reconnect
  // doesn't re-subscribe (and re-log) every topic. mqtt.js does not persist
  // subscriptions across a clean session, so we clear this on 'close' and
  // re-subscribe once on the next connect.
  const subscribedTopics = new Set<string>();
  const subscribeOnce = (topic: string, qos: 0 | 1 | 2, label: string) => {
    if (subscribedTopics.has(topic)) return;
    subscribedTopics.add(topic);
    client.subscribe(topic, { qos }, (err) => {
      if (err) {
        subscribedTopics.delete(topic);
        logger.error(`MQTT ${label} subscribe error`, { err });
      }
    });
  };

  client.on("close", () => {
    // Session is gone; subscriptions must be re-established on reconnect.
    subscribedTopics.clear();
  });

  client.on("connect", () => {
    reconnectAttempts = 0;
    bridgeRestartFailures = 0;
    recordBridgeHeartbeat();
    client.options.reconnectPeriod = 1000;
    // Issue #1171: log the connected message once per connection event.
    logger.info(`IoT bridge connected to ${BROKER}`);
    // Issue #1069: on (re)connect, sync any edge results buffered while the
    // meter/bridge was offline. Best-effort so a sync failure can't break
    // the MQTT session.
    flushEdgeResultsSafely();
    // Issue #1046: pull the latest global model before training resumes.
    void syncGlobalModelSafely();
    // Issue #731: subscribe at QoS 2 (exactly-once, ordered) for meter usage so
    // the broker guarantees delivery AND ordering for billing-critical data.
    subscribeOnce(TOPIC, 2, "usage");
    subscribeOnce(HEARTBEAT_TOPIC, 1, "heartbeat");
    subscribeOnce(DEVICE_TELEMETRY_TOPIC, 0, "device telemetry");
    subscribeOnce(FREQUENCY_TOPIC, 1, "frequency");
    subscribeOnce(LOCATION_TOPIC, 1, "location");
    subscribeOnce(DR_CURTAILMENT_TOPIC, 1, "DR curtailment");
    subscribeOnce(TAMPER_TOPIC, 2, "tamper");
    subscribeOnce(FIRMWARE_PROGRESS_TOPIC, 1, "firmware progress");
    // Issue #1047: (re)apply any active DR event on connect so curtailment
    // survives a bridge restart mid-event.
    void enforceActiveDrEvent().catch((err) => {
      logger.error("DR enforcement on connect failed", { err });
    });
  });

  client.on("message", async (topic, payload, packet) => {
    const segments = topic.split("/");
    const labelTopic = segments.slice(0, 2).join("/"); // e.g. "solargrid/meters"
    mqttMessages.inc({ topic: labelTopic });
    if (segments[3] === "heartbeat") {
      handleHeartbeatMessage(segments[2], payload);
      // #1377: confirmation signal for pending post-recovery smoke tests.
      noteRecoverySignal(segments[2], "heartbeat");
      return;
    }
    if (segments[3] === "tamper") {
      try {
        await processTamperEvent(segments[2], payload, topic);
      } catch (err) {
        logger.error("Tamper sensor message handling failed", { event: "meter_tamper_invalid", topic, err });
      }
      return;
    }
    if (segments[3] === "battery") {
      try {
        handleBatteryTelemetry(segments[2], payload);
      } catch (err) {
        logger.error("Battery telemetry handling failed", { topic, err });
      }
      return;
    }
    if (segments[3] === "firmware") {
      try {
        if (segments[4] === "progress") {
          handleFirmwareProgressMessage(segments[2], payload);
        } else {
          await handleFirmwareStatusMessage(segments[2], payload);
        }
      } catch (err) {
        logger.error("Firmware status handling failed", { topic, err });
      }
      return;
    }
    if (topic === FL_GLOBAL_MODEL_TOPIC) {
      handleFederatedGlobalModelMessage(payload);
      return;
    }
    if (handleDeviceTelemetryTopic(topic, payload)) return;
    if (handleGridServiceTelemetryTopic(topic, payload)) return;
    // #1295: per-meter MQTT rate limiting — drop flood traffic before any
    // usage processing, alert once per violating window, and auto-suspend
    // after 3 consecutive violating windows.
    if (/^solargrid\/meters\/[^/]+\/usage$/.test(topic)) {
      const limitedMeterId = meterIdFromInboundTopic(topic);
      if (limitedMeterId) {
        const rate = checkMeterMessage(limitedMeterId);
        if (rate.decision !== "allow") {
          if (rate.newViolationWindow) {
            try {
              client?.publish(
                `solargrid/meters/${limitedMeterId}/alerts`,
                JSON.stringify({
                  type: rate.justSuspended ? "mqtt_channel_suspended" : "mqtt_rate_limit_exceeded",
                  meterId: limitedMeterId,
                  limitPerMinute: rateLimitPerMeter(),
                  timestamp: Date.now(),
                }),
                { qos: 1 },
              );
            } catch {
              // best-effort alert; the drop is logged below
            }
            logger.warn("MQTT rate limit exceeded; dropping usage message", {
              meterId: limitedMeterId,
              suspended: rate.justSuspended,
              topic,
            });
          }
          return;
        }
      }
    }
    try {
      if (/\/(telemetry|ack)$/.test(topic)) {
        await processOperationalMessage(topic, payload, Boolean(packet?.retain));
        return;
      }
      const meterId = topic.split("/")[2];

      let raw: unknown;
      try {
        raw = JSON.parse(payload.toString());
      } catch (err) {
        logger.error("Invalid MQTT payload (not JSON)", { topic, err });
        recordDlqEntry({ topic, rawPayload: payload, error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }

      if (await processSourceUsage(topic, raw)) return;
      // Legacy wire-content TTL dedupe stays unchanged; enriched readings use durable IDs.
      if (isDuplicateMessage(topic, payload)) {
        logger.warn("Duplicate MQTT message ignored (already processed)", { topic });
        return;
      }
      const parsed = UsageUpdateSchema.safeParse(raw as object);
      if (!parsed.success) {
        const flat = parsed.error.flatten();
        logger.error("Invalid MQTT payload (schema validation failed)", {
          event: "mqtt_payload_invalid",
          topic,
          errors: flat.fieldErrors,
        });
        recordDlqEntry({
          topic,
          rawPayload: payload,
          error: describeSchemaErrors(flat.fieldErrors as Record<string, string[] | undefined>, flat.formErrors),
        });
        return;
      }
      const { units, cost, timestamp, sequence } = parsed.data;
      // #1377: a schema-valid usage payload confirms the meter is operational.
      noteRecoverySignal(meterId, "usage");

      // Issue #990: bidirectional meters report exports separately — route
      // them to record_grid_export instead of the import/usage path.
      if (isGridExportReading(raw as Record<string, unknown>, units)) {
        logger.info("Grid export received from IoT bridge", {
          event: "grid_export_received",
          meterId,
          units,
          cost,
          timestamp,
          sequence,
        });
        await submitGridExport(meterId, units, cost, topic);
        return;
      }

      logger.info("Usage update received from IoT bridge", {
        meterId,
        units,
        cost,
        timestamp,
        sequence,
      });

      // Issue #1069: run local edge inference / anomaly detection before cloud
      // submission. Best-effort — never blocks the billing path.
      await runEdgeInferenceSafely(meterId, { units, cost });

      // #1386: run submission under the meter's trace context so the Stellar
      // spans it starts join the same trace as the frontend request.
      const event = await withEnvelopeTrace(raw, () =>
        persistAndSubmitUsageEvent({
          meterId,
          units,
          cost,
          sourceTopic: topic,
        }),
      );

      if (!event) return; // Buffered in memory by usageEvents until SQLite is writable.

      if (event.on_chain_tx_hash) {
        logger.info("Usage recorded on-chain", {
          meterId,
          eventId: event.id,
          txHash: event.on_chain_tx_hash,
        });
        // Check if balance is low after usage update
        checkAndNotifyLowBalance(meterId).catch(err => {
          logger.error("Low balance check failed", { err });
        });
      } else {
        logger.warn("Usage event queued for retry", {
          meterId,
          eventId: event.id,
        });
      }
      // Issue #731: capture the source timestamp/sequence so queued readings
      // can be resequenced before the batch flush. Falls back to arrival time.
      const priority = await getPriority(meterId);
      pending.push({
        meterId,
        units,
        cost,
        priority,
        timestamp: timestamp ?? Math.floor(Date.now() / 1000),
        sequence,
      });
    } catch (err) {
      // Catch any unexpected errors from processing to ensure the bridge keeps running
      logger.error("Unhandled error in MQTT message handler", { topic, raw: payload.toString(), err });
    }
  });

  client.on("error", (err) => {
    logger.error({ err }, "MQTT error");
  });
}

// ── Contract event listener ───────────────────────────────────────────────────

// Track the latest ledger sequence we've processed to avoid re-processing events
const saved = getKV('last_ledger');
let lastProcessedLedger = saved ? Number(saved) : 0;

function startContractEventListener() {
  logger.info("Contract event listener started");
  if (contractEventIntervalHandle !== null) clearInterval(contractEventIntervalHandle);
  contractEventIntervalHandle = setInterval(pollContractEvents, EVENT_POLL_INTERVAL_MS);
  contractEventIntervalHandle.unref?.();
}

async function pollContractEvents() {
  try {
    const latestLedger = await server.getLatestLedger();
    const currentLedger = latestLedger.sequence;

    if (lastProcessedLedger === 0) {
      // On first run, start from current ledger — don't replay history
      lastProcessedLedger = currentLedger;
      setKV('last_ledger', String(currentLedger));
      return;
    }

    if (currentLedger <= lastProcessedLedger) return;

    // Cap replay to avoid excessive RPC calls after long downtime
    const startLedger = Math.max(lastProcessedLedger + 1, currentLedger - MAX_REPLAY_LEDGERS);
    if (startLedger > lastProcessedLedger + 1) {
      logger.warn({ skippedFrom: lastProcessedLedger + 1, resumeAt: startLedger }, 'Replay capped at MAX_REPLAY_LEDGERS');
    }

    logger.info({ from: startLedger, to: currentLedger }, 'Replaying events from ledger');

    const response = await server.getEvents({
      startLedger,
      filters: [
        {
          type: "contract",
          contractIds: [CONTRACT_ID],
        },
      ],
      limit: 100,
    });

    for (const event of response.events) {
      await handleContractEvent(event);
    }

    lastProcessedLedger = currentLedger;
    setKV('last_ledger', String(currentLedger));
  } catch (err) {
    logger.error("Contract event poll error", { err });
  }
}

export async function handleContractEvent(
  event: StellarSdk.SorobanRpc.Api.EventResponse,
) {
  try {
    const topics = event.topic;

    if (topics.length < 3) return;

    const ns = topics[0].sym()?.toString(); // namespace, e.g. "solargrid"
    const action = topics[1].sym()?.toString(); // action, e.g. "payment", "mtr_actv"
    const subject = topics[2].sym()?.toString() ?? topics[2].str()?.toString();

    if (!ns || !action) return;

    const eventKey = `${ns}:${action}`;

    switch (eventKey) {
      case "solargrid:payment": {
        // payment:received (Issue #1331): structured PaymentReceived payload
        // { meter_id, payer, token_address, amount, plan, new_expiry, memo }.
        // Legacy events used a positional tuple
        // (payer, token_address, amount, plan, memo) with no new_expiry;
        // both shapes are accepted so historical replay keeps working.
        const data = event.value;
        let amountXlm = 0;
        let planName = "Unknown";
        let newExpiry: string | null = null;

        if (data) {
          try {
            const native = StellarSdk.scValToNative(data) as any;
            const amountRaw = Array.isArray(native) ? native[2] : native?.amount;
            const planRaw = Array.isArray(native) ? native[3] : native?.plan;
            if (amountRaw !== undefined && amountRaw !== null) {
              amountXlm = Number(amountRaw) / 10_000_000;
            }
            if (planRaw) {
              if (typeof planRaw === "string") {
                planName = planRaw;
              } else if (typeof planRaw === "object") {
                planName = Object.keys(planRaw)[0] ?? "Unknown";
              }
            }
            if (!Array.isArray(native) && native?.new_expiry !== undefined) {
              newExpiry = String(native.new_expiry);
            }
          } catch (err) {
            logger.error("Failed to parse payment event data", { err });
          }
        }

        const meterId = subject;
        logger.info("payment contract event received", {
          meterId,
          amountXlm,
          plan: planName,
          newExpiry,
        });

        // Increment XLM payment volume with plan label
        paymentVolume.inc({ plan: planName }, amountXlm);

        contractEventsProcessed.inc({ topic: eventKey });
        await onPaymentReceived(meterId, amountXlm * 10_000_000);
        break;
      }

      case "solargrid:mtr_actv": {
        const meterId = subject;
        logger.info("meter_activated contract event", { meterId });
        contractEventsProcessed.inc({ topic: eventKey });
        await onMeterActivated(meterId);
        break;
      }

      case "solargrid:mtr_deact": {
        const meterId = subject;
        logger.info("meter_deactivated contract event", { meterId });
        contractEventsProcessed.inc({ topic: eventKey });
        await onMeterDeactivated(meterId);
        break;
      }

      case "solargrid:limit_hit": {
        const meterId = subject;
        logger.info("limit_hit contract event received", { meterId });
        contractEventsProcessed.inc({ topic: eventKey });
        await onDailyLimitHit(meterId);
        break;
      }

      case "solargrid:mtr_reg": {
        // meter:registered (Issue #1331): structured MeterRegistered payload
        // { meter_id, owner }; legacy events carried the bare owner address.
        const native = StellarSdk.scValToNative(event.value) as any;
        const owner = String(
          native && typeof native === "object" ? native.owner ?? "" : native,
        );
        const meterId = subject;
        logger.info("meter_registered contract event", { meterId, owner });
        contractEventsProcessed.inc({ topic: eventKey });
        mqttClient?.publish(
          "meters/new",
          JSON.stringify({ meterId, owner }),
          { qos: 1 },
          (err) => { if (err) logger.error({ meterId, err }, "Failed to publish meters/new"); },
        );
        break;
      }

      case "solargrid:mtr_xfer": {
        const newOwner = String(StellarSdk.scValToNative(event.value));
        const meterId = subject;
        logger.info("meter_ownership_transferred contract event", { meterId, newOwner });
        contractEventsProcessed.inc({ topic: eventKey });
        mqttClient?.publish(
          `meters/${meterId}/owner-changed`,
          JSON.stringify({ meterId, newOwner }),
          { qos: 1 },
          (err) => {
            if (err) logger.error({ meterId, err }, "Failed to publish owner-changed");
          },
        );
        break;
      }

      case "solargrid:frz_on": {
        logger.info("CONTRACT_FROZEN — freeze event received");
        contractEventsProcessed.inc({ topic: eventKey });
        mqttClient?.publish(
          "control/contract",
          JSON.stringify({ cmd: "FREEZE", timestamp: new Date().toISOString() }),
          { qos: 1 },
          (err) => { if (err) logger.error({ err }, "Failed to publish FREEZE command"); },
        );
        break;
      }

      case "solargrid:frz_off": {
        logger.info("CONTRACT_UNFROZEN — unfreeze event received");
        contractEventsProcessed.inc({ topic: eventKey });
        mqttClient?.publish(
          "control/contract",
          JSON.stringify({ cmd: "UNFREEZE", timestamp: new Date().toISOString() }),
          { qos: 1 },
          (err) => { if (err) logger.error({ err }, "Failed to publish UNFREEZE command"); },
        );
        break;
      }

      case "solargrid:rev_wdrl": {
        const [tokenAddress, amount] = StellarSdk.scValToNative(event.value) as [string, bigint];
        logger.info("revenue_withdrawal contract event", {
          provider: subject,
          tokenAddress,
          amount: amount.toString(),
        });
        contractEventsProcessed.inc({ topic: eventKey });
        break;
      }

      case "solargrid:adm_prop": {
        const proposed = String(StellarSdk.scValToNative(event.value));
        logger.info("admin_transfer_proposed contract event", { proposedAdmin: proposed });
        contractEventsProcessed.inc({ topic: eventKey });
        break;
      }

      case "solargrid:adm_acc": {
        const accepted = String(StellarSdk.scValToNative(event.value));
        logger.info("admin_transfer_accepted contract event", { newAdmin: accepted });
        contractEventsProcessed.inc({ topic: eventKey });
        break;
      }

      case "solargrid:lmt_set": {
        const [oldLimit, newLimit] = StellarSdk.scValToNative(event.value) as [bigint, bigint];
        logger.info("lmt_set contract event", {
          meterId: subject,
          oldLimit: Number(oldLimit),
          newLimit: Number(newLimit),
        });
        contractEventsProcessed.inc({ topic: eventKey });
        break;
      }

      case "solargrid:dr_start": {
        // Issue #1047: a DR event went live — dispatch automated curtailment
        // to every opted-in enrollment.
        logger.info("DR event started contract event", { drEventId: subject });
        contractEventsProcessed.inc({ topic: eventKey });
        await enforceActiveDrEvent();
        break;
      }

      case "solargrid:dr_end": {
        // Issue #1047: DR event ended — release curtailment so meters resume
        // normal load.
        logger.info("DR event ended contract event", { drEventId: subject });
        contractEventsProcessed.inc({ topic: eventKey });
        for (const enrollment of listDrEnrollments()) {
          if (!enrollment.optedIn) continue;
          mqttClient?.publish(
            `solargrid/meters/${enrollment.meterId}/control`,
            JSON.stringify({
              cmd: "RESTORE",
              eventId: subject,
              source: "dr_automation",
              timestamp: new Date().toISOString(),
            }),
            { qos: 1 },
            (err) => {
              if (err) logger.error({ meterId: enrollment.meterId, err }, "Failed to publish RESTORE command");
            },
          );
        }
        break;
      }

      case "solargrid:usg_upd": {
        // usage:updated (Issue #1331): structured UsageUpdated payload
        // { meter_id, units_consumed, cost, remaining_balance }; legacy
        // events used a positional (units, cost) tuple.
        const native = StellarSdk.scValToNative(event.value) as any;
        const unitsConsumed = Array.isArray(native) ? native[0] : native?.units_consumed;
        const cost = Array.isArray(native) ? native[1] : native?.cost;
        const remainingBalance = Array.isArray(native) ? null : native?.remaining_balance;
        logger.info("usage_updated contract event", {
          meterId: subject,
          unitsConsumed: unitsConsumed !== undefined ? String(unitsConsumed) : null,
          cost: cost !== undefined ? String(cost) : null,
          remainingBalance:
            remainingBalance !== undefined && remainingBalance !== null
              ? String(remainingBalance)
              : null,
        });
        contractEventsProcessed.inc({ topic: eventKey });
        break;
      }

      case "solargrid:mtr_migr": {
        // meter:migrated (Issue #1331): structured MeterMigrated payload
        // { meter_id, from_version, to_version }.
        const native = StellarSdk.scValToNative(event.value) as any;
        logger.info("meter_migrated contract event", {
          meterId: subject,
          fromVersion: native?.from_version !== undefined ? Number(native.from_version) : null,
          toVersion: native?.to_version !== undefined ? Number(native.to_version) : null,
        });
        contractEventsProcessed.inc({ topic: eventKey });
        break;
      }

      default:
        break;
    }
  } catch (err) {
    logger.error("Error handling contract event", { err });
  }
}

// ── Event handlers ────────────────────────────────────────────────────────────

async function onPaymentReceived(meterId: string, amountStroops: number) {
  // Placeholder: notify downstream services, update a cache, send a push
  // notification, etc.
  logger.info("Payment received handler", {
    meterId,
    amountXlm: amountStroops / 10_000_000,
  });
}

async function onMeterActivated(meterId: string) {
  const topic = `solargrid/meters/${meterId}/control`;
  const command = 'ON';
  logger.info({
    event: 'relay_command',
    meterId,
    command,
    topic,
    ts: new Date().toISOString(),
  }, 'Sending ON signal to meter relay');
  activeMeters.set({ meter_id: meterId }, 1);
  mqttClient?.publish(
    topic,
    JSON.stringify({ cmd: command, timestamp: new Date().toISOString() }),
    { qos: 1 },
    (err) => { if (err) logger.error({ meterId, err }, 'Failed to publish ON command'); },
  );
}

async function onMeterDeactivated(meterId: string) {
  const topic = `solargrid/meters/${meterId}/control`;
  const command = 'OFF';
  logger.warn({
    event: 'relay_command',
    meterId,
    command,
    topic,
    ts: new Date().toISOString(),
  }, 'Sending OFF signal to meter relay');
  activeMeters.set({ meter_id: meterId }, 0);
  mqttClient?.publish(
    topic,
    JSON.stringify({ cmd: command, timestamp: new Date().toISOString() }),
    { qos: 1 },
    (err) => { if (err) logger.error({ meterId, err }, 'Failed to publish OFF command'); },
  );
}

/**
 * Handles the contract's limit_hit event — fired once day_spent reaches
 * daily_limit (100% of the cap). Distinct from limitWatcher's 80%-of-cap
 * warning (closes #758): always alerts (MQTT + registered webhooks), and
 * only turns the meter relay off when the meter's auto_deactivate flag is
 * true — a meter in "warn only" mode (auto_deactivate: false) keeps running.
 */
async function onDailyLimitHit(meterId: string) {
  let autoDeactivate = true;
  try {
    const result = await contractQuery("get_meter", [
      StellarSdk.nativeToScVal(meterId, { type: "symbol" }),
    ]);
    const meter = StellarSdk.scValToNative(result) as {
      auto_deactivate?: boolean;
      [key: string]: unknown;
    };
    if (typeof meter.auto_deactivate === "boolean") {
      autoDeactivate = meter.auto_deactivate;
    }
  } catch (err) {
    logger.error("Failed to read meter while handling daily-limit alert", { meterId, err });
  }

  logger.warn(
    { event: "daily_limit_hit", meterId, autoDeactivate },
    "Daily usage cap reached (100%)",
  );

  mqttClient?.publish(
    `meters/${meterId}/warnings`,
    JSON.stringify({ type: "DAILY_LIMIT_REACHED", ratio: 1, meterId, autoDeactivate }),
    { qos: 1 },
    (err) => { if (err) logger.error({ meterId, err }, "Failed to publish DAILY_LIMIT_REACHED warning"); },
  );

  const urls = getWebhookUrls();
  if (urls.size > 0) {
    const body = JSON.stringify({
      event: "daily_limit_reached",
      meter_id: meterId,
      auto_deactivate: autoDeactivate,
      timestamp: new Date().toISOString(),
    });
    await Promise.all([...urls].map((url) => fireWebhook(url, body)));
  }

  if (autoDeactivate) {
    await onMeterDeactivated(meterId);
  }
}
