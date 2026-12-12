import type { PerPersonMinor, PricingMode } from '@marafiq/shared';

/**
 * Several rows of one pack can name the same hotel. Two very different things
 * cause it:
 *
 *  - the model split one printed line that names two hotels into two rows. They
 *    carry the same prices, so they are the same row twice;
 *  - two different printed lines both resolve to the hotel (a wrong alias, a
 *    mistaken link). They carry different prices, and one of them is wrong.
 *
 * The old rule linked whichever row came first on the sheet and quietly dropped
 * the link on the rest. In the second case that silently chose a price. Now the
 * system only auto-links when the claimants agree; when they disagree it links
 * none of them and shows staff every price.
 */
export interface PricedRow {
  pricingMode: PricingMode;
  roomPriceMinor: number | null;
  perPersonMinor: PerPersonMinor;
}

export const priceSignature = (row: PricedRow): string =>
  JSON.stringify([
    row.pricingMode,
    row.roomPriceMinor,
    row.perPersonMinor.quint,
    row.perPersonMinor.quad,
    row.perPersonMinor.triple,
    row.perPersonMinor.double,
  ]);

const sar = (minor: number): string => `SAR ${minor / 100}`;

/** A row's price in a few words, for messages. */
export function describePrice(row: PricedRow): string {
  if (row.pricingMode === 'on_request') return 'on request';
  if (row.roomPriceMinor === null) return 'no room price';
  if (row.pricingMode === 'flat_per_room') return `${sar(row.roomPriceMinor)} per room`;
  const figures = (['quint', 'quad', 'triple', 'double'] as const)
    .filter((key) => row.perPersonMinor[key] !== null)
    .map((key) => `${key} ${(row.perPersonMinor[key] as number) / 100}`);
  return `room ${sar(row.roomPriceMinor)}${figures.length ? `; per person ${figures.join(', ')}` : ''}`;
}

export type ClaimOutcome =
  /** Names no hotel exactly. */
  | 'none'
  /** The only row naming its hotel. */
  | 'single'
  /** Several rows name the hotel and agree on the price: this is the first, and it is linked. */
  | 'first'
  /** The same, but a later row: the same row again, left unlinked for staff to remove. */
  | 'duplicate'
  /** Several rows name the hotel and disagree: none is linked. */
  | 'conflict';

/** Decides, for each row in sheet order, whether it may be linked to the hotel it names. */
export function resolveHotelClaims(
  rows: readonly { hotelId: string | null; signature: string }[],
): ClaimOutcome[] {
  const byHotel = new Map<string, number[]>();
  rows.forEach((row, index) => {
    if (row.hotelId === null) return;
    byHotel.set(row.hotelId, [...(byHotel.get(row.hotelId) ?? []), index]);
  });

  return rows.map((row, index): ClaimOutcome => {
    if (row.hotelId === null) return 'none';
    const claimants = byHotel.get(row.hotelId) ?? [index];
    if (claimants.length === 1) return 'single';
    const agree = new Set(claimants.map((i) => rows[i]?.signature)).size === 1;
    if (!agree) return 'conflict';
    return claimants[0] === index ? 'first' : 'duplicate';
  });
}

export interface ClaimingRow extends PricedRow {
  id: string;
  hotelId: string | null;
  suggestedHotelId?: string | null;
  printedName?: string;
  label: string;
}

export interface ClaimConflict {
  rows: { id: string; name: string; price: string }[];
}

/**
 * Hotels claimed (linked, or offered as the match) by several rows that carry
 * different prices. Rows that agree are not a conflict: they are the same row
 * twice, which the duplicate and unconfirmed-hotel rules already handle.
 */
export function findClaimConflicts(rows: readonly ClaimingRow[]): ClaimConflict[] {
  const byHotel = new Map<string, ClaimingRow[]>();
  for (const row of rows) {
    const claimed = row.hotelId ?? row.suggestedHotelId ?? null;
    if (claimed === null) continue;
    byHotel.set(claimed, [...(byHotel.get(claimed) ?? []), row]);
  }
  const conflicts: ClaimConflict[] = [];
  for (const claimants of byHotel.values()) {
    if (claimants.length < 2) continue;
    if (new Set(claimants.map(priceSignature)).size < 2) continue;
    conflicts.push({
      rows: claimants.map((row) => ({
        id: row.id,
        name: row.printedName ?? row.label,
        price: describePrice(row),
      })),
    });
  }
  return conflicts;
}
