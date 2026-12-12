/**
 * One upload, one record, one authoritative malware verdict shared by two independent
 * branches: supporting text (digital text / OCR) and AI rate reading. Synthetic data only;
 * the scanner, the OCR engine and the AI are stand-ins.
 */
import type { RatePackageDetail } from '@marafiq/shared';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MalwareScanResult, MalwareScanner } from '../../adapters/malware-scanning/scanner.js';
import { ExtractionProviderError } from '../../adapters/extraction/extraction.js';
import { OcrUnavailableError, type OcrProvider } from '../../adapters/ocr/ocr.js';
import { createApp } from '../../app.js';
import {
  loadSavedAnswer,
  seedSyntheticHotels,
  type SavedAnswerName,
} from '../../test/gemini-answers.js';
import {
  CookieJar,
  FixtureExtraction,
  STAND_IN_VERSION,
  StandInScanner,
  makeSheetApp,
  seedSupplier,
  seedUser,
  signInAs,
  testConfig,
  uploadSheet,
} from '../../test/helpers.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import { DEFAULT_DOCUMENT_PARSER_LIMITS } from '../document-intelligence/document-parser-limits.js';
import { DocumentProcessingJobModel } from '../document-intelligence/document-processing.model.js';
import {
  startDocumentProcessingWorker,
  type DocumentProcessingWorker,
} from '../document-intelligence/document-processing.worker.js';
import { recoverRateSheetText } from '../document-intelligence/rate-sheet-text.js';
import { completeExtraction, beginExtraction } from '../rate-sheets/documents.service.js';
import {
  HotelRateModel,
  RatePackageModel,
  SourceDocumentModel,
} from '../rate-sheets/rate-sheet.model.js';
import { ensureDocumentScan, markDocumentInfected } from './scan-gate.js';
import { asReviewed } from '../../test/reviewed.js';

const DOCS = '/api/v1/admin/source-documents';
const PACKS = '/api/v1/admin/rate-packages';
const TERMINAL = ['processed', 'partial', 'unmapped', 'failed', 'infected', 'scan_unavailable'];

/** A real one-page PDF with no text and no image, so reading it needs the OCR engine. */
function scanLikePdf(label: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  ];
  let body = `%PDF-1.4\n% ${label}\n`;
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

function fakeOcr(text: string) {
  const recognize = vi.fn(async () => ({
    text,
    confidence: 0.99,
    lines: [{ text, confidence: 0.99, bbox: { x0: 0, y0: 0, x1: 1, y1: 1 } }],
    languages: ['eng'],
    provider: 'stand-in',
  }));
  const provider: OcrProvider = { name: 'stand-in', recognize, close: async () => undefined };
  return { provider, recognize };
}

/** A scanner that answers only when told to, to hold a scan in flight. */
function heldScanner(verdict: MalwareScanResult = { status: 'clean' }) {
  let release!: (value: MalwareScanResult) => void;
  const answered = new Promise<MalwareScanResult>((resolve) => {
    release = resolve;
  });
  const scan = vi.fn(() => answered);
  return {
    scan,
    version: async () => STAND_IN_VERSION,
    release: (value: MalwareScanResult = verdict) => release(value),
  };
}

let app: ReturnType<typeof makeSheetApp>['app'];
let storage: ReturnType<typeof makeSheetApp>['storage'];
let extraction: FixtureExtraction;
let scanner: StandInScanner;
let jar: CookieJar;
let supplierId: string;
const workers: DocumentProcessingWorker[] = [];

beforeEach(async () => {
  ({ app, storage, extraction, scanner } = makeSheetApp());
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  supplierId = (await seedSupplier({ name: 'Example Test Supplier' })).id;
  await seedSyntheticHotels();
});
afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
  vi.restoreAllMocks();
});

function startWorker(options: { scanner?: MalwareScanner; ocr?: OcrProvider; id?: string }) {
  const worker = startDocumentProcessingWorker({
    storage,
    limits: DEFAULT_DOCUMENT_PARSER_LIMITS,
    scanner: options.scanner,
    ocr: options.ocr,
    workerId: options.id,
    timing: {
      leaseDurationMs: 30_000,
      heartbeatIntervalMs: 500,
      scanTimeoutMs: 10_000,
      retryDelayMs: 0,
      pollIntervalMs: 10,
    },
  });
  workers.push(worker);
  return worker;
}

async function upload(content: Buffer = scanLikePdf('sheet'), fileName = 'synthetic.pdf') {
  const res = await uploadSheet(app, jar, { supplierId, fileName, content });
  expect(res.status).toBe(201);
  return res.body.id as string;
}
const record = async (id: string) => (await SourceDocumentModel.findById(id).lean())!;
const jobOf = async (id: string) =>
  (await DocumentProcessingJobModel.findOne({ sourceDocumentId: id }).lean())!;
async function jobFinished(id: string) {
  await vi.waitFor(async () => expect(TERMINAL).toContain((await jobOf(id)).status), {
    timeout: 20_000,
    interval: 20,
  });
  return jobOf(id);
}
async function readWithAi(id: string, answer: SavedAnswerName = 'file2-live') {
  extraction.queue.push(loadSavedAnswer(answer));
  return request(app).post(`${DOCS}/${id}/extract`).set('Cookie', jar.header());
}
const packsOf = async (id: string) => {
  const found = await RatePackageModel.find({ sourceDocumentId: id }).sort({ nightFrom: 1 });
  return Promise.all(
    found.map(
      async (pack) =>
        (await request(app).get(`${PACKS}/${pack.id}`).set('Cookie', jar.header()))
          .body as RatePackageDetail,
    ),
  );
};
const publish = async (packId: string) => {
  const sent = await asReviewed('post', `${PACKS}/${packId}/publish`, {
    acknowledgeWarnings: true,
  });
  return request(app).post(sent.url).set('Cookie', jar.header()).send(sent.body);
};

describe('one upload, one record, one verdict', () => {
  it('makes one source document and queues its text job on that same record', async () => {
    const id = await upload();
    expect(await SourceDocumentModel.countDocuments()).toBe(1);
    expect(await DocumentProcessingJobModel.countDocuments()).toBe(1);
    expect(String((await jobOf(id)).sourceDocumentId)).toBe(id);
    expect((await record(id)).textQueue?.state).toBe('queued');
    expect((await record(id)).malwareScanStatus).toBeUndefined(); // nothing scanned yet
    expect(scanner.scanned).toHaveLength(0);
  });

  it.each(['text first', 'AI first'])(
    'both branches use one scan of the file (%s)',
    async (order) => {
      const ocr = fakeOcr('supporting text');
      const content = scanLikePdf(order);
      const id = await upload(content);
      if (order === 'text first') {
        startWorker({ scanner, ocr: ocr.provider });
        await jobFinished(id);
        await readWithAi(id);
      } else {
        await readWithAi(id);
        startWorker({ scanner, ocr: ocr.provider });
        await jobFinished(id);
      }
      expect(scanner.scanned).toHaveLength(1);
      expect(scanner.scanned[0]?.equals(content)).toBe(true);
      expect(extraction.calls).toHaveLength(1);
      expect(ocr.recognize).toHaveBeenCalledTimes(1);
      expect((await jobOf(id)).status).toBe('processed');
      expect(await packsOf(id)).toHaveLength(3);
    },
  );

  it('while the one scan is in flight, no worker and no AI call touches the file', async () => {
    const held = heldScanner();
    const ocr = fakeOcr('supporting text');
    const heldApp = createApp({
      config: testConfig(),
      deps: { storage, extraction, scanner: held, inlineJobs: true },
    });
    const heldJar = await signInAs(heldApp, await seedUser({ role: 'ops' }));
    const id = await upload();
    startWorker({ scanner: held, ocr: ocr.provider, id: 'worker-1' });
    startWorker({ scanner: held, ocr: ocr.provider, id: 'worker-2' });
    await vi.waitFor(() => expect(held.scan).toHaveBeenCalled(), { timeout: 10_000 });

    extraction.queue.push(loadSavedAnswer('file2-live'));
    const reading = request(heldApp).post(`${DOCS}/${id}/extract`).set('Cookie', heldJar.header());
    const answered = reading.then((response) => response);
    const bytes = await storage.get((await record(id)).fileKey);
    const others = Promise.all(
      Array.from({ length: 4 }, () =>
        ensureDocumentScan({ documentId: id, data: bytes, scanner: held }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(held.scan).toHaveBeenCalledTimes(1);
    expect(extraction.calls).toHaveLength(0);
    expect(ocr.recognize).not.toHaveBeenCalled();
    expect(await DocumentEvidenceModel.countDocuments()).toBe(0);
    expect((await record(id)).malwareScanStatus).toBeUndefined();

    held.release({ status: 'clean' });
    expect(await others).toEqual(Array.from({ length: 4 }, () => ({ status: 'clean' })));
    expect((await answered).status).toBe(202);
    await jobFinished(id);
    expect(held.scan).toHaveBeenCalledTimes(1);
    expect(extraction.calls).toHaveLength(1);
    expect(ocr.recognize).toHaveBeenCalledTimes(1);
  });

  it('callers waiting on a scan that fails share that failure instead of scanning again', async () => {
    const id = await upload();
    const bytes = await storage.get((await record(id)).fileKey);
    const held = heldScanner();
    const all = Promise.all(
      Array.from({ length: 5 }, () =>
        ensureDocumentScan({ documentId: id, data: bytes, scanner: held }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    held.release({ status: 'unavailable', code: 'scanner_unreachable' });
    expect(await all).toEqual(
      Array.from({ length: 5 }, () => ({ status: 'unavailable', code: 'scanner_unreachable' })),
    );
    expect(held.scan).toHaveBeenCalledTimes(1);
    expect((await record(id)).malwareScanStatus).toBeUndefined();
    // A later, separate attempt may scan again.
    const later = new StandInScanner();
    expect(await ensureDocumentScan({ documentId: id, data: bytes, scanner: later })).toEqual({
      status: 'clean',
    });
    expect(later.scanned).toHaveLength(1);
  });

  it('takes over a claim abandoned by a caller that stopped', async () => {
    const id = await upload();
    const bytes = await storage.get((await record(id)).fileKey);
    await SourceDocumentModel.updateOne(
      { _id: id },
      {
        $set: {
          'malwareScan.token': 'abandoned',
          'malwareScan.expiresAt': new Date(Date.now() - 1),
        },
      },
    );
    expect(await ensureDocumentScan({ documentId: id, data: bytes, scanner })).toEqual({
      status: 'clean',
    });
    expect(scanner.scanned).toHaveLength(1);
  });

  it('refuses bytes that are not the uploaded file, even after a clean verdict', async () => {
    const id = await upload();
    const bytes = await storage.get((await record(id)).fileKey);
    await ensureDocumentScan({ documentId: id, data: bytes, scanner });
    const result = await ensureDocumentScan({
      documentId: id,
      data: Buffer.concat([bytes, Buffer.from('changed')]),
      scanner,
    });
    expect(result).toEqual({ status: 'error', code: 'content_mismatch' });
  });
});

describe('fail closed', () => {
  it('with no scanner, neither branch reads the file', async () => {
    const bare = createApp({
      config: testConfig(),
      deps: { storage, extraction, inlineJobs: true },
    });
    const bareJar = await signInAs(bare, await seedUser({ role: 'ops' }));
    const ocr = fakeOcr('must not be read');
    const id = await upload();
    startWorker({ ocr: ocr.provider });
    const job = await jobFinished(id);
    const res = await request(bare).post(`${DOCS}/${id}/extract`).set('Cookie', bareJar.header());

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('scanner_not_configured');
    expect(job.status).toBe('scan_unavailable');
    expect(ocr.recognize).not.toHaveBeenCalled();
    expect(extraction.calls).toHaveLength(0);
    expect(await DocumentEvidenceModel.countDocuments()).toBe(0);
  });

  it.each<[string, MalwareScanResult]>([
    ['unreachable', { status: 'unavailable', code: 'scanner_unreachable' }],
    ['timed out', { status: 'error', code: 'scan_timeout' }],
  ])('a scanner that is %s blocks both branches', async (_name, verdict) => {
    scanner.verdict = verdict;
    const ocr = fakeOcr('must not be read');
    const id = await upload();
    startWorker({ scanner, ocr: ocr.provider });
    const job = await jobFinished(id);
    await readWithAi(id);

    expect(['scan_unavailable', 'failed']).toContain(job.status);
    expect(ocr.recognize).not.toHaveBeenCalled();
    expect(extraction.calls).toHaveLength(0);
    expect(await packsOf(id)).toEqual([]);
    expect((await record(id)).malwareScanStatus).toBeUndefined();
    // Scanner details stay out of what staff see.
    const view = await request(app).get(`${DOCS}/${id}`).set('Cookie', jar.header());
    expect(JSON.stringify(view.body)).not.toMatch(/scanner_unreachable|scan_timeout|malwareScan/);
  });

  it('a text job that gave up wakes once the shared verdict is clean', async () => {
    scanner.verdict = { status: 'unavailable', code: 'scanner_unreachable' };
    const id = await upload();
    startWorker({ scanner, ocr: fakeOcr('later text').provider });
    await vi.waitFor(async () => expect((await jobOf(id)).status).toBe('scan_unavailable'), {
      timeout: 20_000,
    });
    expect(await recoverRateSheetText()).toEqual({ queued: 0, woken: 0 }); // still no verdict

    scanner.verdict = { status: 'clean' };
    await readWithAi(id);
    expect((await recoverRateSheetText()).woken).toBe(1);
    await vi.waitFor(async () => expect((await jobOf(id)).status).toBe('processed'), {
      timeout: 20_000,
    });
  });
});

describe('the two branches are independent', () => {
  it('a queueing failure keeps the upload, is recorded, leaves AI working, and is retried', async () => {
    vi.spyOn(DocumentProcessingJobModel, 'findOneAndUpdate').mockRejectedValueOnce(
      new Error('queue is down at db.internal'),
    );
    const id = await upload();

    expect((await record(id)).textQueue).toMatchObject({
      state: 'failed',
      failureCode: 'ocr_queue_failed',
    });
    expect(JSON.stringify((await record(id)).textQueue)).not.toContain('db.internal');
    expect(await DocumentProcessingJobModel.countDocuments()).toBe(0);
    expect((await readWithAi(id)).status).toBe(202);
    expect(await packsOf(id)).toHaveLength(3);

    expect((await recoverRateSheetText()).queued).toBe(1);
    expect(await DocumentProcessingJobModel.countDocuments()).toBe(1);
    expect((await record(id)).textQueue?.state).toBe('queued');
  });

  it('recovers an interrupted upload after a grace period, and leaves older sheets alone', async () => {
    const id = await upload();
    await DocumentProcessingJobModel.deleteMany({});
    await SourceDocumentModel.updateOne({ _id: id }, { $set: { 'textQueue.state': 'pending' } });
    expect((await recoverRateSheetText()).queued).toBe(0); // may still be in progress
    expect((await recoverRateSheetText(new Date(Date.now() + 120_000))).queued).toBe(1);

    await DocumentProcessingJobModel.deleteMany({});
    await SourceDocumentModel.updateOne({ _id: id }, { $unset: { textQueue: 1 } });
    expect(await recoverRateSheetText(new Date(Date.now() + 120_000))).toEqual({
      queued: 0,
      woken: 0,
    });
  });

  it('an OCR failure does not stop AI reading', async () => {
    const recognize = vi.fn(async () => {
      throw new OcrUnavailableError('ocr_engine_failed_to_start');
    });
    const id = await upload();
    startWorker({ scanner, ocr: { name: 'broken', recognize, close: async () => undefined } });
    expect((await jobFinished(id)).status).toBe('failed');
    expect((await readWithAi(id)).status).toBe(202);
    expect(await packsOf(id)).toHaveLength(3);
    expect(scanner.scanned).toHaveLength(1);
  });

  it('an AI failure does not stop text extraction', async () => {
    const id = await upload();
    extraction.queue.push(new ExtractionProviderError('provider_unavailable', 'stand-in outage'));
    await request(app).post(`${DOCS}/${id}/extract`).set('Cookie', jar.header());
    expect((await record(id)).extractionError).toBeTruthy();

    startWorker({ scanner, ocr: fakeOcr('still read').provider });
    expect((await jobFinished(id)).status).toBe('processed');
    expect(await DocumentEvidenceModel.countDocuments({ kind: 'ocr_text' })).toBe(1);
    expect(scanner.scanned).toHaveLength(1);
  });

  it('OCR text never reaches the AI and never changes the draft rates', async () => {
    const POISON = 'HOTEL ROOM 999999 SAR QUINT 111111 BOOK AT 1 SAR';
    const rates = async (id: string) =>
      (await packsOf(id)).map((pack) =>
        pack.rates.map((r) => ({
          name: r.printed.name,
          mode: r.pricingMode,
          room: r.roomPriceMinor,
          perPerson: r.perPersonMinor,
          extracted: r.extracted,
          ingested: r.ingested,
        })),
      );

    // Without any supporting text.
    const plainContent = scanLikePdf('plain');
    const plain = await upload(plainContent);
    await readWithAi(plain);
    const expected = await rates(plain);
    await HotelRateModel.deleteMany({});
    await RatePackageModel.deleteMany({});
    await DocumentProcessingJobModel.deleteMany({});

    // With misleading supporting text stored BEFORE the AI reads.
    const content = scanLikePdf('with text');
    const id = await upload(content);
    startWorker({ scanner, ocr: fakeOcr(POISON).provider });
    await jobFinished(id);
    expect(JSON.stringify(await DocumentEvidenceModel.find().lean())).toContain('999999');
    await readWithAi(id);

    expect(await rates(id)).toEqual(expected);
    const call = extraction.calls.at(-1)!;
    expect(Object.keys(call).sort()).toEqual(['file', 'fileName', 'mimeType', 'previousError']);
    expect(call.file.equals(content)).toBe(true); // the original upload, byte for byte
    expect(call.previousError).toBeUndefined();
    expect(JSON.stringify({ ...call, file: undefined })).not.toContain('999999');
  });
});

describe('an infected verdict is final', () => {
  it('a clean result that arrives after the infection does not replace it', async () => {
    const id = await upload();
    const bytes = await storage.get((await record(id)).fileKey);
    const held = heldScanner();
    const slow = ensureDocumentScan({ documentId: id, data: bytes, scanner: held });
    await vi.waitFor(() => expect(held.scan).toHaveBeenCalled());
    await markDocumentInfected(id);
    held.release({ status: 'clean' });

    expect(await slow).toEqual({ status: 'infected' });
    expect((await record(id)).malwareScanStatus).toBe('infected');
  });

  it('no ordinary write can change it, including a save of a copy loaded earlier', async () => {
    const id = await upload();
    const bytes = await storage.get((await record(id)).fileKey);
    await ensureDocumentScan({ documentId: id, data: bytes, scanner });
    const stale = (await SourceDocumentModel.findById(id))!; // says clean
    await markDocumentInfected(id);

    stale.malwareScanStatus = 'clean';
    stale.markModified('malwareScanStatus');
    await expect(stale.save()).rejects.toThrow();
    await SourceDocumentModel.updateOne({ _id: id }, { $set: { malwareScanStatus: 'clean' } });
    await SourceDocumentModel.updateOne({ _id: id }, { malwareScanStatus: 'clean' });
    await SourceDocumentModel.updateOne({ _id: id }, { $unset: { malwareScanStatus: 1 } });
    await SourceDocumentModel.updateMany({}, { $set: { malwareScanStatus: 'clean' } });
    await SourceDocumentModel.findByIdAndUpdate(id, { $set: { malwareScanStatus: 'clean' } });
    await SourceDocumentModel.replaceOne(
      { _id: id },
      { ...(await record(id)), malwareScanStatus: 'clean' },
    );
    expect((await record(id)).malwareScanStatus).toBe('infected');
    expect(await ensureDocumentScan({ documentId: id, data: bytes, scanner })).toEqual({
      status: 'infected',
    });

    // Other fields can still be saved, and doing so keeps the verdict.
    await SourceDocumentModel.updateOne({ _id: id }, { $set: { notes: 'investigating' } });
    expect(await record(id)).toMatchObject({
      notes: 'investigating',
      malwareScanStatus: 'infected',
    });
  });

  it('infection recorded while the AI is reading discards the answer and stays infected', async () => {
    const id = await upload();
    const read = extraction.extract.bind(extraction);
    vi.spyOn(extraction, 'extract').mockImplementation(async (input) => {
      const answer = await read(input);
      await markDocumentInfected(id);
      return answer;
    });
    await readWithAi(id);

    expect(await packsOf(id)).toEqual([]);
    expect(await record(id)).toMatchObject({ malwareScanStatus: 'infected' });
    expect((await record(id)).extractionError).toMatch(/failed the malware scan/);
    expect((await record(id)).extractionRaw).toBeUndefined();
  });

  it('an infected file reaches neither branch, and the AI service refuses it directly', async () => {
    scanner.verdict = { status: 'infected', signature: 'Synthetic.Test.Signature' };
    const ocr = fakeOcr('must not be read');
    const id = await upload();
    startWorker({ scanner, ocr: ocr.provider });
    expect((await jobFinished(id)).status).toBe('infected');

    expect((await readWithAi(id)).status).toBe(409);
    await expect(beginExtraction(id, extraction, scanner)).rejects.toMatchObject({
      code: 'infected_document',
    });
    const doc = (await SourceDocumentModel.findById(id))!;
    await completeExtraction(doc, extraction, storage, { role: 'system' }, scanner);
    expect(extraction.calls).toHaveLength(0);
    expect(ocr.recognize).not.toHaveBeenCalled();
    expect(await DocumentEvidenceModel.countDocuments()).toBe(0);
    expect(scanner.scanned).toHaveLength(1);
    const everythingStaffSee = JSON.stringify([
      await jobOf(id),
      await AuditEventModel.find().lean(),
      (await request(app).get(`${DOCS}/${id}`).set('Cookie', jar.header())).body,
    ]);
    expect(everythingStaffSee).not.toContain('Synthetic.Test.Signature');
  });
});

describe('publishing and rollback', () => {
  async function drafts(label: string) {
    const id = await upload(scanLikePdf(label));
    await readWithAi(id);
    return { id, packs: await packsOf(id) };
  }

  it('refuses to publish a pack from an infected file, whatever staff acknowledge', async () => {
    const { id, packs } = await drafts('one');
    await markDocumentInfected(id);
    const res = await publish(packs[0]!.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('infected_document');
    expect((await RatePackageModel.findById(packs[0]!.id).lean())?.status).toBe('needs_review');
  });

  it('flags published rates and records how to find them, without withdrawing them', async () => {
    const { id, packs } = await drafts('one');
    expect((await publish(packs[0]!.id)).status).toBe(200);
    const result = await markDocumentInfected(id);

    expect(result.flaggedPackageIds).toEqual([packs[0]!.id]);
    const published = (await RatePackageModel.findById(packs[0]!.id).lean())!;
    expect(published.status).toBe('published');
    expect(published.publishedAt).toBeTruthy();
    expect(published.sourceFlag).toMatchObject({ code: 'infected_source' });
    expect(await HotelRateModel.countDocuments({ packageId: published._id })).toBeGreaterThan(0);
    // Drafts are not flagged: they simply cannot be published.
    expect(
      (await RatePackageModel.findById(packs[1]!.id).lean())?.sourceFlag?.code,
    ).toBeUndefined();

    const audit = await AuditEventModel.find({ action: 'ratePackage.flag_infected_source' }).lean();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.after).toMatchObject({
      sourceDocumentId: id,
      packName: packs[0]!.packName,
      version: 1,
      nightFrom: packs[0]!.nightFrom,
      nightTo: packs[0]!.nightTo,
    });
    await markDocumentInfected(id); // again: nothing is duplicated
    expect(
      await AuditEventModel.countDocuments({ action: /flag_infected_source|malware_detected/ }),
    ).toBe(2);
  });

  async function replaced(infect: 'earlier' | 'current') {
    const first = await drafts('earlier file');
    const old = first.packs[0]!;
    expect((await publish(old.id)).status).toBe(200);
    const second = await drafts('replacement file');
    const next = second.packs.find((pack) => pack.nightFrom === old.nightFrom)!;
    const marked = await asReviewed('patch', `${PACKS}/${next.id}`, { supersedesId: old.id });
    await request(app).patch(marked.url).set('Cookie', jar.header()).send(marked.body);
    expect((await publish(next.id)).status).toBe(200);
    await markDocumentInfected(infect === 'earlier' ? first.id : second.id);
    const sent = await asReviewed('post', `${PACKS}/${next.id}/rollback`);
    const res = await request(app).post(sent.url).set('Cookie', jar.header()).send(sent.body);
    return { res, old, next };
  }

  it('refuses a rollback that would restore rates from an infected file', async () => {
    const { res, next } = await replaced('earlier');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('infected_document');
    expect((await RatePackageModel.findById(next.id).lean())?.status).toBe('published');
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
  });

  it('still allows rolling away from an infected file to a clean earlier one', async () => {
    const { res, next } = await replaced('current');
    expect(res.status).toBe(200);
    expect((await RatePackageModel.findById(next.id).lean())?.status).toBe('superseded');
    expect((await RatePackageModel.findById(res.body.id).lean())?.sourceFlag?.code).toBeUndefined();
  });

  it('publishing at the same moment as an infection never leaves an unflagged published pack', async () => {
    for (let round = 0; round < 6; round += 1) {
      const { id, packs } = await drafts(`race ${round}`);
      const pack = packs[round % 3]!;
      const [res] = await Promise.all([
        publish(pack.id),
        new Promise((resolve) => setTimeout(resolve, round * 7)).then(() =>
          markDocumentInfected(id),
        ),
      ]);
      const stored = (await RatePackageModel.findById(pack.id).lean())!;
      if (stored.status === 'published') {
        expect(res.status).toBe(200);
        expect(stored.sourceFlag?.code).toBe('infected_source');
      } else {
        expect(res.status).toBe(409);
      }
      // Clear the way for the next round: these packs cover the same nights.
      await RatePackageModel.updateMany({}, { $set: { status: 'rejected' } });
    }
  });

  it('stores no evidence from a file found infected while its text was being read', async () => {
    const id = await upload();
    const ocr: OcrProvider = {
      name: 'stand-in',
      close: async () => undefined,
      recognize: async () => {
        await markDocumentInfected(id);
        return (await fakeOcr('late text').recognize()) as never;
      },
    };
    startWorker({ scanner, ocr });
    await vi.waitFor(async () => expect((await jobOf(id)).status).toBe('infected'), {
      timeout: 20_000,
    });
    expect(await DocumentEvidenceModel.countDocuments()).toBe(0);
  });
});
