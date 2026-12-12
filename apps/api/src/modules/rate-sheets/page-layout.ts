/**
 * Does a hotel row's price area hold separate price cells, or one merged cell?
 *
 * Supplier sheets are often scans. Their price columns are separated by vertical rules, and an
 * ON BOOKING row replaces the cells with ONE merged cell across the columns, so the rules stop.
 * Text recognition cannot read that bold merged cell (and a vision model can copy a price from
 * another page's look-alike row), but the missing rules are plain geometry in the page image.
 *
 * This reads only that geometry. It never reads a price, never changes one, and never needs a
 * network call. A row is:
 *  - `merged`:    the inner column rules are absent across the whole row (ON BOOKING cell);
 *  - `separated`: every column rule is present (a priced row);
 *  - `ambiguous`: anything in between. Nothing is assumed about it.
 *
 * It is built for the column layout of the WMT sheets (rules at fixed fractions of the page
 * width). On a page that does not have that layout it finds no consistent rules and returns
 * null, which means "not checked", never "priced".
 *
 * Pure: no I/O. Coordinates are scaled by the page width, so the render size does not matter.
 */

import type { RowLayoutVerdict } from '@marafiq/shared';

export type { RowLayoutVerdict };

export interface GrayPage {
  width: number;
  height: number;
  /** 8-bit luminance, row-major, width * height bytes. */
  data: Uint8Array;
}

export interface RowBand {
  top: number;
  bottom: number;
  verdict: RowLayoutVerdict;
}

export interface PageLayout {
  /** One band per table row, top to bottom, the headers and footer left out. */
  bands: RowBand[];
  /** x positions of the column rules found (left edge first), in this page's pixels. */
  separators: number[];
  /** The size of the image the bands are measured on. */
  width: number;
  height: number;
}

/** The width the geometry constants below were measured at. */
const REFERENCE_WIDTH = 1309;
const NAME_COLUMN: [number, number] = [190, 700];
const PRICE_COLUMNS: [number, number] = [830, 1100];

const DARK_RULE = 150; // luminance under this is "ink" for a horizontal rule
const DARK_LINE = 130; // ... and for a vertical column rule
const DARK_HEADER_MEAN = 135; // a header strip is dark across the name column
const MIN_HEADER_HEIGHT = 22;
const MIN_ROW_HEIGHT = 28;
const MAX_ROW_HEIGHT = 60;
const RULE_COVERAGE = 0.55;
const PRESENT = 0.6; // a column rule must span this much of a row to count as present
const ABSENT = 0.1;
const LEFT_EDGE = 0.8; // a full-height line, for learning where the rules are
const ROW_EDGE = 0.5; // a row must show the table's left edge this much (captions can break it)
const MIN_BANDS = 3;
const MIN_COLUMN_RULES = 3;

interface Edge {
  y: number;
  /** A header strip begins/ends here; its inside is not a row. */
  header: 'start' | 'end' | null;
}

export function analyzePageLayout(page: GrayPage): PageLayout | null {
  const { width, height, data } = page;
  if (width < 600 || height < 600 || data.length < width * height) return null;
  const scale = width / REFERENCE_WIDTH;
  const px = (value: number) => Math.round(value * scale);
  const nameA = px(NAME_COLUMN[0]);
  const nameB = Math.min(px(NAME_COLUMN[1]), width - 1);
  const priceA = px(PRICE_COLUMNS[0]);
  const priceB = Math.min(px(PRICE_COLUMNS[1]), width - 3);
  if (priceA >= priceB || nameA >= nameB) return null;

  // Per scan line: how dark is the name column, and does a horizontal rule cross it?
  const darkMean: boolean[] = new Array<boolean>(height).fill(false);
  const isRule: boolean[] = new Array<boolean>(height).fill(false);
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    let ink = 0;
    const row = y * width;
    for (let x = nameA; x < nameB; x += 1) {
      const v = data[row + x] ?? 255;
      sum += v;
      if (v < DARK_RULE) ink += 1;
    }
    const span = nameB - nameA;
    darkMean[y] = sum / span < DARK_HEADER_MEAN;
    isRule[y] = ink / span > RULE_COVERAGE;
  }

  // Header strips: a run of dark scan lines tall enough not to be a single rule.
  const headers: [number, number][] = [];
  for (let y = 0; y < height;) {
    if (!darkMean[y]) {
      y += 1;
      continue;
    }
    let end = y;
    while (end + 1 < height && darkMean[end + 1]) end += 1;
    if (end - y + 1 >= px(MIN_HEADER_HEIGHT)) headers.push([y, end]);
    y = end + 1;
  }
  if (headers.length === 0) return null;

  // Edges below the first header: header starts/ends and the rules between rows.
  const edges: Edge[] = [];
  for (const [start, end] of headers) {
    edges.push({ y: start, header: 'start' }, { y: end, header: 'end' });
  }
  const firstHeaderEnd = headers[0]?.[1] ?? 0;
  const inHeader = (y: number) => headers.some(([a, b]) => y >= a && y <= b);
  for (let y = firstHeaderEnd + 1; y < height; y += 1) {
    if (!isRule[y] || inHeader(y)) continue;
    let end = y;
    while (end + 1 < height && isRule[end + 1] && !inHeader(end + 1)) end += 1;
    edges.push({ y: Math.round((y + end) / 2), header: null });
    y = end;
  }
  edges.sort((a, b) => a.y - b.y);

  // Candidate rows: the gap between consecutive edges, when the upper edge is not a header start.
  const margin = Math.max(2, px(3));
  const candidates: { top: number; bottom: number }[] = [];
  for (let i = 0; i + 1 < edges.length; i += 1) {
    const upper = edges[i] as Edge;
    const lower = edges[i + 1] as Edge;
    if (upper.header === 'start') continue;
    const gap = lower.y - upper.y;
    if (gap < px(MIN_ROW_HEIGHT) || gap > px(MAX_ROW_HEIGHT)) continue;
    candidates.push({ top: upper.y + margin, bottom: lower.y - margin });
  }
  if (candidates.length < MIN_BANDS) return null;

  const coverage = (x: number, top: number, bottom: number): number => {
    let hit = 0;
    for (let y = top; y < bottom; y += 1) {
      const row = y * width;
      if (
        (data[row + x - 1] ?? 255) < DARK_LINE ||
        (data[row + x] ?? 255) < DARK_LINE ||
        (data[row + x + 1] ?? 255) < DARK_LINE
      ) {
        hit += 1;
      }
    }
    return hit / Math.max(1, bottom - top);
  };

  // Learn the column rules: x positions that most rows show a full-height line at.
  const span = priceB - priceA;
  const covers = candidates.map((c) => {
    const values = new Array<number>(span).fill(0);
    for (let i = 0; i < span; i += 1) values[i] = coverage(priceA + i, c.top, c.bottom);
    return values;
  });
  const votes = new Array<number>(span).fill(0);
  for (const values of covers) {
    for (let i = 0; i < span; i += 1)
      if ((values[i] ?? 0) > LEFT_EDGE) votes[i] = (votes[i] ?? 0) + 1;
  }
  const needed = candidates.length * 0.6;
  const rules: number[] = [];
  let lastVoted = -Infinity;
  for (let i = 0; i < span; i += 1) {
    if ((votes[i] ?? 0) < needed) continue;
    const x = priceA + i;
    // One rule is a run of neighbouring columns, however thick the scan made it.
    if (x - lastVoted > 2) rules.push(x);
    lastVoted = x;
  }
  if (rules.length < MIN_COLUMN_RULES) return null;

  const near = (values: number[], x: number): number => {
    let best = 0;
    for (let dx = -2; dx <= 2; dx += 1) best = Math.max(best, values[x - priceA + dx] ?? 0);
    return best;
  };

  const bands: RowBand[] = [];
  candidates.forEach((c, index) => {
    const values = covers[index] as number[];
    const hits = rules.map((x) => near(values, x));
    // A band without the table's left edge is not a table row (a footer, a banner).
    if ((hits[0] ?? 0) < ROW_EDGE) return;
    const inner = hits.slice(1);
    const verdict: RowLayoutVerdict = inner.every((h) => h >= PRESENT)
      ? 'separated'
      : (inner[0] ?? 1) < ABSENT && inner.slice(1).every((h) => h < PRESENT)
        ? 'merged'
        : 'ambiguous';
    bands.push({ top: c.top, bottom: c.bottom, verdict });
  });
  if (bands.length < MIN_BANDS) return null;
  return { bands, separators: rules, width, height };
}

/**
 * Pairs a page's bands with the rows read from that page. Only when the number of bands equals
 * the number of rows can a band be trusted to be that row; otherwise nothing is paired, because
 * a guess would put one row's verdict on another.
 */
export function verdictsForRows(
  layout: PageLayout | null | undefined,
  rowCount: number,
): (RowLayoutVerdict | null)[] {
  if (!layout || layout.bands.length !== rowCount) return new Array<null>(rowCount).fill(null);
  return layout.bands.map((band) => band.verdict);
}

/** Where a row's price cells sit on its page image, and what they show. */
export interface RowLayoutInfo {
  verdict: RowLayoutVerdict;
  page: number;
  /** The row's band, in pixels of an image `width` x `height`. */
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * The layout for each row of one pack, in the order given. Rows are grouped by the page they
 * were read from and put in printed order; a page is paired only when its band count equals its
 * row count (see verdictsForRows). Everything else is null: not checked.
 */
export function assignRowLayouts(
  rows: readonly { page: number; row: number }[],
  layouts: ReadonlyMap<number, PageLayout> | null | undefined,
): (RowLayoutInfo | null)[] {
  const result = new Array<RowLayoutInfo | null>(rows.length).fill(null);
  if (!layouts) return result;
  const byPage = new Map<number, number[]>();
  rows.forEach((row, index) => byPage.set(row.page, [...(byPage.get(row.page) ?? []), index]));
  for (const [page, indexes] of byPage) {
    const layout = layouts.get(page);
    const ordered = [...indexes].sort(
      (a, b) =>
        ((rows[a] as { row: number }).row || a + 1) - ((rows[b] as { row: number }).row || b + 1) ||
        a - b,
    );
    const verdicts = verdictsForRows(layout, ordered.length);
    ordered.forEach((rowIndex, position) => {
      const verdict = verdicts[position];
      const band = layout?.bands[position];
      if (verdict && band && layout) {
        result[rowIndex] = {
          verdict,
          page,
          top: band.top,
          bottom: band.bottom,
          width: layout.width,
          height: layout.height,
        };
      }
    });
  }
  return result;
}

/** The verdicts alone (see assignRowLayouts). */
export function assignRowVerdicts(
  rows: readonly { page: number; row: number }[],
  layouts: ReadonlyMap<number, PageLayout> | null | undefined,
): (RowLayoutVerdict | null)[] {
  return assignRowLayouts(rows, layouts).map((info) => info?.verdict ?? null);
}
