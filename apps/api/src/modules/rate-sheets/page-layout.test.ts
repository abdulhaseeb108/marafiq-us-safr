/**
 * Price-cell geometry (page-layout.ts), how it reaches the source checks, and the spelling note.
 * The pages here are drawn in code, in the layout of the WMT sheets (a dark header strip, ruled
 * rows, column rules at fixed fractions of the page width, a merged cell on ON BOOKING rows), at
 * several sizes. No supplier file is used.
 */
import type { ExtractedRowView, RowLayoutVerdict, SourceCells } from '@marafiq/shared';
import { describe, expect, it } from 'vitest';
import { analyzePageLayout, assignRowVerdicts, verdictsForRows } from './page-layout.js';
import { printedSpellingOf, type PageTexts } from './page-evidence.js';
import { compareWithSource, judgeSource } from './source-evidence.js';
import { drawPage, type RowKind } from '../../test/synthetic-sheet.js';

const verdicts = (kinds: RowKind[], scale = 1) =>
  analyzePageLayout(drawPage(kinds, scale))?.bands.map((b) => b.verdict);

const SAMPLE: RowKind[] = [
  'priced',
  'priced',
  'priced',
  'priced',
  'priced',
  'priced',
  'merged',
  'merged',
  'priced',
];
const SAMPLE_VERDICTS: RowLayoutVerdict[] = SAMPLE.map((k) =>
  k === 'merged' ? 'merged' : 'separated',
);

describe('analyzePageLayout', () => {
  it('tells priced rows from merged ON BOOKING rows, one band per row, header and footer left out', () => {
    expect(verdicts(SAMPLE)).toEqual(SAMPLE_VERDICTS);
  });

  it.each([0.75, 1, 1.08, 1.5])('gives the same answer at %sx the reference size', (scale) => {
    expect(verdicts(SAMPLE, scale)).toEqual(SAMPLE_VERDICTS);
  });

  it('never calls a half-ruled row priced or merged', () => {
    const kinds: RowKind[] = [
      'priced',
      'priced',
      'priced',
      'partial',
      'priced',
      'merged',
      'priced',
    ];
    expect(verdicts(kinds)?.[3]).toBe('ambiguous');
  });

  it('is not fooled by a priced row that is a merged-looking neighbour of merged rows', () => {
    const kinds: RowKind[] = ['priced', 'priced', 'priced', 'merged', 'priced', 'merged', 'priced'];
    expect(verdicts(kinds)).toEqual(kinds.map((k) => (k === 'merged' ? 'merged' : 'separated')));
  });

  it('returns nothing for a page that is not a ruled table', () => {
    const blank = { width: 1309, height: 1000, data: new Uint8Array(1309 * 1000).fill(240) };
    expect(analyzePageLayout(blank)).toBeNull();
    expect(analyzePageLayout({ width: 100, height: 100, data: new Uint8Array(10_000) })).toBeNull();
  });

  it('returns nothing when no column rules can be found', () => {
    const page = drawPage(['merged', 'merged', 'merged', 'merged', 'merged']);
    expect(analyzePageLayout(page)).toBeNull();
  });
});

describe('pairing bands with rows', () => {
  const layout = analyzePageLayout(drawPage(SAMPLE));

  it('pairs a page only when the band count equals the row count', () => {
    expect(verdictsForRows(layout, SAMPLE.length)).toEqual(SAMPLE_VERDICTS);
    expect(verdictsForRows(layout, SAMPLE.length + 1)).toEqual(
      new Array(SAMPLE.length + 1).fill(null),
    );
    expect(verdictsForRows(null, 3)).toEqual([null, null, null]);
  });

  it('puts each verdict on the row printed in that position, whatever order the rows arrive in', () => {
    const rows = SAMPLE.map((_, i) => ({ page: 1, row: i + 1 })).reverse();
    const assigned = assignRowVerdicts(rows, new Map([[1, layout!]]));
    expect(assigned).toEqual([...SAMPLE_VERDICTS].reverse());
  });

  it('leaves a page with no layout unchecked', () => {
    expect(assignRowVerdicts([{ page: 2, row: 1 }], new Map([[1, layout!]]))).toEqual([null]);
    expect(assignRowVerdicts([{ page: 1, row: 1 }], null)).toEqual([null]);
  });
});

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
const priced = (verdict?: RowLayoutVerdict): ExtractedRowView => ({
  ...(verdict ? { layout: { verdict } } : {}),
  cells: cells({
    quint: 'ROOM BASIS',
    quad: '100-SR',
    triple: '100-SR',
    double: '100-SR',
    room: '100-SR',
  }),
  pricingMode: 'flat_per_room',
  room: 100,
  perPerson: { quint: null, quad: 100, triple: 100, double: 100 },
  flatNote: null,
});
const asOnRequest = (check: ReturnType<typeof compareWithSource>, review = null) =>
  judgeSource({
    check: check!,
    pricingMode: 'on_request',
    review,
    label: 'Al Kiswah Tower',
    path: 'rate:r1',
  });

describe('source checks with the page layout', () => {
  it('a merged cell makes the row ON BOOKING and flags the price the model returned', () => {
    const check = compareWithSource(priced('merged'), null);
    expect(check?.onRequestSource).toBe(true);
    expect(check?.derivedMode).toBe('on_request');
    expect(check?.findings.map((f) => f.code)).toEqual(['on_request_has_price']);
    expect(check?.findings[0]?.message).toMatch(/merged cell/);
    expect(asOnRequest(check).blocking.map((b) => b.code)).toEqual(['on_request_has_price']);
  });

  it('is settled by staff keeping it on request, never by accepting the reading', () => {
    const check = compareWithSource(priced('merged'), null);
    expect(
      asOnRequest(check, { resolution: 'keep_on_request', reason: null } as never).blocking,
    ).toEqual([]);
    expect(
      asOnRequest(check, {
        resolution: 'accepted_source',
        reason: 'x',
        inspectedOriginal: true,
      } as never).blocking.length,
    ).toBeGreaterThan(0);
  });

  it('an unclear price area stays price-free and blocks until staff settle it', () => {
    const check = compareWithSource(priced('ambiguous'), null);
    expect(check?.findings.map((f) => f.code)).toEqual(['layout_cell_unclear']);
    expect(asOnRequest(check).blocking.map((b) => b.code)).toEqual(['layout_cell_unclear']);
    expect(
      asOnRequest(check, { resolution: 'keep_on_request', reason: null } as never).blocking,
    ).toEqual([]);
  });

  it('separate cells change nothing for a row read as priced', () => {
    expect(compareWithSource(priced('separated'), null)?.findings).toEqual([]);
    expect(compareWithSource(priced(), null)?.findings).toEqual([]);
  });

  it('separate cells under a row read as ON BOOKING are a warning, not a block', () => {
    const booking: ExtractedRowView = {
      ...priced('separated'),
      cells: cells({ rowLabel: 'ON BOOKING' }),
      pricingMode: 'on_request',
      room: null,
      perPerson: { quint: null, quad: null, triple: null, double: null },
    };
    const outcome = asOnRequest(compareWithSource(booking, null));
    expect(outcome.blocking).toEqual([]);
    expect(outcome.warnings.map((w) => w.code)).toContain('layout_priced_but_on_request');
  });
});

describe('printedSpellingOf', () => {
  const pages = (lines: string[][]): PageTexts =>
    new Map(lines.map((l, i) => [i + 1, { lines: l }]));

  it('reports the spelling the pages print when it differs from the name that was read', () => {
    const texts = pages([
      ['QILA AJIYAD 40 50', 'M MILLENIUM DANA SHUTTLE SERVICE'],
      ['M MILLENIUM DANA SHUTTLE SERVICE'],
      ['MHOTEL MAKKAH BY MILLENNIUM'],
    ]);
    expect(printedSpellingOf(texts, 'M MILLENNIUM DANA')).toBe('M MILLENIUM DANA');
  });

  it('says nothing when the name as read is printed, or when only one page shows a variant', () => {
    expect(
      printedSpellingOf(pages([['M MILLENNIUM DANA'], ['M MILLENIUM DANA']]), 'M MILLENNIUM DANA'),
    ).toBeNull();
    expect(
      printedSpellingOf(pages([['M MILLENIUM DANA'], ['SOMETHING ELSE']]), 'M MILLENNIUM DANA'),
    ).toBeNull();
  });

  it('does not treat an OCR slip on a single page as a different spelling', () => {
    expect(
      printedSpellingOf(pages([['FUNDAOQ BILAL 200'], ['FUNDAQ BILAL 325']]), 'FUNDAQ BILAL'),
    ).toBeNull();
  });
});
