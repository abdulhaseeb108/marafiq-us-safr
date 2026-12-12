/**
 * Suspicious occupancy figures on flat-room / room-basis rows: a non-blocking
 * warning, never a correction. All figures are invented. They model a room-basis
 * row, where the quint cell holds a label and the prices sit under quad, triple,
 * double and room.
 */
import type { PerPersonMinor } from '@marafiq/shared';
import { describe, expect, it } from 'vitest';
import { checkFlatOccupancies } from './flat-occupancy.js';
import { validatePackage, type ValidationInput } from './validation.js';

const SAR = (n: number) => n * 100;
const pp = (
  quint: number | null,
  quad: number | null,
  triple: number | null,
  double: number | null,
): PerPersonMinor => ({
  quint: quint === null ? null : SAR(quint),
  quad: quad === null ? null : SAR(quad),
  triple: triple === null ? null : SAR(triple),
  double: double === null ? null : SAR(double),
});
const occupancies = (room: number, figures: PerPersonMinor) =>
  checkFlatOccupancies(SAR(room), figures)?.suspect.map((s) => s.occupancy);

describe('checkFlatOccupancies: what is fine', () => {
  it('correctly aligned room-basis rows, including ones that need rounding up', () => {
    expect(checkFlatOccupancies(SAR(740), pp(null, 185, 247, 370))).toBeNull();
    expect(checkFlatOccupancies(SAR(1130), pp(null, 283, 377, 565))).toBeNull();
    expect(checkFlatOccupancies(SAR(455), pp(null, 114, 152, 228))).toBeNull();
  });

  it('a room price printed under every column, with or without a quint figure', () => {
    expect(checkFlatOccupancies(SAR(643), pp(643, 643, 643, 643))).toBeNull();
    expect(checkFlatOccupancies(SAR(421), pp(null, 421, 421, 421))).toBeNull();
    expect(checkFlatOccupancies(SAR(139), pp(139, 139, 139, 139))).toBeNull();
  });

  it('no figures at all, or only some of them', () => {
    expect(checkFlatOccupancies(SAR(740), pp(null, null, null, null))).toBeNull();
    expect(checkFlatOccupancies(SAR(740), pp(null, null, null, 370))).toBeNull(); // only the double printed
    expect(checkFlatOccupancies(SAR(643), pp(null, 643, null, null))).toBeNull(); // only quad, as the room price
  });

  it("allows the supplier's own rounding of SAR 1 either way", () => {
    expect(checkFlatOccupancies(SAR(455), pp(null, 113, 153, 227))).toBeNull(); // 114 / 152 / 228 give or take 1
  });

  it('has nothing to compare against without a usable room price, and ignores zero figures', () => {
    expect(checkFlatOccupancies(null, pp(null, 185, 247, 370))).toBeNull();
    expect(checkFlatOccupancies(0, pp(null, 185, 247, 370))).toBeNull();
    expect(checkFlatOccupancies(SAR(740), pp(null, 0, 247, 370))).toBeNull(); // zero is the non-positive rule's job
  });
});

describe('checkFlatOccupancies: what needs a person to look', () => {
  it('a whole row moved one column to the left', () => {
    // As returned: each share one column early, and the ROOM figure 740 in double.
    const raw = checkFlatOccupancies(SAR(740), pp(185, 247, 370, 740));
    expect(raw?.shiftedLeft).toBe(true);
    expect(raw?.suspect).toEqual([
      { occupancy: 'quint', figureMinor: SAR(185), expectedMinor: SAR(148) },
      { occupancy: 'quad', figureMinor: SAR(247), expectedMinor: SAR(185) },
      { occupancy: 'triple', figureMinor: SAR(370), expectedMinor: SAR(247) },
    ]);
    // As stored after the room-price repeat in "double" was removed: still caught.
    const stored = checkFlatOccupancies(SAR(740), pp(185, 247, 370, null));
    expect(stored?.shiftedLeft).toBe(true);
    expect(stored?.suspect.map((s) => s.occupancy)).toEqual(['quint', 'quad', 'triple']);
  });

  it('the same defect at other prices', () => {
    expect(occupancies(1130, pp(283, 377, 565, null))).toEqual(['quint', 'quad', 'triple']);
    expect(checkFlatOccupancies(SAR(1130), pp(283, 377, 565, 1130))?.shiftedLeft).toBe(true);
    expect(occupancies(455, pp(114, 152, 228, null))).toEqual(['quint', 'quad', 'triple']);
    expect(checkFlatOccupancies(SAR(455), pp(114, 152, 228, 455))?.shiftedLeft).toBe(true);
  });

  it('holds for every room price from SAR 60 to 3000: aligned and repeated rows pass, shifted rows are caught', () => {
    const wrong: string[] = [];
    for (let room = 60; room <= 3000; room += 1) {
      const [five, four, three, two] = [5, 4, 3, 2].map((n) => Math.ceil(room / n)) as [
        number,
        number,
        number,
        number,
      ];
      const fine = [
        pp(five, four, three, two),
        pp(null, four, three, two),
        pp(room, room, room, room),
        pp(null, room, room, room),
      ];
      if (fine.some((row) => checkFlatOccupancies(SAR(room), row) !== null)) {
        wrong.push(`false warning at ${room}`);
      }
      const shifted = checkFlatOccupancies(SAR(room), pp(four, three, two, room));
      if (!shifted?.shiftedLeft || shifted.suspect.length !== 3) wrong.push(`missed at ${room}`);
    }
    expect(wrong).toEqual([]);
  });

  it('an unrelated wrong figure is flagged, but not described as a shift', () => {
    const result = checkFlatOccupancies(SAR(740), pp(null, 170, 247, 370));
    expect(result?.suspect).toEqual([
      { occupancy: 'quad', figureMinor: SAR(170), expectedMinor: SAR(185) },
    ]);
    expect(result?.shiftedLeft).toBe(false);
  });

  it('a figure two riyals out is beyond the supplier-rounding allowance', () => {
    expect(occupancies(455, pp(null, 112, 152, 228))).toEqual(['quad']);
  });

  it('reports only the occupancies that do not fit', () => {
    expect(occupancies(740, pp(null, 185, 300, 370))).toEqual(['triple']);
  });
});

// --- through the validator -----------------------------------------------------------

type Rate = ValidationInput['rates'][number];
const H1 = '64b7f0c2a1b2c3d4e5f60001';
const flatRate = (overrides: Partial<Rate> = {}): Rate => ({
  id: 'r1',
  hotelId: H1,
  label: 'Granite Pilot Inn',
  pricingMode: 'flat_per_room',
  roomPriceMinor: SAR(740),
  perPersonMinor: pp(null, 185, 247, 370),
  confidence: 0.99,
  edited: false,
  ...overrides,
});
const input = (rates: Rate[], known = true): ValidationInput => ({
  pack: {
    id: 'p1',
    nightFrom: '2027-05-03',
    nightTo: '2027-05-21',
    currency: 'SAR',
    issueDate: '2026-11-02',
    seasonLabel: 'Test season A',
    supersedesId: null,
  },
  rates,
  visa: {
    directPerPersonMinor: SAR(610),
    indirectByGroupSizeMinor: { '1': SAR(790), '2': SAR(760), '3': SAR(730), '4': SAR(705) },
    infantMinor: SAR(515),
    appliesNote: null,
  },
  others: [],
  knownFlatHotelIds: new Set(known ? [H1] : []),
  today: '2026-11-24',
});
const codes = (list: { code: string }[]) => list.map((i) => i.code);

describe('flat_occupancy_suspect in the validator', () => {
  it('a correct room-basis row raises nothing', () => {
    expect(validatePackage(input([flatRate()]))).toEqual({ blocking: [], warnings: [] });
  });

  it('the shifted row gets one warning that names the figures, the expected values and the shift', () => {
    const result = validatePackage(input([flatRate({ perPersonMinor: pp(185, 247, 370, null) })]));
    const warning = result.warnings.find((w) => w.code === 'flat_occupancy_suspect');
    expect(warning).toMatchObject({ path: 'rate:r1' });
    expect(warning?.message).toContain('quint (SAR 185), quad (SAR 247), triple (SAR 370)');
    expect(warning?.message).toContain('quint 148, quad 185, triple 247');
    expect(warning?.message).toContain('shifted one column to the left');
    expect(warning?.message).toContain('stored exactly as read');
    expect(warning?.message).toContain('price is not affected');
    expect(result.warnings.filter((w) => w.code === 'flat_occupancy_suspect')).toHaveLength(1);
  });

  it('never blocks: it is a warning, so the pack can still be published once it is acknowledged', () => {
    const result = validatePackage(input([flatRate({ perPersonMinor: pp(185, 247, 370, 740) })]));
    expect(result.blocking).toEqual([]);
    expect(codes(result.warnings)).toEqual(['flat_occupancy_suspect']);
  });

  it('does not change the figures it warns about', () => {
    const row = flatRate({ perPersonMinor: pp(185, 247, 370, null) });
    validatePackage(input([row]));
    expect(row.perPersonMinor).toEqual(pp(185, 247, 370, null));
  });

  it('can sit beside the first-time flat-room warning', () => {
    const result = validatePackage(
      input([flatRate({ perPersonMinor: pp(185, 247, 370, null) })], false),
    );
    expect(codes(result.warnings).sort()).toEqual(['flat_first_seen', 'flat_occupancy_suspect']);
  });

  it('a room price repeated under every column raises nothing', () => {
    expect(
      validatePackage(
        input([flatRate({ roomPriceMinor: SAR(643), perPersonMinor: pp(643, 643, 643, 643) })]),
      ),
    ).toEqual({
      blocking: [],
      warnings: [],
    });
  });

  it('is not applied to per-person rows (they have their own rule) or on-request rows', () => {
    const derived = validatePackage(
      input([
        flatRate({ pricingMode: 'derived_per_person', perPersonMinor: pp(185, 247, 370, null) }),
      ]),
    );
    expect(codes(derived.warnings)).not.toContain('flat_occupancy_suspect');
    const onRequest = validatePackage(
      input([
        flatRate({
          pricingMode: 'on_request',
          roomPriceMinor: null,
          perPersonMinor: pp(185, 247, 370, null),
        }),
      ]),
    );
    expect(onRequest).toEqual({ blocking: [], warnings: [] });
  });
});
