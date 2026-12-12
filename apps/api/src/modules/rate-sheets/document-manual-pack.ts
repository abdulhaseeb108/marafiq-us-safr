/** A pack typed by hand. */
import { type RatePackageDetail } from '@marafiq/shared';
import { HttpError } from '../../lib/http-error.js';
import { normalizeName } from '../../lib/names.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { withRateMutation } from './pack-mutation.js';
import { getPackageDetail, revalidate, syncDocumentStatus } from './packages.service.js';
import { RatePackageModel, VisaRateModel, type SourceDocumentDoc } from './rate-sheet.model.js';
import { findDocumentOr404 } from './document-files.js';

/** "Ramadan Pack 01", "ramadan  pack 01." and "RAMADAN PACK-01" are one name. */
function comparablePackName(name: string): string {
  return normalizeName(name.replace(/[^\p{L}\p{N}]+/gu, ' '));
}

/** An empty pack to type a sheet into, when automatic reading is not possible. */
export async function createBlankPackage(
  documentId: string,
  packName: string,
  actor: Actor,
): Promise<RatePackageDetail> {
  const found = await findDocumentOr404(documentId);
  const packId = await withRateMutation({ supplierId: found.supplierId }, () =>
    insertBlankPackage(found, packName, actor),
  );
  return getPackageDetail(packId);
}

/** The body of createBlankPackage, run inside its rate change. */
async function insertBlankPackage(
  doc: SourceDocumentDoc,
  packName: string,
  actor: Actor,
): Promise<string> {
  // Pressing "Enter by hand" twice must not leave two copies of one pack.
  const open = await RatePackageModel.find({
    sourceDocumentId: doc._id,
    status: { $ne: 'rejected' },
  }).select('packName');
  const same = open.find(
    (other) => comparablePackName(other.packName) === comparablePackName(packName),
  );
  if (same) {
    throw new HttpError(
      409,
      'pack_name_taken',
      `This sheet already has a pack called "${same.packName}". Open that one, or use the name printed on the other pack.`,
      { existingId: same.id as string, existingPackName: same.packName },
    );
  }

  const pack = await RatePackageModel.create({
    supplierId: doc.supplierId,
    sourceDocumentId: doc._id,
    packName,
    currency: 'SAR',
    status: 'draft',
    version: 1,
  });
  await VisaRateModel.create({ packageId: pack._id });
  await revalidate(pack);
  await syncDocumentStatus(doc._id);
  await recordAudit({
    actor,
    action: 'ratePackage.create',
    entityType: 'ratePackage',
    entityId: pack.id as string,
    after: { packName, sourceDocumentId: doc.id as string, enteredByHand: true },
    ip: actor.ip,
  });
  return pack.id as string;
}
