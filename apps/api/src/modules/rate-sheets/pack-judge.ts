/** Gathers a pack's stored data, validates it and saves the result. */
import {
  RATE_PACKAGE_TRANSITIONS,
  assertTransition,
  type PackageValidation,
  type PricingMode,
  type RatePackageDetail,
  type RatePackageStatus,
} from '@marafiq/shared';
import mongoose from 'mongoose';
import { errorName, log } from '../../lib/logger.js';
import { normalizeName } from '../../lib/names.js';
import { assertExpectedRevision, withRateMutation } from './pack-mutation.js';
import {
  HotelRateModel,
  RatePackageModel,
  VisaRateModel,
  type HotelRateDoc,
  type RatePackageDoc,
} from './rate-sheet.model.js';
import { DocumentEvidenceModel } from '../document-intelligence/document-evidence.model.js';
import {
  checkRowAgainstPages,
  checkPrintedSpelling,
  type SpellingCheck,
  sharedNamesOnOwnLine,
  pageTextsFromEvidence,
  type EvidenceItem,
  type PageTexts,
} from './page-evidence.js';
import { loadNameDecisions } from './name-decisions.js';
import { validatePackage, type ValidationInput } from './validation.js';
import { EDITABLE, id, today, findPackageOr404, sortedRates } from './pack-common.js';
import {
  toKeptFrom,
  toVisaView,
  toRateView,
  hotelNamesFor,
  getPackageDetail,
} from './pack-views.js';

const spellingCheckOf = (
  pageTexts: PageTexts,
  rate: { printed?: { name?: string | null; aliases?: string[] | null } | null },
): SpellingCheck =>
  checkPrintedSpelling(pageTexts, rate.printed?.name ?? '', rate.printed?.aliases ?? []);

/**
 * The spelling to show: what the pages establish now; nothing when they positively print the name
 * as read; otherwise whatever was recorded before. Never a guess.
 */
function establishedSpelling(check: SpellingCheck | undefined, recorded?: string | null) {
  if (check?.status === 'differs') return check.printed;
  return check?.status === 'same' ? null : (recorded ?? null);
}

/** Keep the supplier's spelling on each row of an editable pack, beside the name as read. */
async function recordSpellings(pack: RatePackageDoc): Promise<void> {
  const pageTexts = await loadPageTexts(pack.sourceDocumentId);
  if (pageTexts.size === 0) return;
  for (const rate of await sortedRates(pack._id)) {
    const recorded = rate.printed?.sourceSpelling ?? null;
    const spelling = establishedSpelling(spellingCheckOf(pageTexts, rate), recorded);
    if (spelling === recorded) continue;
    await HotelRateModel.updateOne(
      { _id: rate._id },
      spelling
        ? { $set: { 'printed.sourceSpelling': spelling } }
        : { $unset: { 'printed.sourceSpelling': 1 } },
    );
  }
}

/** A one-page variant the text read but could not confirm: shown to staff, never stored. */
function spellingUnverifiedOf(check: SpellingCheck | undefined): string | null {
  return check?.status === 'unverified' && check.reason === 'one_page_only'
    ? (check.candidate ?? null)
    : null;
}

/** The complete printed name of a row that names several hotels the sheet did not settle. */
export function sharedNameUnclearOf(rate: {
  printed?: { sourceText?: string | null } | null;
  extracted?: unknown;
}): string | null {
  const names = (rate.extracted as { sharedNames?: { status?: string } } | null | undefined)
    ?.sharedNames;
  return names?.status === 'unclear' ? (rate.printed?.sourceText ?? null) : null;
}

/**
 * Gather what the pure validator needs and run it. Writes nothing. The same stored data
 * gives the same answer: everything that can be compared is read in a fixed order.
 * `restoring` judges an earlier version as a rollback would bring it back.
 */
export async function judge(
  pack: RatePackageDoc,
  restoring?: { replaces: string },
): Promise<PackageValidation> {
  const rates = await sortedRates(pack._id);
  const visa = await VisaRateModel.findOne({ packageId: pack._id });
  const others = await RatePackageModel.find({
    supplierId: pack.supplierId,
    _id: { $ne: pack._id },
  }).sort({ _id: 1 });
  const names = await hotelNamesFor(rates);
  const pageTexts = await loadPageTexts(pack.sourceDocumentId);
  const decisions = await loadNameDecisions(pack, rates);
  // The supplier's spelling, where the pages print it differently from the name that was read, is
  // kept on the row. It never replaces the name as read or the approved internal hotel name.
  // How the pages spell each name. Nothing is written here: this also judges earlier versions
  // for a rollback preview. revalidate() records what the pages establish.
  const spellingChecks = new Map(
    rates.map((rate) => [String(rate._id), spellingCheckOf(pageTexts, rate)] as const),
  );
  /**
   * Are this row's stored figures on the page it was read from? Skipped for a row that sells on
   * request, and for figures staff typed in (they differ from what was ingested): those are the
   * staff member's to answer for.
   */
  // The same hotel's rows in the other packs read from this file, to spot a price carried across.
  const siblingPacks = await RatePackageModel.find({
    sourceDocumentId: pack.sourceDocumentId,
    _id: { $ne: pack._id },
  })
    .select('_id')
    .lean();
  const siblingRates = siblingPacks.length
    ? await HotelRateModel.find({ packageId: { $in: siblingPacks.map((p) => p._id) } })
        .select('printed.name sourcePage pricingMode roomPriceMinor perPersonMinor')
        .lean()
    : [];
  const signature = (r: {
    pricingMode?: string | null;
    roomPriceMinor?: number | null;
    perPersonMinor?: Partial<Record<'quint' | 'quad' | 'triple' | 'double', number | null>> | null;
  }) =>
    JSON.stringify([
      r.pricingMode,
      r.roomPriceMinor ?? null,
      (['quint', 'quad', 'triple', 'double'] as const).map((k) => r.perPersonMinor?.[k] ?? null),
    ]);
  // The live (published) pack this one replaces: its price per hotel, as already checked by staff.
  const liveSignatures = new Map<string, string>();
  if (pack.supersedesId) {
    const target = await RatePackageModel.findOne({ _id: pack.supersedesId, status: 'published' })
      .select('_id')
      .lean();
    const liveRates = target
      ? await HotelRateModel.find({ packageId: target._id, hotelId: { $ne: null } })
          .select('hotelId pricingMode roomPriceMinor perPersonMinor')
          .lean()
      : [];
    for (const r of liveRates) liveSignatures.set(String(r.hotelId), signature(r));
  }
  const pageCheckFor = (rate: HotelRateDoc, view: ReturnType<typeof toRateView>) => {
    if (view.pricingMode === 'on_request') return null;
    const ingested = view.ingested;
    const same = (a: number | null, b: number | null) => (a ?? null) === (b ?? null);
    const unchanged =
      !!ingested &&
      same(view.roomPriceMinor, ingested.roomPriceMinor) &&
      (['quint', 'quad', 'triple', 'double'] as const).every((k) =>
        same(view.perPersonMinor[k], ingested.perPersonMinor[k]),
      );
    if (view.edited && !unchanged) return null;
    const figures = [view.roomPriceMinor, ...Object.values(view.perPersonMinor)]
      .filter((n): n is number => typeof n === 'number')
      .map((n) => n / 100);
    const check = checkRowAgainstPages(pageTexts, {
      page: rate.sourcePage ?? 1,
      names: [view.printed.name, ...view.printed.aliases, ...(view.printed.sharedWith ?? [])],
      figures,
    });
    if (check.outcome !== 'uncorroborated') return check;
    // The page text does not confirm the price. If another pack of this file gave this hotel the
    // identical price, it may have been carried across: suspected, and shown to staff as such.
    const mine = signature(view);
    // Carried-over verification: the live pack this one replaces already carries this exact price
    // for the same hotel, so a correction does not raise it again.
    const live = view.hotelId ? liveSignatures.get(String(view.hotelId)) : undefined;
    if (live === mine) return check;
    // A match on the row's own page is not a carry-over: the price is where the row was read.
    const twin = siblingRates.find(
      (s) =>
        (s.sourcePage ?? 1) !== (rate.sourcePage ?? 1) &&
        normalizeName(s.printed?.name ?? '') === normalizeName(view.printed.name) &&
        signature(s) === mine,
    );
    return twin
      ? {
          outcome: 'cross_page' as const,
          basis: 'same_price_other_pack' as const,
          ownPage: rate.sourcePage ?? 1,
          otherPage: twin.sourcePage ?? undefined,
        }
      : check;
  };

  const publishedIds = others.filter((o) => o.status === 'published').map((o) => o._id);
  const historyIds = others
    .filter((o) => o.status === 'published' || o.status === 'superseded')
    .map((o) => o._id);
  // A version being restored was published before: its own flat rates are not new.
  if (restoring) historyIds.push(pack._id);
  // One at a time: this also runs inside the transaction that saves an AI reading.
  const publishedRates = await HotelRateModel.find({ packageId: { $in: publishedIds } })
    .select('packageId hotelId pricingMode roomPriceMinor')
    .sort({ _id: 1 })
    .lean();
  const flatHotelIds = await HotelRateModel.distinct('hotelId', {
    packageId: { $in: historyIds },
    pricingMode: 'flat_per_room',
  });
  const ratesByPack = new Map<string, ValidationInput['others'][number]['rates']>();
  for (const rate of publishedRates) {
    const list = ratesByPack.get(id(rate.packageId)) ?? [];
    list.push({
      hotelId: rate.hotelId ? id(rate.hotelId) : null,
      pricingMode: rate.pricingMode as PricingMode,
      roomPriceMinor: rate.roomPriceMinor ?? null,
    });
    ratesByPack.set(id(rate.packageId), list);
  }

  const replacesId = restoring?.replaces ?? (pack.supersedesId ? id(pack.supersedesId) : null);
  const replaced = others.find((o) => o.id === replacesId && o.status === 'published');
  const replacedHotelIds = [
    ...new Set(
      (replaced ? (ratesByPack.get(replaced.id as string) ?? []) : []).flatMap((r) =>
        r.hotelId ? [r.hotelId] : [],
      ),
    ),
  ].sort();
  const replacedNames = await hotelNamesFor(
    replacedHotelIds.map((hotelId) => ({ hotelId }) as unknown as HotelRateDoc),
  );

  return validatePackage({
    visaKeptFrom: toKeptFrom(visa?.carried),
    replaced: replaced
      ? {
          packName: replaced.packName,
          newerThan: restoring ? null : (replaced.issueDate ?? null),
          hotels: replacedHotelIds.map((hotelId) => ({
            id: hotelId,
            name: replacedNames.get(hotelId) ?? hotelId,
          })),
        }
      : null,
    pack: {
      id: pack.id as string,
      nightFrom: pack.nightFrom ?? null,
      nightTo: pack.nightTo ?? null,
      currency: pack.currency,
      issueDate: pack.issueDate ?? null,
      seasonLabel: pack.seasonLabel ?? null,
      supersedesId: restoring?.replaces ?? (pack.supersedesId ? id(pack.supersedesId) : null),
    },
    pageEvidence: pageTexts.size > 0 ? 'available' : 'unavailable',
    // Pages that rows were read from but whose text is missing, while other pages have theirs.
    pagesWithoutText:
      pageTexts.size > 0
        ? [...new Set(rates.map((rate) => rate.sourcePage))]
            .filter((page): page is number => typeof page === 'number' && !pageTexts.has(page))
            .sort((x, y) => x - y)
        : [],
    rates: rates.map((rate) => {
      const view = toRateView(rate, names);
      return {
        pageCheck: pageCheckFor(rate, view),
        sharedOnOwnLine: view.printed.sharedWith?.length
          ? sharedNamesOnOwnLine(pageTexts, {
              page: rate.sourcePage ?? 1,
              primary: [view.printed.name, ...view.printed.aliases],
              shared: view.printed.sharedWith,
            })
          : [],
        sharedWith: view.printed.sharedWith ?? [],
        printedSpelling: establishedSpelling(
          spellingChecks.get(String(rate._id)),
          view.printed.sourceSpelling,
        ),
        spellingUnverified: spellingUnverifiedOf(spellingChecks.get(String(rate._id))),
        sharedNameUnclear: sharedNameUnclearOf(rate),
        nameDecision: decisions.get(String(rate._id))?.active ?? null,
        nameDecisionStale: decisions.get(String(rate._id))?.view.staleReason ?? null,
        // Read from a page whose text we have, yet the name is not in it: unconfirmed spelling.
        nameNotInPageText:
          spellingChecks.get(String(rate._id))?.status === 'unverified' &&
          !view.printed.sourceSpelling &&
          typeof rate.sourcePage === 'number' &&
          pageTexts.has(rate.sourcePage) &&
          spellingUnverifiedOf(spellingChecks.get(String(rate._id))) === null,
        id: view.id,
        hotelId: view.hotelId,
        suggestedHotelId: view.suggestedHotelId,
        printedName: view.printed.name,
        label: view.hotelName ?? view.printed.name,
        pricingMode: view.pricingMode,
        roomPriceMinor: view.roomPriceMinor,
        perPersonMinor: view.perPersonMinor,
        confidence: view.confidence,
        edited: view.edited,
        keptFrom: view.keptFrom,
        extracted: view.extracted ?? null,
        distanceMeters: view.printed.distanceMeters,
        sourceReview: view.sourceReview
          ? {
              resolution: view.sourceReview.resolution,
              reason: view.sourceReview.reason,
              inspectedOriginal: view.sourceReview.inspectedOriginal === true,
            }
          : null,
      };
    }),
    visa: visa ? toVisaView(visa) : null,
    others: others.map((o) => ({
      id: o.id as string,
      packName: o.packName,
      status: o.status as RatePackageStatus,
      nightFrom: o.nightFrom ?? null,
      nightTo: o.nightTo ?? null,
      issueDate: o.issueDate ?? null,
      seasonLabel: o.seasonLabel ?? null,
      rates: ratesByPack.get(o.id as string) ?? [],
    })),
    knownFlatHotelIds: new Set(flatHotelIds.filter(Boolean).map(id)),
    today: today(),
  });
}

/** The stored text of each page of the pack's source file; empty when none could be read. */
export async function loadPageTexts(sourceDocumentId: mongoose.Types.ObjectId): Promise<PageTexts> {
  try {
    const items = await DocumentEvidenceModel.find({
      sourceDocumentId,
      kind: { $in: ['pdf_text', 'ocr_text'] },
    })
      .select('kind location content')
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    return pageTextsFromEvidence(items as unknown as EvidenceItem[]);
  } catch (error) {
    log.warn('page_evidence_unreadable', { error: errorName(error) });
    return new Map();
  }
}

/** Judge a pack as it is stored and save the result on it. */
export async function revalidate(pack: RatePackageDoc): Promise<PackageValidation> {
  await recordSpellings(pack);
  const result = await judge(pack);
  pack.set('validation', result);
  if (pack.status === 'draft') {
    assertTransition(RATE_PACKAGE_TRANSITIONS, 'draft', 'needs_review');
    pack.status = 'needs_review';
  }
  await pack.save();
  return result;
}

/** Recomputes and saves a draft's validation. Not a change to the pack: no new revision. */
export async function saveValidation(
  found: RatePackageDoc,
  expectedRevision?: number,
): Promise<void> {
  await withRateMutation({ supplierId: found.supplierId }, async () => {
    const pack = await RatePackageModel.findById(found._id);
    if (!pack) return;
    assertExpectedRevision(pack, expectedRevision);
    if (EDITABLE.includes(pack.status as RatePackageStatus)) await revalidate(pack);
  });
}

export async function validateAndView(
  packageId: string,
  expectedRevision: number,
): Promise<RatePackageDetail> {
  const pack = await findPackageOr404(packageId);
  assertExpectedRevision(pack, expectedRevision);
  if (EDITABLE.includes(pack.status as RatePackageStatus)) {
    await saveValidation(pack, expectedRevision);
  }
  return getPackageDetail(packageId);
}
