/**
 * One printed price row that names several hotels ("BADAR AL MASA/YASMIN AL MAJD" followed by ONE
 * set of figures) is one rate: the first hotel is the row's name, the others are `sharedWith`, and
 * no second price is ever made for them.
 *
 * The sheet's text alone CANNOT tell such a row from one hotel whose name has a "/": both are one
 * line with one set of figures. So the server splits only when something besides that line shows
 * that the parts are separate hotels:
 *
 *  - every part is an approved hotel of that city, and they are different hotels;
 *  - the joined name is not itself an approved hotel;
 *  - the reading has no separate row for any of the other hotels on that page;
 *  - the text of the row's own page shows all the names together on ONE line, each with words of
 *    its own, with figures on that line or the next, and none of the other names on a priced line
 *    of its own.
 *
 * Anything short of that keeps the complete printed name, adds nothing to `sharedWith`, and tells
 * staff to look (`shared_name_unclear`). Pure: no database, no I/O. It never touches a price.
 */
import {
  lineShowsNames,
  numbersIn,
  sharedNamesOnOwnLine,
  type PageTexts,
} from './page-evidence.js';

export type SharedNameStatus =
  /** One name; nothing to decide. */
  | 'single'
  /** The reader already listed the other hotels in sharedWith; kept as given. */
  | 'model_structured'
  /** The server split the joined name: the first hotel is the name, the rest are shared. */
  | 'split'
  /** Possibly several names, but nothing settles it: kept whole, staff check. */
  | 'unclear';

export type SharedNameReason =
  | 'known_hotel'
  | 'no_page_text'
  | 'not_on_one_line'
  | 'own_line'
  | 'own_row'
  | 'figures_not_aligned'
  | 'parts_not_known';

export interface SharedNameResolution {
  /** The row's name: the first hotel when split, the complete printed text otherwise. */
  name: string;
  sharedWith: string[];
  /** The complete original text as read, kept when it was split or could not be (else null). */
  sourceText: string | null;
  status: SharedNameStatus;
  reason: SharedNameReason | null;
}

/**
 * The hotel names in a joined name. A "/" between two digits ("3/4", "3 / 4") belongs to a name;
 * any other "/" separates. Returns a single entry when it is not a list of hotel names.
 */
export function splitJoinedName(name: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < name.length; i += 1) {
    const ch = name[i] as string;
    const insideNumber =
      ch === '/' && /\d\s*$/.test(name.slice(0, i)) && /^\s*\d/.test(name.slice(i + 1));
    if (ch === '/' && !insideNumber) {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  parts.push(current);
  const cleaned = parts.map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // Every part must look like a hotel name: a word of three letters or more.
  return cleaned.length >= 2 && cleaned.every((p) => /[A-Za-z]{3,}/.test(p))
    ? cleaned
    : [name.trim()];
}

export interface SharedNameInput {
  name: string;
  /** What the reader listed as sharing the row, if it listed anything. */
  sharedWith?: readonly string[] | null;
  page: number;
  /** Whether the row's cells carry any printed figure (false for an ON BOOKING row). */
  figuresPrinted: boolean;
  /** The approved hotel of the row's city that has this name or alias, or null. */
  hotelIdOf: (name: string) => string | null;
  /** The names of the reading's other rows on the same page. */
  otherRowNames: readonly string[];
}

const letters = (name: string): string => name.toUpperCase().replace(/[^A-Z0-9]+/g, '');

export function resolveSharedNames(input: SharedNameInput, pages: PageTexts): SharedNameResolution {
  const asRead = input.name.trim();
  const whole = (
    status: SharedNameStatus,
    reason: SharedNameReason | null = null,
    sharedWith: string[] = [],
    sourceText: string | null = null,
  ): SharedNameResolution => ({ name: asRead, sharedWith, sourceText, status, reason });
  const given = [...(input.sharedWith ?? [])];
  if (given.length > 0) return whole('model_structured', null, given);
  const parts = splitJoinedName(asRead);
  if (parts.length < 2) return whole('single');
  const unclear = (reason: SharedNameReason) => whole('unclear', reason, [], asRead);
  if (input.hotelIdOf(asRead) !== null) return whole('single', 'known_hotel');
  const own = pages.get(input.page);
  if (!own) return unclear('no_page_text');
  const [first, ...rest] = parts as [string, ...string[]];
  // Another row of the reading for one of the other hotels: it has its own figures.
  const otherRows = new Set(input.otherRowNames.flatMap(splitJoinedName).map(letters));
  if (rest.some((part) => otherRows.has(letters(part)))) return unclear('own_row');
  // The names, together, on one printed line.
  const lineIndex = own.lines.findIndex((line) => lineShowsNames(line, parts));
  if (lineIndex < 0) return unclear('not_on_one_line');
  // None of the other names on a line of its own that carries figures.
  if (
    sharedNamesOnOwnLine(pages, { page: input.page, primary: [first], shared: rest }).length > 0
  ) {
    return unclear('own_line');
  }
  // One set of figures belongs to that line: on it, or on the line below when the names wrap.
  if (input.figuresPrinted) {
    const near = [own.lines[lineIndex], own.lines[lineIndex + 1]].filter(
      (line): line is string => line !== undefined,
    );
    if (near.every((line) => numbersIn(line).size < 3)) return unclear('figures_not_aligned');
  }
  // Last, the positive evidence: without it this may well be one hotel with a slash in its name.
  const ids = parts.map((part) => input.hotelIdOf(part));
  if (ids.some((hotelId) => hotelId === null) || new Set(ids).size !== parts.length) {
    return unclear('parts_not_known');
  }
  return { name: first, sharedWith: rest, sourceText: asRead, status: 'split', reason: null };
}
