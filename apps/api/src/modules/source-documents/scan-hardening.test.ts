/**
 * Source security: a missing or changed source cannot be published, an infection counts
 * wherever it is recorded, and a clean verdict counts only while it is current. Synthetic
 * data only; the scanner and the AI are stand-ins.
 */
import type { RatePackageDetail } from '@marafiq/shared';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MalwareScanResult, MalwareScanner } from '../../adapters/malware-scanning/scanner.js';
import { createApp } from '../../app.js';
import { loadSavedAnswer, seedSyntheticHotels } from '../../test/gemini-answers.js';
import {
  CookieJar,
  FixtureExtraction,
  STAND_IN_VERSION,
  StandInScanner,
  fakePdf,
  makeSheetApp,
  seedSupplier,
  seedUser,
  signInAs,
  testConfig,
  uploadSheet,
} from '../../test/helpers.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import { DocumentProcessingJobModel } from '../document-intelligence/document-processing.model.js';
import { enqueueDocumentJob } from '../document-intelligence/document-processing.queue.js';
import { recoverRateSheetText } from '../document-intelligence/rate-sheet-text.js';
import {
  HotelRateModel,
  RatePackageModel,
  SourceDocumentModel,
} from '../rate-sheets/rate-sheet.model.js';
import { RateLockModel } from '../rate-sheets/rate-lock.model.js';
import { holdBeforeCommit } from '../../test/pack-race.js';
import { asReviewed } from '../../test/reviewed.js';
import {
  ensureCurrentScan,
  ensureDocumentScan,
  markDocumentInfected,
  withClearedSource,
  type ScanClearance,
} from './scan-gate.js';

const DOCS = '/api/v1/admin/source-documents';
const PACKS = '/api/v1/admin/rate-packages';
const INTAKE = '/api/v1/admin/document-intelligence/source-documents';
const HOUR = 3_600_000;
const CLEAN: MalwareScanResult = { status: 'clean' };
const DOWN: MalwareScanResult = { status: 'unavailable', code: 'scanner_unreachable' };

let app: ReturnType<typeof makeSheetApp>['app'];
let storage: ReturnType<typeof makeSheetApp>['storage'];
let extraction: FixtureExtraction;
let scanner: StandInScanner;
let jar: CookieJar;
let supplierId: string;

beforeEach(async () => {
  vi.restoreAllMocks();
  ({ app, storage, extraction, scanner } = makeSheetApp());
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  supplierId = (await seedSupplier({ name: 'Example Test Supplier' })).id;
  await seedSyntheticHotels();
});

const get = (url: string) => request(app).get(url).set('Cookie', jar.header());
const post = async (url: string, body: object = {}) => {
  const sent = await asReviewed('post', url, body);
  return request(app).post(sent.url).set('Cookie', jar.header()).send(sent.body);
};
const record = async (id: string) => (await SourceDocumentModel.findById(id).lean())!;
const bytesOf = async (id: string) => storage.get((await record(id)).fileKey);
const publish = (packId: string) =>
  post(`${PACKS}/${packId}/publish`, { acknowledgeWarnings: true });
const statusOf = async (packId: string) => (await RatePackageModel.findById(packId).lean())?.status;
const scan = async (id: string, using: MalwareScanner | undefined = scanner) =>
  ensureDocumentScan({ documentId: id, data: await bytesOf(id), scanner: using });
/** Makes the recorded scan this old. */
const age = (id: string, hours: number) =>
  SourceDocumentModel.updateOne(
    { _id: id },
    { $set: { 'malwareScan.lastScan.scannedAt': new Date(Date.now() - hours * HOUR) } },
  );
const updateSignatures = () => {
  scanner.engine = {
    ...STAND_IN_VERSION,
    signatureVersion: scanner.engine!.signatureVersion + 1,
  };
};

async function upload(label = 'sheet', supplier = supplierId, content = fakePdf(label)) {
  const res = await uploadSheet(app, jar, {
    supplierId: supplier,
    fileName: `${label}.pdf`,
    content,
  });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function readWithAi(id: string) {
  extraction.queue.push(loadSavedAnswer('file2-live'));
  return post(`${DOCS}/${id}/extract`);
}

async function drafts(label = 'sheet', supplier = supplierId, content?: Buffer) {
  const id = await upload(label, supplier, content ?? fakePdf(label));
  expect((await readWithAi(id)).status).toBe(202);
  const found = await RatePackageModel.find({ sourceDocumentId: id }).sort({ nightFrom: 1 });
  const packs = await Promise.all(
    found.map(async (p) => (await get(`${PACKS}/${p.id}`)).body as RatePackageDetail),
  );
  expect(packs).toHaveLength(3);
  return { id, packs };
}

/** An earlier published pack replaced by a newer one, so that it can be rolled back. */
async function replacement() {
  const first = await drafts('earlier file');
  const old = first.packs[0]!;
  expect((await publish(old.id)).status).toBe(200);
  const second = await drafts('replacement file');
  const next = second.packs.find((p) => p.nightFrom === old.nightFrom)!;
  const marked = await asReviewed('patch', `${PACKS}/${next.id}`, { supersedesId: old.id });
  await request(app).patch(marked.url).set('Cookie', jar.header()).send(marked.body);
  expect((await publish(next.id)).status).toBe(200);
  const rollback = () => post(`${PACKS}/${next.id}/rollback`);
  return { earlier: first.id, current: second.id, old, next, rollback };
}

/** Nothing may be half done after a refused publish or rollback. */
async function expectUntouched(packId: string, status: string) {
  expect(await statusOf(packId)).toBe(status);
  expect(await AuditEventModel.countDocuments({ action: 'ratePackage.rollback' })).toBe(0);
}

describe('a source that is missing or not the uploaded file', () => {
  const breakages = [
    [
      'the source record is gone',
      'source_document_missing',
      async (id: string) =>
        void (await SourceDocumentModel.collection.deleteOne({
          _id: (await record(id))._id,
        })),
    ],
    [
      'the stored file is gone',
      'source_file_unavailable',
      async (id: string) => {
        await SourceDocumentModel.updateOne({ _id: id }, { $set: { fileKey: 'gone/file.pdf' } });
      },
    ],
    [
      'the stored file is different',
      'source_file_mismatch',
      async (id: string) => {
        await storage.put((await record(id)).fileKey, fakePdf('swapped'));
      },
    ],
  ] as const;

  it.each(breakages)('cannot be published when %s', async (_name, code, damage) => {
    const { id, packs } = await drafts();
    await damage(id);
    const res = await publish(packs[0]!.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(code);
    expect(JSON.stringify(res.body)).not.toMatch(/gone\/file|rate-sheets\//);
    await expectUntouched(packs[0]!.id, 'needs_review');
    expect(await AuditEventModel.countDocuments({ action: 'ratePackage.publish' })).toBe(0);
  });

  it.each(breakages)('cannot be restored by rollback when %s', async (_name, code, damage) => {
    const { earlier, next, rollback } = await replacement();
    const before = await RatePackageModel.countDocuments();
    await damage(earlier);
    const res = await rollback();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(code);
    await expectUntouched(next.id, 'published');
    expect(await RatePackageModel.countDocuments()).toBe(before);
  });

  it('cannot be published when the pack names no source at all', async () => {
    const { packs } = await drafts();
    await RatePackageModel.collection.updateOne(
      { _id: (await RatePackageModel.findById(packs[0]!.id))!._id },
      { $unset: { sourceDocumentId: 1 } },
    );
    const res = await publish(packs[0]!.id);
    expect(res.body.error.code).toBe('source_document_missing');
    expect(await statusOf(packs[0]!.id)).toBe('needs_review');
  });
});

describe('an infection counts wherever it is recorded', () => {
  /** What a document-intelligence upload looked like when only its job kept the verdict. */
  const jobSaysInfected = async (id: string) => {
    await DocumentProcessingJobModel.updateOne(
      { sourceDocumentId: id },
      { $set: { status: 'infected', malwareScanStatus: 'infected' } },
    );
  };

  it('on a job only: publishing is refused and the verdict is recorded', async () => {
    const { id, packs } = await drafts();
    await SourceDocumentModel.collection.updateOne(
      { _id: (await record(id))._id },
      { $unset: { malwareScanStatus: 1, 'malwareScan.lastScan': 1 } },
    );
    await jobSaysInfected(id);
    const calls = scanner.scanned.length;

    const res = await publish(packs[0]!.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('infected_document');
    expect(scanner.scanned).toHaveLength(calls); // never scanned back to clean
    expect((await record(id)).malwareScanStatus).toBe('infected');
    expect(await statusOf(packs[0]!.id)).toBe('needs_review');
  });

  it('on a job only: a current clean verdict does not override it, and rates are flagged', async () => {
    const { id, packs } = await drafts();
    expect((await publish(packs[0]!.id)).status).toBe(200);
    await jobSaysInfected(id);

    expect((await get(`${DOCS}/${id}/file`)).status).toBe(409);
    expect((await readWithAi(id)).status).toBe(409);
    expect(await scan(id)).toEqual({ status: 'infected' });
    expect((await RatePackageModel.findById(packs[0]!.id).lean())?.sourceFlag?.code).toBe(
      'infected_source',
    );
    expect(await statusOf(packs[0]!.id)).toBe('published');
  });

  it('on a job only: a rollback to that file is refused', async () => {
    const { earlier, next, rollback } = await replacement();
    await jobSaysInfected(earlier);
    const res = await rollback();
    expect(res.body.error.code).toBe('infected_document');
    await expectUntouched(next.id, 'published');
  });

  it('on a job only: a new job from a later pipeline version cannot clear the file', async () => {
    const res = await request(app)
      .post(INTAKE)
      .set('Cookie', jar.header())
      .field('supplierId', supplierId)
      .attach('file', Buffer.from('Room,Rate\nDouble,1'), {
        filename: 'older.csv',
        contentType: 'text/csv',
      });
    const id = res.body.documentId as string;
    await jobSaysInfected(id);
    await enqueueDocumentJob({
      sourceDocumentId: (await record(id))._id,
      idempotencyKey: 'a-later-pipeline',
      pipelineVersion: 'later',
    });

    expect(await scan(id)).toEqual({ status: 'infected' });
    expect(scanner.scanned).toHaveLength(0);
    expect((await record(id)).malwareScanStatus).toBe('infected');
    const file = await get(`${INTAKE}/${id}/file`);
    expect(file.status).toBe(410);
  });

  it('is shared by identical files, each keeping its own supplier details', async () => {
    const otherSupplier = (await seedSupplier({ name: 'Another Test Supplier' })).id;
    const content = fakePdf('the same bytes');
    const a = await drafts('from one', supplierId, content);
    const b = await drafts('from another', otherSupplier, content);
    expect(scanner.scanned).toHaveLength(2); // a clean verdict is never shared
    expect((await publish(b.packs[0]!.id)).status).toBe(200);

    const { flaggedPackageIds } = await markDocumentInfected(a.id);

    expect(flaggedPackageIds).toEqual([b.packs[0]!.id]);
    expect((await record(b.id)).malwareScanStatus).toBe('infected');
    expect(String((await record(b.id)).supplierId)).toBe(otherSupplier);
    expect((await record(b.id)).fileName).toBe('from another.pdf');
    const detected = await AuditEventModel.findOne({
      action: 'sourceDocument.malware_detected',
      entityId: b.id,
    }).lean();
    expect(detected?.after).toMatchObject({ supplierId: otherSupplier, basis: 'identical_file' });
    expect(JSON.stringify(detected?.after)).not.toContain(supplierId);
    expect((await publish(b.packs[1]!.id)).body.error.code).toBe('infected_document');
  });

  it('applies to an identical file uploaded afterwards, without scanning it', async () => {
    const content = fakePdf('known bad');
    const first = await upload('first', supplierId, content);
    await markDocumentInfected(first);
    const later = await upload(
      'later',
      (await seedSupplier({ name: 'Third Supplier' })).id,
      content,
    );

    expect((await get(`${DOCS}/${later}/file`)).status).toBe(409);
    expect((await readWithAi(later)).status).toBe(409);
    expect(await scan(later)).toEqual({ status: 'infected' });
    expect(scanner.scanned).toHaveLength(0);
    expect(extraction.calls).toHaveLength(0);
  });
});

describe('the evidence list', () => {
  async function intake() {
    const res = await request(app)
      .post(INTAKE)
      .set('Cookie', jar.header())
      .field('supplierId', supplierId)
      .attach('file', Buffer.from('Room,Rate\nDouble,1'), {
        filename: 'evidence.csv',
        contentType: 'text/csv',
      });
    const id = res.body.documentId as string;
    await DocumentEvidenceModel.create({
      sourceDocumentId: id,
      processingJobId: res.body.processing.id,
      evidenceKey: `test:${id}`,
      kind: 'csv_record',
      location: { row: 1, column: 1 },
      content: 'SYNTHETIC-CELL-CONTENT',
    });
    return id;
  }
  const list = (id: string) => get(`${INTAKE}/${id}/evidence?page=1&limit=10`);
  const refused = async (id: string, status: number, code: string) => {
    const res = await list(id);
    expect(res.status).toBe(status);
    expect(res.body.error.code).toBe(code);
    expect(JSON.stringify(res.body)).not.toContain('SYNTHETIC-CELL-CONTENT');
  };

  it('is shown once the document has a clean verdict', async () => {
    const id = await intake();
    await scan(id);
    const res = await list(id);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain('SYNTHETIC-CELL-CONTENT');
  });

  it('is refused with no verdict, even if the job says clean', async () => {
    const id = await intake();
    await DocumentProcessingJobModel.updateMany({}, { $set: { malwareScanStatus: 'clean' } });
    await refused(id, 409, 'scan_required');
  });

  it('is refused after a failed rescan', async () => {
    const id = await intake();
    await scan(id);
    updateSignatures();
    scanner.verdict = DOWN;
    await scan(id);
    await refused(id, 409, 'scan_required');
  });

  it.each([
    ['on the document', (id: string) => markDocumentInfected(id)],
    [
      'only on its job',
      (id: string) =>
        DocumentProcessingJobModel.updateOne(
          { sourceDocumentId: id },
          { $set: { status: 'infected' } },
        ),
    ],
    [
      'on an identical upload',
      async (id: string) => {
        const { sha256 } = await record(id);
        await SourceDocumentModel.collection.insertOne({
          supplierId: (await seedSupplier({ name: 'Twin Supplier' })).id,
          sha256,
          malwareScanStatus: 'infected',
        });
      },
    ],
  ])('is refused when an infection is recorded %s', async (_where, infect) => {
    const id = await intake();
    await scan(id);
    await infect(id);
    await refused(id, 410, 'infected_document');
  });
});

describe('a clean verdict counts only while it is current', () => {
  it('records the file hash, both versions, the build date, the time and the result', async () => {
    const id = await upload();
    const before = Date.now();
    expect(await scan(id)).toEqual(CLEAN);
    const { malwareScan, sha256, malwareScanStatus } = await record(id);
    expect(malwareScanStatus).toBe('clean');
    expect(malwareScan?.lastScan).toMatchObject({ result: 'clean', sha256, ...STAND_IN_VERSION });
    expect(malwareScan!.lastScan!.scannedAt!.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('records an infected scan with what the scanner reported', async () => {
    const id = await upload();
    scanner.verdict = { status: 'infected', signature: 'Synthetic.Signature' };
    await scan(id);
    expect((await record(id)).malwareScan?.lastScan).toMatchObject({
      result: 'infected',
      signatureVersion: STAND_IN_VERSION.signatureVersion,
    });
  });

  it('is reused just inside 72 hours and rescanned just past them', async () => {
    const id = await upload();
    await scan(id);
    await age(id, 71.9);
    expect(await scan(id)).toEqual(CLEAN);
    expect(scanner.scanned).toHaveLength(1);
    await age(id, 72.1);
    expect(await scan(id)).toEqual(CLEAN);
    expect(scanner.scanned).toHaveLength(2);
    expect((await record(id)).malwareScan!.lastScan!.scannedAt!.getTime()).toBeGreaterThan(
      Date.now() - HOUR,
    );
  });

  it.each([
    ['a new signature database', { signatureVersion: STAND_IN_VERSION.signatureVersion + 1 }],
    ['a new engine', { engineVersion: '0.0.1-stand-in' }],
  ])('is rescanned after %s', async (_what, change) => {
    const id = await upload();
    await scan(id);
    scanner.engine = { ...STAND_IN_VERSION, ...change };
    expect(await scan(id)).toEqual(CLEAN);
    expect(scanner.scanned).toHaveLength(2);
    expect((await record(id)).malwareScan?.lastScan).toMatchObject(change);
  });

  it('with no version details, as older records have, is rescanned', async () => {
    const id = await upload();
    await SourceDocumentModel.updateOne({ _id: id }, { $set: { malwareScanStatus: 'clean' } });
    expect(await scan(id)).toEqual(CLEAN);
    expect(scanner.scanned).toHaveLength(1);
  });

  it('is never given by a scanner that cannot say its version', async () => {
    const id = await upload();
    scanner.engine = null;
    expect(await scan(id)).toEqual({ status: 'unavailable', code: 'scanner_version_unavailable' });
    expect((await record(id)).malwareScanStatus).toBeUndefined();
    const bare: MalwareScanner = { scan: async () => CLEAN };
    expect((await scan(id, bare)).status).toBe('unavailable');
    // An infection is still believed.
    expect(await scan(id, { scan: async () => ({ status: 'infected' }) })).toEqual({
      status: 'infected',
    });
  });

  it('is not given when the version changes while the file is being scanned', async () => {
    const id = await upload();
    vi.spyOn(scanner, 'scan').mockImplementationOnce(async () => {
      updateSignatures();
      return CLEAN;
    });
    expect(await scan(id)).toEqual({ status: 'error', code: 'scanner_version_changed' });
    expect((await record(id)).malwareScanStatus).toBeUndefined();
  });

  it('stops counting after a failed rescan, which keeps the earlier record', async () => {
    const id = await upload();
    await scan(id);
    const earlier = (await record(id)).malwareScan!.lastScan!;
    await age(id, 100);
    scanner.verdict = DOWN;
    expect(await scan(id)).toEqual(DOWN);

    const after = await record(id);
    expect(after.malwareScan?.failureCode).toBe('scanner_unreachable');
    expect(after.malwareScan?.failedAt).toBeInstanceOf(Date);
    expect(after.malwareScan?.lastScan?.sha256).toBe(earlier.sha256);
    expect(await recoverRateSheetText()).toMatchObject({ woken: 0 });
    scanner.verdict = CLEAN;
    expect(await scan(id)).toEqual(CLEAN);
    expect((await record(id)).malwareScan?.failureCode).toBeUndefined();
  });

  it('can be replaced by infected on a rescan, and then stays infected', async () => {
    const id = await upload();
    await scan(id);
    updateSignatures();
    scanner.verdict = { status: 'infected' };
    expect(await scan(id)).toEqual({ status: 'infected' });
    scanner.verdict = CLEAN;
    updateSignatures();
    await age(id, 100);
    const calls = scanner.scanned.length;
    expect(await scan(id)).toEqual({ status: 'infected' });
    expect(scanner.scanned).toHaveLength(calls);
    expect((await record(id)).malwareScanStatus).toBe('infected');
  });

  it('is given to nobody while a rescan is running; everyone waits for its result', async () => {
    const id = await upload();
    await scan(id);
    const bytes = await bytesOf(id);
    let release!: (result: MalwareScanResult) => void;
    const answer = new Promise<MalwareScanResult>((resolve) => (release = resolve));
    const held = {
      scan: vi.fn(() => answer),
      version: async () => ({ ...STAND_IN_VERSION, signatureVersion: 101 }),
    };
    const run = (using: MalwareScanner) =>
      ensureDocumentScan({ documentId: id, data: bytes, scanner: using });
    const rescan = run(held);
    await vi.waitFor(() => expect(held.scan).toHaveBeenCalled());

    // Including a caller whose scanner still reports the versions of the old verdict.
    const stillOld = new StandInScanner();
    let settled = 0;
    const waiting = [run(held), run(held), run(stillOld)].map((p) =>
      p.finally(() => void (settled += 1)),
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(settled).toBe(0);
    expect(held.scan).toHaveBeenCalledTimes(1);

    release(DOWN);
    expect(await rescan).toEqual(DOWN);
    expect(await Promise.all(waiting)).toEqual([DOWN, DOWN, DOWN]);
    expect(stillOld.scanned).toHaveLength(0);
  });

  it('several callers finding it stale cause one rescan', async () => {
    const id = await upload();
    await scan(id);
    await age(id, 100);
    const bytes = await bytesOf(id);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => ensureDocumentScan({ documentId: id, data: bytes, scanner })),
    );
    expect(results).toEqual(Array.from({ length: 8 }, () => CLEAN));
    expect(scanner.scanned).toHaveLength(2);
  });

  it('does not count while an abandoned rescan is on record', async () => {
    const id = await upload();
    await scan(id);
    await SourceDocumentModel.updateOne(
      { _id: id },
      { $set: { 'malwareScan.token': 'stopped', 'malwareScan.expiresAt': new Date(0) } },
    );
    expect(await scan(id)).toEqual(CLEAN);
    expect(scanner.scanned).toHaveLength(2);
  });
});

describe('protected operations need a current verdict', () => {
  const stale = async (id: string) => {
    await age(id, 100);
  };

  it('publishing rescans a stale file and keeps what it relied on in the audit log', async () => {
    const { id, packs } = await drafts();
    await stale(id);
    const calls = scanner.scanned.length;
    expect((await publish(packs[0]!.id)).status).toBe(200);
    expect(scanner.scanned).toHaveLength(calls + 1);
    const audit = await AuditEventModel.findOne({ action: 'ratePackage.publish' }).lean();
    expect(audit?.after).toMatchObject({
      sourceScan: {
        engineVersion: STAND_IN_VERSION.engineVersion,
        signatureVersion: STAND_IN_VERSION.signatureVersion,
      },
    });
  });

  it('publishing and rollback are refused when the rescan fails', async () => {
    const { earlier, next, rollback } = await replacement();
    const other = await drafts('third file');
    await stale(earlier);
    await stale(other.id);
    scanner.verdict = DOWN;

    const restored = await rollback();
    expect(restored.status).toBe(503);
    expect(restored.body.error.code).toBe('scan_failed');
    await expectUntouched(next.id, 'published');
    const published = await publish(other.packs[1]!.id);
    expect(published.status).toBe(503);
    expect(published.body.error.code).toBe('scan_failed');
    expect(JSON.stringify(published.body)).not.toContain('scanner_unreachable');
    expect(await statusOf(other.packs[1]!.id)).toBe('needs_review');
  });

  it('publishing is refused with no scanner, however recent the verdict', async () => {
    const { packs } = await drafts();
    const bare = createApp({ config: testConfig(), deps: { storage, inlineJobs: true } });
    const bareJar = await signInAs(bare, await seedUser({ role: 'ops' }));
    const sent = await asReviewed('post', `${PACKS}/${packs[0]!.id}/publish`, {
      acknowledgeWarnings: true,
    });
    const res = await request(bare).post(sent.url).set('Cookie', bareJar.header()).send(sent.body);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('scanner_not_configured');
    expect(await statusOf(packs[0]!.id)).toBe('needs_review');
  });

  it('a pack typed by hand needs the same scan', async () => {
    const id = await upload('typed by hand');
    const created = await post(`${DOCS}/${id}/rate-packages`, { packName: 'Typed Pack' });
    expect(created.status).toBe(201);
    scanner.verdict = DOWN;
    expect((await publish(created.body.id)).body.error.code).toBe('scan_failed');
    scanner.verdict = { status: 'infected' };
    expect((await publish(created.body.id)).body.error.code).toBe('infected_document');
    expect(await statusOf(created.body.id)).not.toBe('published');
  });

  it('AI reading rescans a stale file first, and a failed rescan sends nothing', async () => {
    const id = await upload();
    await scan(id);
    await stale(id);
    scanner.verdict = DOWN;
    await readWithAi(id);
    expect(extraction.calls).toHaveLength(0);
    expect(await RatePackageModel.countDocuments()).toBe(0);
  });

  it('discards the AI answer when the verdict goes stale and the rescan then fails', async () => {
    const id = await upload();
    const read = extraction.extract.bind(extraction);
    vi.spyOn(extraction, 'extract').mockImplementation(async (input) => {
      const answer = await read(input);
      updateSignatures();
      scanner.verdict = DOWN;
      return answer;
    });
    await readWithAi(id);
    expect(await RatePackageModel.countDocuments()).toBe(0);
    expect(await HotelRateModel.countDocuments()).toBe(0);
    expect((await record(id)).extractionRaw).toBeUndefined();
    expect((await record(id)).extractionError).toMatch(/scan could not be completed/);
  });

  it('keeps the AI answer when signatures change during the read and the rescan is clean', async () => {
    const id = await upload();
    const read = extraction.extract.bind(extraction);
    vi.spyOn(extraction, 'extract').mockImplementation(async (input) => {
      const answer = await read(input);
      updateSignatures();
      return answer;
    });
    await readWithAi(id);
    expect(scanner.scanned).toHaveLength(2);
    expect(await RatePackageModel.countDocuments()).toBe(3);
  });

  it('saves the AI drafts all together or not at all', async () => {
    const id = await upload();
    const insert = HotelRateModel.insertMany.bind(HotelRateModel);
    let calls = 0;
    vi.spyOn(HotelRateModel, 'insertMany').mockImplementation((async (rows: never) => {
      calls += 1;
      if (calls === 2) throw new Error('stopped half-way');
      return insert(rows);
    }) as never);
    await readWithAi(id);
    // A standalone server has no transactions: there the first draft would remain.
    if (!process.env.MONGODB_TEST_STANDALONE) {
      expect(await RatePackageModel.countDocuments()).toBe(0);
      expect(await HotelRateModel.countDocuments()).toBe(0);
    }
    expect((await record(id)).extractionError).toBeTruthy();
  });

  /** What another request does when it starts rescanning the file. */
  const startRescan = (id: string) =>
    SourceDocumentModel.updateOne(
      { _id: id },
      {
        $set: {
          'malwareScan.token': 'another-rescan',
          'malwareScan.expiresAt': new Date(Date.now() + HOUR),
        },
      },
    );

  it('refuses to publish if a rescan starts after the check and before the save', async () => {
    const { id, packs } = await drafts();
    const lock = RateLockModel.updateOne.bind(RateLockModel);
    // The lock record is made ready after the scan check and before the transaction.
    vi.spyOn(RateLockModel, 'updateOne').mockImplementationOnce((async (
      ...args: Parameters<typeof lock>
    ) => {
      await startRescan(id);
      return lock(...args);
    }) as never);
    const res = await publish(packs[0]!.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('scan_not_current');
    expect(await statusOf(packs[0]!.id)).toBe('needs_review');
  });

  // Without transactions there is nothing to make it wait, and publishing is refused anyway.
  it('makes a rescan that starts during the save wait until it has committed', async () => {
    const { id, packs } = await drafts();
    const commit = holdBeforeCommit('ratePackage.publish');
    const publishing = publish(packs[0]!.id).then((response) => response);
    await commit.reached;
    let started = false;
    const rescan = startRescan(id).then(() => (started = true));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(started).toBe(false);
    commit.release();

    expect((await publishing).status).toBe(200);
    await rescan;
    expect((await record(id)).malwareScan?.token).toBe('another-rescan');
  });

  const changes: [string, string, (id: string) => PromiseLike<unknown>][] = [
    [
      'a rescan is running',
      'scan_not_current',
      (id) => SourceDocumentModel.updateOne({ _id: id }, { $set: { 'malwareScan.token': 't' } }),
    ],
    [
      'a rescan has failed',
      'scan_not_current',
      (id) =>
        SourceDocumentModel.updateOne({ _id: id }, { $set: { 'malwareScan.failureCode': 'x' } }),
    ],
    ['the verdict has aged out', 'scan_not_current', (id) => age(id, 73)],
    [
      'another signature database was recorded',
      'scan_not_current',
      (id) =>
        SourceDocumentModel.updateOne(
          { _id: id },
          { $inc: { 'malwareScan.lastScan.signatureVersion': 1 } },
        ),
    ],
    ['the file was found infected', 'infected_document', (id) => markDocumentInfected(id)],
    [
      'a job reported it infected',
      'infected_document',
      (id) =>
        enqueueDocumentJob({
          sourceDocumentId: new SourceDocumentModel({ _id: id })._id,
          idempotencyKey: `late-${id}`,
          pipelineVersion: 'late',
        }).then(() =>
          DocumentProcessingJobModel.updateMany(
            { sourceDocumentId: id },
            { $set: { status: 'infected' } },
          ),
        ),
    ],
    [
      'the record disappeared',
      'source_document_missing',
      async (id) => SourceDocumentModel.collection.deleteOne({ _id: (await record(id))._id }),
    ],
  ];
  it.each(changes)('inside the transaction nothing runs if %s', async (_name, code, change) => {
    const id = await upload();
    const outcome = await ensureCurrentScan({ documentId: id, data: await bytesOf(id), scanner });
    const clearance = outcome.clearance as ScanClearance;
    await change(id);
    const work = vi.fn(async () => undefined);
    await expect(withClearedSource(clearance, work)).rejects.toMatchObject({ code });
    expect(work).not.toHaveBeenCalled();
  });

  it('inside the transaction the work runs when the verdict still stands', async () => {
    const id = await upload();
    const outcome = await ensureCurrentScan({ documentId: id, data: await bytesOf(id), scanner });
    await expect(withClearedSource(outcome.clearance!, async () => 'done')).resolves.toBe('done');
  });
});
