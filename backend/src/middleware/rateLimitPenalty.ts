/**
 * Progressive rate-limit penalty (#1410).
 *
 * Each 429 increments a per-IP violation_count. The lockout window is
 *   base_window * 2^(violation_count - 1), capped at MAX_PENALTY_WINDOW_S.
 * violation_count expires after VIOLATION_RESET_HOURS without a new violation.
 */
import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import { rateLimitViolations } from "../lib/metrics.js";

export const MAX_PENALTY_WINDOW_S = Number(process.env.MAX_PENALTY_WINDOW_S ?? 3600);
export const VIOLATION_RESET_HOURS = Number(process.env.VIOLATION_RESET_HOURS ?? 24);

export type PenaltyState = { violationCount: number; lockedUntil: number };

export interface PenaltyStore {
  /** Active lockout expiry (ms epoch) or 0. */
  lockedUntil(key: string, now: number): Promise<number>;
  /** Record a violation and return the new state. */
  recordViolation(key: string, baseWindowS: number, now: number): Promise<PenaltyState>;
}

export function penaltyWindowSeconds(baseWindowS: number, violationCount: number, maxS = MAX_PENALTY_WINDOW_S): number {
  return Math.min(maxS, baseWindowS * 2 ** Math.max(0, violationCount - 1));
}

const resetMs = () => VIOLATION_RESET_HOURS * 3600 * 1000;

export class MemoryPenaltyStore implements PenaltyStore {
  private readonly state = new Map<string, PenaltyState & { lastViolation: number }>();

  async lockedUntil(key: string, now: number): Promise<number> {
    const s = this.state.get(key);
    return s && s.lockedUntil > now ? s.lockedUntil : 0;
  }

  async recordViolation(key: string, baseWindowS: number, now: number): Promise<PenaltyState> {
    const prev = this.state.get(key);
    const count = prev && now - prev.lastViolation < resetMs() ? prev.violationCount + 1 : 1;
    const lockedUntil = now + penaltyWindowSeconds(baseWindowS, count) * 1000;
    this.state.set(key, { violationCount: count, lockedUntil, lastViolation: now });
    if (this.state.size > 10_000) {
      for (const [k, v] of this.state) if (now - v.lastViolation >= resetMs()) this.state.delete(k);
    }
    return { violationCount: count, lockedUntil };
  }
}

const RECORD_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
redis.call('PEXPIRE', KEYS[1], ARGV[1])
return count
`;

export class RedisPenaltyStore implements PenaltyStore {
  constructor(private readonly redis: Redis) {}

  async lockedUntil(key: string, now: number): Promise<number> {
    const ttl = await this.redis.pttl(`rl:lock:${key}`);
    return ttl > 0 ? now + ttl : 0;
  }

  async recordViolation(key: string, baseWindowS: number, now: number): Promise<PenaltyState> {
    const count = Number(await this.redis.eval(RECORD_SCRIPT, 1, `rl:viol:${key}`, String(resetMs())));
    const windowS = penaltyWindowSeconds(baseWindowS, count);
    await this.redis.set(`rl:lock:${key}`, "1", "PX", windowS * 1000);
    return { violationCount: count, lockedUntil: now + windowS * 1000 };
  }
}

export function recordViolationMetric(ip: string): void {
  const ipHash = createHash("sha256").update(ip).digest("hex").slice(0, 12);
  rateLimitViolations.inc({ ip_hash: ipHash });
}
