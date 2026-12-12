/** The shared helper behind every pack change. In-memory replica set, synthetic records. */
import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose, { Types } from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../../lib/http-error.js';
import { recordAudit } from '../audit/audit.service.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { claimPack, withRateMutation, type RateMutationScope } from './pack-mutation.js';
import { RateLockModel } from './rate-lock.model.js';
import { RatePackageModel } from './rate-sheet.model.js';

const supplierId = () => new Types.ObjectId();
const refused = () => new HttpError(409, 'not_editable', 'no');

const draft = (supplier: Types.ObjectId) =>
  RatePackageModel.create({
    supplierId: supplier,
    sourceDocumentId: new Types.ObjectId(),
    packName: 'Synthetic Pack',
    status: 'needs_review',
  });

const audit = () =>
  recordAudit({
    actor: { role: 'system' },
    action: 'test.change',
    entityType: 'test',
    entityId: new Types.ObjectId().toHexString(),
  });
const changes = () => AuditEventModel.countDocuments({ action: 'test.change' });
const sequence = async (id: string) => (await RateLockModel.findById(id).lean())?.sequence;

/** What the database raises when two transactions collide. */
function conflict() {
  const error = new mongoose.mongo.MongoServerError({ message: 'forced write conflict' });
  error.addErrorLabel('TransientTransactionError');
  return error;
}

/** Claims the pack and writes an audit entry, failing `times` times after doing both. */
function change(packId: Types.ObjectId, times = 0) {
  let runs = 0;
  return async () => {
    runs += 1;
    await claimPack({ packId, statuses: ['needs_review'], refused });
    await audit();
    if (runs <= times) throw conflict();
    return runs;
  };
}

describe('a rate change', () => {
  // Some tests wrap the lock's database call; each must start from the real one.
  afterEach(() => vi.restoreAllMocks());

  it('that has to start again leaves one revision step and one audit entry', async () => {
    const supplier = supplierId();
    const pack = await draft(supplier);
    expect(await withRateMutation({ supplierId: supplier }, change(pack._id, 1))).toBe(2);
    expect((await RatePackageModel.findById(pack._id).lean())?.revision).toBe(1);
    expect(await changes()).toBe(1);
    expect(await sequence(`supplier:${String(supplier)}`)).toBe(1);
  });

  it('that fails saves nothing, and does not hold up the next one', async () => {
    const supplier = supplierId();
    const pack = await draft(supplier);
    await expect(
      withRateMutation({ supplierId: supplier }, async () => {
        await change(pack._id)();
        throw refused();
      }),
    ).rejects.toMatchObject({ code: 'not_editable' });
    expect((await RatePackageModel.findById(pack._id).lean())?.revision).toBe(0);
    expect(await changes()).toBe(0);
    await withRateMutation({ supplierId: supplier }, change(pack._id));
    expect(await changes()).toBe(1);
  });

  it('gives up as busy instead of starting again after the time limit', async () => {
    const supplier = supplierId();
    const pack = await draft(supplier);
    await expect(
      withRateMutation({ supplierId: supplier }, change(pack._id, 1), { retryLimitMs: 0 }),
    ).rejects.toMatchObject({ status: 503, code: 'rate_busy' });
    expect(await changes()).toBe(0);
  });

  it('cannot be started inside another, and a pack cannot be claimed outside one', async () => {
    const pack = await draft(supplierId());
    await expect(
      withRateMutation({ supplierId: pack.supplierId }, () => withRateMutation({}, async () => 1)),
    ).rejects.toThrow(/inside another/);
    await expect(
      claimPack({ packId: pack._id, statuses: ['needs_review'], refused }),
    ).rejects.toThrow(/inside a rate change/);
  });

  /**
   * Holds one change open after it has decided on what is saved, starts `others` more, and
   * lets it go only once every one of them has been refused the lock. Each decides on what
   * the others saved and shares no record with them but the lock, so without it they would
   * read the same number.
   */
  async function oneAtATime(others: number, scope: () => RateMutationScope, lockId: () => string) {
    const competitor = new AsyncLocalStorage<number>();
    const refused = new Set<number>();
    const locks = RateLockModel as unknown as {
      updateOne: (...args: unknown[]) => PromiseLike<unknown>;
    };
    const updateOne = locks.updateOne.bind(RateLockModel);
    vi.spyOn(locks, 'updateOne').mockImplementation((async (...args: unknown[]) => {
      try {
        return await updateOne(...args);
      } catch (error) {
        const who = competitor.getStore();
        const taken = (args[0] as { _id: string })._id;
        if ((error as { code?: number }).code === 112 && taken === lockId() && who !== undefined) {
          refused.add(who);
        }
        throw error;
      }
    }) as never);

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const reached = vi.fn();
    const decide = (hold: boolean) =>
      withRateMutation(scope(), async () => {
        const already = await changes();
        await audit();
        if (hold) {
          reached();
          await held;
        }
        return already;
      });

    const first = decide(true);
    await vi.waitFor(() => expect(reached).toHaveBeenCalled(), { timeout: 10_000 });
    const rest = Array.from({ length: others }, (_, index) =>
      competitor.run(index, () => decide(false)),
    );
    try {
      // Every competitor is demonstrably waiting while the first is still open.
      await vi.waitFor(() => expect(refused.size).toBe(others), { timeout: 12_000, interval: 10 });
    } finally {
      release();
    }
    return Promise.all([first, ...rest]);
  }

  it('among one supplier is one at a time, even touching nothing in common', async () => {
    const supplier = supplierId();
    const seen = await oneAtATime(
      5,
      () => ({ supplierId: supplier }),
      () => `supplier:${String(supplier)}`,
    );
    expect(seen.sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(await sequence(`supplier:${String(supplier)}`)).toBe(6);
    expect(await RateLockModel.countDocuments()).toBe(1);
  }, 60_000);

  it('linking hotels is one at a time across suppliers', async () => {
    const seen = await oneAtATime(
      4,
      () => ({ supplierId: supplierId(), linksHotels: true }),
      () => 'hotel-links',
    );
    expect(seen.sort()).toEqual([0, 1, 2, 3, 4]);
    expect(await sequence('hotel-links')).toBe(5);
  }, 60_000);

  it('for another supplier is not held up', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const entered = vi.fn();
    const slow = withRateMutation({ supplierId: supplierId() }, async () => {
      entered();
      await held;
    });
    await vi.waitFor(() => expect(entered).toHaveBeenCalled());
    let slowDone = false;
    void slow.then(() => (slowDone = true));
    await expect(withRateMutation({ supplierId: supplierId() }, async () => 'done')).resolves.toBe(
      'done',
    );
    expect(slowDone).toBe(false); // it ran while the first was still open
    release();
    await slow;
  });

  it('claims only the expected revision, counting a missing one as 0', async () => {
    const supplier = supplierId();
    const pack = await draft(supplier);
    await RatePackageModel.collection.updateOne({ _id: pack._id }, { $unset: { revision: 1 } });
    const claim = (revision: number) =>
      withRateMutation({ supplierId: supplier }, () =>
        claimPack({ packId: pack._id, statuses: ['needs_review'], revision, refused }),
      );
    await expect(claim(1)).rejects.toMatchObject({ code: 'pack_changed' });
    expect((await claim(0)).revision).toBe(1);
    await expect(claim(0)).rejects.toMatchObject({ code: 'pack_changed' });
  });
});
