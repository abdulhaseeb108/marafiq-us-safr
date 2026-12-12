/** Deleting a hotel. Synthetic data only. */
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
import { HotelRateModel, RatePackageModel } from '../rate-sheets/rate-sheet.model.js';

const HOTELS = '/api/v1/admin/hotels';

async function setup() {
  const t = makeSheetApp();
  const admin = await signInAs(t.app, await seedUser({ role: 'admin' }));
  const supplierId = (await seedSupplier()).id;
  await seedSheetHotels();
  await uploadAndExtract(t.app, admin, supplierId);
  const [live, draft] = await RatePackageModel.find().sort({ _id: 1 });
  await RatePackageModel.updateOne({ _id: live!._id }, { status: 'published' });
  const row = await HotelRateModel.findOne({ packageId: live!._id, hotelId: { $ne: null } });
  const hotelId = String(row!.hotelId);
  // The same hotel on a draft, whether or not the fixture put it there.
  await HotelRateModel.updateOne({ packageId: draft!._id }, { hotelId });
  const as = (jar: typeof admin) => ({
    remove: () => request(t.app).delete(`${HOTELS}/${hotelId}`).set('Cookie', jar.header()),
    list: async () =>
      (
        await request(t.app)
          .get(`${HOTELS}?limit=200&includeInactive=true`)
          .set('Cookie', jar.header())
      ).body.items as { id: string; canonicalName: string; city: string }[],
  });
  return { ...t, admin, as, hotelId, live: live!, draft: draft! };
}

describe('deleting a hotel', () => {
  it('hides it, frees its name, keeps published rows and unlinks draft rows', async () => {
    const t = await setup();
    const hotel = (await t.as(t.admin).list()).find((h) => h.id === t.hotelId)!;
    const revision = (await RatePackageModel.findById(t.draft._id))!.revision ?? 0;

    expect((await t.as(t.admin).remove()).status).toBe(204);

    expect((await t.as(t.admin).list()).map((h) => h.id)).not.toContain(t.hotelId);
    expect(await HotelRateModel.exists({ packageId: t.live._id, hotelId: t.hotelId })).toBeTruthy();
    expect(await HotelRateModel.exists({ packageId: t.draft._id, hotelId: t.hotelId })).toBeNull();
    expect((await RatePackageModel.findById(t.draft._id))!.revision).toBeGreaterThan(revision);
    expect(await AuditEventModel.countDocuments({ action: 'hotel.delete' })).toBe(1);
    expect((await t.as(t.admin).remove()).status).toBe(404);
    const again = await request(t.app)
      .post(HOTELS)
      .set('Cookie', t.admin.header())
      .send({ city: hotel.city, canonicalName: hotel.canonicalName });
    expect(again.status).toBe(201);
  });

  it('is refused to anyone but an admin', async () => {
    const t = await setup();
    const ops = await signInAs(t.app, await seedUser({ role: 'ops' }));

    expect((await t.as(ops).remove()).status).toBe(403);
  });
});
