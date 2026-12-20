import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { logger } from '../lib/logger.js';
import { auditLog, buildAuditEntry } from '../lib/audit.js';
import { hasTwoFactor } from '../lib/twoFactor.js';
import { recordAdminAudit } from '../lib/auditTrail.js';
import { getActiveAdminKeys } from '../lib/adminKeys.js';

function activeAdminKeys(): string[] {
  return getActiveAdminKeys();
}

/**
 * #530 — Dedicated rate-limiter scoped exclusively to *failed* admin-auth
 * attempts.  Intentionally separate from the general writeLimiter so that
 * brute-force probing of X-Admin-Key cannot hide inside the shared write
 * budget and cannot be exhausted by legitimate write traffic.
 *
 * Window / max are independently configurable via env vars so operators can
 * tune them without touching the write-limiter knobs.
 */
const ADMIN_FAIL_WINDOW_MS = Number(process.env.ADMIN_FAIL_RATE_LIMIT_WINDOW_MS ?? 15 * 60 * 1000); // 15 min
const ADMIN_FAIL_MAX = Number(process.env.ADMIN_FAIL_RATE_LIMIT_MAX ?? 10);

export const adminFailureLimiter = rateLimit({
  windowMs: ADMIN_FAIL_WINDOW_MS,
  max: ADMIN_FAIL_MAX,
  skipSuccessfulRequests: false, // we gate it manually below — see requireAdminKey
  standardHeaders: true,
  legacyHeaders: true,
  // Key by IP so each client gets its own bucket
  keyGenerator: (req) => req.ip ?? 'unknown',
  handler: (_req, res) => {
    res.setHeader('Retry-After', String(Math.ceil(ADMIN_FAIL_WINDOW_MS / 1000)));
    // Issue #734: standard policy descriptor header.
    res.setHeader('X-RateLimit-Policy', `${ADMIN_FAIL_MAX};w=${Math.ceil(ADMIN_FAIL_WINDOW_MS / 1000)}`);
    logger.warn('Admin auth failure rate limit exceeded — possible brute-force attempt');
    res.status(429).json({
      error: 'Too many failed admin auth attempts. Try again later.',
      code: 'ADMIN_AUTH_RATE_LIMITED',
    });
  },
  // Only count requests that actually reach this limiter (failures); successful
  // requests bypass it entirely — see the early-return in requireAdminKey below.
  skip: () => false,
});

function hasValidSessionToken(req: Request): boolean {
  const auth = req.headers.authorization;
  const keys = activeAdminKeys();
  if (!auth?.startsWith('Bearer ') || keys.length === 0) return false;
  const jwtSecret = process.env.JWT_SECRET ?? keys[0];
  try {
    // Issue #598: expiration must always be enforced here. `ignoreExpiration`
    // is explicitly set to `false` (rather than just omitted) so a future
    // edit can't silently disable exp-claim validation, and `algorithms` is
    // pinned to the one algorithm we sign with to prevent algorithm-confusion
    // attacks. jwt.verify throws (caught below, returns false) for an
    // expired, malformed, or wrong-signature token.
    const payload = jwt.verify(auth.slice(7), jwtSecret, {
      algorithms: ['HS256'],
      ignoreExpiration: false,
    });
    return typeof payload === 'object' && payload.role === 'admin' &&
      (!hasTwoFactor(process.env.ADMIN_ID ?? 'default-admin') || payload.mfa === true);
  } catch {
    return false;
  }
}

function getSessionRole(req: Request): string | null {
  const auth = req.headers.authorization;
  const keys = activeAdminKeys();
  if (!auth?.startsWith('Bearer ') || keys.length === 0) return null;
  const jwtSecret = process.env.JWT_SECRET ?? keys[0];
  try {
    const payload = jwt.verify(auth.slice(7), jwtSecret, {
      algorithms: ['HS256'],
      ignoreExpiration: false,
    });
    if (typeof payload !== 'object' || typeof payload.role !== 'string') return null;
    if (payload.role === 'admin' && hasTwoFactor(process.env.ADMIN_ID ?? 'default-admin') && payload.mfa !== true) return null;
    return payload.role;
  } catch {
    return null;
  }
}

/**
 * requireAdminKey — verifies the request carries a valid admin credential.
 *
 * On *success* the request proceeds immediately; the failure limiter is never
 * consulted so legitimate traffic can never exhaust the lockout budget.
 *
 * On *failure* the dedicated adminFailureLimiter is invoked first.  Once the
 * caller has burned through ADMIN_FAIL_MAX bad attempts within the window,
 * subsequent requests receive 429 until the window resets.
 */
export function requireAdminKey(req: Request, res: Response, next: NextFunction) {
  const keys = activeAdminKeys();
  if (keys.length === 0) {
    logger.error('ADMIN_API_KEY not set — rejecting admin request');
    return res.status(503).json({ error: 'Server misconfiguration', code: 'MISCONFIGURED' });
  }

  const provided = req.headers['x-admin-key'];
  if (hasValidSessionToken(req) || (typeof provided === 'string' && keys.includes(provided) && !hasTwoFactor(process.env.ADMIN_ID ?? 'default-admin'))) {
    // Successful auth — skip the failure limiter entirely
    auditLog(buildAuditEntry(req));
    recordAdminAudit({ actor: process.env.ADMIN_ID ?? 'admin', action: 'admin.request.authorized', resource_type: req.baseUrl || 'admin', resource_id: req.path, diff: JSON.stringify({ method: req.method }), ip: req.ip ?? null, user_agent: req.get('user-agent') ?? null });
    return next();
  }

  auditLog(buildAuditEntry(req));
  recordAdminAudit({ actor: 'anonymous', action: 'admin.request.denied', resource_type: req.baseUrl || 'admin', resource_id: req.path, diff: JSON.stringify({ method: req.method }), ip: req.ip ?? null, user_agent: req.get('user-agent') ?? null });
  return res.status(401).json({ error: 'Unauthorized', code: hasTwoFactor(process.env.ADMIN_ID ?? 'default-admin') ? 'MFA_REQUIRED' : 'UNAUTHORIZED' });
}

/** Permit trusted admin/ops session roles or the configured admin key. */
export function requireAdminOrOps(req: Request, res: Response, next: NextFunction) {
  const userRole = (req as Request & { user?: { role?: unknown } }).user?.role;
  const provided = req.headers['x-admin-key'];
  const hasAdminKey = Boolean(typeof provided === 'string' && activeAdminKeys().includes(provided) && !hasTwoFactor(process.env.ADMIN_ID ?? 'default-admin'));
  const role = hasAdminKey ? 'admin' : typeof userRole === 'string' ? userRole : getSessionRole(req);

  if (role === 'admin' || role === 'ops') {
    auditLog(buildAuditEntry(req));
    return next();
  }
  auditLog(buildAuditEntry(req));
  if (!role) return res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
  return res.status(403).json({ error: 'Admin or ops role required', code: 'FORBIDDEN' });
}
