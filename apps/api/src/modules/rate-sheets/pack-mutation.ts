/**
 * The one way a rate pack, its rows or its visa prices are changed.
 *
 * Three protections, all held in the database so that they work across API processes:
 *
 *  - a supplier lock: one change at a time among one supplier's packs, so that rules about
 *    all of them (no two published packs share a night) are decided on settled data;
 *  - a hotel-links lock: taken by everything that points rows at hotels, because merging
 *    hotels moves rows across suppliers;
 *  - a pack revision: raised by every change to a pack, so that a decision made before a
 *    transaction (publishing waits for a file scan) is refused if the pack has changed.
 *
 * Inside `work`: read everything a decision rests on there, make one database call at a
 * time, and do nothing outside the database, because `work` may run more than once.
 * Without transactions none of this holds, so changes are refused.
 *
 * Recording a malware infection does not come through here: it must never wait or be
 * refused (source-documents/scan-gate.ts).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RatePackageStatus } from '@marafiq/shared';
import mongoose from 'mongoose';
import { HttpError, notFound } from '../../lib/http-error.js';
import { transactionsSupported } from '../../lib/transaction.js';
import { RateLockModel } from './rate-lock.model.js';
import { RatePackageModel, type RatePackageDoc } from './rate-sheet.model.js';

/** No new attempt starts after this long; the caller is told to try again. */
export const RETRY_LIMIT_MS = 15_000;
const HOTEL_LINKS_LOCK = 'hotel-links';

export const packChanged = () =>
  new HttpError(
    409,
    'pack_changed',
    'This pack changed while your request was being handled. Reload it, check it and try again.',
  );

const rateBusy = () =>
  new HttpError(
    503,
    'rate_busy',
    'Other changes to these rates are being saved. Try again in a moment.',
  );

/** Throws unless the database can run transactions. */
export async function assertTransactions(): Promise<void> {
  if (!(await transactionsSupported())) {
    throw new HttpError(
      503,
      'transactions_required',
      'Rate packs cannot be changed: the database does not support transactions.',
    );
  }
}

export const revisionOf = (pack: { revision?: number | null }): number => pack.revision ?? 0;

/** Refuses a client whose copy of the pack is out of date. */
export function assertExpectedRevision(
  pack: { revision?: number | null },
  expected: number | undefined,
): void {
  if (expected !== undefined && revisionOf(pack) !== expected) throw packChanged();
}

export interface RateMutationScope {
  /** Whose packs are being changed. */
  supplierId?: unknown;
  /** True when rows are created or moved to point at hotels. */
  linksHotels?: boolean;
}

const inside = new AsyncLocalStorage<boolean>();

/** Makes sure the lock record exists, so that taking it never has to create it. */
async function ensureLock(lockId: string): Promise<void> {
  try {
    await RateLockModel.updateOne(
      { _id: lockId },
      { $setOnInsert: { sequence: 0 } },
      { upsert: true },
    );
  } catch (error) {
    // Another request created it at the same moment.
    if ((error as { code?: number }).code !== 11000) throw error;
  }
}

/** Runs `work` in a transaction that holds the locks for `scope`. */
export async function withRateMutation<T>(
  scope: RateMutationScope,
  work: () => Promise<T>,
  options: { retryLimitMs?: number } = {},
): Promise<T> {
  // A second transaction inside the first would wait for locks its own caller holds.
  if (inside.getStore()) throw new Error('A rate change cannot be started inside another one.');
  await assertTransactions();
  // Always in this order.
  const lockIds = [
    ...(scope.linksHotels ? [HOTEL_LINKS_LOCK] : []),
    ...(scope.supplierId ? [`supplier:${String(scope.supplierId)}`] : []),
  ];
  for (const lockId of lockIds) await ensureLock(lockId);

  const deadline = Date.now() + (options.retryLimitMs ?? RETRY_LIMIT_MS);
  let attempts = 0;
  let result!: T;
  await mongoose.connection.transaction(
    async () => {
      attempts += 1;
      if (attempts > 1 && Date.now() >= deadline) throw rateBusy();
      // Before anything else is read, so that what follows includes every earlier holder's
      // committed changes.
      for (const lockId of lockIds) {
        const taken = await RateLockModel.updateOne({ _id: lockId }, { $inc: { sequence: 1 } });
        if (taken.matchedCount !== 1) throw new Error('A rate lock record is missing.');
      }
      result = await inside.run(true, work);
    },
    { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
  );
  return result;
}

/**
 * Claims a pack for a change: one conditional write that raises its revision, only while
 * it is still in an allowed status and, if given, at the expected revision. Returns the
 * pack as it is now. Only inside withRateMutation.
 */
export async function claimPack(claim: {
  packId: mongoose.Types.ObjectId;
  statuses: readonly RatePackageStatus[];
  revision?: number;
  /** The error for a pack that is no longer in an allowed status. */
  refused: (status: RatePackageStatus) => HttpError;
}): Promise<RatePackageDoc> {
  if (!inside.getStore()) throw new Error('A pack can only be claimed inside a rate change.');
  const claimed = await RatePackageModel.findOneAndUpdate(
    {
      _id: claim.packId,
      status: { $in: [...claim.statuses] },
      // A pack saved before revisions existed has none, which counts as 0.
      ...(claim.revision === undefined
        ? {}
        : { revision: claim.revision === 0 ? { $in: [0, null] } : claim.revision }),
    },
    { $inc: { revision: 1 } },
    { returnDocument: 'after' },
  );
  if (claimed) return claimed;
  const current = await RatePackageModel.findById(claim.packId).select('status').lean();
  if (!current) throw notFound('Rate pack');
  const status = current.status as RatePackageStatus;
  if (!claim.statuses.includes(status)) throw claim.refused(status);
  throw packChanged();
}
