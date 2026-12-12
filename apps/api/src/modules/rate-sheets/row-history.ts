import type {
  ExtractedRowView,
  IngestedRowView,
  PerPersonMinor,
  PricingMode,
} from '@marafiq/shared';

/**
 * The review screen's three views of one row: what the model returned, what the
 * system stored from it at ingestion, and (the row's own fields) what is stored
 * now. This turns the first two, as kept on the row, into the API view and says
 * in plain words what the system changed in between. Pure: no database.
 */
const OCCUPANCIES = ['quint', 'quad', 'triple', 'double'] as const;
const MODES: readonly string[] = ['derived_per_person', 'flat_per_room', 'on_request'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const amount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const mode = (value: unknown): PricingMode | null =>
  typeof value === 'string' && MODES.includes(value) ? (value as PricingMode) : null;
const sar = (major: number): string => `SAR ${major}`;
const sarFromMinor = (minor: number): string => sar(minor / 100);

export function toExtractedView(value: unknown): ExtractedRowView | null {
  if (!isRecord(value)) return null;
  const perPerson = isRecord(value.perPerson) ? value.perPerson : {};
  return {
    pricingMode: mode(value.pricingMode),
    room: amount(value.room),
    perPerson: {
      quint: amount(perPerson.quint),
      quad: amount(perPerson.quad),
      triple: amount(perPerson.triple),
      double: amount(perPerson.double),
    },
    flatNote: typeof value.flatNote === 'string' ? value.flatNote : null,
  };
}

export function toIngestedView(value: unknown): IngestedRowView | null {
  if (!isRecord(value)) return null;
  const perPerson = isRecord(value.perPersonMinor) ? value.perPersonMinor : {};
  const perPersonMinor: PerPersonMinor = {
    quint: amount(perPerson.quint),
    quad: amount(perPerson.quad),
    triple: amount(perPerson.triple),
    double: amount(perPerson.double),
  };
  return {
    pricingMode: mode(value.pricingMode),
    roomPriceMinor: amount(value.roomPriceMinor),
    perPersonMinor,
  };
}

/** Plain-language list of what the system did between the model's answer and what it stored. */
export function describeSystemChanges(
  extracted: ExtractedRowView | null,
  ingested: IngestedRowView | null,
): string[] {
  if (!extracted || !ingested) return [];
  const changes: string[] = [];

  if (extracted.pricingMode === 'on_request') {
    const hadFigures =
      extracted.room !== null || OCCUPANCIES.some((key) => extracted.perPerson[key] !== null);
    if (hadFigures)
      changes.push('Figures were not stored, because this row is marked "on request".');
    return changes;
  }

  if (extracted.room !== null && ingested.roomPriceMinor === null) {
    changes.push(`Room price ${sar(extracted.room)} was not stored (it is not a valid amount).`);
  } else if (
    extracted.room !== null &&
    ingested.roomPriceMinor !== null &&
    Math.round(extracted.room * 100) !== ingested.roomPriceMinor
  ) {
    changes.push(
      `Room price ${sar(extracted.room)} was stored as ${sarFromMinor(ingested.roomPriceMinor)}.`,
    );
  }

  for (const key of OCCUPANCIES) {
    const raw = extracted.perPerson[key];
    const stored = ingested.perPersonMinor[key];
    if (raw === null) continue;
    if (stored === null) {
      changes.push(
        extracted.room !== null && raw === extracted.room
          ? `${key}: ${sar(raw)} was not stored, because it only repeated the room price.`
          : `${key}: ${sar(raw)} was not stored (it is not a valid amount).`,
      );
    } else if (Math.round(raw * 100) !== stored) {
      changes.push(`${key}: ${sar(raw)} was stored as ${sarFromMinor(stored)}.`);
    }
  }
  return changes;
}

/** The three optional fields the review API adds to a row. */
export function describeRowHistory(
  extractedRaw: unknown,
  ingestedRaw: unknown,
): {
  extracted: ExtractedRowView | null;
  ingested: IngestedRowView | null;
  systemChanges: string[];
} {
  const extracted = toExtractedView(extractedRaw);
  const ingested = toIngestedView(ingestedRaw);
  return { extracted, ingested, systemChanges: describeSystemChanges(extracted, ingested) };
}
