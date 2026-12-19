/**
 * Per-meter MQTT message rate limiting (#1310).
 *
 * A sliding 60 s window counts inbound messages per meter. Above
 * `MQTT_RATE_LIMIT_PER_METER` (default 10) messages are dropped and an alert is
 * published on `solargrid/meters/{id}/alerts`. A meter that violates the limit
 * in 3 consecutive 60 s windows is suspended: all its messages are dropped
 * until an admin resumes it.
 */
export const RATE_WINDOW_MS = 60_000;
export const SUSPEND_AFTER_VIOLATION_WINDOWS = 3;

export type RateDecision = "allow" | "drop" | "suspended";

type MeterState = {
  timestamps: number[];
  totalMessages: number;
  totalDropped: number;
  lastViolationWindow: number | null;
  consecutiveViolationWindows: number;
  lastViolationAt: number | null;
  suspendedAt: number | null;
};

const meters = new Map<string, MeterState>();

export function rateLimitPerMeter(): number {
  const raw = Number(process.env.MQTT_RATE_LIMIT_PER_METER ?? 10);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 10;
}

function stateFor(meterId: string): MeterState {
  let s = meters.get(meterId);
  if (!s) {
    s = {
      timestamps: [],
      totalMessages: 0,
      totalDropped: 0,
      lastViolationWindow: null,
      consecutiveViolationWindows: 0,
      lastViolationAt: null,
      suspendedAt: null,
    };
    meters.set(meterId, s);
  }
  return s;
}

function prune(s: MeterState, now: number): void {
  const cutoff = now - RATE_WINDOW_MS;
  while (s.timestamps.length > 0 && s.timestamps[0] <= cutoff) s.timestamps.shift();
}

export type RateResult = {
  decision: RateDecision;
  /** True the first time a drop happens in a given 60 s window; publish an alert then. */
  newViolationWindow: boolean;
  /** True when this message pushed the meter into suspension. */
  justSuspended: boolean;
};

export function checkMeterMessage(meterId: string, now = Date.now()): RateResult {
  const s = stateFor(meterId);
  s.totalMessages += 1;
  if (s.suspendedAt !== null) {
    s.totalDropped += 1;
    return { decision: "suspended", newViolationWindow: false, justSuspended: false };
  }
  prune(s, now);
  if (s.timestamps.length < rateLimitPerMeter()) {
    s.timestamps.push(now);
    return { decision: "allow", newViolationWindow: false, justSuspended: false };
  }

  s.totalDropped += 1;
  s.lastViolationAt = now;
  const window = Math.floor(now / RATE_WINDOW_MS);
  let newViolationWindow = false;
  let justSuspended = false;
  if (s.lastViolationWindow !== window) {
    newViolationWindow = true;
    s.consecutiveViolationWindows = s.lastViolationWindow === window - 1 ? s.consecutiveViolationWindows + 1 : 1;
    s.lastViolationWindow = window;
    if (s.consecutiveViolationWindows >= SUSPEND_AFTER_VIOLATION_WINDOWS) {
      s.suspendedAt = now;
      justSuspended = true;
    }
  }
  return { decision: "drop", newViolationWindow, justSuspended };
}

export type MqttStats = {
  meterId: string;
  limitPerMinute: number;
  windowSeconds: number;
  messagesInWindow: number;
  totalMessages: number;
  totalDropped: number;
  consecutiveViolationWindows: number;
  lastViolationAt: string | null;
  suspended: boolean;
  suspendedAt: string | null;
};

export function getMqttStats(meterId: string, now = Date.now()): MqttStats {
  const s = stateFor(meterId);
  prune(s, now);
  return {
    meterId,
    limitPerMinute: rateLimitPerMeter(),
    windowSeconds: RATE_WINDOW_MS / 1000,
    messagesInWindow: s.timestamps.length,
    totalMessages: s.totalMessages,
    totalDropped: s.totalDropped,
    consecutiveViolationWindows: s.consecutiveViolationWindows,
    lastViolationAt: s.lastViolationAt === null ? null : new Date(s.lastViolationAt).toISOString(),
    suspended: s.suspendedAt !== null,
    suspendedAt: s.suspendedAt === null ? null : new Date(s.suspendedAt).toISOString(),
  };
}

/** Lift a suspension and clear the violation streak. Returns whether the meter was suspended. */
export function resumeMeterChannel(meterId: string): boolean {
  const s = meters.get(meterId);
  if (!s || s.suspendedAt === null) return false;
  s.suspendedAt = null;
  s.consecutiveViolationWindows = 0;
  s.lastViolationWindow = null;
  s.timestamps = [];
  return true;
}

export function _resetMqttRateLimits(): void {
  meters.clear();
}

/** Meter ID from a `solargrid/meters/{id}/…` topic, ignoring our own outbound topics. */
export function meterIdFromInboundTopic(topic: string): string | null {
  const m = /^solargrid\/meters\/([^/]+)\/(.+)$/.exec(topic);
  if (!m) return null;
  const leaf = m[2];
  if (leaf === "alerts" || leaf === "control" || leaf.endsWith("/command")) return null;
  return m[1];
}
