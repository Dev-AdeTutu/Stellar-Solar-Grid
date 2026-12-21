const DEFAULT_CORS_ORIGINS = ['http://localhost:3000'];

export interface CorsConfig {
  origins: string[];
  pattern?: RegExp;
}

export interface CorsConfigOptions {
  /** Raw comma-separated origin list (FRONTEND_ORIGINS / CORS_ORIGINS). */
  origins?: string;
  /** Raw regex source for preview URLs (FRONTEND_ORIGIN_PATTERN). */
  pattern?: string;
  /** True when running in production (NODE_ENV === 'production'). */
  isProduction?: boolean;
  /** Optional sink for startup warnings. */
  warn?: (message: string) => void;
}

function isValidOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      Boolean(url.hostname) &&
      url.username === '' &&
      url.password === '' &&
      url.pathname === '/' &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

/** Parse and validate the comma-separated CORS_ORIGINS environment value. */
export function parseCorsOrigins(raw: string | undefined): string[] {
  if (!raw?.trim()) return [...DEFAULT_CORS_ORIGINS];

  const origins = [...new Set(raw.split(',').map((origin) => origin.trim()).filter(Boolean))];
  const invalid = origins.filter((origin) => !isValidOrigin(origin));
  if (invalid.length > 0) {
    throw new Error(
      `Invalid CORS_ORIGINS value(s): ${invalid.join(', ')}. Origins must be absolute http:// or https:// URLs without paths.`,
    );
  }

  return origins;
}

export function isCorsOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  return !origin || allowedOrigins.includes(origin);
}

/** Compile the FRONTEND_ORIGIN_PATTERN regex, rejecting malformed patterns at startup. */
export function parseCorsOriginPattern(raw: string | undefined): RegExp | undefined {
  if (!raw?.trim()) return undefined;
  try {
    return new RegExp(raw.trim());
  } catch (err) {
    throw new Error(
      `Invalid FRONTEND_ORIGIN_PATTERN value: ${raw}. ${(err as Error).message}`,
    );
  }
}

/**
 * Build the CORS allowlist from FRONTEND_ORIGINS (comma-separated) and
 * FRONTEND_ORIGIN_PATTERN (regex for preview URLs). Wildcard "*" is rejected
 * in production with a startup warning.
 */
export function buildCorsConfig(options: CorsConfigOptions): CorsConfig {
  const { origins: rawOrigins, pattern: rawPattern, isProduction = false, warn } = options;
  const warnFn = warn ?? ((message: string) => console.warn(message));

  let origins: string[];
  if (rawOrigins?.trim() === '*') {
    if (isProduction) {
      warnFn(
        'FRONTEND_ORIGINS="*" is not allowed in production; falling back to the default allowlist.',
      );
      origins = [...DEFAULT_CORS_ORIGINS];
    } else {
      origins = ['*'];
    }
  } else {
    origins = parseCorsOrigins(rawOrigins);
  }

  const pattern = parseCorsOriginPattern(rawPattern);
  return pattern ? { origins, pattern } : { origins };
}

/** Check an origin against an allowlist plus an optional regex pattern. */
export function isCorsOriginAllowedByConfig(
  origin: string | undefined,
  config: CorsConfig,
): boolean {
  if (!origin) return true;
  if (config.origins.includes('*')) return true;
  if (config.origins.includes(origin)) return true;
  return config.pattern ? config.pattern.test(origin) : false;
}

export { DEFAULT_CORS_ORIGINS };
