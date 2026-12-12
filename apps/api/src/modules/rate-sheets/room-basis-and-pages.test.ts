/**
 * Synthetic scenarios for the extraction assessment: ROOM BASIS captions, the ON BOOKING layout,
 * cross-page price protection, the DIST column and hotels sharing one printed line. No real
 * supplier document, no model call.
 */
import type { RatePackageDetailResponse, SourceCells } from '@marafiq/shared';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CookieJar,
  FixtureExtraction,
  makeSheetApp,
  seedSupplier,
  seedUser,
  signInAs,
  uploadAndExtract,
} from '../../test/helpers.js';
import mongoose from 'mongoose';
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import { createHotel } from '../hotels/hotels.service.js';
import {
  checkRowAgainstPages,
  pageTextsFromEvidence,
  sharedNamesOnOwnLine,
  type PageTexts,
} from './page-evidence.js';
import { compareWithSource, judgeSource } from './source-evidence.js';
import { validatePackage, type ValidationInput } from './validation.js';

const ADMIN = '/api/v1/admin';
let app: Express;
let extraction: FixtureExtraction;
let jar: CookieJar;
let supplierId: string;

const FLAT = 'Synthetic Flat Hotel';
const PLAIN = 'Synthetic Plain Hotel';
const BOOK = 'Synthetic Booking Hotel';
const MIXED_PRICE = 'Synthetic Mixed Hotel';
const TWIN_A = 'Synthetic Twin Tower';
const TWIN_B = 'Synthetic Twin Residence';
const DIST = 'Synthetic Distance Hotel';

beforeEach(async () => {
  ({ app, extraction } = makeSheetApp());
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  supplierId = (await seedSupplier({ name: 'Synthetic Supplier' })).id;
  for (const name of [FLAT, PLAIN, BOOK, MIXED_PRICE, TWIN_A, TWIN_B, DIST]) {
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
    );
  }
});

const blank: SourceCells = {
  distance: null,
  quint: null,
  quad: null,
  triple: null,
  double: null,
  room: null,
  rowLabel: null,
};
const today = new Date().toISOString().slice(0, 10);
const ROOM = 'ROOM BASIS';
const caps = (c: Record<string, string | null>) => ({
  quint: null,
  quad: null,
  triple: null,
  double: null,
  room: null,
  ...c,
});

function row(
  name: string,
  printed: Partial<SourceCells>,
  claim: Record<string, unknown>,
  extra = {},
) {
  return {
    city: 'makkah',
    name,
    aliasesPrinted: [],
    distanceText: null,
    distanceMeters: null,
    transportText: null,
    cells: { ...blank, ...printed },
    pricingMode: 'derived_per_person',
    room: null,
    perPerson: { quint: null, quad: null, triple: null, double: null },
    flatNote: null,
    page: 1,
    row: 1,
    confidence: 1,
    ...claim,
    ...extra,
  };
}

const pack = (hotels: unknown[]) => ({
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
});

async function read(hotels: unknown[]) {
  extraction.queue.push({ packs: [pack(hotels)] });
  const doc = await uploadAndExtract(app, jar, supplierId);
  const res = await request(app)
    .get(`${ADMIN}/rate-packages/${doc.packages[0]!.id}`)
    .set('Cookie', jar.header());
  return res.body as RatePackageDetailResponse;
}
const rateOf = (d: RatePackageDetailResponse, name: string) => {
  const r = d.rates.find((x) => x.printed.name === name);
  if (!r) throw new Error(name);
  return r;
};
const codes = (items: { code: string; path?: string }[], d: RatePackageDetailResponse, n: string) =>
  items.filter((i) => i.path === `rate:${rateOf(d, n).id}`).map((i) => i.code);

// --- A: ROOM BASIS ----------------------------------------------------------------------------

const flatCells = {
  quint: '700',
  quad: '700',
  triple: '700',
  double: '700',
  room: '700',
};
const flatClaim = { pricingMode: 'flat_per_room', room: 700 };

describe('ROOM BASIS captions', () => {
  it('a flat row with ROOM BASIS captions under every figure is per room, with no false block', async () => {
    const c = caps({ quint: ROOM, quad: ROOM, triple: ROOM, double: ROOM, room: ROOM });
    const d = await read([row(FLAT, { ...flatCells, captions: c }, flatClaim)]);
    const rate = rateOf(d, FLAT);
    expect(rate.pricingMode).toBe('flat_per_room');
    expect(rate.roomPriceMinor).toBe(70_000);
    expect(codes(d.validation.blocking, d, FLAT)).toEqual([]);
  });

  it('QUINT BED beside ROOM BASIS captions: per room, a warning, never a block', async () => {
    const c = caps({ quint: 'QUINT BED', quad: ROOM, triple: ROOM, double: ROOM, room: ROOM });
    const d = await read([row(FLAT, { ...flatCells, captions: c }, flatClaim)]);
    expect(rateOf(d, FLAT).pricingMode).toBe('flat_per_room');
    expect(codes(d.validation.blocking, d, FLAT)).toEqual([]);
    expect(codes(d.validation.warnings, d, FLAT)).toContain('mixed_captions');
  });

  it('identical figures without captions are NOT turned into a per-room price', async () => {
    const d = await read([
      row(PLAIN, flatCells, {
        room: 700,
        perPerson: { quint: 700, quad: 700, triple: 700, double: 700 },
      }),
    ]);
    const rate = rateOf(d, PLAIN);
    expect(rate.pricingMode).toBe('derived_per_person');
    // Still blocked: per-person prices equal to the room price cannot be right.
    expect(codes(d.validation.blocking, d, PLAIN)).toContain('per_person_not_below_room');
  });

  it('a flat claim without captions or a label does not make the row flat either', async () => {
    const d = await read([row(PLAIN, flatCells, flatClaim)]);
    expect(rateOf(d, PLAIN).pricingMode).toBe('derived_per_person');
    expect(codes(d.validation.blocking, d, PLAIN)).toContain('mode_conflicts_with_source');
  });

  it('a flat claim with a null per-person reading is not "dropped cells"', () => {
    const c = caps({ quint: ROOM, quad: ROOM, triple: ROOM, double: ROOM, room: ROOM });
    const check = compareWithSource(
      {
        cells: { ...blank, ...flatCells, captions: c },
        pricingMode: 'flat_per_room',
        room: 700,
        perPerson: { quint: null, quad: null, triple: null, double: null },
        flatNote: null,
      },
      null,
    );
    expect(check?.findings.map((f) => f.code)).toEqual([]);
  });

  it('a per-person claim that drops a printed cell is still caught', () => {
    const check = compareWithSource(
      {
        cells: { ...blank, quint: '50', quad: '63', room: '250' },
        pricingMode: 'derived_per_person',
        room: 250,
        perPerson: { quint: null, quad: 63, triple: null, double: null },
        flatNote: null,
      },
      null,
    );
    expect(check?.findings.map((f) => f.code)).toContain('per_person_cell_dropped');
  });
});

// --- B: ON BOOKING ----------------------------------------------------------------------------

describe('ON BOOKING layout', () => {
  const layout = {
    distance: ROOM,
    quint: ROOM,
    quad: 'ON BOOKING',
    triple: 'ON BOOKING',
    double: 'ON BOOKING',
    room: 'ON BOOKING',
  };

  it('ROOM BASIS in DIST and QUINT beside a merged ON BOOKING is price on request, price-free, unblocked', async () => {
    const d = await read([row(BOOK, layout, { pricingMode: 'on_request' })]);
    const rate = rateOf(d, BOOK);
    expect(rate.pricingMode).toBe('on_request');
    expect(rate.roomPriceMinor).toBeNull();
    expect(Object.values(rate.perPersonMinor)).toEqual([null, null, null, null]);
    expect(codes(d.validation.blocking, d, BOOK)).toEqual([]);
  });

  it('a model price for an ON BOOKING row is discarded and reported', async () => {
    const d = await read([
      row(BOOK, layout, { pricingMode: 'derived_per_person', room: 300, perPerson: { quad: 75 } }),
    ]);
    const rate = rateOf(d, BOOK);
    expect(rate.roomPriceMinor).toBeNull();
    expect(rate.perPersonMinor.quad).toBeNull();
    expect(codes(d.validation.blocking, d, BOOK)).toContain('on_request_has_price');
  });

  it('ON BOOKING printed beside a figure stores no price and stays blocked', async () => {
    const d = await read([
      row(MIXED_PRICE, { ...layout, room: '300' }, { pricingMode: 'on_request' }),
    ]);
    const rate = rateOf(d, MIXED_PRICE);
    expect(rate.roomPriceMinor).toBeNull();
    expect(codes(d.validation.blocking, d, MIXED_PRICE)).toContain('source_cells_inconsistent');
  });

  it('a staff price does not settle a distance printed in a price cell', () => {
    const check = compareWithSource(
      {
        cells: { ...blank, rowLabel: 'ON BOOKING', quad: '250 m' },
        pricingMode: 'on_request',
        room: null,
        perPerson: { quint: null, quad: null, triple: null, double: null },
        flatNote: null,
      },
      null,
    )!;
    const outcome = judgeSource({
      check,
      pricingMode: 'derived_per_person',
      review: { resolution: 'staff_price', reason: 'Quoted by phone' },
      label: 'x',
      path: 'rate:1',
    });
    expect(outcome.blocking.map((b) => b.code)).toContain('distance_in_price_field');
    expect(outcome.resolved).toBe(false);
  });

  it('a staff price is still checked by the numeric rules (per-person must be below the room price)', async () => {
    const d = await read([row(BOOK, layout, { pricingMode: 'on_request' })]);
    const rate = rateOf(d, BOOK);
    const res = await request(app)
      .patch(`${ADMIN}/hotel-rates/${rate.id}`)
      .set('Cookie', jar.header())
      .send({
        expectedRevision: d.revision,
        pricingMode: 'derived_per_person',
        roomPriceMinor: 30_000,
        perPersonMinor: { quad: 30_000 },
        sourceReview: { resolution: 'staff_price', reason: 'Quoted by phone', acknowledged: true },
      });
    expect(res.status).toBe(200);
    const after = res.body as RatePackageDetailResponse;
    expect(codes(after.validation.blocking, after, BOOK)).toContain('per_person_not_below_room');
    expect(after.validation.warnings.map((w) => w.code)).toContain(
      'on_request_price_staff_confirmed',
    );
  });
});

// --- D: distance and descriptors --------------------------------------------------------------

describe('the DIST column', () => {
  it("stores what the DIST column prints, not the model's reading of text beside the name", async () => {
    const d = await read([
      row(
        DIST,
        { distance: '250-M', descriptor: 'Ajyad Street, 400-M shuttle', quad: '63', room: '250' },
        { room: 250, perPerson: { quad: 63 } },
        { distanceText: '400-M shuttle', distanceMeters: 400 },
      ),
    ]);
    const rate = rateOf(d, DIST);
    expect(rate.printed.distanceMeters).toBe(250);
    expect(rate.printed.distanceText).toBe('250-M');
    expect(rate.printed.descriptor).toBe('Ajyad Street, 400-M shuttle');
    expect(codes(d.validation.warnings, d, DIST)).toContain('distance_cell_mismatch');
    expect(codes(d.validation.blocking, d, DIST)).toEqual([]);
    // Distance never touches a price.
    expect(rate.roomPriceMinor).toBe(25_000);
  });

  it('a blank DIST column stores no distance even if the model supplied one', async () => {
    const d = await read([
      row(
        DIST,
        { quad: '63', room: '250' },
        { room: 250, perPerson: { quad: 63 } },
        { distanceMeters: 400 },
      ),
    ]);
    expect(rateOf(d, DIST).printed.distanceMeters).toBeNull();
    expect(codes(d.validation.warnings, d, DIST)).toContain('distance_cell_mismatch');
  });
});

// --- multiple hotels on one printed line --------------------------------------------------------

describe('two hotels printed on one line', () => {
  it('keeps one rate entry with every name, and flags the shared price for staff', async () => {
    const d = await read([
      row(
        TWIN_A,
        { quad: '63', room: '250' },
        { room: 250, perPerson: { quad: 63 } },
        { sharedWith: [TWIN_B] },
      ),
    ]);
    expect(d.rates).toHaveLength(1);
    const rate = rateOf(d, TWIN_A);
    expect(rate.printed.sharedWith).toEqual([TWIN_B]);
    expect(rate.extracted?.sharedWith).toEqual([TWIN_B]);
    expect(codes(d.validation.warnings, d, TWIN_A)).toContain('shared_price_row');
  });
});

// --- C: page evidence ---------------------------------------------------------------------------

const ocr = (page: number, lines: string[]) => ({
  kind: 'ocr_text',
  location: { page },
  content: { lines: lines.map((text) => ({ text })) },
});
// Page 2 prints other hotels; page 3 prints Kiswah-like hotel with 100.
const filler = (n: number) => [
  `Other Hotel ${n} 110 120 130 140 150`,
  'Another Inn 210 220 230 240 250',
];
const evidence = (): PageTexts =>
  pageTextsFromEvidence([
    ocr(1, [...filler(1), 'Synthetic Kiswah Tower 500 510 520 530 540']),
    ocr(2, [...filler(2), 'Third Place 310 320 330 340 350']),
    ocr(3, [...filler(3), 'Synthetic Kiswah Tower 100 100 100 100 100']),
  ]);

describe('page evidence', () => {
  it('flags a price whose hotel and figures are missing from its own page but present on another', () => {
    const r = checkRowAgainstPages(evidence(), {
      page: 2,
      names: ['Synthetic Kiswah Tower'],
      figures: [100],
    });
    expect(r).toMatchObject({ outcome: 'cross_page', ownPage: 2, otherPage: 3 });
  });

  it('corroborates a price printed beside its hotel on its own page', () => {
    const r = checkRowAgainstPages(evidence(), {
      page: 3,
      names: ['Synthetic Kiswah Tower'],
      figures: [100],
    });
    expect(r.outcome).toBe('corroborated');
  });

  it('tolerates OCR noise in the hotel name', () => {
    const r = checkRowAgainstPages(evidence(), {
      page: 3,
      names: ['Synthetic Kiswah Towor'],
      figures: [100],
    });
    expect(r.outcome).toBe('corroborated');
  });

  it('finds a hotel whose words OCR glued together, and does not call a common figure proof', () => {
    const t = pageTextsFromEvidence([
      ocr(1, [
        'Other 110 120 130 140 150',
        'Another 210 220 230 240 250',
        'SYNTHETICKISWAHTOWER 100-SR 100-SR',
      ]),
      ocr(2, [
        'Other 110 120 130 140 150',
        'Another 210 220 230 100 250',
        'Third 310 320 330 340 350',
      ]),
    ]);
    expect(
      checkRowAgainstPages(t, { page: 1, names: ['Synthetic Kiswah Tower'], figures: [100] })
        .outcome,
    ).toBe('corroborated');
    // 100 is printed elsewhere on page 2, but the hotel is not: still suspected cross-page.
    expect(
      checkRowAgainstPages(t, { page: 2, names: ['Synthetic Kiswah Tower'], figures: [100] })
        .outcome,
    ).toBe('cross_page');
  });

  it('never blocks when the hotel is on its page but the figure is not read (OCR noise)', () => {
    const r = checkRowAgainstPages(evidence(), {
      page: 1,
      names: ['Synthetic Kiswah Tower'],
      figures: [999],
    });
    expect(r.outcome).toBe('uncorroborated');
  });

  it('missing page text is unverified, not confirmation', () => {
    expect(
      checkRowAgainstPages(new Map(), { page: 1, names: ['X Hotel'], figures: [100] }).outcome,
    ).toBe('no_evidence');
    const thin = pageTextsFromEvidence([ocr(1, ['X Hotel 100'])]);
    expect(
      checkRowAgainstPages(thin, { page: 1, names: ['X Hotel'], figures: [100] }).outcome,
    ).toBe('no_evidence');
  });

  it('groups PDF text chunks into lines', () => {
    const t = pageTextsFromEvidence([
      {
        kind: 'pdf_text',
        location: { page: 1, segment: 0 },
        content: {
          items: [
            { text: 'A', hasEOL: false },
            { text: 'B', hasEOL: true },
            { text: 'C', hasEOL: true },
          ],
        },
      },
    ]);
    expect(t.get(1)?.lines).toEqual(['A B', 'C']);
  });
});

describe('validation with page evidence', () => {
  const base = (
    rate: Partial<ValidationInput['rates'][number]>,
    extra: Partial<ValidationInput> = {},
  ): ValidationInput =>
    ({
      pack: {
        id: 'p',
        nightFrom: '2031-02-01',
        nightTo: '2031-02-28',
        currency: 'SAR',
        issueDate: today,
        seasonLabel: null,
        supersedesId: null,
      },
      rates: [
        {
          id: 'r1',
          hotelId: 'h1',
          suggestedHotelId: null,
          printedName: 'K',
          label: 'Kiswah',
          pricingMode: 'flat_per_room',
          roomPriceMinor: 10_000,
          perPersonMinor: { quint: null, quad: null, triple: null, double: null },
          confidence: 1,
          edited: false,
          keptFrom: null,
          ...rate,
        } as ValidationInput['rates'][number],
      ],
      visa: null,
      others: [],
      knownFlatHotelIds: new Set(['h1']),
      today,
      ...extra,
    }) as ValidationInput;

  it('blocks figure_from_other_page, worded as suspected', () => {
    const v = validatePackage(
      base({ pageCheck: { outcome: 'cross_page', ownPage: 2, otherPage: 3 } }),
    );
    const issue = v.blocking.find((b) => b.code === 'figure_from_other_page');
    expect(issue?.message).toMatch(/suspected, not proven/);
    expect(issue?.message).not.toMatch(/copied/);
  });

  it('an acceptance without the inspection confirmation does not clear the cross-page block', () => {
    const v = validatePackage(
      base({
        pageCheck: { outcome: 'cross_page', ownPage: 2, otherPage: 3 },
        sourceReview: { resolution: 'accepted_source', reason: 'Checked the original' },
      }),
    );
    expect(v.blocking.map((b) => b.code)).toContain('figure_from_other_page');
  });

  it('staff confirming they compared the row with the original turns the block into a warning', () => {
    const v = validatePackage(
      base({
        pageCheck: { outcome: 'cross_page', ownPage: 2, otherPage: 3 },
        sourceReview: {
          resolution: 'accepted_source',
          reason: 'Checked the original',
          inspectedOriginal: true,
        },
      }),
    );
    expect(v.blocking.map((b) => b.code)).not.toContain('figure_from_other_page');
    expect(v.warnings.map((w) => w.code)).toContain('figure_from_other_page_accepted');
  });

  it('an uncorroborated figure stops warning once staff compared it with the original', () => {
    const v = validatePackage(
      base({
        pageCheck: { outcome: 'uncorroborated', ownPage: 2 },
        sourceReview: {
          resolution: 'accepted_source',
          reason: 'Checked the original',
          inspectedOriginal: true,
        },
      }),
    );
    expect(v.warnings.map((w) => w.code)).not.toContain('figure_not_corroborated');
  });

  it('an uncorroborated figure is only a warning', () => {
    const v = validatePackage(base({ pageCheck: { outcome: 'uncorroborated' } }));
    expect(v.blocking.map((b) => b.code)).not.toContain('figure_not_corroborated');
    expect(v.warnings.map((w) => w.code)).toContain('figure_not_corroborated');
  });

  it('unavailable page text is stated on the pack and confirms nothing', () => {
    const v = validatePackage(
      base({ pageCheck: { outcome: 'no_evidence' } }, { pageEvidence: 'unavailable' }),
    );
    expect(v.warnings.map((w) => w.code)).toContain('page_evidence_unavailable');
    expect(v.warnings.map((w) => w.code)).not.toContain('figure_not_corroborated');
  });
});

// --- the three failures found in the second live run ---------------------------------------------

describe('regression: Al Kiswah Pack 2 inherits a price from another page', () => {
  const pages = (): PageTexts =>
    pageTextsFromEvidence([
      ocr(1, [...filler(1), 'AL KISWAH TOWER 4-STAR 300-SR 300-SR 300-SR 300-SR']),
      // The hotel IS on page 2, but its ON BOOKING cell has no figure: 300 is page 1's price.
      ocr(2, [...filler(2), 'AL KISWAH TOWER 4-STAR SHUTTLE', 'Third Place 310 320 330 340 350']),
      ocr(3, [...filler(3), 'AL KISWAH TOWER 4-STAR 100-SR 100-SR 100-SR']),
    ]);

  it('is blocked as suspected cross-page even though the hotel name is on its own page', () => {
    const r = checkRowAgainstPages(pages(), {
      page: 2,
      names: ['AL KISWAH TOWER'],
      figures: [300],
    });
    expect(r).toMatchObject({ outcome: 'cross_page', ownPage: 2, otherPage: 1 });
  });

  it('keeps a repeated price when its own page shows it beside the hotel', () => {
    const t = pageTextsFromEvidence([
      ocr(1, [...filler(1), 'AL KISWAH TOWER 300-SR 300-SR']),
      ocr(2, [...filler(2), 'AL KISWAH TOWER 300-SR 300-SR', 'Third Place 310 320 330 340 350']),
    ]);
    expect(
      checkRowAgainstPages(t, { page: 2, names: ['AL KISWAH TOWER'], figures: [300] }).outcome,
    ).toBe('corroborated');
  });

  it('does not block when no other page has the figure (plain OCR noise)', () => {
    const r = checkRowAgainstPages(pages(), {
      page: 3,
      names: ['AL KISWAH TOWER'],
      figures: [777],
    });
    expect(r.outcome).toBe('uncorroborated');
  });
});

describe('regression: the same price carried from another pack of the file', () => {
  const c = caps({ quint: ROOM, quad: ROOM, triple: ROOM, double: ROOM, room: ROOM });
  const flatRow = (page: number) =>
    row(
      FLAT,
      {
        quint: ROOM,
        quad: '300-SR',
        triple: '300-SR',
        double: '300-SR',
        room: '300-SR',
        captions: c,
      },
      { pricingMode: 'flat_per_room', room: 300 },
      { page },
    );
  const addPage = (sourceDocumentId: mongoose.Types.ObjectId, page: number, lines: string[]) =>
    DocumentEvidenceModel.create({
      sourceDocumentId,
      processingJobId: new mongoose.Types.ObjectId(),
      evidenceKey: `ocr-${page}`,
      kind: 'ocr_text',
      location: { page, segment: 1 },
      content: { lines: lines.map((text) => ({ text })) },
    });

  it('blocks the pack whose own page does not show the price, and not the one that does', async () => {
    extraction.queue.push({
      packs: [
        { ...pack([flatRow(1)]), packName: 'Pack One' },
        {
          ...pack([flatRow(2)]),
          packName: 'Pack Two',
          nightFrom: '2031-03-01',
          nightTo: '2031-03-10',
        },
      ],
    });
    const doc = await uploadAndExtract(app, jar, supplierId);
    const sourceId = (await (
      await import('./rate-sheet.model.js')
    ).RatePackageModel.findById(doc.packages[0]!.id))!.sourceDocumentId;
    await addPage(sourceId, 1, [...filler(1), `${FLAT} 300-SR 300-SR 300-SR 300-SR`]);
    // Page 2 prints the hotel, but its cell holds no figure (it is ON BOOKING on the sheet).
    await addPage(sourceId, 2, [
      ...filler(2),
      `${FLAT} 4-STAR SHUTTLE`,
      'Third Place 310 320 330 340 350',
    ]);

    const view = async (id: string) =>
      (
        await request(app)
          .post(`${ADMIN}/rate-packages/${id}/validate`)
          .set('Cookie', jar.header())
          .send({
            expectedRevision: (
              await request(app).get(`${ADMIN}/rate-packages/${id}`).set('Cookie', jar.header())
            ).body.revision,
          })
      ).body as RatePackageDetailResponse;
    const one = await view(doc.packages[0]!.id);
    const two = await view(doc.packages[1]!.id);
    expect(codes(one.validation.blocking, one, FLAT)).not.toContain('figure_from_other_page');
    const blocked = two.validation.blocking.find((b) => b.code === 'figure_from_other_page');
    expect(blocked?.message).toMatch(/same price appears beside this hotel on page 1/);
    expect(blocked?.message).toMatch(/suspected, not proven/);
  });
});

describe('regression: the same price in two packs that neither page text confirms', () => {
  it('flags both rows as a suspected carry-over, citing the other pack', async () => {
    const c = caps({ quint: ROOM, quad: ROOM, triple: ROOM, double: ROOM, room: ROOM });
    const flatRow = (page: number) =>
      row(
        FLAT,
        {
          quint: ROOM,
          quad: '100-SR',
          triple: '100-SR',
          double: '100-SR',
          room: '100-SR',
          captions: c,
        },
        { pricingMode: 'flat_per_room', room: 100 },
        { page },
      );
    extraction.queue.push({
      packs: [
        { ...pack([flatRow(2)]), packName: 'Pack Two' },
        {
          ...pack([flatRow(3)]),
          packName: 'Pack Three',
          nightFrom: '2031-03-01',
          nightTo: '2031-03-10',
        },
      ],
    });
    const doc = await uploadAndExtract(app, jar, supplierId);
    const { RatePackageModel } = await import('./rate-sheet.model.js');
    const sourceId = (await RatePackageModel.findById(doc.packages[0]!.id))!.sourceDocumentId;
    for (const page of [2, 3]) {
      await DocumentEvidenceModel.create({
        sourceDocumentId: sourceId,
        processingJobId: new mongoose.Types.ObjectId(),
        evidenceKey: `ocr-${page}`,
        kind: 'ocr_text',
        location: { page, segment: 1 },
        content: { lines: [...filler(page), `${FLAT} 4-STAR SHUTTLE`].map((text) => ({ text })) },
      });
    }
    const id = doc.packages[0]!.id;
    const rev = (await request(app).get(`${ADMIN}/rate-packages/${id}`).set('Cookie', jar.header()))
      .body.revision;
    const v = (
      await request(app)
        .post(`${ADMIN}/rate-packages/${id}/validate`)
        .set('Cookie', jar.header())
        .send({ expectedRevision: rev })
    ).body as RatePackageDetailResponse;
    const issue = v.validation.blocking.find((b) => b.code === 'figure_from_other_page');
    expect(issue?.message).toMatch(
      /identical price was read for this hotel on page 3 of the same file/,
    );
  });
});

describe('regression: Akabir Hijrah column shift', () => {
  it('ROOM BASIS read as the DIST cell on a priced row is blocked, whatever the figures say', async () => {
    const d = await read([
      row(
        PLAIN,
        // QUINT's label went into DIST, so 250/334/500/1000 landed one column too far left.
        { distance: ROOM, quint: '250', quad: '334', triple: '500', double: '1000' },
        { perPerson: { quint: 250, quad: 334, triple: 500, double: 1000 } },
      ),
    ]);
    expect(codes(d.validation.blocking, d, PLAIN)).toContain('room_basis_in_dist_column');
  });

  it('the correct reading (label in QUINT, figures in their own columns) is not flagged', async () => {
    const c = caps({ quad: ROOM, triple: ROOM, double: ROOM, room: ROOM });
    const d = await read([
      row(
        PLAIN,
        {
          distance: 'STAR 300-M',
          quint: ROOM,
          quad: '250',
          triple: '334',
          double: '500',
          room: '1000',
          captions: c,
        },
        { pricingMode: 'flat_per_room', room: 1000 },
      ),
    ]);
    const rate = rateOf(d, PLAIN);
    expect(rate.pricingMode).toBe('flat_per_room');
    expect(rate.roomPriceMinor).toBe(100_000);
    expect(rate.perPersonMinor.quint).toBeNull();
    expect(codes(d.validation.blocking, d, PLAIN)).toEqual([]);
    expect(rate.printed.distanceMeters).toBe(300);
  });
});

describe('regression: shared hotel rows', () => {
  const page = (lines: string[]) => pageTextsFromEvidence([ocr(3, [...filler(3), ...lines])]);

  it('two names on one line with one set of figures stay one shared row', () => {
    const t = page(['QASR AL SHARQ TOWER HIBA HIJRAH-6 50 63 84 125 250']);
    expect(
      sharedNamesOnOwnLine(t, {
        page: 3,
        primary: ['QASR AL SHARQ TOWER'],
        shared: ['HIBA HIJRAH-6'],
      }),
    ).toEqual([]);
  });

  it('a name with a line and prices of its own is reported, not merged', () => {
    const t = page(['QASR AL SHARQ TOWER 06 08 10 15 30', 'HIBA HIRAH-6 13 17 22 33 65']);
    expect(
      sharedNamesOnOwnLine(t, {
        page: 3,
        primary: ['QASR AL SHARQ TOWER'],
        shared: ['HIBA HIJRAH-6'],
      }),
    ).toEqual(['HIBA HIJRAH-6']);
  });

  it('a long name wrapped onto a second line with no figures is not a hotel of its own', () => {
    const t = page(['AKABIR HIJRAH/AREEJ WAFA 250 334 500 1000', 'MATHER ELITE']);
    expect(
      sharedNamesOnOwnLine(t, { page: 3, primary: ['AKABIR HIJRAH'], shared: ['MATHER ELITE'] }),
    ).toEqual([]);
  });

  it('a recurring word in another hotel name (HIJRAH) is not mistaken for the shared hotel', () => {
    const t = page([
      'QASR AL SHARQ TOWER HIBA 50 63 84 125 250',
      'AKABIR HIJRAH/AREEJ WAFA 250 334 500 1000',
    ]);
    expect(
      sharedNamesOnOwnLine(t, {
        page: 3,
        primary: ['QASR AL SHARQ TOWER'],
        shared: ['HIBA HIJRAH-6'],
      }),
    ).toEqual([]);
  });

  it('is blocked until staff check the original, then only warned', () => {
    const input = (sourceReview?: { resolution: 'accepted_source'; reason: string }) =>
      ({
        pack: {
          id: 'p',
          nightFrom: '2031-02-01',
          nightTo: '2031-02-28',
          currency: 'SAR',
          issueDate: today,
          seasonLabel: null,
          supersedesId: null,
        },
        rates: [
          {
            id: 'r1',
            hotelId: 'h1',
            suggestedHotelId: null,
            printedName: 'Q',
            label: 'Qasr',
            pricingMode: 'derived_per_person',
            roomPriceMinor: 3000,
            perPersonMinor: { quint: 600, quad: 800, triple: 1000, double: 1500 },
            confidence: 1,
            edited: false,
            keptFrom: null,
            sharedWith: ['HIBA HIJRAH-6'],
            sharedOnOwnLine: ['HIBA HIJRAH-6'],
            sourceReview,
          },
        ],
        visa: null,
        others: [],
        knownFlatHotelIds: new Set(['h1']),
        today,
      }) as unknown as ValidationInput;
    const blocked = validatePackage(input());
    expect(blocked.blocking.map((b) => b.code)).toContain('shared_name_on_own_row');
    const ok = validatePackage(
      input({ resolution: 'accepted_source', reason: 'Checked the original' }),
    );
    expect(ok.blocking.map((b) => b.code)).not.toContain('shared_name_on_own_row');
    expect(ok.warnings.map((w) => w.code)).toContain('shared_name_on_own_row_accepted');
  });

  it('two hotels that each have their own row and prices stay two separate records', async () => {
    const d = await read([
      row(TWIN_A, { quad: '06', room: '30' }, { room: 30, perPerson: { quad: 6 } }),
      row(TWIN_B, { quad: '13', room: '65' }, { room: 65, perPerson: { quad: 13 } }, { row: 2 }),
    ]);
    expect(d.rates).toHaveLength(2);
    expect(rateOf(d, TWIN_A).roomPriceMinor).toBe(3000);
    expect(rateOf(d, TWIN_B).roomPriceMinor).toBe(6500);
    expect(rateOf(d, TWIN_A).printed.sharedWith ?? []).toEqual([]);
  });
});
