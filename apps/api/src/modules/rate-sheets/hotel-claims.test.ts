/** Several rows naming one hotel: agree -> one row printed twice; disagree -> a conflict, never a silent pick. */
import { describe, expect, it } from 'vitest';
import {
  describePrice,
  findClaimConflicts,
  priceSignature,
  resolveHotelClaims,
  type ClaimingRow,
  type PricedRow,
} from './hotel-claims.js';

const SAR = (n: number) => n * 100;
const derived = (room: number, [q5, q4, q3, q2]: number[]): PricedRow => ({
  pricingMode: 'derived_per_person',
  roomPriceMinor: SAR(room),
  perPersonMinor: { quint: SAR(q5!), quad: SAR(q4!), triple: SAR(q3!), double: SAR(q2!) },
});
const flat = (room: number): PricedRow => ({
  pricingMode: 'flat_per_room',
  roomPriceMinor: SAR(room),
  perPersonMinor: { quint: null, quad: null, triple: null, double: null },
});
const onRequest: PricedRow = {
  pricingMode: 'on_request',
  roomPriceMinor: null,
  perPersonMinor: { quint: null, quad: null, triple: null, double: null },
};
const claim = (hotelId: string | null, row: PricedRow) => ({
  hotelId,
  signature: priceSignature(row),
});

const WILLOW_LINE = derived(383, [77, 96, 128, 192]); // one printed line
const CEDAR_LINE = derived(563, [113, 141, 188, 282]); // another, at a different price

describe('resolveHotelClaims', () => {
  it('a hotel named by one row links', () => {
    expect(resolveHotelClaims([claim('A', WILLOW_LINE), claim('B', CEDAR_LINE)])).toEqual([
      'single',
      'single',
    ]);
  });

  it('a row that names no hotel stays unlinked', () => {
    expect(resolveHotelClaims([claim(null, WILLOW_LINE)])).toEqual(['none']);
  });

  it('rows that agree on the price are one row printed twice: the first links, the rest are duplicates', () => {
    // Two halves of one printed line, returned as two rows.
    expect(resolveHotelClaims([claim('B', CEDAR_LINE), claim('B', CEDAR_LINE)])).toEqual([
      'first',
      'duplicate',
    ]);
    expect(
      resolveHotelClaims([claim('K', flat(740)), claim('K', flat(740)), claim('K', flat(740))]),
    ).toEqual(['first', 'duplicate', 'duplicate']);
  });

  it('rows that disagree on the price link NONE of them (no first-wins)', () => {
    // Another hotel's line comes first, the real one second. Both resolve to the same hotel.
    const result = resolveHotelClaims([claim('B', WILLOW_LINE), claim('B', CEDAR_LINE)]);
    expect(result).toEqual(['conflict', 'conflict']);
    expect(result).not.toContain('first'); // the old rule would have linked the first row
  });

  it('a conflict does not disturb unrelated hotels around it', () => {
    const rows = [
      claim('A', WILLOW_LINE),
      claim('B', WILLOW_LINE),
      claim('B', CEDAR_LINE),
      claim('C', flat(643)),
    ];
    expect(resolveHotelClaims(rows)).toEqual(['single', 'conflict', 'conflict', 'single']);
  });

  it('identical-looking prices in different modes are a conflict', () => {
    expect(resolveHotelClaims([claim('K', flat(421)), claim('K', onRequest)])).toEqual([
      'conflict',
      'conflict',
    ]);
  });
});

describe('findClaimConflicts', () => {
  const row = (
    id: string,
    name: string,
    hotel: string | null,
    suggested: string | null,
    price: PricedRow,
  ): ClaimingRow => ({
    id,
    label: name,
    printedName: name,
    hotelId: hotel,
    suggestedHotelId: suggested,
    ...price,
  });

  it('lists every row that claims the hotel, with its name and price', () => {
    const conflicts = findClaimConflicts([
      row('r5', 'BIRCH ANNEX-3', null, 'B', WILLOW_LINE),
      row('r8', 'CEDAR TEST LODGE', null, 'B', CEDAR_LINE),
      row('r1', 'JUNIPER SPECIMEN', 'Q', null, derived(263, [53, 66, 88, 132])),
    ]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.rows).toEqual([
      {
        id: 'r5',
        name: 'BIRCH ANNEX-3',
        price: 'room SAR 383; per person quint 77, quad 96, triple 128, double 192',
      },
      {
        id: 'r8',
        name: 'CEDAR TEST LODGE',
        price: 'room SAR 563; per person quint 113, quad 141, triple 188, double 282',
      },
    ]);
  });

  it('counts a linked row and an unlinked row that is offered the same hotel', () => {
    expect(
      findClaimConflicts([
        row('a', 'X', 'H', null, flat(421)),
        row('b', 'Y', null, 'H', flat(468)),
      ]),
    ).toHaveLength(1);
  });

  it("is silent when the rows agree (that is the duplicate rule's job)", () => {
    expect(
      findClaimConflicts([
        row('a', 'X', 'H', null, flat(421)),
        row('b', 'Y', null, 'H', flat(421)),
      ]),
    ).toEqual([]);
  });

  it('is silent for rows that name different hotels or none', () => {
    expect(
      findClaimConflicts([
        row('a', 'X', 'H1', null, flat(421)),
        row('b', 'Y', 'H2', null, flat(468)),
      ]),
    ).toEqual([]);
    expect(
      findClaimConflicts([
        row('a', 'X', null, null, flat(421)),
        row('b', 'Y', null, null, flat(468)),
      ]),
    ).toEqual([]);
  });
});

describe('describePrice', () => {
  it('says what each kind of row costs, in a few words', () => {
    expect(describePrice(flat(740))).toBe('SAR 740 per room');
    expect(describePrice(onRequest)).toBe('on request');
    expect(describePrice(derived(263, [53, 66, 88, 132]))).toBe(
      'room SAR 263; per person quint 53, quad 66, triple 88, double 132',
    );
    expect(describePrice({ ...flat(0), roomPriceMinor: null })).toBe('no room price');
  });
});
