/**
 * Showing staff the original row, tying their decision to it, and the ways around merged-cell
 * enforcement. The whole path runs for real (upload, page drawing, layout detection, ingestion);
 * only the model's answer is a fixture. The page is a synthetic PNG drawn in code: rows 1-6
 * priced, rows 7 and 8 one merged ON BOOKING cell, row 9 half-ruled (unclear).
 */
import { createHash } from 'node:crypto';
import type { RatePackageDetail as Detail } from '@marafiq/shared';
import type { Express } from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';
import { AuditEventModel } from '../audit/audit.model.js';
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
import { HotelRateModel, SourceDocumentModel } from './rate-sheet.model.js';
import { updateHotelRate } from './packages.service.js';

type RatePackageDetail = Detail & { revision: number };
const ADMIN = '/api/v1/admin';
const KINDS: RowKind[] = [
  'priced',
  'priced',
  'priced',
  'priced',
  'priced',
  'priced',
  'merged',
  'merged',
  'partial',
];

interface Row {
  name: string;
  page: number;
  row: number;
  pricingMode: string;
}

let app: Express;
let jar: CookieJar;
let extraction: FixtureExtraction;
let storageApp: ReturnType<typeof makeSheetApp>;
let packId: string;
let docId: string;
let names: string[];

beforeEach(async () => {
  storageApp = makeSheetApp();
  ({ app, extraction } = storageApp);
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  const supplier = await seedSupplier({ name: 'Waqar-e-Madina Group (WMT)' });
  await seedSheetHotels();
  // Nine rows read from the fixture, all with prices, as a model might have returned them.
  const answer = fixturePacks(FILE_A) as { packs: { packName: string; hotels: Row[] }[] };
  const pack = answer.packs[0]!;
  pack.hotels = pack.hotels
    .filter((h) => h.pricingMode === 'derived_per_person')
    .slice(0, 9)
    .map((h, i) => ({ ...h, page: 1, row: i + 1 }));
  names = pack.hotels.map((h) => h.name);
  extraction.queue.push({ packs: [pack] });
  const uploaded = await uploadSheet(app, jar, {
    supplierId: supplier.id,
    fileName: 'synthetic-sheet.png',
    content: await drawPagePng(KINDS),
    contentType: 'image/png',
  });
  if (uploaded.status !== 201) throw new Error(JSON.stringify(uploaded.body));
  docId = uploaded.body.id as string;
  const extracted = await request(app)
    .post(`${ADMIN}/source-documents/${docId}/extract`)
    .set('Cookie', jar.header());
  if (extracted.status >= 300) throw new Error(JSON.stringify(extracted.body));
  const doc = await request(app)
    .get(`${ADMIN}/source-documents/${docId}`)
    .set('Cookie', jar.header());
  packId = doc.body.packages[0].id as string;
});

const detail = async () =>
  (await request(app).get(`${ADMIN}/rate-packages/${packId}`).set('Cookie', jar.header()))
    .body as RatePackageDetail;
const rowOf = async (index: number) => {
  const d = await detail();
  const rate = d.rates.find((r) => r.printed.name === names[index]);
  if (!rate) throw new Error(`no row ${index}`);
  return { d, rate };
};
const inspect = async (rateId: string) =>
  request(app).get(`${ADMIN}/hotel-rates/${rateId}/source-inspection`).set('Cookie', jar.header());
const patch = (rateId: string, revision: number, body: object) =>
  request(app)
    .patch(`${ADMIN}/hotel-rates/${rateId}`)
    .set('Cookie', jar.header())
    .send({ expectedRevision: revision, ...body });
const blocking = (d: RatePackageDetail, rateId: string) =>
  d.validation.blocking.filter((b) => b.path === `rate:${rateId}`).map((b) => b.code);
const errorCode = (res: request.Response) =>
  (res.body as { error?: { code?: string } }).error?.code;

describe('what the page image does to the rows', () => {
  it('withholds the merged and unclear rows, even where the reading has no printed cells', async () => {
    const merged = (await rowOf(6)).rate;
    expect(merged.pricingMode).toBe('on_request');
    expect(merged.roomPriceMinor).toBeNull();
    const unclear = (await rowOf(8)).rate;
    expect(unclear.pricingMode).toBe('on_request');
    const priced = (await rowOf(0)).rate;
    expect(priced.pricingMode).not.toBe('on_request');
    const d = await detail();
    expect(blocking(d, merged.id)).toContain('on_request_has_price');
    expect(blocking(d, unclear.id)).toContain('layout_cell_unclear');
  });
});

describe('the original row', () => {
  it('is drawn for signed-in admin or ops only, and is never at a public address', async () => {
    const { rate } = await rowOf(6);
    expect(
      (await request(app).get(`${ADMIN}/hotel-rates/${rate.id}/source-inspection`)).status,
    ).toBe(401);
    const sales = await signInAs(app, await seedUser({ role: 'sales' }));
    const refused = await request(app)
      .get(`${ADMIN}/hotel-rates/${rate.id}/source-inspection`)
      .set('Cookie', sales.header());
    expect(refused.status).toBe(403);
    const ok = await inspect(rate.id);
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toMatch(/no-store/);
  });

  it('shows the row, hashes the picture, and ties it to the original file and page', async () => {
    const { rate } = await rowOf(6);
    const res = await inspect(rate.id);
    const view = res.body as {
      inspection: {
        documentId: string;
        documentSha256: string;
        page: number;
        box: { left: number; top: number; width: number; height: number };
        cropSha256: string;
      };
      cropPng: string;
      pagePng: string;
      fileUrl: string;
    };
    const crop = Buffer.from(view.cropPng, 'base64');
    const meta = await sharp(crop).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(view.inspection.box.width);
    expect(meta.height).toBe(view.inspection.box.height);
    expect(createHash('sha256').update(crop).digest('hex')).toBe(view.inspection.cropSha256);
    const doc = await SourceDocumentModel.findById(docId).lean();
    expect(view.inspection.documentSha256).toBe(doc?.sha256);
    expect(view.inspection.documentId).toBe(docId);
    expect(view.inspection.page).toBe(1);
    expect((await sharp(Buffer.from(view.pagePng, 'base64')).metadata()).format).toBe('png');
    expect(view.fileUrl).toBe(`/api/v1/admin/source-documents/${docId}/file`);
    // The original is not changed by viewing it.
    const again = await SourceDocumentModel.findById(docId).lean();
    expect(again?.sha256).toBe(doc?.sha256);
    expect(
      await AuditEventModel.countDocuments({ action: 'hotelRate.sourceInspection.viewed' }),
    ).toBe(1);
  });

  it('gives each row its own picture', async () => {
    const a = (await inspect((await rowOf(6)).rate.id)).body.inspection.cropSha256;
    const b = (await inspect((await rowOf(7)).rate.id)).body.inspection.cropSha256;
    expect(a).not.toBe(b);
  });
});

describe('deciding on a located row', () => {
  const keep = (
    hash?: string,
    reason: string | undefined = 'Compared with the page: ON BOOKING',
  ) => ({
    sourceReview: {
      resolution: 'keep_on_request',
      ...(reason ? { reason } : {}),
      inspectedOriginal: true,
      ...(hash ? { inspection: { cropSha256: hash } } : {}),
    },
  });

  it('is refused without the row picture, with a wrong one, or without a reason', async () => {
    const { rate, d } = await rowOf(6);
    const none = await patch(rate.id, d.revision, keep());
    expect(none.status).toBe(409);
    expect(errorCode(none)).toBe('inspection_required');
    const wrong = await patch(rate.id, d.revision, keep('0'.repeat(64)));
    expect(errorCode(wrong)).toBe('crop_mismatch');
    const hash = (await inspect(rate.id)).body.inspection.cropSha256 as string;
    const noReason = await patch(rate.id, d.revision, keep(hash, ''));
    expect(noReason.status).toBe(409);
    // A flag alone is not an inspection.
    const flagOnly = await patch(rate.id, d.revision, {
      sourceReview: { resolution: 'keep_on_request', reason: 'I looked', inspectedOriginal: true },
    });
    expect(errorCode(flagOnly)).toBe('inspection_required');
  });

  it("cannot use another row's picture", async () => {
    const six = await rowOf(6);
    const seven = await rowOf(7);
    const sevenHash = (await inspect(seven.rate.id)).body.inspection.cropSha256 as string;
    const res = await patch(six.rate.id, six.d.revision, keep(sevenHash));
    expect(errorCode(res)).toBe('crop_mismatch');
  });

  it('records who, when, why and exactly what was shown, in the row and the audit history', async () => {
    const { rate, d } = await rowOf(6);
    const view = (await inspect(rate.id)).body;
    const res = await patch(rate.id, d.revision, keep(view.inspection.cropSha256));
    expect(res.status).toBe(200);
    const stored = await HotelRateModel.findById(rate.id).lean();
    const review = stored?.sourceReview as {
      resolution: string;
      reason: string;
      inspectedOriginal: boolean;
      inspection: { documentSha256: string; cropSha256: string; page: number; box: object };
      byName?: string;
      at: Date;
    };
    expect(review.resolution).toBe('keep_on_request');
    expect(review.inspectedOriginal).toBe(true);
    expect(review.inspection.cropSha256).toBe(view.inspection.cropSha256);
    expect(review.inspection.documentSha256).toBe(view.inspection.documentSha256);
    expect(review.inspection.page).toBe(1);
    expect(review.inspection.box).toEqual(view.inspection.box);
    expect(review.at).toBeInstanceOf(Date);
    const audit = await AuditEventModel.findOne({
      action: 'hotelRate.sourceReview.keep_on_request',
    }).lean();
    expect(audit?.actorId).toBeTruthy();
    const after = audit?.after as { reason: string; inspection: { cropSha256: string } };
    expect(after.reason).toMatch(/ON BOOKING/);
    expect(after.inspection.cropSha256).toBe(view.inspection.cropSha256);
    // The merged row is now settled.
    expect(blocking(res.body as RatePackageDetail, rate.id)).toEqual([]);
  });

  it('cannot be made with a direct service call that has no way to check the original', async () => {
    const { rate, d } = await rowOf(6);
    const actor = { role: 'ops' as const };
    await expect(
      updateHotelRate(
        rate.id,
        {
          expectedRevision: d.revision,
          sourceReview: {
            resolution: 'keep_on_request',
            reason: 'Compared with the page',
            inspection: { cropSha256: 'a'.repeat(64) },
          },
        } as never,
        actor as never,
      ),
    ).rejects.toMatchObject({ code: 'inspection_unavailable' });
  });
});

describe('ways around merged-cell enforcement', () => {
  it('a price cannot be put on a merged row by changing its mode or amounts', async () => {
    const { rate, d } = await rowOf(6);
    const res = await patch(rate.id, d.revision, {
      pricingMode: 'flat_per_room',
      roomPriceMinor: 10_000,
    });
    expect(res.status).toBe(409);
    expect(errorCode(res)).toBe('on_request_override_required');
  });

  it('accepting the reading is refused for a merged row', async () => {
    const { rate, d } = await rowOf(6);
    const hash = (await inspect(rate.id)).body.inspection.cropSha256 as string;
    const res = await patch(rate.id, d.revision, {
      sourceReview: {
        resolution: 'accepted_source',
        reason: 'Looks right to me',
        inspectedOriginal: true,
        inspection: { cropSha256: hash },
      },
    });
    expect(errorCode(res)).toBe('source_review_not_applicable');
  });

  it('a staff price needs the row picture, a reason and an acknowledgement, and is recorded as theirs', async () => {
    const { rate, d } = await rowOf(6);
    const hash = (await inspect(rate.id)).body.inspection.cropSha256 as string;
    const base = { pricingMode: 'flat_per_room', roomPriceMinor: 12_300 };
    const review = (over: object) => ({
      sourceReview: {
        resolution: 'staff_price',
        reason: 'Supplier confirmed by phone',
        acknowledged: true,
        inspectedOriginal: true,
        inspection: { cropSha256: hash },
        ...over,
      },
    });
    const noAck = await patch(rate.id, d.revision, { ...base, ...review({ acknowledged: false }) });
    expect(errorCode(noAck)).toBe('staff_price_needs_reason');
    const noPicture = await patch(rate.id, d.revision, {
      ...base,
      ...review({ inspection: undefined }),
    });
    expect(errorCode(noPicture)).toBe('inspection_required');
    const ok = await patch(rate.id, d.revision, { ...base, ...review({}) });
    expect(ok.status).toBe(200);
    const after = (ok.body as RatePackageDetail).rates.find((r) => r.id === rate.id);
    expect(after?.priceOrigin).toBe('staff_confirmed');
    expect(after?.sourceReview?.inspection?.cropSha256).toBe(hash);
    expect(
      await AuditEventModel.countDocuments({ action: 'hotelRate.sourceReview.staff_price' }),
    ).toBe(1);
  });

  it('removing a merged row and typing its price back in needs a staff price', async () => {
    const { rate, d } = await rowOf(6);
    const del = await request(app)
      .delete(`${ADMIN}/hotel-rates/${rate.id}?expectedRevision=${d.revision}`)
      .set('Cookie', jar.header());
    expect(del.status).toBe(200);
    const revision = (del.body as RatePackageDetail).revision;
    const hotelId = d.rates.find((r) => r.id === rate.id)?.hotelId as string;
    const add = (extra: object) =>
      request(app)
        .post(`${ADMIN}/rate-packages/${packId}/hotel-rates`)
        .set('Cookie', jar.header())
        .send({
          hotelId,
          pricingMode: 'flat_per_room',
          roomPriceMinor: 10_000,
          expectedRevision: revision,
          ...extra,
        });
    const bare = await add({});
    expect(bare.status).toBe(409);
    expect(errorCode(bare)).toBe('on_request_override_required');
    const staff = await add({
      sourceReview: {
        resolution: 'staff_price',
        reason: 'Supplier confirmed by phone',
        acknowledged: true,
      },
    });
    expect(staff.status).toBe(201);
    const added = (staff.body as RatePackageDetail).rates.find((r) => r.hotelId === hotelId);
    expect(added?.priceOrigin).toBe('staff_confirmed');
  });

  it('a price-free row can be added back as price on request without ceremony', async () => {
    const { rate, d } = await rowOf(6);
    const del = await request(app)
      .delete(`${ADMIN}/hotel-rates/${rate.id}?expectedRevision=${d.revision}`)
      .set('Cookie', jar.header());
    const res = await request(app)
      .post(`${ADMIN}/rate-packages/${packId}/hotel-rates`)
      .set('Cookie', jar.header())
      .send({
        hotelId: d.rates.find((r) => r.id === rate.id)?.hotelId,
        pricingMode: 'on_request',
        expectedRevision: (del.body as RatePackageDetail).revision,
      });
    expect(res.status).toBe(201);
  });

  it('publishing is blocked while a merged or unclear row is unsettled', async () => {
    const d = await detail();
    expect(d.validation.blocking.length).toBeGreaterThan(0);
    const res = await request(app)
      .post(`${ADMIN}/rate-packages/${packId}/publish`)
      .set('Cookie', jar.header())
      .send({ acknowledgedWarnings: [], expectedRevision: d.revision });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const stored = await HotelRateModel.find({ packageId: packId }).lean();
    expect(
      stored.filter((r) => r.pricingMode === 'on_request' && r.roomPriceMinor !== null),
    ).toEqual([]);
  });
});

describe("the supplier's spelling", () => {
  it('is kept apart from the name as read and the internal hotel name, with a warning', async () => {
    const { DocumentEvidenceModel } =
      await import('../document-intelligence/document-evidence.model.js');
    const index = names.findIndex((n) => n.split(' ').some((t) => t.length >= 6));
    const { rate } = await rowOf(index);
    const read = rate.printed.name;
    const longest = read.match(/\b[A-Z]{6,}\b/)?.[0] as string;
    const variant = read.replace(
      longest,
      `${longest.slice(0, -1)}${longest.endsWith('X') ? 'Y' : 'X'}`,
    );
    // The OCR text of two pages prints the hotel with a different spelling.
    await DocumentEvidenceModel.collection.insertMany(
      [1, 2].map((page) => ({
        sourceDocumentId: new mongoose.Types.ObjectId(docId),
        processingJobId: new mongoose.Types.ObjectId(),
        evidenceKey: `test-${page}`,
        kind: 'ocr_text',
        location: { page, segment: 1 },
        content: { lines: [{ text: `${variant} SHUTTLE SERVICE` }] },
        createdAt: new Date(),
      })) as never,
    );
    const d = await detail();
    const res = await request(app)
      .post(`${ADMIN}/rate-packages/${packId}/validate`)
      .set('Cookie', jar.header())
      .send({ expectedRevision: (d as { revision: number }).revision });
    expect(res.status).toBe(200);
    const after = (res.body as RatePackageDetail).rates.find((r) => r.id === rate.id);
    expect(after?.printed.name).toBe(read); // the name as read is not rewritten
    expect(after?.printed.sourceSpelling).toBe(variant);
    expect(after?.hotelName).toBeTruthy(); // the internal hotel stays its own thing
    expect(
      (res.body as RatePackageDetail).validation.warnings.some(
        (w) => w.code === 'name_spelling_differs' && w.path === `rate:${rate.id}`,
      ),
    ).toBe(true);
  });
});
