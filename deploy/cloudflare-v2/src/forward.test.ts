import { afterEach, describe, expect, it, vi } from 'vitest';
import { clampedMs, forwardTimeouts, type Env } from './env';
import {
  ForwardTimeoutError,
  gatewayTimeout,
  isLargeUpload,
  timeoutFor,
  withHeaderTimeout,
} from './forward';

const MIB = 1024 * 1024;
const LIMITS = { normal: 120_000, upload: 300_000 };
const post = (length: number | undefined, body: BodyInit | null = 'x') => {
  const headers = new Headers();
  if (length !== undefined) headers.set('content-length', String(length));
  return new Request('https://site.test/upload', { method: 'POST', headers, body });
};

afterEach(() => vi.useRealTimers());

describe('which limit applies', () => {
  it('uses the normal limit for GET, HEAD and small bodies', () => {
    expect(timeoutFor(new Request('https://site.test/'), LIMITS)).toBe(120_000);
    expect(timeoutFor(new Request('https://site.test/', { method: 'HEAD' }), LIMITS)).toBe(120_000);
    expect(timeoutFor(post(MIB - 1), LIMITS)).toBe(120_000);
    expect(timeoutFor(post(10), LIMITS)).toBe(120_000);
  });

  it('uses the upload limit for a body of 1 MiB or more, or of unknown size', () => {
    expect(timeoutFor(post(MIB), LIMITS)).toBe(300_000);
    expect(timeoutFor(post(20 * MIB), LIMITS)).toBe(300_000);
    expect(isLargeUpload(post(undefined))).toBe(true);
  });

  it('treats a POST with no body as a normal request', () => {
    expect(timeoutFor(post(undefined, null), LIMITS)).toBe(120_000);
  });
});

describe('the clamped timeout settings', () => {
  it('defaults to 120 s and 300 s', () => {
    expect(forwardTimeouts({} as Env)).toEqual({ normal: 120_000, upload: 300_000 });
  });

  it('clamps to 10 s..600 s and ignores anything that is not a whole number', () => {
    expect(clampedMs('1', 5, 10_000, 600_000)).toBe(10_000);
    expect(clampedMs('99999999', 5, 10_000, 600_000)).toBe(600_000);
    expect(clampedMs('45000', 5, 10_000, 600_000)).toBe(45_000);
    for (const bad of [undefined, '', 'abc', '-5', '1.5', '1e5', '10s']) {
      expect(clampedMs(bad, 777, 10_000, 600_000)).toBe(777);
    }
    const env = { FORWARD_TIMEOUT_MS: '20000', FORWARD_UPLOAD_TIMEOUT_MS: '1' } as unknown as Env;
    expect(forwardTimeouts(env)).toEqual({ normal: 20_000, upload: 10_000 });
  });
});

describe('withHeaderTimeout', () => {
  it('times out when no headers arrive, even if the abort signal is ignored', async () => {
    vi.useFakeTimers();
    const pending = withHeaderTimeout(() => new Promise<Response>(() => undefined), 10_000);
    const assertion = expect(pending).rejects.toBeInstanceOf(ForwardTimeoutError);
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });

  it('aborts the request it was sent with', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const pending = withHeaderTimeout((s) => {
      signal = s;
      return new Promise<Response>(() => undefined);
    }, 10_000);
    const assertion = expect(pending).rejects.toBeInstanceOf(ForwardTimeoutError);
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(signal?.aborted).toBe(true);
  });

  it('reports a rejection caused by the abort as a timeout', async () => {
    vi.useFakeTimers();
    const pending = withHeaderTimeout(
      (signal) =>
        new Promise<Response>((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
      10_000,
    );
    const assertion = expect(pending).rejects.toBeInstanceOf(ForwardTimeoutError);
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });

  it('covers the wait for headers only: a body that arrives later is not cut off', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const response = await withHeaderTimeout(async (s) => {
      signal = s;
      return new Response('slow body');
    }, 10_000);
    await vi.advanceTimersByTimeAsync(60_000); // long after the headers
    expect(signal?.aborted).toBe(false); // the timer was cleared when they arrived
    expect(await response.text()).toBe('slow body');
  });

  it('passes other errors through unchanged', async () => {
    await expect(
      withHeaderTimeout(() => Promise.reject(new TypeError('network')), 10_000),
    ).rejects.toThrow('network');
  });

  it('answers a timeout with 504 in the API error shape', async () => {
    const response = gatewayTimeout();
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({
      error: { code: 'gateway_timeout', message: 'The server took too long to respond' },
    });
  });
});
