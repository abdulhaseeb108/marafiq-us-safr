/**
 * A sheet is sent to the AI reader only when staff ask, never by uploading it, and a
 * reading that cannot be saved or recorded is handled. Synthetic data only; the scanner
 * and the AI are stand-ins.
 */
import type { SourceDocumentView } from '@marafiq/shared';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryStorage } from '../../adapters/storage/storage.js';
import { createApp } from '../../app.js';
import { HttpError } from '../../lib/http-error.js';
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
import {
  EXTRACTION_FAILED_MESSAGE,
  READING_NOT_SAVED_MESSAGE,
  beginExtraction,
  completeExtraction,
} from './documents.service.js';
import { HotelRateModel, RatePackageModel, SourceDocumentModel } from './rate-sheet.model.js';

afterEach(() => vi.restoreAllMocks());

/** What a reader might answer for a made-up sheet with one hotel. */
const answer = () => ({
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
      hotels: [
        {
          city: 'makkah',
          name: 'Synthetic Test Inn',
          pricingMode: 'derived_per_person',
          room: 400,
          perPerson: { quad: 100 },
          confidence: 0.99,
        },
      ],
    },
  ],
});

async function setup(options: { scanner?: boolean; extraction?: boolean } = {}) {
  const storage = new MemoryStorage();
  const extraction = new FixtureExtraction();
  const scanner = new StandInScanner();
  const app = createApp({
    config: testConfig(),
    deps: {
      storage,
      inlineJobs: true,
      scanner: options.scanner === false ? undefined : scanner,
      extraction: options.extraction === false ? undefined : extraction,
    },
  });
  const jar = await signInAs(app, await seedUser({ role: 'ops' }));
  const supplierId = (await seedSupplier({ name: 'Example Test Supplier' })).id;
  const upload = (label: string) =>
    uploadSheet(app, jar, { supplierId, fileName: `${label}.pdf`, content: fakePdf(label) });
  /** What the "Send to AI and read" button does. */
  const read = (id: string) =>
    request(app).post(`/api/v1/admin/source-documents/${id}/extract`).set('Cookie', jar.header());
  return { app, jar, storage, extraction, scanner, upload, read };
}

const failureAudit = async () =>
  (await AuditEventModel.findOne({ action: 'sourceDocument.extract_failed' }).lean())?.after;

describe('sending a sheet to the AI reader', () => {
  it('does not happen on upload, even with a reader and a scanner ready', async () => {
    const t = await setup();
    t.extraction.queue.push(answer());

    const res = await t.upload('stored');

    expect(res.status).toBe(201);
    expect(res.body.extractionStatus).toBe('uploaded');
    expect(t.extraction.calls).toHaveLength(0);
    expect(await RatePackageModel.countDocuments()).toBe(0);
    expect(await AuditEventModel.countDocuments({ action: 'sourceDocument.extract' })).toBe(0);
  });

  it('happens when staff ask, prepares drafts and publishes nothing', async () => {
    const t = await setup();
    t.extraction.queue.push(answer());
    const id = (await t.upload('asked')).body.id as string;

    const res = await t.read(id);

    expect(res.status).toBe(202);
    const doc = res.body as SourceDocumentView;
    expect(doc.extractionStatus).toBe('needs_review');
    expect(doc.extractionError).toBeNull();
    expect(doc.packages.map((p) => p.status)).toEqual(['needs_review']);
    expect(await HotelRateModel.countDocuments()).toBe(1);
    expect(t.extraction.calls).toHaveLength(1);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(0);
    expect(await AuditEventModel.countDocuments({ action: 'sourceDocument.extract' })).toBe(1);
  });

  it.each([
    ['there is no scanner', { scanner: false }],
    ['there is no reader', { extraction: false }],
  ])('is refused when %s', async (_name, options) => {
    const t = await setup(options);
    const id = (await t.upload('refused')).body.id as string;

    const res = await t.read(id);

    expect(res.status).toBe(503);
    expect(t.extraction.calls).toHaveLength(0);
    expect(await RatePackageModel.countDocuments()).toBe(0);
  });

  it('is not started by an upload refused as a duplicate', async () => {
    const t = await setup();
    t.extraction.queue.push(answer());
    const id = (await t.upload('twice')).body.id as string;
    expect((await t.read(id)).status).toBe(202);

    const again = await t.upload('twice');

    expect([again.status, again.body.error.code]).toEqual([409, 'duplicate_document']);
    expect(t.extraction.calls).toHaveLength(1);
  });

  it('never includes an infected file', async () => {
    const t = await setup();
    t.scanner.verdict = { status: 'infected' };
    const id = (await t.upload('infected')).body.id as string;

    await t.read(id);

    expect(t.extraction.calls).toHaveLength(0);
    expect(await RatePackageModel.countDocuments()).toBe(0);
    expect(await failureAudit()).toMatchObject({ failure: 'scan_infected' });
  });

  it('keeps the uploaded file when the reading fails', async () => {
    const t = await setup();
    t.extraction.queue.push(new Error('synthetic reader outage'));
    const id = (await t.upload('outage')).body.id as string;

    const res = await t.read(id);

    expect(res.body.extractionError).toBe(EXTRACTION_FAILED_MESSAGE);
    expect(await SourceDocumentModel.countDocuments()).toBe(1);
  });
});

describe('an answer that other rate changes keep out', () => {
  /** An upload that has not been read, with the next `times` saves refused as busy. */
  async function busy(times: number) {
    const t = await setup();
    const id = (await t.upload('busy')).body.id as string;
    const doc = await beginExtraction(id, t.extraction, t.scanner);
    let refused = 0;
    const real = mongoose.connection.transaction.bind(mongoose.connection);
    const extract = t.extraction.extract.bind(t.extraction);
    t.extraction.queue.push(answer());
    t.extraction.extract = async (input) => {
      const result = await extract(input);
      // From here on, the only transaction left is the one that saves the answer.
      vi.spyOn(mongoose.connection, 'transaction').mockImplementation(((
        ...args: Parameters<typeof real>
      ) => {
        if (refused >= times) return real(...args);
        refused += 1;
        return Promise.reject(new HttpError(503, 'rate_busy', 'synthetic: busy'));
      }) as typeof mongoose.connection.transaction);
      return result;
    };
    const run = () =>
      completeExtraction(doc, t.extraction, t.storage, { role: 'system' }, t.scanner, {
        saveRetryDelaysMs: [1, 1],
      });
    return { ...t, id, run, refused: () => refused };
  }

  it('is saved on a later try, without asking the reader again', async () => {
    const t = await busy(2);

    await t.run();

    expect(t.refused()).toBe(2);
    expect(t.extraction.calls).toHaveLength(1);
    expect(await RatePackageModel.countDocuments({ status: 'needs_review' })).toBe(1);
    expect(await HotelRateModel.countDocuments()).toBe(1);
    expect(await AuditEventModel.countDocuments({ action: 'sourceDocument.extract' })).toBe(1);
  });

  it('is given up after the last try, saying why and saving nothing', async () => {
    const t = await busy(3);

    await t.run();

    expect(t.refused()).toBe(3);
    expect(t.extraction.calls).toHaveLength(1);
    expect(await RatePackageModel.countDocuments()).toBe(0);
    const doc = await SourceDocumentModel.findById(t.id).lean();
    expect(doc?.extractionStatus).toBe('needs_review');
    expect(doc?.extractionError).toBe(READING_NOT_SAVED_MESSAGE);
    expect(await failureAudit()).toMatchObject({ failure: 'rate_busy' });
  });
});

describe('a result that cannot be recorded', () => {
  it('does not throw out of the background reading', async () => {
    const t = await setup();
    const id = (await t.upload('unrecorded')).body.id as string;
    const doc = await beginExtraction(id, t.extraction, t.scanner);
    t.extraction.queue.push(new Error('synthetic reader outage'));
    vi.spyOn(SourceDocumentModel, 'updateOne').mockImplementation((() => {
      throw new Error('synthetic database outage');
    }) as never);
    const audit = vi.spyOn(AuditEventModel, 'create').mockRejectedValue(new Error('synthetic'));

    await expect(
      completeExtraction(doc, t.extraction, t.storage, { role: 'system' }, t.scanner),
    ).resolves.toBeUndefined();
    expect(audit).toHaveBeenCalled();
  });
});
