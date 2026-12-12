/** Flat-room normalisation: a per-person figure that only repeats the room price becomes null. */
import type { PerPersonMinor } from '@marafiq/shared';
import { describe, expect, it } from 'vitest';
import { normalizePerPersonMinor } from './flat-room.js';

const SAR = (n: number) => n * 100;
const pp = (
  quint: number | null,
  quad: number | null,
  triple: number | null,
  double: number | null,
): PerPersonMinor => ({
  quint,
  quad,
  triple,
  double,
});
const NONE = pp(null, null, null, null);

describe('flat_per_room rows', () => {
  it('Fundaq Bilal: "200-SR" repeated under every column becomes null', () => {
    const echoed = pp(SAR(200), SAR(200), SAR(200), SAR(200));
    expect(normalizePerPersonMinor('flat_per_room', SAR(200), echoed)).toEqual(NONE);
  });

  it('Fundaq Bilal, the other Gemini reading: quint already null, the rest repeated', () => {
    const echoed = pp(null, SAR(325), SAR(325), SAR(325));
    expect(normalizePerPersonMinor('flat_per_room', SAR(325), echoed)).toEqual(NONE);
  });

  it('Al Kiswah Tower: repeated values become null, with or without an already-null quint', () => {
    expect(
      normalizePerPersonMinor(
        'flat_per_room',
        SAR(300),
        pp(SAR(300), SAR(300), SAR(300), SAR(300)),
      ),
    ).toEqual(NONE);
    expect(
      normalizePerPersonMinor('flat_per_room', SAR(300), pp(null, SAR(300), SAR(300), SAR(300))),
    ).toEqual(NONE);
    expect(
      normalizePerPersonMinor(
        'flat_per_room',
        SAR(100),
        pp(SAR(100), SAR(100), SAR(100), SAR(100)),
      ),
    ).toEqual(NONE);
  });

  it('Akabir Hijrah: genuine printed per-person figures stay exactly as printed', () => {
    const printed = pp(null, SAR(150), SAR(200), SAR(300));
    expect(normalizePerPersonMinor('flat_per_room', SAR(600), printed)).toEqual(printed);
    const other = pp(null, SAR(82), SAR(109), SAR(163));
    expect(normalizePerPersonMinor('flat_per_room', SAR(325), other)).toEqual(other);
  });

  it('works value by value: a repeated figure goes, a genuine one beside it stays', () => {
    const mixed = pp(SAR(1000), SAR(250), SAR(334), SAR(500));
    expect(normalizePerPersonMinor('flat_per_room', SAR(1000), mixed)).toEqual(
      pp(null, SAR(250), SAR(334), SAR(500)),
    );
  });

  it('existing nulls stay null', () => {
    expect(normalizePerPersonMinor('flat_per_room', SAR(200), NONE)).toEqual(NONE);
    expect(
      normalizePerPersonMinor('flat_per_room', SAR(600), pp(null, SAR(150), null, null)),
    ).toEqual(pp(null, SAR(150), null, null));
  });

  it('compares exactly: one halala apart is a different figure and stays', () => {
    const near = pp(SAR(200) + 1, SAR(200) - 1, SAR(200), SAR(200));
    expect(normalizePerPersonMinor('flat_per_room', SAR(200), near)).toEqual(
      pp(SAR(200) + 1, SAR(200) - 1, null, null),
    );
  });

  it('changes nothing when there is no usable room price to compare against', () => {
    const echoed = pp(SAR(200), SAR(200), SAR(200), SAR(200));
    expect(normalizePerPersonMinor('flat_per_room', null, echoed)).toEqual(echoed);
    const zero = pp(0, 0, 0, 0);
    expect(normalizePerPersonMinor('flat_per_room', 0, zero)).toEqual(zero); // left for validation to block
  });
});

describe('other row types are never touched', () => {
  it('derived_per_person rows stay as read, even when a figure equals the room price', () => {
    const normal = pp(SAR(40), SAR(50), SAR(67), SAR(100));
    expect(normalizePerPersonMinor('derived_per_person', SAR(200), normal)).toEqual(normal);
    const odd = pp(SAR(200), SAR(200), SAR(200), SAR(200));
    expect(normalizePerPersonMinor('derived_per_person', SAR(200), odd)).toEqual(odd);
  });

  it('on_request rows are returned unchanged', () => {
    expect(normalizePerPersonMinor('on_request', null, NONE)).toEqual(NONE);
  });
});

describe('purity', () => {
  it('never modifies its input, and returns a new object', () => {
    const input = Object.freeze(pp(SAR(200), SAR(200), SAR(200), SAR(200)));
    const out = normalizePerPersonMinor('flat_per_room', SAR(200), input);
    expect(out).not.toBe(input);
    expect(input).toEqual(pp(SAR(200), SAR(200), SAR(200), SAR(200)));
    const same = Object.freeze(pp(SAR(40), SAR(50), SAR(67), SAR(100)));
    expect(normalizePerPersonMinor('derived_per_person', SAR(200), same)).not.toBe(same);
  });
});
