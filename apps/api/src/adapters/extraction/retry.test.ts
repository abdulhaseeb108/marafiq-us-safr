import { describe, expect, it } from 'vitest';
import { Semaphore, backoffDelayMs, parseRetryAfterMs } from './retry.js';

describe('backoffDelayMs', () => {
  it('doubles up to the cap, with jitter between half and all of the delay', () => {
    expect([0, 1, 2, 3].map((n) => backoffDelayMs(n, 2000, 30_000, () => 1))).toEqual([
      2000, 4000, 8000, 16_000,
    ]);
    expect(backoffDelayMs(10, 2000, 30_000, () => 1)).toBe(30_000);
    expect(backoffDelayMs(2, 2000, 30_000, () => 0)).toBe(4000);
  });
});

describe('parseRetryAfterMs', () => {
  it('reads seconds, HTTP dates, and ignores anything else', () => {
    expect(parseRetryAfterMs('7')).toBe(7000);
    expect(parseRetryAfterMs('1.5')).toBe(1500);
    expect(
      parseRetryAfterMs(
        'Wed, 21 Oct 2026 07:28:10 GMT',
        Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'),
      ),
    ).toBe(10_000);
    expect(
      parseRetryAfterMs(
        'Wed, 21 Oct 2026 07:28:00 GMT',
        Date.parse('Wed, 21 Oct 2026 08:00:00 GMT'),
      ),
    ).toBe(0);
    expect(parseRetryAfterMs('soon')).toBeUndefined();
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });
});

describe('Semaphore', () => {
  it('hands a freed slot to the next waiter, and ignores a second release', async () => {
    const slots = new Semaphore(1);
    const release = await slots.acquire();
    const order: string[] = [];
    const second = slots.acquire().then((next) => {
      order.push('second');
      return next;
    });
    const third = slots.acquire().then((next) => {
      order.push('third');
      return next;
    });
    release();
    release(); // must not let the third in as well
    const releaseSecond = await second;
    expect(order).toEqual(['second']);
    releaseSecond();
    (await third)();
    expect(order).toEqual(['second', 'third']);
  });
});
