/**
 * Retry timing and a small concurrency limit for extraction providers whose SDK
 * retries are switched off, so that one place decides what is tried again.
 */

/** Exponential backoff, capped, with jitter so parallel retries do not line up. */
export function backoffDelayMs(
  retriesSoFar: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** retriesSoFar);
  return Math.round(exponential * (0.5 + random() / 2));
}

/** Retry-After as seconds or an HTTP date. Returns milliseconds, or undefined if absent or unusable. */
export function parseRetryAfterMs(
  value: string | null,
  now: number = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly max: number) {}

  /** Waits for a free slot and returns the function that gives it back. */
  async acquire(): Promise<() => void> {
    if (this.active < this.max) this.active += 1;
    else await new Promise<void>((resolve) => this.waiting.push(resolve)); // slot handed over
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    };
  }
}
