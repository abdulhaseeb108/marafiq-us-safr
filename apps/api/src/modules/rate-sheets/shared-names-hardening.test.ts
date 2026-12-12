/**
 * Failure modes found in the shared-name and spelling rules (offline QA). Synthetic data only:
 * no real supplier document, no model call.
 */
import type { RatePackageDetailResponse, SourceCells } from '@marafiq/shared';
import type { Express } from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CookieJar,
  FixtureExtraction,
  makeSheetApp,
  seedSupplier,
  seedUser,
  signInAs,
  uploadSheet,
} from '../../test/helpers.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { createHotel } from '../hotels/hotels.service.js';
import type { PageTexts } from './page-evidence.js';
import { publishPackage } from './packages.service.js';
import { HotelRateModel, RatePackageModel } from './rate-sheet.model.js';
import { resolveSharedNames, splitJoinedName, type SharedNameInput } from './shared-names.js';

const ADMIN = '/api/v1/admin';

// --- the pure rule ----------------------------------------------------------------------------

const pages = (...lines: string[][]): PageTexts =>
  new Map(lines.map((l, i) => [i + 1, { lines: l }]));
const known =
  (...names: string[]) =>
  (name: string) =>
    names.includes(name) ? name : null;
const input = (name: string, extra: Partial<SharedNameInput> = {}): SharedNameInput => ({
  name,
  page: 1,
  figuresPrinted: true,
  hotelIdOf: () => null,
  otherRowNames: [],
  ...extra,
});
const priced = (name: string) => pages([`${name} 100 125 167 250 500`]);

describe('a single hotel whose name contains a slash', () => {
  it('is not split on one priced line alone: nothing shows it names two hotels', () => {
    const r = resolveSharedNames(input('AL SAFA/MARWA PALACE'), priced('AL SAFA/MARWA PALACE'));
    expect(r).toMatchObject({
      name: 'AL SAFA/MARWA PALACE',
      sharedWith: [],
      status: 'unclear',
      reason: 'parts_not_known',
    });
  });

  it('is not split when only its first part is a hotel we know', () => {
    const r = resolveSharedNames(
      input('AL SAFA/MARWA PALACE', { hotelIdOf: known('AL SAFA') }),
      priced('AL SAFA/MARWA PALACE'),
    );
    expect(r).toMatchObject({ status: 'unclear', reason: 'parts_not_known', sharedWith: [] });
  });

  it('is not split when its parts are two names of one hotel', () => {
    const r = resolveSharedNames(
      input('OLD LODGE/NEW LODGE', {
        hotelIdOf: (name) => (name.includes('/') ? null : 'one-hotel'),
      }),
      priced('OLD LODGE/NEW LODGE'),
    );
    expect(r).toMatchObject({ status: 'unclear', reason: 'parts_not_known' });
  });

  it('keeps a spaced slash between digits inside the name', () => {
    expect(splitJoinedName('SHAZA WASAM-3 / 4 WAHDAT')).toEqual(['SHAZA WASAM-3 / 4 WAHDAT']);
  });
});

describe('evidence that must not satisfy a split', () => {
  const both = known('HIJRAH PLAZA', 'HIJRAH');

  it('does not let one printed word stand for two names', () => {
    const r = resolveSharedNames(
      input('HIJRAH PLAZA/HIJRAH', { hotelIdOf: both }),
      priced('HIJRAH PLAZA'),
    );
    expect(r).toMatchObject({ status: 'unclear', reason: 'not_on_one_line' });
  });

  it('does not split when the reading has a separate row for the other hotel on that page', () => {
    const r = resolveSharedNames(
      input('BADAR/YASMIN', {
        hotelIdOf: known('BADAR', 'YASMIN'),
        otherRowNames: ['YASMIN'],
      }),
      priced('BADAR/YASMIN'),
    );
    expect(r).toMatchObject({ status: 'unclear', reason: 'own_row', sharedWith: [] });
  });
});

// --- through the real pipeline and routes -----------------------------------------------------

let app: Express;
let extraction: FixtureExtraction;
let jar: CookieJar;
let supplierId: string;
let storage: ReturnType<typeof makeSheetApp>['storage'];
let scanner: ReturnType<typeof makeSheetApp>['scanner'];

beforeEach(async () => {
  ({ app, extraction, storage, scanner } = makeSheetApp());
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  supplierId = (await seedSupplier({ name: 'Synthetic Supplier' })).id;
});

const today = new Date().toISOString().slice(0, 10);
const cells: SourceCells = {
  distance: null,
  quint: '100',
  quad: '125',
  triple: '167',
  double: '250',
  room: '500',
  rowLabel: null,
};
const row = (name: string, extra: Record<string, unknown> = {}) => ({
  city: 'makkah',
  name,
  aliasesPrinted: [],
  distanceText: null,
  distanceMeters: null,
  transportText: null,
  cells,
  pricingMode: 'derived_per_person',
  room: 500,
  perPerson: { quint: 100, quad: 125, triple: 167, double: 250 },
  flatNote: null,
  page: 1,
  row: 1,
  confidence: 1,
  ...extra,
});
const FILLER = ['PRICE LIST', 'OTHER TOWER 11 22 33 44 55'];

const hotel = (canonicalName: string) =>
  createHotel(
    {
      city: 'makkah',
      canonicalName,
      aliases: [],
      distanceMeters: null,
      distanceNote: '',
      transport: 'unknown',
      starRating: null,
    },
    { role: 'system' },
  );

const addPage = (sourceDocumentId: mongoose.Types.ObjectId, page: number, lines: string[]) =>
  DocumentEvidenceModel.create({
    sourceDocumentId,
    processingJobId: new mongoose.Types.ObjectId(),
    evidenceKey: `ocr-${page}-${new mongoose.Types.ObjectId().toString()}`,
    kind: 'ocr_text',
    location: { page, segment: 1 },
    content: { lines: lines.map((text) => ({ text })) },
  });

const detail = async (id: string) =>
  (await request(app).get(`${ADMIN}/rate-packages/${id}`).set('Cookie', jar.header()))
    .body as RatePackageDetailResponse;

async function read(hotels: unknown[], pageText: Record<number, string[]>) {
  extraction.queue.push({
    packs: [
      {
        supplierName: 'Synthetic Supplier',
        packName: 'Pack One',
        seasonLabel: null,
        nightFrom: '2031-02-01',
        nightTo: '2031-02-28',
        effectiveFrom: null,
        issueDate: today,
        currency: 'SAR',
        visa: {
          directPerPerson: 500,
          indirectByGroupSize: { '1': 600, '2': 550, '3': 520, '4': 500 },
          infant: 100,
          notes: null,
        },
        hotels,
        warnings: [],
      },
    ],
  });
  const uploaded = await uploadSheet(app, jar, { supplierId });
  const sourceId = new mongoose.Types.ObjectId(uploaded.body.id as string);
  for (const [page, lines] of Object.entries(pageText)) {
    await addPage(sourceId, Number(page), lines);
  }
  const done = await request(app)
    .post(`${ADMIN}/source-documents/${uploaded.body.id}/extract`)
    .set('Cookie', jar.header());
  expect(done.status).toBeLessThan(300);
  const doc = await request(app)
    .get(`${ADMIN}/source-documents/${uploaded.body.id}`)
    .set('Cookie', jar.header());
  return { sourceId, pack: await detail(doc.body.packages[0].id as string) };
}

const validate = async (d: RatePackageDetailResponse) => {
  const res = await request(app)
    .post(`${ADMIN}/rate-packages/${d.id}/validate`)
    .set('Cookie', jar.header())
    .send({ expectedRevision: d.revision });
  expect(res.status).toBe(200);
  return res.body as RatePackageDetailResponse;
};

const publish = (d: RatePackageDetailResponse, fingerprint?: string, as = jar) =>
  request(app)
    .post(`${ADMIN}/rate-packages/${d.id}/publish`)
    .set('Cookie', as.header())
    .send({
      expectedRevision: d.revision,
      ...(fingerprint ? { acknowledgedWarnings: fingerprint } : {}),
    });

describe('a joined name whose parts are not approved hotels', () => {
  const JOINED = 'AL SAFA/MARWA PALACE';

  it('stays whole, is flagged, cannot publish unlinked, and teaches no alias when linked', async () => {
    const target = await hotel('AL SAFA MARWA PALACE HOTEL');
    const { pack } = await read([row(JOINED)], {
      1: [...FILLER, `${JOINED} 100 125 167 250 500`],
    });
    const r = pack.rates[0]!;
    expect(r.printed.name).toBe(JOINED);
    expect(r.printed.sharedWith ?? []).toEqual([]);
    expect(pack.validation.warnings.map((w) => w.code)).toContain('shared_name_unclear');
    // The unlinked row blocks until a person says which hotel it is.
    expect(pack.validation.blocking.map((b) => b.code)).toContain('hotel_unconfirmed');
    const refused = await publish(pack, pack.warningsFingerprint ?? undefined);
    expect(refused.status).toBe(409);

    const linked = await request(app)
      .post(`${ADMIN}/hotel-rates/${r.id}/confirm-hotel`)
      .set('Cookie', jar.header())
      .send({
        action: 'map',
        hotelId: target.id,
        confirmWeakMatch: true,
        expectedRevision: pack.revision,
      });
    expect(linked.status).toBe(200);
    // The joined text is not remembered as that hotel's name: the next sheet asks again.
    const stored = await HotelModel.findById(target.id);
    expect(stored?.aliases).not.toContain(JOINED);
    expect(
      (linked.body as RatePackageDetailResponse).validation.warnings.map((w) => w.code),
    ).toContain('shared_name_unclear');
  });
});

describe('page text missing for some pages only', () => {
  it('says which pages were not checked', async () => {
    await hotel('Known One');
    await hotel('Known Two');
    const { pack } = await read([row('Known One'), row('Known Two', { page: 2, row: 1 })], {
      1: [...FILLER, 'Known One 100 125 167 250 500'],
    });
    const warning = pack.validation.warnings.find((w) => w.code === 'page_evidence_partial');
    expect(warning?.message).toContain('2');
  });
});

describe('judging an earlier version for rollback writes nothing', () => {
  it('leaves the rows of the earlier pack as they were', async () => {
    await hotel('SYNTHETIC MILLENNIUM DANA');
    const line = 'SYNTHETIC MILLENIUM DANA 100 125 167 250 500';
    const { pack, sourceId } = await read([row('SYNTHETIC MILLENNIUM DANA')], {
      1: [...FILLER, line],
      2: [...FILLER, line],
    });
    const rateId = pack.rates[0]!.id;
    // Make this pack the superseded predecessor of a published one.
    await RatePackageModel.updateOne({ _id: pack.id }, { $set: { status: 'superseded' } });
    const live = await RatePackageModel.create({
      supplierId,
      sourceDocumentId: sourceId,
      packName: 'Pack One',
      issueDate: today,
      nightFrom: '2031-02-01',
      nightTo: '2031-02-28',
      status: 'published',
      version: 2,
      supersedesId: pack.id,
      publishedAt: new Date(),
    });
    await HotelRateModel.updateOne({ _id: rateId }, { $unset: { 'printed.sourceSpelling': 1 } });
    const before = JSON.stringify(await HotelRateModel.findById(rateId).lean());

    const res = await request(app)
      .get(`${ADMIN}/rate-packages/${live.id}/rollback-preview`)
      .set('Cookie', jar.header());
    expect(res.status).toBe(200);
    expect(JSON.stringify(await HotelRateModel.findById(rateId).lean())).toBe(before);
  });
});

describe('later page text updates the spelling, never the approved hotel', () => {
  it('records it once two pages agree, and leaves the hotel and the name as read alone', async () => {
    const approved = await hotel('SYNTHETIC MILLENNIUM DANA');
    const { pack, sourceId } = await read([row('SYNTHETIC MILLENNIUM DANA')], {
      1: [...FILLER, 'SYNTHETIC MILLENIUM DANA 100 125 167 250 500'],
    });
    expect(pack.rates[0]!.printed.sourceSpelling ?? null).toBeNull();
    expect(pack.validation.warnings.map((w) => w.code)).toContain('name_spelling_unverified');

    await addPage(sourceId, 2, [...FILLER, 'SYNTHETIC MILLENIUM DANA 100 125 167 250 500']);
    const after = await validate(pack);
    expect(after.rates[0]!.printed.sourceSpelling).toBe('SYNTHETIC MILLENIUM DANA');
    expect(after.rates[0]!.printed.name).toBe('SYNTHETIC MILLENNIUM DANA');
    expect(after.rates[0]!.hotelName).toBe('SYNTHETIC MILLENNIUM DANA');
    expect((await HotelModel.findById(approved.id))?.canonicalName).toBe(
      'SYNTHETIC MILLENNIUM DANA',
    );
    // New evidence is a new warning set: an acceptance of the old one no longer counts.
    const stale = await publish(after, pack.warningsFingerprint ?? undefined);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('warnings_changed');
  });
});

describe('publishing with name warnings needs an acknowledgement the server checks', () => {
  async function sharedPack() {
    await hotel('BADAR TOWER');
    await hotel('YASMIN TOWER');
    return read([row('BADAR TOWER', { sharedWith: ['YASMIN TOWER'] })], {
      1: [...FILLER, 'BADAR TOWER YASMIN TOWER 100 125 167 250 500'],
    });
  }

  it('refuses without it, with another one, and from a role that may not publish', async () => {
    const { pack } = await sharedPack();
    expect(pack.validation.blocking).toEqual([]);
    expect(pack.validation.warnings.map((w) => w.code)).toContain('shared_price_row');

    const none = await publish(pack);
    expect(none.status).toBe(409);
    expect(none.body.error.code).toBe('warnings_not_acknowledged');
    const wrong = await publish(await detail(pack.id), 'a'.repeat(64));
    expect(wrong.status).toBe(409);
    expect(wrong.body.error.code).toBe('warnings_changed');
    const sales = await signInAs(app, await seedUser({ role: 'sales' }));
    const fresh = await detail(pack.id);
    expect((await publish(fresh, fresh.warningsFingerprint ?? undefined, sales)).status).toBe(403);
    expect((await RatePackageModel.findById(pack.id))?.status).toBe('needs_review');
  });

  it('records who accepted which warning on which row, and when', async () => {
    const { pack } = await sharedPack();
    const res = await publish(pack, pack.warningsFingerprint ?? undefined);
    expect(res.status).toBe(200);
    const event = await AuditEventModel.findOne({ action: 'ratePackage.publish' }).lean();
    expect(event?.actorId).toBeTruthy();
    expect(event?.at).toBeInstanceOf(Date);
    const after = event?.after as { acceptedWarnings: { code: string; path: string }[] };
    expect(after.acceptedWarnings).toContainEqual({
      code: 'shared_price_row',
      path: `rate:${pack.rates[0]!.id}`,
    });
  });
});

describe('a name the page text does not show', () => {
  it('is unverified and flagged for staff, with no spelling invented', async () => {
    await hotel('Readable Lodge');
    await hotel('Smudged Lodge');
    const { pack } = await read([row('Readable Lodge'), row('Smudged Lodge', { row: 2 })], {
      1: [...FILLER, 'Readable Lodge 100 125 167 250 500', '~~~~ 100 125 167 250 500'],
    });
    const of = (name: string) => {
      const r = pack.rates.find((x) => x.printed.name === name)!;
      return pack.validation.warnings.filter((w) => w.path === `rate:${r.id}`).map((w) => w.code);
    };
    expect(of('Smudged Lodge')).toContain('name_spelling_unverified');
    expect(of('Readable Lodge')).not.toContain('name_spelling_unverified');
    expect(pack.rates.every((r) => !r.printed.sourceSpelling)).toBe(true);
  });
});

describe('publishing called directly, without the route', () => {
  it('still requires the acknowledgement of the exact warnings', async () => {
    await hotel('BADAR TOWER');
    await hotel('YASMIN TOWER');
    const { pack } = await read([row('BADAR TOWER', { sharedWith: ['YASMIN TOWER'] })], {
      1: [...FILLER, 'BADAR TOWER YASMIN TOWER 100 125 167 250 500'],
    });
    const actor = { role: 'ops' as const };
    const deps = { storage, scanner };
    await expect(
      publishPackage(pack.id, undefined, actor, deps, pack.revision),
    ).rejects.toMatchObject({ code: 'warnings_not_acknowledged' });
    await expect(
      publishPackage(pack.id, 'b'.repeat(64), actor, deps, (await detail(pack.id)).revision),
    ).rejects.toMatchObject({ code: 'warnings_changed' });
    expect((await RatePackageModel.findById(pack.id))?.status).toBe('needs_review');
  });
});
