import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CORS_ORIGINS,
  buildCorsConfig,
  isCorsOriginAllowed,
  isCorsOriginAllowedByConfig,
  parseCorsOriginPattern,
  parseCorsOrigins,
} from './cors.js';

describe('parseCorsOrigins', () => {
  it('uses localhost when CORS_ORIGINS is not configured', () => {
    expect(parseCorsOrigins(undefined)).toEqual(DEFAULT_CORS_ORIGINS);
  });

  it('parses, trims, and de-duplicates configured origins', () => {
    expect(
      parseCorsOrigins(' https://app.solargrid.io,https://staging.solargrid.io, https://app.solargrid.io '),
    ).toEqual(['https://app.solargrid.io', 'https://staging.solargrid.io']);
  });

  it('rejects malformed origins before the server starts', () => {
    expect(() => parseCorsOrigins('https://app.solargrid.io,/bad-origin')).toThrow(/Invalid CORS_ORIGINS/);
    expect(() => parseCorsOrigins('https://app.solargrid.io/path')).toThrow(/without paths/);
  });
});

describe('isCorsOriginAllowed', () => {
  it('allows non-browser requests and configured origins only', () => {
    const allowed = ['http://localhost:3000'];
    expect(isCorsOriginAllowed(undefined, allowed)).toBe(true);
    expect(isCorsOriginAllowed('http://localhost:3000', allowed)).toBe(true);
    expect(isCorsOriginAllowed('https://attacker.example', allowed)).toBe(false);
  });
});

describe('parseCorsOriginPattern', () => {
  it('returns undefined when unset and compiles a valid regex', () => {
    expect(parseCorsOriginPattern(undefined)).toBeUndefined();
    expect(parseCorsOriginPattern('  ')).toBeUndefined();
    const pattern = parseCorsOriginPattern('^https://[a-z0-9-]+\\.preview\\.solargrid\\.io$');
    expect(pattern?.test('https://pr-42.preview.solargrid.io')).toBe(true);
  });

  it('rejects malformed patterns at startup', () => {
    expect(() => parseCorsOriginPattern('([')).toThrow(/Invalid FRONTEND_ORIGIN_PATTERN/);
  });
});

describe('buildCorsConfig', () => {
  it('supports a single origin', () => {
    const config = buildCorsConfig({ origins: 'https://app.solargrid.io' });
    expect(config.origins).toEqual(['https://app.solargrid.io']);
    expect(isCorsOriginAllowedByConfig('https://app.solargrid.io', config)).toBe(true);
    expect(isCorsOriginAllowedByConfig('https://evil.example', config)).toBe(false);
  });

  it('supports multiple comma-separated origins', () => {
    const config = buildCorsConfig({
      origins: 'https://app.solargrid.io, https://staging.solargrid.io',
    });
    expect(config.origins).toEqual(['https://app.solargrid.io', 'https://staging.solargrid.io']);
    expect(isCorsOriginAllowedByConfig('https://staging.solargrid.io', config)).toBe(true);
  });

  it('allows origins matching FRONTEND_ORIGIN_PATTERN', () => {
    const config = buildCorsConfig({
      origins: 'https://app.solargrid.io',
      pattern: '^https://[a-z0-9-]+\\.preview\\.solargrid\\.io$',
    });
    expect(isCorsOriginAllowedByConfig('https://pr-7.preview.solargrid.io', config)).toBe(true);
    expect(isCorsOriginAllowedByConfig('https://pr-7.evil.io', config)).toBe(false);
  });

  it('rejects wildcard "*" in production with a startup warning', () => {
    const warn = vi.fn();
    const config = buildCorsConfig({ origins: '*', isProduction: true, warn });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not allowed in production'));
    expect(config.origins).toEqual(DEFAULT_CORS_ORIGINS);
    expect(isCorsOriginAllowedByConfig('https://evil.example', config)).toBe(false);
  });

  it('allows wildcard "*" outside production', () => {
    const config = buildCorsConfig({ origins: '*', isProduction: false });
    expect(config.origins).toEqual(['*']);
    expect(isCorsOriginAllowedByConfig('https://anything.example', config)).toBe(true);
  });
});
