/**
 * Settings drift: the running container was started with other settings than the Worker now
 * has (a changed secret or variable, or a new image). Logs and results here name only the KIND
 * of drift, never a value or a fingerprint.
 */

export type Drift = 'none' | 'env' | 'image';
export type Compatibility = 'compatible' | 'incompatible' | 'unknown';

/**
 * Image drift wins: a different image (or one never recorded, as before this check existed)
 * is always treated as incompatible and the old container is never served.
 */
export function classifyDrift(input: {
  startedImage: string | undefined;
  currentImage: string;
  storedFingerprint: string | undefined;
  currentFingerprint: string;
}): Drift {
  if (input.startedImage !== input.currentImage) return 'image';
  if (input.storedFingerprint !== input.currentFingerprint) return 'env';
  return 'none';
}

const PROBE_PATH = '/api/v1/public/config';
export const PROBE_TIMEOUT_MS = 5_000;

type Port = { fetch(input: string, init?: RequestInit): Promise<Response> };

/**
 * Asks the RUNNING container whether it still accepts the Worker's CURRENT origin secret, using
 * the one public route that sits behind the origin lock (apps/api hardening.test.ts):
 *   200 with a JSON `languages` array  -> compatible
 *   403 with error.code "forbidden"    -> incompatible (it was started with another secret)
 *   anything else (timeout, network error, 5xx, 429, other status or body) -> unknown
 * Unknown is NOT treated as compatible: the caller fails closed.
 */
export async function probeCompatibility(port: Port, originSecret: string): Promise<Compatibility> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<'unknown'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('unknown');
    }, PROBE_TIMEOUT_MS);
  });
  const ask = async (): Promise<Compatibility> => {
    const response = await port.fetch(`http://container${PROBE_PATH}`, {
      headers: { 'X-Origin-Secret': originSecret },
      signal: controller.signal,
    });
    if (response.status !== 200 && response.status !== 403) {
      await response.body?.cancel();
      return 'unknown';
    }
    const body: unknown = await response.json();
    if (response.status === 200) {
      const languages = (body as { languages?: unknown } | null)?.languages;
      return Array.isArray(languages) ? 'compatible' : 'unknown';
    }
    const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
    return code === 'forbidden' ? 'incompatible' : 'unknown';
  };
  try {
    return await Promise.race([ask(), expired]);
  } catch {
    return 'unknown';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
