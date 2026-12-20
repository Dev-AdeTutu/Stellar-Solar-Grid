# 0003. MQTT over WebSocket for IoT-to-backend messaging

- Status: accepted
- Date: 2026-12-20
- Related: `backend/src/iot/bridge.ts`, `mosquitto.conf`, `docker-compose.yml`, #1407

## Context

Smart meters run on constrained hardware over intermittent cellular links and need to report usage and receive on/off commands.

## Decision

Use MQTT (Mosquitto broker, `mqtt` npm client) for meter ↔ backend messaging.

## Consequences

- Tiny packet overhead, QoS levels, retained messages and last-will suit flaky networks.
- Broker decouples meters from backend restarts.
- An extra service (broker) to operate and secure.

## Alternatives

- **Raw WebSocket** — no built-in QoS, retained state or pub/sub; we would reimplement them.
- **HTTP polling** — high latency and battery/data cost.
