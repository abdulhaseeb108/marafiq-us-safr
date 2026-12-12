/**
 * The reconciliation preview: it finds every kind of record that needs attention, gives the
 * same answer twice, writes nothing and names nothing private. Synthetic records in the
 * in-memory server only.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import mongoose, { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { MemoryStorage } from '../../adapters/storage/storage.js';
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import { DocumentProcessingJobModel } from '../document-intelligence/document-processing.model.js';
import { RatePackageModel, SourceDocumentModel } from '../rate-sheets/rate-sheet.model.js';
import { SOURCE_CATEGORIES, previewReconciliation } from './reconciliation.js';

const AS_OF = new Date('2029-06-10T00:00:00Z');
const hoursBefore = (hours: number) => new Date(AS_OF.getTime() - hours * 3_600_000);
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** Things that must never appear in a report. */
const PRIVATE = ['PRIVATE-SUPPLIER', 'PRIVATE-NAME', 'PRIVATE-CONTENT', 'PRIVATE-PACK', '987654'];

let storage: MemoryStorage;
let supplierId: Types.ObjectId;

const db = () => mongoose.connection.db!;

/** Inserted directly, so that records the models would refuse can be made too. */
async function source(
  label: string,
  fields: Record<string, unknown> = {},
  file: 'stored' | 'missing' | 'changed' = 'stored',
  content = `PRIVATE-CONTENT ${label}`,
): Promise<string> {
  const _id = new Types.ObjectId();
  const fileKey = `PRIVATE-SUPPLIER/${label}.pdf`;
  if (file !== 'missing') {
    await storage.put(fileKey, Buffer.from(file === 'changed' ? `${content} swapped` : content));
  }
  await SourceDocumentModel.collection.insertOne({
    _id,
    supplierId,
    fileKey,
    fileName: `PRIVATE-NAME ${label}.pdf`,
    notes: 'PRIVATE-SUPPLIER note',
    sha256: sha(content),
    ...fields,
  });
  return String(_id);
}

const verdict = (label: string, hours: number, extra: Record<string, unknown> = {}) => ({
  malwareScanStatus: 'clean',
  malwareScan: {
    lastScan: {
      result: 'clean',
      sha256: sha(`PRIVATE-CONTENT ${label}`),
      engineVersion: '1.0.0',
      signatureVersion: 500,
      signatureBuildDate: 'Mon Jan  1 10:00:00 2029',
      scannedAt: hoursBefore(hours),
    },
    ...extra,
  },
});

async function pack(
  sourceDocumentId: string | null,
  status = 'published',
  fields: Record<string, unknown> = {},
): Promise<string> {
  const _id = new Types.ObjectId();
  await RatePackageModel.collection.insertOne({
    _id,
    supplierId,
    ...(sourceDocumentId ? { sourceDocumentId: new Types.ObjectId(sourceDocumentId) } : {}),
    packName: 'PRIVATE-PACK 987654',
    status,
    ...fields,
  });
  return String(_id);
}

const job = (sourceDocumentId: string, status: string, malwareScanStatus: string) =>
  DocumentProcessingJobModel.collection.insertOne({
    sourceDocumentId: new Types.ObjectId(sourceDocumentId),
    idempotencyKey: new Types.ObjectId().toHexString(),
    status,
    malwareScanStatus,
    lastFailure: { message: 'PRIVATE-CONTENT signature' },
  });

async function seed() {
  const ids = {
    current: await source('current', verdict('current', 1)),
    unversioned: await source('unversioned', { malwareScanStatus: 'clean' }),
    old: await source('old', verdict('old', 73)),
    failed: await source('failed', verdict('failed', 1, { failureCode: 'scan_timeout' })),
    otherBytes: await source('otherBytes', verdict('something else', 1)),
    never: await source('never'),
    jobClean: await source('jobClean'),
    infected: await source('infected', { malwareScanStatus: 'infected' }),
    infectedFlagged: await source('infectedFlagged', { malwareScanStatus: 'infected' }),
    jobInfected: await source('jobInfected'),
    // The same bytes as the infected one, from another supplier.
    twin: await source(
      'twin',
      { ...verdict('infected', 1), supplierId: new Types.ObjectId() },
      'stored',
      'PRIVATE-CONTENT infected',
    ),
    gone: await source('gone', verdict('gone', 1), 'missing'),
    swapped: await source('swapped', verdict('swapped', 1), 'changed'),
  };
  const deleted = String(new Types.ObjectId());
  const deletedForJob = String(new Types.ObjectId());
  const deletedForEvidence = String(new Types.ObjectId());
  await job(ids.jobClean, 'processed', 'clean');
  await job(ids.jobInfected, 'infected', 'infected');
  await job(deletedForJob, 'queued', 'pending');
  await DocumentEvidenceModel.collection.insertOne({
    sourceDocumentId: new Types.ObjectId(deletedForEvidence),
    processingJobId: new Types.ObjectId(),
    evidenceKey: 'orphan',
    content: 'PRIVATE-CONTENT cell',
  });
  const packs = {
    onCurrent: await pack(ids.current),
    onOld: await pack(ids.old),
    onInfected: await pack(ids.infected),
    onFlagged: await pack(ids.infectedFlagged, 'published', {
      sourceFlag: { code: 'infected_source', flaggedAt: AS_OF },
    }),
    onJobInfected: await pack(ids.jobInfected),
    onTwin: await pack(ids.twin),
    onGone: await pack(ids.gone),
    draftOnInfected: await pack(ids.infected, 'needs_review'),
    onDeleted: await pack(deleted),
    noReference: await pack(null),
    draftNoReference: await pack(null, 'draft'),
  };
  return { ids, packs, deleted, deletedForJob, deletedForEvidence };
}

/** Every record and index in the database, in a fixed order. */
async function contents(): Promise<string> {
  const names = (await db().listCollections().toArray())
    .map((c) => c.name)
    .filter((name) => !name.startsWith('system.'))
    .sort();
  const all: unknown[] = [];
  for (const name of names) {
    const collection = db().collection(name);
    all.push({
      name,
      indexes: (await collection.indexes()).map((i) => i.name).sort(),
      records: await collection.find({}).sort({ _id: 1 }).toArray(),
    });
  }
  return mongoose.mongo.BSON.EJSON.stringify(all);
}

const READ_COMMANDS = ['find', 'aggregate', 'count', 'distinct', 'getMore', 'listCollections'];

/** What the server itself saw while `work` ran: every operation that was not a read. */
async function writesSeenByServer(work: () => Promise<unknown>): Promise<string[]> {
  await db().command({ profile: 2 });
  try {
    await work();
  } finally {
    await db().command({ profile: 0 });
  }
  const operations = await db().collection('system.profile').find({}).toArray();
  await db().collection('system.profile').drop();
  expect(operations.length).toBeGreaterThan(0);
  return operations
    .filter((operation) => {
      if (operation.op === 'query' || operation.op === 'getmore') return false;
      const command = Object.keys((operation.command ?? {}) as object)[0] ?? '';
      return !(operation.op === 'command' && [...READ_COMMANDS, 'profile'].includes(command));
    })
    .map((operation) => `${String(operation.op)} ${Object.keys(operation.command ?? {})[0]}`);
}

beforeEach(async () => {
  storage = new MemoryStorage();
  supplierId = new Types.ObjectId();
});
afterEach(() => vi.restoreAllMocks());

describe('what the preview finds', () => {
  it('sorts every kind of source record', async () => {
    const { ids } = await seed();
    const report = await previewReconciliation({ storage, asOf: AS_OF });
    const found = Object.fromEntries(
      SOURCE_CATEGORIES.map((category) => [category, report.sourceDocuments[category].ids]),
    );
    const sorted = (...list: string[]) => [...list].sort();

    expect(found).toEqual({
      infected: sorted(ids.infected, ids.infectedFlagged),
      infectedOnlyOnJob: [ids.jobInfected],
      infectedByIdenticalFile: [ids.twin],
      cleanWithoutVersionInfo: [ids.unversioned],
      cleanOlderThan72Hours: [ids.old],
      cleanWithUnfinishedOrFailedRescan: [ids.failed],
      cleanForDifferentContent: [ids.otherBytes],
      neverScanned: sorted(ids.never, ids.jobClean),
      fileMissing: [ids.gone],
      fileHashMismatch: [ids.swapped],
      fileUnverifiable: [],
    });
    expect(report.sourceDocuments.neverScannedWithCleanJobOnly.ids).toEqual([ids.jobClean]);
    expect(report.sourceDocuments.cleanWithinAgeScannerNotAsked.ids).toEqual(
      sorted(ids.current, ids.gone, ids.swapped),
    );
    for (const category of SOURCE_CATEGORIES) {
      expect(report.sourceDocuments[category].count).toBe(found[category]!.length);
    }
    expect(report.totals).toEqual({
      sourceDocuments: 13,
      ratePackages: 11,
      publishedRatePackages: 9,
      processingJobs: 3,
    });
  });

  it('lists missing sources with what refers to them, and the affected packs', async () => {
    const { ids, packs, deleted, deletedForJob, deletedForEvidence } = await seed();
    const report = await previewReconciliation({ storage, asOf: AS_OF });

    expect(report.missingSourceDocuments.items).toEqual(
      [
        { sourceDocumentId: deleted, referencedBy: ['ratePackage'] },
        { sourceDocumentId: deletedForJob, referencedBy: ['processingJob'] },
        { sourceDocumentId: deletedForEvidence, referencedBy: ['evidence'] },
      ].sort((a, b) => a.sourceDocumentId.localeCompare(b.sourceDocumentId)),
    );
    expect(report.ratePackages.withoutSourceReference.ids).toEqual(
      [packs.noReference, packs.draftNoReference].sort(),
    );
    expect(report.ratePackages.withMissingSourceDocument.ids).toEqual([packs.onDeleted]);

    const linked = new Map(
      report.ratePackages.publishedLinkedToAffectedSources.items.map((i) => [i.packageId, i]),
    );
    expect([...linked.keys()].sort()).toEqual(
      [
        packs.onOld,
        packs.onInfected,
        packs.onFlagged,
        packs.onJobInfected,
        packs.onTwin,
        packs.onGone,
        packs.onDeleted,
        packs.noReference,
      ].sort(),
    );
    expect(linked.get(packs.onGone)).toEqual({
      packageId: packs.onGone,
      sourceDocumentId: ids.gone,
      reasons: ['fileMissing'],
    });
    expect(linked.get(packs.noReference)?.reasons).toEqual(['noSourceReference']);
    expect(linked.get(packs.onDeleted)?.reasons).toEqual(['sourceDocumentMissing']);
    expect(report.ratePackages.publishedFromInfectedSourceNotFlagged.ids).toEqual(
      [packs.onInfected, packs.onJobInfected, packs.onTwin].sort(),
    );
  });

  it('never calls a file it could not read missing or sound', async () => {
    const { ids } = await seed();
    vi.spyOn(storage, 'get').mockRejectedValue(new Error('timeout at PRIVATE-SUPPLIER bucket'));
    const report = await previewReconciliation({ storage, asOf: AS_OF });
    expect(report.sourceDocuments.fileUnverifiable.count).toBe(Object.keys(ids).length);
    expect(report.sourceDocuments.fileMissing.count).toBe(0);
    expect(JSON.stringify(report)).not.toContain('PRIVATE');
  });

  it('says so when files were not checked', async () => {
    await seed();
    const report = await previewReconciliation({ asOf: AS_OF });
    expect(report.filesChecked).toBe(false);
    expect(report.limitations.join(' ')).toMatch(/files were not opened/i);
  });

  it('holds only ids, counts and fixed words', async () => {
    await seed();
    const report = JSON.stringify(await previewReconciliation({ storage, asOf: AS_OF }));
    for (const secret of [...PRIVATE, String(supplierId), sha('PRIVATE-CONTENT current'), '.pdf']) {
      expect(report).not.toContain(secret);
    }
  });

  it('gives the same report every time, whatever order the records are stored in', async () => {
    await seed();
    const first = await previewReconciliation({ storage, asOf: AS_OF });
    // Stored again in reverse order.
    for (const model of [SourceDocumentModel, RatePackageModel, DocumentProcessingJobModel]) {
      const records = await model.collection.find({}).sort({ _id: -1 }).toArray();
      await model.collection.deleteMany({});
      for (const entry of records) await model.collection.insertOne(entry);
    }
    const second = await previewReconciliation({ storage, asOf: AS_OF });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });
});

describe('the preview changes nothing', () => {
  it('sends the database reads only, and leaves records, indexes and files as they were', async () => {
    await seed();
    const put = vi.spyOn(storage, 'put');
    const before = await contents();

    const writes = await writesSeenByServer(() => previewReconciliation({ storage, asOf: AS_OF }));

    expect(writes).toEqual([]);
    expect(await contents()).toBe(before);
    expect(put).not.toHaveBeenCalled();
  });

  it('the check above does notice a write', async () => {
    const writes = await writesSeenByServer(() =>
      SourceDocumentModel.collection.updateOne({}, { $set: { notes: 'x' } }),
    );
    expect(writes).toHaveLength(1);
  });
});

describe('the command line', () => {
  const API = fileURLToPath(new URL('../../../', import.meta.url));
  const run = async (args: string[], env: Record<string, string>) => {
    const base = Object.fromEntries(
      ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP'].flatMap((name) =>
        process.env[name] ? [[name, process.env[name]!]] : [],
      ),
    );
    try {
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        ['--import', 'tsx', 'src/scripts/reconcile-preview.ts', ...args],
        { cwd: API, env: { ...base, ...env }, maxBuffer: 10_000_000 },
      );
      return { code: 0, stdout, stderr };
    } catch (error) {
      return error as { code: number; stdout: string; stderr: string };
    }
  };
  const uriFor = (database: string) => {
    const url = new URL(inject('mongoUri'));
    url.pathname = `/${database}`;
    return url.toString();
  };

  it('creates no collection or index, even in an empty database', async () => {
    const database = `msf_preview_empty_${process.pid}`;
    const empty = mongoose.connection.useDb(database);
    const result = await run(['--no-files'], { RECONCILE_MONGODB_URI: uriFor(database) });
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      mode: 'preview',
      totals: { sourceDocuments: 0, ratePackages: 0 },
    });
    expect(await empty.db!.listCollections().toArray()).toEqual([]);
  }, 60_000);

  it('reports without writing to the database or the storage folder', async () => {
    await seed();
    const folder = join(tmpdir(), `msf-preview-absent-${process.pid}`);
    const before = await contents();
    let result!: Awaited<ReturnType<typeof run>>;
    const writes = await writesSeenByServer(async () => {
      result = await run(['--storage-dir', folder, '--as-of', AS_OF.toISOString()], {
        RECONCILE_MONGODB_URI: uriFor(mongoose.connection.name),
      });
    });
    expect(result.stderr).toBe('');
    expect(writes).toEqual([]);
    expect(await contents()).toBe(before);
    expect(existsSync(folder)).toBe(false);
    const report = JSON.parse(result.stdout);
    expect(report.sourceDocuments.fileMissing.count).toBe(13);
    for (const secret of PRIVATE) expect(result.stdout).not.toContain(secret);
  }, 60_000);

  it('uses only the database named for it, and prints no connection string on failure', async () => {
    const ignored = await run(['--no-files'], { MONGODB_URI: uriFor(mongoose.connection.name) });
    expect(ignored.code).toBe(1);
    expect(ignored.stderr).toContain('RECONCILE_MONGODB_URI is not set');
    const bad = await run(['--no-files'], {
      RECONCILE_MONGODB_URI: 'mongodb://someone:PRIVATE-SUPPLIER@@bad uri',
    });
    expect(bad.code).toBe(1);
    expect(bad.stderr).not.toContain('PRIVATE-SUPPLIER');
    const unchosen = await run([], { RECONCILE_MONGODB_URI: uriFor(mongoose.connection.name) });
    expect(unchosen.stderr).toContain('Choose exactly one');
    const apply = await run(['--no-files', '--apply'], {});
    expect(apply.stderr).toContain('Unknown option');
  }, 120_000);
});
