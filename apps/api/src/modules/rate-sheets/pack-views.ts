/** What the admin screens are shown about packs and their rows. */
import {
  type City,
  type HotelRateView,
  type Paged,
  type PricingMode,
  type RatePackageDetailResponse,
  type RatePackageListQuery,
  type RatePackageStatus,
  type RatePackageSummary,
  type VisaRateView,
} from '@marafiq/shared';
import { warningsFingerprint } from './review.js';
import { updatedPack } from './carry-over.js';
import { comparePacks } from './compare.js';
import { revisionOf } from './pack-mutation.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { SupplierModel } from '../suppliers/supplier.model.js';
import { UserModel } from '../users/user.model.js';
import {
  RatePackageModel,
  VisaRateModel,
  type HotelRateDoc,
  type RatePackageDoc,
  type VisaRateDoc,
} from './rate-sheet.model.js';
import { describeRowHistory } from './row-history.js';
import { loadNameDecisions, type RowNameDecision } from './name-decisions.js';
import { compareWithSource, judgeSource } from './source-evidence.js';
import { EDITABLE, id, findPackageOr404, sortedRates, datesOverlap } from './pack-common.js';

/** The parts of a recorded inspection that staff see: which file, page and picture they checked. */
function summarise(value: unknown): {
  documentId: string;
  documentSha256: string;
  page: number;
  cropSha256: string;
} | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  return typeof v.documentId === 'string' &&
    typeof v.documentSha256 === 'string' &&
    typeof v.page === 'number' &&
    typeof v.cropSha256 === 'string'
    ? {
        documentId: v.documentId,
        documentSha256: v.documentSha256,
        page: v.page,
        cropSha256: v.cropSha256,
      }
    : null;
}

export const toKeptFrom = (
  carried: { sourceDocumentId: unknown; issueDate?: string | null } | null | undefined,
) =>
  carried
    ? { sourceDocumentId: id(carried.sourceDocumentId), issueDate: carried.issueDate ?? null }
    : null;

export function toSummary(pack: RatePackageDoc): RatePackageSummary {
  return {
    id: pack.id as string,
    supplierId: id(pack.supplierId),
    sourceDocumentId: id(pack.sourceDocumentId),
    packName: pack.packName,
    seasonLabel: pack.seasonLabel ?? null,
    nightFrom: pack.nightFrom ?? null,
    nightTo: pack.nightTo ?? null,
    issueDate: pack.issueDate ?? null,
    status: pack.status as RatePackageStatus,
    version: pack.version,
    blockingCount: pack.validation?.blocking.length ?? 0,
    warningCount: pack.validation?.warnings.length ?? 0,
    publishedAt: pack.publishedAt ?? null,
  };
}

export function toVisaView(visa: VisaRateDoc | null): VisaRateView {
  return {
    directPerPersonMinor: visa?.direct?.perPersonMinor ?? null,
    indirectByGroupSizeMinor: {
      '1': visa?.indirectByGroupSize?.['1'] ?? null,
      '2': visa?.indirectByGroupSize?.['2'] ?? null,
      '3': visa?.indirectByGroupSize?.['3'] ?? null,
      '4': visa?.indirectByGroupSize?.['4'] ?? null,
    },
    infantMinor: visa?.infantMinor ?? null,
    appliesNote: visa?.appliesNote ?? null,
  };
}

export function toRateView(
  rate: HotelRateDoc,
  hotelNames: Map<string, string>,
  decision?: RowNameDecision,
): HotelRateView {
  const hotelId = rate.hotelId ? id(rate.hotelId) : null;
  const suggestedHotelId = rate.suggestedHotelId ? id(rate.suggestedHotelId) : null;
  const history = describeRowHistory(rate.extracted, rate.ingested);
  const review = rate.sourceReview
    ? {
        resolution: rate.sourceReview.resolution,
        reason: rate.sourceReview.reason ?? null,
        inspectedOriginal: rate.sourceReview.inspectedOriginal === true,
      }
    : null;
  const printedName = rate.printed?.name ?? '';
  const check = compareWithSource(history.extracted, rate.printed?.distanceMeters ?? null);
  const outcome = check
    ? judgeSource({
        check,
        pricingMode: rate.pricingMode as PricingMode,
        review,
        label: printedName,
        path: `rate:${rate.id as string}`,
      })
    : null;
  return {
    id: rate.id as string,
    packageId: id(rate.packageId),
    hotelId,
    hotelName: hotelId ? (hotelNames.get(hotelId) ?? null) : null,
    printed: {
      city: rate.printed?.city as City,
      name: rate.printed?.name ?? '',
      aliases: [...(rate.printed?.aliases ?? [])],
      distanceText: rate.printed?.distanceText ?? null,
      distanceMeters: rate.printed?.distanceMeters ?? null,
      transportText: rate.printed?.transportText ?? null,
      descriptor: rate.printed?.descriptor ?? null,
      sourceSpelling: rate.printed?.sourceSpelling ?? null,
      sourceText: rate.printed?.sourceText ?? null,
      sharedWith: [...(rate.printed?.sharedWith ?? [])],
    },
    suggestedHotelId,
    suggestedHotelName: suggestedHotelId ? (hotelNames.get(suggestedHotelId) ?? null) : null,
    pricingMode: rate.pricingMode as PricingMode,
    roomPriceMinor: rate.roomPriceMinor ?? null,
    perPersonMinor: {
      quint: rate.perPersonMinor?.quint ?? null,
      quad: rate.perPersonMinor?.quad ?? null,
      triple: rate.perPersonMinor?.triple ?? null,
      double: rate.perPersonMinor?.double ?? null,
    },
    flatNote: rate.flatNote ?? null,
    sourcePage: rate.sourcePage,
    sourceRow: rate.sourceRow,
    confidence: rate.confidence,
    edited: rate.edited,
    keptFrom: toKeptFrom(rate.carried),
    // The model's original answer, what the system stored from it, and what it changed.
    ...history,
    // What the sheet printed against what was read, and whether staff have settled any difference.
    sourceEvidence: outcome
      ? {
          derivedMode: outcome.derivedMode,
          findings: outcome.findings.map(({ code, message }) => ({ code, message })),
          resolved: outcome.resolved,
        }
      : null,
    sourceReview: rate.sourceReview
      ? {
          resolution: rate.sourceReview.resolution,
          reason: rate.sourceReview.reason ?? null,
          inspectedOriginal: rate.sourceReview.inspectedOriginal === true,
          inspection: summarise(rate.sourceReview.inspection),
          byName: rate.sourceReview.byName ?? null,
          at: rate.sourceReview.at ? new Date(rate.sourceReview.at).toISOString() : null,
        }
      : null,
    nameDecision: decision?.view ?? null,
    priceOrigin:
      rate.sourceReview?.resolution === 'staff_price' && rate.pricingMode !== 'on_request'
        ? 'staff_confirmed'
        : rate.edited
          ? 'staff_edited'
          : 'extracted',
  };
}

export async function hotelNamesFor(rates: HotelRateDoc[]): Promise<Map<string, string>> {
  const ids = rates.flatMap((rate) => [rate.hotelId, rate.suggestedHotelId]).filter(Boolean);
  const hotels = await HotelModel.find({ _id: { $in: ids } })
    .select('canonicalName')
    .lean();
  return new Map(hotels.map((hotel) => [id(hotel._id), hotel.canonicalName]));
}

export async function getPackageDetail(packageId: string): Promise<RatePackageDetailResponse> {
  // Read before the rows: a change in between leaves this revision too old, never too new.
  const pack = await findPackageOr404(packageId);
  const [rates, visa, supplier, publisher, published, previous] = await Promise.all([
    sortedRates(pack._id),
    VisaRateModel.findOne({ packageId: pack._id }),
    SupplierModel.findById(pack.supplierId).select('name').lean(),
    pack.publishedBy ? UserModel.findById(pack.publishedBy).select('name').lean() : null,
    RatePackageModel.find({
      supplierId: pack.supplierId,
      status: 'published',
      _id: { $ne: pack._id },
    }),
    pack.supersedesId ? RatePackageModel.exists({ _id: pack.supersedesId }) : null,
  ]);
  const names = await hotelNamesFor(rates);
  const decisions = await loadNameDecisions(pack, rates);

  return {
    ...toSummary(pack),
    revision: revisionOf(pack),
    supplierName: supplier?.name ?? '',
    effectiveFrom: pack.effectiveFrom ?? null,
    currency: pack.currency,
    supersedesId: pack.supersedesId ? id(pack.supersedesId) : null,
    publishedByName: publisher?.name ?? null,
    validation: {
      blocking: (pack.validation?.blocking ?? []).map(plainIssue),
      warnings: (pack.validation?.warnings ?? []).map(plainIssue),
    },
    warningsFingerprint: warningsFingerprint((pack.validation?.warnings ?? []).map(plainIssue)),
    visaKeptFrom: toKeptFrom(visa?.carried),
    comparison: await comparisonFor(pack, rates, visa, names),
    visa: toVisaView(visa),
    rates: rates.map((rate) => toRateView(rate, names, decisions.get(String(rate._id)))),
    replaceable: published
      .filter((other) => datesOverlap(pack, other))
      .map((other) => ({
        id: other.id as string,
        packName: other.packName,
        nightFrom: other.nightFrom ?? null,
        nightTo: other.nightTo ?? null,
      })),
    canRollback: pack.status === 'published' && previous !== null,
  };
}

/** For a draft that replaces a published pack; null for anything else. */
async function comparisonFor(
  pack: RatePackageDoc,
  rates: HotelRateDoc[],
  visa: VisaRateDoc | null,
  names: Map<string, string>,
) {
  if (!EDITABLE.includes(pack.status as RatePackageStatus) || !pack.supersedesId) return null;
  const replaced = await RatePackageModel.findOne({
    _id: pack.supersedesId,
    supplierId: pack.supplierId,
    status: 'published',
  });
  if (!replaced) return null;
  const before = await sortedRates(replaced._id);
  const beforeNames = await hotelNamesFor(before);
  const visaBefore = await VisaRateModel.findOne({ packageId: replaced._id });
  return comparePacks({
    replaced: {
      id: replaced.id as string,
      packName: replaced.packName,
      version: replaced.version,
      issueDate: replaced.issueDate ?? null,
    },
    keepsMissing: Boolean(await updatedPack(pack)),
    before: before.map((rate) => toRateView(rate, beforeNames)),
    after: rates.map((rate) => toRateView(rate, names)),
    visaBefore: toVisaView(visaBefore),
    visaAfter: toVisaView(visa),
    visaKept: Boolean(visa?.carried),
  });
}

const plainIssue = (issue: {
  code?: string | null;
  message?: string | null;
  path?: string | null;
}) => ({
  code: issue.code ?? '',
  message: issue.message ?? '',
  ...(issue.path ? { path: issue.path } : {}),
});

export async function listPackages(
  query: RatePackageListQuery,
): Promise<Paged<RatePackageSummary>> {
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  if (query.supplierId) filter.supplierId = query.supplierId;
  const [packs, total] = await Promise.all([
    RatePackageModel.find(filter)
      .sort({ nightFrom: 1, version: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit),
    RatePackageModel.countDocuments(filter),
  ]);
  return { items: packs.map(toSummary), page: query.page, limit: query.limit, total };
}
