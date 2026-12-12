/**
 * Everywhere a confirmed infection can be on record for a document. The verdict on the
 * document is authoritative, but two other records also prove it: a processing job that
 * reported the file infected (older uploads recorded it only there), and any other upload
 * of byte-identical content that is infected in either way.
 *
 * Read only. Nothing here changes a record (see markDocumentInfected in scan-gate.ts).
 */
import type mongoose from 'mongoose';
import { DocumentProcessingJobModel } from '../document-intelligence/document-processing.model.js';
import { SourceDocumentModel } from '../rate-sheets/rate-sheet.model.js';

export type InfectionBasis = 'verdict' | 'processing_job' | 'identical_file';

/** A processing job that reported its file infected, in either of the places it says so. */
export const infectedJobFilter = () => ({
  $or: [{ status: 'infected' as const }, { malwareScanStatus: 'infected' as const }],
});

/**
 * The ids among these documents with an infection on record, by the same rules as
 * findKnownInfection. A fixed number of queries however many documents are asked about,
 * one at a time, so that it is also safe inside a transaction.
 */
export async function findInfectedDocumentIds(
  documentIds: readonly unknown[],
): Promise<Set<string>> {
  if (documentIds.length === 0) return new Set();
  const asked = await SourceDocumentModel.find({ _id: { $in: documentIds } })
    .select('_id sha256 malwareScanStatus')
    .lean();
  const hashes = asked.map((document) => document.sha256).filter(Boolean);
  const identical = hashes.length
    ? await SourceDocumentModel.find({ sha256: { $in: hashes } })
        .select('_id sha256 malwareScanStatus')
        .lean()
    : [];
  const everyone = [...asked, ...identical];
  const reported = await DocumentProcessingJobModel.find({
    sourceDocumentId: { $in: everyone.map((document) => document._id) },
    ...infectedJobFilter(),
  })
    .select('sourceDocumentId')
    .lean();
  const reportedIds = new Set(reported.map((job) => String(job.sourceDocumentId)));
  const isInfected = (document: (typeof everyone)[number]) =>
    document.malwareScanStatus === 'infected' || reportedIds.has(String(document._id));
  const infectedHashes = new Set(
    everyone
      .filter(isInfected)
      .map((document) => document.sha256)
      .filter(Boolean),
  );
  return new Set(
    asked
      .filter((document) => isInfected(document) || infectedHashes.has(document.sha256))
      .map((document) => String(document._id)),
  );
}

export async function findKnownInfection(document: {
  _id: mongoose.Types.ObjectId;
  sha256?: string | null;
  malwareScanStatus?: string | null;
}): Promise<InfectionBasis | null> {
  if (document.malwareScanStatus === 'infected') return 'verdict';
  const ownJob = await DocumentProcessingJobModel.exists({
    sourceDocumentId: document._id,
    ...infectedJobFilter(),
  });
  if (ownJob) return 'processing_job';
  // Without a hash the query would match every document, so none is looked up.
  if (!document.sha256) return null;
  const twins = await SourceDocumentModel.find({
    sha256: document.sha256,
    _id: { $ne: document._id },
  })
    .select('_id malwareScanStatus')
    .lean();
  if (twins.length === 0) return null;
  if (twins.some((twin) => twin.malwareScanStatus === 'infected')) return 'identical_file';
  const job = await DocumentProcessingJobModel.exists({
    sourceDocumentId: { $in: twins.map((twin) => twin._id) },
    ...infectedJobFilter(),
  });
  return job ? 'identical_file' : null;
}
