/**
 * Proof-of-concept Worker: forwards every request to ONE Marafiq API container.
 *
 * Authentication: the Pages /api proxy (apps/web/functions/api/[[path]].ts) adds
 * X-Origin-Secret to every request. This Worker checks it BEFORE the container is
 * started, so a caller without the secret cannot start the container or keep it awake.
 * It is the same secret the API checks itself (ORIGIN_PROXY_SECRET, apps/api origin lock),
 * and the header is forwarded unchanged, so the API checks it again.
 *
 * - No ORIGIN_PROXY_SECRET configured: generic 503, the container is not started.
 * - Header missing or wrong: 403 in the API's own error shape, the container is not started.
 * - No route is exempt, /api/v1/health included. Send the header when calling the Worker
 *   URL directly (README, check 7).
 * - The header value is never logged.
 */
import type { Env } from './env';
import { MarafiqApi, unavailable } from './marafiq-api';

// The Durable Object class must be exported from the Worker's main module.
export { MarafiqApi };

const ORIGIN_SECRET_HEADER = 'x-origin-secret';
const encoder = new TextEncoder();

const digest = (value: string) => crypto.subtle.digest('SHA-256', encoder.encode(value));

/**
 * Compares fixed-length digests, so the check takes the same time for any input (the API's
 * origin lock does the same). `crypto.subtle.timingSafeEqual` is a Workers-specific
 * function: README, "Not verified".
 */
async function hasValidOriginSecret(request: Request, secret: string): Promise<boolean> {
  const given = request.headers.get(ORIGIN_SECRET_HEADER);
  if (given === null) return false;
  const [givenDigest, expectedDigest] = await Promise.all([digest(given), digest(secret)]);
  return crypto.subtle.timingSafeEqual(givenDigest, expectedDigest);
}

function forbidden(): Response {
  return new Response(
    JSON.stringify({
      error: { code: 'forbidden', message: 'You do not have permission to do this' },
    }),
    { status: 403, headers: { 'Content-Type': 'application/json' } },
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.ORIGIN_PROXY_SECRET) {
      console.error('ORIGIN_PROXY_SECRET is not set; refusing every request');
      return unavailable();
    }
    if (!(await hasValidOriginSecret(request, env.ORIGIN_PROXY_SECRET))) return forbidden();
    return env.API.getByName('main').fetch(request);
  },
} satisfies ExportedHandler<Env>;
