import mqtt, { MqttClient } from 'mqtt';
import { randomUUID } from 'node:crypto';
import { logger } from '../lib/logger.js';
import { checkMeterMessage, meterIdFromInboundTopic, rateLimitPerMeter } from '../lib/mqttRateLimit.js';

const BROKER = process.env.MQTT_BROKER ?? 'mqtt://localhost:1883';

let client: MqttClient | null = null;

const BRIDGE_STATUS_TOPIC = 'solargrid/bridge/status';

// Issue #1302: broker healthcheck probe (PING/PONG on solargrid/system/healthcheck)
const HEALTHCHECK_TOPIC = 'solargrid/system/healthcheck';
const HEALTHCHECK_RESPONSE_TOPIC = 'solargrid/system/healthcheck/response';
const HEALTHCHECK_INTERVAL_MS = Number(process.env.MQTT_HEALTHCHECK_INTERVAL_MS ?? 30_000);
const PROBE_TIMEOUT_MS = Number(process.env.MQTT_PROBE_TIMEOUT_MS ?? 10_000);
const MQTT_BUFFER_MAX = Number.isFinite(Number(process.env.MQTT_BUFFER_MAX ?? 100)) ? Math.max(1, Math.floor(Number(process.env.MQTT_BUFFER_MAX ?? 100))) : 100;

// Exponential backoff configuration for reconnection (1s initial, capped at 60s #1302)
const INITIAL_RECONNECT_DELAY = 1000; // 1 second
const MAX_RECONNECT_DELAY = 60000; // 60 seconds
const BACKOFF_MULTIPLIER = 2;

let reconnectAttempts = 0;

// Broker health + publish buffer for reconnect (#1302)
let brokerHealthy = true;
let pendingPingId: string | null = null;
let lastPingAt: number | null = null;
let probeTimer: NodeJS.Timeout | null = null;

type QueuedPublish = {
  topic: string;
  payload: string;
  qos: 0 | 1 | 2;
  retain?: boolean;
  cb: ((err: Error | null) => void) | null;
};
const publishBuffer: QueuedPublish[] = [];

function startHealthcheckProbe(): void {
  if (probeTimer) return;
  probeTimer = setInterval(() => {
    if (!connected) return;
    const id = randomUUID();
    pendingPingId = id;
    lastPingAt = Date.now();
    const payload = JSON.stringify({ type: 'ping', id, timestamp: lastPingAt });
    publishBuffered(HEALTHCHECK_TOPIC, payload, { qos: 1 });
    setTimeout(() => {
      if (pendingPingId === id) {
        brokerHealthy = false;
        logger.warn('MQTT healthcheck probe timeout; broker unresponsive', { id });
        // Force a reconnect so the close/backoff path picks it up.
        void getMqttClient().reconnect();
      }
    }, PROBE_TIMEOUT_MS).unref?.();
  }, HEALTHCHECK_INTERVAL_MS).unref?.();
}

function stopHealthcheckProbe(): void {
  if (probeTimer) {
    clearInterval(probeTimer);
    probeTimer = null;
  }
  pendingPingId = null;
  lastPingAt = null;
}

function publishBuffered(topic: string, payload: string, opts: { qos?: 0 | 1 | 2; retain?: boolean } = {}, cb: ((err: Error | null) => void) | null = null): void {
  const mqttClient = getMqttClient();
  if (connected) {
    mqttClient.publish(topic, payload, opts, cb ? (err) => cb(err ?? null) : undefined);
    return;
  }
  // Buffer while disconnected; drop the oldest when full.
  if (publishBuffer.length >= MQTT_BUFFER_MAX) publishBuffer.shift();
  publishBuffer.push({ topic, payload, qos: opts.qos ?? 0, retain: opts.retain, cb: cb ?? null });
}

function flushPublishBuffer(): void {
  const mqttClient = getMqttClient();
  const queued = [...publishBuffer];
  publishBuffer.length = 0;
  for (const item of queued) {
    mqttClient.publish(item.topic, item.payload, { qos: item.qos, retain: item.retain }, item.cb ? (err) => item.cb!(err ?? null) : undefined);
  }
}

/**
 * Return true when the MQTT broker is currently healthy (connected and
 * answering PING probes).
 */
export function isMqttBrokerHealthy(): boolean {
  return connected && brokerHealthy;
}

// Issue #1069: edge computing runtime needs to know when connectivity
// returns so it can flush buffered inference results to the cloud.
let connected = false;
const reconnectCallbacks: Array<() => void> = [];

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
  const mqttClient = getMqttClient();
  const payload = JSON.stringify({
    islanded: status.islanded,
    reason: status.reason,
    timestamp: status.timestamp ?? Date.now(),
  });
  publishBuffered('solargrid/grid/island-status', payload, { qos: 1, retain: true }, (err) => {
    if (err) {
      logger.error('Failed to publish island status', { err });
    } else {
      logger.info('Published island status', { islanded: status.islanded });
    }
  });
}

/**
 * Issue #1286: publish a restart command so the bridge process can be
 * restarted when its heartbeat is missing or stale.
 * Topic: solargrid/system/bridge/restart
 */
export function publishBridgeRestart(reason: string, timestamp = Date.now()): void {
  const mqttClient = getMqttClient();
  const payload = JSON.stringify({ reason, timestamp });
  mqttClient.publish('solargrid/system/bridge/restart', payload, { qos: 1 }, (err) => {
    if (err) {
      logger.error('Failed to publish bridge restart command', { err });
    } else {
      logger.info('Published bridge restart command', { reason });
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
  publishBuffered(topic, JSON.stringify(results), { qos: 1 }, (err) => {
    if (err) {
      logger.error('Failed to publish edge results', { meterId, err });
    } else {
      logger.debug('Published edge results', { meterId, topic });
    }
  });
}

/**
 * #1288: publish a shadow self-healing recovery command/result for a meter.
 * Topic: solargrid/meters/{id}/recovery/result
 */
export function publishRecoveryResult(meterId: string, payload: unknown): void {
  const topic = `solargrid/meters/${meterId}/recovery/result`;
  try {
    const mqttClient = getMqttClient();
    mqttClient.publish(topic, JSON.stringify(payload), { qos: 1 }, (err) => {
      if (err) {
        logger.error('Failed to publish recovery result', { meterId, err });
      } else {
        logger.debug('Published recovery result', { meterId, topic });
      }
    });
  } catch (err) {
    logger.error('Failed to publish recovery result', { meterId, err });
  }
}

function getReconnectDelay(): number {
  const delay = Math.min(
    INITIAL_RECONNECT_DELAY * Math.pow(BACKOFF_MULTIPLIER, reconnectAttempts),
    MAX_RECONNECT_DELAY
  );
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
    client = mqtt.connect(BROKER, {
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
      connected = true;
      brokerHealthy = true;
      // Issue #1171: log a single connected entry per connection event.
      logger.info('MQTT client connected to broker', { broker: BROKER });
      // Issue #1302: subscribe to healthcheck PONG responses and start probing.
      subscribeOnce(HEALTHCHECK_RESPONSE_TOPIC, 1);
      startHealthcheckProbe();
      // Issue #1302: replay any payloads buffered while disconnected.
      flushPublishBuffer();
      // Issue #1041: subscribe to grid telemetry so island mode detection can
      // observe frequency/voltage and detect main grid disconnection.
      // Issue #1171: subscription is idempotent across reconnects.
      subscribeOnce(GRID_TELEMETRY_TOPIC, 1);
      // Issue #1042: notify threat detection of the new connection.
      emitThreatEvent({ kind: 'connect', timestamp: Date.now() });
      publishBuffered(
        BRIDGE_STATUS_TOPIC,
        JSON.stringify({ status: 'online', timestamp: Date.now() }),
        { qos: 1, retain: true },
      );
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
      // Issue #1302: handle healthcheck PONG responses to track broker health.
      if (topic === HEALTHCHECK_RESPONSE_TOPIC) {
        try {
          const pong = JSON.parse(payload.toString());
          if (pong?.type === 'pong' && pong?.id && pendingPingId && pong.id === pendingPingId) {
            pendingPingId = null;
            lastPingAt = null;
            brokerHealthy = true;
          }
        } catch {
          // Ignore malformed healthcheck responses.
        }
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
      brokerHealthy = false;
      stopHealthcheckProbe();
      logger.info('MQTT client disconnected from broker');
      publishBuffered(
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
      brokerHealthy = false;
      stopHealthcheckProbe();
      logger.warn('MQTT connection closed, attempting reconnect with exponential backoff');
      // Issue #1042: notify threat detection of connection churn.
      emitThreatEvent({ kind: 'close', timestamp: Date.now() });
      const delay = getReconnectDelay();
      logger.info('Scheduling reconnect attempt', {
        attempt: reconnectAttempts,
        delayMs: delay,
      });
      setTimeout(() => {
        logger.info('Attempting to reconnect to MQTT broker', {
          broker: BROKER,
          attempt: reconnectAttempts,
        });
        client?.reconnect();
      }, delay);
    });

    client.on('offline', () => {
      connected = false;
      brokerHealthy = false;
      stopHealthcheckProbe();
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
  const mqtt = getMqttClient();
  const topic = `solargrid/meters/${meterId}/circuits/${circuitId}/command`;
  const payload = JSON.stringify({
    action: state,
    circuitId,
    meterId,
    timestamp: Date.now(),
  });

  return new Promise((resolve, reject) => {
    publishBuffered(topic, payload, { qos: 1 }, (err) => {
      if (err) {
        logger.error('Failed to publish circuit command over MQTT', { meterId, circuitId, state, err });
        return reject(err);
      }
      logger.info('Published circuit command over MQTT', { meterId, circuitId, state, topic });
      resolve();
    });
  });
}

