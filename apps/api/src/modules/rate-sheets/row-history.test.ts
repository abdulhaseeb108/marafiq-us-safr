/** The model's answer, what was stored from it, and what the system changed in between. */
import { describe, expect, it } from 'vitest';
import {
  describeRowHistory,
  describeSystemChanges,
  toExtractedView,
  toIngestedView,
} from './row-history.js';

const SAR = (n: number) => n * 100;
const extracted = (
  room: number | null,
  perPerson: [number | null, number | null, number | null, number | null],
  mode = 'flat_per_room',
) => ({
  pricingMode: mode,
  room,
  perPerson: {
    quint: perPerson[0],
    quad: perPerson[1],
    triple: perPerson[2],
    double: perPerson[3],
  },
  flatNote: null,
});
const ingested = (
  room: number | null,
  perPerson: [number | null, number | null, number | null, number | null],
  mode = 'flat_per_room',
) => ({
  pricingMode: mode,
  roomPriceMinor: room === null ? null : SAR(room),
  perPersonMinor: {
    quint: perPerson[0] === null ? null : SAR(perPerson[0]),
    quad: perPerson[1] === null ? null : SAR(perPerson[1]),
    triple: perPerson[2] === null ? null : SAR(perPerson[2]),
    double: perPerson[3] === null ? null : SAR(perPerson[3]),
  },
});

describe('describeRowHistory', () => {
  it('a shifted answer: shows what the model returned, what was stored, and that double was dropped', () => {
    const history = describeRowHistory(
      extracted(740, [185, 247, 370, 740]),
      ingested(740, [185, 247, 370, null]),
    );
    expect(history.extracted).toMatchObject({
      room: 740,
      perPerson: { quint: 185, quad: 247, triple: 370, double: 740 },
    });
    expect(history.ingested).toMatchObject({
      roomPriceMinor: SAR(740),
      perPersonMinor: { quint: SAR(185), double: null },
    });
    expect(history.systemChanges).toEqual([
      'double: SAR 740 was not stored, because it only repeated the room price.',
    ]);
  });

  it('every repeat of the room price is listed', () => {
    const history = describeRowHistory(
      extracted(421, [421, 421, 421, 421]),
      ingested(421, [null, null, null, null]),
    );
    expect(history.systemChanges).toHaveLength(4);
    expect(history.systemChanges.every((c) => c.includes('only repeated the room price'))).toBe(
      true,
    );
  });

  it('says nothing when the system changed nothing', () => {
    expect(
      describeRowHistory(
        extracted(740, [null, 185, 247, 370]),
        ingested(740, [null, 185, 247, 370]),
      ).systemChanges,
    ).toEqual([]);
  });

  it('an invalid amount that could not be stored is reported as such, not as a repeat', () => {
    expect(
      describeSystemChanges(
        toExtractedView(extracted(263, [-5, null, null, null])),
        toIngestedView(ingested(263, [null, null, null, null])),
      ),
    ).toEqual(['quint: SAR -5 was not stored (it is not a valid amount).']);
    expect(
      describeSystemChanges(
        toExtractedView(extracted(-10, [null, null, null, null])),
        toIngestedView(ingested(null, [null, null, null, null])),
      ),
    ).toEqual(['Room price SAR -10 was not stored (it is not a valid amount).']);
  });

  it('figures on an on-request row are ignored, and that is said', () => {
    const history = describeRowHistory(
      extracted(389, [null, 389, 389, 389], 'on_request'),
      ingested(null, [null, null, null, null], 'on_request'),
    );
    expect(history.systemChanges).toEqual([
      'Figures were not stored, because the sheet marks this row "on request" (ON BOOKING).',
    ]);
  });

  it('rows with no recorded history (made by hand, or read before this existed) have none', () => {
    expect(describeRowHistory(undefined, undefined)).toEqual({
      extracted: null,
      ingested: null,
      systemChanges: [],
    });
    expect(describeRowHistory(null, ingested(1, [null, null, null, null]))).toMatchObject({
      extracted: null,
      systemChanges: [],
    });
  });

  it('is defensive about odd stored values', () => {
    expect(toExtractedView('nope')).toBeNull();
    expect(toExtractedView({ pricingMode: 'bogus', room: 'x', perPerson: 5 })).toEqual({
      pricingMode: null,
      room: null,
      perPerson: { quint: null, quad: null, triple: null, double: null },
      flatNote: null,
    });
    expect(toIngestedView([1, 2])).toBeNull();
  });
});
