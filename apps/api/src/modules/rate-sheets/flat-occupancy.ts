import { perPersonCeilMinor, type PerPersonMinor } from '@marafiq/shared';

/**
 * A flat-room or room-basis hotel is priced from its ROOM figure alone. Some
 * sheets also print per-person figures beside it (for example 185 / 247 / 370
 * for a room of 740). When those figures sit in the wrong occupancy column the
 * price is unaffected, but a reviewer reading "quint 185" would be misled. A
 * model has been seen to shift such a row one column to the left.
 *
 * This only looks. It never corrects anything.
 *
 * A figure is fine ("consistent") when it is one of the conventions suppliers
 * really use:
 *  - empty (null): a ROOM BASIS cell holds a label, not a price;
 *  - exactly the room price, printed under every column;
 *  - room price ÷ that column's occupancy (5, 4, 3, 2, rounded up), give or take
 *    SAR 1 for the supplier's own rounding.
 * Anything else, in a column of its own, needs a person to check it.
 */
const OCCUPANCIES = [
  ['quint', 5],
  ['quad', 4],
  ['triple', 3],
  ['double', 2],
] as const;

type Occupancy = (typeof OCCUPANCIES)[number][0];

const ONE_SAR = 100;
const near = (a: number, b: number): boolean => Math.abs(a - b) <= ONE_SAR;

export interface FlatOccupancyFinding {
  /** Only the figures that do not fit, with what room ÷ occupancy would give. */
  suspect: { occupancy: Occupancy; figureMinor: number; expectedMinor: number }[];
  /** True when every figure fits the column to its right: they all moved one place left. */
  shiftedLeft: boolean;
}

export function checkFlatOccupancies(
  roomMinor: number | null,
  perPersonMinor: PerPersonMinor,
): FlatOccupancyFinding | null {
  if (roomMinor === null || roomMinor <= 0) return null;

  const figures = OCCUPANCIES.flatMap(([occupancy, persons], index) => {
    const figureMinor = perPersonMinor[occupancy];
    // Non-positive amounts are reported by their own rule.
    return figureMinor !== null && figureMinor > 0
      ? [{ occupancy, persons, index, figureMinor }]
      : [];
  });

  const fitsOwnColumn = (f: (typeof figures)[number]): boolean =>
    f.figureMinor === roomMinor || near(f.figureMinor, perPersonCeilMinor(roomMinor, f.persons));

  const suspect = figures.filter((f) => !fitsOwnColumn(f));
  if (suspect.length === 0) return null;

  // Would every figure fit if it were read one column to the right? The last column has no
  // neighbour, so a figure there fits only if it is the room price itself (the ROOM figure
  // that slid into "double").
  const shiftedLeft = figures.every((f) => {
    const next = OCCUPANCIES[f.index + 1];
    if (f.figureMinor === roomMinor) return true;
    return next !== undefined && near(f.figureMinor, perPersonCeilMinor(roomMinor, next[1]));
  });

  return {
    suspect: suspect.map((f) => ({
      occupancy: f.occupancy,
      figureMinor: f.figureMinor,
      expectedMinor: perPersonCeilMinor(roomMinor, f.persons),
    })),
    shiftedLeft,
  };
}
