/**
 * The whole path for the standard supplier table, with synthetic sheets only: a model answer
 * (cells copied as printed) -> ingestion -> validation -> staff review -> publish -> the public
 * price table -> "Request Price" -> the lead staff see. No real supplier document, no live model.
 *
 * Columns: QUINT, QUAD, TRIPLE, DOUBLE are per-person prices, ROOM is the whole room.
 */
import {
  CONSENT_TEXT_VERSION,
  type LeadDetail,
  type PublicHotel,
  type RatePackageDetailResponse,
  type SourceCells,
} from '@marafiq/shared';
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
import { AuditEventModel } from '../audit/audit.model.js';
import { createHotel } from '../hotels/hotels.service.js';
import { LeadModel } from '../leads/lead.model.js';
import { HotelRateModel } from './rate-sheet.model.js';

const ADMIN = '/api/v1/admin';
const PUBLIC = '/api/v1/public';

let app: Express;
let extraction: FixtureExtraction;
let jar: CookieJar;
let supplierId: string;
const hotelIds = new Map<string, string>();

const A = 'Synthetic Alpha Tower';
const BETA = 'Synthetic Beta House';
const GAMMA = 'Synthetic Gamma Inn';
const DELTA = 'Synthetic Delta Palace';
const ECHO = 'Synthetic Echo Suites';
const FABLE = 'Synthetic Fable Hotel';
const ROSE = 'Synthetic Rose Tower';
const ROSES = 'Synthetic Rose Towers';

beforeEach(async () => {
  ({ app, extraction } = makeSheetApp());
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  supplierId = (await seedSupplier({ name: 'Synthetic Supplier' })).id;
  hotelIds.clear();
  for (const name of [A, BETA, GAMMA, DELTA, ECHO, FABLE, ROSE, ROSES]) {
    const hotel = await createHotel(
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
    hotelIds.set(name, hotel.id);
  }
});

// --- synthetic answers ------------------------------------------------------------------------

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

interface Claim {
  pricingMode?: 'derived_per_person' | 'flat_per_room' | 'on_request';
  room?: number | null;
  perPerson?: Partial<Record<'quint' | 'quad' | 'triple' | 'double', number | null>>;
}

function row(name: string, printed: Partial<SourceCells>, claim: Claim, extra = {}) {
  return {
    city: 'makkah',
    name,
    aliasesPrinted: [],
    distanceText: printed.distance ?? null,
    distanceMeters: null,
    transportText: null,
    cells: { ...blank, ...printed },
    pricingMode: claim.pricingMode ?? 'derived_per_person',
    room: claim.room ?? null,
    perPerson: { quint: null, quad: null, triple: null, double: null, ...claim.perPerson },
    flatNote: null,
    page: 1,
    row: 1,
    confidence: 1,
    ...extra,
  };
}

/** The standard five-price row: QUINT 50, QUAD 63, TRIPLE 84, DOUBLE 125, ROOM 250. */
const standardRow = (name = A) =>
  row(
    name,
    { quint: '50', quad: '63', triple: '84', double: '125', room: '250' },
    { room: 250, perPerson: { quint: 50, quad: 63, triple: 84, double: 125 } },
  );
const onBookingRow = (name: string, claim: Claim = { pricingMode: 'on_request' }) =>
  row(name, { rowLabel: 'ON BOOKING' }, claim);

function pack(packName: string, hotels: unknown[], nights = ['2031-02-01', '2031-02-28']) {
  return {
    supplierName: 'Synthetic Supplier',
    packName,
    seasonLabel: null,
    nightFrom: nights[0],
    nightTo: nights[1],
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
  };
}

async function read(...packs: unknown[]) {
  extraction.queue.push({ packs });
  return uploadAndExtract(app, jar, supplierId);
}

const detail = async (id: string) =>
  (await request(app).get(`${ADMIN}/rate-packages/${id}`).set('Cookie', jar.header()))
    .body as RatePackageDetailResponse;

const rateOf = (d: RatePackageDetailResponse, name: string) => {
  const rate = d.rates.find((r) => r.printed.name === name);
  if (!rate) throw new Error(`no row ${name}`);
  return rate;
};

const blockingFor = (d: RatePackageDetailResponse, name: string) =>
  d.validation.blocking
    .filter((issue) => issue.path === `rate:${rateOf(d, name).id}`)
    .map((issue) => issue.code);

const patchRate = (rateId: string, revision: number, body: object) =>
  request(app)
    .patch(`${ADMIN}/hotel-rates/${rateId}`)
    .set('Cookie', jar.header())
    .send({ expectedRevision: revision, ...body });

// --- ingestion --------------------------------------------------------------------------------

describe('reading a normal row with all five prices', () => {
  it('stores QUINT 50, QUAD 63, TRIPLE 84, DOUBLE 125 and ROOM 250 exactly, each in its own field', async () => {
    const doc = await read(pack('Pack One', [standardRow()]));
    const d = await detail(doc.packages[0]!.id);
    const rate = rateOf(d, A);
    expect(rate.pricingMode).toBe('derived_per_person');
    expect(rate.roomPriceMinor).toBe(25_000);
    expect(rate.perPersonMinor).toEqual({
      quint: 5_000,
      quad: 6_300,
      triple: 8_400,
      double: 12_500,
    });
    expect(blockingFor(d, A)).toEqual([]);
    expect(rate.sourceEvidence).toMatchObject({ derivedMode: 'derived_per_person', findings: [] });
    expect(rate.priceOrigin).toBe('extracted');
    // The printed text is kept as read, next to the model's own answer.
    expect(rate.extracted?.cells).toMatchObject({ quint: '50', room: '250' });
    expect(rate.extracted?.room).toBe(250);
  });

  it('keeps the distance out of every price field, even when it looks like a price', async () => {
    const doc = await read(
      pack('Pack One', [
        row(
          BETA,
          { distance: '120', quad: '63', room: '250' },
          // The model has put the distance (120) into QUINT, which prints nothing.
          { room: 250, perPerson: { quint: 120, quad: 63 } },
          { distanceMeters: 120 },
        ),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    const rate = rateOf(d, BETA);
    expect(rate.perPersonMinor.quint).toBeNull(); // taken from the QUINT cell, which is blank
    expect(rate.printed.distanceMeters).toBe(120);
    expect(blockingFor(d, BETA)).toContain('distance_in_price_field');
  });
});

describe('blank and missing cells', () => {
  it('a blank ROOM cell stays null: no room price is calculated from the per-person cells', async () => {
    const doc = await read(
      pack('Pack One', [
        row(
          GAMMA,
          { quint: '50', quad: '63', triple: '84', double: '125' },
          { perPerson: { quint: 50, quad: 63, triple: 84, double: 125 } },
        ),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    const rate = rateOf(d, GAMMA);
    expect(rate.roomPriceMinor).toBeNull();
    expect(rate.perPersonMinor.double).toBe(12_500);
    expect(blockingFor(d, GAMMA)).toEqual(['derived_without_room']);
  });

  it('stores a numeric ROOM cell the model dropped, and blocks until staff check it', async () => {
    const doc = await read(
      pack('Pack One', [
        row(
          A,
          { quint: '50', quad: '63', triple: '84', double: '125', room: '250' },
          { room: null, perPerson: { quint: 50, quad: 63, triple: 84, double: 125 } },
        ),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    expect(rateOf(d, A).roomPriceMinor).toBe(25_000); // the printed figure, not an invented one
    expect(blockingFor(d, A)).toEqual(['room_cell_dropped']);

    const accepted = await patchRate(rateOf(d, A).id, d.revision, {
      sourceReview: {
        resolution: 'accepted_source',
        reason: 'Compared with page 1 of the original',
        inspectedOriginal: true,
      },
    });
    expect(accepted.status).toBe(200);
    expect(blockingFor(accepted.body as RatePackageDetailResponse, A)).toEqual([]);
  });

  it('refuses to accept a reading unless staff confirm they compared the row with the original', async () => {
    const doc = await read(
      pack('Pack One', [
        row(
          A,
          { quint: '50', quad: '63', triple: '84', double: '125', room: '250' },
          { room: null, perPerson: { quint: 50, quad: 63, triple: 84, double: 125 } },
        ),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    const bare = await patchRate(rateOf(d, A).id, d.revision, {
      sourceReview: { resolution: 'accepted_source' },
    });
    expect(bare.status).toBe(409);
    expect((bare.body as { error: { code: string } }).error.code).toBe('inspection_required');
    const noConfirm = await patchRate(rateOf(d, A).id, d.revision, {
      sourceReview: { resolution: 'accepted_source', reason: 'Looked fine to me' },
    });
    expect(noConfirm.status).toBe(409);
  });
});

describe('ROOM BASIS rows', () => {
  it('keeps every printed figure, including ones that repeat the room price', async () => {
    const doc = await read(
      pack('Pack One', [
        row(
          DELTA,
          { quint: 'ROOM BASIS', quad: '700', triple: '700', double: '700', room: '700' },
          {
            pricingMode: 'flat_per_room',
            room: 700,
            perPerson: { quad: 700, triple: 700, double: 700 },
          },
        ),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    const rate = rateOf(d, DELTA);
    expect(rate.pricingMode).toBe('flat_per_room');
    expect(rate.roomPriceMinor).toBe(70_000);
    expect(rate.perPersonMinor).toEqual({
      quint: null,
      quad: 70_000,
      triple: 70_000,
      double: 70_000,
    });
    expect(blockingFor(d, DELTA)).toEqual([]);
  });

  it('takes the mode from the printed label, not from the model', async () => {
    const doc = await read(
      pack('Pack One', [
        row(
          DELTA,
          { rowLabel: 'ROOM BASIS', room: '700' },
          { pricingMode: 'derived_per_person', room: 700 },
        ),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    expect(rateOf(d, DELTA).pricingMode).toBe('flat_per_room');
    expect(blockingFor(d, DELTA)).toEqual(['mode_conflicts_with_source']);
  });
});

describe('ON BOOKING rows', () => {
  it('is price on request with no figure, and nothing to resolve', async () => {
    const doc = await read(pack('Pack One', [onBookingRow(ECHO)]));
    const d = await detail(doc.packages[0]!.id);
    const rate = rateOf(d, ECHO);
    expect(rate).toMatchObject({
      pricingMode: 'on_request',
      roomPriceMinor: null,
      perPersonMinor: { quint: null, quad: null, triple: null, double: null },
    });
    expect(rate.sourceEvidence).toMatchObject({
      derivedMode: 'on_request',
      findings: [],
      resolved: true,
    });
    expect(blockingFor(d, ECHO)).toEqual([]);
  });

  it('never stores a price the model invented for it, and blocks publishing', async () => {
    const doc = await read(
      pack('Pack One', [
        row(
          FABLE,
          {
            quint: 'ON BOOKING',
            quad: 'ON BOOKING',
            triple: 'ON BOOKING',
            double: 'ON BOOKING',
            room: 'ON BOOKING',
          },
          { pricingMode: 'derived_per_person', room: 300, perPerson: { quad: 80, double: 120 } },
        ),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    const rate = rateOf(d, FABLE);
    expect(rate.pricingMode).toBe('on_request');
    expect(rate.roomPriceMinor).toBeNull();
    expect(rate.perPersonMinor).toEqual({ quint: null, quad: null, triple: null, double: null });
    expect(blockingFor(d, FABLE)).toContain('on_request_has_price');
    // The model's answer stays on the row for the reviewer to read.
    expect(rate.extracted?.room).toBe(300);
    expect(rate.sourceEvidence?.resolved).toBe(false);
    expect((await HotelRateModel.findById(rate.id).lean())?.roomPriceMinor).toBeNull();
  });

  it('refuses to price an ON BOOKING row without a reason and an acknowledgement', async () => {
    const doc = await read(pack('Pack One', [onBookingRow(ECHO)]));
    const d = await detail(doc.packages[0]!.id);
    const id = rateOf(d, ECHO).id;
    const price = { pricingMode: 'derived_per_person', roomPriceMinor: 30_000 };

    const bare = await patchRate(id, d.revision, price);
    expect(bare.status).toBe(409);
    expect(bare.body.error.code).toBe('on_request_override_required');

    const noReason = await patchRate(id, d.revision, {
      ...price,
      sourceReview: { resolution: 'staff_price', acknowledged: true },
    });
    expect(noReason.status).toBe(409);
    expect(noReason.body.error.code).toBe('staff_price_needs_reason');

    const noAck = await patchRate(id, d.revision, {
      ...price,
      sourceReview: { resolution: 'staff_price', reason: 'Quoted by phone, 3 March' },
    });
    expect(noAck.status).toBe(409);

    // Nothing was written by the refusals.
    const after = await detail(doc.packages[0]!.id);
    expect(rateOf(after, ECHO)).toMatchObject({ pricingMode: 'on_request', roomPriceMinor: null });
  });

  it('records a staff price as staff-confirmed, keeps the original evidence, and audits it', async () => {
    const doc = await read(pack('Pack One', [onBookingRow(ECHO)]));
    const d = await detail(doc.packages[0]!.id);

    const res = await patchRate(rateOf(d, ECHO).id, d.revision, {
      pricingMode: 'derived_per_person',
      roomPriceMinor: 30_000,
      perPersonMinor: { quad: 7_500 },
      sourceReview: {
        resolution: 'staff_price',
        reason: 'Quoted by phone on 3 March',
        acknowledged: true,
      },
    });
    expect(res.status).toBe(200);
    const after = res.body as RatePackageDetailResponse;
    const rate = rateOf(after, ECHO);
    expect(rate.priceOrigin).toBe('staff_confirmed');
    expect(rate.sourceReview).toMatchObject({
      resolution: 'staff_price',
      reason: 'Quoted by phone on 3 March',
    });
    expect(rate.roomPriceMinor).toBe(30_000);
    // The sheet's own evidence is untouched.
    expect(rate.extracted?.cells?.rowLabel).toBe('ON BOOKING');
    expect(rate.extracted?.room).toBeNull();
    expect(after.validation.blocking.filter((i) => i.path === `rate:${rate.id}`)).toEqual([]);
    expect(after.validation.warnings.map((w) => w.code)).toContain(
      'on_request_price_staff_confirmed',
    );

    const audit = await AuditEventModel.findOne({
      action: 'hotelRate.sourceReview.staff_price',
    }).lean();
    expect(audit?.after).toMatchObject({ reason: 'Quoted by phone on 3 March' });
  });

  it('clears typed prices when a row is switched to price on request, and flags the conversion', async () => {
    const doc = await read(pack('Pack One', [standardRow()]));
    const d = await detail(doc.packages[0]!.id);
    const res = await patchRate(rateOf(d, A).id, d.revision, { pricingMode: 'on_request' });
    expect(res.status).toBe(200);
    const after = res.body as RatePackageDetailResponse;
    expect(rateOf(after, A).roomPriceMinor).toBeNull();
    expect(rateOf(after, A).perPersonMinor.quad).toBeNull();
    // The sheet prints numbers, so this conversion needs a person to accept it.
    expect(blockingFor(after, A)).toContain('mode_conflicts_with_source');
  });
});

describe('several packs and similar names', () => {
  it("keeps each pack's own prices for the same hotel, and never lends one to an ON BOOKING pack", async () => {
    const doc = await read(
      pack('Pack One', [standardRow()]),
      pack(
        'Pack Two',
        [
          row(
            A,
            { quint: '60', quad: '75', triple: '100', double: '150', room: '300' },
            { room: 300, perPerson: { quint: 60, quad: 75, triple: 100, double: 150 } },
          ),
        ],
        ['2031-03-01', '2031-03-31'],
      ),
      pack('Pack Three', [onBookingRow(A)], ['2031-04-01', '2031-04-30']),
    );
    const byName = async (packName: string) =>
      rateOf(await detail(doc.packages.find((p) => p.packName === packName)!.id), A);
    expect((await byName('Pack One')).roomPriceMinor).toBe(25_000);
    expect((await byName('Pack Two')).roomPriceMinor).toBe(30_000);
    expect(await byName('Pack Three')).toMatchObject({
      pricingMode: 'on_request',
      roomPriceMinor: null,
      perPersonMinor: { quint: null, quad: null, triple: null, double: null },
    });
  });

  it('does not mix up similar hotel names with different prices', async () => {
    const doc = await read(
      pack('Pack One', [
        row(ROSE, { quad: '63', room: '250' }, { room: 250, perPerson: { quad: 63 } }),
        row(ROSES, { quad: '90', room: '360' }, { room: 360, perPerson: { quad: 90 } }),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    expect(rateOf(d, ROSE)).toMatchObject({ hotelName: ROSE, roomPriceMinor: 25_000 });
    expect(rateOf(d, ROSES)).toMatchObject({ hotelName: ROSES, roomPriceMinor: 36_000 });
  });
});

describe('Urdu and photographed sheets (synthetic text)', () => {
  it('reads Urdu and Persian digits and the printed currency marks', async () => {
    const doc = await read(
      pack('Pack One', [
        row(
          A,
          { quint: '۵۰', quad: '٦٣', triple: 'SR 84', double: '125 /-', room: '250-SR' },
          { room: 250, perPerson: { quint: 50, quad: 63, triple: 84, double: 125 } },
        ),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    const rate = rateOf(d, A);
    expect(rate.perPersonMinor).toEqual({
      quint: 5_000,
      quad: 6_300,
      triple: 8_400,
      double: 12_500,
    });
    expect(rate.roomPriceMinor).toBe(25_000);
    expect(blockingFor(d, A)).toEqual([]);
  });

  it('reads an Urdu ON BOOKING label as price on request', async () => {
    const doc = await read(
      pack('Pack One', [row(ECHO, { rowLabel: 'بکنگ پر' }, { pricingMode: 'on_request' })]),
    );
    expect(rateOf(await detail(doc.packages[0]!.id), ECHO).pricingMode).toBe('on_request');
  });

  it('flags a photographed cell that cannot be read as a price instead of guessing', async () => {
    const doc = await read(
      pack('Pack One', [
        row(
          A,
          { quint: '5?', quad: '63', triple: '84', double: '125', room: '250' },
          { room: 250, perPerson: { quint: 50, quad: 63, triple: 84, double: 125 } },
        ),
      ]),
    );
    const d = await detail(doc.packages[0]!.id);
    expect(rateOf(d, A).perPersonMinor.quint).toBeNull(); // not guessed
    expect(blockingFor(d, A).sort()).toEqual(['figure_not_in_source', 'source_cells_inconsistent']);
  });
});

describe('older records and answers without cells', () => {
  it('handles an answer with no cells as before, and stores a repeated room figure as printed', async () => {
    const legacy = row(
      DELTA,
      {},
      {
        pricingMode: 'flat_per_room',
        room: 700,
        perPerson: { quad: 700, triple: 700, double: 700 },
      },
    ) as Record<string, unknown>;
    delete legacy.cells;
    const doc = await read(pack('Pack One', [legacy]));
    const d = await detail(doc.packages[0]!.id);
    const rate = rateOf(d, DELTA);
    expect(rate.roomPriceMinor).toBe(70_000);
    expect(rate.perPersonMinor.quad).toBe(70_000);
    expect(rate.sourceEvidence).toBeNull();
    expect(blockingFor(d, DELTA)).toEqual([]);
  });

  it('does not invent a room price for an older per-person record with a null room', async () => {
    const legacy = row(
      A,
      {},
      { perPerson: { quint: 50, quad: 63, triple: 84, double: 125 } },
    ) as Record<string, unknown>;
    delete legacy.cells;
    const doc = await read(pack('Pack One', [legacy]));
    const d = await detail(doc.packages[0]!.id);
    expect(rateOf(d, A).roomPriceMinor).toBeNull();
    expect(blockingFor(d, A)).toEqual(['derived_without_room']);
  });
});

// --- publish, public price table, Request Price ----------------------------------------------

describe('from publication to the customer and the staff inbox', () => {
  async function publish(packId: string) {
    const url = `${ADMIN}/rate-packages/${packId}`;
    const rechecked = await request(app)
      .post(`${url}/validate`)
      .set('Cookie', jar.header())
      .send({ expectedRevision: (await detail(packId)).revision });
    const { revision, warningsFingerprint } = rechecked.body as RatePackageDetailResponse;
    return request(app)
      .post(`${url}/publish`)
      .set('Cookie', jar.header())
      .send({
        expectedRevision: revision,
        ...(warningsFingerprint && { acknowledgedWarnings: warningsFingerprint }),
      });
  }

  it('blocks publishing while an ON BOOKING conflict is unresolved, and allows it once staff settle it', async () => {
    const doc = await read(
      pack('Pack One', [
        standardRow(),
        onBookingRow(FABLE, { pricingMode: 'on_request', room: 300 }),
      ]),
    );
    const packId = doc.packages[0]!.id;
    const refused = await publish(packId);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body.error.code).toBe('blocking_errors');
    const d = await detail(packId);
    expect(d.status).not.toBe('published');
    expect(blockingFor(d, FABLE)).toContain('on_request_has_price');

    const settled = await patchRate(rateOf(d, FABLE).id, d.revision, {
      sourceReview: { resolution: 'keep_on_request' },
    });
    expect(settled.status).toBe(200);
    expect((await publish(packId)).status).toBe(200);
  });

  it('shows numeric rows with their prices apart, and ON BOOKING rows as price on request', async () => {
    const doc = await read(pack('Pack One', [standardRow(), onBookingRow(ECHO)]));
    expect((await publish(doc.packages[0]!.id)).status).toBe(200);

    const hotels = (await request(app).get(`${PUBLIC}/hotels`)).body.items as PublicHotel[];
    const alpha = hotels.find((h) => h.name === A)!;
    expect(alpha.rates).toHaveLength(1);
    const seen = alpha.rates[0]!;
    expect(seen).toMatchObject({
      status: 'priced',
      basis: 'per_person',
      packName: 'Pack One',
      supplierName: 'Synthetic Supplier',
    });
    expect(seen.perPerson.quint?.minorSAR).toBe(5_000);
    expect(seen.perPerson.quad?.minorSAR).toBe(6_300);
    expect(seen.perPerson.triple?.minorSAR).toBe(8_400);
    expect(seen.perPerson.double?.minorSAR).toBe(12_500);
    expect(seen.room?.minorSAR).toBe(25_000);

    const echo = hotels.find((h) => h.name === ECHO)!;
    expect(echo.onRequestOnly).toBe(true);
    expect(echo.fromPerPerson).toBeNull();
    expect(echo.fromPerRoom).toBeNull();
    expect(echo.rates[0]).toMatchObject({
      status: 'on_request',
      basis: null,
      room: null,
      perPerson: { quint: null, quad: null, triple: null, double: null },
    });
  });

  it('"Request Price" creates a lead that carries the hotel, pack and dates, visible to staff', async () => {
    const doc = await read(pack('Pack One', [onBookingRow(ECHO), standardRow()]));
    const packId = doc.packages[0]!.id;
    expect((await publish(packId)).status).toBe(200);
    const hotelId = hotelIds.get(ECHO)!;

    const body = (hotel = hotelId) => ({
      source: 'hotels',
      traveler: { name: 'Test Customer', phone: '0300 1234567', language: 'en' },
      notes: '',
      consent: { accepted: true, textVersion: CONSENT_TEXT_VERSION },
      priceRequest: {
        hotelId: hotel,
        packageId: packId,
        nightFrom: '2031-02-05',
        nightTo: '2031-02-12',
      },
    });
    const sent = await request(app).post(`${PUBLIC}/inquiries`).send(body());
    expect(sent.status).toBe(201);

    const lead = await LeadModel.findOne({ reference: sent.body.reference }).lean();
    expect(lead?.source).toBe('hotels');
    expect(lead?.priceRequest).toMatchObject({
      hotelId,
      hotelName: ECHO,
      packageId: packId,
      packName: 'Pack One',
      supplierName: 'Synthetic Supplier',
      nightFrom: '2031-02-05',
      nightTo: '2031-02-12',
    });

    // Staff see it in the existing leads workflow.
    const staff = await signInAs(app, await seedUser({ role: 'sales' }));
    const seen = await request(app)
      .get(`${ADMIN}/leads/${String(lead!._id)}`)
      .set('Cookie', staff.header());
    expect(seen.status).toBe(200);
    expect((seen.body as LeadDetail).priceRequest).toMatchObject({
      hotelName: ECHO,
      packName: 'Pack One',
    });

    // The same person asking about the same hotel twice is one inquiry; a different hotel is another.
    const again = await request(app).post(`${PUBLIC}/inquiries`).send(body());
    expect(again.body).toMatchObject({ reference: sent.body.reference, duplicate: true });
    const other = await request(app)
      .post(`${PUBLIC}/inquiries`)
      .send(body(hotelIds.get(A)!));
    expect(other.status).toBe(201);
    expect(other.body.duplicate).toBe(false);
  });

  it('refuses a price request for a hotel that does not exist', async () => {
    const res = await request(app)
      .post(`${PUBLIC}/inquiries`)
      .send({
        source: 'hotels',
        traveler: { name: 'Test Customer', phone: '0300 1234567', language: 'en' },
        notes: '',
        consent: { accepted: true, textVersion: CONSENT_TEXT_VERSION },
        priceRequest: { hotelId: '65f000000000000000000000' },
      });
    expect(res.status).toBe(404);
  });
});
