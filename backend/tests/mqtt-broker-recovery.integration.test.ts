import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { MqttClient } from 'mqtt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MQTT_HEALTHCHECK_TOPIC,
  computeReconnectDelay,
  configureMqttRecovery,
  getBufferedPayloads,
  getMqttBrokerHealth,
  getMqttClient,
  publishWithBuffer,
  resetMqttClientForTests,
  runBrokerHealthProbe,
} from '../src/iot/mqttClient.js';
import { createHealthRouter } from '../src/routes/health.js';

class FakeMqttClient extends EventEmitter {
  public subscriptions: string[] = [];
  public published: Array<{ topic: string; payload: string; options?: unknown }> = [];
  public reconnectCalls = 0;
  public autoEchoHealthcheck = true;
  public failNextPublish = false;

  subscribe(topic: string, _opts: unknown, cb?: (err?: Error) => void): this {
    this.subscriptions.push(topic);
    cb?.();
    return this;
  }

  publish(
    topic: string,
    payload: string | Buffer,
    options?: unknown,
    cb?: (err?: Error) => void,
  ): this {
    const callback = typeof options === 'function' ? (options as (err?: Error) => void) : cb;
    const text = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload);

    if (this.failNextPublish) {
      this.failNextPublish = false;
      callback?.(new Error('broker write timeout'));
      return this;
    }

    this.published.push({ topic, payload: text, options });
    callback?.();

    if (topic === MQTT_HEALTHCHECK_TOPIC && this.autoEchoHealthcheck) {
      const parsed = JSON.parse(text) as { type: string; probeId: string; sentAt: number };
      if (parsed.type === 'PING') {
        this.emit(
          'message',
          MQTT_HEALTHCHECK_TOPIC,
          Buffer.from(
            JSON.stringify({
              type: 'PONG',
              probeId: parsed.probeId,
              sentAt: parsed.sentAt,
            }),
          ),
        );
      }
    }

    return this;
  }

  reconnect(): this {
    this.reconnectCalls += 1;
    return this;
  }
}

describe('MQTT broker unresponsiveness detection & self-healing recovery (#1302)', () => {
  const originalBufferMax = process.env.MQTT_BUFFER_MAX;

  beforeEach(() => {
    vi.useFakeTimers();
    resetMqttClientForTests();
    delete process.env.MQTT_BUFFER_MAX;
  });

  afterEach(() => {
    resetMqttClientForTests();
    if (originalBufferMax === undefined) {
      delete process.env.MQTT_BUFFER_MAX;
    } else {
      process.env.MQTT_BUFFER_MAX = originalBufferMax;
    }
    vi.useRealTimers();
  });

  it('computes exponential backoff starting at 1s and capped at 60s', () => {
    expect(computeReconnectDelay(0)).toBe(1000);
    expect(computeReconnectDelay(1)).toBe(2000);
    expect(computeReconnectDelay(2)).toBe(4000);
    expect(computeReconnectDelay(3)).toBe(8000);
    expect(computeReconnectDelay(4)).toBe(16000);
    expect(computeReconnectDelay(5)).toBe(32000);
    expect(computeReconnectDelay(6)).toBe(60000);
    expect(computeReconnectDelay(10)).toBe(60000);
  });

  it('subscribes to solargrid/system/healthcheck and verifies periodic PING/PONG probes', () => {
    const fake = new FakeMqttClient();
    configureMqttRecovery({
      healthcheckIntervalMs: 5000,
      healthcheckTimeoutMs: 1000,
      clientFactory: () => fake as unknown as MqttClient,
    });

    getMqttClient();
    fake.emit('connect');

    expect(fake.subscriptions).toContain(MQTT_HEALTHCHECK_TOPIC);

    vi.advanceTimersByTime(5000);

    const pings = fake.published.filter((p) => p.topic === MQTT_HEALTHCHECK_TOPIC);
    expect(pings).toHaveLength(1);
    const health = getMqttBrokerHealth();
    expect(health.status).toBe('up');
    expect(health.connected).toBe(true);
    expect(health.responsive).toBe(true);
    expect(health.consecutiveProbeTimeouts).toBe(0);
    expect(health.lastPongAt).not.toBeNull();
    expect(health.lastPingLatencyMs).toBeGreaterThanOrEqual(0);
  });

  it('detects unresponsive broker on PING/PONG timeout and reconnects with exponential backoff up to 60s', () => {
    const fake = new FakeMqttClient();
    fake.autoEchoHealthcheck = false;
    configureMqttRecovery({
      healthcheckIntervalMs: 10_000,
      healthcheckTimeoutMs: 1_500,
      clientFactory: () => fake as unknown as MqttClient,
    });

    getMqttClient();
    fake.emit('connect');

    // Trigger probe; broker does not reply with PONG
    expect(runBrokerHealthProbe()).toBe(true);
    vi.advanceTimersByTime(1_500);

    const afterTimeout = getMqttBrokerHealth();
    expect(afterTimeout.status).toBe('down');
    expect(afterTimeout.connected).toBe(false);
    expect(afterTimeout.responsive).toBe(false);
    expect(afterTimeout.consecutiveProbeTimeouts).toBe(1);
    expect(afterTimeout.reconnectAttempts).toBe(1);
    expect(afterTimeout.nextReconnectDelayMs).toBe(1000);

    // First reconnect attempt fires after 1s
    vi.advanceTimersByTime(1000);
    expect(fake.reconnectCalls).toBe(1);

    // Subsequent close events back off exponentially: 2s, 4s, 8s, 16s, 32s, 60s, 60s
    const expectedDelays = [2000, 4000, 8000, 16000, 32000, 60000, 60000];
    for (const delay of expectedDelays) {
      fake.emit('close');
      expect(getMqttBrokerHealth().nextReconnectDelayMs).toBe(delay);
      const before = fake.reconnectCalls;
      vi.advanceTimersByTime(delay - 1);
      expect(fake.reconnectCalls).toBe(before);
      vi.advanceTimersByTime(1);
      expect(fake.reconnectCalls).toBe(before + 1);
    }

    // Reconnection resets backoff & restores healthy state
    fake.autoEchoHealthcheck = true;
    fake.emit('connect');
    const recovered = getMqttBrokerHealth();
    expect(recovered.status).toBe('up');
    expect(recovered.reconnectAttempts).toBe(0);
    expect(recovered.consecutiveProbeTimeouts).toBe(0);
  });

  it('buffers up to MQTT_BUFFER_MAX payloads during reconnect and replays them in FIFO order on reconnection', () => {
    process.env.MQTT_BUFFER_MAX = '3';
    const fake = new FakeMqttClient();
    fake.autoEchoHealthcheck = false;
    configureMqttRecovery({
      healthcheckIntervalMs: 10_000,
      healthcheckTimeoutMs: 500,
      clientFactory: () => fake as unknown as MqttClient,
    });

    getMqttClient();
    fake.emit('connect');

    // Simulate unresponsive broker timeout
    runBrokerHealthProbe();
    vi.advanceTimersByTime(500);
    expect(getMqttBrokerHealth().status).toBe('down');

    // Publish 4 payloads while disconnected; buffer max is 3 so oldest (#1) is dropped
    const r1 = publishWithBuffer('solargrid/meters/M1/cmd', JSON.stringify({ seq: 1 }), { qos: 1 });
    const r2 = publishWithBuffer('solargrid/meters/M1/cmd', JSON.stringify({ seq: 2 }), { qos: 1 });
    const r3 = publishWithBuffer('solargrid/meters/M1/cmd', JSON.stringify({ seq: 3 }), { qos: 1 });
    const r4 = publishWithBuffer('solargrid/meters/M1/cmd', JSON.stringify({ seq: 4 }), { qos: 1 });

    expect(r1.buffered).toBe(true);
    expect(r2.buffered).toBe(true);
    expect(r3.buffered).toBe(true);
    expect(r4.buffered).toBe(true);
    expect(r4.bufferedCount).toBe(3);
    expect(r4.droppedPayloads).toBe(1);

    expect(getBufferedPayloads().map((b) => JSON.parse(String(b.payload)).seq)).toEqual([2, 3, 4]);

    // Broker reconnects -> buffered payloads replay in FIFO order
    fake.published.length = 0;
    fake.autoEchoHealthcheck = true;
    fake.emit('connect');

    const replayed = fake.published
      .filter((p) => p.topic === 'solargrid/meters/M1/cmd')
      .map((p) => JSON.parse(p.payload).seq);

    expect(replayed).toEqual([2, 3, 4]);
    expect(getBufferedPayloads()).toHaveLength(0);
    const health = getMqttBrokerHealth();
    expect(health.bufferedPayloads).toBe(0);
    expect(health.bufferMax).toBe(3);
    expect(health.droppedPayloads).toBe(1);
    expect(health.replayedPayloads).toBe(3);
  });

  it('surfaces live MQTT broker health in GET /health across healthy, unresponsive, and recovered states', async () => {
    vi.useRealTimers();
    const fake = new FakeMqttClient();
    fake.autoEchoHealthcheck = false;
    configureMqttRecovery({
      bufferMax: 5,
      healthcheckIntervalMs: 60_000,
      healthcheckTimeoutMs: 50,
      clientFactory: () => fake as unknown as MqttClient,
    });

    const app = express();
    app.use('/health', createHealthRouter());
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      getMqttClient();
      fake.emit('connect');

      const healthyRes = await fetch(`${baseUrl}/health`);
      expect(healthyRes.status).toBe(200);
      const healthyBody = (await healthyRes.json()) as {
        status: string;
        checks: { mqtt_broker: { status: string; connected: boolean; buffered_payloads: number } };
        mqttBroker: { status: string; healthcheckTopic: string; bufferMax: number };
      };
      expect(healthyBody.status).toBe('healthy');
      expect(healthyBody.checks.mqtt_broker.status).toBe('up');
      expect(healthyBody.checks.mqtt_broker.connected).toBe(true);
      expect(healthyBody.mqttBroker.healthcheckTopic).toBe(MQTT_HEALTHCHECK_TOPIC);
      expect(healthyBody.mqttBroker.bufferMax).toBe(5);

      // Force probe timeout & queue a payload while broker is unresponsive
      runBrokerHealthProbe();
      await new Promise((r) => setTimeout(r, 90));
      publishWithBuffer('solargrid/meters/M9/cmd', JSON.stringify({ ok: true }));

      const downRes = await fetch(`${baseUrl}/health`);
      expect(downRes.status).toBe(503);
      const downBody = (await downRes.json()) as {
        status: string;
        checks: {
          mqtt_broker: {
            status: string;
            connected: boolean;
            consecutive_probe_timeouts: number;
            buffered_payloads: number;
            error?: string;
          };
        };
        mqttBroker: { status: string; bufferedPayloads: number; reconnectAttempts: number };
      };
      expect(downBody.status).toBe('unhealthy');
      expect(downBody.checks.mqtt_broker.status).toBe('down');
      expect(downBody.checks.mqtt_broker.connected).toBe(false);
      expect(downBody.checks.mqtt_broker.consecutive_probe_timeouts).toBe(1);
      expect(downBody.checks.mqtt_broker.buffered_payloads).toBe(1);
      expect(downBody.checks.mqtt_broker.error).toContain('PING/PONG');
      expect(downBody.mqttBroker.reconnectAttempts).toBe(1);

      // Reconnect and verify /health returns 200 with 0 buffered payloads
      fake.autoEchoHealthcheck = true;
      fake.emit('connect');
      const recoveredRes = await fetch(`${baseUrl}/health`);
      expect(recoveredRes.status).toBe(200);
      const recoveredBody = (await recoveredRes.json()) as {
        status: string;
        mqttBroker: { status: string; bufferedPayloads: number; replayedPayloads: number };
      };
      expect(recoveredBody.status).toBe('healthy');
      expect(recoveredBody.mqttBroker.status).toBe('up');
      expect(recoveredBody.mqttBroker.bufferedPayloads).toBe(0);
      expect(recoveredBody.mqttBroker.replayedPayloads).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
