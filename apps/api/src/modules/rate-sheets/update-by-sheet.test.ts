/**
 * Updating live prices with a new sheet: what changes, what is kept, what stays as old as it
 * was, and which files must be safe. Made-up hotels, supplier and prices; the scanner and
 * the AI are stand-ins.
 */
import type { CalculateInput, RatePackageDetailResponse } from '@marafiq/shared';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryStorage } from '../../adapters/storage/storage.js';
import { createApp } from '../../app.js';
import {
  FixtureExtraction,
  StandInScanner,
  fakePdf,
  seedHotel,
  seedSupplier,
  seedUser,
  signInAs,
  testConfig,
  uploadSheet,
} from '../../test/helpers.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { calculate, type CtxPackage, type PricingContext } from '../pricing/engine.js';
import { packsWithInfectedSource } from '../pricing/pricing.service.js';
import { markDocumentInfected } from '../source-documents/scan-gate.js';
import {
  HotelRateModel,
  RatePackageModel,
  SourceDocumentModel,
  VisaRateModel,
} from './rate-sheet.model.js';

const ADMIN = '/api/v1/admin';
const PACKS = `${ADMIN}/rate-packages`;
const ALPHA = 'Alpha Test Lodge';
const BRAVO = 'Bravo Sample House';
const CEDAR = 'Cedar Mock Palace';
const DELTA = 'Delta Fake Residence';

const row = (name: string, room: number, confidence = 0.99) => ({
  city: 'makkah' as const,
  name,
  pricingMode: 'derived_per_person' as const,
  room,
  perPerson: { quad: room / 4 },
  confidence,
});

const VISA = {
  directPerPerson: 111,
  indirectByGroupSize: { '1': 224, '2': 223, '3': 222, '4': 221 },
  infant: 100,
};
const NO_VISA = { directPerPerson: null, indirectByGroupSize: {}, infant: null };

interface SheetOptions {
  hotels: ReturnType<typeof row>[];
  issueDate?: string;
  nightFrom?: string;
  nightTo?: string;
  visa?: typeof VISA | typeof NO_VISA;
}

const pack = (options: SheetOptions, name = 'Synthetic Pack') => ({
  packName: name,
  nightFrom: options.nightFrom ?? '2031-01-01',
  nightTo: options.nightTo ?? '2031-01-10',
  issueDate: options.issueDate ?? '2030-11-01',
  currency: 'SAR',
  visa: options.visa ?? VISA,
  hotels: options.hotels,
});

const hotelIds: Record<string, string> = {};

async function setup() {
  const storage = new MemoryStorage();
  const extraction = new FixtureExtraction();
  const scanner = new StandInScanner();
  const app = createApp({
    config: testConfig(),
    deps: { storage, extraction, scanner, inlineJobs: true },
  });
  const jar = await signInAs(app, await seedUser({ role: 'ops' }));
  const supplierId = (await seedSupplier({ name: 'Example Test Supplier' })).id;
  for (const name of [ALPHA, BRAVO, CEDAR, DELTA]) {
    hotelIds[name] = (await seedHotel({ canonicalName: name })).id;
  }

  const get = async (packId: string) =>
    (await request(app).get(`${PACKS}/${packId}`).set('Cookie', jar.header()))
      .body as RatePackageDetailResponse;
  const post = (url: string, body: object) =>
    request(app).post(url).set('Cookie', jar.header()).send(body);

  let sheets = 0;
  /** Uploads a sheet that the stand-in reader answers with these packs. */
  const send = async (packs: ReturnType<typeof pack>[], supplier = supplierId) => {
    extraction.queue.push({ packs });
    const label = `sheet ${++sheets}`;
    const res = await uploadSheet(app, jar, {
      supplierId: supplier,
      fileName: `${label}.pdf`,
      content: fakePdf(label),
    });
    expect(res.status).toBe(201);
    const documentId = res.body.id as string;
    const asked = await post(`/api/v1/admin/source-documents/${documentId}/extract`, {});
    expect(asked.status).toBe(202);
    const found = await RatePackageModel.find({
      sourceDocumentId: documentId,
      status: 'needs_review',
    }).sort({ nightFrom: 1, _id: 1 });
    expect(found).toHaveLength(packs.length);
    return {
      documentId,
      drafts: await Promise.all(found.map((p) => get(p.id as string))),
    };
  };
  const draft = async (options: SheetOptions) => {
    const sent = await send([pack(options)]);
    return { documentId: sent.documentId, ...sent.drafts[0]! };
  };

  /** Publishes as staff do: recheck, then accept exactly the warnings shown. */
  const publish = async (packId: string) => {
    const rechecked = await post(`${PACKS}/${packId}/validate`, {
      expectedRevision: (await get(packId)).revision,
    });
    const { revision, warningsFingerprint } = rechecked.body as RatePackageDetailResponse;
    return post(`${PACKS}/${packId}/publish`, {
      expectedRevision: revision,
      ...(warningsFingerprint && { acknowledgedWarnings: warningsFingerprint }),
    });
  };

  /** A first sheet, live: Alpha, Bravo and Cedar. */
  const live = async () => {
    const first = await draft({ hotels: [row(ALPHA, 400), row(BRAVO, 500), row(CEDAR, 600)] });
    expect((await publish(first.id)).status).toBe(200);
    return first;
  };
  /** The next sheet: Alpha dearer, Bravo as before, Delta added, Cedar and visa absent. */
  const NEXT: SheetOptions = {
    issueDate: '2030-12-01',
    visa: NO_VISA,
    hotels: [row(ALPHA, 440), row(BRAVO, 500), row(DELTA, 700)],
  };

  return {
    app,
    jar,
    storage,
    extraction,
    scanner,
    supplierId,
    get,
    post,
    send,
    draft,
    publish,
    live,
    NEXT,
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;
let t: Setup;
beforeEach(async () => {
  t = await setup();
});

const byName = (detail: RatePackageDetailResponse, name: string) =>
  detail.rates.find((r) => (r.hotelName ?? r.printed.name) === name);
const statuses = (detail: RatePackageDetailResponse) =>
  Object.fromEntries((detail.comparison?.rows ?? []).map((r) => [r.name, r.status]));
const codes = (detail: RatePackageDetailResponse) => detail.validation.warnings.map((w) => w.code);

describe('a new sheet for the same nights as the live prices', () => {
  it('prepares a draft that shows what changes and keeps what the sheet leaves out', async () => {
    const first = await t.live();

    const next = await t.draft(t.NEXT);

    expect(next.supersedesId).toBe(first.id);
    expect(next.comparison?.keepsMissing).toBe(true);
    expect(statuses(next)).toEqual({
      [ALPHA]: 'changed',
      [BRAVO]: 'unchanged',
      [CEDAR]: 'missing_kept',
      [DELTA]: 'new',
    });
    const alpha = next.comparison?.rows.find((r) => r.name === ALPHA);
    expect([alpha?.before?.roomPriceMinor, alpha?.after?.roomPriceMinor]).toEqual([40_000, 44_000]);
    expect(byName(next, CEDAR)).toMatchObject({
      roomPriceMinor: 60_000,
      keptFrom: { sourceDocumentId: first.documentId, issueDate: '2030-11-01' },
    });
    expect(byName(next, ALPHA)?.keptFrom).toBeNull();
    expect(next.comparison?.visa.status).toBe('kept');
    expect(next.visaKeptFrom).toEqual({
      sourceDocumentId: first.documentId,
      issueDate: '2030-11-01',
    });
    expect(next.visa.directPerPersonMinor).toBe(11_100);
    expect(codes(next)).toEqual(
      expect.arrayContaining(['price_kept_from_earlier', 'visa_kept_from_earlier']),
    );
    expect(codes(next)).not.toContain('hotel_would_be_removed');
    // Nothing live has changed.
    expect((await t.get(first.id)).status).toBe('published');
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
  });

  it('is published only once the kept prices are accepted, and records both files', async () => {
    const first = await t.live();
    const next = await t.draft(t.NEXT);

    const unaccepted = await t.post(`${PACKS}/${next.id}/publish`, {
      expectedRevision: next.revision,
    });
    expect([unaccepted.status, unaccepted.body.error.code]).toEqual([
      409,
      'warnings_not_acknowledged',
    ]);

    expect((await t.publish(next.id)).status).toBe(200);
    const now = await t.get(next.id);
    expect(now.status).toBe('published');
    expect(now.comparison).toBeNull();
    expect(now.rates.map((r) => r.hotelName).sort()).toEqual([ALPHA, BRAVO, CEDAR, DELTA]);
    expect((await t.get(first.id)).status).toBe('superseded');
    const audit = await AuditEventModel.findOne({ action: 'ratePackage.publish' })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    expect((audit?.after as { keptPriceScans?: unknown[] }).keptPriceScans).toHaveLength(1);
  });

  it('says so when staff remove a kept hotel', async () => {
    await t.live();
    const next = await t.draft(t.NEXT);

    const res = await request(t.app)
      .delete(`${ADMIN}/hotel-rates/${byName(next, CEDAR)!.id}?expectedRevision=${next.revision}`)
      .set('Cookie', t.jar.header());

    expect(res.status).toBe(200);
    const now = res.body as RatePackageDetailResponse;
    expect(statuses(now)[CEDAR]).toBe('removed');
    expect(codes(now)).toContain('hotel_would_be_removed');
    // It stays removed through a recheck and a later edit.
    const edited = await request(t.app)
      .patch(`${PACKS}/${next.id}`)
      .set('Cookie', t.jar.header())
      .send({ expectedRevision: now.revision, seasonLabel: 'edited' });
    expect(byName(edited.body as RatePackageDetailResponse, CEDAR)).toBeUndefined();
  });

  it('keeps a price as old as it first was through a later sheet', async () => {
    const first = await t.live();
    expect((await t.publish((await t.draft(t.NEXT)).id)).status).toBe(200);

    const third = await t.draft({ ...t.NEXT, issueDate: '2030-12-20' });

    expect(byName(third, CEDAR)?.keptFrom).toEqual({
      sourceDocumentId: first.documentId,
      issueDate: '2030-11-01',
    });
    expect(third.visaKeptFrom?.sourceDocumentId).toBe(first.documentId);
  });

  it('warns when the new sheet is older than the live one', async () => {
    await t.live();

    const older = await t.draft({ ...t.NEXT, issueDate: '2030-10-01' });

    expect(codes(older)).toContain('older_than_replaced');
  });

  it('asks about a hotel it did not recognise, and linking it replaces the kept copy', async () => {
    await t.live();
    const next = await t.draft({
      ...t.NEXT,
      hotels: [row(ALPHA, 440), row(BRAVO, 500), row('Entirely Other Spelling', 650)],
    });
    const unknown = byName(next, 'Entirely Other Spelling')!;
    expect(statuses(next)).toMatchObject({
      'Entirely Other Spelling': 'needs_check',
      [CEDAR]: 'missing_kept',
    });

    const res = await t.post(`${ADMIN}/hotel-rates/${unknown.id}/confirm-hotel`, {
      action: 'map',
      hotelId: hotelIds[CEDAR],
      confirmWeakMatch: true,
      expectedRevision: next.revision,
    });

    expect(res.status).toBe(200);
    const now = res.body as RatePackageDetailResponse;
    expect(now.rates.filter((r) => r.hotelId === hotelIds[CEDAR])).toHaveLength(1);
    expect(byName(now, CEDAR)).toMatchObject({ roomPriceMinor: 65_000, keptFrom: null });
    expect(statuses(now)[CEDAR]).toBe('changed');
  });

  it('keeps the kept copy when that link is refused', async () => {
    await t.live();
    const next = await t.draft({
      ...t.NEXT,
      hotels: [row(ALPHA, 440), row('Entirely Other Spelling', 650)],
    });

    const res = await t.post(
      `${ADMIN}/hotel-rates/${byName(next, 'Entirely Other Spelling')!.id}/confirm-hotel`,
      { action: 'map', hotelId: hotelIds[CEDAR], expectedRevision: next.revision },
    );

    expect([res.status, res.body.error.code]).toEqual([409, 'weak_name_match']);
    expect(byName(await t.get(next.id), CEDAR)?.keptFrom).toBeTruthy();
  });

  it('lets staff add the hotel again, replacing the kept price', async () => {
    await t.live();
    const next = await t.draft(t.NEXT);

    const res = await t.post(`${PACKS}/${next.id}/hotel-rates`, {
      hotelId: hotelIds[CEDAR],
      pricingMode: 'on_request',
      expectedRevision: next.revision,
    });

    expect(res.status).toBe(201);
    const now = res.body as RatePackageDetailResponse;
    expect(now.rates.filter((r) => r.hotelId === hotelIds[CEDAR])).toHaveLength(1);
    expect(byName(now, CEDAR)).toMatchObject({ pricingMode: 'on_request', keptFrom: null });
    // A hotel the new sheet itself gave is still refused twice.
    const again = await t.post(`${PACKS}/${next.id}/hotel-rates`, {
      hotelId: hotelIds[ALPHA],
      pricingMode: 'on_request',
      expectedRevision: now.revision,
    });
    expect(again.body.error.code).toBe('hotel_already_in_pack');
  });
});

describe('when it is not clear which prices a sheet updates', () => {
  const unpaired = (detail: RatePackageDetailResponse) => {
    expect(detail.supersedesId).toBeNull();
    expect(detail.comparison).toBeNull();
    expect(detail.rates.some((r) => r.keptFrom)).toBe(false);
  };

  it('does not pair a sheet for other nights', async () => {
    await t.live();
    unpaired(await t.draft({ ...t.NEXT, nightTo: '2031-01-12' }));
  });

  it('does not pair when one reading has two packs for those nights', async () => {
    await t.live();
    const sent = await t.send([pack(t.NEXT, 'One'), pack(t.NEXT, 'Two')]);
    sent.drafts.forEach(unpaired);
  });

  it('does not pair with another supplier’s prices', async () => {
    await t.live();
    const other = (await seedSupplier({ name: 'Another Test Supplier' })).id;
    unpaired((await t.send([pack(t.NEXT)], other)).drafts[0]!);
  });

  it('keeps prices only while the nights match the pack chosen to be replaced', async () => {
    const first = await t.live();
    let next: RatePackageDetailResponse = await t.draft({ ...t.NEXT, nightTo: '2031-01-12' });
    const change = async (body: object) => {
      const res = await request(t.app)
        .patch(`${PACKS}/${next.id}`)
        .set('Cookie', t.jar.header())
        .send({ ...body, expectedRevision: next.revision });
      expect(res.status).toBe(200);
      next = res.body as RatePackageDetailResponse;
    };

    await change({ supersedesId: first.id });
    expect(next.comparison?.keepsMissing).toBe(false);
    expect(statuses(next)[CEDAR]).toBe('removed');
    expect(codes(next)).toContain('hotel_would_be_removed');

    await change({ nightTo: '2031-01-10' });
    expect(statuses(next)[CEDAR]).toBe('missing_kept');
    expect(next.visaKeptFrom).toBeTruthy();

    await change({ nightTo: '2031-01-12' });
    expect(byName(next, CEDAR)).toBeUndefined();
    expect(next.visaKeptFrom).toBeNull();
    expect(next.visa.directPerPersonMinor).toBeNull();

    await change({ nightTo: '2031-01-10' });
    await change({ supersedesId: null });
    unpaired(next);
  });
});

describe('the file a kept price came from', () => {
  async function updated() {
    const first = await t.live();
    const next = await t.draft(t.NEXT);
    return { first, next };
  }

  it('must be clean: an infected one stops the update being published', async () => {
    const { first, next } = await updated();
    await markDocumentInfected(first.documentId);

    const res = await t.publish(next.id);

    expect([res.status, res.body.error.code]).toEqual([409, 'infected_document']);
    expect((await t.get(next.id)).status).toBe('needs_review');
  });

  it('must still be there and unchanged', async () => {
    const { first, next } = await updated();
    const source = await SourceDocumentModel.findById(first.documentId).lean();
    await t.storage.put(source!.fileKey, Buffer.from('%PDF-1.4 something else'));

    const res = await t.publish(next.id);

    expect([res.status, res.body.error.code]).toEqual([409, 'source_file_mismatch']);
  });

  it('found infected later, flags the live update and stops it pricing anything', async () => {
    const { first, next } = await updated();
    expect((await t.publish(next.id)).status).toBe(200);
    expect(await packsWithInfectedSource([next.id])).toEqual(new Set());

    const { flaggedPackageIds } = await markDocumentInfected(first.documentId);

    expect(flaggedPackageIds).toContain(next.id);
    expect((await RatePackageModel.findById(next.id).lean())?.sourceFlag?.code).toBe(
      'infected_source',
    );
    expect(await packsWithInfectedSource([next.id])).toEqual(new Set([next.id]));
  });

  it('counts even if the flag is missing', async () => {
    const { first, next } = await updated();
    expect((await t.publish(next.id)).status).toBe(200);
    await SourceDocumentModel.collection.updateOne(
      { _id: (await SourceDocumentModel.findById(first.documentId))!._id },
      { $set: { malwareScanStatus: 'infected' } },
    );

    expect(await packsWithInfectedSource([next.id])).toEqual(new Set([next.id]));
  });

  it('still counts for an earlier version that a rollback would restore', async () => {
    const { first, next } = await updated();
    expect((await t.publish(next.id)).status).toBe(200);
    // A third sheet that gives every hotel and the visa itself, then replaces the update.
    const third = await t.draft({
      issueDate: '2030-12-20',
      hotels: [row(ALPHA, 450), row(BRAVO, 500), row(CEDAR, 610), row(DELTA, 700)],
    });
    expect((await t.publish(third.id)).status).toBe(200);
    await markDocumentInfected(first.documentId);

    const preview = await request(t.app)
      .get(`${PACKS}/${third.id}/rollback-preview`)
      .set('Cookie', t.jar.header());
    const res = await t.post(`${PACKS}/${third.id}/rollback`, {
      expectedRevision: preview.body.revision,
      previousId: preview.body.previous.id,
      previousRevision: preview.body.previous.revision,
      acknowledgedWarnings: preview.body.warningsFingerprint ?? undefined,
    });

    expect([res.status, res.body.error.code]).toEqual([409, 'infected_document']);
    // The third version used nothing from the infected file.
    expect(await packsWithInfectedSource([third.id])).toEqual(new Set());
  });

  it('goes with the prices into a version restored by a rollback', async () => {
    const { first, next } = await updated();
    expect((await t.publish(next.id)).status).toBe(200);
    const third = await t.draft({ ...t.NEXT, issueDate: '2030-12-20' });
    expect((await t.publish(third.id)).status).toBe(200);

    const preview = await request(t.app)
      .get(`${PACKS}/${third.id}/rollback-preview`)
      .set('Cookie', t.jar.header());
    const res = await t.post(`${PACKS}/${third.id}/rollback`, {
      expectedRevision: preview.body.revision,
      previousId: preview.body.previous.id,
      previousRevision: preview.body.previous.revision,
      acknowledgedWarnings: preview.body.warningsFingerprint ?? undefined,
    });

    expect(res.status).toBe(200);
    const restored = res.body as RatePackageDetailResponse;
    expect(byName(restored, CEDAR)?.keptFrom?.sourceDocumentId).toBe(first.documentId);
    expect(restored.visaKeptFrom?.sourceDocumentId).toBe(first.documentId);
  });

  it('is not recorded on prices the new sheet gave', async () => {
    const { next } = await updated();
    expect(
      await HotelRateModel.countDocuments({ packageId: next.id, carried: { $exists: true } }),
    ).toBe(1);
    expect(
      await VisaRateModel.countDocuments({ packageId: next.id, carried: { $exists: true } }),
    ).toBe(1);
  });
});

describe('how old a kept price counts as', () => {
  const published = (
    id: string,
    issueDate: string,
    room: number,
    keptDate?: string,
  ): CtxPackage => ({
    id,
    version: 1,
    supplierId: id,
    supplierName: id,
    packName: id,
    nightFrom: '2031-01-01',
    nightTo: '2031-01-10',
    issueDate,
    publishedAt: '2030-12-31T00:00:00.000Z',
    rates: [
      {
        hotelId: 'hotel',
        pricingMode: 'flat_per_room',
        roomPriceMinor: room,
        perPersonMinor: { quint: null, quad: null, triple: null, double: null },
        ...(keptDate ? { issueDate: keptDate } : {}),
      },
    ],
    visa: null,
  });
  const priced = (packages: CtxPackage[]) => {
    const context: PricingContext = {
      now: new Date('2030-12-31T00:00:00Z'),
      settings: {
        markupPercent: 0,
        estimateExpiryHours: 72,
        childAsAdult: true,
        infantHotelCharge: 'none',
      },
      fx: { rate: '75.00', effectiveAt: new Date('2030-12-01T00:00:00Z') },
      hotels: [{ id: 'hotel', city: 'makkah', name: 'Synthetic', distanceMeters: null }],
      packages,
      flightEstimates: [],
    };
    const input: CalculateInput = {
      departureCity: 'Islamabad',
      arrivalDate: '2031-01-02',
      flexibilityDays: 0,
      nightsMakkah: 1,
      nightsMadinah: 0,
      order: 'makkah_first',
      travelers: { adults: 2, children: 0, infants: 0 },
      rooms: [{ occupancy: 'double', persons: 2 }],
      hotels: { makkah: 'hotel' },
      visa: 'direct',
      flight: 'self',
      extras: [],
    };
    return calculate(input, context).lineItems.find((line) => line.kind === 'hotel') as {
      unitMinorSAR: number;
      source: { supplierName: string; issueDate: string | null };
    };
  };

  it('loses to another supplier’s newer price, though its pack is newer', () => {
    // "updated" has the newer sheet, but this hotel's price was kept from an old one.
    const line = priced([
      published('updated', '2030-12-20', 10_000, '2030-10-01'),
      published('other', '2030-11-15', 20_000),
    ]);

    expect(line.source.supplierName).toBe('other');
    expect(line.unitMinorSAR).toBe(20_000);
  });

  it('is reported with the date of the sheet it was read from', () => {
    const line = priced([published('updated', '2030-12-20', 10_000, '2030-10-01')]);

    expect(line.source.issueDate).toBe('2030-10-01');
  });
});
