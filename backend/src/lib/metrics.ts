import { Counter, Gauge, Histogram, register } from "prom-client";

export const mqttMessages = new Counter({
  name: "solargrid_mqtt_messages_total",
  help: "Total MQTT messages received",
  labelNames: ["topic"] as const,
});

export const contractCalls = new Counter({
  name: "solargrid_contract_invocations_total",
  help: "Contract calls by method and status",
  labelNames: ["method", "status"] as const,
});

export const activeMeters = new Gauge({
  name: "solargrid_active_meters",
  help: "Number of currently active meters",
  labelNames: ["meter_id"] as const,
});

export const paymentVolume = new Counter({
  name: "solargrid_payment_volume_xlm",
  help: "Total XLM processed in payments",
  labelNames: ["plan"] as const,
});

export const webhookDeliveries = new Counter({
  name: "solargrid_webhook_deliveries_total",
  help: "Total webhook delivery attempts by status and attempt count",
  labelNames: ["status", "attempt"] as const,
});

/**
 * #529 — Counts webhook deliveries that exhausted all retry attempts and
 * failed permanently. The URL is SHA-256-hashed (first 12 hex chars) to
 * avoid leaking PII / full URLs into metric labels while still allowing
 * per-endpoint differentiation in Grafana.
 */
export const webhookDeliveryFailures = new Counter({
  name: "solargrid_webhook_delivery_failures_total",
  help: "Webhook deliveries that failed permanently after exhausting all retries (URL is hashed for privacy)",
  labelNames: ["url_hash"] as const,
});

export const usageEvents = new Counter({
  name: "solargrid_usage_events_total",
  help: "Total usage events by status",
  labelNames: ["status"] as const,
});

/**
 * #528 — Flips to 1 when MQTT reconnect attempts are exhausted so Grafana
 * alerting can page on-call without polling logs.
 */
export const mqttReconnectExhausted = new Gauge({
  name: "solargrid_mqtt_reconnect_exhausted",
  help: "1 when MQTT reconnect attempts have been exhausted and the bridge has stopped, 0 otherwise",
});

export const deadLetterEvents = new Counter({
  name: "solargrid_dead_letter_events_total",
  help: "Usage events moved to dead-letter state after exhausting all retries",
  labelNames: ["meter_id"] as const,
});

export const contractEventsProcessed = new Counter({
  name: "solargrid_contract_events_processed_total",
  help: "Total contract events processed by the bridge, by topic",
  labelNames: ["topic"] as const,
});

/**
 * #761 — Stellar RPC circuit breaker state, exported so Grafana can alert on
 * an open circuit without scraping logs. 0=closed, 0.5=half-open, 1=open.
 */
export const rpcCircuitBreakerState = new Gauge({
  name: "solargrid_rpc_circuit_breaker_state",
  help: "Stellar RPC circuit breaker state: 0=closed, 0.5=half-open, 1=open",
});

export const rpcCircuitBreakerTrips = new Counter({
  name: "solargrid_rpc_circuit_breaker_trips_total",
  help: "Total times the Stellar RPC circuit breaker has opened",
});

export const rpcCircuitBreakerRejections = new Counter({
  name: "solargrid_rpc_circuit_breaker_rejections_total",
  help: "Total requests short-circuited (fast-failed or served from cache) while the RPC circuit breaker was open",
  labelNames: ["outcome"] as const, // "cached" | "rejected"
});

/**
 * #1347 — Per-meter energy consumption, updated on each successful
 * batch_update_usage so Grafana can chart consumption by meter over time.
 */
export const meterUnitsConsumed = new Gauge({
  name: "solargrid_meter_units_consumed_total",
  help: "Total energy units consumed per meter (updated on each successful batch_update_usage)",
  labelNames: ["meter_id"] as const,
});

// ── Atomic Metric Increment Helpers ──────────────────────────────────────────
// Use prom-client native atomic counter increments (counter.inc) to prevent
// race conditions and lost increments under high concurrency (#706).

/** Atomic increment for MQTT messages counter */
export const incrementMqtt = (topic?: string, count: number = 1): void => {
  mqttMessages.inc({ topic: topic ?? "solargrid/meters" }, count);
};

/** Atomic increment for contract invocations counter */
export const incrementContractCall = (
  method: string,
  status: "success" | "error",
  count: number = 1,
): void => {
  contractCalls.inc({ method, status }, count);
};

/** Atomic increment for payment volume counter */
export const incrementPaymentVolume = (plan: string, amountXlm: number): void => {
  paymentVolume.inc({ plan }, amountXlm);
};

/** Atomic increment for webhook deliveries counter */
export const incrementWebhookDelivery = (
  status: string,
  attempt: number | string,
  count: number = 1,
): void => {
  webhookDeliveries.inc({ status, attempt: String(attempt) }, count);
};

/** Atomic increment for permanent webhook delivery failures */
export const incrementWebhookFailure = (urlHash: string, count: number = 1): void => {
  webhookDeliveryFailures.inc({ url_hash: urlHash }, count);
};

/** Atomic increment for usage events counter */
export const incrementUsageEvent = (status: string, count: number = 1): void => {
  usageEvents.inc({ status }, count);
};

/** Atomic increment for dead-letter events counter */
export const incrementDeadLetter = (meterId: string, count: number = 1): void => {
  deadLetterEvents.inc({ meter_id: meterId }, count);
};

/** Atomic increment for contract events processed counter */
export const incrementContractEvent = (topic: string, count: number = 1): void => {
  contractEventsProcessed.inc({ topic }, count);
};

/** Atomic increment for per-meter energy consumption gauge */
export const incrementMeterUnitsConsumed = (meterId: string, units: number): void => {
  meterUnitsConsumed.inc({ meter_id: meterId }, units);
};

// ── #735: SQLite connection-pool monitoring ─────────────────────────────────
export const sqlitePoolConnections = new Gauge({
  name: "solargrid_sqlite_pool_connections",
  help: "Total open SQLite connections (usage-event + meter-notes pools)",
  labelNames: ["pool"] as const,
});

export const sqlitePoolIdle = new Gauge({
  name: "solargrid_sqlite_pool_idle",
  help: "Idle SQLite connections per pool",
  labelNames: ["pool"] as const,
});

export const sqlitePoolBusy = new Gauge({
  name: "solargrid_sqlite_pool_busy",
  help: "Busy SQLite connections per pool",
  labelNames: ["pool"] as const,
});

/** Refresh the pool gauges from the current pool status snapshots. */
export function updateSqlitePoolMetrics(
  pools: Array<{
    name: string;
    status: { total: number; idle: number; busy: number };
  }>,
): void {
  for (const { name, status } of pools) {
    sqlitePoolConnections.set({ pool: name }, status.total);
    sqlitePoolIdle.set({ pool: name }, status.idle);
    sqlitePoolBusy.set({ pool: name }, status.busy);
  }
}

export { register };

/** #1410 — 429 violations per client; IP is SHA-256 hashed for privacy. */
export const rateLimitViolations = new Counter({
  name: "solargrid_rate_limit_violations_total",
  help: "Total rate limit violations (429) by hashed client IP",
  labelNames: ["ip_hash"] as const,
});

/** #1383 — End-to-end latency of individual webhook delivery attempts. */
export const webhookDeliveryLatency = new Histogram({
  name: "solargrid_webhook_delivery_latency_ms",
  help: "Latency of webhook delivery attempts in milliseconds",
  labelNames: ["event_type", "outcome"] as const,
  buckets: [25, 50, 100, 250, 500, 1000, 2500, 5000, 10000],
});

/** #1385 — Number of open admin fleet SSE connections. */
export const sseActiveConnections = new Gauge({
  name: "solargrid_sse_active_connections",
  help: "Currently open admin fleet Server-Sent Events connections",
});
