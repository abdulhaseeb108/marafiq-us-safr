/** Deleting an uploaded sheet. Synthetic data only. */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  FILE_A,
  makeSheetApp,
  seedSheetHotels,
  seedSupplier,
  seedUser,
  signInAs,
  uploadAndExtract,
  uploadSheet,
} from '../../test/helpers.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { CalculationModel } from '../pricing/calculation.model.js';
import {
  HotelRateModel,
  RatePackageModel,
  SourceDocumentModel,
  VisaRateModel,
} from './rate-sheet.model.js';

const DOCS = '/api/v1/admin/source-documents';

async function setup() {
  const t = makeSheetApp();
  const jar = await signInAs(t.app, await seedUser({ role: 'ops' }));
  const supplierId = (await seedSupplier()).id;
  await seedSheetHotels();
  const remove = (id: string) => request(t.app).delete(`${DOCS}/${id}`).set('Cookie', jar.header());
  return { ...t, jar, supplierId, remove };
}

const counts = async () => [
  await SourceDocumentModel.countDocuments(),
  await RatePackageModel.countDocuments(),
  await HotelRateModel.countDocuments(),
  await VisaRateModel.countDocuments(),
];

describe('deleting a sheet', () => {
  it('removes the sheet, its drafts and its file, and records who did it', async () => {
    const t = await setup();
    const doc = await uploadAndExtract(t.app, t.jar, t.supplierId);
    const { fileKey } = (await SourceDocumentModel.findById(doc.id).lean())!;

    const res = await t.remove(doc.id);

    expect(res.status).toBe(204);
    expect(await counts()).toEqual([0, 0, 0, 0]);
    await expect(t.storage.get(fileKey)).rejects.toThrow();
    const audit = await AuditEventModel.findOne({ action: 'sourceDocument.delete' }).lean();
    expect(audit?.before).toMatchObject({ fileName: FILE_A });
    expect(await AuditEventModel.countDocuments({ action: 'sourceDocument.upload' })).toBe(1);

    // The same file can be uploaded again.
    const again = await uploadSheet(t.app, t.jar, { supplierId: t.supplierId });
    expect(again.status).toBe(201);
  });

  it.each(['published', 'superseded'])('keeps a sheet with a %s pack', async (status) => {
    const t = await setup();
    const doc = await uploadAndExtract(t.app, t.jar, t.supplierId);
    await RatePackageModel.updateOne({ sourceDocumentId: doc.id }, { status });
    const before = await counts();

    const res = await t.remove(doc.id);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('document_has_published_rates');
    expect(await counts()).toEqual(before);
  });

  it('keeps an infected sheet and one that is being read', async () => {
    const t = await setup();
    const id = (await uploadSheet(t.app, t.jar, { supplierId: t.supplierId })).body.id as string;
    await SourceDocumentModel.updateOne(
      { _id: id },
      { extractionStatus: 'extracting', extractionStartedAt: new Date() },
    );
    expect((await t.remove(id)).body.error.code).toBe('extraction_in_progress');

    await SourceDocumentModel.updateOne(
      { _id: id },
      { extractionStatus: 'uploaded', malwareScanStatus: 'infected' },
    );
    expect((await t.remove(id)).body.error.code).toBe('cannot_delete_infected');
    expect(await SourceDocumentModel.countDocuments()).toBe(1);
  });

  it('lets only an admin delete a published sheet, and never one a customer estimate used', async () => {
    const t = await setup();
    const doc = await uploadAndExtract(t.app, t.jar, t.supplierId);
    const pack = await RatePackageModel.findOne({ sourceDocumentId: doc.id });
    await RatePackageModel.updateOne({ _id: pack!._id }, { status: 'published' });
    const admin = await signInAs(t.app, await seedUser({ role: 'admin' }));
    const withPublished = (jar: typeof admin) =>
      request(t.app).delete(`${DOCS}/${doc.id}?includePublished=true`).set('Cookie', jar.header());
    const before = await counts();

    expect((await withPublished(t.jar)).status).toBe(403);
    await CalculationModel.collection.insertOne({
      rateVersionSnapshot: [{ packageId: pack!.id as string }],
    });
    expect((await withPublished(admin)).body.error.code).toBe('used_in_estimates');
    expect(await counts()).toEqual(before);

    await CalculationModel.collection.deleteMany({});
    expect((await withPublished(admin)).status).toBe(204);
    expect(await counts()).toEqual([0, 0, 0, 0]);
  });

  it('answers 404 for a sheet that is not there', async () => {
    const t = await setup();

    expect((await t.remove('000000000000000000000000')).status).toBe(404);
  });
});
