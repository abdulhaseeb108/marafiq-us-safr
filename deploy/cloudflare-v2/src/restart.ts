/**
 * The controlled restart of a running container: types and the pure rules (schedules, wait
 * times). The steps themselves are in marafiq-api.ts, where the container handle lives.
 *
 * The record is written BEFORE each action (write-ahead), so a Durable Object that is evicted
 * half-way resumes with the attempt counts and next retry time it had, and never repeats
 * attempts for free.
 */

import type { Compatibility } from './drift';

export type RestartReason = 'unhealthy' | 'settings';
export type RestartPhase = 'signalling' | 'destroying' | 'awaiting-confirm' | 'stuck';
/** Which schedule applies while the restart cannot be completed. */
export type RestartSchedule = 'serve-old' | 'strict';

export interface RestartRecord {
  /** The `startedAt` of the container being replaced. Nothing else is ever signalled. */
  lifecycle: number;
  reason: RestartReason;
  phase: RestartPhase;
  since: number;
  signalledAt?: number;
  destroyAttempts: number;
  stuckRetries: number;
  schedule: RestartSchedule;
  /** Earliest time the next step may run. */
  nextRetryAt: number;
  /** What the compatibility probe said last ('image' when the image changed: no probe). */
  class: Compatibility | 'image' | 'n/a';
  imageChanged: boolean;
}

/** SIGTERM first, then this long before SIGKILL (destroy). */
export const GRACE_MS = 30_000;
export const SIGTERM = 15;
export const DESTROY_ATTEMPTS = 3;
export const DESTROY_GAP_MS = 5_000;

const SERVE_OLD = { shortMs: 5 * 60_000, shortTries: 6, longMs: 60 * 60_000 };
const STRICT = { shortMs: 60_000, shortTries: 20, longMs: 10 * 60_000 };

/** Wait before stuck retry number `tries` (0-based). */
export function stuckDelayMs(schedule: RestartSchedule, tries: number): number {
  const plan = schedule === 'serve-old' ? SERVE_OLD : STRICT;
  return tries < plan.shortTries ? plan.shortMs : plan.longMs;
}

/**
 * Serving the old container is allowed in exactly one case: the restart is stuck, the cause is
 * environment-only drift (never an image change), and the probe found it compatible.
 */
export function scheduleFor(
  record: Pick<RestartRecord, 'reason' | 'imageChanged'>,
  klass: RestartRecord['class'],
): RestartSchedule {
  return record.reason === 'settings' && !record.imageChanged && klass === 'compatible'
    ? 'serve-old'
    : 'strict';
}

export function mayServeOld(record: RestartRecord): boolean {
  return record.phase === 'stuck' && record.schedule === 'serve-old' && !record.imageChanged;
}

/** Retry-After for a 503 while a record exists: 5 s to 600 s, a flat 60 s when stuck. */
export function retryAfterFor(record: RestartRecord, now: number): number {
  if (record.phase === 'stuck' || record.phase === 'awaiting-confirm') return 60;
  return Math.min(600, Math.max(5, Math.ceil((record.nextRetryAt - now) / 1000)));
}

/** The last few lifecycles whose end is recorded, oldest first, each once. */
export const ENDED_KEEP = 5;
export function withEnded(list: number[] | undefined, lifecycle: number): number[] {
  return [...(list ?? []).filter((entry) => entry !== lifecycle), lifecycle].slice(-ENDED_KEEP);
}
