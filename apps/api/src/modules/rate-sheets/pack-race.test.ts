/** The race helper itself: it must never take silence, or running in turn, for a race. */
import { describe, expect, it } from 'vitest';
import { observeOverlap } from '../../test/pack-race.js';

const conflicts = (...refused: string[]) => ({ since: () => refused });
const open = { done: false };
const finished = { done: true };

describe('evidence that two requests overlapped', () => {
  it('is a lock the database refused the competitor', async () => {
    await expect(
      observeOverlap(open, { done: false }, conflicts('supplier:a'), 0),
    ).resolves.toEqual({ competitor: 'blocked', on: ['supplier:a'] });
  });

  it('or the competitor finishing while the first request is still open', async () => {
    await expect(observeOverlap(open, finished, conflicts(), 0)).resolves.toEqual({
      competitor: 'finished',
    });
  });

  it('is refused when the first request had already finished: they ran in turn', async () => {
    await expect(observeOverlap(finished, finished, conflicts(), 0)).rejects.toThrow(
      /Not concurrent/,
    );
    await expect(observeOverlap(finished, open, conflicts('supplier:a'), 0)).rejects.toThrow(
      /Not concurrent/,
    );
  });

  it('is never the mere passing of time', async () => {
    await expect(observeOverlap(open, { done: false }, conflicts(), 0, 150)).rejects.toThrow(
      /No evidence of concurrency/,
    );
  });
});
