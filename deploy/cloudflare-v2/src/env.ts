import type { MarafiqApi } from './marafiq-api';

/**
 * The Worker's bindings and secrets. Every secret is set with
 * `npx wrangler secret put <NAME>` (README). Names match apps/api/src/config/env.ts.
 */
export interface Env {
  API: DurableObjectNamespace<MarafiqApi>;

  // Required: the API refuses to start in production without them.
  MONGODB_URI: string;
  JWT_SECRET: string;
  JWT_REFRESH_SECRET: string;
  TOTP_ENC_KEY: string;
  ORIGIN_PROXY_SECRET: string;
  PUBLIC_SITE_URL: string;
  R2_ENDPOINT: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  R2_BUCKET: string;
  RESEND_API_KEY: string;
  MAIL_FROM: string;

  // Optional. The first admin needs SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD on the first
  // start; delete SEED_ADMIN_PASSWORD afterwards and restart the container (README).
  /**
   * The only AI provider this PoC supports. EXTRACTION_PROVIDER is not passed, so the API
   * keeps its default (Claude). Reading rate sheets with AI needs this; checks 9 and 10 do not.
   */
  ANTHROPIC_API_KEY?: string;
  SEED_ADMIN_EMAIL?: string;
  SEED_ADMIN_PASSWORD?: string;
  SENTRY_DSN?: string;
  /** Overrides the default of 2 once the real number of proxy hops is measured (README check 14). */
  TRUST_PROXY_HOPS?: string;
  /**
   * Worker-only timeouts (src/forward.ts). Plain variables, deliberately NOT in REQUIRED or
   * OPTIONAL below, so they never reach the container or its settings fingerprint: changing one
   * must not restart the container.
   */
  FORWARD_TIMEOUT_MS?: string;
  FORWARD_UPLOAD_TIMEOUT_MS?: string;
}

const REQUIRED = [
  'MONGODB_URI',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'TOTP_ENC_KEY',
  'ORIGIN_PROXY_SECRET',
  'PUBLIC_SITE_URL',
  'R2_ENDPOINT',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET',
  'RESEND_API_KEY',
  'MAIL_FROM',
] as const;

const OPTIONAL = [
  'ANTHROPIC_API_KEY',
  'SEED_ADMIN_EMAIL',
  'SEED_ADMIN_PASSWORD',
  'SENTRY_DSN',
] as const;

/** A whole number of milliseconds from a variable, kept within [min, max]; `fallback` if unusable. */
export function clampedMs(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !/^\s*\d+\s*$/.test(value)) return fallback;
  return Math.min(max, Math.max(min, Number(value)));
}

export const FORWARD_TIMEOUT_DEFAULT_MS = 120_000;
export const FORWARD_UPLOAD_TIMEOUT_DEFAULT_MS = 300_000;

/** How long to wait for response headers: `normal` for most requests, `upload` for large bodies. */
export function forwardTimeouts(env: Env): { normal: number; upload: number } {
  return {
    normal: clampedMs(env.FORWARD_TIMEOUT_MS, FORWARD_TIMEOUT_DEFAULT_MS, 10_000, 600_000),
    upload: clampedMs(
      env.FORWARD_UPLOAD_TIMEOUT_MS,
      FORWARD_UPLOAD_TIMEOUT_DEFAULT_MS,
      10_000,
      600_000,
    ),
  };
}

/** Names (never values) of required secrets that are not set. */
export function missingSecrets(env: Env): string[] {
  return REQUIRED.filter((name) => !env[name]);
}

/**
 * What the container receives. Set once, when the container starts: a running container
 * keeps its start-up values, and a changed secret applies on the next start.
 */
export function containerEnv(env: Env): Record<string, string> {
  const values: Record<string, string> = {
    NODE_ENV: 'production',
    TRUST_PROXY_HOPS: env.TRUST_PROXY_HOPS || '2',
  };
  for (const name of [...REQUIRED, ...OPTIONAL]) {
    const value = env[name];
    if (value) values[name] = value;
  }
  return values;
}

/**
 * A SHA-256 hex digest of the given settings, in a fixed key order. The restart throttle
 * stores this (never the settings themselves) with a failed start, so changing a secret, a
 * variable or the image clears the failure count: the fix is tried at once.
 */
export async function fingerprint(settings: Record<string, string>): Promise<string> {
  const text = Object.keys(settings)
    .sort()
    .map((key) => `${key}=${settings[key]}`)
    .join('\n');
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
