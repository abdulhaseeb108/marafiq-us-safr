/**
 * The printed cells of one supplier-sheet hotel row, and what they say.
 *
 * The standard table reads, left to right: HOTEL, DISTANCE, then the pricing
 * columns QUINT, QUAD, TRIPLE, DOUBLE (each a per-person price) and ROOM (the
 * price of the whole room). The extraction model copies each cell's text exactly
 * as printed; this module, not the model, decides what that text means:
 *
 *  - an amount ("125", "777-SR", "١٢٥"),
 *  - blank,
 *  - a ROOM BASIS label,
 *  - ON BOOKING / ON REQUEST / PRICE ON REQUEST,
 *  - anything else (kept as printed; never read as a price).
 *
 * Nothing here calculates a price. A figure is only ever copied from the cell
 * that prints it, so a blank cell stays blank and one column is never derived
 * from, or replaced by, another. DISTANCE is carried separately and is never
 * read as a price.
 *
 * Pure and exact: no I/O, no rounding.
 */
import { z } from 'zod';

export const PRICE_COLUMNS = ['quint', 'quad', 'triple', 'double', 'room'] as const;
export type PriceColumn = (typeof PRICE_COLUMNS)[number];
export const SHARING_COLUMNS = ['quint', 'quad', 'triple', 'double'] as const;
export type SharingColumn = (typeof SHARING_COLUMNS)[number];

const cellText = z.string().trim().max(200).nullish();

/** Each cell's text exactly as printed; null for a blank cell. */
export const SourceCellsSchema = z.object({
  distance: cellText,
  quint: cellText,
  quad: cellText,
  triple: cellText,
  double: cellText,
  room: cellText,
  /** A label that spans the row, such as ROOM BASIS or ON BOOKING. */
  rowLabel: cellText,
  /**
   * The small caption printed under each price figure (ROOM BASIS, QUINT BED), copied as
   * printed; null for none. The only evidence that a row is priced per room.
   */
  captions: z
    .object({ quint: cellText, quad: cellText, triple: cellText, double: cellText, room: cellText })
    .optional(),
  /** Small text printed beside the hotel name (street, side, star rating, shuttle). Never the DIST column. */
  descriptor: cellText,
});
export type SourceCells = z.infer<typeof SourceCellsSchema>;

export type ParsedCell =
  | { kind: 'blank' }
  | { kind: 'amount'; value: number }
  | { kind: 'room_basis' }
  | { kind: 'on_request' }
  | { kind: 'other'; text: string };

/** Arabic-Indic and Persian digits to ASCII, and the usual look-alike punctuation. */
function normalizeText(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/[‎‏‪-‮]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const BLANK = /^(?:[-–—_.]+|n\/?a|nil|)$/i;
const ON_REQUEST =
  /(?:\bon\s*booking\b|\bon\s*request\b|\bprice\s*on\s*request\b|\bupon\s*request\b|بکنگ\s*پر|ریکوسٹ\s*پر|درخواست\s*پر)/i;
const ROOM_BASIS = /(?:\broom\s*basis\b|روم\s*بیس)/i;
const CURRENCY = '(?:SAR|SR|S\\.R\\.?|ر\\.?س|ریال|﷼)';
const AMOUNT = new RegExp(
  `^(?:${CURRENCY}\\s*)?(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d{1,2})?\\s*(?:-\\s*)?(?:${CURRENCY}|/-)?$`,
  'i',
);
/** A number with a length unit: a distance, never a price. */
const DISTANCE_LIKE = /\d\s*(?:km|kms|m|mtr|mtrs|meters?|metres?|میٹر|کلو\s*میٹر)\b/i;

export function parseCell(text: string | null | undefined): ParsedCell {
  if (text === null || text === undefined) return { kind: 'blank' };
  const cleaned = normalizeText(text);
  if (BLANK.test(cleaned)) return { kind: 'blank' };
  if (ON_REQUEST.test(cleaned)) return { kind: 'on_request' };
  if (ROOM_BASIS.test(cleaned)) return { kind: 'room_basis' };
  const match = AMOUNT.exec(cleaned);
  if (match) {
    const value = Number(`${(match[1] as string).replace(/,/g, '')}${match[2] ?? ''}`);
    if (Number.isFinite(value)) return { kind: 'amount', value };
  }
  return { kind: 'other', text: cleaned };
}

/** True when a cell prints a length ("250 m", "0.3 km"): it belongs to DISTANCE. */
export function looksLikeDistance(text: string | null | undefined): boolean {
  if (text === null || text === undefined) return false;
  return DISTANCE_LIKE.test(normalizeText(text));
}

export interface CellProblem {
  code:
    | 'source_cells_inconsistent'
    | 'distance_in_price_field'
    | 'mixed_captions'
    | 'room_basis_in_dist_column';
  message: string;
}

export interface CellDerivation {
  /** Null when no price cell and no label says anything. */
  mode: 'derived_per_person' | 'flat_per_room' | 'on_request' | null;
  /** Whole SAR as printed; null for a blank cell, a label, or an ON BOOKING row. */
  room: number | null;
  perPerson: Record<SharingColumn, number | null>;
  /** How the printed captions bear on the mode: ROOM BASIS under figures, none, or mixed. */
  captionEvidence: 'room_basis' | 'none' | 'mixed';
  problems: CellProblem[];
}

const QUINT_BED = /\bquint\s*bed\b/i;
const LENGTH = /(\d+(?:\.\d+)?)\s*-?\s*(km|kms|mtrs?|meters?|metres?|m)\b/gi;

/**
 * Distance text and metres from what the DIST column prints. Metres only when the cell
 * prints exactly one length; several lengths ('400-M 500-M') or none keep the text and
 * leave metres null. Never used in pricing.
 */
export function parseDistanceCell(text: string | null | undefined): {
  text: string | null;
  meters: number | null;
} {
  if (text === null || text === undefined) return { text: null, meters: null };
  const cleaned = normalizeText(text);
  if (BLANK.test(cleaned)) return { text: null, meters: null };
  const lengths = new Set<number>();
  for (const match of cleaned.matchAll(LENGTH)) {
    const value = Number(match[1]);
    const unit = (match[2] as string).toLowerCase();
    lengths.add(Math.round(unit.startsWith('k') ? value * 1000 : value));
  }
  // The DIST column is in metres: a bare whole number there is metres.
  if (lengths.size === 0 && /^\d{1,5}$/.test(cleaned)) lengths.add(Number(cleaned));
  const only = lengths.size === 1 ? [...lengths][0] : undefined;
  return { text: cleaned, meters: only ?? null };
}

/** True when the cells carry any text at all. Distance alone does not count. */
export function hasPriceEvidence(cells: SourceCells | null | undefined): boolean {
  if (!cells) return false;
  return [cells.quint, cells.quad, cells.triple, cells.double, cells.room, cells.rowLabel].some(
    (text) => parseCell(text).kind !== 'blank',
  );
}

/**
 * What the printed cells say. ON BOOKING anywhere in the row wins over every number:
 * a price is never produced for a row that says it has none, and a row that mixes the
 * two is reported as inconsistent for a person to settle.
 */
export function deriveFromCells(cells: SourceCells): CellDerivation {
  const problems: CellProblem[] = [];
  const parsed = Object.fromEntries(
    PRICE_COLUMNS.map((column) => [column, parseCell(cells[column])]),
  ) as Record<PriceColumn, ParsedCell>;
  const label = parseCell(cells.rowLabel);
  const all = [...PRICE_COLUMNS.map((column) => parsed[column]), label];

  for (const column of PRICE_COLUMNS) {
    const cell = parsed[column];
    if (cell.kind !== 'other') continue;
    if (looksLikeDistance(cells[column])) {
      problems.push({
        code: 'distance_in_price_field',
        message: `The ${column.toUpperCase()} cell prints "${cell.text}", which is a distance, not a price.`,
      });
    } else {
      problems.push({
        code: 'source_cells_inconsistent',
        message: `The ${column.toUpperCase()} cell prints "${cell.text}", which is not a price or a known label.`,
      });
    }
  }

  const amountOf = (column: PriceColumn): number | null => {
    const cell = parsed[column];
    return cell.kind === 'amount' ? cell.value : null;
  };
  const anyAmount = PRICE_COLUMNS.some((column) => amountOf(column) !== null);
  const onRequest = all.some((cell) => cell.kind === 'on_request');
  const roomBasis = all.some((cell) => cell.kind === 'room_basis');

  if (onRequest) {
    // ROOM BASIS printed in DIST and QUINT beside a merged ON BOOKING cell is the normal
    // ON BOOKING layout, not a contradiction. A figure in a price column is.
    if (anyAmount) {
      problems.push({
        code: 'source_cells_inconsistent',
        message:
          'The row prints ON BOOKING / ON REQUEST and also prints a figure in a price column. No price is taken from it.',
      });
    }
    return {
      mode: 'on_request',
      room: null,
      perPerson: { quint: null, quad: null, triple: null, double: null },
      captionEvidence: 'none',
      problems,
    };
  }

  // ROOM BASIS in the DIST column is normal only on an ON BOOKING row (handled above). On a priced
  // row it means the QUINT label was read as the distance, which shifts every figure one column to
  // the left. The figures are then in the wrong columns, so the row must not be trusted.
  if (anyAmount && parseCell(cells.distance).kind === 'room_basis') {
    problems.push({
      code: 'room_basis_in_dist_column',
      message:
        'The DIST column is read as "ROOM BASIS" on a priced row. The label probably belongs to the QUINT cell, which would put every figure one column too far left. Check each figure against its column on the original sheet.',
    });
  }

  // Captions under printed figures: the only evidence that figures are per room.
  let captionRoomBasis = 0;
  let captionOther = 0;
  for (const column of PRICE_COLUMNS) {
    if (amountOf(column) === null) continue;
    const caption = parseCell(cells.captions?.[column]);
    if (caption.kind === 'room_basis') captionRoomBasis += 1;
    else if (caption.kind !== 'blank' || QUINT_BED.test(cells.captions?.[column] ?? ''))
      captionOther += 1;
  }
  const mixed = captionRoomBasis > 0 && captionOther > 0;
  if (mixed) {
    problems.push({
      code: 'mixed_captions',
      message:
        'The captions under the figures differ (for example QUINT BED beside ROOM BASIS). Treated as per room; staff should confirm the basis.',
    });
  }
  const captionEvidence = mixed ? 'mixed' : captionRoomBasis > 0 ? 'room_basis' : 'none';
  const flat = roomBasis || captionRoomBasis > 0;

  const perPerson = {
    quint: amountOf('quint'),
    quad: amountOf('quad'),
    triple: amountOf('triple'),
    double: amountOf('double'),
  };
  const room = amountOf('room');
  if (flat) return { mode: 'flat_per_room', room, perPerson, captionEvidence, problems };
  if (anyAmount) return { mode: 'derived_per_person', room, perPerson, captionEvidence, problems };
  return { mode: null, room: null, perPerson, captionEvidence, problems };
}
