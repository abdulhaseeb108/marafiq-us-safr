/**
 * Removing an uploaded sheet that never went live: its drafts, the text taken from it and the
 * stored file. A sheet whose prices are, or were, published is kept, because quotes, rollback
 * and the price history rest on it; only an admin may ask for it to go, and not once a customer
 * estimate or quote has used its prices. An infected one is kept, as the record of the infection.
 * The audit history is never touched.
 */
import mongoose from 'mongoose';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import { HttpError, notFound } from '../../lib/http-error.js';
import { errorName, log } from '../../lib/logger.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import { DocumentProcessingJobModel } from '../document-intelligence/document-processing.model.js';
import { CalculationModel } from '../pricing/calculation.model.js';
import { findKnownInfection } from '../source-documents/known-infection.js';
import { EXTRACTION_STALE_MS } from './documents.service.js';
import { withRateMutation } from './pack-mutation.js';
import {
  HotelRateModel,
  RatePackageModel,
  SourceDocumentModel,
  VisaRateModel,
} from './rate-sheet.model.js';

const refuse = (code: string, message: string) => new HttpError(409, code, message);

export async function deleteDocument(
  documentId: string,
  actor: Actor,
  storage: StorageAdapter,
  options: { includePublished?: boolean } = {},
): Promise<void> {
  if (options.includePublished && actor.role !== 'admin') {
    throw new HttpError(403, 'forbidden', 'Only an admin can delete a published sheet.');
  }
  const found = mongoose.isValidObjectId(documentId)
    ? await SourceDocumentModel.findById(documentId)
    : null;
  if (!found || found.intakePipeline === 'document-intelligence') throw notFound('Document');
  if (await findKnownInfection(found)) {
    throw refuse(
      'cannot_delete_infected',
      'This file failed the malware scan. It is kept as the record of that.',
    );
  }

  await withRateMutation({ supplierId: found.supplierId }, async () => {
    const doc = await SourceDocumentModel.findById(found._id);
    if (!doc) throw notFound('Document');
    const startedAt = doc.extractionStartedAt?.getTime() ?? 0;
    if (doc.extractionStatus === 'extracting' && Date.now() - startedAt < EXTRACTION_STALE_MS) {
      throw refuse('extraction_in_progress', 'This sheet is being read right now.');
    }
    const packs = await RatePackageModel.find({ sourceDocumentId: doc._id })
      .select('packName status')
      .lean();
    const packIds = packs.map((pack) => pack._id);
    const live = packs.some((p) => p.status === 'published' || p.status === 'superseded');
    // A price kept from this sheet in another sheet's pack still points back to it.
    const keptElsewhere = {
      packageId: { $nin: packIds },
      'carried.sourceDocumentId': doc._id,
    } as never;
    if (
      (live && !options.includePublished) ||
      (await HotelRateModel.exists(keptElsewhere)) ||
      (await VisaRateModel.exists(keptElsewhere))
    ) {
      throw refuse(
        'document_has_published_rates',
        'Prices from this sheet are or were published, so it is kept.',
      );
    }

    // A saved estimate (which a quote is built from) names the packs it was priced with.
    const priced = { 'rateVersionSnapshot.packageId': { $in: packs.map((p) => String(p._id)) } };
    if (live && (await CalculationModel.exists(priced))) {
      throw refuse(
        'used_in_estimates',
        'A customer estimate or quote used these prices, so this sheet is kept.',
      );
    }

    const rows = await HotelRateModel.deleteMany({ packageId: { $in: packIds } });
    await VisaRateModel.deleteMany({ packageId: { $in: packIds } });
    await RatePackageModel.deleteMany({ _id: { $in: packIds } });
    await DocumentEvidenceModel.deleteMany({ sourceDocumentId: doc._id });
    await DocumentProcessingJobModel.deleteMany({ sourceDocumentId: doc._id });
    await SourceDocumentModel.deleteOne({ _id: doc._id });
    await recordAudit({
      actor,
      action: 'sourceDocument.delete',
      entityType: 'sourceDocument',
      entityId: doc.id as string,
      before: {
        supplierId: String(doc.supplierId),
        fileName: doc.fileName,
        sha256: doc.sha256,
        packs: packs.map((pack) => ({ packName: pack.packName, status: pack.status })),
        rows: rows.deletedCount,
      },
      ip: actor.ip,
    });
  });

  // Only after the records are gone for good. A file left behind is harmless and is logged.
  await storage.delete(found.fileKey).catch((error: unknown) => {
    log.warn('a deleted sheet left its file behind', { documentId, error: errorName(error) });
  });
}
