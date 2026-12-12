/**
 * Staff decisions about joined hotel names. The whole path runs for real (upload, page drawing,
 * ingestion, the row picture); only the model's answer is a fixture and the page is drawn in code.
 */
import type { RatePackageDetailResponse } from '@marafiq/shared';
import type { Express } from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { AuditEventModel } from '../audit/audit.model.js';
import { HotelModel } from '../hotels/hotel.model.js';
import {
  CookieJar,
  FILE_A,
  FixtureExtraction,
  fixturePacks,
  makeSheetApp,
  seedSheetHotels,
  seedSupplier,
  seedUser,
  signInAs,
  uploadSheet,
} from '../../test/helpers.js';
import { drawPagePng, type RowKind } from '../../test/synthetic-sheet.js';
import { NameDecisionModel } from './name-decision.model.js';
import { HotelRateModel, SourceDocumentModel } from './rate-sheet.model.js';

type Pack = RatePackageDetailResponse;
type Rate = Pack['rates'][number];
const ADMIN = '/api/v1/admin';
const JOINED = 'ZOHA AL NOOR/MANARAT AL WAFA';
const PRICED: RowKind[] = ['priced', 'priced', 'priced', 'priced'];

let app: Express;
let extraction: FixtureExtraction;
let jar: CookieJar;
let packId: string;
let docId: string;

const call = (method: 'get' | 'post' | 'patch', url: string, as = jar) =>
  request(app)[method](`${ADMIN}${url}`).set('Cookie', as.header());

const hotel = async (canonicalName: string, city = 'makkah') => {
  const res = await call('post', '/hotels').send({ city, canonicalName });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.id as string;
};

/** A pack read from a drawn page whose first row prints two names with one set of figures. */
async function setup(kinds: RowKind[] = PRICED, joinedRow = 0) {
  const made = makeSheetApp();
  ({ app, extraction } = made);
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  const supplier = await seedSupplier({ name: 'Waqar-e-Madina Group (WMT)' });
  await seedSheetHotels();
  const answer = fixturePacks(FILE_A) as {
    packs: { hotels: { name: string; city: string; pricingMode: string }[] }[];
  };
  const read = answer.packs[0]!;
  read.hotels = read.hotels
    .filter((h) => h.pricingMode === 'derived_per_person' && h.city === 'makkah')
    .slice(0, kinds.length)
    .map((h, i) => ({
      ...h,
      page: 1,
      row: i + 1,
      ...(i === joinedRow ? { name: JOINED, aliasesPrinted: [] } : {}),
    }));
  extraction.queue.push({ packs: [read] });
  const uploaded = await uploadSheet(app, jar, {
    supplierId: supplier.id,
    fileName: 'synthetic-sheet.png',
    content: await drawPagePng(kinds),
    contentType: 'image/png',
  });
  docId = uploaded.body.id as string;
  const started = await call('post', `/source-documents/${docId}/extract`);
  if (started.status >= 300) throw new Error(JSON.stringify(started.body));
  packId = (await call('get', `/source-documents/${docId}`)).body.packages[0].id as string;
  return {
    supplierId: supplier.id as string,
    zoha: await hotel('Zoha Al Noor'),
    wafa: await hotel('Manarat Al Wafa'),
  };
}

const detail = async (id = packId) => (await call('get', `/rate-packages/${id}`)).body as Pack;
const joined = async () => {
  const pack = await detail();
  const rate = pack.rates.find((r) => r.printed.name === JOINED) as Rate;
  return { pack, rate };
};
const look = async (rateId: string) => {
  const res = await call('get', `/hotel-rates/${rateId}/source-inspection`);
  const { cropSha256, documentSha256 } = res.body.inspection as Record<string, string>;
  return { cropSha256, documentSha256 };
};
/** Opens the row, then records `body` about it at the current revision. */
async function decide(body: object, as = jar) {
  const { pack, rate } = await joined();
  return call('post', `/hotel-rates/${rate.id}/name-decision`, as).send({
    reason: 'Seen on the original row',
    inspection: await look(rate.id),
    expectedRevision: pack.revision,
    ...body,
  });
}
const shared = (hotelIds: string[]) => ({
  decision: 'shared',
  hotelIds,
  confirmShownTogether: true,
  confirmPriceApplies: true,
});
const oneHotel = (hotelId: string) => ({ decision: 'one_hotel', hotelId, confirmOneHotel: true });
const errorCode = (res: request.Response) =>
  (res.body as { error?: { code?: string } }).error?.code;
const codesOf = (pack: Pack, rateId: string, kind: 'warnings' | 'blocking') =>
  pack.validation[kind].filter((i) => i.path === `rate:${rateId}`).map((i) => i.code);
const publish = (pack: Pack, acknowledgedWarnings?: string) =>
  call('post', `/rate-packages/${pack.id}/publish`).send({
    expectedRevision: pack.revision,
    ...(acknowledgedWarnings && { acknowledgedWarnings }),
  });
const figures = (r: Rate) => [r.pricingMode, r.roomPriceMinor, r.perPersonMinor];

describe('a shared price decision', () => {
  it('records two approved hotels beside the printed text, with one row and one price', async () => {
    const { zoha, wafa } = await setup();
    const before = await joined();
    expect(before.rate.hotelId).toBeNull();
    expect(before.rate.nameDecision).toMatchObject({
      state: 'unresolved',
      canDecide: true,
      printedText: JOINED,
    });
    expect(codesOf(before.pack, before.rate.id, 'warnings')).toContain('shared_name_unclear');
    const hotels = await HotelModel.countDocuments();
    const aliases = (await HotelModel.findById(zoha).lean())?.aliases;

    const res = await decide(shared([zoha, wafa]));
    expect(res.status).toBe(200);

    const { pack, rate } = await joined();
    expect(pack.rates).toHaveLength(before.pack.rates.length);
    expect(figures(rate)).toEqual(figures(before.rate));
    expect(rate.printed).toEqual(before.rate.printed);
    expect(rate.edited).toBe(false);
    expect(rate.hotelId).toBe(zoha);
    expect(rate.nameDecision?.state).toBe('decided');
    expect(rate.nameDecision?.history[0]).toMatchObject({
      decision: 'shared',
      reason: 'Seen on the original row',
      printedText: JOINED,
      page: 1,
      hotels: [
        { id: zoha, name: 'Zoha Al Noor' },
        { id: wafa, name: 'Manarat Al Wafa' },
      ],
      ...(await look(rate.id)),
    });
    expect(rate.nameDecision?.history[0]?.byName).toBeTruthy();
    expect(codesOf(pack, rate.id, 'warnings')).not.toContain('shared_name_unclear');
    expect(codesOf(pack, rate.id, 'warnings')).toContain('shared_price_row');
    // Nothing was created or taught.
    expect(await HotelModel.countDocuments()).toBe(hotels);
    expect((await HotelModel.findById(zoha).lean())?.aliases).toEqual(aliases);
    const event = await AuditEventModel.findOne({ action: 'hotelRate.nameDecision.shared' }).lean();
    expect(event?.after).toMatchObject({
      reason: 'Seen on the original row',
      printedText: JOINED,
      hotelIds: [zoha, wafa],
      evidence: { documentId: docId, page: 1 },
    });
    expect(event?.actorId).toBeTruthy();
    expect(event?.at).toBeInstanceOf(Date);
  });

  it('is refused with fewer than two hotels, a repeat, or without both confirmations', async () => {
    const { zoha, wafa } = await setup();
    for (const body of [
      shared([zoha]),
      shared([zoha, zoha]),
      { ...shared([zoha, wafa]), confirmShownTogether: false },
      { ...shared([zoha, wafa]), confirmPriceApplies: undefined },
    ]) {
      expect((await decide(body)).status).toBe(400);
    }
    expect(await NameDecisionModel.countDocuments()).toBe(0);
  });

  it('is refused when a chosen hotel already has its own row, and stale if one is added', async () => {
    const { zoha, wafa } = await setup();
    const other = (await detail()).rates.find((r) => r.printed.name !== JOINED) as Rate;
    expect(errorCode(await decide(shared([zoha, other.hotelId as string])))).toBe(
      'hotel_already_in_pack',
    );
    expect((await decide(shared([zoha, wafa]))).status).toBe(200);
    const { pack } = await joined();
    const added = await call('post', `/rate-packages/${packId}/hotel-rates`).send({
      hotelId: wafa,
      pricingMode: 'on_request',
      expectedRevision: pack.revision,
    });
    expect(added.status).toBe(201);
    const after = await joined();
    expect(after.rate.nameDecision).toMatchObject({ state: 'stale', staleReason: 'duplicate_row' });
    expect(codesOf(after.pack, after.rate.id, 'blocking')).toContain('name_decision_stale');
  });
});

describe('a one-hotel decision', () => {
  it('links the row to the chosen hotel and learns no alias', async () => {
    const { zoha } = await setup();
    const hotels = await HotelModel.countDocuments();
    expect((await decide(oneHotel(zoha))).status).toBe(200);
    const { pack, rate } = await joined();
    expect(rate.hotelId).toBe(zoha);
    expect(rate.printed.name).toBe(JOINED);
    expect(codesOf(pack, rate.id, 'warnings')).not.toContain('shared_name_unclear');
    expect(await HotelModel.countDocuments()).toBe(hotels);
    expect((await HotelModel.findById(zoha).lean())?.aliases).toEqual([]);
  });

  it('is the only way to settle the name: no hotel is made or alias taught from the row', async () => {
    const { zoha } = await setup();
    const { pack, rate } = await joined();
    const url = `/hotel-rates/${rate.id}/confirm-hotel`;
    const created = await call('post', url).send({
      action: 'create',
      expectedRevision: pack.revision,
    });
    expect(errorCode(created)).toBe('name_decision_required');
    const mapped = await call('post', url).send({
      action: 'map',
      hotelId: zoha,
      confirmWeakMatch: true,
      expectedRevision: pack.revision,
    });
    expect(mapped.status).toBe(200);
    expect((await HotelModel.findById(zoha).lean())?.aliases).toEqual([]);
  });

  it('cannot be bypassed by relinking while it is in force', async () => {
    const { zoha, wafa } = await setup();
    await decide(oneHotel(zoha));
    const { pack, rate } = await joined();
    const res = await call('post', `/hotel-rates/${rate.id}/confirm-hotel`).send({
      action: 'map',
      hotelId: wafa,
      confirmWeakMatch: true,
      expectedRevision: pack.revision,
    });
    expect(errorCode(res)).toBe('name_decision_exists');
  });
});

describe('what a decision is refused on', () => {
  it('an unapproved, merged, other-city or nonexistent hotel', async () => {
    const { zoha, wafa } = await setup();
    const elsewhere = await hotel('Rua Al Madinah', 'madinah');
    for (const bad of [elsewhere, new mongoose.Types.ObjectId().toString()]) {
      expect(errorCode(await decide(shared([zoha, bad])))).toBe('hotel_not_approved');
    }
    await HotelModel.updateOne({ _id: wafa }, { active: false });
    expect(errorCode(await decide(oneHotel(wafa)))).toBe('hotel_not_approved');
    await HotelModel.updateOne({ _id: wafa }, { active: true, mergedIntoId: zoha });
    expect(errorCode(await decide(oneHotel(wafa)))).toBe('hotel_not_approved');
    expect(await NameDecisionModel.countDocuments()).toBe(0);
  });

  it('a wrong or missing picture, file hash, reason, or a stale revision', async () => {
    const { zoha } = await setup();
    const { pack, rate } = await joined();
    const seen = await look(rate.id);
    const send = (override: object) =>
      call('post', `/hotel-rates/${rate.id}/name-decision`).send({
        ...oneHotel(zoha),
        reason: 'Seen on the original row',
        inspection: seen,
        expectedRevision: pack.revision,
        ...override,
      });
    const wrong = 'a'.repeat(64);
    expect(errorCode(await send({ inspection: { ...seen, cropSha256: wrong } }))).toBe(
      'crop_mismatch',
    );
    expect(errorCode(await send({ inspection: { ...seen, documentSha256: wrong } }))).toBe(
      'document_mismatch',
    );
    expect((await send({ inspection: undefined })).status).toBe(400);
    expect((await send({ reason: undefined })).status).toBe(400);
    expect((await send({ reason: 'ok' })).status).toBe(400);
    expect(errorCode(await send({ expectedRevision: pack.revision + 1 }))).toBe('pack_changed');
    expect(await NameDecisionModel.countDocuments()).toBe(0);
  });

  it('anyone but admin or ops', async () => {
    const { zoha } = await setup();
    const { pack, rate } = await joined();
    const body = {
      ...oneHotel(zoha),
      reason: 'Seen on the original row',
      inspection: await look(rate.id),
      expectedRevision: pack.revision,
    };
    const url = `/hotel-rates/${rate.id}/name-decision`;
    expect((await request(app).post(`${ADMIN}${url}`).send(body)).status).toBe(401);
    for (const role of ['sales', 'finance'] as const) {
      const other = await signInAs(app, await seedUser({ role }));
      expect((await call('post', url, other).send(body)).status).toBe(403);
    }
    expect(await NameDecisionModel.countDocuments()).toBe(0);
  });

  it('a row with a single name, and a row not located on its page', async () => {
    const { zoha } = await setup();
    const { pack, rate } = await joined();
    const other = pack.rates.find((r) => r.printed.name !== JOINED) as Rate;
    expect(other.nameDecision).toBeNull();
    const res = await call('post', `/hotel-rates/${other.id}/name-decision`).send({
      ...oneHotel(zoha),
      reason: 'Seen on the original row',
      inspection: await look(other.id),
      expectedRevision: pack.revision,
    });
    expect(errorCode(res)).toBe('name_decision_not_applicable');

    const seen = await look(rate.id);
    await HotelRateModel.updateOne({ _id: rate.id }, { $unset: { 'extracted.layout': 1 } });
    expect((await joined()).rate.nameDecision).toMatchObject({
      state: 'unresolved',
      canDecide: false,
    });
    const unplaced = await call('post', `/hotel-rates/${rate.id}/name-decision`).send({
      ...oneHotel(zoha),
      reason: 'Seen on the original row',
      inspection: seen,
      expectedRevision: pack.revision,
    });
    expect(errorCode(unplaced)).toBe('no_source_crop');
  });
});

describe('a decision whose evidence changes', () => {
  it.each([
    [
      'crop_changed',
      () => HotelRateModel.updateOne({ 'printed.name': JOINED }, { 'extracted.layout.top': 150 }),
    ],
    ['source_changed', () => SourceDocumentModel.updateOne({}, { sha256: 'b'.repeat(64) })],
    [
      'hotel_changed',
      () => HotelModel.updateOne({ canonicalName: 'Zoha Al Noor' }, { active: false }),
    ],
    [
      'text_changed',
      () => HotelRateModel.updateOne({ 'printed.name': JOINED }, { 'printed.sourceText': 'X/Y' }),
    ],
  ])('is no longer valid (%s)', async (reason, change) => {
    const { zoha } = await setup();
    await decide(oneHotel(zoha));
    await change();
    const pack = await detail();
    const rate = pack.rates.find((r) => r.nameDecision) as Rate;
    expect(rate.nameDecision).toMatchObject({ state: 'stale', staleReason: reason });
    const checked = await call('post', `/rate-packages/${packId}/validate`).send({
      expectedRevision: pack.revision,
    });
    expect(codesOf(checked.body as Pack, rate.id, 'blocking')).toContain('name_decision_stale');
  });

  it('is refused at publishing when the picture no longer hashes to what was decided on', async () => {
    const { zoha } = await setup();
    await decide(oneHotel(zoha));
    await NameDecisionModel.collection.updateMany(
      {},
      { $set: { 'evidence.cropSha256': 'c'.repeat(64) } },
    );
    const pack = await detail();
    expect(errorCode(await publish(pack, pack.warningsFingerprint ?? undefined))).toBe(
      'name_decision_stale',
    );
    expect((await detail()).status).toBe('needs_review');
  });
});

describe('replacing and reversing', () => {
  it('keeps every record, restores the link and brings the warning back', async () => {
    const { zoha, wafa } = await setup();
    await decide(shared([zoha, wafa]));
    const first = await NameDecisionModel.findOne().lean();
    expect((await decide({ ...oneHotel(wafa), reason: 'Second look: one hotel' })).status).toBe(
      200,
    );
    expect((await joined()).rate.hotelId).toBe(wafa);
    expect((await decide({ decision: 'reversed', reason: 'Not sure after all' })).status).toBe(200);

    const { pack, rate } = await joined();
    expect(rate.hotelId).toBeNull();
    expect(rate.nameDecision?.state).toBe('reversed');
    expect(rate.nameDecision?.history.map((h) => h.decision)).toEqual([
      'reversed',
      'one_hotel',
      'shared',
    ]);
    expect(codesOf(pack, rate.id, 'warnings')).toContain('shared_name_unclear');
    expect(await NameDecisionModel.findById(first?._id).lean()).toEqual(first);
    expect(await AuditEventModel.countDocuments({ action: /^hotelRate\.nameDecision\./ })).toBe(3);
    expect(errorCode(await decide({ decision: 'reversed' }))).toBe('nothing_to_reverse');
  });
});

describe('what a decision does not settle', () => {
  it('leaves a merged row without a price and its price problem in place', async () => {
    const { zoha, wafa } = await setup([...PRICED, 'merged', 'merged'], 4);
    const before = await joined();
    const priceProblems = codesOf(before.pack, before.rate.id, 'blocking').filter(
      (c) => c !== 'hotel_unconfirmed',
    );
    expect(priceProblems).toContain('on_request_has_price');
    expect((await decide(shared([zoha, wafa]))).status).toBe(200);
    const { pack, rate } = await joined();
    expect(figures(rate)).toEqual(figures(before.rate));
    expect(rate.roomPriceMinor).toBeNull();
    expect(codesOf(pack, rate.id, 'blocking')).toEqual(priceProblems);
  });

  it('still needs the remaining warnings acknowledged to publish, and survives rollback', async () => {
    const { zoha, wafa } = await setup();
    await decide(shared([zoha, wafa]));
    const pack = await detail();
    expect(pack.validation.blocking).toEqual([]);
    expect(errorCode(await publish(pack))).toBe('warnings_not_acknowledged');
    const first = await publish(pack, pack.warningsFingerprint ?? undefined);
    expect(first.status).toBe(200);

    // A hand-typed replacement, then back: the restored copy still carries the decision.
    const blank = await call('post', `/source-documents/${docId}/rate-packages`).send({
      packName: 'Replacement',
    });
    const id = blank.body.id as string;
    await call('patch', `/rate-packages/${id}`).send({
      expectedRevision: (await detail(id)).revision,
      nightFrom: pack.nightFrom,
      nightTo: pack.nightTo,
      issueDate: pack.issueDate,
      supersedesId: pack.id,
    });
    const next = await detail(id);
    expect((await publish(next, next.warningsFingerprint ?? undefined)).status).toBe(200);
    const preview = (await call('get', `/rate-packages/${id}/rollback-preview`)).body;
    const back = await call('post', `/rate-packages/${id}/rollback`).send({
      expectedRevision: preview.revision,
      previousId: preview.previous.id,
      previousRevision: preview.previous.revision,
      ...(preview.warningsFingerprint && { acknowledgedWarnings: preview.warningsFingerprint }),
    });
    expect(back.status).toBe(200);
    const restored = (back.body as Pack).rates.find((r) => r.printed.name === JOINED) as Rate;
    expect(restored.nameDecision?.state).toBe('decided');
    expect(restored.nameDecision?.history).toHaveLength(1);
  });
});

const each = (hotelIds: string[]) => ({ ...shared(hotelIds), decision: 'each' });

describe('a "create a rate for each" decision', () => {
  it('gives every chosen hotel its own rate with the same figures, and undo removes the copies', async () => {
    const { zoha, wafa } = await setup();
    const before = await joined();
    expect((await decide(each([zoha, wafa]))).status).toBe(200);

    const { pack, rate } = await joined();
    expect(pack.rates).toHaveLength(before.pack.rates.length + 1);
    expect(rate.hotelId).toBe(zoha);
    expect(rate.nameDecision?.state).toBe('decided');
    const copy = pack.rates.find((r) => r.hotelId === wafa) as Rate;
    expect(copy.printed.name).toBe('Manarat Al Wafa');
    expect(copy.printed.sharedWith).toEqual([]);
    expect(copy.printed.sourceText).toBeNull();
    expect(figures(copy)).toEqual(figures(rate));
    expect(codesOf(pack, rate.id, 'warnings')).not.toContain('shared_price_row');
    expect(pack.validation.blocking.map((b) => b.code)).not.toContain('duplicate_hotel');

    const undone = await decide({ decision: 'reversed' });
    expect(undone.status).toBe(200);
    const after = await joined();
    expect(after.pack.rates).toHaveLength(before.pack.rates.length);
    expect(after.pack.rates.find((r) => r.hotelId === wafa)).toBeUndefined();
    expect(await HotelRateModel.countDocuments({ splitFromId: { $exists: true } })).toBe(0);
  });

  it('goes stale when a copy is removed', async () => {
    const { zoha, wafa } = await setup();
    expect((await decide(each([zoha, wafa]))).status).toBe(200);
    await HotelRateModel.deleteMany({ splitFromId: { $exists: true } });
    const { rate } = await joined();
    expect(rate.nameDecision).toMatchObject({ state: 'stale', staleReason: 'link_changed' });
  });
});
