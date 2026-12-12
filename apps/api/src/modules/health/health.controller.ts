import type { HealthResponse } from '@marafiq/shared';
import type { Request, RequestHandler, Response } from 'express';
import mongoose from 'mongoose';
import type { MalwareScanner } from '../../adapters/malware-scanning/scanner.js';

export function getHealth(_req: Request, res: Response<HealthResponse>): void {
  res.status(200).json({
    status: 'ok',
    service: 'marafiq-api',
    time: new Date().toISOString(),
  });
}

/** How long each dependency may take to answer before it counts as down. */
const PING_TIMEOUT_MS = 2000;
/** A readiness answer is reused for this long, so a poller cannot load MongoDB or clamd. */
const CACHE_MS = 5000;

export type ClamavState = 'up' | 'down' | 'not_configured' | 'unknown';

export interface ReadinessBody {
  status: 'ok' | 'degraded' | 'unavailable';
  mongo: boolean;
  clamav: ClamavState;
}

export interface ReadinessDeps {
  /** Only used to ask "are you there?". Reading this never changes how scanning behaves. */
  scanner?: MalwareScanner;
  /** Replaceable in tests. Resolves true when MongoDB answers a ping. */
  pingMongo?: (timeoutMs: number) => Promise<boolean>;
  now?: () => number;
}

/** Rejects after `ms`, clearing its timer whichever way the race ends. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function pingMongoDefault(timeoutMs: number): Promise<boolean> {
  const db = mongoose.connection.db;
  if (mongoose.connection.readyState !== 1 || !db) return false;
  await within(db.admin().ping(), timeoutMs);
  return true;
}

async function clamavState(
  scanner: MalwareScanner | undefined,
  timeoutMs: number,
): Promise<ClamavState> {
  if (!scanner) return 'not_configured';
  // Only the ClamAV adapter can be pinged; another scanner is reported as not known.
  const ping = (scanner as { ping?: (timeoutMs?: number) => Promise<boolean> }).ping;
  if (typeof ping !== 'function') return 'unknown';
  try {
    return (await within(ping.call(scanner, timeoutMs), timeoutMs + 500)) ? 'up' : 'down';
  } catch {
    return 'down';
  }
}

/**
 * Readiness: can this API do its job? MongoDB decides it (503 when it does not answer).
 * ClamAV is reported next to it and only marks the answer "degraded" (still 200): scanning,
 * publishing and rollback decide for themselves, and fail closed on their own, whatever this
 * says. The body carries a status word, a boolean and a short state name, never a message,
 * host or version. Answers are cached for CACHE_MS and concurrent callers share one check.
 */
export function createReadinessHandler(deps: ReadinessDeps = {}): RequestHandler {
  const now = deps.now ?? Date.now;
  const pingMongo = deps.pingMongo ?? pingMongoDefault;
  let cached: { at: number; body: ReadinessBody } | undefined;
  let inFlight: Promise<ReadinessBody> | undefined;

  const check = async (): Promise<ReadinessBody> => {
    const [mongo, clamav] = await Promise.all([
      pingMongo(PING_TIMEOUT_MS).then(
        (up) => up,
        () => false,
      ),
      clamavState(deps.scanner, PING_TIMEOUT_MS),
    ]);
    if (!mongo) return { status: 'unavailable', mongo, clamav };
    return { status: clamav === 'down' ? 'degraded' : 'ok', mongo, clamav };
  };

  return (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const send = (body: ReadinessBody) => {
      res.status(body.mongo ? 200 : 503).json(body);
    };
    if (cached && now() - cached.at < CACHE_MS) {
      send(cached.body);
      return;
    }
    inFlight ??= check()
      .then((body) => {
        cached = { at: now(), body };
        return body;
      })
      .finally(() => {
        inFlight = undefined;
      });
    inFlight.then(send, next);
  };
}
