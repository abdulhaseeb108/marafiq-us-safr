/**
 * Races between publishing, rollback, rejection, edits, AI reading and hotel merges
 * (audit findings E-1 to E-5). Synthetic data; the scanner and the AI are stand-ins.
 *
 * Tests marked "control" describe behaviour that was already right and must stay so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DOCS,
  HOTEL_LINKS,
  PACKS,
  RATES,
  auditCount,
  blockedOn,
  described,
  holdAfter,
  holdBeforeCommit,
  holdCalls,
  launch,
  letGo,
  liveOverlaps,
  observeOverlap,
  raceApp,
  ranAlongside,
  stored,
  supplierLock,
  watchLockConflicts,
  type Overlap,
  type Pending,
  type RaceApp,
} from '../../test/pack-race.js';
import { seedSupplier } from '../../test/helpers.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { createHotel } from '../hotels/hotels.service.js';
import { HotelRateModel, RatePackageModel, SourceDocumentModel } from './rate-sheet.model.js';
import { recoverStaleExtractions } from './documents.service.js';
import { HotelIndex } from './matching.js';

let t: RaceApp;

beforeEach(async () => {
  t = await raceApp();
});
afterEach(() => vi.restoreAllMocks());

const statusOf = async (id: string) => (await RatePackageModel.findById(id).lean())!.status;

const extraHotel = async (name = 'Extra Synthetic Hotel') =>
  (
    await createHotel(
      {
        city: 'makkah',
        canonicalName: name,
        aliases: [],
        distanceMeters: null,
        distanceNote: '',
        transport: 'unknown',
        starRating: null,
      },
      { role: 'system' },
    )
  ).id;

/** Holds publish after its first checks, while it reads the source file. */
const holdPublishAtFile = (times = 1) => holdCalls(t.storage, 'get', { times });

/** This supplier's lock: what a competing change among its packs must be refused. */
const ourLock = () => blockedOn(supplierLock(t.supplierId));

/**
 * Holds `first` just before it commits and starts `second`. `first` is let go only once
 * there is evidence of what `second` did meanwhile, which must be what the test expects.
 */
async function overlapAtCommit(
  action: string,
  first: () => Pending,
  second: () => Pending,
  expected: Overlap = ourLock(),
) {
  const conflicts = watchLockConflicts();
  const commit = holdBeforeCommit(action);
  const a = first();
  await commit.reached;
  const mark = conflicts.mark();
  const b = second();
  let seen: Overlap;
  try {
    seen = await observeOverlap(a, b, conflicts, mark);
  } finally {
    commit.release();
  }
  const results = [await a.result, await b.result] as const;
  expect(seen).toEqual(expected);
  return results;
}

/** A new hotel in the same city as another, to merge that one into. */
async function extraHotelIn(hotelId: string): Promise<string> {
  const { city } = (await HotelModel.findById(hotelId).lean())!;
  const made = await createHotel(
    {
      city: city as 'makkah' | 'madinah',
      canonicalName: 'Synthetic Merge Target',
      aliases: [],
      distanceMeters: null,
      distanceNote: '',
      transport: 'unknown',
      starRating: null,
    },
    { role: 'system' },
  );
  return made.id;
}

const merge = (from: string, targetId: string) =>
  launch(t.post(`/api/v1/admin/hotels/${from}/merge`, { targetId }));

/** Rows still pointing at a hotel that has been merged away. */
async function orphanedRows(): Promise<number> {
  const merged = await HotelModel.find({ mergedIntoId: { $ne: null } }).select('_id');
  return HotelRateModel.countDocuments({ hotelId: { $in: merged.map((h) => h._id) } });
}

// --- E-1 ------------------------------------------------------------------------------

describe('E-1: a rejected or retired pack is never published', () => {
  it('rejected while publish is under way', async () => {
    const { old, second } = await (async () => {
      const first = await t.drafts('target');
      const target = first.packs[0]!;
      expect((await t.publish(target.id)).status).toBe(200);
      return { old: target, second: await t.drafts('replacing') };
    })();
    const pack = second.packs[0]!;
    await t.sameNights(pack.id, old);
    await t.patch(`${PACKS}/${pack.id}`, { supersedesId: old.id });

    const [file] = holdPublishAtFile();
    const publishing = launch(t.publish(pack.id));
    await file!.reached;
    expect((await t.reject(pack.id)).status).toBe(200);
    letGo(publishing, file!);

    expect((await publishing.result).status).toBe(409);
    expect(await statusOf(pack.id)).toBe('rejected');
    expect(await statusOf(old.id)).toBe('published');
    expect(await auditCount('ratePackage.publish')).toBe(1); // only the target's
    expect(await auditCount('ratePackage.supersede')).toBe(0);
  });

  it('rejected while publish is about to commit', async () => {
    const { packs } = await t.drafts('commit');
    const id = packs[0]!.id;
    const [published, rejected] = await overlapAtCommit(
      'ratePackage.publish',
      () => launch(t.publish(id)),
      () => launch(t.reject(id)),
    );
    expect(published.status).toBe(200);
    expect(rejected.status).toBe(409);
    expect(await statusOf(id)).toBe('published');
    expect(await auditCount('ratePackage.reject')).toBe(0);
  });

  it('retired by a new AI reading while publish is under way', async () => {
    const { documentId, packs } = await t.drafts('reread');
    const [file] = holdPublishAtFile();
    const publishing = launch(t.publish(packs[0]!.id));
    await file!.reached;
    expect((await t.readWithAi(documentId)).status).toBe(202);
    expect(await statusOf(packs[0]!.id)).toBe('rejected');
    letGo(publishing, file!);

    expect((await publishing.result).status).toBe(409);
    expect(await statusOf(packs[0]!.id)).toBe('rejected');
    expect(await auditCount('ratePackage.publish')).toBe(0);
  });

  it('published only once by two requests at the same moment', async () => {
    const { packs } = await t.drafts('twice');
    const id = packs[0]!.id;
    const files = holdPublishAtFile(2);
    const a = launch(t.publish(id));
    await files[0]!.reached;
    const b = launch(t.publish(id));
    await files[1]!.reached;
    letGo(a, files[0]!);
    expect((await a.result).status).toBe(200);
    letGo(b, files[1]!); // it was open all through the first publication

    const second = await b.result;
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('not_publishable');
    expect(await auditCount('ratePackage.publish')).toBe(1);
  });
});

// --- D4 -------------------------------------------------------------------------------

describe('E-1: an AI reading that has gone out of date is discarded', () => {
  /** Starts a second reading of a sheet and holds the AI's answer. */
  async function heldReading() {
    const { documentId, packs } = await t.drafts('held reading');
    const [ai] = holdCalls(t.extraction, 'extract');
    const reading = launch(t.readWithAi(documentId));
    await ai!.reached;
    const before = (await SourceDocumentModel.findById(documentId).lean())!;
    /** Lets the AI answer, after showing the reading was still waiting for it. */
    const answer = () => letGo(reading, ai!);
    return { documentId, packs, answer, reading, before };
  }
  const draftIds = async (documentId: string) =>
    (
      await RatePackageModel.find({
        sourceDocumentId: documentId,
        status: { $in: ['draft', 'needs_review'] },
      })
    )
      .map((p) => p.id as string)
      .sort();
  const documentOf = async (id: string) => (await SourceDocumentModel.findById(id).lean())!;

  it('when a pack from the sheet was published meanwhile', async () => {
    const { documentId, packs, answer, reading, before } = await heldReading();
    expect((await t.publish(packs[0]!.id)).status).toBe(200);
    const kept = await draftIds(documentId);
    answer();
    await reading.result;

    expect(await draftIds(documentId)).toEqual(kept);
    expect(await RatePackageModel.countDocuments({ sourceDocumentId: documentId })).toBe(3);
    const after = await documentOf(documentId);
    expect(after.extractionError).toMatch(/discarded/);
    expect(after.extractionStatus).toBe('published');
    expect(after.extractionRaw).toEqual(before.extractionRaw);
    expect(await auditCount('sourceDocument.extract')).toBe(1); // the first reading only
  });

  it('when a newer reading took over, without touching what the newer one saved', async () => {
    const { documentId, answer, reading } = await heldReading();
    await SourceDocumentModel.updateOne(
      { _id: documentId },
      { $set: { extractionStartedAt: new Date(Date.now() - 21 * 60 * 1000) } },
    );
    expect((await t.readWithAi(documentId)).status).toBe(202);
    const newer = await draftIds(documentId);
    const state = await documentOf(documentId);
    answer();
    await reading.result;

    expect(await draftIds(documentId)).toEqual(newer);
    const after = await documentOf(documentId);
    expect(after.extractionStatus).toBe(state.extractionStatus);
    expect(after.extractionError ?? null).toBe(state.extractionError ?? null);
  });

  it('when the reading had been marked interrupted', async () => {
    const { documentId, packs, answer, reading } = await heldReading();
    await recoverStaleExtractions({ role: 'system' }, new Date(Date.now() + 21 * 60 * 1000));
    const marked = await documentOf(documentId);
    answer();
    await reading.result;

    expect(await draftIds(documentId)).toEqual(packs.map((p) => p.id).sort());
    expect((await documentOf(documentId)).extractionError).toBe(marked.extractionError);
  });

  it('when staff typed a new pack from the sheet meanwhile, which is kept', async () => {
    const { documentId, packs, answer, reading } = await heldReading();
    const typed = await t.post(`${DOCS}/${documentId}/rate-packages`, { packName: 'Typed Pack' });
    expect(typed.status).toBe(201);
    answer();
    await reading.result;

    expect(await draftIds(documentId)).toEqual([...packs.map((p) => p.id), typed.body.id].sort());
    expect((await documentOf(documentId)).extractionError).toMatch(/discarded/);
  });

  it('when staff edited a draft from the sheet meanwhile, which is kept', async () => {
    const { documentId, packs, answer, reading } = await heldReading();
    const row = packs[1]!.rates[0]!;
    expect((await t.patch(`${RATES}/${row.id}`, { flatNote: 'checked by staff' })).status).toBe(
      200,
    );
    answer();
    await reading.result;

    expect(await draftIds(documentId)).toEqual(packs.map((p) => p.id).sort());
    expect((await HotelRateModel.findById(row.id).lean())?.flatNote).toBe('checked by staff');
    expect((await documentOf(documentId)).extractionError).toMatch(/discarded/);
  });

  it('control: unchanged earlier drafts are still retired by a new reading', async () => {
    const { documentId, packs, answer, reading } = await heldReading();
    answer();
    await reading.result;

    const now = await draftIds(documentId);
    expect(now).toHaveLength(3);
    for (const old of packs) expect(now).not.toContain(old.id);
    expect((await documentOf(documentId)).extractionError ?? null).toBeNull();
  });
});

// --- E-2 ------------------------------------------------------------------------------

describe('E-2: nothing changed during publishing goes live unseen', () => {
  async function changedDuringPublish(
    change: (ids: { packId: string; rowId: string; livePack: string }) => Promise<number>,
  ) {
    const first = await t.drafts('already live');
    const live = first.packs[0]!;
    expect((await t.publish(live.id)).status).toBe(200);
    const { packs } = await t.drafts('changing');
    const pack = packs[1]!;
    const [file] = holdPublishAtFile();
    const publishing = launch(t.publish(pack.id));
    await file!.reached;
    const status = await change({ packId: pack.id, rowId: pack.rates[0]!.id, livePack: live.id });
    expect(status).toBe(200);
    const edited = await stored(pack.id);
    letGo(publishing, file!);
    return { res: await publishing.result, pack, edited, live };
  }

  async function expectRefusedAndKept(result: Awaited<ReturnType<typeof changedDuringPublish>>) {
    expect(result.res.status).toBe(409);
    expect(result.res.body.error.code).toBe('pack_changed');
    expect(await stored(result.pack.id)).toMatchObject({
      ...result.edited,
      status: 'needs_review',
    });
    expect(await auditCount('ratePackage.publish')).toBe(1);
    expect(await statusOf(result.live.id)).toBe('published');
    expect(await liveOverlaps(t.supplierId)).toBe(0);
  }

  it('dates changed to overlap a live pack', async () => {
    const first = () => RatePackageModel.findOne({ status: 'published' }).lean();
    const result = await changedDuringPublish(async ({ packId }) => {
      const live = (await first())!;
      return (
        await t.patch(`${PACKS}/${packId}`, { nightFrom: live.nightFrom, nightTo: live.nightTo })
      ).status;
    });
    await expectRefusedAndKept(result);
    // Publishing again judges the new dates.
    const again = await t.publish(result.pack.id);
    expect(again.body.error.code).toBe('blocking_errors');
  });

  it('a replacement target chosen', async () => {
    await expectRefusedAndKept(
      await changedDuringPublish(
        async ({ packId, livePack }) =>
          (await t.patch(`${PACKS}/${packId}`, { supersedesId: livePack })).status,
      ),
    );
  });

  it('the pack renamed', async () => {
    await expectRefusedAndKept(
      await changedDuringPublish(
        async ({ packId }) =>
          (await t.patch(`${PACKS}/${packId}`, { packName: 'Renamed Pack' })).status,
      ),
    );
  });

  it('a row changed', async () => {
    await expectRefusedAndKept(
      await changedDuringPublish(
        async ({ rowId }) => (await t.patch(`${RATES}/${rowId}`, { flatNote: 'changed' })).status,
      ),
    );
  });

  it('a visa price changed', async () => {
    await expectRefusedAndKept(
      await changedDuringPublish(
        async ({ packId }) =>
          (await t.patch(`${PACKS}/${packId}`, { visa: { directPerPersonMinor: 12_300 } })).status,
      ),
    );
  });
});

// --- E-3 ------------------------------------------------------------------------------

describe('E-3: rollback never leaves two live copies', () => {
  it('two rollbacks at the same moment restore one copy', async () => {
    const { next } = await t.replacement();
    const conflicts = watchLockConflicts();
    const files = holdPublishAtFile(2);
    const a = launch(t.rollback(next.id));
    await files[0]!.reached;
    const b = launch(t.rollback(next.id));
    await files[1]!.reached;
    const commit = holdBeforeCommit('ratePackage.rollback');
    files[0]!.release();
    await commit.reached;
    const mark = conflicts.mark();
    letGo(b, files[1]!);
    let seen: Overlap;
    try {
      seen = await observeOverlap(a, b, conflicts, mark);
    } finally {
      commit.release();
    }
    // A rollback takes the hotel-links lock first, so that is where the second one waits.
    expect(seen).toEqual(blockedOn(HOTEL_LINKS));

    const statuses = [(await a.result).status, (await b.result).status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
    expect(await liveOverlaps(t.supplierId)).toBe(0);
    expect(await auditCount('ratePackage.rollback')).toBe(1);
  });

  async function rollbackAndReplacement() {
    const { next } = await t.replacement();
    const third = await t.drafts('third');
    const pack = third.packs[0]!;
    await t.sameNights(pack.id, next);
    expect((await t.patch(`${PACKS}/${pack.id}`, { supersedesId: next.id })).status).toBe(200);
    return { next, pack };
  }
  const expectOneWinner = async (statuses: number[]) => {
    expect(statuses.sort()).toEqual([200, 409]);
    expect(await liveOverlaps(t.supplierId)).toBe(0);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
  };

  it('a replacement published while rollback is about to commit', async () => {
    const { next, pack } = await rollbackAndReplacement();
    const [a, b] = await overlapAtCommit(
      'ratePackage.rollback',
      () => launch(t.rollback(next.id)),
      () => launch(t.publish(pack.id)),
    );
    expect(a.status).toBe(200);
    await expectOneWinner([a.status, b.status]);
  });

  // The replacement covers other nights than the pack it replaced, so restoring that one
  // would clash with nothing: only "is it still published?" can stop the rollback.
  it('a replacement on moved nights published while rollback is about to commit', async () => {
    const first = await t.drafts('moved earlier');
    const old = first.packs[0]!;
    expect((await t.publish(old.id)).status).toBe(200);
    const second = (await t.drafts('moved current')).packs[1]!; // other nights
    expect((await t.patch(`${PACKS}/${second.id}`, { supersedesId: old.id })).status).toBe(200);
    expect((await t.publish(second.id)).status).toBe(200);
    const third = (await t.drafts('moved next')).packs[1]!;
    expect((await t.patch(`${PACKS}/${third.id}`, { supersedesId: second.id })).status).toBe(200);

    const [published, rolledBack] = await overlapAtCommit(
      'ratePackage.publish',
      () => launch(t.publish(third.id)),
      () => launch(t.rollback(second.id)),
    );

    expect(published.status).toBe(200);
    expect(rolledBack.status).toBe(409);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
    expect(await auditCount('ratePackage.rollback')).toBe(0);
  });

  it('a rollback while a replacement is about to commit', async () => {
    const { next, pack } = await rollbackAndReplacement();
    const [a, b] = await overlapAtCommit(
      'ratePackage.publish',
      () => launch(t.publish(pack.id)),
      () => launch(t.rollback(next.id)),
    );
    expect(a.status).toBe(200);
    await expectOneWinner([a.status, b.status]);
  });
});

// --- E-4 ------------------------------------------------------------------------------

describe('E-4: overlapping packs cannot be published together', () => {
  const racePublish = (first: string, second: string, expected?: Overlap) =>
    overlapAtCommit(
      'ratePackage.publish',
      () => launch(t.publish(first)),
      () => launch(t.publish(second)),
      expected,
    );
  const expectOne = async (results: readonly { status: number }[]) => {
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await liveOverlaps(t.supplierId)).toBe(0);
  };

  it('from the same sheet', async () => {
    const { packs } = await t.drafts('same sheet');
    await t.sameNights(packs[1]!.id, packs[0]!);
    const results = await racePublish(packs[0]!.id, packs[1]!.id);
    await expectOne(results);
    expect(results[1].body.error.code).toBe('blocking_errors');
  });

  it('from different sheets', async () => {
    const a = await t.drafts('sheet one');
    const b = await t.drafts('sheet two');
    await expectOne(await racePublish(a.packs[0]!.id, b.packs[0]!.id));
    expect(await auditCount('ratePackage.publish')).toBe(1);
  });

  it('both replacing the same pack', async () => {
    const live = (await t.drafts('live')).packs[0]!;
    expect((await t.publish(live.id)).status).toBe(200);
    const ids: string[] = [];
    for (const label of ['first replacement', 'second replacement']) {
      const pack = (await t.drafts(label)).packs[0]!;
      await t.sameNights(pack.id, live);
      expect((await t.patch(`${PACKS}/${pack.id}`, { supersedesId: live.id })).status).toBe(200);
      ids.push(pack.id);
    }
    await expectOne(await racePublish(ids[0]!, ids[1]!));
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
  });

  it('control: packs on different nights both publish', async () => {
    const { packs } = await t.drafts('apart');
    const results = await racePublish(packs[0]!.id, packs[1]!.id);
    // The nights refuse neither. But the first publish changes what the second is compared
    // with, so the warnings its sender accepted are no longer its warnings.
    expect(results.map((r) => r.status)).toEqual([200, 409]);
    expect(results[1].body.error.code).toBe('warnings_changed');
    expect((await t.publish(packs[1]!.id)).status).toBe(200);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(2);
  });

  it('control: two suppliers publishing the same nights both succeed', async () => {
    const other = (await seedSupplier({ name: 'Another Test Supplier' })).id;
    const a = await t.drafts('ours');
    const b = await t.drafts('theirs', other);
    // Another supplier is not held up: it commits while the first is still open.
    const results = await racePublish(a.packs[0]!.id, b.packs[0]!.id, ranAlongside);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
  });
});

// --- E-5 ------------------------------------------------------------------------------

type DraftPack = Awaited<ReturnType<RaceApp['drafts']>>['packs'][number];

/** An edit, ready to send, and the write inside it that it can be held just before. */
interface Edit {
  pauseAt: [object, string];
  send: () => Pending;
}

const edits: [string, (pack: DraftPack) => Promise<Edit>][] = [
  [
    'a header edit',
    async (pack) => ({
      pauseAt: [RatePackageModel.prototype, 'save'],
      send: () => launch(t.patch(`${PACKS}/${pack.id}`, { packName: 'Edited Late' })),
    }),
  ],
  [
    'a row edit',
    async (pack) => ({
      pauseAt: [HotelRateModel.prototype, 'save'],
      send: () => launch(t.patch(`${RATES}/${pack.rates[0]!.id}`, { flatNote: 'late' })),
    }),
  ],
  [
    'a row deletion',
    async (pack) => ({
      pauseAt: [HotelRateModel.prototype, 'deleteOne'],
      send: () => launch(t.del(`${RATES}/${pack.rates[0]!.id}`)),
    }),
  ],
  [
    'a row addition',
    async (pack) => {
      const hotelId = await extraHotel();
      return {
        pauseAt: [HotelRateModel, 'create'],
        send: () =>
          launch(t.post(`${PACKS}/${pack.id}/hotel-rates`, { hotelId, pricingMode: 'on_request' })),
      };
    },
  ],
];

describe.each(edits)('E-5: %s and publishing', (_name, prepare) => {
  it('already past its check when publish runs: publish never goes live without it', async () => {
    const { packs } = await t.drafts('edit first');
    const id = packs[0]!.id;
    const edit = await prepare(packs[0]!);
    const conflicts = watchLockConflicts();
    const [held] = holdCalls(...edit.pauseAt);
    const editing = edit.send();
    await held!.reached;
    const mark = conflicts.mark();
    const publishing = launch(t.publish(id));
    let seen: Overlap;
    try {
      seen = await observeOverlap(editing, publishing, conflicts, mark);
    } finally {
      held!.release();
    }
    const edited = await editing.result;
    const published = await publishing.result;
    expect(seen).toEqual(ourLock());

    expect(edited.status).toBeLessThan(300);
    const now = await stored(id);
    if (published.status === 200) {
      // What went live is exactly what publishing answered with.
      expect(now).toEqual(described(published.body));
    } else {
      expect(published.status).toBe(409);
      expect(now.status).toBe('needs_review');
    }
  });

  it('arriving while publish is about to commit: the edit is refused', async () => {
    const { packs } = await t.drafts('publish first');
    const id = packs[0]!.id;
    const edit = await prepare(packs[0]!);
    const [published, edited] = await overlapAtCommit(
      'ratePackage.publish',
      () => launch(t.publish(id)),
      edit.send,
    );

    expect(published.status).toBe(200);
    expect(edited.status).toBe(409);
    expect(await stored(id)).toEqual(described(published.body));
  });

  it('control: sent after publishing has finished, the edit is refused', async () => {
    const { packs } = await t.drafts('afterwards');
    const edit = await prepare(packs[0]!);
    expect((await t.publish(packs[0]!.id)).status).toBe(200);
    expect((await edit.send().result).status).toBe(409);
  });
});

describe('E-5: hotel confirmation, rejection, validation and typed packs', () => {
  /** A draft with one row whose hotel nobody has recognised yet. */
  async function draftWithUnknownRow() {
    const { packs, documentId } = await t.drafts('unknown row');
    const pack = packs[0]!;
    const row = await HotelRateModel.create({
      packageId: pack.id,
      printed: { city: 'makkah', name: 'Nowhere Known Synthetic Inn' },
      pricingMode: 'on_request',
    });
    return { documentId, pack, rowId: row.id as string };
  }

  it('a confirmation under way when the pack is rejected changes nothing afterwards', async () => {
    const { pack, rowId } = await draftWithUnknownRow();
    const conflicts = watchLockConflicts();
    const [held] = holdCalls(HotelModel, 'create');
    const confirming = launch(t.post(`${RATES}/${rowId}/confirm-hotel`, { action: 'create' }));
    await held!.reached;
    const mark = conflicts.mark();
    const rejecting = launch(t.reject(pack.id));
    let seen: Overlap;
    try {
      seen = await observeOverlap(confirming, rejecting, conflicts, mark);
    } finally {
      held!.release();
    }
    const confirmed = await confirming.result;
    const early = await rejecting.result;
    expect(seen).toEqual(ourLock());

    // Sent before the confirmation was saved, so from a copy that is now out of date.
    expect(confirmed.status).toBe(200);
    expect([early.status, early.body.error.code]).toEqual([409, 'pack_changed']);
    const rejected = await t.reject(pack.id);
    expect(rejected.status).toBe(200);
    expect(await stored(pack.id)).toEqual(described(rejected.body));
    // Either the confirmation happened first and whole, or it left no hotel behind.
    const made = await HotelModel.countDocuments({ canonicalName: 'Nowhere Known Synthetic Inn' });
    const linked = Boolean((await HotelRateModel.findById(rowId).lean())?.hotelId);
    expect(made).toBe(linked ? 1 : 0);
    if (confirmed.status !== 200) expect(linked).toBe(false);
  });

  it('control: a confirmation after rejection is refused and creates no hotel', async () => {
    const { pack, rowId } = await draftWithUnknownRow();
    expect((await t.reject(pack.id)).status).toBe(200);
    const res = await t.post(`${RATES}/${rowId}/confirm-hotel`, { action: 'create' });
    expect(res.status).toBe(409);
    expect(await HotelModel.countDocuments({ canonicalName: 'Nowhere Known Synthetic Inn' })).toBe(
      0,
    );
  });

  it('a row edit already past its check when the pack is rejected changes nothing afterwards', async () => {
    const { packs } = await t.drafts('edit then reject');
    const id = packs[0]!.id;
    const conflicts = watchLockConflicts();
    const [held] = holdCalls(HotelRateModel.prototype, 'save');
    const editing = launch(t.patch(`${RATES}/${packs[0]!.rates[0]!.id}`, { flatNote: 'late' }));
    await held!.reached;
    const mark = conflicts.mark();
    const rejecting = launch(t.reject(id));
    let seen: Overlap;
    try {
      seen = await observeOverlap(editing, rejecting, conflicts, mark);
    } finally {
      held!.release();
    }
    const edited = await editing.result;
    const early = await rejecting.result;
    expect(seen).toEqual(ourLock());

    expect(edited.status).toBe(200);
    // Whoever rejects has to have seen the edit first.
    expect([early.status, early.body.error.code]).toEqual([409, 'pack_changed']);
    const rejected = await t.reject(id);
    expect(rejected.status).toBe(200);
    expect(await stored(id)).toEqual(described(rejected.body));
  });

  // Before the fix, rejection saved its status before this pause, so this passed for that
  // reason. Now the pause is inside rejection's transaction, and the lock has to hold.
  it('control: an edit arriving while rejection is about to commit is refused', async () => {
    const { packs } = await t.drafts('reject first');
    const id = packs[0]!.id;
    const [rejected, edited] = await overlapAtCommit(
      'ratePackage.reject',
      () => launch(t.reject(id)),
      () => launch(t.patch(`${RATES}/${packs[0]!.rates[0]!.id}`, { flatNote: 'late' })),
    );
    expect(rejected.status).toBe(200);
    expect(edited.status).toBe(409);
    expect(await stored(id)).toEqual(described(rejected.body));
  });

  it('control: the validate button on a published pack changes nothing', async () => {
    const { packs } = await t.drafts('validate');
    expect((await t.publish(packs[0]!.id)).status).toBe(200);
    const before = await RatePackageModel.findById(packs[0]!.id).lean();
    expect((await t.post(`${PACKS}/${packs[0]!.id}/validate`)).status).toBe(200);
    expect(await RatePackageModel.findById(packs[0]!.id).lean()).toEqual(before);
  });

  it('the same pack typed twice at the same moment is created once', async () => {
    const documentId = await t.upload('typed twice');
    const send = () =>
      launch(t.post(`${DOCS}/${documentId}/rate-packages`, { packName: 'Typed Pack' }));
    const conflicts = watchLockConflicts();
    const [held] = holdCalls(RatePackageModel, 'create');
    const a = send();
    await held!.reached;
    const mark = conflicts.mark();
    const b = send();
    let seen: Overlap;
    try {
      seen = await observeOverlap(a, b, conflicts, mark);
    } finally {
      held!.release();
    }
    expect(seen).toEqual(ourLock());

    expect([(await a.result).status, (await b.result).status].sort()).toEqual([201, 409]);
    expect(await RatePackageModel.countDocuments({ sourceDocumentId: documentId })).toBe(1);
  });
});

// While a sheet is being read, creating a pack does not write the sheet's record, so
// nothing but the supplier lock makes the two requests meet.
describe('E-5: typed packs while the sheet is being read', () => {
  it('the same pack typed twice at the same moment is still created once', async () => {
    const documentId = await t.upload('typed while reading');
    await SourceDocumentModel.updateOne(
      { _id: documentId },
      { $set: { extractionStatus: 'extracting', extractionStartedAt: new Date() } },
    );
    const send = () =>
      launch(t.post(`${DOCS}/${documentId}/rate-packages`, { packName: 'Typed Pack' }));
    const conflicts = watchLockConflicts();
    const [held] = holdCalls(RatePackageModel, 'create');
    const a = send();
    await held!.reached;
    const mark = conflicts.mark();
    const b = send();
    let seen: Overlap;
    try {
      seen = await observeOverlap(a, b, conflicts, mark);
    } finally {
      held!.release();
    }
    expect(seen).toEqual(ourLock());

    expect([(await a.result).status, (await b.result).status].sort()).toEqual([201, 409]);
    expect(await RatePackageModel.countDocuments({ sourceDocumentId: documentId })).toBe(1);
  });
});

describe('E-5: hotel merge against pack changes', () => {
  it('a merge that moves rows during publishing stops that publish', async () => {
    const { packs } = await t.drafts('merge during publish');
    const pack = packs[0]!;
    const from = pack.rates.find((r) => r.hotelId)!;
    const target = await extraHotelIn(from.hotelId!);
    const [file] = holdPublishAtFile();
    const publishing = launch(t.publish(pack.id));
    await file!.reached;
    expect((await merge(from.hotelId!, target).result).status).toBe(200);
    letGo(publishing, file!);

    const res = await publishing.result;
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('pack_changed');
    expect(await statusOf(pack.id)).toBe('needs_review');
  });

  it('a row being added for a hotel as it is merged away is not left behind', async () => {
    const { packs } = await t.drafts('add during merge');
    const from = await extraHotel('Synthetic Duplicate Hotel');
    const target = await extraHotel('Synthetic Kept Hotel');
    const conflicts = watchLockConflicts();
    const [held] = holdCalls(HotelRateModel, 'create');
    const adding = launch(
      t.post(`${PACKS}/${packs[0]!.id}/hotel-rates`, { hotelId: from, pricingMode: 'on_request' }),
    );
    await held!.reached;
    const mark = conflicts.mark();
    const merging = merge(from, target);
    let seen: Overlap;
    try {
      seen = await observeOverlap(adding, merging, conflicts, mark);
    } finally {
      held!.release();
    }
    await adding.result;
    await merging.result;
    expect(seen).toEqual(blockedOn(HOTEL_LINKS));

    expect(await orphanedRows()).toBe(0);
  });

  it('a merge past its checks cannot end with one hotel twice in a pack', async () => {
    const { packs } = await t.drafts('add after merge check');
    const pack = packs[0]!;
    const from = await extraHotel('Synthetic Duplicate Hotel');
    const target = await extraHotel('Synthetic Kept Hotel');
    expect(
      (
        await t.post(`${PACKS}/${pack.id}/hotel-rates`, {
          hotelId: from,
          pricingMode: 'on_request',
        })
      ).status,
    ).toBe(201);
    const conflicts = watchLockConflicts();
    const [held] = holdCalls(HotelRateModel, 'updateMany');
    const merging = merge(from, target);
    await held!.reached;
    const mark = conflicts.mark();
    const adding = launch(
      t.post(`${PACKS}/${pack.id}/hotel-rates`, { hotelId: target, pricingMode: 'on_request' }),
    );
    let seen: Overlap;
    try {
      seen = await observeOverlap(merging, adding, conflicts, mark);
    } finally {
      held!.release();
    }
    expect(seen).toEqual(blockedOn(HOTEL_LINKS));

    expect((await merging.result).status).toBe(200);
    expect((await adding.result).status).toBe(409);
    expect(await HotelRateModel.countDocuments({ packageId: pack.id, hotelId: target })).toBe(1);
  });
});

// --- H-1 ------------------------------------------------------------------------------

describe('H-1: an AI save never attaches rows to a hotel that has been merged away', () => {
  /**
   * A hotel that the synthetic answer links rows to, a new hotel to merge it into, and a
   * second sheet that has never been read: it has no drafts, so nothing but the hotel
   * list itself can protect what this reading saves.
   */
  async function setUp() {
    const probe = await t.drafts('finds a linked hotel');
    const from = probe.packs[0]!.rates.find((row) => row.hotelId)!.hotelId!;
    const target = await extraHotelIn(from);
    const documentId = await t.upload('read around a merge');
    return { from, target, documentId };
  }

  async function expectNothingOnTheMergedHotel(ids: Awaited<ReturnType<typeof setUp>>) {
    const packs = await RatePackageModel.find({ sourceDocumentId: ids.documentId });
    const rowsOn = (hotelId: string) =>
      HotelRateModel.countDocuments({ packageId: { $in: packs.map((p) => p._id) }, hotelId });
    expect(await rowsOn(ids.from), 'rows of the new reading on the merged-away hotel').toBe(0);
    expect(await orphanedRows()).toBe(0);
    // The reading did succeed, and the rows that named that hotel are on the one kept.
    expect(packs).toHaveLength(3);
    expect(await rowsOn(ids.target)).toBeGreaterThan(0);
    const document = (await SourceDocumentModel.findById(ids.documentId).lean())!;
    expect(document.extractionError ?? null).toBeNull();
  }

  it('when a merge arrives after the reading has loaded the hotel list', async () => {
    const ids = await setUp();
    const conflicts = watchLockConflicts();
    const listLoaded = holdAfter(HotelIndex, 'load');
    const reading = launch(t.readWithAi(ids.documentId));
    await listLoaded.reached;
    const mark = conflicts.mark();
    const merging = merge(ids.from, ids.target);
    let seen: Overlap;
    try {
      seen = await observeOverlap(reading, merging, conflicts, mark);
    } finally {
      listLoaded.release();
    }
    expect((await merging.result).status).toBe(200);
    expect((await reading.result).status).toBe(202);

    // What matters first: what was saved.
    await expectNothingOnTheMergedHotel(ids);
    // And why: the list is loaded under the lock, so the merge had to wait for the save.
    expect(seen).toEqual(blockedOn(HOTEL_LINKS));
  });

  it('when the reading has to wait for a merge that is under way', async () => {
    const ids = await setUp();
    const conflicts = watchLockConflicts();
    // The merge holds the hotel-links lock and has not yet moved anything.
    const [beforeMove] = holdCalls(HotelRateModel, 'updateMany');
    const merging = merge(ids.from, ids.target);
    await beforeMove!.reached;
    const mark = conflicts.mark();
    const reading = launch(t.readWithAi(ids.documentId));
    let seen: Overlap;
    try {
      seen = await observeOverlap(merging, reading, conflicts, mark);
    } finally {
      beforeMove!.release();
    }
    expect((await merging.result).status).toBe(200);
    expect((await reading.result).status).toBe(202);

    await expectNothingOnTheMergedHotel(ids);
    expect(seen).toEqual(blockedOn(HOTEL_LINKS));
  });
});
