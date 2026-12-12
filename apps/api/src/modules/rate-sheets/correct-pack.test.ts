/** Correcting a published pack through an editable copy. Synthetic data only. */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  makeSheetApp,
  seedSheetHotels,
  seedSupplier,
  seedUser,
  signInAs,
  uploadAndExtract,
} from '../../test/helpers.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { HotelRateModel, RatePackageModel } from './rate-sheet.model.js';

async function setup() {
  const t = makeSheetApp();
  const jar = await signInAs(t.app, await seedUser({ role: 'ops' }));
  const supplierId = (await seedSupplier()).id;
  await seedSheetHotels();
  await uploadAndExtract(t.app, jar, supplierId);
  const pack = (await RatePackageModel.findOne())!;
  const correct = () =>
    request(t.app)
      .post(`/api/v1/admin/rate-packages/${pack.id}/correction`)
      .set('Cookie', jar.header());
  return { pack, correct };
}

describe('correcting a published pack', () => {
  it('opens one editable copy and leaves the published pack as it was', async () => {
    const { pack, correct } = await setup();
    await RatePackageModel.updateOne({ _id: pack._id }, { status: 'published' });
    const rows = await HotelRateModel.countDocuments({ packageId: pack._id });

    const packs = await RatePackageModel.countDocuments();

    const first = await correct();
    const second = await correct();

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ status: 'needs_review', supersedesId: pack.id });
    expect(first.body.rates).toHaveLength(rows);
    expect(second.body.id).toBe(first.body.id);
    expect(await RatePackageModel.countDocuments()).toBe(packs + 1);
    expect(await HotelRateModel.countDocuments({ packageId: pack._id })).toBe(rows);
    expect((await RatePackageModel.findById(pack._id))?.status).toBe('published');
    expect(await AuditEventModel.countDocuments({ action: 'ratePackage.correct' })).toBe(1);
  });

  it('refuses a pack that is not published', async () => {
    const { correct } = await setup();

    const res = await correct();

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_correctable');
  });

  it('is for admin and ops only', async () => {
    const { pack } = await setup();
    await RatePackageModel.updateOne({ _id: pack._id }, { status: 'published' });
    const { app } = makeSheetApp();
    const path = `/api/v1/admin/rate-packages/${pack.id}/correction`;

    expect((await request(app).post(path)).status).toBe(401);
    for (const role of ['sales', 'finance'] as const) {
      const jar = await signInAs(app, await seedUser({ role, email: `${role}@example.com` }));
      expect((await request(app).post(path).set('Cookie', jar.header())).status).toBe(403);
    }
    expect(await RatePackageModel.countDocuments({ supersedesId: pack._id })).toBe(0);
  });
});
