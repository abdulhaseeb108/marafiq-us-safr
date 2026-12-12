/**
 * Does a row's price appear on the page the row was read from?
 *
 * The model reads a whole multi-page PDF at once and can carry a figure from one page's row to a
 * look-alike row on another (the same hotel is often on every pack with a different price). The
 * text the pipeline stored per page (PDF text or Tesseract OCR) is an independent copy of what the
 * sheet prints, so it can be asked: are this hotel and its figures on this row's page?
 *
 * Rules, all deliberately conservative:
 *  - Missing or unreadable evidence is "unverified", never confirmation.
 *  - Only one case blocks: the hotel is not found on its own page AND its figures are not found
 *    there, but the hotel and all of those figures are found together on another page. That is
 *    reported as suspected cross-page contamination, not as a proven copy.
 *  - OCR noise (hotel found but figures not, or the page too noisy to judge) is a warning at most.
 *
 * Pure: no database, no I/O. It never changes a price.
 */

export interface PageText {
  /** Lines in reading order, as extracted. */
  lines: string[];
}

export type PageTexts = Map<number, PageText>;

export interface EvidenceItem {
  kind: string;
  location?: { page?: number | null; segment?: number | null } | null;
  content?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Group stored evidence into per-page line lists. OCR lines win over PDF chunks on the same page. */
export function pageTextsFromEvidence(items: readonly EvidenceItem[]): PageTexts {
  const ocr = new Map<number, string[]>();
  const pdf = new Map<number, { segment: number; lines: string[] }[]>();
  for (const item of items) {
    const page = item.location?.page;
    if (typeof page !== 'number' || !isRecord(item.content)) continue;
    if (item.kind === 'ocr_text' && Array.isArray(item.content.lines)) {
      const lines = item.content.lines
        .map((line) => (isRecord(line) && typeof line.text === 'string' ? line.text.trim() : ''))
        .filter(Boolean);
      ocr.set(page, [...(ocr.get(page) ?? []), ...lines]);
    } else if (item.kind === 'pdf_text' && Array.isArray(item.content.items)) {
      const lines: string[] = [];
      let current = '';
      for (const chunk of item.content.items) {
        if (!isRecord(chunk) || typeof chunk.text !== 'string') continue;
        current = `${current} ${chunk.text}`.trim();
        if (chunk.hasEOL === true) {
          if (current) lines.push(current);
          current = '';
        }
      }
      if (current) lines.push(current);
      const list = pdf.get(page) ?? [];
      list.push({ segment: item.location?.segment ?? 0, lines });
      pdf.set(page, list);
    }
  }
  const out: PageTexts = new Map();
  for (const [page, segments] of pdf) {
    segments.sort((a, b) => a.segment - b.segment);
    const lines = segments.flatMap((s) => s.lines);
    if (lines.length > 0) out.set(page, { lines });
  }
  for (const [page, lines] of ocr) {
    if (lines.length > 0 && !out.has(page)) out.set(page, { lines });
  }
  return out;
}

const STOP = new Set(['hotel', 'tower', 'towers', 'the', 'and', 'suites', 'suite', 'residence']);

function tokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length >= 3 && !STOP.has(t));
}

function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * Does one line of page text carry every distinctive word of a name? One word ("HIJRAH") recurs in
 * other hotels' names, so all of them must be there. OCR glues words, so a long word also counts
 * when it is found inside the line.
 */
export function lineHasName(line: string, name: string): boolean {
  const wanted = tokens(name);
  if (wanted.length === 0) return false;
  const compact = line.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const words = tokens(line);
  return wanted.every(
    (token) =>
      words.some((word) => withinOneEdit(word, token)) ||
      (token.length >= 5 && compact.includes(token)),
  );
}

/**
 * Does one line show all of these names, each with words of its own? Like lineHasName, but for
 * noisy OCR: a word of four letters or more may also be found, within one letter, inside the
 * line's glued text ("AFWALALMOMAYAZA" for AFWAJ AL MOMAYAZA). Text that has satisfied one word is
 * used up, so one printed "HIJRAH" never stands for two names. Used only to see that several names
 * sit together on one printed line, not to decide that a name has a line of its own.
 */
export function lineShowsNames(line: string, names: readonly string[]): boolean {
  const wanted = names.map(tokens);
  if (wanted.some((list) => list.length === 0)) return false;
  let rest = line.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  // Longest first, so a short word cannot take letters out of a longer one.
  for (const token of wanted.flat().sort((x, y) => y.length - x.length)) {
    const found = findToken(rest, token);
    if (!found) return false;
    rest = `${rest.slice(0, found.at)}|${rest.slice(found.at + found.length)}`;
  }
  return true;
}

/** Where a word is on the line: itself, a one-letter slip of a whole word, or inside glued text. */
function findToken(text: string, token: string): { at: number; length: number } | null {
  const exact = text.indexOf(token);
  if (exact >= 0 && token.length >= 4) return { at: exact, length: token.length };
  for (const m of text.matchAll(/[a-z0-9]+/g)) {
    if (withinOneEdit(m[0], token)) return { at: m.index, length: m[0].length };
  }
  if (token.length < 4) return null;
  for (const size of [token.length, token.length - 1, token.length + 1]) {
    for (let at = 0; at + size <= text.length; at += 1) {
      const window = text.slice(at, at + size);
      if (/^[a-z0-9]+$/.test(window) && withinOneEdit(window, token)) return { at, length: size };
    }
  }
  return null;
}

/** Indexes of the lines that name the hotel (at least half of its distinctive words, fuzzy). */
export function anchorLines(lines: readonly string[], hotelNames: readonly string[]): number[] {
  const wanted = hotelNames.map(tokens).filter((t) => t.length > 0);
  if (wanted.length === 0) return [];
  const found: number[] = [];
  lines.forEach((line, index) => {
    const words = tokens(line);
    // OCR often glues neighbouring words ("KISWAHTOWER"): a long word also matches inside the line.
    const compact = line.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const hit = wanted.some((name) => {
      const matched = name.filter(
        (token) =>
          words.some((word) => withinOneEdit(word, token)) ||
          (token.length >= 5 && compact.includes(token)),
      );
      return matched.length >= Math.max(1, Math.ceil(name.length / 2));
    });
    if (hit) found.push(index);
  });
  return found;
}

/** Whole numbers printed in a piece of text (an "NNN-SR" figure counts as NNN). */
export function numbersIn(text: string): Set<number> {
  const out = new Set<number>();
  for (const match of text.matchAll(/\d+(?:\.\d+)?/g)) out.add(Number(match[0]));
  return out;
}

/** Text of the lines that belong to a hotel's row: its own line and the next one. */
function bandNumbers(lines: readonly string[], anchors: readonly number[]): Set<number> {
  const out = new Set<number>();
  for (const index of anchors) {
    for (const line of [lines[index], lines[index + 1]]) {
      if (line === undefined) continue;
      for (const n of numbersIn(line)) out.add(n);
    }
  }
  return out;
}

export type PageOutcome =
  | 'corroborated'
  | 'not_applicable'
  /** No readable text for that page: nothing confirmed, nothing contradicted. */
  | 'no_evidence'
  /** The hotel is on its page but not every figure was found beside it (likely OCR noise). */
  | 'uncorroborated'
  /** Hotel and figures missing from its own page, present together on another. */
  | 'cross_page';

export interface PageCheck {
  outcome: PageOutcome;
  /**
   * 'page_text': the figures were found beside the hotel on another page's text.
   * 'same_price_other_pack': the page text does not confirm them, and another pack read from the
   * same file gave this hotel the identical price.
   */
  basis?: 'page_text' | 'same_price_other_pack';
  /** For 'cross_page': the row's own page, and the page the figures were found on instead. */
  ownPage?: number;
  otherPage?: number;
}

/** Fewer than this many numbers on a page means the text is too thin to say anything about. */
const MIN_NUMBERS_PER_PAGE = 5;

export function checkRowAgainstPages(
  pages: PageTexts,
  row: { page: number; names: readonly string[]; figures: readonly number[] },
): PageCheck {
  const figures = [...new Set(row.figures.filter((n) => Number.isFinite(n)))];
  if (figures.length === 0) return { outcome: 'not_applicable' };
  const own = pages.get(row.page);
  if (!own) return { outcome: 'no_evidence' };
  const pageNumbers = new Set<number>();
  for (const line of own.lines) for (const n of numbersIn(line)) pageNumbers.add(n);
  if (pageNumbers.size < MIN_NUMBERS_PER_PAGE) return { outcome: 'no_evidence' };

  const ownAnchors = anchorLines(own.lines, row.names);
  const ownBand = bandNumbers(own.lines, ownAnchors);
  const inBand = figures.filter((n) => ownBand.has(n));
  if (ownAnchors.length > 0 && inBand.length === figures.length) return { outcome: 'corroborated' };

  // Suspected cross-page: the figures are not beside this hotel on its own page, yet they are beside
  // the same hotel on another page. A hotel name found on its own page does not clear it: the
  // price must be too. A common figure (100) is printed all over a page, so only several figures
  // together on one line count as the row of that price list being on this page.
  const ownHasRow =
    figures.length >= 2 && own.lines.some((line) => figures.every((n) => numbersIn(line).has(n)));
  if (!ownHasRow) {
    for (const [page, text] of pages) {
      if (page === row.page) continue;
      const anchors = anchorLines(text.lines, row.names);
      if (anchors.length === 0) continue;
      const band = bandNumbers(text.lines, anchors);
      if (figures.every((n) => band.has(n)))
        return { outcome: 'cross_page', basis: 'page_text', ownPage: row.page, otherPage: page };
    }
  }
  return { outcome: 'uncorroborated' };
}

/**
 * Hotels the reading says share a row's price, but which the page text shows on a line of their
 * own. One printed price for two names sits on ONE line; a name with its own line normally has its
 * own price, which must not be dropped.
 */
export function sharedNamesOnOwnLine(
  pages: PageTexts,
  row: { page: number; primary: readonly string[]; shared: readonly string[] },
): string[] {
  const own = pages.get(row.page);
  if (!own || row.shared.length === 0) return [];
  const primaryLines = new Set(anchorLines(own.lines, row.primary));
  // OCR glues words ("QASRAL"), so the primary's leading word also marks its line when found inside it.
  for (const name of row.primary) {
    const lead = tokens(name)[0];
    if (!lead || lead.length < 4) continue;
    own.lines.forEach((line, index) => {
      if (
        line
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '')
          .includes(lead)
      )
        primaryLines.add(index);
    });
  }
  // Every distinctive word of the name must be on the line: one word ("HIJRAH", "MATHER") recurs in
  // other hotels' names.
  return row.shared.filter((name) => {
    const wanted = tokens(name);
    if (wanted.length === 0) return false;
    // A long name wraps onto a second line with no prices; only a line that also carries a row of
    // figures is a row of its own.
    return own.lines.some(
      (line, index) =>
        !primaryLines.has(index) && numbersIn(line).size >= 3 && lineHasName(line, name),
    );
  });
}

const upperTokens = (text: string): string[] =>
  text
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);

export type SpellingCheck =
  /** The pages print the name as it was read (or as one of its printed aliases). */
  | { status: 'same'; printed: null }
  /** The same variant is read on at least two pages and the name as read on none. */
  | { status: 'differs'; printed: string }
  /**
   * The text cannot establish how the sheet spells it. 'one_page_only': a variant was read on one
   * page only (OCR makes one-letter slips). 'no_page_text': there is no page text at all.
   * 'name_not_found': the name is not in the text (noise or a different line break). The name stays
   * as the model read it, unverified; the caller must not invent a spelling.
   */
  | {
      status: 'unverified';
      printed: null;
      reason: 'no_page_text' | 'one_page_only' | 'name_not_found';
      candidate?: string;
    };

const lettersOnly = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]+/g, '');

/**
 * How the pages print a hotel's name, compared with the name that was read.
 *
 * Deliberately conservative, because page text is OCR and OCR makes one-letter slips: a different
 * spelling is reported only when the same variant is read on at least two pages and the name as
 * read appears on none. Punctuation and spacing alone never count as a different spelling. The
 * supplier's own characters (punctuation included) are returned as printed. It never changes a
 * name and never guesses a spelling: when the text cannot settle it the answer is 'unverified'.
 */
export function checkPrintedSpelling(
  pageTexts: PageTexts,
  name: string,
  aliases: readonly string[] = [],
): SpellingCheck {
  const wanted = upperTokens(name);
  if (wanted.length === 0) return { status: 'same', printed: null };
  if (pageTexts.size === 0) return { status: 'unverified', printed: null, reason: 'no_page_text' };
  const printedNames = [name, ...aliases].map(lettersOnly).filter((n) => n.length >= 4);
  const wantedText = wanted.join(' ');
  const variants = new Map<string, { printed: string; pages: Set<number> }>();
  for (const [page, { lines }] of pageTexts) {
    for (const line of lines) {
      const spans = [...line.matchAll(/[A-Za-z0-9]+/g)];
      const found = spans.map((m) => m[0].toUpperCase());
      const compact = lettersOnly(line);
      // The name as read, or a printed alias of it, is on the page (punctuation and spacing aside).
      if (found.join(' ').includes(wantedText) || printedNames.some((n) => compact.includes(n)))
        return { status: 'same', printed: null };
      let first = -1;
      let last = -1;
      let differed = false;
      let ok = true;
      for (const token of wanted) {
        let at = found.indexOf(token, first < 0 ? 0 : last + 1);
        if (at < 0 && token.length >= 6) {
          at = found.findIndex(
            (candidate, i) =>
              i > last &&
              candidate !== token &&
              withinOneEdit(token.toLowerCase(), candidate.toLowerCase()),
          );
          if (at >= 0) differed = true;
        }
        if (at < 0) {
          ok = false;
          break;
        }
        if (first < 0) first = at;
        last = at;
      }
      if (!ok || !differed || last - first + 1 !== wanted.length) continue;
      // The supplier's own characters, punctuation included, from the first to the last word.
      const from = spans[first] as RegExpMatchArray;
      const to = spans[last] as RegExpMatchArray;
      const printed = line.slice(from.index ?? 0, (to.index ?? 0) + to[0].length);
      const key = found.slice(first, last + 1).join(' ');
      const seen = variants.get(key) ?? { printed, pages: new Set<number>() };
      seen.pages.add(page);
      variants.set(key, seen);
    }
  }
  let candidate: string | undefined;
  for (const { printed, pages } of variants.values()) {
    if (pages.size >= 2) return { status: 'differs', printed };
    candidate ??= printed;
  }
  return candidate
    ? { status: 'unverified', printed: null, reason: 'one_page_only', candidate }
    : { status: 'unverified', printed: null, reason: 'name_not_found' };
}

/** The printed spelling when the pages establish one that differs from the name read, else null. */
export function printedSpellingOf(pageTexts: PageTexts, name: string): string | null {
  const check = checkPrintedSpelling(pageTexts, name);
  return check.status === 'differs' ? check.printed : null;
}
