/**
 * The pack revision, the expectedRevision every change must send, and a replacement
 * target that is no longer published. Synthetic data; stand-in scanner and AI.
 *
 * Tests marked "control" describe behaviour that was already right and must stay so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PACKS, RATES, auditCount, raceApp, stored, type RaceApp } from '../../test/pack-race.js';
import { createHotel } from '../hotels/hotels.service.js';
import { HotelRateModel, RatePackageModel } from './rate-sheet.model.js';

let t: RaceApp;

beforeEach(async () => {
  t = await raceApp();
});
afterEach(() => vi.restoreAllMocks());

const revisionOf = async (id: string) => (await t.detail(id)).revision;

const newHotel = async (name: string, city: 'makkah' | 'madinah' = 'makkah') =>
  (
    await createHotel(
      {
        city,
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

/** A draft, with one row nobody has recognised, so that every action has a subject. */
async function subject() {
  const { packs } = await t.drafts('subject');
  const pack = packs[0]!;
  const unknown = await HotelRateModel.create({
    packageId: pack.id,
    printed: { city: 'makkah', name: 'Nowhere Known Synthetic Inn' },
    pricingMode: 'on_request',
  });
  return { id: pack.id, rowId: pack.rates[0]!.id, unknownId: unknown.id as string };
}
type Subject = Awaited<ReturnType<typeof subject>>;

/** What a case sends: the value it names, or (when it names none) the one just read. */
const naming = (expected: unknown) =>
  expected === undefined ? {} : { expectedRevision: expected };

/** Every change to a draft a client can ask for, optionally naming the revision it saw. */
const actions: [
  string,
  (s: Subject, expected?: unknown) => Promise<{ status: number; body: never }>,
][] = [
  [
    'a header edit',
    (s, expected) =>
      t.patch(`${PACKS}/${s.id}`, { packName: 'Renamed', ...naming(expected) }) as never,
  ],
  [
    'a row edit',
    (s, expected) =>
      t.patch(`${RATES}/${s.rowId}`, { flatNote: 'noted', ...naming(expected) }) as never,
  ],
  [
    'a row deletion',
    (s, expected) =>
      t.del(
        `${RATES}/${s.rowId}${expected === undefined ? '' : `?expectedRevision=${String(expected)}`}`,
      ) as never,
  ],
  [
    'a row addition',
    async (s, expected) => {
      const hotelId = await newHotel('Extra Synthetic Hotel');
      return t.post(`${PACKS}/${s.id}/hotel-rates`, {
        hotelId,
        pricingMode: 'on_request',
        ...naming(expected),
      }) as never;
    },
  ],
  [
    'a hotel confirmation',
    (s, expected) =>
      t.post(`${RATES}/${s.unknownId}/confirm-hotel`, {
        action: 'create',
        ...naming(expected),
      }) as never,
  ],
  ['a rejection', (s, expected) => t.reject(s.id, naming(expected)) as never],
];

describe('the pack revision', () => {
  it('is returned with a pack, starting at 0', async () => {
    const { packs } = await t.drafts('new');
    expect(await revisionOf(packs[0]!.id)).toBe(0);
  });

  it.each(actions)('goes up by one after %s', async (_name, act) => {
    const s = await subject();
    expect((await act(s)).status).toBeLessThan(300);
    expect(await revisionOf(s.id)).toBe(1);
  });

  it('goes up on publish, and on the pack that publish replaces', async () => {
    const { old, next } = await t.replacement();
    // published (1), then replaced (2); the replacement was edited twice before publishing (3)
    expect(await revisionOf(old.id)).toBe(2);
    expect(await revisionOf(next.id)).toBe(3);
  });

  it('goes up on the pack a rollback withdraws, and the restored copy starts at 0', async () => {
    const { next } = await t.replacement();
    const res = await t.rollback(next.id);
    expect(res.status).toBe(200);
    expect(await revisionOf(next.id)).toBe(4);
    expect(await revisionOf(res.body.id)).toBe(0);
  });

  it('goes up on every pack whose rows a hotel merge moves', async () => {
    const { packs } = await t.drafts('merged');
    const from = await newHotel('Synthetic Duplicate Hotel');
    const target = await newHotel('Synthetic Kept Hotel');
    await HotelRateModel.create({
      packageId: packs[0]!.id,
      hotelId: from,
      printed: { city: 'makkah', name: 'Synthetic Duplicate Hotel' },
      pricingMode: 'on_request',
    });
    const res = await t.post(`/api/v1/admin/hotels/${from}/merge`, { targetId: target });
    expect(res.status).toBe(200);
    expect(await revisionOf(packs[0]!.id)).toBe(1);
    expect(await revisionOf(packs[1]!.id)).toBe(0);
  });

  it('is 0 for a pack saved before revisions existed, and such a pack can be changed', async () => {
    const { packs } = await t.drafts('older');
    await RatePackageModel.collection.updateOne(
      { _id: (await RatePackageModel.findById(packs[0]!.id))!._id },
      { $unset: { revision: 1 } },
    );
    expect(await revisionOf(packs[0]!.id)).toBe(0);
    const res = await t.patch(`${PACKS}/${packs[0]!.id}`, {
      packName: 'Renamed',
      expectedRevision: 0,
    });
    expect(res.status).toBe(200);
    expect(await revisionOf(packs[0]!.id)).toBe(1);
  });
});

describe('expectedRevision', () => {
  describe.each(actions)('for %s', (_name, act) => {
    it('refuses an out-of-date value and changes nothing', async () => {
      const s = await subject();
      // Someone else changes the pack after this client read it.
      expect((await t.patch(`${PACKS}/${s.id}`, { seasonLabel: 'changed elsewhere' })).status).toBe(
        200,
      );
      const before = await stored(s.id);
      const res = await act(s, 0);
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('pack_changed');
      expect(await stored(s.id)).toEqual(before);
    });

    it('refuses a value that is not a whole number from 0 up', async () => {
      const s = await subject();
      const before = await stored(s.id);
      expect((await act(s, -1)).status).toBe(400);
      expect(await stored(s.id)).toEqual(before);
    });

    it('refuses a revision sent as null and changes nothing', async () => {
      const s = await subject();
      const before = await stored(s.id);
      expect((await act(s, null)).status).toBe(400);
      expect(await stored(s.id)).toEqual(before);
    });

    it('control: accepts the current value', async () => {
      const s = await subject();
      const current = (await revisionOf(s.id)) ?? 0;
      expect((await act(s, current)).status).toBeLessThan(300);
    });
  });

  it('refuses an out-of-date value for publish', async () => {
    const { packs } = await t.drafts('publish');
    const id = packs[0]!.id;
    await t.patch(`${PACKS}/${id}`, { seasonLabel: 'changed elsewhere' });
    const res = await t.publish(id, { expectedRevision: 0 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('pack_changed');
    expect(await auditCount('ratePackage.publish')).toBe(0);
  });

  it('refuses an out-of-date value for rollback', async () => {
    const { next } = await t.replacement();
    const res = await t.rollback(next.id, { expectedRevision: 0 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('pack_changed');
    expect(await auditCount('ratePackage.rollback')).toBe(0);
  });

  it('control: on its own is not an edit', async () => {
    const s = await subject();
    expect((await t.patch(`${PACKS}/${s.id}`, { expectedRevision: 0 })).status).toBe(400);
    expect((await t.patch(`${RATES}/${s.rowId}`, { expectedRevision: 0 })).status).toBe(400);
  });
});

describe('a replacement target that is no longer published', () => {
  it('refuses the publish, even when no other rule would', async () => {
    const live = (await t.drafts('live')).packs[0]!;
    expect((await t.publish(live.id)).status).toBe(200);
    // Waiting to replace it, but on other nights, so that no overlap rule can step in.
    const waiting = (await t.drafts('waiting')).packs[1]!;
    expect((await t.patch(`${PACKS}/${waiting.id}`, { supersedesId: live.id })).status).toBe(200);
    // Someone else's replacement gets there first.
    const winner = (await t.drafts('winner')).packs[0]!;
    await t.sameNights(winner.id, live);
    await t.patch(`${PACKS}/${winner.id}`, { supersedesId: live.id });
    expect((await t.publish(winner.id)).status).toBe(200);

    const res = await t.publish(waiting.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('replacement_target_changed');
    expect((await RatePackageModel.findById(waiting.id).lean())?.status).toBe('needs_review');
    expect(await auditCount('ratePackage.publish')).toBe(2);
  });
});
