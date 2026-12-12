/**
 * What is left on a sheet after each way a reading can end. The AI reader and the malware
 * scanner are stand-ins, and every supplier, hotel and price here is invented.
 */
import type { SourceDocumentView } from '@marafiq/shared';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExtractionFormatError } from '../../adapters/extraction/extraction.js';
import { MemoryStorage } from '../../adapters/storage/storage.js';
import { createApp } from '../../app.js';
import {
  StandInScanner,
  fakePdf,
  seedSupplier,
  signInWithRole,
  testConfig,
  uploadSheet,
} from '../../test/helpers.js';
import { HotelRateModel, RatePackageModel } from './rate-sheet.model.js';

const INVENTED = {
  packs: [
    {
      supplierName: 'Fabricated Test Travel',
      packName: 'Invented Pack',
      nightFrom: '2031-02-06',
      nightTo: '2031-02-26',
      issueDate: '2030-11-30',
      currency: 'SAR',
      visa: {
        directPerPerson: 500,
        indirectByGroupSize: { 1: 700, 2: 650, 3: 600, 4: 580 },
        infant: 300,
      },
      hotels: [
        {
          city: 'makkah',
          name: 'Invented Test Hotel',
          pricingMode: 'derived_per_person',
          room: 600,
          perPerson: { quint: 120, quad: 150, triple: 200, double: 300 },
          confidence: 0.9,
        },
      ],
    },
  ],
};

type Answer = () => unknown;
const good: Answer = () => INVENTED;

async function setUp() {
  const calls = { count: 0 };
  let answer: Answer = good;
  const scanner = new StandInScanner();
  const app = createApp({
    config: testConfig(),
    deps: {
      storage: new MemoryStorage(),
      scanner,
      inlineJobs: true,
      extraction: {
        model: 'stand-in-model',
        extract: async () => {
          calls.count += 1;
          return answer();
        },
      },
    },
  });
  const { jar } = await signInWithRole(app, 'ops');
  const supplier = await seedSupplier({ name: 'Fabricated Test Travel' });
  const uploaded = await uploadSheet(app, jar, {
    supplierId: supplier.id,
    fileName: 'made-up.pdf',
    content: fakePdf('reading-outcomes'),
  });
  const id = uploaded.body.id as string;

  return {
    calls,
    scanner,
    answerWith: (next: Answer) => (answer = next),
    async read(): Promise<SourceDocumentView> {
      await request(app)
        .post(`/api/v1/admin/source-documents/${id}/extract`)
        .set('Cookie', jar.header());
      const res = await request(app)
        .get(`/api/v1/admin/source-documents/${id}`)
        .set('Cookie', jar.header());
      return res.body as SourceDocumentView;
    },
  };
}

afterEach(() => vi.restoreAllMocks());

describe('how a reading ends', () => {
  it('saves a draft awaiting review after a good answer', async () => {
    const sheet = await (await setUp()).read();
    expect(sheet.extractionStatus).toBe('needs_review');
    expect(sheet.extractionErrorCode).toBeNull();
    expect(sheet.packages.map((p) => p.packName)).toEqual(['Invented Pack']);
  });

  it.each([
    [
      'not JSON',
      () => {
        throw new ExtractionFormatError('The answer contained no JSON object');
      },
    ],
    ['the wrong shape', () => ({ packs: 'none' })],
  ])('tries twice, then reports an answer that is %s', async (_what, bad: Answer) => {
    const t = await setUp();
    t.answerWith(bad);
    const sheet = await t.read();
    expect(t.calls.count).toBe(2);
    expect(sheet.extractionStatus).toBe('needs_review');
    expect(sheet.extractionErrorCode).toBe('read_failed');
    expect(sheet.packages).toHaveLength(0);
  });

  it('keeps nothing half-saved, and keeps the earlier draft, if saving fails', async () => {
    const t = await setUp();
    const before = await t.read();
    const rowsBefore = await HotelRateModel.countDocuments();

    vi.spyOn(HotelRateModel, 'insertMany').mockRejectedValueOnce(new Error('simulated'));
    const after = await t.read();

    expect(after.extractionErrorCode).toBe('read_failed');
    expect(after.packages.map((p) => [p.id, p.status])).toEqual(
      before.packages.map((p) => [p.id, p.status]),
    );
    expect(await RatePackageModel.countDocuments()).toBe(1);
    expect(await HotelRateModel.countDocuments()).toBe(rowsBefore);
  });

  it('keeps the earlier draft when a later reading fails, then a retry clears the failure', async () => {
    const t = await setUp();
    const first = await t.read();

    t.answerWith(() => {
      throw new Error('stand-in failure');
    });
    const broken = await t.read();
    expect(broken.extractionErrorCode).toBe('read_failed');
    expect(broken.packages.map((p) => p.id)).toEqual(first.packages.map((p) => p.id));

    t.answerWith(good);
    const retried = await t.read();
    expect(retried.extractionError).toBeNull();
    expect(retried.packages).toHaveLength(1);
    expect(retried.packages[0]?.id).not.toBe(first.packages[0]?.id);
    // The replaced draft is kept on record, only no longer listed.
    expect(await RatePackageModel.countDocuments({ status: 'rejected' })).toBe(1);
  });
});

describe('a file the scanner reports infected', () => {
  it('is marked on the sheet, and is not sent to be read', async () => {
    const t = await setUp();
    t.scanner.verdict = { status: 'infected' };
    // The stand-in engine changes, so that any earlier clean verdict is checked again.
    t.scanner.engine = { ...t.scanner.engine!, signatureVersion: 101 };
    const sheet = await t.read();

    expect(sheet.infected).toBe(true);
    expect(sheet.packages).toHaveLength(0);
    expect(t.calls.count).toBe(0);
  });

  it('is not marked when the scan is clean', async () => {
    expect((await (await setUp()).read()).infected).toBe(false);
  });
});
