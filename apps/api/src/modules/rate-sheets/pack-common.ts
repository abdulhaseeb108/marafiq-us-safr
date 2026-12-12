/** Loading, guards and snapshots that the other pack files share. */
import { type RatePackageStatus } from '@marafiq/shared';
import mongoose from 'mongoose';
import { HttpError, notFound } from '../../lib/http-error.js';
import { claimPack } from './pack-mutation.js';
import {
  HotelRateModel,
  RatePackageModel,
  SourceDocumentModel,
  type HotelRateDoc,
  type RatePackageDoc,
} from './rate-sheet.model.js';

export const EDITABLE: readonly RatePackageStatus[] = ['draft', 'needs_review'];

export const id = (value: unknown): string => String(value);

export const today = (): string => new Date().toISOString().slice(0, 10);

export async function findPackageOr404(packageId: string): Promise<RatePackageDoc> {
  const pack = mongoose.isValidObjectId(packageId)
    ? await RatePackageModel.findById(packageId)
    : null;
  if (!pack) throw notFound('Rate pack');
  return pack;
}

export async function findRateOr404(rateId: string): Promise<HotelRateDoc> {
  const rate = mongoose.isValidObjectId(rateId) ? await HotelRateModel.findById(rateId) : null;
  if (!rate) throw notFound('Rate row');
  return rate;
}

const notEditable = () =>
  new HttpError(
    409,
    'not_editable',
    'This pack can no longer be edited. To correct a published pack, upload the new sheet and publish it as a replacement.',
  );

export const notPublishable = (status: string) =>
  new HttpError(409, 'not_publishable', `A ${status} pack cannot be published.`);

export const notRejectable = (status: string) =>
  new HttpError(409, 'not_rejectable', `A ${status} pack cannot be rejected.`);

export const nothingToRollBack = () =>
  new HttpError(
    409,
    'nothing_to_roll_back',
    'Only a published pack that replaced an earlier one can be rolled back.',
  );

export function assertEditable(pack: RatePackageDoc): void {
  if (!EDITABLE.includes(pack.status as RatePackageStatus)) throw notEditable();
}

/** Claims a draft for an edit; only inside withRateMutation. */
export const claimDraft = (pack: RatePackageDoc, expectedRevision: number | undefined) =>
  claimPack({
    packId: pack._id,
    statuses: EDITABLE,
    revision: expectedRevision,
    refused: notEditable,
  });

export const sortedRates = (packageId: mongoose.Types.ObjectId) =>
  HotelRateModel.find({ packageId }).sort({ sourcePage: 1, sourceRow: 1, _id: 1 });

export function datesOverlap(a: RatePackageDoc, b: RatePackageDoc): boolean {
  if (!a.nightFrom || !a.nightTo || !b.nightFrom || !b.nightTo) return true;
  return a.nightFrom <= b.nightTo && b.nightFrom <= a.nightTo;
}

/** Keep the document's status in step with the packs made from it. */
export async function syncDocumentStatus(sourceDocumentId: mongoose.Types.ObjectId): Promise<void> {
  const statuses = await RatePackageModel.distinct('status', { sourceDocumentId });
  if (statuses.length === 0) return;
  let status: 'published' | 'needs_review' | 'superseded' | 'rejected' = 'rejected';
  if (statuses.includes('published')) status = 'published';
  else if (statuses.includes('needs_review') || statuses.includes('draft')) status = 'needs_review';
  else if (statuses.includes('superseded')) status = 'superseded';
  await SourceDocumentModel.updateOne(
    { _id: sourceDocumentId, extractionStatus: { $ne: 'extracting' } },
    { extractionStatus: status },
  );
}

export const packSnapshot = (pack: RatePackageDoc) => ({
  packName: pack.packName,
  seasonLabel: pack.seasonLabel ?? null,
  nightFrom: pack.nightFrom ?? null,
  nightTo: pack.nightTo ?? null,
  effectiveFrom: pack.effectiveFrom ?? null,
  issueDate: pack.issueDate ?? null,
  status: pack.status,
  version: pack.version,
  supersedesId: pack.supersedesId ? id(pack.supersedesId) : null,
});

export const rateSnapshot = (rate: HotelRateDoc) => ({
  hotelId: rate.hotelId ? id(rate.hotelId) : null,
  printedName: rate.printed?.name,
  pricingMode: rate.pricingMode,
  roomPriceMinor: rate.roomPriceMinor ?? null,
  perPersonMinor: {
    quint: rate.perPersonMinor?.quint ?? null,
    quad: rate.perPersonMinor?.quad ?? null,
    triple: rate.perPersonMinor?.triple ?? null,
    double: rate.perPersonMinor?.double ?? null,
  },
  flatNote: rate.flatNote ?? null,
  edited: rate.edited,
  sourceReview: rate.sourceReview
    ? { resolution: rate.sourceReview.resolution, reason: rate.sourceReview.reason ?? null }
    : null,
});

export const sourceReviewRefused = (code: string, message: string) =>
  new HttpError(409, code, message);
