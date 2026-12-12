import {
  deriveFromCells,
  hasPriceEvidence,
  type ExtractedHotelRow,
  type PerPersonMinor,
  type PricingMode,
} from '@marafiq/shared';

/**
 * What is stored for a hotel row read from a sheet.
 *
 * When the reading includes the printed cells (cells.ts), the pricing mode and every figure come
 * from that text, not from the model's own mode and numbers: a figure is stored only if the
 * sheet prints it in that column. All five columns are kept as printed. Nothing is calculated,
 * dropped because it equals another column, or copied from another row. The model's own claim is
 * kept next to it on the row (`extracted`) and compared in source-evidence.ts.
 *
 * A row the sheet marks ON BOOKING / ON REQUEST stores no figure at all, whatever the model said.
 *
 * Without cells (an older answer, or a provider not asked for them) the model's mode and figures
 * are stored as before, except that a per-person figure is no longer dropped for equalling the
 * room price.
 */
export interface StoredFigures {
  pricingMode: PricingMode;
  roomPriceMinor: number | null;
  perPersonMinor: PerPersonMinor;
}

const NONE: PerPersonMinor = { quint: null, quad: null, triple: null, double: null };

export function storedFigures(
  row: ExtractedHotelRow,
  toMinor: (printed: number | null | undefined) => number | null,
): StoredFigures {
  if (row.cells && hasPriceEvidence(row.cells)) {
    const derived = deriveFromCells(row.cells);
    const pricingMode = derived.mode ?? row.pricingMode;
    if (pricingMode === 'on_request') {
      return { pricingMode, roomPriceMinor: null, perPersonMinor: { ...NONE } };
    }
    return {
      pricingMode,
      roomPriceMinor: toMinor(derived.room),
      perPersonMinor: {
        quint: toMinor(derived.perPerson.quint),
        quad: toMinor(derived.perPerson.quad),
        triple: toMinor(derived.perPerson.triple),
        double: toMinor(derived.perPerson.double),
      },
    };
  }
  if (row.pricingMode === 'on_request') {
    return { pricingMode: 'on_request', roomPriceMinor: null, perPersonMinor: { ...NONE } };
  }
  return {
    pricingMode: row.pricingMode,
    roomPriceMinor: toMinor(row.room),
    perPersonMinor: {
      quint: toMinor(row.perPerson.quint),
      quad: toMinor(row.perPerson.quad),
      triple: toMinor(row.perPerson.triple),
      double: toMinor(row.perPerson.double),
    },
  };
}
