/** Synthetic cells only. Reading what printed cell text means (cells.ts). */
import { describe, expect, it } from 'vitest';
import {
  deriveFromCells,
  hasPriceEvidence,
  looksLikeDistance,
  parseDistanceCell,
  parseCell,
  type SourceCells,
} from './cells.js';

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

describe('parseCell', () => {
  it.each([
    ['125', 125],
    [' 63 ', 63],
    ['777-SR', 777],
    ['SR 84', 84],
    ['125 /-', 125],
    ['1,250', 1250],
    ['62.5', 62.5],
    ['١٢٥', 125], // Arabic-Indic digits
    ['۸۴', 84], // Persian digits
    ['SAR 250', 250],
  ])('reads %j as the amount %d', (text, value) => {
    expect(parseCell(text)).toEqual({ kind: 'amount', value });
  });

  it.each([null, undefined, '', ' ', '-', '—', 'N/A'])('reads %j as blank', (text) => {
    expect(parseCell(text)).toEqual({ kind: 'blank' });
  });

  it.each(['ON BOOKING', 'on request', 'PRICE ON REQUEST', 'On  Booking', 'بکنگ پر'])(
    'reads %j as on request',
    (text) => {
      expect(parseCell(text)).toEqual({ kind: 'on_request' });
    },
  );

  it('reads ROOM BASIS as a label, not a price', () => {
    expect(parseCell('ROOM BASIS')).toEqual({ kind: 'room_basis' });
  });

  it('never reads a distance, or free text, as an amount', () => {
    expect(parseCell('250 m').kind).toBe('other');
    expect(parseCell('0.3 km').kind).toBe('other');
    expect(parseCell('walk 5 min').kind).toBe('other');
    expect(looksLikeDistance('250 m')).toBe(true);
    expect(looksLikeDistance('125')).toBe(false);
  });
});

describe('deriveFromCells', () => {
  it('keeps all five printed columns apart: 50 / 63 / 84 / 125 / 250', () => {
    const d = deriveFromCells(
      cells({
        quint: '50',
        quad: '63',
        triple: '84',
        double: '125',
        room: '250',
        distance: '250 m',
      }),
    );
    expect(d).toMatchObject({
      mode: 'derived_per_person',
      room: 250,
      perPerson: { quint: 50, quad: 63, triple: 84, double: 125 },
      problems: [],
    });
  });

  it('leaves blank cells null and calculates nothing', () => {
    const d = deriveFromCells(cells({ quad: '63', double: '125' }));
    expect(d.perPerson).toEqual({ quint: null, quad: 63, triple: null, double: 125 });
    expect(d.room).toBeNull();
  });

  it('a blank ROOM cell stays blank even when the per-person cells would imply one', () => {
    expect(
      deriveFromCells(cells({ quint: '50', quad: '63', triple: '84', double: '125' })).room,
    ).toBeNull();
  });

  it('is price-on-request for ON BOOKING, with no figure at all', () => {
    expect(deriveFromCells(cells({ rowLabel: 'ON BOOKING' }))).toMatchObject({
      mode: 'on_request',
      room: null,
      perPerson: { quint: null, quad: null, triple: null, double: null },
      problems: [],
    });
    expect(deriveFromCells(cells({ quint: 'ON BOOKING', quad: 'ON BOOKING' })).mode).toBe(
      'on_request',
    );
  });

  it('ON BOOKING beside a figure takes no price and reports the row', () => {
    const d = deriveFromCells(cells({ rowLabel: 'ON BOOKING', room: '300' }));
    expect(d.mode).toBe('on_request');
    expect(d.room).toBeNull();
    expect(d.problems.map((p) => p.code)).toEqual(['source_cells_inconsistent']);
  });

  it('is room-basis for a ROOM BASIS label and keeps every printed figure, repeats included', () => {
    const d = deriveFromCells(
      cells({ quint: 'ROOM BASIS', quad: '700', triple: '700', double: '700', room: '700' }),
    );
    expect(d).toMatchObject({
      mode: 'flat_per_room',
      room: 700,
      perPerson: { quint: null, quad: 700, triple: 700, double: 700 },
    });
  });

  it('never reads a distance in a price cell as a price', () => {
    const d = deriveFromCells(cells({ quint: '250 m', quad: '63' }));
    expect(d.perPerson.quint).toBeNull();
    expect(d.problems.map((p) => p.code)).toEqual(['distance_in_price_field']);
  });

  it('keeps the distance cell out of every price field', () => {
    const d = deriveFromCells(cells({ distance: '125', double: '90' }));
    expect(d.perPerson.double).toBe(90);
    expect(d.room).toBeNull();
  });

  it('says nothing for a row with no price cells', () => {
    expect(deriveFromCells(cells({ distance: '300 m' })).mode).toBeNull();
    expect(hasPriceEvidence(cells({ distance: '300 m' }))).toBe(false);
    expect(hasPriceEvidence(null)).toBe(false);
    expect(hasPriceEvidence(cells({ room: '250' }))).toBe(true);
  });

  const caps = (c: Record<string, string | null>) => ({
    quint: null,
    quad: null,
    triple: null,
    double: null,
    room: null,
    ...c,
  });

  it('ROOM BASIS in DIST and QUINT beside a merged ON BOOKING is a clean on-request row', () => {
    const d = deriveFromCells(
      cells({
        distance: 'ROOM BASIS',
        quint: 'ROOM BASIS',
        quad: 'ON BOOKING',
        room: 'ON BOOKING',
      }),
    );
    expect(d).toMatchObject({ mode: 'on_request', room: null, problems: [] });
    expect(d.perPerson).toEqual({ quint: null, quad: null, triple: null, double: null });
  });

  it('ROOM BASIS label plus ON BOOKING plus a figure still takes no price and reports it', () => {
    const d = deriveFromCells(cells({ quint: 'ROOM BASIS', quad: 'ON BOOKING', room: '300' }));
    expect(d.mode).toBe('on_request');
    expect(d.room).toBeNull();
    expect(d.problems.map((p) => p.code)).toEqual(['source_cells_inconsistent']);
  });

  it('identical figures without ROOM BASIS captions stay per person', () => {
    const d = deriveFromCells(
      cells({ quint: '700', quad: '700', triple: '700', double: '700', room: '700' }),
    );
    expect(d.mode).toBe('derived_per_person');
    expect(d.captionEvidence).toBe('none');
  });

  it('ROOM BASIS captions under every figure make the row per room, no problems', () => {
    const c = 'ROOM BASIS';
    const d = deriveFromCells(
      cells({
        quint: '700',
        quad: '700',
        triple: '700',
        double: '700',
        room: '700',
        captions: caps({ quint: c, quad: c, triple: c, double: c, room: c }),
      }),
    );
    expect(d).toMatchObject({
      mode: 'flat_per_room',
      room: 700,
      captionEvidence: 'room_basis',
      problems: [],
    });
  });

  it('QUINT BED beside ROOM BASIS captions is per room with a mixed-captions warning', () => {
    const c = 'ROOM BASIS';
    const d = deriveFromCells(
      cells({
        quint: '700',
        quad: '700',
        triple: '700',
        double: '700',
        room: '700',
        captions: caps({ quint: 'QUINT BED', quad: c, triple: c, double: c, room: c }),
      }),
    );
    expect(d.mode).toBe('flat_per_room');
    expect(d.captionEvidence).toBe('mixed');
    expect(d.problems.map((p) => p.code)).toEqual(['mixed_captions']);
  });

  it('a QUINT BED caption alone is no evidence of a room price', () => {
    const d = deriveFromCells(
      cells({ quint: '50', quad: '63', captions: caps({ quint: 'QUINT BED' }) }),
    );
    expect(d.mode).toBe('derived_per_person');
  });
});

describe('ROOM BASIS in the DIST column', () => {
  it('is a problem on a priced row (left-shifted figures)', () => {
    const d = deriveFromCells(
      cells({ distance: 'ROOM BASIS', quint: '250', quad: '334', triple: '500', double: '1000' }),
    );
    expect(d.problems.map((p) => p.code)).toEqual(['room_basis_in_dist_column']);
  });
  it('is fine on an ON BOOKING row', () => {
    const d = deriveFromCells(
      cells({
        distance: 'ROOM BASIS',
        quint: 'ROOM BASIS',
        quad: 'ON BOOKING',
        room: 'ON BOOKING',
      }),
    );
    expect(d.problems).toEqual([]);
  });
  it('is not raised when the label sits in QUINT and the figures keep their columns', () => {
    const d = deriveFromCells(
      cells({
        distance: 'STAR 300-M',
        quint: 'ROOM BASIS',
        quad: '250',
        triple: '334',
        double: '500',
        room: '1000',
      }),
    );
    expect(d.problems).toEqual([]);
    expect(d.perPerson).toEqual({ quint: null, quad: 250, triple: 334, double: 500 });
  });
});

describe('parseDistanceCell', () => {
  it('reads one length as metres and keeps the printed text', () => {
    expect(parseDistanceCell('250-M')).toEqual({ text: '250-M', meters: 250 });
    expect(parseDistanceCell('0.3 km')).toEqual({ text: '0.3 km', meters: 300 });
  });
  it('keeps several lengths as text without choosing one', () => {
    expect(parseDistanceCell('STAR 400-M 500-M')).toEqual({
      text: 'STAR 400-M 500-M',
      meters: null,
    });
  });
  it('reads a bare whole number in the DIST column as metres', () => {
    expect(parseDistanceCell('120')).toEqual({ text: '120', meters: 120 });
  });
  it('is empty for a blank cell', () => {
    expect(parseDistanceCell(null)).toEqual({ text: null, meters: null });
    expect(parseDistanceCell('-')).toEqual({ text: null, meters: null });
  });
});
