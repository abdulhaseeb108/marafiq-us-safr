import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { containerEnv, fingerprint, type Env } from './env';
import { MarafiqApi } from './marafiq-api';
import type { RestartRecord } from './restart';

const SECRET_DETAIL = 'mongodb+srv://user:hunter2@cluster.example/db';
const MINUTE = 60_000;

const ENV = {
  MONGODB_URI: 'm',
  JWT_SECRET: 'j',
  JWT_REFRESH_SECRET: 'r',
  TOTP_ENC_KEY: 't',
  ORIGIN_PROXY_SECRET: 'o',
  PUBLIC_SITE_URL: 'https://example.test',
  R2_ENDPOINT: 'e',
  R2_ACCESS_KEY_ID: 'a',
  R2_SECRET_ACCESS_KEY: 's',
  R2_BUCKET: 'b',
  RESEND_API_KEY: 'k',
  MAIL_FROM: 'f',
} as unknown as Env;

type Settle = (how: 'resolve' | 'reject') => void;

interface FakeContainer {
  running: boolean;
  images: { base: string };
  start: ReturnType<typeof vi.fn>;
  setInactivityTimeout: ReturnType<typeof vi.fn>;
  signal: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  /** Every monitor() call, oldest first, so a test can settle an OLDER container's monitor. */
  monitor: ReturnType<typeof vi.fn>;
  monitors: Settle[];
  /** What the container answers to anything sent through getTcpPort(). */
  portFetch: Mock<(input?: unknown, init?: unknown) => Promise<Response>>;
  getTcpPort: () => { fetch: (input?: unknown, init?: unknown) => Promise<Response> };
}

interface Harness {
  api: MarafiqApi;
  store: Map<string, unknown>;
  container: FakeContainer;
  /** The container stops; the newest monitor reports it. */
  exit(how?: 'resolve' | 'reject'): void;
  /** Only the monitor attached `index`th reports: the container's own state is left alone. */
  settleMonitor(index: number, how?: 'resolve' | 'reject'): void;
  /** Lets the Durable Object's background work finish (monitors may stay pending). */
  settle(): Promise<void>;
  request(init?: RequestInit): Promise<Response>;
  alarm(): Promise<void>;
  /** Makes a put() throw when this returns true for the keys being written. */
  hooks: {
    failPut?: (keys: string[]) => boolean;
    /** A put() waits for this to settle before it writes (holds a section open). */
    pausePut?: (keys: string[]) => Promise<void> | undefined;
    /** Every write, in order: put:a,b or delete:key. */
    writes?: string[];
    failSetAlarm?: boolean;
    failDeleteAlarm?: boolean;
  };
}

function newContainer(): FakeContainer {
  const monitors: Settle[] = [];
  const container: FakeContainer = {
    running: false,
    images: { base: 'image:1' },
    start: vi.fn(() => {
      container.running = true;
    }),
    setInactivityTimeout: vi.fn(async () => undefined),
    signal: vi.fn(),
    // destroy() stops the container, as SIGKILL does; its monitor reports it.
    destroy: vi.fn(async () => {
      container.running = false;
      monitors.at(-1)?.('resolve');
    }),
    monitors,
    monitor: vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          monitors.push((how) => (how === 'resolve' ? resolve() : reject(new Error('exited'))));
        }),
    ),
    portFetch: vi.fn(
      async (_input?: unknown, _init?: unknown) => new Response('ok', { status: 200 }),
    ),
    getTcpPort: () => ({ fetch: (input, init) => container.portFetch(input, init) }),
  };
  return container;
}

/**
 * A Durable Object with fake storage and a fake container. Passing `shared` builds a second
 * object over the SAME storage and container, as after an eviction: in-memory state is lost.
 */
function build(shared?: Pick<Harness, 'store' | 'container'>, env: Env = ENV): Harness {
  const store = shared?.store ?? new Map<string, unknown>();
  const container = shared?.container ?? newContainer();
  const hooks: Harness['hooks'] = {};

  const ctx = {
    container,
    storage: {
      get: async (key: string) => store.get(key),
      delete: async (key: string) => {
        hooks.writes?.push(`delete:${key}`);
        return store.delete(key);
      },
      getAlarm: async () => (store.get('#alarm') as number | undefined) ?? null,
      setAlarm: async (at: number | Date) => {
        if (hooks.failSetAlarm) throw new Error('alarm fault');
        store.set('#alarm', Number(at));
      },
      deleteAlarm: async () => {
        if (hooks.failDeleteAlarm) throw new Error('alarm fault');
        store.delete('#alarm');
      },
      put: async (key: string | Record<string, unknown>, value?: unknown) => {
        const keys = typeof key === 'string' ? [key] : Object.keys(key);
        hooks.writes?.push(`put:${keys.join(',')}`);
        await hooks.pausePut?.(keys);
        if (hooks.failPut?.(keys)) throw new Error('storage fault');
        if (typeof key === 'string') store.set(key, value);
        else for (const [name, entry] of Object.entries(key)) store.set(name, entry);
      },
    },
    waitUntil: (_promise: Promise<unknown>) => undefined,
  } as unknown as DurableObjectState;

  const api = new MarafiqApi(ctx, env);
  return {
    api,
    store,
    container,
    exit: (how = 'resolve') => {
      container.running = false;
      container.monitors.at(-1)?.(how);
    },
    settleMonitor: (index, how = 'resolve') => container.monitors[index]?.(how),
    settle: async () => {
      for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
    },
    request: (init) => api.fetch(new Request('https://site.test/api/v1/public/config', init)),
    alarm: () => api.alarm(),
    hooks,
  };
}

const failures = (h: Harness) => (h.store.get('failures') as number | undefined) ?? 0;
const retryAfter = (response: Response) => Number(response.headers.get('Retry-After'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-06T10:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MarafiqApi start-up errors (F-03)', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    vi.spyOn(console, 'error').mockImplementation(
      (line: unknown) => void logged.push(String(line)),
    );
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logged.push(String(line)));
  });

  it('applies the cooldown after a start() that throws, and does not start again inside it', async () => {
    const h = build();
    h.container.start.mockImplementation(() => {
      throw new Error('boom');
    });

    const first = await h.request();
    expect(first.status).toBe(503);
    expect(retryAfter(first)).toBe(30);

    // Inside the cooldown no further start() is attempted, and the wait shrinks as time passes.
    vi.setSystemTime(Date.now() + 10_000);
    const second = await h.request();
    expect(second.status).toBe(503);
    expect(retryAfter(second)).toBe(20);
    expect(h.container.start).toHaveBeenCalledTimes(1);
  });

  it('doubles the wait for each further failed start, as for an early exit', async () => {
    const h = build();
    h.container.start.mockImplementation(() => {
      throw new Error('boom');
    });
    await h.request();
    vi.setSystemTime(Date.now() + 31_000);
    const again = await h.request();

    expect(h.container.start).toHaveBeenCalledTimes(2);
    expect(retryAfter(again)).toBe(60);
  });

  it('keeps error details out of the logs, for a failed start and a failed timeout call', async () => {
    const failedStart = build();
    failedStart.container.start.mockImplementation(() => {
      throw new Error(SECRET_DETAIL);
    });
    const failedTimeout = build();
    failedTimeout.container.setInactivityTimeout.mockRejectedValue(new Error(SECRET_DETAIL));

    expect((await failedStart.request()).status).toBe(503);
    expect((await failedTimeout.request()).status).toBe(503);

    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toContain('hunter2');
    expect(logged.join('\n')).not.toContain(SECRET_DETAIL);
  });

  it('applies the cooldown after an early exit reported by monitor()', async () => {
    const h = build();
    expect((await h.request()).status).toBe(200); // started and ready
    h.exit('reject');
    await h.settle();

    const next = await h.request();
    expect(next.status).toBe(503);
    expect(retryAfter(next)).toBe(30);
    expect(h.container.start).toHaveBeenCalledTimes(1);
  });

  it('is not ready when setInactivityTimeout() fails, and tries again on the next request', async () => {
    const h = build();
    h.container.setInactivityTimeout.mockRejectedValueOnce(new Error('nope'));

    const first = await h.request();
    expect(first.status).toBe(503);
    expect(h.container.setInactivityTimeout).toHaveBeenCalledTimes(1);
    // Not counted as a failed start: the container itself is fine.
    expect(failures(h)).toBe(0);

    const second = await h.request();
    expect(second.status).toBe(200);
    expect(h.container.setInactivityTimeout).toHaveBeenCalledTimes(2);
    expect(h.container.start).toHaveBeenCalledTimes(1);
  });
});

describe('MarafiqApi missed exits (F-02)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  /**
   * A container that was started `ageMs` ago and has ended without the monitor seeing it
   * (the Durable Object was evicted). `failuresBefore` is the count it left behind.
   */
  async function endedWhileEvicted(ageMs: number, failuresBefore = 0): Promise<Harness> {
    const h = build();
    h.store.set('startedAt', Date.now() - ageMs);
    // The settings that start used: unchanged settings keep the failure count.
    h.store.set(
      'settingsFingerprint',
      await fingerprint({ ...containerEnv(ENV), '#image': h.container.images.base }),
    );
    if (failuresBefore > 0) h.store.set('failures', failuresBefore);
    h.container.running = false;
    return h;
  }

  it('treats a container that ran for hours and ended unseen as a normal stop: starts at once', async () => {
    const h = await endedWhileEvicted(3 * 60 * MINUTE, 3);

    const response = await h.request();

    expect(response.status).toBe(200);
    expect(h.container.start).toHaveBeenCalledTimes(1);
    expect(failures(h)).toBe(0); // the stale count of earlier failures is cleared too
  });

  it('decides from the start time alone, not from any record of when it was last used', async () => {
    const h = await endedWhileEvicted(3 * 60 * MINUTE);
    // A leftover from an earlier build, one minute after the start: it must not matter.
    h.store.set('lastSeenAt', Date.now() - 3 * 60 * MINUTE + MINUTE);

    expect((await h.request()).status).toBe(200);
    expect(h.container.start).toHaveBeenCalledTimes(1);
  });

  it('counts a container that ended within five minutes of starting as a failed start', async () => {
    const h = await endedWhileEvicted(2 * MINUTE);

    const response = await h.request();

    expect(response.status).toBe(503);
    expect(retryAfter(response)).toBe(30);
    expect(h.container.start).not.toHaveBeenCalled();
  });

  it('does not count the same missed exit again on later requests', async () => {
    const h = await endedWhileEvicted(2 * MINUTE);
    await h.request();
    vi.setSystemTime(Date.now() + 31_000); // cooldown over
    const later = await h.request();

    expect(failures(h)).toBe(1);
    expect(later.status).toBe(200); // started again, as a one-failure cooldown allows
    expect(h.container.start).toHaveBeenCalledTimes(1);
  });

  it('records the next lifecycle on its own after a missed exit', async () => {
    const h = await endedWhileEvicted(3 * 60 * MINUTE);
    expect((await h.request()).status).toBe(200); // the missed exit is reconciled; a new start

    h.exit('reject'); // the new container dies at once, and its monitor sees it
    await h.settle();

    const next = await h.request();
    expect(next.status).toBe(503); // counted as a failed start of the NEW container
    expect(retryAfter(next)).toBe(30);
    expect(failures(h)).toBe(1);
  });

  it('does not count an exit the monitor already recorded', async () => {
    const h = build();
    await h.request(); // started and ready
    h.exit('reject'); // the monitor sees it and records it
    await h.settle();
    expect(failures(h)).toBe(1);

    vi.setSystemTime(Date.now() + 31_000); // cooldown over
    await h.request(); // reconciliation runs again: it must find the exit already recorded

    expect(failures(h)).toBe(1);
    expect(h.container.start).toHaveBeenCalledTimes(2);
  });

  it('records once when the monitor and a new request race', async () => {
    const h = build();
    await h.request();
    h.exit('resolve');
    const raced = h.request(); // arrives before the monitor has finished recording
    await raced;
    await h.settle();

    expect(failures(h)).toBe(1);
  });

  it('does not treat an eviction of a still-running container as an exit', async () => {
    const first = build();
    await first.request(); // running and ready
    const evicted = build({ store: first.store, container: first.container });

    const response = await evicted.request();

    expect(response.status).toBe(200);
    expect(first.container.start).toHaveBeenCalledTimes(1);
    expect(failures(evicted)).toBe(0);
  });
});

describe('MarafiqApi late monitor reports (lifecycle identity)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('a late report from the old container cannot affect the new one', async () => {
    const h = build();
    await h.request(); // container 1 starts
    vi.setSystemTime(Date.now() + 10 * MINUTE); // it lives long enough to count as stable

    // It stops, and a request is handled before its monitor has reported anything.
    h.container.running = false;
    const restarted = await h.request();
    expect(restarted.status).toBe(200);
    expect(h.container.start).toHaveBeenCalledTimes(2); // container 2 is running
    expect(h.container.monitor).toHaveBeenCalledTimes(2); // and is watched on its own

    // Now container 1's monitor reports, late.
    h.settleMonitor(0, 'resolve');
    await h.settle();

    // Container 2 is untouched: no failure counted, still served without a restart.
    expect(failures(h)).toBe(0);
    expect((await h.request()).status).toBe(200);
    expect(h.container.start).toHaveBeenCalledTimes(2);

    // And container 2's own early exit is still recorded, so the throttle is not blinded.
    h.exit('reject');
    await h.settle();
    const next = await h.request();
    expect(next.status).toBe(503);
    expect(retryAfter(next)).toBe(30);
  });

  it('after a Durable Object restart, the running container is counted once however many monitors report', async () => {
    const first = build();
    await first.request(); // container running, monitored by the first object
    const evicted = build({ store: first.store, container: first.container });
    expect(first.container.monitor).toHaveBeenCalledTimes(2); // the restart attaches its own

    first.container.running = false;
    first.container.monitors.at(-1)?.('reject'); // the restarted object's monitor reports
    await evicted.settle();
    first.container.monitors.at(0)?.('reject'); // the first object's monitor reports too
    await evicted.settle();

    expect(failures(evicted)).toBe(1); // one container, counted once
  });
});

// ---------------------------------------------------------------------------------------------
// F-04A: forward timeout, settings drift, controlled restart, endedLifecycles
// ---------------------------------------------------------------------------------------------

const CHANGED = { ...ENV, JWT_SECRET: 'rotated-secret-value' } as unknown as Env;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const COMPATIBLE = () => json(200, { languages: ['en', 'ur'] });
const record = (h: Harness) => h.store.get('restart') as RestartRecord | undefined;
const isProbe = (call: unknown[]) =>
  typeof call[0] === 'string' && call[0].includes('/api/v1/public/config');
const probes = (h: Harness) => h.container.portFetch.mock.calls.filter(isProbe).length;
/** Requests that were really forwarded to the container (a Request object, not a probe). */
const proxied = (h: Harness) =>
  h.container.portFetch.mock.calls.filter((call) => call[0] instanceof Request).length;

/** What the container answers when the Worker probes it; everything else is a plain 200. */
function probeAnswers(h: Harness, answer: () => Promise<Response> | Response) {
  h.container.portFetch.mockImplementation(async (input: unknown) =>
    typeof input === 'string' && input.includes('/api/v1/public/config')
      ? answer()
      : new Response('ok', { status: 200 }),
  );
}

/** A container that has been serving for ten minutes (stable). */
async function healthy(): Promise<Harness> {
  const h = build();
  expect((await h.request()).status).toBe(200);
  await h.settle();
  vi.setSystemTime(Date.now() + 10 * MINUTE);
  return h;
}

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
const step = async (h: Harness, ms: number) => {
  advance(ms);
  await h.alarm();
};
/** A destroy() that does not stop the container, so the restart cannot complete. */
const destroyFails = (h: Harness) => h.container.destroy.mockImplementation(async () => undefined);
/** From the first request that finds drift to the first stuck retry. */
async function toStuck(h: Harness): Promise<void> {
  await h.request(); // finds the drift, signals
  await step(h, 31_000); // grace over: destroy attempt 1
  await step(h, 5_000); // 2
  await step(h, 5_000); // 3
  await step(h, 5_000); // attempts used up: classify, stuck
}

describe('forwarded request timeout (F-04A)', () => {
  it('answers 504 in the API error shape when no headers arrive, and leaves readiness alone', async () => {
    const h = build(undefined, { ...ENV, FORWARD_TIMEOUT_MS: '10000' } as unknown as Env);
    expect((await h.request()).status).toBe(200);
    vi.useFakeTimers();
    try {
      h.container.portFetch.mockImplementation(() => new Promise<Response>(() => undefined));
      const pending = h.request();
      await vi.advanceTimersByTimeAsync(10_000);
      const response = await pending;
      expect(response.status).toBe(504);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'gateway_timeout',
      );
    } finally {
      vi.useFakeTimers({ toFake: ['Date'] });
    }
    h.container.portFetch.mockImplementation(async () => new Response('ok', { status: 200 }));
    expect((await h.request()).status).toBe(200); // still ready: no restart, no new start
    expect(h.container.start).toHaveBeenCalledTimes(1);
    expect(h.container.signal).not.toHaveBeenCalled();
  });
});

describe('settings drift and the controlled restart (F-04A)', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    vi.spyOn(console, 'error').mockImplementation(
      (line: unknown) => void logged.push(String(line)),
    );
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logged.push(String(line)));
  });

  it('does nothing when the settings are unchanged', async () => {
    const h = await healthy();
    const same = build(h);
    expect((await same.request()).status).toBe(200);
    expect(h.container.signal).not.toHaveBeenCalled();
    expect(record(same)).toBeUndefined();
  });

  it('environment drift: 503 at once, SIGTERM, 30 s grace, destroy, then the next request starts it', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    probeAnswers(e, COMPATIBLE);

    const first = await e.request();
    expect(first.status).toBe(503);
    expect(h.container.signal).toHaveBeenCalledWith(15);
    expect(h.container.destroy).not.toHaveBeenCalled();
    expect(record(e)).toMatchObject({
      phase: 'destroying',
      reason: 'settings',
      imageChanged: false,
    });
    expect(proxied(h)).toBe(1); // only the very first request, before the drift

    await step(e, 29_000);
    expect(h.container.destroy).not.toHaveBeenCalled(); // still inside the grace period
    await step(e, 2_000);
    expect(h.container.destroy).toHaveBeenCalledTimes(1);
    expect(record(e)).toBeUndefined(); // end confirmed, record cleared
    expect(h.container.start).toHaveBeenCalledTimes(1); // the ALARM never starts

    const next = await e.request();
    expect(next.status).toBe(200);
    expect(h.container.start).toHaveBeenCalledTimes(2);
    expect(failures(e)).toBe(0); // changed settings: the old container's age is not held against it
  });

  it('keeps secret values and fingerprints out of the logs, naming only the kind of drift', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    probeAnswers(e, COMPATIBLE);
    await toStuck(e); // not destroyable: exercises every log line
    await e.request();
    const all = logged.join('\n');
    expect(all).toContain('drift: env');
    expect(all).not.toContain('rotated-secret-value');
    expect(all).not.toMatch(/[0-9a-f]{64}/);
  });

  it('image drift: 503 at once and the old image is not served, even if it would be compatible', async () => {
    const h = await healthy();
    h.container.images.base = 'image:2';
    const e = build(h);
    probeAnswers(e, COMPATIBLE);
    const before = proxied(h);
    expect((await e.request()).status).toBe(503);
    expect(proxied(h)).toBe(before);
    expect(probes(h)).toBe(0); // no probe can change an image change
    expect(logged.join('\n')).toContain('drift: image');
    expect(h.container.signal).toHaveBeenCalledWith(15);
  });
  it('image drift stuck: 503 with 60 s, never proxied, never probed', async () => {
    const h = await healthy();
    h.container.images.base = 'image:2';
    const e = build(h);
    probeAnswers(e, COMPATIBLE);
    destroyFails(h);
    const before = proxied(h);
    await toStuck(e);
    expect(record(e)).toMatchObject({ phase: 'stuck', class: 'image', schedule: 'strict' });
    const response = await e.request();
    expect(response.status).toBe(503);
    expect(retryAfter(response)).toBe(60);
    expect(proxied(h)).toBe(before);
    expect(probes(h)).toBe(0);
  });

  it('a missing startedImage counts as image drift', async () => {
    const h = await healthy();
    h.store.delete('startedImage');
    const e = build(h);
    probeAnswers(e, COMPATIBLE);
    expect((await e.request()).status).toBe(503);
    expect(record(e)).toMatchObject({ imageChanged: true, class: 'image' });
    expect(h.container.signal).toHaveBeenCalledWith(15);
  });

  it('stuck + environment-only + probe compatible keeps serving the old container, signalled once', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    probeAnswers(e, COMPATIBLE);
    destroyFails(h);
    await toStuck(e);
    expect(record(e)).toMatchObject({ phase: 'stuck', class: 'compatible', schedule: 'serve-old' });
    const before = proxied(h);
    expect((await e.request()).status).toBe(200);
    expect((await e.request()).status).toBe(200);
    expect(proxied(h)).toBe(before + 2);
    expect(h.container.signal).toHaveBeenCalledTimes(1); // no loop of restarts
    expect(h.container.start).toHaveBeenCalledTimes(1);
  });

  it('a class flip to incompatible stops serving and resets the retry count', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    probeAnswers(e, COMPATIBLE);
    destroyFails(h);
    await toStuck(e);
    expect(record(e)?.stuckRetries).toBe(1);
    await step(e, 5 * MINUTE); // serve-old schedule: the next try is five minutes on
    expect(record(e)).toMatchObject({ class: 'compatible', stuckRetries: 2 });

    probeAnswers(e, () => json(403, { error: { code: 'forbidden', message: 'x' } }));
    await step(e, 5 * MINUTE);
    expect(record(e)).toMatchObject({ class: 'incompatible', schedule: 'strict', stuckRetries: 1 });
    const before = proxied(h);
    expect((await e.request()).status).toBe(503);
    expect(proxied(h)).toBe(before);
    // strict schedule: 60 s apart
    expect((record(e)?.nextRetryAt ?? 0) - Date.now()).toBe(60_000);
  });

  it.each([
    ['403 with another code', () => json(403, { error: { code: 'origin' } })],
    ['a 500', () => json(500, {})],
    ['a 429', () => json(429, {})],
    ['a 200 without languages', () => json(200, { ok: true })],
    ['a 200 that is not JSON', () => new Response('<html>', { status: 200 })],
    ['a network error', () => Promise.reject(new Error('reset'))],
  ])('an unknown probe answer (%s) fails closed: 503 and no proxying', async (_name, answer) => {
    const h = await healthy();
    const e = build(h, CHANGED);
    probeAnswers(e, answer);
    destroyFails(h);
    await toStuck(e);
    expect(record(e)).toMatchObject({ class: 'unknown', schedule: 'strict' });
    const before = proxied(h);
    expect((await e.request()).status).toBe(503);
    expect(proxied(h)).toBe(before);
  });

  it('retries destroy up to three times, 5 s apart, and counts them before trying', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    probeAnswers(e, COMPATIBLE);
    destroyFails(h);
    await e.request();
    await step(e, 31_000);
    expect(record(e)).toMatchObject({ destroyAttempts: 1 });
    await step(e, 1_000); // too early
    expect(h.container.destroy).toHaveBeenCalledTimes(1);

    // The object is evicted: the count and the next time are in storage.
    const again = build(h, CHANGED);
    await step(again, 4_000);
    expect(h.container.destroy).toHaveBeenCalledTimes(2);
    expect(record(again)).toMatchObject({ destroyAttempts: 2 });
  });

  it('a failed signal still ends in destroy after the grace period', async () => {
    const h = await healthy();
    h.container.signal.mockImplementation(() => {
      throw new Error('no signal');
    });
    const e = build(h, CHANGED);
    expect((await e.request()).status).toBe(503);
    await step(e, 31_000);
    expect(h.container.destroy).toHaveBeenCalledTimes(1);
    expect(record(e)).toBeUndefined();
  });

  it('a failed destroy is logged by name only and retried', async () => {
    const h = await healthy();
    h.container.destroy.mockImplementation(async () => {
      throw new Error(SECRET_DETAIL);
    });
    const e = build(h, CHANGED);
    await e.request();
    await step(e, 31_000);
    expect(logged.join('\n')).toContain('could not stop the container: Error');
    expect(logged.join('\n')).not.toContain('hunter2');
    expect(record(e)?.destroyAttempts).toBe(1);
  });

  it('requests nudge a pending restart at most once every 5 s', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    destroyFails(h);
    await e.request();
    advance(31_000);
    await e.request(); // nudges: destroy attempt 1
    await e.request(); // too soon to nudge again
    expect(h.container.destroy).toHaveBeenCalledTimes(1);
    advance(5_000);
    await e.request();
    expect(h.container.destroy).toHaveBeenCalledTimes(2);
  });

  it('a request never starts a container while the restart record exists', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    destroyFails(h);
    await e.request();
    h.container.running = false; // stopped, but its end cannot be recorded
    e.hooks.failPut = (keys) => keys.includes('exitRecordedFor');
    advance(31_000);
    const blocked = await e.request();
    expect(blocked.status).toBe(503);
    expect(retryAfter(blocked)).toBe(60);
    expect(h.container.start).toHaveBeenCalledTimes(1);
    expect(record(e)).toMatchObject({ phase: 'awaiting-confirm' });
    expect(logged.join('\n')).toContain('could not reconcile');

    e.hooks.failPut = undefined; // the store works again
    advance(61_000);
    const recovered = await e.request(); // confirms, clears, and carries on into a normal start
    expect(recovered.status).toBe(200);
    expect(record(e)).toBeUndefined();
    expect(h.container.start).toHaveBeenCalledTimes(2);
  });

  it('after an eviction mid-teardown with the container stopped: reconcile, record, clear, no start', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    await e.request(); // signalled
    h.container.running = false; // it stopped while the object was evicted: no monitor saw it
    const resumed = build(h, CHANGED);
    await step(resumed, 1_000);
    expect(record(resumed)).toBeUndefined();
    expect(h.container.start).toHaveBeenCalledTimes(1); // the alarm did not start it
    expect(h.container.destroy).not.toHaveBeenCalled();
    expect((await resumed.request()).status).toBe(200);
    expect(h.container.start).toHaveBeenCalledTimes(2);
  });

  it('never signals or destroys a container other than the one the record names', async () => {
    const h = await healthy();
    const current = h.store.get('startedAt') as number;
    const stale: RestartRecord = {
      lifecycle: current - 1,
      reason: 'settings',
      phase: 'destroying',
      since: Date.now(),
      destroyAttempts: 0,
      stuckRetries: 0,
      schedule: 'strict',
      nextRetryAt: 0,
      class: 'unknown',
      imageChanged: false,
    };
    h.store.set('restart', stale);
    const e = build(h);
    await step(e, 1_000);
    expect(h.container.signal).not.toHaveBeenCalled();
    expect(h.container.destroy).not.toHaveBeenCalled();
    expect(record(e)?.phase).toBe('awaiting-confirm'); // its end is not on record: 503, not cleared
    expect((await e.request()).status).toBe(503);

    h.store.set('endedLifecycles', [current - 1]); // now it is on record
    await step(e, 61_000);
    expect(record(e)).toBeUndefined();
    expect(h.container.signal).not.toHaveBeenCalled();
    expect(h.container.destroy).not.toHaveBeenCalled();
  });

  it('ensureReady itself refuses to start a container while a record exists', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    await e.request(); // restart begins
    h.container.running = false;
    const gate = e.api as unknown as { ensureReady(): Promise<{ ready: boolean }> };
    expect((await gate.ensureReady()).ready).toBe(false);
    expect(h.container.start).toHaveBeenCalledTimes(1);
  });
  it('the alarm does nothing when there is no restart record', async () => {
    const h = await healthy();
    h.container.running = false;
    const e = build(h);
    await step(e, MINUTE);
    expect(h.container.start).toHaveBeenCalledTimes(1);
    expect(h.container.destroy).not.toHaveBeenCalled();
  });
});

describe('endedLifecycles (F-04A)', () => {
  it('is written in the same put as exitRecordedFor: a failing put changes neither', async () => {
    const h = build();
    await h.request();
    const startedAt = h.store.get('startedAt') as number;
    advance(10 * MINUTE);
    h.hooks.failPut = (keys) =>
      keys.includes('exitRecordedFor') || keys.includes('endedLifecycles');
    h.exit('resolve');
    await h.settle();
    expect(h.store.get('exitRecordedFor')).toBeUndefined();
    expect(h.store.get('endedLifecycles')).toBeUndefined();

    h.hooks.failPut = undefined;
    expect((await h.request()).status).toBe(200); // reconciles, then starts again
    expect(h.store.get('endedLifecycles')).toEqual([startedAt]);
    expect(h.store.get('exitRecordedFor')).toBe(startedAt);
  });

  it('a late monitor from an older container changes neither the list nor the new lifecycle', async () => {
    const h = build();
    await h.request();
    const first = h.store.get('startedAt') as number;
    advance(10 * MINUTE);
    h.container.running = false;
    expect((await h.request()).status).toBe(200); // container 2; container 1's end reconciled
    const second = h.store.get('startedAt') as number;
    expect(h.store.get('endedLifecycles')).toEqual([first]);

    h.settleMonitor(0, 'resolve'); // container 1's monitor reports, late
    await h.settle();
    expect(h.store.get('endedLifecycles')).toEqual([first]);
    expect(h.store.get('startedAt')).toBe(second);
    expect((await h.request()).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------
// Review fixes: lifecycle backfill, image drift while stuck, start/restart race, alarm failure
// ---------------------------------------------------------------------------------------------

type Reserver = {
  beginRestart(
    reason: 'settings' | 'unhealthy',
    imageChanged: boolean,
    lifecycle: number,
  ): Promise<RestartRecord | undefined>;
};
const reserver = (h: Harness) => h.api as unknown as Reserver;
/** A put() gate: `pause` holds matching writes until `release()`. */
function pauser() {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  return { held, release: () => release() };
}

describe('restart confirmation from exitRecordedFor (review fix A)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  /** A restart record for the running container whose exit an OLDER Worker then recorded. */
  async function legacyExit(): Promise<{ h: Harness; L: number; again: Harness }> {
    const h = await healthy();
    const L = h.store.get('startedAt') as number;
    const e = build(h, CHANGED);
    await e.request(); // record written, SIGTERM sent
    h.container.running = false;
    h.store.set('exitRecordedFor', L); // what the older version wrote
    h.store.delete('endedLifecycles');
    const again = build(h, CHANGED);
    again.hooks.writes = [];
    return { h, L, again };
  }

  it('completes the list from exitRecordedFor and persists it before clearing the record', async () => {
    const { h, L, again } = await legacyExit();
    await step(again, 1_000);
    expect(record(again)).toBeUndefined();
    expect(h.store.get('endedLifecycles')).toEqual([L]);
    const writes = again.hooks.writes ?? [];
    expect(writes.indexOf('put:endedLifecycles')).toBeGreaterThanOrEqual(0);
    expect(writes.indexOf('put:endedLifecycles')).toBeLessThan(writes.indexOf('delete:restart'));
    expect(h.container.start).toHaveBeenCalledTimes(1); // the alarm did not start anything
    expect((await again.request()).status).toBe(200);
  });

  it('keeps the list unique and at five when it completes it', async () => {
    const { h, L, again } = await legacyExit();
    h.store.set('endedLifecycles', [1, 2, 3, 4, 5]);
    await step(again, 1_000);
    expect(h.store.get('endedLifecycles')).toEqual([2, 3, 4, 5, L]);
  });

  it('does not clear when the backfill cannot be written', async () => {
    const { h, again } = await legacyExit();
    again.hooks.failPut = (keys) => keys.includes('endedLifecycles');
    await step(again, 1_000);
    expect(record(again)).toMatchObject({ phase: 'awaiting-confirm' });
    expect(h.store.get('endedLifecycles')).toBeUndefined();
    expect((await again.request()).status).toBe(503);
    expect(h.container.start).toHaveBeenCalledTimes(1);

    again.hooks.failPut = undefined;
    await step(again, 61_000);
    expect(record(again)).toBeUndefined();
  });

  it('accepts exitRecordedFor for a superseded lifecycle too, when it names exactly that one', async () => {
    const h = await healthy();
    const current = h.store.get('startedAt') as number;
    h.store.set('restart', {
      lifecycle: current - 1,
      reason: 'settings',
      phase: 'awaiting-confirm',
      since: 0,
      destroyAttempts: 3,
      stuckRetries: 1,
      schedule: 'strict',
      nextRetryAt: 0,
      class: 'unknown',
      imageChanged: false,
    } satisfies RestartRecord);
    h.store.set('exitRecordedFor', current - 1);
    const e = build(h);
    await step(e, 1_000);
    expect(record(e)).toBeUndefined();
    expect(h.store.get('endedLifecycles')).toEqual([current - 1]);
    expect(h.container.destroy).not.toHaveBeenCalled();
  });

  it('never clears without exact proof, however long it waits', async () => {
    const h = await healthy();
    const current = h.store.get('startedAt') as number;
    h.store.set('restart', {
      lifecycle: current - 1,
      reason: 'settings',
      phase: 'awaiting-confirm',
      since: 0,
      destroyAttempts: 3,
      stuckRetries: 1,
      schedule: 'strict',
      nextRetryAt: 0,
      class: 'unknown',
      imageChanged: false,
    } satisfies RestartRecord);
    h.store.set('exitRecordedFor', current - 2); // some other lifecycle
    const e = build(h);
    for (let i = 0; i < 5; i += 1) await step(e, 24 * 60 * MINUTE);
    expect(record(e)).toBeDefined();
    expect(h.store.get('endedLifecycles')).toBeUndefined();
  });
});

describe('image drift while a restart is stuck (review fix B)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  async function stuckServingOld(): Promise<Harness> {
    const h = await healthy();
    const e = build(h, CHANGED);
    probeAnswers(e, COMPATIBLE);
    destroyFails(h);
    await toStuck(e);
    expect(record(e)).toMatchObject({ schedule: 'serve-old', imageChanged: false });
    expect((await e.request()).status).toBe(200); // serving the old container
    return e;
  }

  it('a new image stops the serving at once, and the strict schedule is stored', async () => {
    const e = await stuckServingOld();
    const h = { container: e.container, store: e.store };
    h.container.images.base = 'image:2'; // a new build is deployed
    const fresh = build(h, CHANGED); // (the object restarted with it)
    probeAnswers(fresh, COMPATIBLE);
    const before = proxied(e);
    const response = await fresh.request();
    expect(response.status).toBe(503);
    expect(proxied(e)).toBe(before);
    expect(record(fresh)).toMatchObject({
      imageChanged: true,
      class: 'image',
      schedule: 'strict',
      stuckRetries: 0,
    });
    expect((record(fresh)?.nextRetryAt ?? 0) - Date.now()).toBeLessThanOrEqual(60_000);
    expect((await fresh.request()).status).toBe(503); // and stays 503
    expect(probes(e)).toBe(1); // only the original classification probed
  });

  it('the same object notices the change too (no restart needed)', async () => {
    const e = await stuckServingOld();
    e.container.images.base = 'image:2';
    expect((await e.request()).status).toBe(503);
    expect(record(e)).toMatchObject({ imageChanged: true, schedule: 'strict' });
  });

  it('a missing startedImage stops the serving as well', async () => {
    const e = await stuckServingOld();
    e.store.delete('startedImage');
    expect((await e.request()).status).toBe(503);
    expect(record(e)).toMatchObject({ imageChanged: true, class: 'image', schedule: 'strict' });
  });

  it('an image change before the first classification gives class image without a probe', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    probeAnswers(e, COMPATIBLE);
    destroyFails(h);
    await e.request(); // environment drift begins
    h.container.images.base = 'image:2'; // then the image changes as well
    await step(e, 31_000);
    await step(e, 5_000);
    await step(e, 5_000);
    await step(e, 5_000);
    expect(record(e)).toMatchObject({ phase: 'stuck', class: 'image', imageChanged: true });
    expect(record(e)?.schedule).toBe('strict');
    expect(probes(h)).toBe(0);
    expect((await e.request()).status).toBe(503);
  });

  it('once an image change is seen it is not undone by the image changing back', async () => {
    const e = await stuckServingOld();
    e.container.images.base = 'image:2';
    expect((await e.request()).status).toBe(503);
    e.container.images.base = 'image:1';
    expect((await e.request()).status).toBe(503);
    expect(record(e)).toMatchObject({ imageChanged: true });
  });
});

describe('start and restart cannot interleave (review fix: race)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('a start in progress wins: the restart is not reserved for a container that was replaced', async () => {
    const h = await healthy();
    const L = h.store.get('startedAt') as number;
    h.container.running = false; // the container exited
    const e = build(h, CHANGED);
    const gate = pauser();
    e.hooks.pausePut = (keys) => (keys.includes('startedAt') ? gate.held : undefined);

    const starting = e.request(); // enters the start section and stops at its put
    await e.settle();
    const reserving = reserver(e).beginRestart('settings', false, L);
    await e.settle();
    expect(h.container.start).toHaveBeenCalledTimes(1); // not started yet, and no record either
    expect(record(e)).toBeUndefined();

    gate.release();
    expect((await starting).status).toBe(200);
    expect(await reserving).toBeUndefined(); // it found the start replaced
    expect(record(e)).toBeUndefined();
    expect(h.container.start).toHaveBeenCalledTimes(2);
    expect(h.container.signal).not.toHaveBeenCalled();
  });

  it('a reservation in progress wins: start() is never called while the record is reserved', async () => {
    const h = await healthy();
    const L = h.store.get('startedAt') as number;
    h.container.running = false;
    const e = build(h, CHANGED);
    e.hooks.failPut = (keys) => keys.includes('exitRecordedFor'); // the end cannot be confirmed
    const gate = pauser();
    e.hooks.pausePut = (keys) => (keys.includes('restart') ? gate.held : undefined);

    const reserving = reserver(e).beginRestart('settings', false, L); // stops at its put
    await e.settle();
    const request = e.request(); // wants to start; must wait for the reservation
    await e.settle();
    expect(h.container.start).toHaveBeenCalledTimes(1); // still only the original start

    gate.release();
    const response = await request;
    await reserving;
    expect(response.status).toBe(503);
    expect(record(e)).toBeDefined();
    expect(h.container.start).toHaveBeenCalledTimes(1); // never called
  });

  it('start requests that queue behind each other still start once', async () => {
    const h = await healthy();
    h.container.running = false;
    const e = build(h, CHANGED);
    const [a, b, c] = await Promise.all([e.request(), e.request(), e.request()]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(h.container.start).toHaveBeenCalledTimes(2); // the first start, and one more
  });
});

describe('a failed setAlarm cannot strand a restart record (review fix: alarm)', () => {
  let logged: string[];
  beforeEach(() => {
    logged = [];
    vi.spyOn(console, 'error').mockImplementation((l: unknown) => void logged.push(String(l)));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('the restart still proceeds, and the next request arms the alarm', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    e.hooks.failSetAlarm = true;
    expect((await e.request()).status).toBe(503);
    expect(h.container.signal).toHaveBeenCalledWith(15);
    expect(record(e)).toMatchObject({ phase: 'destroying' });
    expect(h.store.get('#alarm')).toBeUndefined();
    expect(logged.join('\n')).toContain('could not set the restart alarm: Error');

    e.hooks.failSetAlarm = false;
    expect((await e.request()).status).toBe(503);
    expect(h.store.get('#alarm')).toBeDefined(); // re-armed by the request
  });

  it('re-arms an alarm that is simply gone', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    await e.request();
    h.store.delete('#alarm');
    await e.request();
    expect(h.store.get('#alarm')).toBeDefined();
  });

  it('a request alone can finish the restart when no alarm ever fires', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    e.hooks.failSetAlarm = true;
    await e.request();
    advance(31_000);
    await e.request(); // nudges: destroy
    expect(h.container.destroy).toHaveBeenCalledTimes(1);
    expect(record(e)).toBeUndefined();
    expect((await e.request()).status).toBe(200); // and starts the new container
  });

  it('failing to delete the alarm after clearing the record is harmless', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    await e.request();
    e.hooks.failDeleteAlarm = true;
    await step(e, 31_000); // does not throw
    expect(record(e)).toBeUndefined();
    expect(logged.join('\n')).toContain('could not delete the restart alarm');
    expect(h.container.start).toHaveBeenCalledTimes(1);
  });

  it('a failed record write stops the step before destroy()', async () => {
    const h = await healthy();
    const e = build(h, CHANGED);
    await e.request();
    e.hooks.failPut = (keys) => keys.includes('restart');
    await step(e, 31_000);
    expect(h.container.destroy).not.toHaveBeenCalled();
    expect(logged.join('\n')).toContain('restart step failed: Error');
  });
});
