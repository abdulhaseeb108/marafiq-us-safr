import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import { HttpError, notFound } from '../../lib/http-error.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { toExtractedView } from './row-history.js';
import { getDocumentFile } from './documents.service.js';
import { renderSourcePage } from './page-layout-loader.js';
import { HotelRateModel, RatePackageModel, SourceDocumentModel } from './rate-sheet.model.js';

/**
 * Showing staff the original row, and proving later which row they looked at.
 *
 * The crop is drawn again from the stored original on every request (the original is never
 * changed and nothing is cached or made public). Its SHA-256 is the hash of the PNG staff are
 * shown. A decision records that hash together with the original file's hash, the page and the
 * crop box, and is refused unless the crop drawn now hashes to the same value, so a decision
 * cannot be applied to a different row, page, file or picture.
 */
export interface SourceInspection {
  documentId: string;
  /** SHA-256 of the original file's bytes (checked against the hash stored at upload). */
  documentSha256: string;
  page: number;
  box: {
    left: number;
    top: number;
    width: number;
    height: number;
    /** The size of the page image the box is measured on. */
    renderWidth: number;
    renderHeight: number;
  };
  /** SHA-256 of the crop PNG as shown to staff. */
  cropSha256: string;
}

export interface PreparedInspection {
  inspection: SourceInspection;
  crop: Buffer;
  /** The whole page with the row outlined, for context. Drawn only when asked for. */
  pageWithRow?: Buffer;
}

const sha256 = (data: Buffer | Uint8Array) => createHash('sha256').update(data).digest('hex');
const refuse = (code: string, message: string) => new HttpError(409, code, message);

/** Where the row sits on its page image, with a margin, or null when the row was not located. */
export function cropBoxFor(
  extracted: unknown,
): (SourceInspection['box'] & { page: number }) | null {
  const layout = toExtractedView(extracted)?.layout;
  if (
    !layout ||
    layout.page === undefined ||
    layout.top === undefined ||
    layout.bottom === undefined ||
    !layout.width ||
    !layout.height ||
    layout.bottom <= layout.top
  ) {
    return null;
  }
  const pad = 8;
  const top = Math.max(0, layout.top - pad);
  const bottom = Math.min(layout.height, layout.bottom + pad);
  const left = Math.round(layout.width * 0.04);
  const width = Math.min(layout.width - left, Math.round(layout.width * 0.9));
  return {
    page: layout.page,
    left,
    top,
    width,
    height: bottom - top,
    renderWidth: layout.width,
    renderHeight: layout.height,
  };
}

/** True when the row was located on its page, so its original can be shown and checked. */
export const hasSourceCrop = (extracted: unknown): boolean => cropBoxFor(extracted) !== null;

export async function prepareInspection(
  row: { packageId: unknown; extracted?: unknown },
  storage: StorageAdapter,
  options: { withPage?: boolean } = {},
): Promise<PreparedInspection> {
  const spec = cropBoxFor(row.extracted);
  if (!spec) {
    throw refuse(
      'no_source_crop',
      'This row was not located on its page, so there is no row picture to show. Compare it with the original file.',
    );
  }
  const pack = await RatePackageModel.findById(row.packageId).select('sourceDocumentId').lean();
  const doc = pack
    ? await SourceDocumentModel.findById(pack.sourceDocumentId).select('sha256').lean()
    : null;
  if (!pack || !doc)
    throw refuse('source_missing', 'The original file for this row is not available.');

  const original = await getDocumentFile(String(pack.sourceDocumentId), storage);
  const documentSha256 = sha256(original.data);
  if (documentSha256 !== doc.sha256) {
    throw refuse(
      'source_changed',
      'The stored original no longer matches the file that was uploaded.',
    );
  }
  const rendered = await renderSourcePage(original.data, original.mimeType, spec.page);
  if (!rendered || rendered.width !== spec.renderWidth || rendered.height !== spec.renderHeight) {
    throw refuse(
      'crop_unavailable',
      'The original page cannot be drawn the way it was when the row was read, so the row picture is not available. Use the original file.',
    );
  }
  const { page, ...box } = spec;
  const crop = await sharp(rendered.png)
    .extract({ left: box.left, top: box.top, width: box.width, height: box.height })
    .png()
    .toBuffer();
  const prepared: PreparedInspection = {
    crop,
    inspection: {
      documentId: String(pack.sourceDocumentId),
      documentSha256,
      page,
      box,
      cropSha256: sha256(crop),
    },
  };
  if (options.withPage) {
    const outline = `<svg width="${rendered.width}" height="${rendered.height}"><rect x="${box.left}" y="${box.top}" width="${box.width}" height="${box.height}" fill="none" stroke="#e11d48" stroke-width="4"/></svg>`;
    const outlined = await sharp(rendered.png)
      .composite([{ input: Buffer.from(outline) }])
      .png()
      .toBuffer();
    prepared.pageWithRow = await sharp(outlined)
      .resize({ width: 1100, withoutEnlargement: true })
      .png()
      .toBuffer();
  }
  return prepared;
}

/**
 * The inspection a decision may rely on: the crop drawn now must hash to what the person was
 * shown. Anything else is refused.
 */
export async function verifyInspection(
  row: { packageId: unknown; extracted?: unknown },
  shown: { cropSha256: string },
  storage: StorageAdapter,
): Promise<SourceInspection> {
  const { inspection } = await prepareInspection(row, storage);
  if (inspection.cropSha256 !== shown.cropSha256.toLowerCase()) {
    throw refuse(
      'crop_mismatch',
      'The row picture you looked at is not the one for this row now. Open the original row again and decide on that.',
    );
  }
  return inspection;
}

export interface SourceInspectionView {
  inspection: SourceInspection;
  /** The row, as a PNG, base64. Shown inline; there is no public address for it. */
  cropPng: string;
  /** The whole page with the row outlined, as a PNG, base64. */
  pagePng: string;
  /** Where the full original file can be opened (staff only). */
  fileUrl: string;
}

/** What a staff member is shown to check a row against the original, and the hash to confirm. */
export async function viewSourceInspection(
  rateId: string,
  storage: StorageAdapter,
  actor: Actor,
): Promise<SourceInspectionView> {
  const row = await HotelRateModel.findById(rateId).lean();
  if (!row) throw notFound('Rate row');
  const prepared = await prepareInspection(row, storage, { withPage: true });
  await recordAudit({
    actor,
    action: 'hotelRate.sourceInspection.viewed',
    entityType: 'hotelRate',
    entityId: rateId,
    after: { inspection: prepared.inspection },
    ip: actor.ip,
  });
  return {
    inspection: prepared.inspection,
    cropPng: prepared.crop.toString('base64'),
    pagePng: (prepared.pageWithRow as Buffer).toString('base64'),
    fileUrl: `/api/v1/admin/source-documents/${prepared.inspection.documentId}/file`,
  };
}
