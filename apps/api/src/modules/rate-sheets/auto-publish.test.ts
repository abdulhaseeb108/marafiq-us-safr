/**
 * Upload, scan, read, publish what is clear, send the rest to review. Synthetic data only; the
 * scanner, the AI and the page text are stand-ins.
 */
import type { RatePackageDetailResponse, SourceDocumentView } from '@marafiq/shared';
import mongoose from 'mongoose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { ExtractionInput } from '../../adapters/extraction/extraction.js';
import { MemoryStorage } from '../../adapters/storage/storage.js';
import { createApp } from '../../app.js';
import {
  FixtureExtraction,
  StandInScanner,
  fakePdf,
  seedSupplier,
  seedUser,
  signInAs,
  testConfig,
  uploadSheet,
} from '../../test/helpers.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { publishPackage } from './packages.service.js';
import {
  HotelRateModel,
  RatePackageModel,
  SourceDocumentModel,
  VisaRateModel,
} from './rate-sheet.model.js';

const ADMIN = '/api/v1/admin';

const row = (name: string, extra: Record<string, unknown> = {}) => ({
  city: 'makkah',
  name,
  pricingMode: 'derived_per_person',
  room: 400,
  perPerson: { quad: 100 },
  confidence: 0.99,
  ...extra,
});

const sheet = (hotels: unknown[], extra: Record<string, unknown> = {}) => ({
  packs: [
    {
      packName: 'Synthetic Pack',
      nightFrom: '2031-01-01',
      nightTo: '2031-01-10',
      issueDate: '2030-12-01',
      currency: 'SAR',
      visa: {
        directPerPerson: 111,
        indirectByGroupSize: { '1': 222, '2': 221, '3': 220, '4': 219 },
        infant: 100,
      },
      hotels,
      ...extra,
    },
  ],
});

/** A reader that also leaves the page text the background job would have stored. */
class ReaderWithPageText extends FixtureExtraction {
  pageLines: string[] | null = null;

  override async extract(input: ExtractionInput): Promise<unknown> {
    const answer = await super.extract(input);
    const doc = await SourceDocumentModel.findOne({ fileName: input.fileName }).lean();
    if (doc && this.pageLines) {
      await DocumentEvidenceModel.create({
        sourceDocumentId: doc._id,
        processingJobId: new mongoose.Types.ObjectId(),
        evidenceKey: 'ocr-1',
        kind: 'ocr_text',
        location: { page: 1, segment: 1 },
        content: { lines: this.pageLines.map((text) => ({ text })) },
      });
    }
    return answer;
  }
}

async function setup(autoProcess = true) {
  const storage = new MemoryStorage();
  const extraction = new ReaderWithPageText();
  const scanner = new StandInScanner();
  const app = createApp({
    config: testConfig(),
    deps: { storage, extraction, scanner, inlineJobs: true, autoProcess, pageTextWaitMs: 0 },
  });
  const jar = await signInAs(app, await seedUser({ role: 'ops' }));
  const supplierId = (await seedSupplier({ name: 'Example Test Supplier' })).id;

  /** Uploads a made-up sheet whose reading is `answer` and whose page shows `lines`. */
  const upload = async (label: string, answer: unknown, lines: string[] | null) => {
    extraction.queue.push(answer);
    extraction.pageLines = lines;
    return uploadSheet(app, jar, {
      supplierId,
      fileName: `${label}.pdf`,
      content: fakePdf(label),
    });
  };
  const get = async (path: string) =>
    (await request(app).get(`${ADMIN}${path}`).set('Cookie', jar.header())).body;
  const send = (method: 'post' | 'patch', path: string, body: object) =>
    request(app)[method](`${ADMIN}${path}`).set('Cookie', jar.header()).send(body);
  const publicPrices = async () =>
    JSON.stringify((await request(app).get('/api/v1/public/hotels')).body);
  return { app, storage, extraction, scanner, upload, get, send, publicPrices };
}

const CLEAR = ['Alpha Grand Inn 400 100', 'Bravo Palm Residence 400 100'];
const statuses = async () =>
  (await RatePackageModel.find().sort({ createdAt: 1, _id: 1 }).lean()).map((p) => p.status);

describe('automatic reading and publishing', () => {
  it('publishes a clear sheet straight from the upload', async () => {
    const t = await setup();

    const res = await t.upload(
      'clear',
      sheet([row('Alpha Grand Inn'), row('Bravo Palm Residence')]),
      CLEAR,
    );

    expect(res.status).toBe(201);
    const doc = res.body as SourceDocumentView;
    expect(doc.extractionStatus).toBe('published');
    expect(await statuses()).toEqual(['published']);
    expect(await HotelModel.countDocuments()).toBe(2);
    expect(await t.publicPrices()).toContain('Alpha Grand Inn');
    const audit = await AuditEventModel.findOne({ action: 'ratePackage.auto_publish' }).lean();
    expect(audit?.after).toMatchObject({ automatic: true, published: 2, held: 0 });
  });

  it.each([
    ['infected', { status: 'infected' as const, signature: 'Stand-In.Test' }],
    ['not scannable', { status: 'error' as const, code: 'scanner_unreachable' }],
  ])('never reads or publishes a file that is %s', async (_name, verdict) => {
    const t = await setup();
    t.scanner.verdict = verdict as never;

    const res = await t.upload('blocked', sheet([row('Alpha Grand Inn')]), CLEAR);

    expect(res.status).toBe(201);
    expect(t.extraction.calls).toHaveLength(0);
    expect(await RatePackageModel.countDocuments()).toBe(0);
    expect(await HotelModel.countDocuments()).toBe(0);
  });

  it('publishes nothing when the page text is not there to check against', async () => {
    const t = await setup();

    await t.upload('untexted', sheet([row('Alpha Grand Inn')]), null);

    expect(await statuses()).toEqual(['needs_review']);
    expect(await HotelModel.countDocuments()).toBe(0);
  });

  it('holds a doubtful row for staff, whose correction then reaches the website', async () => {
    const t = await setup();

    await t.upload(
      'mixed',
      sheet([row('Alpha Grand Inn'), row('Bravo Palm Residence', { confidence: 0.5 })]),
      CLEAR,
    );

    expect(await statuses()).toEqual(['published', 'needs_review']);
    expect(await t.publicPrices()).toContain('Alpha Grand Inn');
    expect(await t.publicPrices()).not.toContain('Bravo Palm Residence');
    const [live, draft] = await RatePackageModel.find().sort({ createdAt: 1, _id: 1 }).lean();
    expect(String(draft!.supersedesId)).toBe(String(live!._id));

    // Staff open the draft, say which hotel the held row is, correct its price and publish.
    const id = String(draft!._id);
    let pack = (await t.get(`/rate-packages/${id}`)) as RatePackageDetailResponse;
    expect(pack.rates).toHaveLength(2);
    const held = pack.rates.find((r) => r.printed.name === 'Bravo Palm Residence')!;
    expect(held.hotelId).toBeNull();
    pack = (
      await t.send('post', `/hotel-rates/${held.id}/confirm-hotel`, {
        action: 'create',
        expectedRevision: pack.revision,
      })
    ).body;
    const edited = await t.send('patch', `/hotel-rates/${held.id}`, {
      roomPriceMinor: 44_000,
      perPersonMinor: { quad: 11_000 },
      expectedRevision: pack.revision,
    });
    expect(edited.status).toBe(200);
    pack = edited.body;
    const published = await t.send('post', `/rate-packages/${id}/publish`, {
      expectedRevision: pack.revision,
      ...(pack.warningsFingerprint ? { acknowledgedWarnings: pack.warningsFingerprint } : {}),
    });

    expect(published.status).toBe(200);
    expect(await statuses()).toEqual(['superseded', 'published']);
    expect(await t.publicPrices()).toContain('Bravo Palm Residence');
    expect(await t.publicPrices()).toContain('44000');
    expect(await AuditEventModel.countDocuments({ action: 'hotelRate.update' })).toBe(1);
  });

  it('creates no hotel for a generic offer, a joined name or two names that look alike', async () => {
    const t = await setup();

    await t.upload(
      'doubt',
      sheet([
        row('Any Hotel In The Centre'),
        row('North Gate/South Gate'),
        row('Crescent View One'),
        row('Crescent View Ono'),
      ]),
      [
        'Any Hotel In The Centre 400 100',
        'North Gate/South Gate 400 100',
        'Crescent View One 400 100',
        'Crescent View Ono 400 100',
      ],
    );

    expect(await statuses()).toEqual(['needs_review']);
    expect(await HotelModel.countDocuments()).toBe(0);
  });

  it('does not replace live prices with a sheet that has a doubtful row', async () => {
    const t = await setup();
    const both = [row('Alpha Grand Inn'), row('Bravo Palm Residence')];
    await t.upload('first', sheet(both), CLEAR);

    await t.upload(
      'second',
      sheet([row('Alpha Grand Inn'), row('Bravo Palm Residence', { confidence: 0.5 })], {
        issueDate: '2030-12-05',
      }),
      CLEAR,
    );

    expect(await statuses()).toEqual(['published', 'needs_review']);
  });

  it('refuses the same file twice and makes nothing new', async () => {
    const t = await setup();
    const answer = sheet([row('Alpha Grand Inn')]);
    await t.upload('same', answer, CLEAR);

    const again = await t.upload('same', answer, CLEAR);

    expect(again.status).toBe(409);
    expect(t.extraction.calls).toHaveLength(1);
    expect(await RatePackageModel.countDocuments()).toBe(1);
    expect(await HotelModel.countDocuments()).toBe(1);
  });

  it('moves no row when an automatic publish is refused', async () => {
    const t = await setup(false);
    const id = (
      await t.upload('refused', sheet([row('Alpha Grand Inn'), row('Bravo Palm Residence')]), CLEAR)
    ).body.id as string;
    await t.send('post', `/source-documents/${id}/extract`, {});
    const pack = (await RatePackageModel.findOne().lean())!;
    const rows = await HotelRateModel.find().lean();

    // The rows left on the pack are unlinked, so it is refused after one row was set aside.
    await expect(
      publishPackage(
        String(pack._id),
        undefined,
        { id: String(new mongoose.Types.ObjectId()), role: 'ops', ip: '127.0.0.1' },
        { storage: t.storage, scanner: t.scanner },
        pack.revision ?? 0,
        { holdBack: [String(rows[0]!._id)], allows: () => true },
      ),
    ).rejects.toMatchObject({ code: 'blocking_errors' });

    expect(await RatePackageModel.countDocuments()).toBe(1);
    expect(await VisaRateModel.countDocuments()).toBe(1);
    expect(await HotelRateModel.countDocuments({ packageId: pack._id })).toBe(2);
  });

  it('leaves upload and reading to staff when switched off', async () => {
    const t = await setup(false);

    const res = await t.upload('manual', sheet([row('Alpha Grand Inn')]), CLEAR);

    expect(res.body.extractionStatus).toBe('uploaded');
    expect(t.extraction.calls).toHaveLength(0);
  });
});
