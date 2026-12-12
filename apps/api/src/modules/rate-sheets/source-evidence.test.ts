/**
 * What the sheet printed against what the model claimed and what is stored (source-evidence.ts),
 * and how those findings reach validation. Synthetic rows only; no database.
 */
import type { ExtractedRowView, PricingMode, SourceCells } from '@marafiq/shared';
import { describe, expect, it } from 'vitest';
import { compareWithSource, judgeSource } from './source-evidence.js';
import { validatePackage, type ValidationInput } from './validation.js';

const cells = (over: Partial<SourceCells> = {}): SourceCells => ({
  distance: null,
  quint: null,
  quad: null,
  triple: null,
  double: null,
  room: null,
  rowLabel: null,
  ...over,
});

/** What a model claimed for a row, in whole SAR as printed. */
const claim = (
  c: SourceCells,
  over: Omit<Partial<ExtractedRowView>, 'perPerson'> & {
    perPerson?: Partial<ExtractedRowView['perPerson']>;
  } = {},
): ExtractedRowView => ({
  cells: c,
  pricingMode: 'derived_per_person',
  room: null,
  flatNote: null,
  ...over,
  perPerson: { quint: null, quad: null, triple: null, double: null, ...over.perPerson },
});

const ALL = cells({ quint: '50', quad: '63', triple: '84', double: '125', room: '250' });
const ALL_CLAIM = claim(ALL, {
  room: 250,
  perPerson: { quint: 50, quad: 63, triple: 84, double: 125 },
});
const codes = (check: ReturnType<typeof compareWithSource>) =>
  check?.findings.map((f) => f.code) ?? [];

describe('compareWithSource', () => {
  it('finds nothing wrong with a row that matches its cells', () => {
    expect(compareWithSource(ALL_CLAIM, null)).toMatchObject({
      derivedMode: 'derived_per_person',
      findings: [],
    });
  });

  it('has nothing to compare for a row read without cells (older records)', () => {
    expect(compareWithSource({ ...ALL_CLAIM, cells: undefined }, null)).toBeNull();
    expect(compareWithSource(null, null)).toBeNull();
  });

  it('flags a numeric ROOM cell the model left empty', () => {
    const check = compareWithSource({ ...ALL_CLAIM, room: null }, null);
    expect(codes(check)).toEqual(['room_cell_dropped']);
    expect(check?.findings[0]?.message).toContain('ROOM cell prints "250"');
  });

  it('flags a per-person cell the model left empty', () => {
    const check = compareWithSource(
      { ...ALL_CLAIM, perPerson: { ...ALL_CLAIM.perPerson, triple: null } },
      null,
    );
    expect(codes(check)).toEqual(['per_person_cell_dropped']);
  });

  it('flags a figure the sheet does not print in that column', () => {
    const check = compareWithSource(
      { ...ALL_CLAIM, perPerson: { ...ALL_CLAIM.perPerson, quad: 64 } },
      null,
    );
    expect(codes(check)).toEqual(['figure_not_in_source']);
  });

  it('flags a figure invented into a blank cell (a price copied from somewhere else)', () => {
    const blankQuint = cells({ quad: '63', room: '250' });
    const check = compareWithSource(
      claim(blankQuint, { room: 250, perPerson: { quint: 50, quad: 63 } }),
      null,
    );
    expect(codes(check)).toEqual(['figure_not_in_source']);
  });

  it('says so specifically when the figure is the hotel distance', () => {
    const blankQuint = cells({ quad: '63', room: '250', distance: '120' });
    const check = compareWithSource(
      claim(blankQuint, { room: 250, perPerson: { quint: 120, quad: 63 } }),
      120,
    );
    expect(codes(check)).toEqual(['distance_in_price_field']);
  });

  it('flags a distance printed in a price cell', () => {
    const check = compareWithSource(
      claim(cells({ quint: '250 m', quad: '63', room: '250' }), {
        room: 250,
        perPerson: { quad: 63 },
      }),
      250,
    );
    expect(codes(check)).toContain('distance_in_price_field');
  });

  it('flags a price returned for an ON BOOKING row', () => {
    const c = cells({ rowLabel: 'ON BOOKING' });
    const check = compareWithSource(claim(c, { pricingMode: 'on_request', room: 300 }), null);
    expect(check?.onRequestSource).toBe(true);
    expect(codes(check)).toEqual(['on_request_has_price']);
  });

  it('flags a model that calls an ON BOOKING row a priced one, even with no figure', () => {
    const c = cells({ rowLabel: 'ON BOOKING' });
    expect(codes(compareWithSource(claim(c, { pricingMode: 'derived_per_person' }), null))).toEqual(
      ['mode_conflicts_with_source'],
    );
  });

  it('accepts an ON BOOKING row the model also read as on request', () => {
    const c = cells({ rowLabel: 'ON BOOKING' });
    expect(compareWithSource(claim(c, { pricingMode: 'on_request' }), null)?.findings).toEqual([]);
  });

  it('flags a ROOM BASIS row the model read as per-person', () => {
    const c = cells({ rowLabel: 'ROOM BASIS', room: '700' });
    const check = compareWithSource(claim(c, { room: 700 }), null);
    expect(codes(check)).toEqual(['mode_conflicts_with_source']);
    expect(check?.derivedMode).toBe('flat_per_room');
  });

  it('flags prices returned when the model copied no price cell at all', () => {
    const check = compareWithSource(claim(cells(), { room: 250 }), null);
    expect(codes(check)).toEqual(['source_cells_missing']);
  });

  it('reports an ON BOOKING row that also prints a figure as inconsistent', () => {
    const c = cells({ rowLabel: 'ON BOOKING', double: '125' });
    expect(codes(compareWithSource(claim(c, { pricingMode: 'on_request' }), null))).toEqual([
      'source_cells_inconsistent',
    ]);
  });
});

describe('judgeSource', () => {
  const judge = (
    extracted: ExtractedRowView,
    pricingMode: PricingMode,
    review: Parameters<typeof judgeSource>[0]['review'] = null,
  ) =>
    judgeSource({
      check: compareWithSource(extracted, null)!,
      pricingMode,
      review,
      label: 'Test Hotel',
      path: 'rate:1',
    });

  const bookingWithPrice = claim(cells({ rowLabel: 'ON BOOKING' }), {
    pricingMode: 'on_request',
    room: 300,
  });

  it('blocks an ON BOOKING row the model priced, until staff decide', () => {
    const outcome = judge(bookingWithPrice, 'on_request');
    expect(outcome.resolved).toBe(false);
    expect(outcome.blocking.map((i) => i.code)).toEqual(['on_request_has_price']);
    expect(outcome.blocking[0]?.message).toContain('That price was not stored');
  });

  it('lets staff keep it as price on request', () => {
    const outcome = judge(bookingWithPrice, 'on_request', {
      resolution: 'keep_on_request',
      reason: null,
    });
    expect(outcome).toMatchObject({ resolved: true, blocking: [], warnings: [] });
  });

  it('blocks a numeric mode on an ON BOOKING row with no staff price', () => {
    const outcome = judge(bookingWithPrice, 'derived_per_person', {
      resolution: 'keep_on_request',
      reason: null,
    });
    expect(outcome.resolved).toBe(false);
    expect(outcome.blocking.map((i) => i.code)).toContain('mode_conflicts_with_source');
  });

  it('accepts a staff price with a reason, and warns that it is not from the sheet', () => {
    const outcome = judge(bookingWithPrice, 'derived_per_person', {
      resolution: 'staff_price',
      reason: 'Confirmed by phone with the supplier',
    });
    expect(outcome.blocking).toEqual([]);
    expect(outcome.warnings.map((w) => w.code)).toEqual(['on_request_price_staff_confirmed']);
    expect(outcome.warnings[0]?.message).toContain('Confirmed by phone');
  });

  it('does not let a clean ON BOOKING row be priced without a staff price', () => {
    const clean = claim(cells({ rowLabel: 'ON BOOKING' }), { pricingMode: 'on_request' });
    expect(judge(clean, 'on_request').resolved).toBe(true);
    expect(judge(clean, 'derived_per_person').blocking.map((i) => i.code)).toEqual([
      'mode_conflicts_with_source',
    ]);
  });

  it('blocks other differences until staff accept the printed cells', () => {
    const dropped = { ...ALL_CLAIM, room: null };
    expect(judge(dropped, 'derived_per_person').blocking.map((i) => i.code)).toEqual([
      'room_cell_dropped',
    ]);
    expect(
      judge(dropped, 'derived_per_person', { resolution: 'accepted_source', reason: null }),
    ).toMatchObject({ resolved: true, blocking: [] });
  });

  it('blocks a stored mode that differs from the printed cells (a silent mode conversion)', () => {
    const outcome = judge(ALL_CLAIM, 'flat_per_room');
    expect(outcome.blocking.map((i) => i.code)).toEqual(['mode_conflicts_with_source']);
  });
});

describe('validatePackage with source evidence', () => {
  function input(rate: Partial<ValidationInput['rates'][number]>): ValidationInput {
    return {
      pack: {
        id: 'p1',
        nightFrom: '2031-02-01',
        nightTo: '2031-02-28',
        currency: 'SAR',
        issueDate: '2031-01-20',
        seasonLabel: null,
        supersedesId: null,
      },
      rates: [
        {
          id: 'r1',
          hotelId: 'h1',
          label: 'Test Hotel',
          pricingMode: 'derived_per_person',
          roomPriceMinor: 25_000,
          perPersonMinor: { quint: 5_000, quad: 6_300, triple: 8_400, double: 12_500 },
          confidence: 1,
          edited: false,
          ...rate,
        },
      ],
      visa: {
        directPerPersonMinor: 50_000,
        indirectByGroupSizeMinor: { '1': 60_000, '2': 55_000, '3': 52_000, '4': 50_000 },
        infantMinor: 10_000,
        appliesNote: null,
      },
      others: [],
      knownFlatHotelIds: new Set(),
      today: '2031-01-25',
    };
  }
  const blockingCodes = (i: ValidationInput) =>
    validatePackage(i).blocking.map((issue) => issue.code);

  it('passes a row whose cells and stored figures agree', () => {
    expect(blockingCodes(input({ extracted: ALL_CLAIM }))).toEqual([]);
  });

  it('blocks a model-priced ON BOOKING row even though the stored row is on request', () => {
    const i = input({
      pricingMode: 'on_request',
      roomPriceMinor: null,
      perPersonMinor: { quint: null, quad: null, triple: null, double: null },
      extracted: bookingClaim(),
    });
    expect(blockingCodes(i)).toEqual(['on_request_has_price']);
    expect(validatePackage(i).blocking[0]?.path).toBe('rate:r1');
  });

  it('is settled by staff keeping it on request', () => {
    const i = input({
      pricingMode: 'on_request',
      roomPriceMinor: null,
      perPersonMinor: { quint: null, quad: null, triple: null, double: null },
      extracted: bookingClaim(),
      sourceReview: { resolution: 'keep_on_request', reason: null },
    });
    expect(blockingCodes(i)).toEqual([]);
  });

  it('keeps the older rules for a row with no cells: a null room still blocks', () => {
    const i = input({ roomPriceMinor: null, extracted: null });
    expect(blockingCodes(i)).toEqual(['derived_without_room']);
  });

  function bookingClaim(): ExtractedRowView {
    return claim(cells({ rowLabel: 'ON BOOKING' }), { pricingMode: 'on_request', room: 300 });
  }
});
