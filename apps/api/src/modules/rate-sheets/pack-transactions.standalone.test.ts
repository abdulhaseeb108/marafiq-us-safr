/**
 * Without transactions the protections cannot be given, so pack changes are refused. Runs
 * only against a standalone server:
 *
 *   npm run test:standalone -w @marafiq/api
 *
 * In an ordinary test run they are skipped.
 * Synthetic records; stand-in scanner and AI.
 */
import mongoose from 'mongoose';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  fakePdf,
  makeSheetApp,
  seedHotel,
  seedSheetScenario,
  seedSupplier,
  seedUser,
  signInAs,
  uploadSheet,
  type CookieJar,
} from '../../test/helpers.js';
import { asReviewed } from '../../test/reviewed.js';
import { markDocumentInfected } from '../source-documents/scan-gate.js';
import { RatePackageModel, SourceDocumentModel } from './rate-sheet.model.js';

const standalone = process.env.MONGODB_TEST_STANDALONE === '1';
// Skipped tests count as a pass, so the command made for these must never skip them.
// npm sets this name, whatever the test settings say.
if (process.env.npm_lifecycle_event === 'test:standalone' && !standalone) {
  throw new Error('test:standalone is running with standalone mode off');
}

describe.runIf(standalone)('on a database without transactions', () => {
  let sheets: ReturnType<typeof makeSheetApp>;
  let jar: CookieJar;
  let supplierId: string;
  let ids: Awaited<ReturnType<typeof seedSheetScenario>>;
  let keptHotel: string;
  let duplicateHotel: string;

  beforeEach(async () => {
    sheets = makeSheetApp();
    jar = await signInAs(sheets.app, await seedUser({ role: 'ops' }));
    supplierId = (await seedSupplier({ name: 'Example Test Supplier' })).id;
    keptHotel = (await seedHotel({ canonicalName: 'Synthetic Kept Hotel' })).id;
    duplicateHotel = (await seedHotel({ canonicalName: 'Synthetic Duplicate Hotel' })).id;
    ids = await seedSheetScenario(sheets.storage, { supplierId, hotelId: keptHotel });
  });

  // A change is sent complete, with the revision a reader would have: it must be refused for
  // the missing transactions, not for being incomplete.
  const send = async (method: 'get' | 'post' | 'patch' | 'delete', url: string, body?: object) => {
    const full = `/api/v1/admin${url}`;
    const sent = method === 'get' ? { url: full, body } : await asReviewed(method, full, body);
    const started = request(sheets.app)[method](sent.url).set('Cookie', jar.header());
    return method === 'get' || method === 'delete' ? started : started.send(sent.body);
  };

  /** Everything a pack change could touch. */
  async function contents(): Promise<string> {
    const all = await Promise.all(
      ['ratePackages', 'hotelRates', 'visaRates', 'hotels'].map((name) =>
        mongoose.connection.db!.collection(name).find({}).sort({ _id: 1 }).toArray(),
      ),
    );
    return JSON.stringify(all);
  }

  const changes: [string, () => ReturnType<typeof send>][] = [
    [
      'publish',
      () =>
        send('post', `/rate-packages/${ids.reviewPackageId}/publish`, {
          acknowledgeWarnings: true,
        }),
    ],
    ['rollback', () => send('post', `/rate-packages/${ids.rollbackPackageId}/rollback`)],
    ['reject', () => send('post', `/rate-packages/${ids.reviewPackageId}/reject`, {})],
    [
      'a header edit',
      () => send('patch', `/rate-packages/${ids.reviewPackageId}`, { packName: 'Renamed' }),
    ],
    [
      'a row addition',
      () =>
        send('post', `/rate-packages/${ids.reviewPackageId}/hotel-rates`, {
          hotelId: duplicateHotel,
          pricingMode: 'on_request',
        }),
    ],
    ['a row edit', () => send('patch', `/hotel-rates/${ids.rateId}`, { flatNote: 'noted' })],
    ['a row deletion', () => send('delete', `/hotel-rates/${ids.rateId}`)],
    [
      'a hotel confirmation',
      () => send('post', `/hotel-rates/${ids.candidateRateId}/confirm-hotel`, { action: 'create' }),
    ],
    ['saving validation', () => send('post', `/rate-packages/${ids.reviewPackageId}/validate`)],
    [
      'typing a new pack',
      () =>
        send('post', `/source-documents/${ids.documentId}/rate-packages`, { packName: 'Typed' }),
    ],
    [
      'a hotel merge',
      () => send('post', `/hotels/${duplicateHotel}/merge`, { targetId: keptHotel }),
    ],
  ];

  it.each(changes)('refuses %s and changes nothing', async (_name, change) => {
    const before = await contents();
    const res = await change();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('transactions_required');
    expect(await contents()).toBe(before);
  });

  it('refuses AI reading before anything is sent to be read', async () => {
    sheets.extraction.queue.push(new Error('must never be asked'));
    const before = await contents();
    const res = await send('post', `/source-documents/${ids.documentId}/extract`);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('transactions_required');
    expect(sheets.extraction.calls).toHaveLength(0);
    expect(await contents()).toBe(before);
    expect((await SourceDocumentModel.findById(ids.documentId).lean())?.extractionStatus).toBe(
      'needs_review',
    );
  });

  it('control: still records an infection and flags the published packs', async () => {
    const published = (await RatePackageModel.findById(ids.rollbackPackageId).lean())!;
    const result = await markDocumentInfected(String(published.sourceDocumentId));
    expect(result.flaggedPackageIds).toEqual([ids.rollbackPackageId]);
  });

  it('control: uploads, viewing and ordinary hotel changes still work', async () => {
    const uploaded = await uploadSheet(sheets.app, jar, {
      supplierId,
      content: fakePdf('standalone upload'),
    });
    expect(uploaded.status).toBe(201);
    expect((await send('get', `/rate-packages/${ids.reviewPackageId}`)).status).toBe(200);
    const renamed = await send('patch', `/hotels/${keptHotel}`, { distanceNote: 'near' });
    expect(renamed.status).toBe(200);
  });
});
