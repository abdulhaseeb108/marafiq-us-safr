import type { PerPersonMinor, PricingMode } from '@marafiq/shared';

/**
 * A sheet that prints "200-SR" under every column of a flat-room hotel (Fundaq
 * Bilal, Al Kiswah Tower) has one price: the room price. A reader may copy that
 * figure into the per-person fields as well. Those copies are not per-person
 * prices (a per-person price in a shared room is a fraction of the room price),
 * and they would be priced as such if the row were ever treated as per-person.
 *
 * So, for a `flat_per_room` row only, a per-person amount that is exactly the
 * room price is stored as null. Everything else is left alone:
 *
 * - amounts that differ from the room price (Akabir Hijrah's printed 150 / 200 /
 *   300 beside a room price of 600) are real figures from the sheet and stay;
 * - null stays null;
 * - rows that are not `flat_per_room` are returned unchanged;
 * - with no usable room price there is nothing to compare against, so nothing
 *   changes.
 *
 * Pure and exact: amounts are halalas, compared with ===, and the input is
 * never modified. Used when a reading is turned into rows. Staff edits and
 * manual entry are not passed through it, and the original model answer is kept
 * on the source document (extractionRaw) for audit.
 */
export function normalizePerPersonMinor(
  pricingMode: PricingMode,
  roomPriceMinor: number | null,
  perPersonMinor: PerPersonMinor,
): PerPersonMinor {
  if (pricingMode !== 'flat_per_room' || roomPriceMinor === null || roomPriceMinor <= 0) {
    return { ...perPersonMinor };
  }
  const dropEcho = (amount: number | null): number | null =>
    amount === roomPriceMinor ? null : amount;
  return {
    quint: dropEcho(perPersonMinor.quint),
    quad: dropEcho(perPersonMinor.quad),
    triple: dropEcho(perPersonMinor.triple),
    double: dropEcho(perPersonMinor.double),
  };
}
