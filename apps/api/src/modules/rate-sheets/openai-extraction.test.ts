/**
 * Rate sheets read through the OpenAI adapter (mocked HTTP), end to end through the
 * API: upload -> malware scan -> read -> draft packs awaiting staff review. Also covers
 * the scan gate and the atomic start, which apply to every provider.
 *
 * Every supplier, hotel, price and date here is invented.
 */
import type {
  RatePackageDetail,
  RatePackageDetailResponse,
  SourceDocumentView,
} from '@marafiq/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { OpenAiExtraction, type OpenAiExtractionConfig } from '../../adapters/extraction/openai.js';
import type {
  MalwareScanInput,
  MalwareScanResult,
  MalwareScanner,
} from '../../adapters/malware-scanning/scanner.js';
import { MemoryStorage } from '../../adapters/storage/storage.js';
import { createApp } from '../../app.js';
import { captureLogs } from '../../lib/logger.js';
import { loadSavedAnswer, seedSyntheticHotels } from '../../test/gemini-answers.js';
import {
  CookieJar,
  STAND_IN_VERSION,
  StandInScanner,
  fakePdf,
  seedSupplier,
  seedUser,
  signInAs,
  testConfig,
  uploadSheet,
} from '../../test/helpers.js';
import {
  OPENAI_TEST_KEY as KEY,
  answer,
  failure,
  fakeFetch,
  hangingAnswer,
  incomplete,
  jsonAnswer,
  refusal,
  type Step,
} from '../../test/openai-stand-in.js';
import { AuditEventModel } from '../audit/audit.model.js';
import {
  EXTRACTION_FAILED_MESSAGE,
  SCAN_INFECTED_MESSAGE,
  SCAN_UNAVAILABLE_MESSAGE,
  beginExtraction,
  completeExtraction,
} from './documents.service.js';
import {
  HotelRateModel,
  RatePackageModel,
  SourceDocumentModel,
  VisaRateModel,
} from './rate-sheet.model.js';

const DOCS = '/api/v1/admin/source-documents';
const PACKS = '/api/v1/admin/rate-packages';
const FILE = 'invented-sheet.pdf';

// --- invented answers ------------------------------------------------------------

const hotelRow = (name: string, city: 'makkah' | 'madinah', room: number, row: number) => ({
  city,
  name,
  aliasesPrinted: [] as string[],
  distanceText: null,
  distanceMeters: null,
  transportText: null,
  pricingMode: 'derived_per_person',
  room: room as number | null,
  perPerson: { quint: room / 5, quad: room / 4, triple: room / 3, double: room / 2 },
  flatNote: null,
  page: 1,
  row,
  confidence: 0.9,
});

const packOf = (packName: string, nightFrom: string, nightTo: string) => ({
  supplierName: 'Fabricated Test Travel',
  packName,
  seasonLabel: null,
  nightFrom: nightFrom as string | null,
  nightTo: nightTo as string | null,
  effectiveFrom: null,
  issueDate: '2030-11-30',
  currency: 'SAR',
  visa: {
    directPerPerson: 500,
    indirectByGroupSize: { '1': 700, '2': 650, '3': 600, '4': 580 },
    infant: 300,
    notes: null,
  },
  hotels: [
    hotelRow('Juniper Specimen House', 'makkah', 600, 1),
    hotelRow('Ivory Mockup Plaza', 'madinah', 360, 2),
  ],
  warnings: [],
});

const twoPacks = () => ({
  packs: [
    packOf('Invented Pack One', '2031-02-06', '2031-02-16'),
    packOf('Invented Pack Two', '2031-02-16', '2031-02-26'),
  ],
});
const validAnswer = () => jsonAnswer(twoPacks());

// --- stand-ins ---------------------------------------------------------------------

function fakeOpenAi(steps: Step[], config: Partial<OpenAiExtractionConfig> = {}) {
  const { fetchImpl, requests } = fakeFetch(steps);
  const adapter = new OpenAiExtraction({
    apiKey: KEY,
    model: 'gpt-6.2-sol',
    fetchImpl,
    sleep: async () => {},
    random: () => 1,
    ...config,
  });
  return { adapter, requests };
}

class StubScanner implements MalwareScanner {
  readonly scanned: Buffer[] = [];
  constructor(
    private readonly verdict: MalwareScanResult | Error,
    private readonly log?: string[],
  ) {}
  async scan(input: MalwareScanInput): Promise<MalwareScanResult> {
    this.scanned.push(input.data);
    this.log?.push('scan');
    if (this.verdict instanceof Error) throw this.verdict;
    return this.verdict;
  }
  async version() {
    return STAND_IN_VERSION;
  }
}

// --- app -------------------------------------------------------------------------

let supplierId: string;
let storage: MemoryStorage;

beforeEach(async () => {
  storage = new MemoryStorage();
  supplierId = (await seedSupplier({ name: 'Fabricated Test Travel' })).id;
  await seedSyntheticHotels();
});

async function appWith(
  deps: { extraction?: OpenAiExtraction; scanner?: MalwareScanner },
  nodeEnv: 'test' | 'production' = 'test',
): Promise<{ app: Express; jar: CookieJar }> {
  const app = createApp({
    config: testConfig({ nodeEnv }),
    // A stand-in unless a test says otherwise; `scanner: undefined` means none at all.
    deps: { storage, inlineJobs: true, scanner: new StandInScanner(), ...deps },
  });
  const jar = await signInAs(app, await seedUser({ role: 'ops' }));
  return { app, jar };
}

async function upload(app: Express, jar: CookieJar, label = 'sheet'): Promise<string> {
  const res = await uploadSheet(app, jar, { supplierId, fileName: FILE, content: fakePdf(label) });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

const extract = (app: Express, jar: CookieJar, id: string) =>
  request(app).post(`${DOCS}/${id}/extract`).set('Cookie', jar.header());
const view = async (app: Express, jar: CookieJar, id: string) =>
  (await request(app).get(`${DOCS}/${id}`).set('Cookie', jar.header())).body as SourceDocumentView;
const auditFailure = async (id: string) =>
  (await AuditEventModel.findOne({ entityId: id, action: 'sourceDocument.extract_failed' }).lean())
    ?.after;

/** Reads one answer and returns what staff would see. */
async function readWith(steps: Step[], config: Partial<OpenAiExtractionConfig> = {}) {
  const openai = fakeOpenAi(steps, config);
  const { app, jar } = await appWith({ extraction: openai.adapter });
  const id = await upload(app, jar);
  expect((await extract(app, jar, id)).status).toBe(202);
  return { app, jar, id, openai, doc: await view(app, jar, id) };
}

/** Publishes as staff do: rechecks the pack, then accepts exactly the warnings it shows. */
async function reviewAndPublish(app: Express, jar: CookieJar, packId: string | undefined) {
  const url = `${PACKS}/${packId}`;
  const opened = await request(app).get(url).set('Cookie', jar.header());
  const rechecked = await request(app)
    .post(`${url}/validate`)
    .set('Cookie', jar.header())
    .send({ expectedRevision: (opened.body as RatePackageDetailResponse).revision });
  expect(rechecked.status).toBe(200);
  const { revision, warningsFingerprint } = rechecked.body as RatePackageDetailResponse;
  return request(app)
    .post(`${url}/publish`)
    .set('Cookie', jar.header())
    .send({
      expectedRevision: revision,
      ...(warningsFingerprint && { acknowledgedWarnings: warningsFingerprint }),
    });
}

const detailOf = async (app: Express, jar: CookieJar, packId: string | undefined) =>
  (await request(app).get(`${PACKS}/${packId}`).set('Cookie', jar.header()))
    .body as RatePackageDetail;

// --- reading ---------------------------------------------------------------------

describe('reading a sheet with OpenAI', () => {
  it('creates a draft per pack for staff review, and never publishes by itself', async () => {
    const { app, jar, id, doc, openai } = await readWith([validAnswer()]);

    expect(doc.extractionStatus).toBe('needs_review');
    expect(doc.extractionError).toBeNull();
    expect(doc.packages.map((p) => [p.packName, p.status])).toEqual([
      ['Invented Pack One', 'needs_review'],
      ['Invented Pack Two', 'needs_review'],
    ]);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(0);
    expect(openai.requests).toHaveLength(1);

    // Publishing is a separate, explicit staff action.
    expect((await reviewAndPublish(app, jar, doc.packages[0]?.id)).status).toBe(200);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
    expect((await view(app, jar, id)).packages).toHaveLength(2);
  });

  it('stores the model, the raw answer, hotel and visa rates in halalas, and an audit event', async () => {
    const { id, doc } = await readWith([validAnswer()]);
    const stored = await SourceDocumentModel.findById(id).lean();
    expect(stored?.extractionModel).toBe('gpt-6.2-sol');
    expect(stored?.extractionRaw).toEqual(twoPacks());

    const packageId = doc.packages[0]?.id;
    const visa = await VisaRateModel.findOne({ packageId }).lean();
    expect(visa?.direct?.perPersonMinor).toBe(50_000);
    expect(visa?.infantMinor).toBe(30_000);
    const rates = await HotelRateModel.find({ packageId }).sort({ sourceRow: 1 }).lean();
    expect(rates.map((r) => [r.printed?.name, r.roomPriceMinor])).toEqual([
      ['Juniper Specimen House', 60_000],
      ['Ivory Mockup Plaza', 36_000],
    ]);

    const audit = await AuditEventModel.findOne({
      entityId: id,
      action: 'sourceDocument.extract',
    }).lean();
    expect(audit?.after).toMatchObject({ model: 'gpt-6.2-sol', packsCreated: 2 });
  });

  it('turns a larger synthetic answer into drafts', async () => {
    const saved = loadSavedAnswer('file2-live');
    const { doc } = await readWith([jsonAnswer(saved)]);
    expect(doc.packages).toHaveLength(saved.packs.length);
    expect(await HotelRateModel.countDocuments()).toBe(
      saved.packs.reduce((total, pack) => total + pack.hotels.length, 0),
    );
  });

  it('keeps a value the sheet did not give as missing, and that blocks publishing', async () => {
    const sent = twoPacks();
    sent.packs[0]!.nightTo = null;
    const { app, jar, doc } = await readWith([jsonAnswer(sent)]);
    const pack = doc.packages.find((p) => p.packName === 'Invented Pack One');
    expect((await detailOf(app, jar, pack?.id)).nightTo).toBeNull();
    const blocked = await reviewAndPublish(app, jar, pack?.id);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('blocking_errors');
  });

  it.each([
    ['negative', -600],
    ['finer than a halala', 600.123],
  ])('stores no price for one that is %s, and blocks publishing', async (_what, room) => {
    const sent = twoPacks();
    sent.packs[0]!.hotels[0]!.room = room;
    const { app, jar, doc } = await readWith([jsonAnswer(sent)]);
    const pack = doc.packages.find((p) => p.packName === 'Invented Pack One');
    const detail = await detailOf(app, jar, pack?.id);
    expect(
      detail.rates.find((r) => r.printed.name === 'Juniper Specimen House')?.roomPriceMinor,
    ).toBeNull();
    expect((await reviewAndPublish(app, jar, pack?.id)).body.error.code).toBe('blocking_errors');
  });

  it.each([
    ['not valid JSON', () => answer('{"packs":[{"quint": 06}]}')],
    ['cut off', () => incomplete('max_output_tokens')],
    ['the wrong shape (a price as text)', () => jsonAnswer({ packs: [{ packName: 1 }] })],
  ])('asks again once, with the reason, when the answer is %s', async (_what, bad) => {
    const { doc, openai } = await readWith([bad(), validAnswer()]);
    expect(openai.requests).toHaveLength(2);
    expect(openai.requests[1]?.body).toContain('Your previous answer was rejected');
    expect(doc.packages).toHaveLength(2);
  });

  it('gives up after the single re-ask and tells staff to enter it by hand', async () => {
    const { doc, openai } = await readWith([answer('not json'), answer('{"packs":[')]);
    expect(openai.requests).toHaveLength(2);
    expect(doc.extractionError).toBe(EXTRACTION_FAILED_MESSAGE);
    expect(doc.packages).toEqual([]);
  });

  it('rides out a server error and a rate limit and still produces the packs', async () => {
    const { doc, openai } = await readWith([failure(503), failure(429), validAnswer()]);
    expect(doc.packages).toHaveLength(2);
    expect(openai.requests).toHaveLength(3);
  });

  it.each<[string, () => Step[], number, string]>([
    ['the key is refused', () => [failure(401)], 1, 'provider_auth'],
    ['OpenAI declines the file', () => [refusal()], 1, 'provider_blocked'],
    [
      'the account is out of credit',
      () => [failure(429, {}, { code: 'insufficient_quota' })],
      1,
      'provider_rejected',
    ],
    [
      'the network stays down',
      () => Array.from({ length: 3 }, () => new TypeError('fetch failed')),
      3,
      'provider_unavailable',
    ],
  ])('records a plain failure when %s', async (_what, steps, sent, code) => {
    const { id, doc, openai } = await readWith(steps());
    expect(openai.requests).toHaveLength(sent);
    expect(doc.extractionStatus).toBe('needs_review');
    expect(doc.extractionError).toBe(EXTRACTION_FAILED_MESSAGE);
    expect(doc.packages).toEqual([]);
    expect(await auditFailure(id)).toMatchObject({ failure: code, model: 'gpt-6.2-sol' });
  });

  it('records a timeout when the answer never finishes', async () => {
    const { id, doc } = await readWith([hangingAnswer()], { timeoutMs: 100 });
    expect(doc.extractionError).toBe(EXTRACTION_FAILED_MESSAGE);
    expect(await auditFailure(id)).toMatchObject({ failure: 'provider_timeout' });
  });

  it('leaks nothing when it fails, and the same sheet can be read again', async () => {
    const lines: string[] = [];
    const restore = captureLogs((_level, line) => lines.push(line));
    try {
      const echoes = () => failure(503, {}, { message: `key ${KEY} is not welcome` });
      const { app, jar, id, doc } = await readWith([echoes(), echoes(), echoes()]);
      const everything = JSON.stringify([doc, await AuditEventModel.find().lean(), lines]);
      expect(everything).not.toContain(KEY);
      expect(everything).not.toContain('is not welcome');

      const recovered = await appWith({ extraction: fakeOpenAi([validAnswer()]).adapter });
      await extract(recovered.app, recovered.jar, id);
      expect((await view(app, jar, id)).packages).toHaveLength(2);
    } finally {
      restore();
    }
  });

  it('tells staff a file is too large to read automatically, without calling OpenAI', async () => {
    const { id, doc, openai } = await readWith([], { maxInlineBytes: 10 });
    expect(doc.extractionError).toMatch(/too large to read automatically/);
    expect(openai.requests).toHaveLength(0);
    expect(await auditFailure(id)).toMatchObject({ failure: 'file_too_large' });
  });

  it('without a key, refuses to read and still lets staff type the sheet in', async () => {
    const { app, jar } = await appWith({ extraction: undefined });
    const id = await upload(app, jar);
    const res = await extract(app, jar, id);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('extraction_not_configured');
    const manual = await request(app)
      .post(`${DOCS}/${id}/rate-packages`)
      .set('Cookie', jar.header())
      .send({ packName: 'Typed By Hand' });
    expect(manual.status).toBe(201);
  });
});

// --- scanning before reading -------------------------------------------------------

describe('malware scan before reading', () => {
  it('scans the file first, and only a clean verdict lets it reach OpenAI', async () => {
    const order: string[] = [];
    const openai = fakeOpenAi([
      async () => {
        order.push('openai');
        return validAnswer();
      },
    ]);
    const scanner = new StubScanner({ status: 'clean' }, order);
    const { app, jar } = await appWith({ extraction: openai.adapter, scanner }, 'production');
    const id = await upload(app, jar, 'clean file');
    await extract(app, jar, id);

    expect(order).toEqual(['scan', 'openai']);
    expect(scanner.scanned[0]?.toString()).toContain('clean file');
    expect((await SourceDocumentModel.findById(id).lean())?.malwareScanStatus).toBe('clean');
    expect((await view(app, jar, id)).packages).toHaveLength(2);
  });

  it.each(['test', 'production'] as const)(
    'with no scanner configured nothing is read, in %s as anywhere else',
    async (nodeEnv) => {
      const openai = fakeOpenAi([validAnswer()]);
      const { app, jar } = await appWith(
        { extraction: openai.adapter, scanner: undefined },
        nodeEnv,
      );
      const id = await upload(app, jar);
      const res = await extract(app, jar, id);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('scanner_not_configured');
      expect(openai.requests).toHaveLength(0);
      expect((await view(app, jar, id)).extractionStatus).toBe('uploaded'); // not stuck "reading"
    },
  );

  it('the service itself also refuses when run without a scanner', async () => {
    const openai = fakeOpenAi([validAnswer()]);
    const { app, jar } = await appWith({ extraction: openai.adapter }, 'production');
    const id = await upload(app, jar);
    const doc = await beginExtraction(id, openai.adapter, new StandInScanner());
    await completeExtraction(doc, openai.adapter, storage, { role: 'system' }, undefined);

    expect(openai.requests).toHaveLength(0);
    expect((await view(app, jar, id)).extractionError).toBe(SCAN_UNAVAILABLE_MESSAGE);
    expect(await auditFailure(id)).toMatchObject({ failure: 'scan_not_configured' });
  });

  it('quarantines an infected file: never read, never downloadable, not readable again', async () => {
    const openai = fakeOpenAi([validAnswer()]);
    const scanner = new StubScanner({ status: 'infected', signature: 'Win.Test.EICAR' });
    const { app, jar } = await appWith({ extraction: openai.adapter, scanner }, 'production');
    const id = await upload(app, jar);
    await extract(app, jar, id);

    expect(openai.requests).toHaveLength(0);
    expect((await view(app, jar, id)).extractionError).toBe(SCAN_INFECTED_MESSAGE);
    expect(await auditFailure(id)).toMatchObject({ failure: 'scan_infected' });

    const download = await request(app).get(`${DOCS}/${id}/file`).set('Cookie', jar.header());
    expect(download.body.error.code).toBe('infected_document');
    const again = await extract(app, jar, id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('infected_document');
    expect(scanner.scanned).toHaveLength(1);
    // The signature name is not shown to staff or stored in the audit trail.
    expect(JSON.stringify(await AuditEventModel.find().lean())).not.toContain('EICAR');
  });

  it.each<[string, MalwareScanResult | Error]>([
    ['scanner unreachable', { status: 'unavailable', code: 'scanner_unreachable' }],
    ['scan timed out', { status: 'error', code: 'scan_timeout' }],
    ['scanner crashed', new Error('boom')],
    [
      'scanner gave a malformed answer',
      { status: 'clean', extra: true } as unknown as MalwareScanResult,
    ],
  ])('does not read the file when the verdict is unusable: %s', async (_name, verdict) => {
    const openai = fakeOpenAi([validAnswer()]);
    const { app, jar } = await appWith(
      { extraction: openai.adapter, scanner: new StubScanner(verdict) },
      'production',
    );
    const id = await upload(app, jar);
    await extract(app, jar, id);

    expect(openai.requests).toHaveLength(0);
    expect((await view(app, jar, id)).extractionError).toBe(SCAN_UNAVAILABLE_MESSAGE);
    expect((await SourceDocumentModel.findById(id).lean())?.malwareScanStatus).toBeUndefined();
  });
});

// --- one reading at a time -----------------------------------------------------------

describe('preventing duplicate processing', () => {
  it('lets exactly one of several simultaneous starts through', async () => {
    const openai = fakeOpenAi([]);
    const { app, jar } = await appWith({ extraction: openai.adapter });
    const id = await upload(app, jar);

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => beginExtraction(id, openai.adapter, new StandInScanner())),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(refused).toHaveLength(5);
    for (const r of refused)
      expect(r.reason).toMatchObject({ status: 409, code: 'extraction_in_progress' });
  });

  it('sends one request to OpenAI when two staff press the button together', async () => {
    const slow = async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return validAnswer();
    };
    const openai = fakeOpenAi([slow, validAnswer()]);
    const { app, jar } = await appWith({ extraction: openai.adapter });
    const id = await upload(app, jar);

    const [a, b] = await Promise.all([extract(app, jar, id), extract(app, jar, id)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(openai.requests).toHaveLength(1);
    expect((await view(app, jar, id)).packages).toHaveLength(2);
  });

  it('refuses a start while a reading is under way, but takes over a stale one', async () => {
    const openai = fakeOpenAi([]);
    const { app, jar } = await appWith({ extraction: openai.adapter });
    const id = await upload(app, jar);
    const MINUTE = 60_000;

    await SourceDocumentModel.updateOne(
      { _id: id },
      { extractionStatus: 'extracting', extractionStartedAt: new Date(Date.now() - 2 * MINUTE) },
    );
    await expect(beginExtraction(id, openai.adapter, new StandInScanner())).rejects.toMatchObject({
      status: 409,
    });

    await SourceDocumentModel.updateOne(
      { _id: id },
      { extractionStartedAt: new Date(Date.now() - 21 * MINUTE) },
    );
    await expect(beginExtraction(id, openai.adapter, new StandInScanner())).resolves.toMatchObject({
      extractionStatus: 'extracting',
    });
  });

  it('clears the last error when a new reading starts, and 404s an unknown document', async () => {
    const openai = fakeOpenAi([]);
    const { app, jar } = await appWith({ extraction: openai.adapter });
    const id = await upload(app, jar);
    await SourceDocumentModel.updateOne({ _id: id }, { extractionError: 'old problem' });
    const claimed = await beginExtraction(id, openai.adapter, new StandInScanner());
    expect(claimed.extractionError).toBeUndefined();
    await expect(
      beginExtraction(new Types.ObjectId().toString(), openai.adapter, new StandInScanner()),
    ).rejects.toMatchObject({ status: 404 });
  });
});
