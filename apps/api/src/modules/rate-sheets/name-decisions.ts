/**
 * Reading staff name decisions: which rows they apply to, and whether a recorded one still
 * matches what it was made on. Writes nothing (name-decision.service.ts records them).
 */
import type { NameDecisionStaleReason, NameDecisionView } from '@marafiq/shared';
import { HotelModel } from '../hotels/hotel.model.js';
import { NameDecisionModel, type NameDecisionDoc } from './name-decision.model.js';
import { SourceDocumentModel, type HotelRateDoc, type RatePackageDoc } from './rate-sheet.model.js';
import { splitJoinedName } from './shared-names.js';
import { cropBoxFor, type SourceInspection } from './source-inspection.js';

interface NamedRow {
  printed?: {
    name?: string | null;
    sourceText?: string | null;
    sharedWith?: string[] | null;
  } | null;
  extracted?: unknown;
}

const extractedNames = (row: NamedRow) =>
  row.extracted as { nameAsRead?: string; sharedNames?: { status?: string } } | null | undefined;

/** True when the printed name is itself a "/"-joined list that nobody can take as one hotel. */
export const isJoinedName = (name: string): boolean => splitJoinedName(name).length > 1;

/** Rows whose name may stand for more than one hotel. Others have nothing to decide. */
export function isNameInQuestion(row: NamedRow): boolean {
  return (
    Boolean(row.printed?.sourceText) ||
    (row.printed?.sharedWith?.length ?? 0) > 0 ||
    isJoinedName(row.printed?.name ?? '') ||
    extractedNames(row)?.sharedNames?.status === 'unclear'
  );
}

export const printedTextOf = (row: NamedRow): string =>
  row.printed?.sourceText ?? row.printed?.name ?? '';

export interface DecisionEvidence extends SourceInspection {
  documentId: string;
}

const evidenceOf = (decision: NameDecisionDoc): DecisionEvidence =>
  decision.evidence as DecisionEvidence;

const sameBox = (evidence: DecisionEvidence, extracted: unknown): boolean => {
  const now = cropBoxFor(extracted);
  if (!now) return false;
  const { page, ...box } = now;
  return (
    page === evidence.page &&
    (Object.keys(box) as (keyof typeof box)[]).every((key) => box[key] === evidence.box[key])
  );
};

interface StalenessFacts {
  sourceDocumentId: string;
  documentSha256: string | null;
  /** Hotels among the chosen that are still approved in the row's city. */
  approved: Set<string>;
  /** Hotels that some other row of the same pack is linked to (not counting this row's own copies). */
  linkedElsewhere: Set<string>;
  /** Hotels linked to copies made from this row by "each". */
  linkedCopies: Set<string>;
}

/** Why a decision in force no longer matches its evidence, or null when it still does. */
export function staleReason(
  rate: HotelRateDoc,
  decision: NameDecisionDoc,
  facts: StalenessFacts,
): NameDecisionStaleReason | null {
  const evidence = evidenceOf(decision);
  if (
    evidence.documentId !== facts.sourceDocumentId ||
    evidence.documentSha256 !== facts.documentSha256
  ) {
    return 'source_changed';
  }
  if (!sameBox(evidence, rate.extracted)) return 'crop_changed';
  if (decision.printedText !== printedTextOf(rate)) return 'text_changed';
  const chosen = decision.hotels.map((hotel) => String(hotel.id));
  if (chosen.some((hotelId) => !facts.approved.has(hotelId))) return 'hotel_changed';
  if (!rate.hotelId || !chosen.includes(String(rate.hotelId))) return 'link_changed';
  if (
    decision.decision === 'each' &&
    chosen.some((hotelId) => hotelId !== String(rate.hotelId) && !facts.linkedCopies.has(hotelId))
  ) {
    return 'link_changed';
  }
  if (chosen.some((hotelId) => facts.linkedElsewhere.has(hotelId))) return 'duplicate_row';
  return null;
}

export interface RowNameDecision {
  view: NameDecisionView;
  /** The decision in force with its current standing; null when none or reversed. */
  active: { decision: 'shared' | 'each' | 'one_hotel'; hotelNames: string[] } | null;
  /** The record to verify again before publishing. */
  current: NameDecisionDoc | null;
}

const toEntry = (decision: NameDecisionDoc) => {
  const evidence = evidenceOf(decision);
  return {
    id: String(decision._id),
    decision: decision.decision,
    hotels: decision.hotels.map((hotel) => ({ id: String(hotel.id), name: hotel.name ?? '' })),
    reason: decision.reason,
    byName: decision.byName ?? null,
    at: decision.at.toISOString(),
    page: evidence.page,
    cropSha256: evidence.cropSha256,
    documentSha256: evidence.documentSha256,
    printedText: decision.printedText,
  };
};

/**
 * The standing of every row of a pack whose name is in question, keyed by row id. One database
 * call at a time: this also runs inside rate changes.
 */
export async function loadNameDecisions(
  pack: RatePackageDoc,
  rates: HotelRateDoc[],
): Promise<Map<string, RowNameDecision>> {
  const asked = rates.filter((rate) => rate.nameDecisionId || isNameInQuestion(rate));
  const result = new Map<string, RowNameDecision>();
  if (asked.length === 0) return result;

  const currentIds = asked.flatMap((rate) => (rate.nameDecisionId ? [rate.nameDecisionId] : []));
  const currents = currentIds.length
    ? await NameDecisionModel.find({ _id: { $in: currentIds } })
    : [];
  const history = currents.length
    ? await NameDecisionModel.find({ rowKey: { $in: currents.map((d) => d.rowKey) } }).sort({
        at: -1,
        _id: -1,
      })
    : [];
  const source = currents.length
    ? await SourceDocumentModel.findById(pack.sourceDocumentId).select('sha256').lean()
    : null;
  const hotelIds = currents.flatMap((d) => d.hotels.map((hotel) => hotel.id));
  const hotels = hotelIds.length
    ? await HotelModel.find({ _id: { $in: hotelIds }, active: true, mergedIntoId: null })
        .select('city')
        .lean()
    : [];

  for (const rate of asked) {
    const current = currents.find((d) => String(d._id) === String(rate.nameDecisionId)) ?? null;
    const inForce = current && current.decision !== 'reversed' ? current : null;
    const stale = inForce
      ? staleReason(rate, inForce, {
          sourceDocumentId: String(pack.sourceDocumentId),
          documentSha256: source?.sha256 ?? null,
          approved: new Set(
            hotels.filter((h) => h.city === rate.printed?.city).map((h) => String(h._id)),
          ),
          linkedElsewhere: new Set(
            rates.flatMap((other) =>
              String(other._id) !== String(rate._id) &&
              String(other.splitFromId ?? '') !== String(rate._id) &&
              other.hotelId
                ? [String(other.hotelId)]
                : [],
            ),
          ),
          linkedCopies: new Set(
            rates.flatMap((other) =>
              String(other.splitFromId ?? '') === String(rate._id) && other.hotelId
                ? [String(other.hotelId)]
                : [],
            ),
          ),
        })
      : null;
    let state: NameDecisionView['state'] = 'unresolved';
    if (current) state = inForce ? (stale ? 'stale' : 'decided') : 'reversed';
    result.set(String(rate._id), {
      current: inForce,
      active:
        inForce && !stale
          ? {
              decision: inForce.decision as 'shared' | 'each' | 'one_hotel',
              hotelNames: inForce.hotels.map((hotel) => hotel.name ?? ''),
            }
          : null,
      view: {
        state,
        staleReason: stale,
        canDecide: !rate.carried && cropBoxFor(rate.extracted) !== null,
        printedText: printedTextOf(rate),
        names: splitJoinedName(rate.printed?.name ?? ''),
        nameAsRead: extractedNames(rate)?.nameAsRead ?? null,
        history: history
          .filter((d) => current && String(d.rowKey) === String(current.rowKey))
          .map(toEntry),
      },
    });
  }
  return result;
}
