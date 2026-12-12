/**
 * Publishing what a reading got clearly right, and leaving the rest for staff.
 *
 * It decides nothing validation does not already say: a row goes live only if validation has
 * nothing to say about it (with the few exceptions listed below), through the same publish
 * path staff use, with the same scan, overlap and rate checks. Rows left out are moved to a
 * draft that replaces the published pack, so that staff correct them and publish as usual.
 *
 * A hotel is only created for a name that nothing disputes: one name, nothing like it among
 * the known hotels or the other rows, found in the text of its page.
 */
import type { HotelRateView, RatePackageDetailResponse, ValidationIssue } from '@marafiq/shared';
import mongoose from 'mongoose';
import { errorName, log } from '../../lib/logger.js';
import { reportError } from '../../lib/monitoring.js';
import { normalizeName } from '../../lib/names.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { DocumentProcessingJobModel } from '../document-intelligence/document-processing.model.js';

import { findClaimConflicts } from './hotel-claims.js';
import { HotelIndex, nameSimilarity, SUGGESTION_THRESHOLD } from './matching.js';
import { isJoinedName } from './name-decisions.js';
import {
  confirmHotel,
  publishPackage,
  validateAndView,
  type SourceScanDeps,
} from './packages.service.js';
import { HotelRateModel, RatePackageModel } from './rate-sheet.model.js';

const TEXT_FINISHED = [
  'processed',
  'partial',
  'unmapped',
  'scan_unavailable',
  'failed',
  'infected',
];
const TEXT_POLL_MS = 2_000;
/** "Any hotel in ...", "... or similar": an offer, not a hotel to put in the catalogue. */
const NOT_ONE_HOTEL = /\bany hotel\b|\bor similar\b/i;

/**
 * Prices are checked against the text of their page, which is extracted in the background
 * after an upload. Waits for it, up to a limit: without it nothing is published, only held.
 */
export async function waitForPageText(
  sourceDocumentId: mongoose.Types.ObjectId,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await DocumentProcessingJobModel.findOne({ sourceDocumentId })
      .sort({ createdAt: -1 })
      .select('status')
      .lean();
    if (job && TEXT_FINISHED.includes(job.status)) return;
    await new Promise((resolve) => setTimeout(resolve, TEXT_POLL_MS));
  }
}

export async function packIdsOf(sourceDocumentId: mongoose.Types.ObjectId): Promise<string[]> {
  const packs = await RatePackageModel.find({ sourceDocumentId }).select('_id').lean();
  return packs.map((pack) => String(pack._id));
}

interface Context {
  /** Every pack read is from one sheet, and no other sheet of this supplier is live. */
  onlyThisSheetLive: boolean;
  replacing: boolean;
}

/** The warnings that do not make a record doubtful. Everything else goes to review. */
function allows(
  issue: ValidationIssue,
  context: Context,
  rows: ReadonlyMap<string, HotelRateView>,
): boolean {
  // Infant trips ask for a quote: nothing wrong is shown.
  if (issue.code === 'infant_visa_missing') return true;
  if (context.replacing) return false;
  // Packs of one sheet are for different nights: their counts and prices differ by design.
  if (issue.code === 'hotel_count_changed' || issue.code === 'price_change') {
    return context.onlyThisSheetLive;
  }
  if (issue.code === 'flat_first_seen') {
    // Only when the printed cells say it is a room price, not the model alone.
    return Boolean(rows.get(rowIdOf(issue) ?? '')?.sourceEvidence);
  }
  return false;
}

const rowIdOf = (issue: ValidationIssue): string | null =>
  issue.path?.startsWith('rate:') ? issue.path.slice('rate:'.length) : null;

const issuesOf = (pack: RatePackageDetailResponse): ValidationIssue[] => [
  ...pack.validation.blocking,
  ...pack.validation.warnings,
];

const pageTextMissing = (pack: RatePackageDetailResponse): boolean =>
  issuesOf(pack).some(
    (issue) => issue.code === 'page_evidence_unavailable' || issue.code === 'page_evidence_partial',
  );

/** A problem with the pack as a whole (dates, visa, currency, another sheet): staff decide. */
const heldAsAWhole = (pack: RatePackageDetailResponse, context: Context): boolean => {
  const rows = new Map(pack.rates.map((row) => [row.id, row]));
  return (
    pageTextMissing(pack) ||
    issuesOf(pack).some((issue) => rowIdOf(issue) === null && !allows(issue, context, rows))
  );
};

/** Another row of this reading names something close, but not the same: which is right? */
const disputedByAnotherRow = (row: HotelRateView, names: readonly NamedRow[]): boolean => {
  const own = normalizeName(row.printed.name);
  return names.some(
    (other) =>
      other.city === row.printed.city &&
      normalizeName(other.name) !== own &&
      nameSimilarity(row.printed.name, other.name) >= SUGGESTION_THRESHOLD,
  );
};

interface NamedRow {
  city: string;
  name: string;
}

/** Links rows whose hotel is now known and creates hotels for names nothing disputes. */
async function linkClearRows(
  pack: RatePackageDetailResponse,
  names: readonly NamedRow[],
  actor: Actor,
): Promise<RatePackageDetailResponse> {
  let current = pack;
  for (const { id } of pack.rates) {
    const row = current.rates.find((candidate) => candidate.id === id);
    if (!row || row.hotelId || row.suggestedHotelId) continue;
    const others = issuesOf(current).filter(
      (issue) => rowIdOf(issue) === id && issue.code !== 'hotel_unconfirmed',
    );
    if (others.length > 0) continue;
    // Loaded each time: the row before may have created this hotel.
    const match = (await HotelIndex.load()).match(
      row.printed.city,
      row.printed.name,
      row.printed.aliases,
    );
    if (match.suggestedHotelId) continue;
    const clear =
      !NOT_ONE_HOTEL.test(row.printed.name) &&
      !isJoinedName(row.printed.name) &&
      !row.printed.sharedWith?.length &&
      !disputedByAnotherRow(row, names);
    if (!match.hotelId && !clear) continue;
    // A second row for a hotel already on this pack is for staff to sort out.
    if (match.hotelId && current.rates.some((other) => other.hotelId === match.hotelId)) continue;
    const expectedRevision = current.revision;
    try {
      current = (await confirmHotel(
        id,
        match.hotelId
          ? { action: 'map', hotelId: match.hotelId, expectedRevision }
          : { action: 'create', expectedRevision },
        actor,
      )) as RatePackageDetailResponse;
    } catch (error) {
      // The row stays unlinked, which holds it for review.
      log.warn('a row could not be linked automatically', { rateId: id, error: errorName(error) });
    }
  }
  return validateAndView(current.id, current.revision) as Promise<RatePackageDetailResponse>;
}

/** Rows with anything to check, including both sides of a clash over one hotel. */
function doubtfulRows(pack: RatePackageDetailResponse, context: Context): Set<string> {
  const rows = new Map(pack.rates.map((row) => [row.id, row]));
  const held = new Set<string>();
  for (const issue of issuesOf(pack)) {
    const rowId = rowIdOf(issue);
    if (rowId && !allows(issue, context, rows)) held.add(rowId);
  }
  const perHotel = new Map<string, number>();
  for (const row of pack.rates) {
    if (row.hotelId) perHotel.set(row.hotelId, (perHotel.get(row.hotelId) ?? 0) + 1);
  }
  const clashes = findClaimConflicts(
    pack.rates.map((row) => ({
      ...row,
      printedName: row.printed.name,
      label: row.hotelName ?? row.printed.name,
    })),
  );
  for (const conflict of clashes) for (const row of conflict.rows) held.add(row.id);
  for (const row of pack.rates) {
    if (row.hotelId && (perHotel.get(row.hotelId) ?? 0) > 1) held.add(row.id);
  }
  return held;
}

async function publishClearPart(
  packId: string,
  names: readonly NamedRow[],
  actor: Actor,
  deps: SourceScanDeps,
): Promise<{ published: number; held: number }> {
  const found = await RatePackageModel.findById(packId).lean();
  if (!found || found.status !== 'needs_review') return { published: 0, held: 0 };
  let pack = (await validateAndView(packId, found.revision ?? 0)) as RatePackageDetailResponse;
  const elsewhere = await RatePackageModel.exists({
    supplierId: found.supplierId,
    status: 'published',
    sourceDocumentId: { $ne: found.sourceDocumentId },
  });
  const context: Context = {
    onlyThisSheetLive: !elsewhere,
    replacing: Boolean(pack.supersedesId),
  };
  const all = { published: 0, held: pack.rates.length };
  if (heldAsAWhole(pack, context)) return all;

  pack = await linkClearRows(pack, names, actor);
  if (heldAsAWhole(pack, context)) return all;
  const held = doubtfulRows(pack, context);
  const published = pack.rates.length - held.size;
  // Replacing a live pack with part of a sheet would take hotels off the website.
  if (published === 0 || (context.replacing && held.size > 0)) return all;

  const rows = new Map(pack.rates.map((row) => [row.id, row]));
  await publishPackage(packId, undefined, actor, deps, pack.revision, {
    holdBack: [...held],
    allows: (issue) => allows(issue, context, rows),
  });
  return { published, held: held.size };
}

/**
 * Publishes the clear rows of the packs a reading has just made. Never throws: whatever
 * cannot be published stays where it is, awaiting review.
 */
export async function autoPublish(
  sourceDocumentId: mongoose.Types.ObjectId,
  /** Packs that existed before the reading: they are never touched. */
  earlier: readonly string[],
  actor: Actor,
  deps: SourceScanDeps,
): Promise<void> {
  try {
    const created = await RatePackageModel.find({
      sourceDocumentId,
      status: 'needs_review',
      _id: { $nin: earlier.map((id) => new mongoose.Types.ObjectId(id)) },
    })
      .sort({ nightFrom: 1, _id: 1 })
      .select('_id')
      .lean();
    const rates = await HotelRateModel.find({ packageId: { $in: created.map((p) => p._id) } })
      .select('printed')
      .lean();
    const names: NamedRow[] = rates.flatMap((rate) =>
      rate.printed ? [{ city: rate.printed.city, name: rate.printed.name }] : [],
    );

    for (const { _id } of created) {
      const packId = String(_id);
      let outcome: { published: number; held: number } | { failure: string };
      try {
        outcome = await publishClearPart(packId, names, actor, deps);
      } catch (error) {
        log.warn('a pack was left for review', { packId, error: errorName(error) });
        outcome = { failure: errorName(error) };
      }
      await recordAudit({
        actor,
        action: 'ratePackage.auto_publish',
        entityType: 'ratePackage',
        entityId: packId,
        after: { automatic: true, ...outcome },
        ip: actor.ip,
      });
    }
  } catch (error) {
    log.error('automatic publishing failed; the packs await review', {
      error: errorName(error),
    });
    reportError(error, { area: 'auto-publish' });
  }
}
