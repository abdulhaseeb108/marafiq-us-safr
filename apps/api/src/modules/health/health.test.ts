import { ApiErrorSchema, HealthResponseSchema } from '@marafiq/shared';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { MalwareScanner } from '../../adapters/malware-scanning/scanner.js';
import { createApp } from '../../app.js';
import { makeApp, testConfig } from '../../test/helpers.js';
import { createHealthRouter } from './health.routes.js';

describe('GET /api/v1/health', () => {
  const { app } = makeApp();

  it('returns 200 with the shared health contract', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    const body = HealthResponseSchema.parse(res.body);
    expect(body.status).toBe('ok');
  });

  it('does not advertise the framework', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('returns the standard error envelope for unknown routes', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(ApiErrorSchema.parse(res.body).error.code).toBe('not_found');
  });
});

/** A scanner that only answers ping(); scan is never called by readiness. */
function pingScanner(ping: () => Promise<boolean>): MalwareScanner {
  const scan = vi.fn();
  return { scan, ping } as unknown as MalwareScanner;
}

/** The health router on its own app, with the dependency checks replaced. */
function readyApp(options: {
  mongo?: (timeoutMs: number) => Promise<boolean>;
  scanner?: MalwareScanner;
  now?: () => number;
}) {
  const app = express();
  app.use(
    '/api/v1/health',
    createHealthRouter({ pingMongo: options.mongo, scanner: options.scanner, now: options.now }),
  );
  return app;
}

describe('GET /api/v1/health/ready', () => {
  it('is 200 "ok" with the real test database and no scanner configured', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', mongo: true, clamav: 'not_configured' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('is 200 "ok" when MongoDB and ClamAV both answer', async () => {
    const app = readyApp({
      mongo: async () => true,
      scanner: pingScanner(async () => true),
    });
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', mongo: true, clamav: 'up' });
  });

  it('is 200 "degraded" when only ClamAV is down (it does not decide readiness)', async () => {
    for (const ping of [async () => false, async () => Promise.reject(new Error('refused'))]) {
      const app = readyApp({ mongo: async () => true, scanner: pingScanner(ping) });
      const res = await request(app).get('/api/v1/health/ready');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'degraded', mongo: true, clamav: 'down' });
    }
  });

  it('is 503 "unavailable" when MongoDB is down, whether it says no or throws', async () => {
    for (const mongo of [async () => false, async () => Promise.reject(new Error('down'))]) {
      const app = readyApp({ mongo, scanner: pingScanner(async () => true) });
      const res = await request(app).get('/api/v1/health/ready');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ status: 'unavailable', mongo: false, clamav: 'up' });
    }
  });

  it('is 503 when MongoDB is down and ClamAV is down too (MongoDB wins)', async () => {
    const app = readyApp({ mongo: async () => false, scanner: pingScanner(async () => false) });
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unavailable');
  });

  it('reports a scanner that cannot be pinged as "unknown", not down', async () => {
    const scanner = { scan: vi.fn() } as unknown as MalwareScanner;
    const app = readyApp({ mongo: async () => true, scanner });
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', mongo: true, clamav: 'unknown' });
  });

  it('answers with only a status word, a boolean and a state name', async () => {
    const app = readyApp({
      mongo: async () => Promise.reject(new Error('mongodb://user:secret@host/db')),
      scanner: pingScanner(async () => Promise.reject(new Error('127.0.0.1:3310 ECONNREFUSED'))),
    });
    const res = await request(app).get('/api/v1/health/ready');
    expect(Object.keys(res.body).sort()).toEqual(['clamav', 'mongo', 'status']);
    expect(JSON.stringify(res.body)).not.toMatch(/secret|127\.0\.0\.1|ECONNREFUSED|mongodb:/);
  });

  it('never scans: readiness only pings', async () => {
    const scanner = pingScanner(async () => true);
    const app = readyApp({ mongo: async () => true, scanner });
    await request(app).get('/api/v1/health/ready');
    expect(scanner.scan).not.toHaveBeenCalled();
  });

  it('passes ClamAV a 2 s ping timeout and MongoDB the same limit', async () => {
    const ping = vi.fn(async (_timeoutMs?: number) => true);
    const mongo = vi.fn(async (_timeoutMs: number) => true);
    const app = readyApp({ mongo, scanner: { scan: vi.fn(), ping } as unknown as MalwareScanner });
    await request(app).get('/api/v1/health/ready');
    expect(ping).toHaveBeenCalledWith(2000);
    expect(mongo).toHaveBeenCalledWith(2000);
  });

  it('treats a ClamAV ping that never answers as down, within a bounded time', async () => {
    // Real timers: supertest needs real sockets. The bound is 2 s + 0.5 s of slack.
    const app = readyApp({
      mongo: async () => true,
      scanner: pingScanner(() => new Promise<boolean>(() => undefined)),
    });
    const started = Date.now();
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.clamav).toBe('down');
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('caches an answer for 5 s, then checks again', async () => {
    let clock = 1_000_000;
    const mongo = vi.fn(async () => true);
    const app = readyApp({ mongo, now: () => clock });
    await request(app).get('/api/v1/health/ready');
    clock += 4_999;
    await request(app).get('/api/v1/health/ready');
    expect(mongo).toHaveBeenCalledTimes(1);
    clock += 2;
    await request(app).get('/api/v1/health/ready');
    expect(mongo).toHaveBeenCalledTimes(2);
  });

  it('lets concurrent callers share one check', async () => {
    let release: (value: boolean) => void = () => undefined;
    const mongo = vi.fn(() => new Promise<boolean>((resolve) => (release = resolve)));
    const app = readyApp({ mongo });
    const calls = Promise.all([1, 2, 3].map(() => request(app).get('/api/v1/health/ready')));
    await vi.waitFor(() => expect(mongo).toHaveBeenCalledTimes(1));
    release(true);
    const results = await calls;
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(mongo).toHaveBeenCalledTimes(1);
  });

  it('stays open without the origin secret, like /health, while other routes are locked', async () => {
    const app = createApp({ config: testConfig({ originProxySecret: 'o'.repeat(40) }) });
    expect((await request(app).get('/api/v1/health/ready')).status).toBe(200);
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
    expect((await request(app).get('/api/v1/public/config')).status).toBe(403);
  });
});
