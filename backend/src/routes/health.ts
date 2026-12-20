import { Router, type Request, type Response } from 'express';
import { getMqttBrokerHealth, type MqttBrokerHealth } from '../iot/mqttClient.js';
import { buildHealthResponse, type DependencyCheck } from '../lib/health.js';

export interface HealthRouterOptions {
  startedAt?: number;
  getMqttHealth?: () => MqttBrokerHealth;
  getDeadLetterCount?: () => number;
}

export function mqttBrokerHealthToDependencyCheck(broker: MqttBrokerHealth): DependencyCheck {
  return {
    status: broker.status,
    connected: broker.connected,
    responsive: broker.responsive,
    latency_ms: broker.lastPingLatencyMs ?? undefined,
    last_pong_at: broker.lastPongAt,
    consecutive_probe_timeouts: broker.consecutiveProbeTimeouts,
    reconnect_attempts: broker.reconnectAttempts,
    buffered_payloads: broker.bufferedPayloads,
    buffer_max: broker.bufferMax,
    dropped_payloads: broker.droppedPayloads,
    replayed_payloads: broker.replayedPayloads,
    error:
      broker.status === 'down'
        ? broker.consecutiveProbeTimeouts > 0
          ? 'MQTT broker healthcheck PING/PONG timed out'
          : 'MQTT broker disconnected'
        : undefined,
  };
}

/**
 * Health check router surfacing MQTT broker probe & buffer state (#1302).
 * Mounted at both `GET /health` and `GET /api/health`.
 */
export function createHealthRouter(options: HealthRouterOptions = {}): Router {
  const router = Router();
  const startedAt = options.startedAt ?? Date.now();
  const readMqttHealth = options.getMqttHealth ?? getMqttBrokerHealth;
  const readDeadLetterCount = options.getDeadLetterCount ?? (() => 0);

  router.get('/', (_req: Request, res: Response) => {
    const broker = readMqttHealth();
    const checks: Record<string, DependencyCheck> = {
      mqtt_broker: mqttBrokerHealthToDependencyCheck(broker),
    };
    const { body, httpStatus } = buildHealthResponse(
      checks,
      startedAt,
      readDeadLetterCount(),
    );

    res.status(httpStatus).json({
      ...body,
      mqttBroker: broker,
    });
  });

  return router;
}
