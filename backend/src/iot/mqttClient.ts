import crypto from 'node:crypto';
import mqtt, { IClientPublishOptions, MqttClient } from 'mqtt';
import { logger } from '../lib/logger.js';
import { checkMeterMessage, meterIdFromInboundTopic, rateLimitPerMeter } from '../lib/mqttRateLimit.js';

const BROKER = process.env.MQTT_BROKER ?? 'mqtt://localhost:1883';

let client: MqttClient | null = null;

const BRIDGE_STATUS_TOPIC = 'solargrid/bridge/status';
export const MQTT_HEALTHCHECK_TOPIC = 'solargrid/system/healthcheck';

// Exponential backoff configuration for reconnection (#693, #1302)
export const INITIAL_RECONNECT_DELAY = 1000; // 1 second
export const MAX_RECONNECT_DELAY = 60_000; // 60 seconds
const BACKOFF_MULTIPLIER = 2;

export const DEFAULT_MQTT_BUFFER_MAX = 1000;
export const DEFAULT_HEALTHCHECK_INTERVAL_MS = 30_000;
export const DEFAULT_HEALTHCHECK_TIMEOUT_MS = 5_000;

export interface MqttRecoveryConfig {
  bufferMax?: number;
  healthcheckIntervalMs?: number;
  healthcheckTimeoutMs?: number;
  clientFactory?: (brokerUrl: string, options: mqtt.IClientOptions) => MqttClient;
}

export interface BufferedMqttPayload {
  topic: string;
  payload: string | Buffer;
  options?: IClientPublishOptions;
  queuedAt: number;
}

export interface PublishWithBufferResult {
  published: boolean;
  buffered: boolean;
  bufferedCount: number;
  droppedPayloads: number;
}

export interface MqttBrokerHealth {
  status: 'up' | 'degraded' | 'down';
  connected: boolean;
  responsive: boolean;
  broker: string;
  healthcheckTopic: string;
  lastPingAt: string | null;
  lastPongAt: string | null;
  lastPingLatencyMs: number | null;
  lastProbeTimeoutAt: string | null;
  consecutiveProbeTimeouts: number;
  reconnectAttempts: number;
  nextReconnectDelayMs: number | null;
  bufferedPayloads: number;
  bufferMax: number;
  droppedPayloads: number;
  replayedPayloads: number;
}

let recoveryConfig: MqttRecoveryConfig = {};

let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let nextReconnectDelayMs: number | null = null;

// Issue #1069: edge computing runtime needs to know when connectivity
// returns so it can flush buffered inference results to the cloud.
let connected = false;
const reconnectCallbacks: Array<() => void> = [];

// Issue #1302: broker PING/PONG health probe and bounded offline publish buffer.
let brokerResponsive = false;
let lastPingAt: number | null = null;
let lastPongAt: number | null = null;
let lastPingLatencyMs: number | null = null;
let lastProbeTimeoutAt: number | null = null;
let consecutiveProbeTimeouts = 0;

let probeIntervalTimer: ReturnType<typeof setInterval> | null = null;
let activeProbe: {
  probeId: string;
  sentAt: number;
  timeoutTimer: ReturnType<typeof setTimeout>;
} | null = null;

const offlineBuffer: BufferedMqttPayload[] = [];
let droppedPayloads = 0;
let replayedPayloads = 0;

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function getMqttBufferMax(): number {
  if (
    typeof recoveryConfig.bufferMax === 'number' &&
    Number.isFinite(recoveryConfig.bufferMax) &&
    recoveryConfig.bufferMax > 0
  ) {
    return Math.floor(recoveryConfig.bufferMax);
  }
  return parsePositiveIntEnv(process.env.MQTT_BUFFER_MAX, DEFAULT_MQTT_BUFFER_MAX);
}

export function getHealthcheckIntervalMs(): number {
  if (
    typeof recoveryConfig.healthcheckIntervalMs === 'number' &&
    Number.isFinite(recoveryConfig.healthcheckIntervalMs) &&
    recoveryConfig.healthcheckIntervalMs > 0
  ) {
    return Math.floor(recoveryConfig.healthcheckIntervalMs);
  }
  return parsePositiveIntEnv(
    process.env.MQTT_HEALTHCHECK_INTERVAL_MS,
    DEFAULT_HEALTHCHECK_INTERVAL_MS,
  );
}

export function getHealthcheckTimeoutMs(): number {
  if (
    typeof recoveryConfig.healthcheckTimeoutMs === 'number' &&
    Number.isFinite(recoveryConfig.healthcheckTimeoutMs) &&
    recoveryConfig.healthcheckTimeoutMs > 0
  ) {
    return Math.floor(recoveryConfig.healthcheckTimeoutMs);
  }
  return parsePositiveIntEnv(
    process.env.MQTT_HEALTHCHECK_TIMEOUT_MS,
    DEFAULT_HEALTHCHECK_TIMEOUT_MS,
  );
}

/**
 * Configure broker recovery settings (or inject a custom MQTT client factory
 * for deterministic unit/integration testing).
 */
export function configureMqttRecovery(config: MqttRecoveryConfig): void {
  recoveryConfig = { ...recoveryConfig, ...config };
}

/**
 * Pure exponential backoff calculation (1 s, 2 s, 4 s, 8 s, 16 s, 32 s, 60 s cap).
 */
export function computeReconnectDelay(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(
    INITIAL_RECONNECT_DELAY * Math.pow(BACKOFF_MULTIPLIER, safeAttempt),
    MAX_RECONNECT_DELAY,
  );
}

function clearActiveProbe(): void {
  if (activeProbe) {
    clearTimeout(activeProbe.timeoutTimer);
    activeProbe = null;
  }
}

export function stopBrokerHealthProbe(): void {
  if (probeIntervalTimer) {
    clearInterval(probeIntervalTimer);
    probeIntervalTimer = null;
  }
  clearActiveProbe();
}

function clearReconnectTimer(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  nextReconnectDelayMs = null;
}

function enqueueOfflinePayload(
  topic: string,
  payload: string | Buffer,
  options?: IClientPublishOptions,
): PublishWithBufferResult {
  const maxSize = getMqttBufferMax();
  while (offlineBuffer.length >= maxSize) {
    offlineBuffer.shift();
    droppedPayloads += 1;
  }
  offlineBuffer.push({
    topic,
    payload,
    options,
    queuedAt: Date.now(),
  });
  return {
    published: false,
    buffered: true,
    bufferedCount: offlineBuffer.length,
    droppedPayloads,
  };
}

/**
 * Publish a payload to MQTT when the broker is healthy, or buffer up to
 * `MQTT_BUFFER_MAX` payloads while reconnecting so they can be replayed in
 * FIFO order once connectivity is restored (#1302).
 */
export function publishWithBuffer(
  topic: string,
  payload: string | Buffer,
  options?: IClientPublishOptions,
  callback?: (err?: Error) => void,
): PublishWithBufferResult {
  if (!client || !connected || !brokerResponsive) {
    const result = enqueueOfflinePayload(topic, payload, options);
    logger.debug('Buffered MQTT payload while broker unavailable', {
      topic,
      bufferedCount: result.bufferedCount,
      bufferMax: getMqttBufferMax(),
      droppedPayloads: result.droppedPayloads,
    });
    callback?.();
    return result;
  }

  const activeClient = client;
  activeClient.publish(topic, payload, options ?? {}, (err) => {
    if (err) {
      logger.warn('MQTT publish failed; buffering payload for replay on reconnect', {
        topic,
        err,
      });
      enqueueOfflinePayload(topic, payload, options);
    }
    callback?.(err);
  });

  return {
    published: true,
    buffered: false,
    bufferedCount: offlineBuffer.length,
    droppedPayloads,
  };
}

/**
 * Return a shallow snapshot of currently buffered payloads awaiting replay.
 */
export function getBufferedPayloads(): BufferedMqttPayload[] {
  return offlineBuffer.map((entry) => ({ ...entry }));
}

/**
 * Replay all buffered payloads in FIFO order on reconnection.
 * Returns the number of payloads dispatched for replay.
 */
export function replayBufferedPayloads(): number {
  if (!client || !connected || offlineBuffer.length === 0) {
    return 0;
  }
  const activeClient = client;
  const batch = offlineBuffer.splice(0, offlineBuffer.length);
  let replayed = 0;

  for (const entry of batch) {
    replayed += 1;
    replayedPayloads += 1;
    activeClient.publish(entry.topic, entry.payload, entry.options ?? {}, (err) => {
      if (err) {
        logger.warn('Failed to replay buffered MQTT payload; re-queuing', {
          topic: entry.topic,
          err,
        });
        replayedPayloads = Math.max(0, replayedPayloads - 1);
        enqueueOfflinePayload(entry.topic, entry.payload, entry.options);
      }
    });
  }

  logger.info('Replayed buffered MQTT payloads after reconnect', { count: replayed });
  return replayed;
}

function scheduleReconnectWithBackoff(reason: 'close' | 'healthcheck_timeout'): void {
  if (reconnectTimer) {
    return;
  }
  const delay = getReconnectDelay();
  nextReconnectDelayMs = delay;
  logger.info('Scheduling MQTT reconnect attempt', {
    reason,
    attempt: reconnectAttempts,
    delayMs: delay,
  });
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    nextReconnectDelayMs = null;
    logger.info('Attempting to reconnect to MQTT broker', {
      broker: BROKER,
      reason,
      attempt: reconnectAttempts,
    });
    client?.reconnect();
  }, delay);
  if (typeof reconnectTimer.unref === 'function') {
    reconnectTimer.unref();
  }
}

/**
 * Send a single PING probe on `solargrid/system/healthcheck` and arm a timeout
 * that marks the broker unresponsive and schedules exponential backoff
 * reconnection if no matching PONG arrives (#1302).
 */
export function runBrokerHealthProbe(): boolean {
  if (!client || !connected) {
    return false;
  }
  if (activeProbe) {
    return false;
  }

  const probeId = crypto.randomUUID();
  const sentAt = Date.now();
  const timeoutMs = getHealthcheckTimeoutMs();
  lastPingAt = sentAt;

  const timeoutTimer = setTimeout(() => {
    if (!activeProbe || activeProbe.probeId !== probeId) {
      return;
    }
    activeProbe = null;
    consecutiveProbeTimeouts += 1;
    lastProbeTimeoutAt = Date.now();
    brokerResponsive = false;
    connected = false;

    logger.warn('MQTT broker healthcheck PING/PONG timed out; initiating reconnect', {
      topic: MQTT_HEALTHCHECK_TOPIC,
      probeId,
      timeoutMs,
      consecutiveProbeTimeouts,
    });

    stopBrokerHealthProbe();
    scheduleReconnectWithBackoff('healthcheck_timeout');
  }, timeoutMs);

  if (typeof timeoutTimer.unref === 'function') {
    timeoutTimer.unref();
  }

  activeProbe = { probeId, sentAt, timeoutTimer };

  client.publish(
    MQTT_HEALTHCHECK_TOPIC,
    JSON.stringify({ type: 'PING', probeId, sentAt }),
    { qos: 1 },
    (err) => {
      if (err) {
        logger.warn('Failed to publish MQTT healthcheck PING', { probeId, err });
      }
    },
  );

  return true;
}

export function startBrokerHealthProbe(): void {
  if (probeIntervalTimer) {
    return;
  }
  const intervalMs = getHealthcheckIntervalMs();
  probeIntervalTimer = setInterval(() => {
    runBrokerHealthProbe();
  }, intervalMs);
  if (typeof probeIntervalTimer.unref === 'function') {
    probeIntervalTimer.unref();
  }
}

function handleHealthcheckMessage(payload: Buffer): void {
  try {
    const msg = JSON.parse(payload.toString()) as {
      type?: unknown;
      probeId?: unknown;
      sentAt?: unknown;
    };
    const msgType = typeof msg?.type === 'string' ? msg.type.toUpperCase() : '';
    const probeId = typeof msg?.probeId === 'string' ? msg.probeId : null;
    if (!activeProbe || !probeId || probeId !== activeProbe.probeId) {
      return;
    }
    // Accept either an explicit PONG response or the broker's own pub/sub
    // loop-back echo of our PING on `solargrid/system/healthcheck`.
    if (msgType !== 'PONG' && msgType !== 'PING') {
      return;
    }
    const now = Date.now();
    lastPongAt = now;
    lastPingLatencyMs = Math.max(0, now - activeProbe.sentAt);
    consecutiveProbeTimeouts = 0;
    brokerResponsive = true;
    clearActiveProbe();
  } catch (err) {
    logger.warn('Failed to parse MQTT healthcheck payload', {
      topic: MQTT_HEALTHCHECK_TOPIC,
      err,
    });
  }
}

/**
 * Return current MQTT broker health for `GET /health` and diagnostics (#1302).
 */
export function getMqttBrokerHealth(): MqttBrokerHealth {
  let status: 'up' | 'degraded' | 'down';
  if (connected && brokerResponsive && consecutiveProbeTimeouts === 0) {
    status = 'up';
  } else if (
    consecutiveProbeTimeouts >= 2 ||
    (!connected && (reconnectAttempts > 0 || consecutiveProbeTimeouts > 0))
  ) {
    status = 'down';
  } else {
    status = 'degraded';
  }

  return {
    status,
    connected,
    responsive: brokerResponsive,
    broker: BROKER,
    healthcheckTopic: MQTT_HEALTHCHECK_TOPIC,
    lastPingAt: lastPingAt !== null ? new Date(lastPingAt).toISOString() : null,
    lastPongAt: lastPongAt !== null ? new Date(lastPongAt).toISOString() : null,
    lastPingLatencyMs,
    lastProbeTimeoutAt:
      lastProbeTimeoutAt !== null ? new Date(lastProbeTimeoutAt).toISOString() : null,
    consecutiveProbeTimeouts,
    reconnectAttempts,
    nextReconnectDelayMs,
    bufferedPayloads: offlineBuffer.length,
    bufferMax: getMqttBufferMax(),
    droppedPayloads,
    replayedPayloads,
  };
}

/**
 * Reset all MQTT client & recovery state (intended for tests).
 */
export function resetMqttClientForTests(): void {
  stopBrokerHealthProbe();
  clearReconnectTimer();
  client = null;
  connected = false;
  brokerResponsive = false;
  reconnectAttempts = 0;
  lastPingAt = null;
  lastPongAt = null;
  lastPingLatencyMs = null;
  lastProbeTimeoutAt = null;
  consecutiveProbeTimeouts = 0;
  offlineBuffer.length = 0;
  droppedPayloads = 0;
  replayedPayloads = 0;
  subscribedTopics.clear();
  reconnectCallbacks.length = 0;
  recoveryConfig = {};
}

// Issue #1171: track topics we have already subscribed to so reconnects do
// not re-subscribe (and re-log) for every topic on every connection event.
const subscribedTopics = new Set<string>();

function subscribeOnce(topic: string, qos: 0 | 1 | 2 = 1): void {
  if (subscribedTopics.has(topic)) return;
  client?.subscribe(topic, { qos }, (err) => {
    if (err) {
      logger.error('Failed to subscribe to MQTT topic', { topic, err });
    } else {
      subscribedTopics.add(topic);
    }
  });
}

// Issue #1041: island mode detection. Grid telemetry (frequency/voltage) is
// published by the bridge/grid sensors on a dedicated topic. We track the
// latest sample and expose callbacks so gridResilience.ts can decide when the
// micro-grid must switch to island mode or resync with the main grid.
export interface GridTelemetry {
  frequencyHz?: number;
  voltageV?: number;
  timestamp: number;
}

const GRID_TELEMETRY_TOPIC = 'solargrid/grid/telemetry';

let lastGridTelemetry: GridTelemetry | null = null;
const gridTelemetryCallbacks: Array<(telemetry: GridTelemetry) => void> = [];

/**
 * Register a callback invoked whenever a grid telemetry sample arrives.
 * Returns an unsubscribe function.
 */
export function onGridTelemetry(callback: (telemetry: GridTelemetry) => void): () => void {
  gridTelemetryCallbacks.push(callback);
  return () => {
    const idx = gridTelemetryCallbacks.indexOf(callback);
    if (idx !== -1) gridTelemetryCallbacks.splice(idx, 1);
  };
}

/**
 * Return the most recent grid telemetry sample, or null if none received.
 */
export function getLastGridTelemetry(): GridTelemetry | null {
  return lastGridTelemetry;
}

/**
 * Publish an island mode status update so meters and the bridge can react.
 * Topic: solargrid/grid/island-status
 */
export function publishIslandStatus(status: {
  islanded: boolean;
  reason?: string;
  timestamp?: number;
}): void {
  getMqttClient();
  const payload = JSON.stringify({
    islanded: status.islanded,
    reason: status.reason,
    timestamp: status.timestamp ?? Date.now(),
  });
  publishWithBuffer('solargrid/grid/island-status', payload, { qos: 1, retain: true }, (err) => {
    if (err) {
      logger.error('Failed to publish island status', { err });
    } else {
      logger.info('Published island status', { islanded: status.islanded });
    }
  });
}

// Issue #1042: cybersecurity threat detection hooks. The MQTT client forwards
// inbound messages and connection events to registered threat detectors so the
// security module can run anomaly/IDS analysis without coupling to mqtt here.
export interface MqttThreatEvent {
  kind: 'message' | 'connect' | 'error' | 'close';
  topic?: string;
  payloadSize?: number;
  remoteAddress?: string;
  timestamp: number;
}

const threatCallbacks: Array<(event: MqttThreatEvent) => void> = [];

/**
 * Register a callback invoked for every MQTT event relevant to threat
 * detection. Returns an unsubscribe function.
 */
export function onMqttThreatEvent(callback: (event: MqttThreatEvent) => void): () => void {
  threatCallbacks.push(callback);
  return () => {
    const idx = threatCallbacks.indexOf(callback);
    if (idx !== -1) threatCallbacks.splice(idx, 1);
  };
}

function emitThreatEvent(event: MqttThreatEvent): void {
  for (const cb of threatCallbacks) {
    try {
      cb(event);
    } catch (err) {
      logger.error('MQTT threat event callback failed', { err });
    }
  }
}

/**
 * Returns true when the MQTT client is currently connected to the broker.
 */
export function isMqttConnected(): boolean {
  return connected;
}

/**
 * Register a callback invoked whenever the MQTT client (re)connects to the
 * broker. Used by the edge runtime to flush its offline buffer.
 * Returns an unsubscribe function.
 */
export function onMqttReconnect(callback: () => void): () => void {
  reconnectCallbacks.push(callback);
  return () => {
    const idx = reconnectCallbacks.indexOf(callback);
    if (idx !== -1) reconnectCallbacks.splice(idx, 1);
  };
}

/**
 * Publish edge inference results for a meter to its dedicated topic.
 * Topic: solargrid/meters/{id}/edge-results
 */
export function publishEdgeResults(meterId: string, results: unknown): void {
  const topic = `solargrid/meters/${meterId}/edge-results`;
  getMqttClient();
  publishWithBuffer(topic, JSON.stringify(results), { qos: 1 }, (err) => {
    if (err) {
      logger.error('Failed to publish edge results', { meterId, err });
    } else {
      logger.debug('Published edge results', { meterId, topic });
    }
  });
}

function getReconnectDelay(): number {
  const delay = computeReconnectDelay(reconnectAttempts);
  reconnectAttempts++;
  return delay;
}

function resetReconnectAttempts(): void {
  reconnectAttempts = 0;
}

// Issue #853: track the last time each meter reported so offline detection
// can flag meters that have gone silent due to connectivity issues.
const lastSeenByMeter = new Map<string, number>();

// Issue #990: bidirectional meters report both grid import and grid export
// readings. Normalise the direction so the bridge can distinguish the two
// without misclassifying export readings as imports (or vice versa).
export type MeterReadingDirection = 'import' | 'export';

/**
 * Determine the direction of a meter reading from an inbound MQTT payload.
 * Supports an explicit `direction` field as well as an `export` boolean
 * flag. Anything that is not clearly an export is treated as an import,
 * which preserves the existing behaviour for unidirectional meters.
 */
export function getReadingDirection(data: unknown): MeterReadingDirection {
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const direction = record.direction;
    if (typeof direction === 'string' && direction.toLowerCase() === 'export') {
      return 'export';
    }
    if (record.export === true || record.export === 'true') {
      return 'export';
    }
  }
  return 'import';
}

/**
 * Record that a meter has just reported. Called on every inbound MQTT
 * message so `last_seen` stays current for offline detection.
 */
export function recordMeterLastSeen(meterId: string, timestamp: number = Date.now()): void {
  lastSeenByMeter.set(meterId, timestamp);
}

/**
 * Return the last-seen timestamp for a meter, or undefined if it has
 * never reported.
 */
export function getMeterLastSeen(meterId: string): number | undefined {
  return lastSeenByMeter.get(meterId);
}

/**
 * List meters whose last-seen timestamp is older than the given threshold.
 * Meters that have never reported are treated as offline.
 */
export function getOfflineMeters(thresholdMs: number = 60 * 60 * 1000): string[] {
  const cutoff = Date.now() - thresholdMs;
  const offline: string[] = [];
  for (const [meterId, lastSeen] of lastSeenByMeter) {
    if (lastSeen < cutoff) offline.push(meterId);
  }
  return offline;
}

export function getMqttClient(): MqttClient {
  if (!client) {
    const connectFn = recoveryConfig.clientFactory ?? mqtt.connect;
    client = connectFn(BROKER, {
      reconnectPeriod: 0, // Disable automatic reconnection to implement custom backoff
      // Issue #600: last-will-and-testament — the broker publishes this on
      // our behalf if we disconnect uncleanly (crash, network loss) without
      // sending an explicit DISCONNECT, so subscribers can detect the
      // bridge went offline instead of just seeing silence.
      will: {
        topic: BRIDGE_STATUS_TOPIC,
        payload: JSON.stringify({ status: 'offline' }),
        qos: 1,
        retain: true,
      },
    });

    client.on('connect', () => {
      resetReconnectAttempts();
      clearReconnectTimer();
      connected = true;
      brokerResponsive = true;
      consecutiveProbeTimeouts = 0;
      // Issue #1171: log a single connected entry per connection event.
      logger.info('MQTT client connected to broker', { broker: BROKER });
      // Issue #1041: subscribe to grid telemetry so island mode detection can
      // observe frequency/voltage and detect main grid disconnection.
      // Issue #1171: subscription is idempotent across reconnects.
      subscribeOnce(GRID_TELEMETRY_TOPIC, 1);
      // Issue #1302: subscribe to healthcheck topic and start periodic PING/PONG probe.
      subscribeOnce(MQTT_HEALTHCHECK_TOPIC, 1);
      startBrokerHealthProbe();
      // Issue #1042: notify threat detection of the new connection.
      emitThreatEvent({ kind: 'connect', timestamp: Date.now() });
      client?.publish(
        BRIDGE_STATUS_TOPIC,
        JSON.stringify({ status: 'online', timestamp: Date.now() }),
        { qos: 1, retain: true },
      );
      // Issue #1302: replay payloads buffered while disconnected/reconnecting.
      replayBufferedPayloads();
      // Issue #1069: notify edge runtime so it can flush offline buffer.
      for (const cb of reconnectCallbacks) {
        try {
          cb();
        } catch (err) {
          logger.error('MQTT reconnect callback failed', { err });
        }
      }
    });

    // Issue #853: update last_seen on every inbound MQTT message so offline
    // detection has an up-to-date view of meter connectivity.
    // Issue #990: bidirectional meters publish both import and export
    // readings; both must still refresh last_seen and be tagged with their
    // direction so the bridge can route export readings to credit tracking.
    client.on('message', (topic, payload) => {
      // Issue #1302: handle broker healthcheck PING/PONG probes before meter pipelines.
      if (topic === MQTT_HEALTHCHECK_TOPIC) {
        handleHealthcheckMessage(payload);
        return;
      }
      // Issue #1310: per-meter rate limit. Drop floods before any other work and
      // alert on the meter's alerts topic once per violating window.
      const limitedMeterId = meterIdFromInboundTopic(topic);
      if (limitedMeterId) {
        const rate = checkMeterMessage(limitedMeterId);
        if (rate.decision !== 'allow') {
          if (rate.newViolationWindow) {
            client?.publish(
              `solargrid/meters/${limitedMeterId}/alerts`,
              JSON.stringify({
                type: rate.justSuspended ? 'mqtt_channel_suspended' : 'mqtt_rate_limit_exceeded',
                meterId: limitedMeterId,
                limitPerMinute: rateLimitPerMeter(),
                timestamp: Date.now(),
              }),
              { qos: 1 },
            );
            logger.warn('MQTT rate limit exceeded; dropping messages', {
              meterId: limitedMeterId,
              suspended: rate.justSuspended,
            });
          }
          return;
        }
      }
      // Issue #1042: forward inbound messages to threat detection.
      emitThreatEvent({
        kind: 'message',
        topic,
        payloadSize: payload.length,
        timestamp: Date.now(),
      });
      // Issue #1041: capture grid telemetry for island mode detection.
      if (topic === GRID_TELEMETRY_TOPIC) {
        try {
          const telemetry = JSON.parse(payload.toString());
          const sample: GridTelemetry = {
            frequencyHz:
              typeof telemetry?.frequencyHz === 'number'
                ? telemetry.frequencyHz
                : typeof telemetry?.frequency === 'number'
                  ? telemetry.frequency
                  : undefined,
            voltageV:
              typeof telemetry?.voltageV === 'number'
                ? telemetry.voltageV
                : typeof telemetry?.voltage === 'number'
                  ? telemetry.voltage
                  : undefined,
            timestamp: typeof telemetry?.timestamp === 'number' ? telemetry.timestamp : Date.now(),
          };
          lastGridTelemetry = sample;
          for (const cb of gridTelemetryCallbacks) {
            try {
              cb(sample);
            } catch (err) {
              logger.error('Grid telemetry callback failed', { err });
            }
          }
        } catch (err) {
          logger.warn('Failed to parse grid telemetry message', { topic, err });
        }
      }
      try {
        const data = JSON.parse(payload.toString());
        const meterId = data?.meterId ?? data?.meter_id ?? topic.split('/').pop();
        if (meterId) {
          recordMeterLastSeen(String(meterId));
          const direction = getReadingDirection(data);
          logger.debug('Recorded meter reading', {
            meterId: String(meterId),
            direction,
            topic,
          });
        }
      } catch (err) {
        logger.warn('Failed to parse MQTT message for last_seen tracking', { topic, err });
      }
    });

    client.on('disconnect', () => {
      connected = false;
      brokerResponsive = false;
      stopBrokerHealthProbe();
      logger.info('MQTT client disconnected from broker');
      client?.publish(
        BRIDGE_STATUS_TOPIC,
        JSON.stringify({ status: 'offline', timestamp: Date.now() }),
        { qos: 1, retain: true },
        (err) => {
          if (err) logger.error('Failed to publish offline status', { err });
        }
      );
    });

    // Issue #693: Implement exponential backoff reconnection logic
    client.on('error', (err) => {
      logger.error('MQTT client error', { err });
      // Issue #1042: surface errors to threat detection (e.g. repeated auth
      // failures or malformed traffic may indicate an attack).
      emitThreatEvent({ kind: 'error', timestamp: Date.now() });
    });

    client.on('close', () => {
      connected = false;
      brokerResponsive = false;
      stopBrokerHealthProbe();
      logger.warn('MQTT connection closed, attempting reconnect with exponential backoff');
      // Issue #1042: notify threat detection of connection churn.
      emitThreatEvent({ kind: 'close', timestamp: Date.now() });
      scheduleReconnectWithBackoff('close');
    });

    client.on('offline', () => {
      connected = false;
      brokerResponsive = false;
      stopBrokerHealthProbe();
      logger.warn('MQTT client went offline');
    });
  }
  return client;
}

/**
 * Publish MQTT command to control individual circuit state on an IoT meter (#977).
 */
export async function publishCircuitControl(
  meterId: string,
  circuitId: number,
  state: 'shed' | 'restore'
): Promise<void> {
  getMqttClient();
  const topic = `solargrid/meters/${meterId}/circuits/${circuitId}/command`;
  const payload = JSON.stringify({
    action: state,
    circuitId,
    meterId,
    timestamp: Date.now(),
  });

  return new Promise((resolve, reject) => {
    publishWithBuffer(topic, payload, { qos: 1 }, (err) => {
      if (err) {
        logger.error('Failed to publish circuit command over MQTT', { meterId, circuitId, state, err });
        return reject(err);
      }
      logger.info('Published circuit command over MQTT', { meterId, circuitId, state, topic });
      resolve();
    });
  });
}

