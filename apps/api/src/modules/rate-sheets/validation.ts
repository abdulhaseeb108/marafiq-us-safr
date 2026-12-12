/**
 * Validation rules for a rate pack (docs/03 section 4). A pure function: the
 * service loads everything it needs and passes it in, so every rule can be
 * tested without a database.
 *
 * Blocking errors stop a pack being published. Warnings must be acknowledged
 * by a staff user before publishing.
 */
import {
  type NameDecisionStaleReason,
  perPersonCeilMinor,
  type ExtractedRowView,
  type PackageValidation,
  type PerPersonMinor,
  type PricingMode,
  type RatePackageStatus,
  type ValidationIssue,
  type VisaRateView,
} from '@marafiq/shared';
import { checkFlatOccupancies } from './flat-occupancy.js';
import { findClaimConflicts } from './hotel-claims.js';
import type { PageCheck } from './page-evidence.js';
import { compareWithSource, judgeSource, type SourceReviewInput } from './source-evidence.js';

/** What a stale name decision no longer matches, in plain words. */
const STALE_DECISION: Record<NameDecisionStaleReason, string> = {
  source_changed: 'the original file',
  crop_changed: 'the place of the row on its page',
  text_changed: 'the printed name',
  hotel_changed: 'the hotel records (one was merged, deactivated or moved)',
  link_changed: 'the hotel the row is linked to',
  duplicate_row: 'the pack: another row is now linked to one of those hotels',
};

export interface ValidationInput {
  pack: {
    id: string;
    nightFrom: string | null;
    nightTo: string | null;
    currency: string;
    issueDate: string | null;
    seasonLabel: string | null;
    supersedesId: string | null;
  };
  rates: {
    id: string;
    hotelId: string | null;
    /** The hotel the system offered when it could not link the row (see hotel_claim_conflict). */
    suggestedHotelId?: string | null;
    /** The name as the sheet printed it. */
    printedName?: string;
    /** Name to use in messages. */
    label: string;
    pricingMode: PricingMode;
    roomPriceMinor: number | null;
    perPersonMinor: PerPersonMinor;
    confidence: number;
    edited: boolean;
    /** Set on a price kept from an earlier sheet (carry-over.ts). */
    keptFrom?: { issueDate: string | null } | null;
    /**
     * The model's answer for the row, with the cells the sheet printed (source-evidence.ts).
     * Absent on rows read before cells were recorded: they get no source checks.
     */
    extracted?: ExtractedRowView | null;
    /** The distance the sheet printed, in metres: used to spot it in a price field. */
    distanceMeters?: number | null;
    /** How staff settled a disagreement with the printed cells, if they did. */
    sourceReview?: SourceReviewInput | null;
    /** Where the row's figures were found in the stored text of its own page (page-evidence.ts). */
    pageCheck?: PageCheck | null;
    /** Other hotels printed on the same line at the same rate. */
    sharedWith?: string[];
    /** How the pages spell the hotel when that differs from the name that was read. */
    printedSpelling?: string | null;
    /** A different spelling read on one page only: not confirmed, so not recorded as the sheet's. */
    spellingUnverified?: string | null;
    /** The row's page has text but the name is not in it, so its spelling is unconfirmed. */
    nameNotInPageText?: boolean;
    /** The complete name of a row that names several hotels but whose shared price is not settled. */
    sharedNameUnclear?: string | null;
    /** A staff decision that still matches its evidence: it answers the name question only. */
    nameDecision?: { decision: 'shared' | 'each' | 'one_hotel'; hotelNames: string[] } | null;
    /** A recorded decision that no longer matches what it was made on. */
    nameDecisionStale?: NameDecisionStaleReason | null;
    /** Names in sharedWith that the page text shows on a line of their own (page-evidence.ts). */
    sharedOnOwnLine?: string[];
  }[];
  /**
   * Whether the stored page text could be read. Absent when the caller did not look. When
   * 'unavailable', no price was checked against its page, and the pack says so.
   */
  pageEvidence?: 'available' | 'unavailable';
  /** Pages rows were read from whose text is missing although other pages have theirs. */
  pagesWithoutText?: number[];
  visa: VisaRateView | null;
  visaKeptFrom?: { issueDate: string | null } | null;
  /** The pack this one would replace: its linked hotels, in a fixed order. */
  replaced?: {
    packName: string;
    /** Null when it has none, or when restoring an earlier version, which is older anyway. */
    newerThan: string | null;
    hotels: { id: string; name: string }[];
  } | null;
  /** Every other pack of the same supplier. `rates` only on published ones. */
  others: {
    id: string;
    packName: string;
    status: RatePackageStatus;
    nightFrom: string | null;
    nightTo: string | null;
    issueDate: string | null;
    seasonLabel: string | null;
    rates: { hotelId: string | null; pricingMode: PricingMode; roomPriceMinor: number | null }[];
  }[];
  /** Hotels that already had a flat-room rate in a published pack. */
  knownFlatHotelIds: ReadonlySet<string>;
  /** "YYYY-MM-DD". */
  today: string;
}

const OCCUPANCIES = [
  ['quint', 5],
  ['quad', 4],
  ['triple', 3],
  ['double', 2],
] as const;

const ONE_SAR = 100;
const PRICE_CHANGE_PERCENT = 25;
const HOTEL_COUNT_TOLERANCE = 3;
const ISSUE_DATE_MAX_AGE_DAYS = 45;
const LOW_CONFIDENCE = 0.9;

const sar = (minor: number): string => String(minor / ONE_SAR);

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** ISO dates compare correctly as strings. Ranges are inclusive. */
function overlaps(aFrom: string, aTo: string, bFrom: string, bTo: string): boolean {
  return aFrom <= bTo && bFrom <= aTo;
}

type Others = ValidationInput['others'];

/**
 * The pack to compare prices and hotel counts against: the one being replaced
 * if marked; otherwise the latest published pack of the same season that ends
 * before this one starts; otherwise the latest published pack that does.
 */
function referencePack(pack: ValidationInput['pack'], others: Others): Others[number] | undefined {
  const published = others.filter((o) => o.status === 'published');
  if (pack.supersedesId) {
    const replaced = published.find((o) => o.id === pack.supersedesId);
    if (replaced) return replaced;
  }
  if (!pack.nightFrom) return undefined;
  const earlier = published
    .filter((o) => o.nightTo !== null && o.nightTo < (pack.nightFrom as string))
    // Equal end dates are settled by id, so the same data always gives the same warnings.
    .sort(
      (a, b) =>
        (b.nightTo as string).localeCompare(a.nightTo as string) || a.id.localeCompare(b.id),
    );
  return earlier.find((o) => o.seasonLabel === pack.seasonLabel) ?? earlier[0];
}

export function validatePackage(input: ValidationInput): PackageValidation {
  const { pack, rates, visa, others } = input;
  const blocking: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  // --- header -------------------------------------------------------------
  if (!pack.nightFrom || !pack.nightTo) {
    blocking.push({
      code: 'missing_dates',
      message: 'The night dates are missing.',
      path: 'header',
    });
  } else if (pack.nightTo < pack.nightFrom) {
    blocking.push({
      code: 'dates_reversed',
      message: 'The last night is before the first night.',
      path: 'header',
    });
  } else {
    for (const o of others) {
      if (o.status !== 'published' || o.id === pack.supersedesId) continue;
      if (!o.nightFrom || !o.nightTo) continue;
      if (overlaps(pack.nightFrom, pack.nightTo, o.nightFrom, o.nightTo)) {
        blocking.push({
          code: 'overlaps_published',
          message: `These nights overlap the published pack "${o.packName}" (${o.nightFrom} to ${o.nightTo}). Mark this pack as replacing it, or correct the dates.`,
          path: 'header',
        });
      }
    }
  }

  if (pack.currency !== 'SAR') {
    blocking.push({
      code: 'currency_not_sar',
      message: `The sheet is in ${pack.currency}. Only SAR is supported.`,
      path: 'header',
    });
  }

  if (!pack.issueDate) {
    warnings.push({
      code: 'issue_date_missing',
      message: 'The sheet has no issue date. Check it is the current one.',
      path: 'header',
    });
  } else if (daysBetween(pack.issueDate, input.today) > ISSUE_DATE_MAX_AGE_DAYS) {
    warnings.push({
      code: 'issue_date_old',
      message: `The sheet was issued on ${pack.issueDate}, more than ${ISSUE_DATE_MAX_AGE_DAYS} days ago. Check for a newer one.`,
      path: 'header',
    });
  }

  if (pack.nightFrom && pack.nightTo) {
    for (const o of others) {
      if (o.status === 'rejected' || o.status === 'superseded' || o.id === pack.supersedesId)
        continue;
      if (
        o.nightFrom === pack.nightFrom &&
        o.nightTo === pack.nightTo &&
        o.issueDate !== pack.issueDate
      ) {
        warnings.push({
          code: 'same_dates_other_issue_date',
          message: `Another pack, "${o.packName}", covers the same nights but was issued on ${o.issueDate ?? 'an unknown date'}. Decide which sheet is current before publishing.`,
          path: 'header',
        });
      }
    }
  }

  // --- visa ---------------------------------------------------------------
  const visaAmounts = visa
    ? [visa.directPerPersonMinor, ...Object.values(visa.indirectByGroupSizeMinor)]
    : [null];
  if (visaAmounts.some((amount) => amount === null)) {
    blocking.push({
      code: 'visa_missing',
      message: 'The direct visa rate and all four group-size visa rates are required.',
      path: 'visa',
    });
  }
  if (visa) {
    if ([...visaAmounts, visa.infantMinor].some((amount) => amount !== null && amount <= 0)) {
      blocking.push({
        code: 'non_positive_price',
        message: 'A visa rate is zero or negative.',
        path: 'visa',
      });
    }
    if (visa.infantMinor === null) {
      warnings.push({
        code: 'infant_visa_missing',
        message: 'There is no infant visa rate. Trips with infants will need a manual quote.',
        path: 'visa',
      });
    }
  }

  if (input.pagesWithoutText && input.pagesWithoutText.length > 0) {
    warnings.push({
      code: 'page_evidence_partial',
      message: `The text of page ${input.pagesWithoutText.join(', ')} is not available, so rows read from there had no price, spelling or shared-name check against it.`,
      path: 'header',
    });
  }

  if (input.pageEvidence === 'unavailable') {
    warnings.push({
      code: 'page_evidence_unavailable',
      message:
        'The text of the source pages is not available, so no price was checked against its page, hotel spellings are unverified (names stay as read) and shared-name rows were not split. Nothing here is confirmed by page evidence.',
      path: 'header',
    });
  }

  // --- hotel rows ---------------------------------------------------------
  const reference = referencePack(pack, others);
  const referenceRoom = new Map<string, number>();
  for (const r of reference?.rates ?? []) {
    if (r.hotelId && r.roomPriceMinor !== null) referenceRoom.set(r.hotelId, r.roomPriceMinor);
  }

  const seenHotels = new Set<string>();
  for (const rate of rates) {
    const path = `rate:${rate.id}`;

    if (!rate.hotelId) {
      blocking.push({
        code: 'hotel_unconfirmed',
        message: `"${rate.label}" is not a known hotel. Create it or match it to an existing hotel.`,
        path,
      });
    } else if (seenHotels.has(rate.hotelId)) {
      blocking.push({
        code: 'duplicate_hotel',
        message: `"${rate.label}" appears on more than one row. Remove the extra row.`,
        path,
      });
    } else {
      seenHotels.add(rate.hotelId);
    }

    if (rate.confidence < LOW_CONFIDENCE && !rate.edited) {
      warnings.push({
        code: 'low_confidence',
        message: `"${rate.label}" was hard to read. Check it against the original.`,
        path,
      });
    }

    // What the sheet printed against what was read. Rows read before cells were recorded have
    // nothing to compare with and are skipped (their checks are the ones below).
    const check = compareWithSource(rate.extracted, rate.distanceMeters ?? null);
    if (check) {
      const outcome = judgeSource({
        check,
        pricingMode: rate.pricingMode,
        review: rate.sourceReview ?? null,
        label: rate.label,
        path,
      });
      blocking.push(...outcome.blocking);
      warnings.push(...outcome.warnings);
    }

    if (rate.sharedOnOwnLine && rate.sharedOnOwnLine.length > 0) {
      const accepted = rate.sourceReview?.resolution === 'accepted_source';
      const issue = {
        code: accepted ? 'shared_name_on_own_row_accepted' : 'shared_name_on_own_row',
        message: `"${rate.label}": the reading says ${rate.sharedOnOwnLine.join(', ')} shares this price, but the page text shows ${rate.sharedOnOwnLine.length === 1 ? 'it' : 'them'} on a line of its own, which normally has its own price. Check the original sheet${accepted ? ' (staff checked it)' : ' and add the hotel as its own rate, or confirm that one price is shared'}.`,
        path,
      };
      (accepted ? warnings : blocking).push(issue);
    }

    if (rate.printedSpelling) {
      warnings.push({
        code: 'name_spelling_differs',
        message: `"${rate.printedName}": the text of the pages prints this hotel as "${rate.printedSpelling}". The name is kept as it was read${rate.label !== rate.printedName ? ` and the approved hotel "${rate.label}" is unchanged` : ''}; the printed spelling is recorded apart from both. Check it against the original sheet.`,
        path,
      });
    }

    if (rate.spellingUnverified && !rate.printedSpelling) {
      warnings.push({
        code: 'name_spelling_unverified',
        message: `"${rate.printedName}": the page text reads "${rate.spellingUnverified}" on one page only, which may be a text-reading slip. The spelling could not be confirmed, so the name stays as it was read, unverified. Check the original sheet.`,
        path,
      });
    }

    if (rate.nameNotInPageText) {
      warnings.push({
        code: 'name_spelling_unverified',
        message: `"${rate.printedName}": the name could not be found in the text of its page, so its spelling is unverified. It stays as it was read. Check it against the original sheet.`,
        path,
      });
    }

    if (rate.nameDecisionStale) {
      blocking.push({
        code: 'name_decision_stale',
        message: `"${rate.label}": the decision about this name no longer matches ${STALE_DECISION[rate.nameDecisionStale]}. Open the original row and decide again, or reverse the decision.`,
        path,
      });
    }

    if (rate.sharedNameUnclear && !rate.nameDecision) {
      warnings.push({
        code: 'shared_name_unclear',
        message: `"${rate.sharedNameUnclear}" may be one hotel or several sharing one price row: the sheet cannot settle which (not every part is an approved hotel, or the page text does not show it). The complete name is kept and nothing is split. Check the original sheet before adding or sharing anything.`,
        path,
      });
    }

    if (rate.nameDecision?.decision === 'shared') {
      warnings.push({
        code: 'shared_price_row',
        message: `"${rate.printedName}" is recorded by staff as one price shared by ${rate.nameDecision.hotelNames.join(', ')}. One rate entry is kept and no other hotel is priced from it.`,
        path,
      });
    } else if (!rate.nameDecision && rate.sharedWith && rate.sharedWith.length > 0) {
      warnings.push({
        code: 'shared_price_row',
        message: `"${rate.label}" was printed on one line with ${rate.sharedWith.join(', ')}. One rate entry is kept with the original names. Confirm that the price is shared before adding the other hotel(s) as separate rates.`,
        path,
      });
    }

    if (rate.pricingMode === 'on_request') continue;

    // Is the figure on the row's own page? (The caller leaves this out for a price staff typed in.)
    if (rate.pageCheck) {
      if (rate.pageCheck.outcome === 'cross_page') {
        // Only a person who says they compared the row with the original page can clear this. An
        // acceptance recorded without that confirmation does not count.
        const accepted =
          rate.sourceReview?.resolution === 'accepted_source' &&
          rate.sourceReview.inspectedOriginal === true;
        const issue = {
          code: accepted ? 'figure_from_other_page_accepted' : 'figure_from_other_page',
          message: `"${rate.label}": ${rate.pageCheck.basis === 'same_price_other_pack' ? `the text of page ${rate.pageCheck.ownPage}, where the row was read, does not show this price beside the hotel, and the identical price was read for this hotel on page ${rate.pageCheck.otherPage} of the same file` : `the text of page ${rate.pageCheck.ownPage}, where the row was read, does not show this price beside the hotel, but the same price appears beside this hotel on page ${rate.pageCheck.otherPage}`}. The price may have been taken from another pack's page (suspected, not proven). Compare it with the original sheet${accepted ? ' (staff checked the original)' : ' and accept it or correct it'}.`,
          path,
        };
        (accepted ? warnings : blocking).push(issue);
      } else if (
        rate.pageCheck.outcome === 'uncorroborated' &&
        // Settled once a person says they compared the row with the original page.
        !(
          rate.sourceReview?.resolution === 'accepted_source' &&
          rate.sourceReview.inspectedOriginal === true
        )
      ) {
        warnings.push({
          code: 'figure_not_corroborated',
          message: `"${rate.label}": the stored text of this page does not confirm every price on the row. This is often poor scan quality; check it against the original.`,
          path,
        });
      }
    }

    const perPerson = OCCUPANCIES.map(([key]) => rate.perPersonMinor[key]);
    if ([rate.roomPriceMinor, ...perPerson].some((amount) => amount !== null && amount <= 0)) {
      blocking.push({
        code: 'non_positive_price',
        message: `"${rate.label}" has a price that is zero or negative.`,
        path,
      });
    }

    if (rate.roomPriceMinor === null) {
      blocking.push(
        rate.pricingMode === 'derived_per_person'
          ? {
              code: 'derived_without_room',
              message: `"${rate.label}" has no room price.`,
              path,
            }
          : {
              code: 'flat_without_price',
              message: `"${rate.label}" is priced per room but has no price.`,
              path,
            },
      );
      continue;
    }

    if (rate.pricingMode === 'derived_per_person') {
      // A per-person price is a share of the room price (at most half, for a double).
      // One that reaches the whole room price cannot be right, and priced per person it
      // would charge every guest the full room: 2x to 4x too much. Blocking, so it can
      // never be published by acknowledging warnings.
      const roomMinor = rate.roomPriceMinor;
      const notBelowRoom =
        roomMinor > 0
          ? OCCUPANCIES.filter(([key]) => {
              const printed = rate.perPersonMinor[key];
              return printed !== null && printed >= roomMinor;
            }).map(([key]) => key)
          : [];
      if (notBelowRoom.length > 0) {
        const figures = notBelowRoom
          .map((key) => `${key} (SAR ${sar(rate.perPersonMinor[key] as number)})`)
          .join(', ');
        blocking.push({
          code: 'per_person_not_below_room',
          message: `"${rate.label}": ${figures} ${notBelowRoom.length === 1 ? 'is' : 'are'} not below the room price of SAR ${sar(roomMinor)}. A per-person price must be a share of the room price. If this hotel is priced per room, set its pricing mode to "Per room"; otherwise check the figure against the sheet.`,
          path,
        });
      }

      for (const [key, occupancy] of OCCUPANCIES) {
        const printed = rate.perPersonMinor[key];
        if (printed === null || printed <= 0 || rate.roomPriceMinor <= 0) continue;
        // Already reported as blocking above; no second, weaker message for the same figure.
        if ((notBelowRoom as readonly string[]).includes(key)) continue;
        const expected = perPersonCeilMinor(rate.roomPriceMinor, occupancy);
        if (Math.abs(printed - expected) > ONE_SAR) {
          warnings.push({
            code: 'derived_mismatch',
            message: `"${rate.label}" ${key}: printed ${sar(printed)}, but room ${sar(rate.roomPriceMinor)} ÷ ${occupancy} gives ${sar(expected)}.`,
            path,
          });
        }
      }
    } else {
      // Per-person figures beside a room price are informational. If they sit in the wrong
      // occupancy column a reviewer is misled, so ask for a check. Nothing is changed and
      // nothing is blocked: the price comes from the room figure alone.
      const occupancy = checkFlatOccupancies(rate.roomPriceMinor, rate.perPersonMinor);
      if (occupancy) {
        const found = occupancy.suspect
          .map((s) => `${s.occupancy} (SAR ${sar(s.figureMinor)})`)
          .join(', ');
        const expected = occupancy.suspect
          .map((s) => `${s.occupancy} ${sar(s.expectedMinor)}`)
          .join(', ');
        warnings.push({
          code: 'flat_occupancy_suspect',
          message: `"${rate.label}" is priced per room (SAR ${sar(rate.roomPriceMinor)}), but these per-person figures do not fit that room price: ${found}. Room price ÷ occupancy would give ${expected}.${occupancy.shiftedLeft ? ' The figures look shifted one column to the left.' : ''} Check them against the sheet. They were stored exactly as read, and the price is not affected because this hotel is priced per room.`,
          path,
        });
      }
      if (rate.hotelId && !input.knownFlatHotelIds.has(rate.hotelId)) {
        warnings.push({
          code: 'flat_first_seen',
          message: `"${rate.label}" is priced per room (${sar(rate.roomPriceMinor)} a night whatever the occupancy) for the first time. Confirm that is what the sheet means.`,
          path,
        });
      }
    }

    const before = rate.hotelId ? referenceRoom.get(rate.hotelId) : undefined;
    if (before !== undefined && before > 0 && rate.roomPriceMinor > 0) {
      const change = Math.abs(rate.roomPriceMinor - before);
      if (change * 100 > before * PRICE_CHANGE_PERCENT) {
        warnings.push({
          code: 'price_change',
          message: `"${rate.label}" room price is ${sar(rate.roomPriceMinor)}; it was ${sar(before)} in "${reference?.packName ?? 'the previous pack'}" (more than ${PRICE_CHANGE_PERCENT}% different).`,
          path,
        });
      }
    }
  }

  // --- what updating the replaced pack keeps, drops or turns back ----------------
  const sheetDate = (issueDate: string | null) =>
    issueDate ? `sheet dated ${issueDate}` : 'a sheet with no issue date';
  for (const rate of rates) {
    if (!rate.keptFrom) continue;
    warnings.push({
      code: 'price_kept_from_earlier',
      message: `"${rate.label}" was not matched in the new sheet, so its earlier price is kept (${sheetDate(rate.keptFrom.issueDate)}). Check the new sheet really leaves it out, or remove the row.`,
      path: `rate:${rate.id}`,
    });
  }
  if (input.visaKeptFrom) {
    warnings.push({
      code: 'visa_kept_from_earlier',
      message: `No visa prices were read from the new sheet, so the earlier ones are kept (${sheetDate(input.visaKeptFrom.issueDate)}). Check them against the new sheet.`,
      path: 'visa',
    });
  }
  const { replaced } = input;
  if (replaced) {
    const present = new Set(rates.map((rate) => rate.hotelId));
    for (const hotel of replaced.hotels) {
      if (present.has(hotel.id)) continue;
      warnings.push({
        code: 'hotel_would_be_removed',
        message: `"${hotel.name}" is in "${replaced.packName}" but has no linked row here, so publishing would remove it.`,
        path: 'header',
      });
    }
    if (replaced.newerThan && pack.issueDate && pack.issueDate < replaced.newerThan) {
      warnings.push({
        code: 'older_than_replaced',
        message: `This sheet (${pack.issueDate}) is older than the one it would replace (${replaced.newerThan}). Check you uploaded the current one.`,
        path: 'header',
      });
    }
  }

  // Rows that name the same hotel but carry different prices: one of them is wrong, and the system
  // will not guess which. Show every row and price; staff remove the wrong one.
  for (const conflict of findClaimConflicts(rates)) {
    const first = conflict.rows[0];
    blocking.push({
      code: 'hotel_claim_conflict',
      message: `${conflict.rows.length} rows match the same hotel but carry different prices: ${conflict.rows
        .map((row) => `"${row.name}" (${row.price})`)
        .join(
          '; ',
        )}. The system did not pick one. Remove the rows that do not belong to this hotel, then link the right one.`,
      path: first ? `rate:${first.id}` : undefined,
    });
  }

  if (reference && Math.abs(rates.length - reference.rates.length) > HOTEL_COUNT_TOLERANCE) {
    warnings.push({
      code: 'hotel_count_changed',
      message: `This pack has ${rates.length} hotels; "${reference.packName}" had ${reference.rates.length}.`,
      path: 'header',
    });
  }

  return { blocking, warnings };
}
