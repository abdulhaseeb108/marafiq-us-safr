import { describe, expect, it } from 'vitest';
import {
  ENDED_KEEP,
  mayServeOld,
  retryAfterFor,
  scheduleFor,
  stuckDelayMs,
  withEnded,
  type RestartRecord,
} from './restart';

const record = (over: Partial<RestartRecord> = {}): RestartRecord => ({
  lifecycle: 1,
  reason: 'settings',
  phase: 'stuck',
  since: 0,
  destroyAttempts: 3,
  stuckRetries: 1,
  schedule: 'strict',
  nextRetryAt: 0,
  class: 'unknown',
  imageChanged: false,
  ...over,
});

describe('stuck schedules', () => {
  it('serve-old: every 5 minutes for 6 tries, then hourly', () => {
    expect([0, 5].map((n) => stuckDelayMs('serve-old', n))).toEqual([300_000, 300_000]);
    expect([6, 7, 100].map((n) => stuckDelayMs('serve-old', n))).toEqual([
      3_600_000, 3_600_000, 3_600_000,
    ]);
  });
  it('strict: every 60 s for 20 tries, then every 10 minutes', () => {
    expect([0, 19].map((n) => stuckDelayMs('strict', n))).toEqual([60_000, 60_000]);
    expect([20, 21, 500].map((n) => stuckDelayMs('strict', n))).toEqual([
      600_000, 600_000, 600_000,
    ]);
  });
});

describe('who may be served while a restart is stuck', () => {
  it('only environment-only drift that the probe found compatible', () => {
    expect(scheduleFor({ reason: 'settings', imageChanged: false }, 'compatible')).toBe(
      'serve-old',
    );
    for (const klass of ['incompatible', 'unknown', 'image', 'n/a'] as const) {
      expect(scheduleFor({ reason: 'settings', imageChanged: false }, klass)).toBe('strict');
    }
    expect(scheduleFor({ reason: 'settings', imageChanged: true }, 'compatible')).toBe('strict');
    expect(scheduleFor({ reason: 'unhealthy', imageChanged: false }, 'compatible')).toBe('strict');
  });

  it('mayServeOld needs a stuck record on the serve-old schedule and no image change', () => {
    expect(mayServeOld(record({ schedule: 'serve-old' }))).toBe(true);
    expect(mayServeOld(record({ schedule: 'strict' }))).toBe(false);
    expect(mayServeOld(record({ schedule: 'serve-old', phase: 'destroying' }))).toBe(false);
    expect(mayServeOld(record({ schedule: 'serve-old', imageChanged: true }))).toBe(false);
  });
});

describe('retryAfterFor', () => {
  it('is 60 s when stuck or unconfirmed', () => {
    expect(retryAfterFor(record({ phase: 'stuck' }), 0)).toBe(60);
    expect(retryAfterFor(record({ phase: 'awaiting-confirm' }), 0)).toBe(60);
  });
  it('otherwise follows nextRetryAt, within 5..600 s', () => {
    const base = record({ phase: 'destroying' });
    expect(retryAfterFor({ ...base, nextRetryAt: 1_000 }, 1_000)).toBe(5);
    expect(retryAfterFor({ ...base, nextRetryAt: 31_000 }, 1_000)).toBe(30);
    expect(retryAfterFor({ ...base, nextRetryAt: 9_999_999 }, 0)).toBe(600);
  });
});

describe('withEnded', () => {
  it('appends, oldest first', () => {
    expect(withEnded(undefined, 5)).toEqual([5]);
    expect(withEnded([1, 2], 3)).toEqual([1, 2, 3]);
  });
  it('keeps each lifecycle once, moving a repeat to the end', () => {
    expect(withEnded([1, 2, 3], 2)).toEqual([1, 3, 2]);
    expect(withEnded([7], 7)).toEqual([7]);
  });
  it(`keeps only the last ${ENDED_KEEP}`, () => {
    let list: number[] | undefined;
    for (let n = 1; n <= 8; n += 1) list = withEnded(list, n);
    expect(list).toEqual([4, 5, 6, 7, 8]);
  });
});
