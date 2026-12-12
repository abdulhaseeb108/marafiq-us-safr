/**
 * The ordinary life of a rate pack: review, publish, replace, roll back, reject. Written
 * from the application's behaviour with synthetic data only. Every test here describes
 * behaviour that must be the same before and after the concurrency protection.
 */
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DOCS,
  PACKS,
  RATES,
  auditCount,
  raceApp,
  stored,
  type RaceApp,
} from '../../test/pack-race.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { HotelRateModel, RatePackageModel, SourceDocumentModel } from './rate-sheet.model.js';

let t: RaceApp;
beforeEach(async () => {
  t = await raceApp();
});

const packOf = async (id: string) => (await RatePackageModel.findById(id).lean())!;
const documentOf = async (id: string) => (await SourceDocumentModel.findById(id).lean())!;

describe('publishing', () => {
  it('makes a reviewed pack live, with who, when and an audit entry', async () => {
    const { packs, documentId } = await t.drafts('publish');
    const res = await t.publish(packs[0]!.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'published',
      version: 1,
      publishedByName: 'Test ops',
    });
    expect(res.body.publishedAt).toBeTruthy();
    expect((await documentOf(documentId)).extractionStatus).toBe('published');
    const event = await AuditEventModel.findOne({ action: 'ratePackage.publish' }).lean();
    expect(event?.before).toMatchObject({ status: 'needs_review' });
    expect(event?.after).toMatchObject({ status: 'published', version: 1 });
  });

  it('is refused while the pack has a blocking problem, which is saved for staff', async () => {
    const { packs } = await t.drafts('blocked');
    const id = packs[0]!.id;
    expect((await t.patch(`${PACKS}/${id}`, { nightFrom: null, nightTo: null })).status).toBe(200);
    const res = await t.publish(id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('blocking_errors');
    expect((await packOf(id)).status).toBe('needs_review');
    expect((await t.detail(id)).validation.blocking.map((i) => i.code)).toContain('missing_dates');
    expect(await auditCount('ratePackage.publish')).toBe(0);
  });

  it('saves a problem found only at the moment of publishing', async () => {
    const { packs } = await t.drafts('late problem');
    await t.sameNights(packs[1]!.id, packs[0]!);
    expect((await t.publish(packs[0]!.id)).status).toBe(200);
    // Nothing has revalidated the second pack since the first went live.
    expect((await t.publish(packs[1]!.id)).body.error.code).toBe('blocking_errors');
    expect((await t.detail(packs[1]!.id)).validation.blocking.map((i) => i.code)).toContain(
      'overlaps_published',
    );
  });

  it('needs warnings to be acknowledged', async () => {
    const { packs } = await t.drafts('warned');
    const id = packs[0]!.id;
    await t.patch(`${PACKS}/${id}`, { issueDate: null });
    const refused = await t.publish(id, { acknowledgeWarnings: false });
    expect(refused.body.error.code).toBe('warnings_not_acknowledged');
    expect((await packOf(id)).status).toBe('needs_review');
    expect((await t.publish(id)).status).toBe(200);
  });

  it('refuses a pack that is already published or rejected', async () => {
    const { packs } = await t.drafts('finished');
    await t.publish(packs[0]!.id);
    await t.reject(packs[1]!.id);
    for (const pack of packs.slice(0, 2)) {
      expect((await t.publish(pack.id)).body.error.code).toBe('not_publishable');
    }
    expect(await auditCount('ratePackage.publish')).toBe(1);
  });

  it('replaces the pack it names, which becomes superseded', async () => {
    const { old, next } = await t.replacement();
    expect(await packOf(old.id)).toMatchObject({ status: 'superseded' });
    expect(await packOf(next.id)).toMatchObject({ status: 'published', version: 2 });
    expect(await auditCount('ratePackage.supersede')).toBe(1);
  });

  it('only lets a pack name a published pack from the same supplier as its target', async () => {
    const { packs } = await t.drafts('targets');
    const res = await t.patch(`${PACKS}/${packs[0]!.id}`, { supersedesId: packs[1]!.id });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_replacement');
  });

  it('shows only published rates to the public', async () => {
    const { packs } = await t.drafts('public');
    const listed = async () =>
      (await request(t.app).get('/api/v1/public/hotels')).body.items?.length ??
      (await request(t.app).get('/api/v1/public/hotels')).body.length;
    expect(await listed()).toBe(0);
    await t.publish(packs[0]!.id);
    expect(await listed()).toBeGreaterThan(0);
  });
});

describe('rollback', () => {
  it('restores the replaced pack as a new published version with its rows', async () => {
    const { old, next, first } = await t.replacement();
    const before = await stored(old.id);
    const res = await t.rollback(next.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'published', version: 3, supersedesId: next.id });
    expect(await stored(res.body.id)).toEqual({ ...before, status: 'published' });
    expect((await packOf(next.id)).status).toBe('superseded');
    expect((await packOf(old.id)).status).toBe('superseded');
    expect((await documentOf(first.documentId)).extractionStatus).toBe('published');
    expect(await auditCount('ratePackage.rollback')).toBe(1);
  });

  it('can itself be rolled back', async () => {
    const { next } = await t.replacement();
    const restored = await t.rollback(next.id);
    const again = await t.rollback(restored.body.id);
    expect(again.status).toBe(200);
    expect(again.body.version).toBe(4);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
  });

  it('is refused for a pack that replaced nothing, or is no longer published', async () => {
    const { packs } = await t.drafts('nothing');
    await t.publish(packs[0]!.id);
    expect((await t.rollback(packs[0]!.id)).body.error.code).toBe('nothing_to_roll_back');
    expect((await t.rollback(packs[1]!.id)).body.error.code).toBe('nothing_to_roll_back');
  });

  it('is refused when another live pack now covers the earlier nights', async () => {
    const { old, next } = await t.replacement();
    // The replacement moves away, and something else takes the old nights.
    const other = (await t.drafts('takes the nights')).packs[0]!;
    // It was read while the replacement was live on the same nights, so it was marked as
    // updating it. Here it is to be a pack of its own.
    const marked = await RatePackageModel.findById(other.id).lean();
    expect(String(marked?.supersedesId)).toBe(next.id);
    expect((await t.patch(`${PACKS}/${other.id}`, { supersedesId: null })).status).toBe(200);
    await RatePackageModel.updateOne(
      { _id: next.id },
      { $set: { nightFrom: '2031-01-01', nightTo: '2031-01-05' } },
    );
    await t.sameNights(other.id, old);
    expect((await t.publish(other.id)).status).toBe(200);
    const res = await t.rollback(next.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('rollback_overlaps');
    expect((await packOf(next.id)).status).toBe('published');
    expect(await auditCount('ratePackage.rollback')).toBe(0);
  });
});

describe('review edits and rejection', () => {
  it.each([
    ['published', 'publish'],
    ['rejected', 'reject'],
  ] as const)('leaves a %s pack alone', async (_status, how) => {
    const { packs } = await t.drafts(how);
    const pack = packs[0]!;
    expect((await t[how](pack.id)).status).toBe(200);
    const before = await stored(pack.id);
    const attempts = [
      await t.patch(`${PACKS}/${pack.id}`, { packName: 'Changed' }),
      await t.patch(`${RATES}/${pack.rates[0]!.id}`, { flatNote: 'changed' }),
      await t.del(`${RATES}/${pack.rates[0]!.id}`),
    ];
    for (const res of attempts) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('not_editable');
    }
    expect((await t.reject(pack.id)).body.error.code).toBe('not_rejectable');
    expect(await stored(pack.id)).toEqual(before);
  });

  it('records a rejection with its reason', async () => {
    const { packs } = await t.drafts('reason');
    expect((await t.reject(packs[0]!.id, { reason: 'wrong sheet' })).status).toBe(200);
    const event = await AuditEventModel.findOne({ action: 'ratePackage.reject' }).lean();
    expect(event?.after).toMatchObject({ status: 'rejected', reason: 'wrong sheet' });
  });

  it('saves header, visa and row edits, each with an audit entry', async () => {
    const { packs } = await t.drafts('edits');
    const pack = packs[0]!;
    await t.patch(`${PACKS}/${pack.id}`, {
      packName: 'Corrected Name',
      visa: { directPerPersonMinor: 45_600 },
    });
    await t.patch(`${RATES}/${pack.rates[0]!.id}`, { flatNote: 'checked' });
    await t.del(`${RATES}/${pack.rates[1]!.id}`);
    const now = await stored(pack.id);
    expect(now).toMatchObject({ packName: 'Corrected Name', visaDirect: 45_600 });
    expect(now.rows).toHaveLength(pack.rates.length - 1);
    expect(now.rows.filter((row) => row.endsWith('|checked'))).toHaveLength(1);
    for (const action of ['ratePackage.update', 'hotelRate.update', 'hotelRate.delete']) {
      expect(await auditCount(action)).toBe(1);
    }
  });

  it('creates a hotel from an unknown row, or links it after a warning', async () => {
    const { packs } = await t.drafts('confirm');
    const unknown = (name: string) =>
      HotelRateModel.create({
        packageId: packs[0]!.id,
        printed: { city: 'makkah', name },
        pricingMode: 'on_request',
      });
    const first = await unknown('Brand New Synthetic Inn');
    const created = await t.post(`${RATES}/${first.id}/confirm-hotel`, { action: 'create' });
    expect(created.status).toBe(200);
    const hotel = await HotelModel.findOne({ canonicalName: 'Brand New Synthetic Inn' });
    expect(String((await HotelRateModel.findById(first.id).lean())?.hotelId)).toBe(hotel!.id);

    const second = await unknown('Zzz Completely Different');
    const target = await HotelModel.create({
      city: 'makkah',
      canonicalName: 'Another Synthetic Place',
      searchNames: ['another synthetic place'],
    });
    const map = (extra: object) =>
      t.post(`${RATES}/${second.id}/confirm-hotel`, {
        action: 'map',
        hotelId: target.id,
        ...extra,
      });
    expect((await map({})).body.error.code).toBe('weak_name_match');
    expect((await HotelRateModel.findById(second.id).lean())?.hotelId).toBeFalsy();
    expect((await map({ confirmWeakMatch: true })).status).toBe(200);
    expect((await HotelModel.findById(target.id).lean())?.aliases).toEqual([]);
  });

  it('refuses a second pack of the same name from one sheet', async () => {
    const documentId = await t.upload('typed');
    const make = (packName: string) => t.post(`${DOCS}/${documentId}/rate-packages`, { packName });
    expect((await make('Typed Pack')).status).toBe(201);
    const again = await make('typed  pack.');
    expect(again.body.error.code).toBe('pack_name_taken');
    expect((await documentOf(documentId)).extractionStatus).toBe('needs_review');
  });

  it('retires earlier drafts on a new reading, and refuses one after publishing', async () => {
    const { packs, documentId } = await t.drafts('reread');
    expect((await t.readWithAi(documentId)).status).toBe(202);
    for (const pack of packs) expect((await packOf(pack.id)).status).toBe('rejected');
    const fresh = await RatePackageModel.findOne({
      sourceDocumentId: documentId,
      status: 'needs_review',
    });
    expect((await t.publish(fresh!.id)).status).toBe(200);
    expect((await t.readWithAi(documentId)).body.error.code).toBe('already_published');
  });

  it('records a reading that fails and leaves the sheet ready to retry', async () => {
    const documentId = await t.upload('failing');
    t.extraction.queue.push(new Error('stand-in failure'));
    expect((await t.post(`${DOCS}/${documentId}/extract`)).status).toBe(202);
    const doc = await documentOf(documentId);
    expect(doc.extractionStatus).toBe('needs_review');
    expect(doc.extractionError).toBeTruthy();
    expect((await t.readWithAi(documentId)).status).toBe(202);
    expect((await documentOf(documentId)).extractionError ?? null).toBeNull();
  });
});
