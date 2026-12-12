/** Uploading, listing and serving the original sheets. */
import { createHash } from 'node:crypto';
import {
  RATE_SHEET_MIME_TYPES,
  type ExtractionStatus,
  type ListQuery,
  type Paged,
  type RateSheetMimeType,
  type SourceDocumentView,
} from '@marafiq/shared';
import mongoose from 'mongoose';
import { rateSheetKey, type StorageAdapter } from '../../adapters/storage/storage.js';
import { HttpError, notFound } from '../../lib/http-error.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { queueRateSheetText } from '../document-intelligence/rate-sheet-text.js';
import {
  findInfectedDocumentIds,
  findKnownInfection,
} from '../source-documents/known-infection.js';
import { SupplierModel } from '../suppliers/supplier.model.js';
import { UserModel } from '../users/user.model.js';
import { toSummary } from './packages.service.js';
import {
  RatePackageModel,
  SourceDocumentModel,
  type SourceDocumentDoc,
} from './rate-sheet.model.js';
import { extractionErrorCode } from './document-messages.js';

const id = (value: unknown): string => String(value);

const SIGNATURES: Record<RateSheetMimeType, number[]> = {
  'application/pdf': [0x25, 0x50, 0x44, 0x46], // %PDF
  'image/png': [0x89, 0x50, 0x4e, 0x47],
  'image/jpeg': [0xff, 0xd8, 0xff],
};

/**
 * The type is decided by the file's first bytes, not by its name or the
 * browser's claim, so a renamed file cannot pass as a PDF.
 */
export function sniffMimeType(file: Buffer): RateSheetMimeType | null {
  for (const mimeType of RATE_SHEET_MIME_TYPES) {
    if (SIGNATURES[mimeType].every((byte, index) => file[index] === byte)) return mimeType;
  }
  return null;
}

export async function findDocumentOr404(documentId: string): Promise<SourceDocumentDoc> {
  const doc = mongoose.isValidObjectId(documentId)
    ? await SourceDocumentModel.findOne({
        _id: documentId,
        intakePipeline: { $ne: 'document-intelligence' },
      })
    : null;
  if (!doc) throw notFound('Rate sheet');
  return doc;
}

async function toViews(docs: SourceDocumentDoc[]): Promise<SourceDocumentView[]> {
  const [suppliers, users, packs] = await Promise.all([
    SupplierModel.find({ _id: { $in: docs.map((d) => d.supplierId) } })
      .select('name')
      .lean(),
    UserModel.find({ _id: { $in: docs.map((d) => d.uploadedBy).filter(Boolean) } })
      .select('name')
      .lean(),
    RatePackageModel.find({ sourceDocumentId: { $in: docs.map((d) => d._id) } }).sort({
      nightFrom: 1,
      version: -1,
    }),
  ]);
  const supplierNames = new Map(suppliers.map((s) => [id(s._id), s.name]));
  const userNames = new Map(users.map((u) => [id(u._id), u.name]));
  // The same rules that block a download, so the screen never offers what is refused.
  const infected = await findInfectedDocumentIds(docs.map((d) => d._id));

  // Built field by field: extractionRaw and the storage key never leave the API.
  return docs.map((doc) => ({
    id: doc.id as string,
    supplierId: id(doc.supplierId),
    supplierName: supplierNames.get(id(doc.supplierId)) ?? '',
    fileName: doc.fileName,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    receivedAt: doc.receivedAt,
    uploadedByName: doc.uploadedBy ? (userNames.get(id(doc.uploadedBy)) ?? null) : null,
    extractionStatus: doc.extractionStatus as ExtractionStatus,
    extractionModel: doc.extractionModel ?? null,
    extractionError: doc.extractionError ?? null,
    extractionErrorCode: extractionErrorCode(doc.extractionError),
    infected: infected.has(doc.id as string),
    notes: doc.notes ?? null,
    packages: packs
      .filter((pack) => id(pack.sourceDocumentId) === doc.id && pack.status !== 'rejected')
      .map(toSummary),
  }));
}

export async function getDocument(documentId: string): Promise<SourceDocumentView> {
  const [view] = await toViews([await findDocumentOr404(documentId)]);
  return view as SourceDocumentView;
}

export async function listDocuments(query: ListQuery): Promise<Paged<SourceDocumentView>> {
  const [docs, total] = await Promise.all([
    SourceDocumentModel.find({ intakePipeline: { $ne: 'document-intelligence' } })
      .sort({ receivedAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit),
    SourceDocumentModel.countDocuments({ intakePipeline: { $ne: 'document-intelligence' } }),
  ]);
  return { items: await toViews(docs), page: query.page, limit: query.limit, total };
}

export async function getDocumentFile(
  documentId: string,
  storage: StorageAdapter,
): Promise<{ data: Buffer; mimeType: string; fileName: string }> {
  const doc = await findDocumentOr404(documentId);
  // Wherever the infection is on record, including a job or an identical upload.
  if (await findKnownInfection(doc)) {
    throw new HttpError(
      409,
      'infected_document',
      'This file is quarantined and cannot be downloaded.',
    );
  }
  return { data: await storage.get(doc.fileKey), mimeType: doc.mimeType, fileName: doc.fileName };
}

/** The uploaded name, made safe to show: no path separators or control characters. */
function displayName(original: string): string {
  const cleaned = [...original]
    .map((char) => (char === '/' || char === '\\' || char.charCodeAt(0) < 32 ? '_' : char))
    .join('')
    .slice(0, 200);
  return cleaned || 'rate-sheet';
}

export async function uploadDocument(
  input: { supplierId: string; file: Buffer; fileName: string; notes?: string },
  storage: StorageAdapter,
  actor: Actor,
): Promise<SourceDocumentView> {
  const supplier = mongoose.isValidObjectId(input.supplierId)
    ? await SupplierModel.findById(input.supplierId)
    : null;
  if (!supplier) throw notFound('Supplier');

  const mimeType = sniffMimeType(input.file);
  if (!mimeType) {
    throw new HttpError(400, 'unsupported_file', 'Upload a PDF, PNG or JPEG rate sheet.');
  }

  const sha256 = createHash('sha256').update(input.file).digest('hex');
  // Same bytes for the same supplier = the same document, whatever it is called.
  const duplicate = () =>
    SourceDocumentModel.findOne({ supplierId: supplier._id, sha256 })
      .select('fileName receivedAt')
      .lean();
  const asDuplicate = (existing: { _id: unknown; fileName: string; receivedAt: Date }) =>
    new HttpError(
      409,
      'duplicate_document',
      `This exact file was already uploaded for this supplier as "${existing.fileName}".`,
      {
        // Enough for the screen to point staff at the record that already exists.
        existingId: id(existing._id),
        existingFileName: existing.fileName,
        existingReceivedAt: existing.receivedAt.toISOString(),
      },
    );
  const existing = await duplicate();
  if (existing) throw asDuplicate(existing);

  const fileKey = rateSheetKey(supplier.id as string, sha256, mimeType);
  await storage.put(fileKey, input.file, mimeType);

  let doc: SourceDocumentDoc;
  try {
    doc = await SourceDocumentModel.create({
      supplierId: supplier._id,
      fileKey,
      // Kept for display only; the storage key is built from the hash.
      fileName: displayName(input.fileName),
      mimeType,
      sizeBytes: input.file.length,
      sha256,
      receivedAt: new Date(),
      uploadedBy: actor.id,
      extractionStatus: 'uploaded',
      textQueue: { state: 'pending', at: new Date() },
      notes: input.notes || undefined,
    });
  } catch (error) {
    // Two uploads of the same file raced; the unique index caught the second.
    if ((error as { code?: number }).code === 11000) {
      const winner = await duplicate();
      if (winner) throw asDuplicate(winner);
    }
    throw error;
  }

  await recordAudit({
    actor,
    action: 'sourceDocument.upload',
    entityType: 'sourceDocument',
    entityId: doc.id as string,
    after: { supplierId: supplier.id as string, fileName: doc.fileName, mimeType, sha256 },
    ip: actor.ip,
  });
  // Supporting text for reviewers. A failure here is recorded and retried; the upload stands.
  await queueRateSheetText(doc);
  return getDocument(doc.id as string);
}
