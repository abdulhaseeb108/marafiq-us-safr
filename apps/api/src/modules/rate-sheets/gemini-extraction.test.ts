/**
 * Rate sheets read by Gemini (mocked HTTP), end to end through the API:
 * upload -> malware scan -> read -> draft packs awaiting staff review.
 * Also covers the scan gate and the atomic start, which apply to every provider.
 */
import type { RatePackageDetail, SourceDocumentView } from '@marafiq/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { GeminiExtraction, type GeminiExtractionConfig } from '../../adapters/extraction/gemini.js';
import type {
  MalwareScanInput,
  MalwareScanResult,
  MalwareScanner,
} from '../../adapters/malware-scanning/scanner.js';
import { MemoryStorage } from '../../adapters/storage/storage.js';
import { createApp } from '../../app.js';
import { captureLogs } from '../../lib/logger.js';
import {
  CookieJar,
  FILE_A,
  fakePdf,
  fixturePacks,
  seedSheetHotels,
  seedSupplier,
  seedUser,
  signInAs,
  testConfig,
  uploadSheet,
} from '../../test/helpers.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { RatePackageModel, SourceDocumentModel } from './rate-sheet.models.js';
import {
  EXTRACTION_FAILED_MESSAGE,
  SCAN_INFECTED_MESSAGE,
  SCAN_UNAVAILABLE_MESSAGE,
  beginExtraction,
} from './documents.service.js';

const DOCS = '/api/v1/admin/source-documents';
const PACKS = '/api/v1/admin/rate-packages';
const KEY = 'AIzaSyTEST-KEY-0123456789abcdefghijklmnop';
const encoder = new TextEncoder();

// --- stand-in for Gemini -------------------------------------------------------

const sse = (text: string, finishReason = 'STOP'): Response =>
  new Response(
    encoder.encode(
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason }] })}\r\n\r\n`,
    ),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
const failure = (status: number): Response =>
  new Response(JSON.stringify({ error: { message: `key ${KEY} is not welcome` } }), { status });

type Step = Response | Error | (() => Promise<Response>);

function fakeGemini(steps: Step[], config: Partial<GeminiExtractionConfig> = {}) {
  const queue = [...steps];
  const requests: { body: string }[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    requests.push({ body: String(init?.body) });
    const next = queue.shift();
    if (!next) throw new Error('no response queued');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next;
  }) as unknown as typeof fetch;
  const adapter = new GeminiExtraction({
    apiKey: KEY,
    model: 'gemini-3.6-flash',
    fetchImpl,
    sleep: async () => {},
    random: () => 1,
    ...config,
  });
  return { adapter, requests };
}

const validAnswer = () => sse(JSON.stringify(fixturePacks(FILE_A)));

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
}

// --- app -------------------------------------------------------------------------

let supplierId: string;
let storage: MemoryStorage;

beforeEach(async () => {
  storage = new MemoryStorage();
  supplierId = (await seedSupplier({ name: 'Waqar-e-Madina Group (WMT)' })).id;
  await seedSheetHotels();
});

async function appWith(
  deps: { extraction: GeminiExtraction; scanner?: MalwareScanner },
  nodeEnv: 'test' | 'production' = 'test',
): Promise<{ app: Express; jar: CookieJar }> {
  const app = createApp({
    config: testConfig({ nodeEnv }),
    deps: { storage, inlineJobs: true, ...deps },
  });
  const jar = await signInAs(app, await seedUser({ role: 'ops' }));
  return { app, jar };
}

async function upload(app: Express, jar: CookieJar, label = 'sheet'): Promise<string> {
  const res = await uploadSheet(app, jar, {
    supplierId,
    fileName: FILE_A,
    content: fakePdf(label),
  });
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

// --- reading with Gemini ---------------------------------------------------------

describe('reading a sheet with Gemini', () => {
  it('creates draft packs for staff review, and never publishes anything by itself', async () => {
    const gemini = fakeGemini([validAnswer()]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);

    expect((await extract(app, jar, id)).status).toBe(202);
    const doc = await view(app, jar, id);

    expect(doc.extractionStatus).toBe('needs_review');
    expect(doc.extractionError).toBeNull();
    expect(doc.packages.map((p) => p.status)).toEqual([
      'needs_review',
      'needs_review',
      'needs_review',
    ]);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(0);
    expect((await SourceDocumentModel.findById(id).lean())?.extractionModel).toBe(
      'gemini-3.6-flash',
    );
    expect(gemini.requests).toHaveLength(1);

    // Publishing is a separate, explicit staff action.
    const published = await request(app)
      .post(`${PACKS}/${doc.packages[0]?.id}/publish`)
      .set('Cookie', jar.header())
      .send({ acknowledgeWarnings: true });
    expect(published.status).toBe(200);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
  });

  it('keeps a value the sheet did not give as missing, and that blocks publishing', async () => {
    const answer = fixturePacks(FILE_A) as { packs: { nightTo: string | null }[] };
    answer.packs[0]!.nightTo = null;
    const { app, jar } = await appWith({
      extraction: fakeGemini([sse(JSON.stringify(answer))]).adapter,
    });
    const id = await upload(app, jar);
    await extract(app, jar, id);

    const doc = await view(app, jar, id);
    const first = doc.packages[0];
    const detail = (await request(app).get(`${PACKS}/${first?.id}`).set('Cookie', jar.header()))
      .body as RatePackageDetail;
    expect(detail.nightTo).toBeNull(); // not guessed, not defaulted
    const blocked = await request(app)
      .post(`${PACKS}/${first?.id}/publish`)
      .set('Cookie', jar.header())
      .send({ acknowledgeWarnings: true });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('blocking_errors');
  });

  it("keeps each row's page and position from the sheet", async () => {
    const gemini = fakeGemini([validAnswer()]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);
    await extract(app, jar, id);
    const raw = (await SourceDocumentModel.findById(id).lean())?.extractionRaw as {
      packs: { hotels: { page: number; row: number }[] }[];
    };
    const wanted = fixturePacks(FILE_A) as typeof raw;
    expect(raw.packs[0]?.hotels.map((h) => [h.page, h.row])).toEqual(
      wanted.packs[0]?.hotels.map((h) => [h.page, h.row]),
    );
  });

  it('rides out "high demand" errors and still produces the packs', async () => {
    const gemini = fakeGemini([failure(503), failure(429), validAnswer()]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);
    await extract(app, jar, id);
    expect((await view(app, jar, id)).packages).toHaveLength(3);
    expect(gemini.requests).toHaveLength(3);
  });

  it('records a plain failure when Gemini stays unavailable, leaking nothing, and a retry works', async () => {
    const lines: string[] = [];
    const restore = captureLogs((_level, line) => lines.push(line));
    try {
      const gemini = fakeGemini(Array.from({ length: 5 }, () => failure(503)));
      const { app, jar } = await appWith({ extraction: gemini.adapter });
      const id = await upload(app, jar);
      await extract(app, jar, id);

      const doc = await view(app, jar, id);
      expect(doc.extractionError).toBe(EXTRACTION_FAILED_MESSAGE);
      expect(doc.packages).toEqual([]);
      expect(await auditFailure(id)).toMatchObject({
        failure: 'provider_unavailable',
        model: 'gemini-3.6-flash',
      });

      const everything = JSON.stringify([doc, await AuditEventModel.find().lean(), lines]);
      expect(everything).not.toContain(KEY);
      expect(everything).not.toContain('is not welcome');

      // The same document can be read again once Gemini recovers.
      const recovered = fakeGemini([validAnswer()]);
      const second = await appWith({ extraction: recovered.adapter });
      await extract(second.app, second.jar, id);
      expect((await view(second.app, second.jar, id)).packages).toHaveLength(3);
    } finally {
      restore();
    }
  });

  it('asks again once, with the reason, when the answer is not valid JSON', async () => {
    const gemini = fakeGemini([sse('{"packs":[{"quint": 06}]}'), validAnswer()]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);
    await extract(app, jar, id);

    expect(gemini.requests).toHaveLength(2);
    expect(gemini.requests[1]?.body).toContain('Your previous answer was rejected');
    expect((await view(app, jar, id)).packages).toHaveLength(3);
  });

  it('gives up after the single re-ask and tells staff to enter it by hand', async () => {
    const gemini = fakeGemini([sse('not json'), sse('{"packs":[')]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);
    await extract(app, jar, id);
    expect(gemini.requests).toHaveLength(2);
    expect((await view(app, jar, id)).extractionError).toBe(EXTRACTION_FAILED_MESSAGE);
  });

  it('tells staff a file is too large to read automatically, without calling Gemini', async () => {
    const gemini = fakeGemini([], { maxInlineBytes: 10 });
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);
    await extract(app, jar, id);
    expect((await view(app, jar, id)).extractionError).toMatch(/too large to read automatically/);
    expect(gemini.requests).toHaveLength(0);
    expect(await auditFailure(id)).toMatchObject({ failure: 'file_too_large' });
  });
});

// --- scanning before reading ----------------------------------------------------------

describe('malware scan before reading', () => {
  it('scans the file first, and only a clean verdict lets it reach Gemini', async () => {
    const order: string[] = [];
    const gemini = fakeGemini([
      async () => {
        order.push('gemini');
        return validAnswer();
      },
    ]);
    const scanner = new StubScanner({ status: 'clean' }, order);
    const { app, jar } = await appWith({ extraction: gemini.adapter, scanner }, 'production');
    const id = await upload(app, jar, 'clean file');
    await extract(app, jar, id);

    expect(order).toEqual(['scan', 'gemini']);
    expect(scanner.scanned[0]?.toString()).toContain('clean file');
    expect((await SourceDocumentModel.findById(id).lean())?.malwareScanStatus).toBe('clean');
    expect((await view(app, jar, id)).packages).toHaveLength(3);
  });

  it('in production, refuses to read anything when no scanner is configured', async () => {
    const gemini = fakeGemini([validAnswer()]);
    const { app, jar } = await appWith({ extraction: gemini.adapter }, 'production');
    const id = await upload(app, jar);
    const res = await extract(app, jar, id);

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('scanner_not_configured');
    expect(gemini.requests).toHaveLength(0);
    expect((await view(app, jar, id)).extractionStatus).toBe('uploaded'); // not stuck "reading"
  });

  it('in production, the service itself also refuses when started without a scanner', async () => {
    const { completeExtraction } = await import('./documents.service.js');
    const gemini = fakeGemini([validAnswer()]);
    const { app, jar } = await appWith({ extraction: gemini.adapter }, 'production');
    const id = await upload(app, jar);
    const doc = await beginExtraction(id, gemini.adapter);
    await completeExtraction(doc, gemini.adapter, storage, { role: 'system' }, { required: true });

    expect(gemini.requests).toHaveLength(0);
    expect((await view(app, jar, id)).extractionError).toBe(SCAN_UNAVAILABLE_MESSAGE);
    expect(await auditFailure(id)).toMatchObject({ failure: 'scan_not_configured' });
  });

  it('quarantines an infected file: never read, never downloadable, not readable again', async () => {
    const gemini = fakeGemini([validAnswer()]);
    const scanner = new StubScanner({ status: 'infected', signature: 'Win.Test.EICAR' });
    const { app, jar } = await appWith({ extraction: gemini.adapter, scanner }, 'production');
    const id = await upload(app, jar);
    await extract(app, jar, id);

    expect(gemini.requests).toHaveLength(0);
    expect((await view(app, jar, id)).extractionError).toBe(SCAN_INFECTED_MESSAGE);
    expect((await SourceDocumentModel.findById(id).lean())?.malwareScanStatus).toBe('infected');
    expect(await auditFailure(id)).toMatchObject({ failure: 'scan_infected' });

    const download = await request(app).get(`${DOCS}/${id}/file`).set('Cookie', jar.header());
    expect(download.status).toBe(409);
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
    const gemini = fakeGemini([validAnswer()]);
    const { app, jar } = await appWith(
      { extraction: gemini.adapter, scanner: new StubScanner(verdict) },
      'production',
    );
    const id = await upload(app, jar);
    await extract(app, jar, id);

    expect(gemini.requests).toHaveLength(0);
    const doc = await view(app, jar, id);
    expect(doc.extractionError).toBe(SCAN_UNAVAILABLE_MESSAGE);
    expect((await SourceDocumentModel.findById(id).lean())?.malwareScanStatus).toBeUndefined();
  });

  it('a scanner that is configured is obeyed outside production too', async () => {
    const gemini = fakeGemini([validAnswer()]);
    const { app, jar } = await appWith({
      extraction: gemini.adapter,
      scanner: new StubScanner({ status: 'infected' }),
    });
    const id = await upload(app, jar);
    await extract(app, jar, id);
    expect(gemini.requests).toHaveLength(0);
  });

  it('outside production, no scanner is allowed (local development)', async () => {
    const gemini = fakeGemini([validAnswer()]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);
    await extract(app, jar, id);
    expect(gemini.requests).toHaveLength(1);
  });
});

// --- one reading at a time ---------------------------------------------------------------

describe('preventing duplicate processing', () => {
  it('lets exactly one of several simultaneous starts through', async () => {
    const gemini = fakeGemini([]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => beginExtraction(id, gemini.adapter)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(refused).toHaveLength(5);
    for (const r of refused)
      expect(r.reason).toMatchObject({ status: 409, code: 'extraction_in_progress' });
  });

  it('sends one request to Gemini when two staff press Extract together', async () => {
    const slow = async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return validAnswer();
    };
    const gemini = fakeGemini([slow, validAnswer()]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);

    const [a, b] = await Promise.all([extract(app, jar, id), extract(app, jar, id)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(gemini.requests).toHaveLength(1);
    expect((await view(app, jar, id)).packages).toHaveLength(3);
  });

  it('refuses a start while a reading is under way, but takes over a stale one', async () => {
    const gemini = fakeGemini([]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);
    const MINUTE = 60_000;

    await SourceDocumentModel.updateOne(
      { _id: id },
      { extractionStatus: 'extracting', extractionStartedAt: new Date(Date.now() - 2 * MINUTE) },
    );
    await expect(beginExtraction(id, gemini.adapter)).rejects.toMatchObject({ status: 409 });

    await SourceDocumentModel.updateOne(
      { _id: id },
      { extractionStartedAt: new Date(Date.now() - 11 * MINUTE) },
    );
    await expect(beginExtraction(id, gemini.adapter)).resolves.toMatchObject({
      extractionStatus: 'extracting',
    });
  });

  it('clears the last error when a new reading starts, and 404s an unknown document', async () => {
    const gemini = fakeGemini([]);
    const { app, jar } = await appWith({ extraction: gemini.adapter });
    const id = await upload(app, jar);
    await SourceDocumentModel.updateOne({ _id: id }, { extractionError: 'old problem' });
    const claimed = await beginExtraction(id, gemini.adapter);
    expect(claimed.extractionError).toBeUndefined();
    expect((await SourceDocumentModel.findById(id).lean())?.extractionError).toBeUndefined();
    await expect(
      beginExtraction(new Types.ObjectId().toString(), gemini.adapter),
    ).rejects.toMatchObject({
      status: 404,
    });
  });
});
