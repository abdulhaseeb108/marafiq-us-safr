/**
 * Data-quality regressions, replayed from SYNTHETIC answers (test/fixtures/gemini-answers):
 * invented data that reproduces behaviours the safeguards must handle. It is not evidence of how
 * any model reads any sheet. No AI is called: each answer is handed to the real upload,
 * ingestion, validation, review and publication code through the API, against an in-memory
 * database.
 *
 * Behaviours covered: a column shift on a room-basis row, flat-room rows, and a wrong hotel
 * alias that would give a hotel another line's price.
 */
import type { CalculationResult, RatePackageDetail, SourceDocumentView } from '@marafiq/shared';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  largeSheetBytes,
  loadSavedAnswer,
  seedSyntheticHotels,
  SHEET_FILE_NAMES,
  SHEET_OF_ANSWER,
  SHEET_ROOM_BASIS_ROW,
  sheetBytes,
  type SavedAnswerName,
} from '../../test/gemini-answers.js';
import {
  CookieJar,
  FixtureExtraction,
  makeSheetApp,
  seedHotel,
  seedSupplier,
  seedUser,
  signInAs,
  uploadSheet,
} from '../../test/helpers.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { updateHotel } from '../hotels/hotels.service.js';
import { asReviewed } from '../../test/reviewed.js';
import { SourceDocumentModel } from './rate-sheet.model.js';

const DOCS = '/api/v1/admin/source-documents';
const PACKS = '/api/v1/admin/rate-packages';
const RATES = '/api/v1/admin/hotel-rates';
const SAR = (n: number) => n * 100;

let app: Express;
let ops: CookieJar;
let admin: CookieJar;
let extraction: FixtureExtraction;
let supplierId: string;

beforeEach(async () => {
  ({ app, extraction } = makeSheetApp());
  ops = await signInAs(app, await seedUser({ role: 'ops' }));
  admin = await signInAs(app, await seedUser({ role: 'admin' }));
  supplierId = (await seedSupplier({ name: 'Example Test Supplier' })).id;
  await seedSyntheticHotels();
});

const get = (url: string, jar = ops) => request(app).get(url).set('Cookie', jar.header());
const post = async (url: string, body: object = {}, jar = ops) => {
  const sent = await asReviewed('post', url, body);
  return request(app).post(sent.url).set('Cookie', jar.header()).send(sent.body);
};
const patch = async (url: string, body: object) => {
  const sent = await asReviewed('patch', url, body);
  return request(app).patch(sent.url).set('Cookie', ops.header()).send(sent.body);
};
const del = async (url: string) => {
  const sent = await asReviewed('delete', url);
  return request(app).delete(sent.url).set('Cookie', ops.header());
};

const detail = async (id: string) => (await get(`${PACKS}/${id}`)).body as RatePackageDetail;
const rowFor = (pack: RatePackageDetail, name: RegExp) => {
  // The name as the sheet printed it comes first: a linked hotel's own name can contain a
  // neighbouring fragment (the Willow hotel is called "...Birch Annex-3..."), so matching on the
  // hotel name alone would find the wrong row.
  const row =
    pack.rates.find((r) => name.test(r.printed.name)) ??
    pack.rates.find((r) => name.test(r.hotelName ?? ''));
  if (!row) throw new Error(`no row ${name} in ${pack.packName}`);
  return row;
};
const codes = (list: { code: string }[]) => list.map((i) => i.code);

/** Hands a saved answer to the real pipeline and returns the packs it produced, in sheet order. */
async function readSheet(
  name: SavedAnswerName,
  options: { documentId?: string; content?: Buffer } = {},
) {
  const sheet = SHEET_OF_ANSWER[name];
  extraction.queue.push(loadSavedAnswer(name));
  let documentId = options.documentId;
  if (!documentId) {
    const upload = await uploadSheet(app, ops, {
      supplierId,
      fileName: SHEET_FILE_NAMES[sheet],
      content: options.content ?? sheetBytes(sheet),
    });
    expect(upload.status).toBe(201);
    documentId = upload.body.id as string;
  }
  const started = await post(`${DOCS}/${documentId}/extract`);
  expect(started.status).toBe(202);
  const doc = (await get(`${DOCS}/${documentId}`)).body as SourceDocumentView;
  const live = doc.packages.filter((p) => p.status !== 'rejected');
  const packs: RatePackageDetail[] = [];
  for (const p of live) packs.push(await detail(p.id));
  return { doc, documentId, packs };
}

const hotelByName = async (name: RegExp) => {
  const hotels = await HotelModel.find({}).lean();
  const found = hotels.find((h) => name.test(h.canonicalName));
  if (!found) throw new Error(`no hotel ${name}`);
  return found;
};

// ================================================================================================
describe('a column shift on a room-basis row', () => {
  it('the fixture carries the defect: a quint figure where the sheet has only a label', async () => {
    const answer = loadSavedAnswer('file1-live');
    answer.packs.forEach((pack, i) => {
      const granite = pack.hotels.find((h) => /GRANITE PILOT/i.test(h.name))!;
      const truth = SHEET_ROOM_BASIS_ROW[i]!;
      expect(granite.room).toBe(truth.room); // the room price itself is right
      expect(granite.perPerson.quint).not.toBeNull(); // ...but a quint figure exists
      expect(granite.perPerson).toMatchObject({
        quint: truth.quad,
        quad: truth.triple,
        triple: truth.double,
      }); // one column left
    });
  });

  it('keeps the shifted figures exactly as read: nothing is corrected silently', async () => {
    const { packs } = await readSheet('file1-live');
    packs.forEach((pack, i) => {
      const row = rowFor(pack, /GRANITE PILOT/i);
      const truth = SHEET_ROOM_BASIS_ROW[i]!;
      expect(row.perPersonMinor.quint).toBe(SAR(truth.quad)); // still in the wrong column
      expect(row.perPersonMinor.quad).toBe(SAR(truth.triple));
      expect(row.perPersonMinor.triple).toBe(SAR(truth.double));
      expect(row.roomPriceMinor).toBe(SAR(truth.room)); // the price itself is right
    });
  });

  it('warns, per pack, which occupancy figures to check, without blocking', async () => {
    const { packs } = await readSheet('file1-live');
    packs.forEach((pack, i) => {
      const row = rowFor(pack, /GRANITE PILOT/i);
      const truth = SHEET_ROOM_BASIS_ROW[i]!;
      const warning = pack.validation.warnings.find(
        (w) => w.code === 'flat_occupancy_suspect' && w.path === `rate:${row.id}`,
      );
      expect(warning, pack.packName).toBeDefined();
      expect(warning?.message).toContain(`quint (SAR ${truth.quad})`);
      expect(warning?.message).toContain(`quad (SAR ${truth.triple})`);
      expect(warning?.message).toContain(`triple (SAR ${truth.double})`);
      expect(warning?.message).toContain('shifted one column to the left');
      expect(codes(pack.validation.blocking)).toEqual([]);
    });
  });

  it('can still be published once the warning is acknowledged: the price is unaffected', async () => {
    const { packs } = await readSheet('file1-live');
    const first = packs[0]!;
    expect(
      (await post(`${PACKS}/${first.id}/publish`, { acknowledgeWarnings: false })).status,
    ).toBe(409);
    const published = await post(`${PACKS}/${first.id}/publish`, { acknowledgeWarnings: true });
    expect(published.status).toBe(200);
    // Publishing did not touch the figures.
    expect(rowFor(await detail(first.id), /GRANITE PILOT/i).perPersonMinor.quint).toBe(
      SAR(SHEET_ROOM_BASIS_ROW[0].quad),
    );
  });

  it('a person can correct it, and the original answer stays visible', async () => {
    const { packs } = await readSheet('file1-live');
    const pack = packs[0]!;
    const row = rowFor(pack, /GRANITE PILOT/i);
    const fixed = await patch(`${RATES}/${row.id}`, {
      perPersonMinor: { quint: null, quad: SAR(185), triple: SAR(247), double: SAR(370) },
    });
    expect(fixed.status).toBe(200);
    const after = fixed.body as RatePackageDetail;
    expect(after.validation.warnings.some((w) => w.code === 'flat_occupancy_suspect')).toBe(false);
    const edited = rowFor(after, /GRANITE PILOT/i);
    expect(edited).toMatchObject({
      edited: true,
      perPersonMinor: { quint: null, quad: SAR(185), triple: SAR(247), double: SAR(370) },
    });
    // ...while the model's own answer is still there to compare.
    expect(edited.extracted?.perPerson).toEqual({
      quint: 185,
      quad: 247,
      triple: 370,
      double: 740,
    });
  });

  it.each<SavedAnswerName>(['file1-earlier', 'file2-live', 'file2-earlier'])(
    'the correctly aligned answers raise nothing for the room-basis row (%s)',
    async (name) => {
      const { packs } = await readSheet(name);
      for (const [i, pack] of packs.entries()) {
        const row = rowFor(pack, /GRANITE PILOT/i);
        const truth = SHEET_ROOM_BASIS_ROW[i]!;
        expect(row.perPersonMinor).toEqual({
          quint: null,
          quad: SAR(truth.quad),
          triple: SAR(truth.triple),
          double: SAR(truth.double),
        });
        expect(pack.validation.warnings.some((w) => w.code === 'flat_occupancy_suspect')).toBe(
          false,
        );
      }
    },
  );
});

// ================================================================================================
describe('a flat-room hotel with the room price under every column', () => {
  it('a room price repeated in the per-person slots is stored as printed, and the room price still prices the stay', async () => {
    const { packs } = await readSheet('file1-live');
    const row = rowFor(packs[0]!, /PINE FIXTURE/i);
    expect(row).toMatchObject({ pricingMode: 'flat_per_room', roomPriceMinor: SAR(421) });
    // Every printed figure is kept, in its own column: none is dropped for equalling the room price.
    expect(row.perPersonMinor).toEqual({
      quint: SAR(421),
      quad: SAR(421),
      triple: SAR(421),
      double: SAR(421),
    });
    expect(row.extracted?.perPerson).toEqual({ quint: 421, quad: 421, triple: 421, double: 421 }); // as returned
    expect(row.systemChanges).toEqual([]);
    // A room price repeated under every column is a legitimate convention: no occupancy warning.
    expect(
      packs[0]!.validation.warnings.some(
        (w) => w.code === 'flat_occupancy_suspect' && w.path === `rate:${row.id}`,
      ),
    ).toBe(false);
  });

  it('is on request in the second pack and flat again in the third', async () => {
    const { packs } = await readSheet('file1-live');
    expect(rowFor(packs[1]!, /PINE FIXTURE/i).pricingMode).toBe('on_request');
    expect(rowFor(packs[2]!, /PINE FIXTURE/i)).toMatchObject({
      pricingMode: 'flat_per_room',
      roomPriceMinor: SAR(139),
    });
  });

  it('prices a stay per room from the published rate: 3 nights x SAR 421 = SAR 1263', async () => {
    const { packs } = await readSheet('file1-live');
    expect(
      (await post(`${PACKS}/${packs[0]!.id}/publish`, { acknowledgeWarnings: true })).status,
    ).toBe(200);
    expect((await post('/api/v1/admin/fx', { rate: '75.00' }, admin)).status).toBe(201);
    const pine = await hotelByName(/pine fixture/i);
    const res = await request(app)
      .post('/api/v1/public/calculate')
      .send({
        departureCity: 'Islamabad',
        arrivalDate: '2027-05-05',
        nightsMakkah: 3,
        nightsMadinah: 0,
        order: 'makkah_first',
        travelers: { adults: 2 },
        rooms: [{ occupancy: 'double', persons: 2 }],
        hotels: { makkah: String(pine._id) },
        visa: 'direct',
        flight: 'estimate',
      });
    expect(res.status).toBe(200);
    const hotel = (res.body as CalculationResult).lineItems.find((l) => l.kind === 'hotel');
    expect(hotel).toMatchObject({
      basis: 'per_room',
      unitMinorSAR: SAR(421),
      amountMinorSAR: SAR(1263),
    });
  });
});

// ================================================================================================
describe('the raw extraction stays visible next to what was stored', () => {
  it("shows the model's answer, what was stored, what changed, and what is current", async () => {
    const { packs } = await readSheet('file1-live');
    const row = rowFor(packs[0]!, /GRANITE PILOT/i);
    expect(row.extracted).toMatchObject({
      pricingMode: 'flat_per_room',
      room: 740,
      perPerson: { quint: 185, quad: 247, triple: 370, double: 740 },
    });
    expect(row.ingested).toEqual({
      pricingMode: 'flat_per_room',
      roomPriceMinor: SAR(740),
      perPersonMinor: { quint: SAR(185), quad: SAR(247), triple: SAR(370), double: SAR(740) },
    });
    expect(row.perPersonMinor).toEqual(row.ingested?.perPersonMinor); // nothing edited yet
    expect(row.systemChanges).toEqual([]); // nothing changed between the answer and what is stored
  });

  it('a staff edit changes the current values only; the raw answer and the ingested values stay', async () => {
    const { packs } = await readSheet('file1-live');
    const row = rowFor(packs[0]!, /GRANITE PILOT/i);
    const res = await patch(`${RATES}/${row.id}`, { perPersonMinor: { quint: null } });
    const edited = rowFor(res.body as RatePackageDetail, /GRANITE PILOT/i);
    expect(edited.perPersonMinor.quint).toBeNull(); // current
    expect(edited.ingested?.perPersonMinor.quint).toBe(SAR(185)); // as ingested
    expect(edited.extracted?.perPerson.quint).toBe(185); // as the model returned it
    expect(edited.edited).toBe(true);
  });

  it('rows added by hand have no model answer, and say so', async () => {
    const { packs } = await readSheet('file2-live');
    const hotel = await seedHotel({ city: 'makkah', canonicalName: 'Hand Added Tower' });
    const added = await post(`${PACKS}/${packs[0]!.id}/hotel-rates`, {
      hotelId: hotel.id,
      pricingMode: 'flat_per_room',
      roomPriceMinor: SAR(450),
    });
    expect(added.status).toBe(201);
    expect(rowFor(added.body as RatePackageDetail, /Hand Added/).extracted).toBeNull();
  });

  it('the whole raw answer is still never returned by any route', async () => {
    const { documentId } = await readSheet('file1-live');
    const body = JSON.stringify((await get(`${DOCS}/${documentId}`)).body);
    expect(body).not.toContain('SYNTHETIC SUPPLIER GROUP'); // supplierName from the raw answer
    expect((await SourceDocumentModel.findById(documentId).lean())?.extractionRaw).toBeTruthy();
  });
});

// ================================================================================================
describe('hotel mapping: a wrong alias must not quietly become trusted', () => {
  it('refuses to link "BIRCH ANNEX-3" to the Cedar hotel without an explicit confirmation', async () => {
    const { packs } = await readSheet('file1-earlier');
    const cedar = await hotelByName(/cedar test lodge/i);
    const before = [...cedar.aliases];
    const row = rowFor(packs[0]!, /BIRCH ANNEX-3/i);
    expect(row.hotelId).toBeNull();

    const refused = await post(`${RATES}/${row.id}/confirm-hotel`, {
      action: 'map',
      hotelId: String(cedar._id),
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('weak_name_match');
    expect(refused.body.error.message).toContain('BIRCH ANNEX-3');
    expect(refused.body.error.message).toContain('Cedar Test Lodge');
    expect((await HotelModel.findById(cedar._id).lean())?.aliases).toEqual(before);
    expect(rowFor(await detail(packs[0]!.id), /BIRCH ANNEX-3/i).hotelId).toBeNull();
  });

  it('when staff do confirm a weak link, it applies to that row only and the name is NOT remembered', async () => {
    const { packs, documentId } = await readSheet('file1-earlier');
    const cedar = await hotelByName(/cedar test lodge/i);
    const before = [...cedar.aliases];
    const row = rowFor(packs[0]!, /BIRCH ANNEX-3/i);

    const linked = await post(`${RATES}/${row.id}/confirm-hotel`, {
      action: 'map',
      hotelId: String(cedar._id),
      confirmWeakMatch: true,
    });
    expect(linked.status).toBe(200);
    expect(rowFor(linked.body as RatePackageDetail, /BIRCH ANNEX-3/i).hotelName).toMatch(/Cedar/);
    expect((await HotelModel.findById(cedar._id).lean())?.aliases).toEqual(before); // no alias learned

    const audit = await AuditEventModel.findOne({
      action: 'hotelRate.confirm_hotel',
      entityId: row.id,
    }).lean();
    expect(audit?.after).toMatchObject({ weakMatchConfirmed: true, aliasLearned: false });

    // Reading the sheet again does not link that name to Cedar: nothing was trusted.
    const again = await readSheet('file1-earlier', { documentId });
    expect(rowFor(again.packs[0]!, /BIRCH ANNEX-3/i).hotelId).toBeNull();
  });

  it('a correct mapping still works and is remembered (existing valid mappings are preserved)', async () => {
    const { packs, documentId } = await readSheet('file1-earlier');
    const olive = await hotelByName(/olive specimen/i);
    const row = rowFor(packs[0]!, /^OLIVE SPECIMEN$/i); // the first half of "OLIVE SPECIMEN/HAZEL REHEARSAL"
    expect(row.hotelId).toBeNull();

    const res = await post(`${RATES}/${row.id}/confirm-hotel`, {
      action: 'map',
      hotelId: String(olive._id),
    });
    expect(res.status).toBe(200);
    expect((await HotelModel.findById(olive._id).lean())?.aliases).toContain('OLIVE SPECIMEN');

    // Next time the sheet is read, that name links by itself.
    const again = await readSheet('file1-earlier', { documentId });
    expect(rowFor(again.packs[0]!, /^OLIVE SPECIMEN$/i).hotelId).toBe(String(olive._id));
  });

  it('a second fragment of a hotel that already has a row is refused as before, not turned into a weak-match question', async () => {
    const { packs } = await readSheet('file1-earlier');
    const willow = await hotelByName(/willow sample/i);
    // Already linked, through the old name printed beside it.
    expect(rowFor(packs[0]!, /^WILLOW SAMPLE HOUSE$/i).hotelId).toBe(String(willow._id));
    const res = await post(`${RATES}/${rowFor(packs[0]!, /^BIRCH ANNEX-3$/i).id}/confirm-hotel`, {
      action: 'map',
      hotelId: String(willow._id),
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('hotel_already_in_pack');
  });

  it('each half of a combined line maps to its hotel without a confirmation', async () => {
    const { packs } = await readSheet('file1-earlier');
    const cedar = await hotelByName(/cedar test lodge/i);
    const res = await post(
      `${RATES}/${rowFor(packs[0]!, /^CEDAR TEST LODGE$/i).id}/confirm-hotel`,
      { action: 'map', hotelId: String(cedar._id) },
    );
    expect(res.status).toBe(200);
    expect((await HotelModel.findById(cedar._id).lean())?.aliases).toContain('CEDAR TEST LODGE');
  });

  it('keeps the existing hard refusals ahead of the new one (other city, hotel already in the pack)', async () => {
    const { packs } = await readSheet('file1-earlier');
    const row = rowFor(packs[0]!, /BIRCH ANNEX-3/i);
    const madinah = await hotelByName(/ivory mockup/i);
    expect(
      (
        await post(`${RATES}/${row.id}/confirm-hotel`, {
          action: 'map',
          hotelId: String(madinah._id),
        })
      ).status,
    ).toBe(400);
    const slate = await hotelByName(/slate demo/i);
    const taken = await post(`${RATES}/${row.id}/confirm-hotel`, {
      action: 'map',
      hotelId: String(slate._id),
    });
    expect(taken.body.error.code).toBe('hotel_already_in_pack');
  });

  it('rejects a confirmation flag that is not a boolean', async () => {
    const { packs } = await readSheet('file1-earlier');
    const cedar = await hotelByName(/cedar test lodge/i);
    const res = await post(`${RATES}/${rowFor(packs[0]!, /BIRCH ANNEX-3/i).id}/confirm-hotel`, {
      action: 'map',
      hotelId: String(cedar._id),
      confirmWeakMatch: 'yes',
    });
    expect(res.status).toBe(400);
  });
});

// ================================================================================================
describe('two rows claiming one hotel: show every price, never pick the first', () => {
  /** A hotel left carrying an alias that belongs to another line of the sheet. */
  async function poisonCedar() {
    const cedar = await hotelByName(/cedar test lodge/i);
    await updateHotel(
      String(cedar._id),
      { aliases: [...cedar.aliases, 'CEDAR TEST LODGE', 'BIRCH ANNEX-3'] },
      { role: 'system' },
    );
    return cedar;
  }

  it('links neither row, and blocks with both rows and both prices on screen', async () => {
    const cedar = await poisonCedar();
    const { packs } = await readSheet('file1-earlier');
    const pack = packs[0]!;
    const wrong = rowFor(pack, /BIRCH ANNEX-3/i); // the Willow line: room 383, comes FIRST on the sheet
    const real = rowFor(pack, /^CEDAR TEST LODGE$/i); // the Cedar line: room 563
    expect(wrong.sourceRow).toBeLessThan(real.sourceRow!);

    // The old rule linked whichever came first (the wrong one). Now neither is linked.
    expect(wrong.hotelId).toBeNull();
    expect(real.hotelId).toBeNull();
    expect(wrong.suggestedHotelId).toBe(String(cedar._id));
    expect(real.suggestedHotelId).toBe(String(cedar._id));

    const conflict = pack.validation.blocking.find((b) => b.code === 'hotel_claim_conflict');
    expect(conflict?.message).toContain('"BIRCH ANNEX-3" (room SAR 383');
    expect(conflict?.message).toContain('"CEDAR TEST LODGE" (room SAR 563');
    expect(conflict?.message).toContain('The system did not pick one');
  });

  it('cannot be published, even with warnings acknowledged', async () => {
    await poisonCedar();
    const { packs } = await readSheet('file1-earlier');
    const refused = await post(`${PACKS}/${packs[0]!.id}/publish`, { acknowledgeWarnings: true });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('blocking_errors');
  });

  it('staff remove the wrong row, link the right one, and Cedar keeps its true price (SAR 563)', async () => {
    const cedar = await poisonCedar();
    const { packs } = await readSheet('file1-earlier');
    const pack = packs[0]!;

    expect((await del(`${RATES}/${rowFor(pack, /BIRCH ANNEX-3/i).id}`)).status).toBe(200);
    const after = await detail(pack.id);
    expect(codes(after.validation.blocking)).not.toContain('hotel_claim_conflict');

    // The remaining "CEDAR TEST LODGE" row now links, by its own (already known) name.
    const link = await post(`${RATES}/${rowFor(after, /^CEDAR TEST LODGE$/i).id}/confirm-hotel`, {
      action: 'map',
      hotelId: String(cedar._id),
    });
    expect(link.status).toBe(200);
    const row = rowFor(link.body as RatePackageDetail, /^CEDAR TEST LODGE$/i);
    expect(row.hotelId).toBe(String(cedar._id));
    expect(row.roomPriceMinor).toBe(SAR(563));
  });

  it('rows that agree on the price are still one row printed twice: the first links, the rest are left for staff', async () => {
    const granite = await hotelByName(/granite pilot/i);
    await updateHotel(
      String(granite._id),
      { aliases: [...granite.aliases, 'GRANITE PILOT INN', 'AMBER TRIAL STAY'] },
      { role: 'system' },
    );
    const { packs } = await readSheet('file1-earlier');
    const first = rowFor(packs[0]!, /^GRANITE PILOT INN$/i);
    const second = rowFor(packs[0]!, /^AMBER TRIAL STAY$/i);
    expect(first.hotelId).toBe(String(granite._id));
    expect(second.hotelId).toBeNull();
    expect(second.suggestedHotelId).toBe(String(granite._id));
    expect(codes(packs[0]!.validation.blocking)).not.toContain('hotel_claim_conflict');
  });

  it.each<SavedAnswerName>(['file1-live', 'file2-live', 'file2-earlier'])(
    'existing mappings are unchanged: every row of %s links to its hotel with no conflict',
    async (name) => {
      const { packs } = await readSheet(name);
      expect(packs).toHaveLength(3);
      for (const pack of packs) {
        expect(
          pack.rates.every((r) => r.hotelId !== null),
          pack.packName,
        ).toBe(true);
        expect(codes(pack.validation.blocking)).toEqual([]);
      }
    },
  );
});

// ================================================================================================
describe('a sheet the size of a scan, end to end', () => {
  it.each<[SavedAnswerName, 'file1' | 'file2']>([
    ['file1-live', 'file1'],
    ['file2-live', 'file2'],
  ])(
    'uploads a large %s stand-in byte for byte and reads it through the pipeline',
    async (name, sheet) => {
      const content = largeSheetBytes(sheet);
      expect(content.length).toBeGreaterThan(1_000_000);
      const { documentId, packs } = await readSheet(name, { content });
      const stored = await SourceDocumentModel.findById(documentId).lean();
      expect(stored?.sizeBytes).toBe(content.length);
      expect(packs).toHaveLength(3);
      expect(packs.every((p) => p.status === 'needs_review')).toBe(true);
    },
  );
});
