/**
 * Shared price rows and printed spelling, end to end through the real extraction pipeline with a
 * stand-in reader and synthetic page text (no real supplier document, no model call).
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
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { createHotel } from '../hotels/hotels.service.js';
import { HotelRateModel } from './rate-sheet.model.js';

const ADMIN = '/api/v1/admin';
let app: Express;
let extraction: FixtureExtraction;
let jar: CookieJar;
let supplierId: string;

beforeEach(async () => {
  ({ app, extraction } = makeSheetApp());
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  supplierId = (await seedSupplier({ name: 'Synthetic Supplier' })).id;
});

const today = new Date().toISOString().slice(0, 10);
const cells = (c: Partial<SourceCells>): SourceCells => ({
  distance: null,
  quint: null,
  quad: null,
  triple: null,
  double: null,
  room: null,
  rowLabel: null,
  ...c,
});
const row = (name: string, extra: Record<string, unknown> = {}) => ({
  city: 'makkah',
  name,
  aliasesPrinted: [],
  distanceText: null,
  distanceMeters: null,
  transportText: null,
  cells: cells({ quint: '100', quad: '125', triple: '167', double: '250', room: '500' }),
  pricingMode: 'derived_per_person',
  room: 500,
  perPerson: { quint: 100, quad: 125, triple: 167, double: 250 },
  flatNote: null,
  page: 1,
  row: 1,
  confidence: 1,
  ...extra,
});
const pack = (hotels: unknown[], packName = 'Pack One') => ({
  supplierName: 'Synthetic Supplier',
  packName,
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
});

/** Upload, store page text for the file, then read it: the order the real pipeline has. */
async function read(
  packs: unknown[],
  pageText: Record<number, string[]> | null,
): Promise<RatePackageDetailResponse[]> {
  extraction.queue.push({ packs });
  const uploaded = await uploadSheet(app, jar, { supplierId });
  if (uploaded.status !== 201) throw new Error(JSON.stringify(uploaded.body));
  for (const [page, lines] of Object.entries(pageText ?? {})) {
    await DocumentEvidenceModel.create({
      sourceDocumentId: new mongoose.Types.ObjectId(uploaded.body.id as string),
      processingJobId: new mongoose.Types.ObjectId(),
      evidenceKey: `ocr-${page}`,
      kind: 'ocr_text',
      location: { page: Number(page), segment: 1 },
      content: { lines: lines.map((text) => ({ text })) },
    });
  }
  const done = await request(app)
    .post(`${ADMIN}/source-documents/${uploaded.body.id}/extract`)
    .set('Cookie', jar.header());
  if (done.status >= 300) throw new Error(JSON.stringify(done.body));
  const doc = await request(app)
    .get(`${ADMIN}/source-documents/${uploaded.body.id}`)
    .set('Cookie', jar.header());
  return Promise.all(
    (doc.body.packages as { id: string }[]).map(
      async (p) =>
        (await request(app).get(`${ADMIN}/rate-packages/${p.id}`).set('Cookie', jar.header()))
          .body as RatePackageDetailResponse,
    ),
  );
}
const codesFor = (d: RatePackageDetailResponse, rateId: string) =>
  [...d.validation.warnings, ...d.validation.blocking]
    .filter((i) => i.path === `rate:${rateId}`)
    .map((i) => i.code);

const JOINED = 'BADAR AL MASA/YASMIN AL MAJD';
const FILLER = ['PRICE LIST', 'OTHER TOWER 11 22 33 44 55'];

describe('a slash-joined name on one shared price row', () => {
  // Both parts are approved hotels: the evidence, beside the printed line, that they are two.
  beforeEach(async () => {
    for (const canonicalName of ['BADAR AL MASA', 'YASMIN AL MAJD']) {
      await createHotel(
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
    }
  });

  it('becomes one rate: first hotel as the name, the others shared, the whole text kept', async () => {
    const [d] = await read([pack([row(JOINED)])], {
      1: [...FILLER, `${JOINED} 100 125 167 250 500`],
    });
    expect(d!.rates).toHaveLength(1);
    const r = d!.rates[0]!;
    expect(r.printed.name).toBe('BADAR AL MASA');
    expect(r.printed.sharedWith).toEqual(['YASMIN AL MAJD']);
    expect(r.printed.sourceText).toBe(JOINED);
    expect(r.extracted?.sharedWith).toEqual(['YASMIN AL MAJD']);
    expect(codesFor(d!, r.id)).toContain('shared_price_row');
    expect(codesFor(d!, r.id)).not.toContain('shared_name_unclear');
    // Still the row of its own page, so the crop and original-row checks have their place.
    expect(r.sourcePage).toBe(1);
    expect(r.sourceRow).toBe(1);
  });

  it('keeps every price column once, and makes no price or record for the other hotels', async () => {
    const [d] = await read([pack([row(JOINED)])], {
      1: [...FILLER, `${JOINED} 100 125 167 250 500`],
    });
    const r = d!.rates[0]!;
    expect(r.roomPriceMinor).toBe(50000);
    expect(r.perPersonMinor).toEqual({ quint: 10000, quad: 12500, triple: 16700, double: 25000 });
    expect(await HotelRateModel.countDocuments({})).toBe(1);
    // Nothing for the shared hotel: no rate, no new hotel (only the two approved above).
    expect(await HotelModel.countDocuments({})).toBe(2);
  });

  it('keeps the complete name and flags it when the page text is missing', async () => {
    const [d] = await read([pack([row(JOINED)])], null);
    const r = d!.rates[0]!;
    expect(r.printed.name).toBe(JOINED);
    expect(r.printed.sharedWith ?? []).toEqual([]);
    expect(r.printed.sourceText).toBe(JOINED);
    expect(codesFor(d!, r.id)).toContain('shared_name_unclear');
    expect(d!.validation.warnings.map((w) => w.code)).toContain('page_evidence_unavailable');
    expect(await HotelRateModel.countDocuments({})).toBe(1);
  });

  it('keeps the complete name and flags it when the other name has its own priced line', async () => {
    const [d] = await read([pack([row(JOINED)])], {
      1: [...FILLER, `${JOINED} 100 125 167 250 500`, 'YASMIN AL MAJD 90 110 150 220 440'],
    });
    const r = d!.rates[0]!;
    expect(r.printed.name).toBe(JOINED);
    expect(r.printed.sharedWith ?? []).toEqual([]);
    expect(codesFor(d!, r.id)).toContain('shared_name_unclear');
  });

  it('keeps the complete name and flags it when the names are not on one printed line', async () => {
    const [d] = await read([pack([row(JOINED)])], {
      1: [...FILLER, 'BADAR AL MASA 100 125 167 250 500', 'YASMIN AL MAJD'],
    });
    const r = d!.rates[0]!;
    expect(r.printed.name).toBe(JOINED);
    expect(codesFor(d!, r.id)).toContain('shared_name_unclear');
  });

  it('does not split a slash inside one name, and raises nothing', async () => {
    const [d] = await read([pack([row('SHAZA WASAM-3/4')])], {
      1: [...FILLER, 'SHAZA WASAM-3/4 100 125 167 250 500'],
    });
    const r = d!.rates[0]!;
    expect(r.printed.name).toBe('SHAZA WASAM-3/4');
    expect(r.printed.sharedWith ?? []).toEqual([]);
    expect(codesFor(d!, r.id)).not.toContain('shared_name_unclear');
    expect(codesFor(d!, r.id)).not.toContain('shared_price_row');
  });

  it('does not split a joined name that is already an approved hotel', async () => {
    await createHotel(
      {
        city: 'makkah',
        canonicalName: 'Synthetic Alpha/Beta Tower',
        aliases: [],
        distanceMeters: null,
        distanceNote: '',
        transport: 'unknown',
        starRating: null,
      },
      { role: 'system' },
    );
    const [d] = await read([pack([row('Synthetic Alpha/Beta Tower')])], {
      1: [...FILLER, 'Synthetic Alpha/Beta Tower 100 125 167 250 500'],
    });
    const r = d!.rates[0]!;
    expect(r.printed.sharedWith ?? []).toEqual([]);
    expect(r.hotelName).toBe('Synthetic Alpha/Beta Tower');
  });

  it('leaves a list the reader already structured as it was given', async () => {
    const [d] = await read(
      [pack([row('QASR AL SHARQ TOWER', { sharedWith: ['HIBA HIJRAH-6'] })])],
      { 1: [...FILLER, 'QASR AL SHARQ TOWER HIBA HIJRAH-6 100 125 167 250 500'] },
    );
    const r = d!.rates[0]!;
    expect(r.printed.name).toBe('QASR AL SHARQ TOWER');
    expect(r.printed.sharedWith).toEqual(['HIBA HIJRAH-6']);
    expect(codesFor(d!, r.id)).toContain('shared_price_row');
  });
});

describe('printed spelling', () => {
  const NAME_READ = 'SYNTHETIC MILLENNIUM DANA';
  const PRINTED = 'SYNTHETIC MILLENIUM DANA';
  const line = `${PRINTED} SHUTTLE SERVICE 100 125 167 250 500`;

  it('records the exact printed spelling beside the name the model read', async () => {
    const [d] = await read([pack([row(NAME_READ)])], {
      1: [...FILLER, line],
      2: [...FILLER, line],
    });
    const r = d!.rates[0]!;
    expect(r.printed.name).toBe(NAME_READ);
    expect(r.printed.sourceSpelling).toBe(PRINTED);
    expect(codesFor(d!, r.id)).toContain('name_spelling_differs');
  });

  it('keeps the approved internal hotel name and identity apart, and never renames the hotel', async () => {
    await createHotel(
      {
        city: 'makkah',
        canonicalName: 'Synthetic Dana Residence',
        aliases: [NAME_READ],
        distanceMeters: null,
        distanceNote: '',
        transport: 'unknown',
        starRating: null,
      },
      { role: 'system' },
    );
    const [d] = await read([pack([row(NAME_READ)])], {
      1: [...FILLER, line],
      2: [...FILLER, line],
    });
    const r = d!.rates[0]!;
    expect(r.hotelName).toBe('Synthetic Dana Residence'); // the approved name, unchanged
    expect(r.printed.name).toBe(NAME_READ);
    expect(r.printed.sourceSpelling).toBe(PRINTED);
    const message = d!.validation.warnings.find(
      (w) => w.code === 'name_spelling_differs' && w.path === `rate:${r.id}`,
    )?.message;
    expect(message).toContain(PRINTED);
    expect(message).toContain('Synthetic Dana Residence');
    const hotel = await HotelModel.findOne({});
    expect(hotel?.canonicalName).toBe('Synthetic Dana Residence');
    expect(hotel?.aliases).toEqual([NAME_READ]);
  });

  it("keeps a spelling seen on one page unverified and records nothing as the sheet's", async () => {
    const [d] = await read([pack([row(NAME_READ)])], {
      1: [...FILLER, line],
      2: [...FILLER, 'NOTHING HERE 1 2 3'],
    });
    const r = d!.rates[0]!;
    expect(r.printed.name).toBe(NAME_READ);
    expect(r.printed.sourceSpelling ?? null).toBeNull();
    const codes = codesFor(d!, r.id);
    expect(codes).toContain('name_spelling_unverified');
    expect(codes).not.toContain('name_spelling_differs');
  });

  it("with no page text keeps the model's name, invents no spelling, and says nothing was confirmed", async () => {
    const [d] = await read([pack([row(NAME_READ)])], null);
    const r = d!.rates[0]!;
    expect(r.printed.name).toBe(NAME_READ);
    expect(r.printed.sourceSpelling ?? null).toBeNull();
    expect(d!.validation.warnings.map((w) => w.code)).toContain('page_evidence_unavailable');
  });

  it('does not lose a recorded spelling when the page text later cannot settle it', async () => {
    const [d] = await read([pack([row(NAME_READ)])], {
      1: [...FILLER, line],
      2: [...FILLER, line],
    });
    const id = d!.rates[0]!.id;
    await DocumentEvidenceModel.deleteMany({});
    const res = await request(app)
      .post(`${ADMIN}/rate-packages/${d!.id}/validate`)
      .set('Cookie', jar.header())
      .send({ expectedRevision: d!.revision });
    expect(res.status).toBe(200);
    const kept = await HotelRateModel.findById(id).lean();
    expect(kept?.printed?.sourceSpelling).toBe(PRINTED);
    const detail = res.body as RatePackageDetailResponse;
    expect(detail.rates[0]!.printed.sourceSpelling).toBe(PRINTED);
    expect(detail.rates[0]!.printed.name).toBe(NAME_READ);
  });
});
