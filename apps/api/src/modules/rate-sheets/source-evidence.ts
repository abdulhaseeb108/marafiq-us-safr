import {
  PRICE_COLUMNS,
  deriveFromCells,
  hasPriceEvidence,
  parseDistanceCell,
  type ExtractedRowView,
  type PriceColumn,
  type PricingMode,
  type SourceReviewResolution,
  type ValidationIssue,
} from '@marafiq/shared';

/**
 * Checks a hotel row against the cells the sheet printed.
 *
 * The extraction model copies each cell's text; cells.ts reads what that text means. This
 * module compares that reading with what the model claimed (mode and figures) and with what is
 * stored now, and reports every disagreement. It only looks: it never changes a figure, never
 * calculates one, and never chooses between the model and the sheet on a person's behalf.
 *
 * Rows read before cells were recorded have no `cells`, so there is nothing to compare with and
 * they are left to the older rules (validation.ts). Pure: no database.
 */
export interface SourceFinding {
  code:
    | 'source_cells_inconsistent'
    | 'source_cells_missing'
    | 'mode_conflicts_with_source'
    | 'on_request_has_price'
    | 'room_cell_dropped'
    | 'per_person_cell_dropped'
    | 'figure_not_in_source'
    | 'distance_in_price_field'
    | 'mixed_captions'
    | 'distance_cell_mismatch'
    | 'room_basis_in_dist_column'
    | 'shared_name_on_own_row'
    | 'layout_cell_unclear'
    | 'layout_priced_but_on_request';
  message: string;
}

export interface SourceReviewInput {
  resolution: SourceReviewResolution;
  reason: string | null;
  /** The person confirmed they compared the row with the original page. */
  inspectedOriginal?: boolean;
}

export interface SourceCheck {
  /** The mode the printed cells give; null when they say nothing or there are no cells. */
  derivedMode: PricingMode | null;
  /** Everything that disagrees with the printed cells. */
  findings: SourceFinding[];
  /** The sheet says ON BOOKING / ON REQUEST for this row. */
  onRequestSource: boolean;
}

const LABEL: Record<PriceColumn, string> = {
  quint: 'QUINT',
  quad: 'QUAD',
  triple: 'TRIPLE',
  double: 'DOUBLE',
  room: 'ROOM',
};

/**
 * Findings that never block: staff see them as warnings and acknowledge them before publishing.
 * They do not change a price or a mode.
 */
export const SOFT_SOURCE_CODES: ReadonlySet<SourceFinding['code']> = new Set([
  'mixed_captions',
  'distance_cell_mismatch',
  'layout_priced_but_on_request',
]);

/**
 * The ON BOOKING conflicts a staff price may settle. Everything else (a distance in a price cell,
 * a figure the sheet does not print) still blocks, so a staff price never hides a reading fault.
 */
const STAFF_PRICE_SETTLES: ReadonlySet<SourceFinding['code']> = new Set([
  'mode_conflicts_with_source',
  'on_request_has_price',
  'source_cells_inconsistent',
  'layout_cell_unclear',
]);

const sameAmount = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;

/** Compare the model's answer for a row with the cells the sheet printed. */
export function compareWithSource(
  extracted: ExtractedRowView | null | undefined,
  distanceMeters: number | null,
): SourceCheck | null {
  const cells = extracted?.cells;
  if (!extracted) return null;
  if (!cells) {
    // No printed cells to compare with. The page image still decides a merged or unclear price
    // area: such a row holds no price, and staff must settle it, with or without cells.
    const verdict = extracted.layout?.verdict;
    if (verdict !== 'merged' && verdict !== 'ambiguous') return null;
    const claimsAny =
      extracted.room !== null || Object.values(extracted.perPerson).some((v) => v !== null);
    const findings: SourceFinding[] = [];
    if (verdict === 'ambiguous') {
      findings.push({
        code: 'layout_cell_unclear',
        message:
          'The page image does not clearly show separate price cells for this row, so no price was stored for it. Compare it with the original page, then keep it as price on request or give a staff price.',
      });
    } else if (claimsAny) {
      findings.push({
        code: 'on_request_has_price',
        message:
          "The page image shows one merged cell across this row's price columns (ON BOOKING), but the reading returned a price. That price was not stored.",
      });
    }
    return { derivedMode: 'on_request', findings, onRequestSource: true };
  }

  const claimed: Record<PriceColumn, number | null> = {
    quint: extracted.perPerson.quint,
    quad: extracted.perPerson.quad,
    triple: extracted.perPerson.triple,
    double: extracted.perPerson.double,
    room: extracted.room,
  };
  const claimsFigure = PRICE_COLUMNS.some((column) => claimed[column] !== null);
  const findings: SourceFinding[] = [];
  const layout = extracted.layout?.verdict ?? null;
  const printedDistance = parseDistanceCell(cells.distance);
  const claimedMeters = extracted.distanceMeters ?? null;
  if (
    printedDistance.meters !== null &&
    claimedMeters !== null &&
    printedDistance.meters !== claimedMeters
  ) {
    findings.push({
      code: 'distance_cell_mismatch',
      message: `The DIST column prints "${printedDistance.text}" but the reading gave ${claimedMeters} m. The printed column is stored; distance never affects the price.`,
    });
  } else if (printedDistance.text === null && (claimedMeters !== null || extracted.distanceText)) {
    findings.push({
      code: 'distance_cell_mismatch',
      message:
        'The DIST column is blank, but the reading gave a distance (possibly text printed beside the hotel name). No distance is stored from it.',
    });
  }

  // What the page image shows for the price area decides before the model's cells do, because it
  // is geometry (merged cell or not), not a reading. It never reads or changes a price.
  const cellMode = hasPriceEvidence(cells) ? deriveFromCells(cells).mode : null;
  if ((layout === 'merged' || layout === 'ambiguous') && cellMode !== 'on_request') {
    if (layout === 'ambiguous') {
      findings.push({
        code: 'layout_cell_unclear',
        message:
          'The page image does not clearly show separate price cells for this row, so no price was stored for it. Compare it with the original page, then keep it as price on request or give a staff price.',
      });
    } else if (claimsFigure) {
      const figures = PRICE_COLUMNS.filter((column) => claimed[column] !== null)
        .map((column) => `${LABEL[column]} ${claimed[column]}`)
        .join(', ');
      findings.push({
        code: 'on_request_has_price',
        message: `The page image shows one merged cell across this row's price columns (ON BOOKING), but the reading returned a price (${figures}). That price was not stored.`,
      });
    }
    return { derivedMode: 'on_request', findings, onRequestSource: true };
  }
  if (layout === 'separated' && cellMode === 'on_request') {
    findings.push({
      code: 'layout_priced_but_on_request',
      message:
        'The page image shows separate price cells for this row, but the printed cells were read as ON BOOKING. Compare it with the original page.',
    });
  }

  if (!hasPriceEvidence(cells)) {
    // The model copied no price cell at all. Nothing printed can support a figure.
    if (claimsFigure) {
      findings.push({
        code: 'source_cells_missing',
        message:
          'The reading returned prices for this row but copied none of its printed cells, so they cannot be checked. Compare them with the original sheet.',
      });
    }
    return { derivedMode: null, findings, onRequestSource: false };
  }

  const derived = deriveFromCells(cells);
  findings.push(...derived.problems);
  const onRequestSource = derived.mode === 'on_request';

  if (derived.mode !== null && extracted.pricingMode !== derived.mode) {
    if (onRequestSource && claimsFigure) {
      // reported below, with the figures
    } else {
      findings.push({
        code: 'mode_conflicts_with_source',
        message: `The printed cells say ${modeWords(derived.mode)}, but the reading marked this row ${extracted.pricingMode ? modeWords(extracted.pricingMode) : 'with no pricing mode'}.`,
      });
    }
  }

  if (onRequestSource) {
    if (claimsFigure) {
      const figures = PRICE_COLUMNS.filter((column) => claimed[column] !== null)
        .map((column) => `${LABEL[column]} ${claimed[column]}`)
        .join(', ');
      findings.push({
        code: 'on_request_has_price',
        message: `The sheet says "${rowText(cells)}" for this row, but the reading returned a price (${figures}). That price was not stored.`,
      });
    }
    return { derivedMode: derived.mode, findings, onRequestSource };
  }

  const printed: Record<PriceColumn, number | null> = {
    quint: derived.perPerson.quint,
    quad: derived.perPerson.quad,
    triple: derived.perPerson.triple,
    double: derived.perPerson.double,
    room: derived.room,
  };
  for (const column of PRICE_COLUMNS) {
    const seen = printed[column];
    const said = claimed[column];
    const cell = cells[column]?.trim() || 'blank';
    // A flat (ROOM BASIS) row prints the same figure under every column; the reading may
    // rightly keep only the room price, so a null per-person claim is not a dropped cell.
    const flatClaim = derived.mode === 'flat_per_room' && extracted.pricingMode === 'flat_per_room';
    if (seen !== null && said === null && flatClaim && column !== 'room') continue;
    if (seen !== null && said === null) {
      findings.push({
        code: column === 'room' ? 'room_cell_dropped' : 'per_person_cell_dropped',
        message: `The ${LABEL[column]} cell prints "${cell}", but the reading left ${LABEL[column]} empty.`,
      });
    } else if (said !== null && (seen === null || !sameAmount(seen, said))) {
      const isDistance = distanceMeters !== null && sameAmount(said, distanceMeters);
      findings.push(
        isDistance
          ? {
              code: 'distance_in_price_field',
              message: `The reading put ${said} in ${LABEL[column]}, which is this hotel's distance in metres. The ${LABEL[column]} cell prints "${cell}".`,
            }
          : {
              code: 'figure_not_in_source',
              message: `The reading put ${said} in ${LABEL[column]}, but the ${LABEL[column]} cell prints "${cell}".`,
            },
      );
    }
  }
  return { derivedMode: derived.mode, findings, onRequestSource };
}

function modeWords(mode: PricingMode): string {
  return mode === 'on_request'
    ? 'price on request (ON BOOKING)'
    : mode === 'flat_per_room'
      ? 'priced per room (ROOM BASIS)'
      : 'per-person prices';
}

function rowText(cells: NonNullable<ExtractedRowView['cells']>): string {
  const texts = [cells.rowLabel, ...PRICE_COLUMNS.map((column) => cells[column])].filter(
    (text): text is string =>
      typeof text === 'string' && /book|request|طلب|بکنگ|درخواست/i.test(text),
  );
  return texts[0]?.trim() || 'ON BOOKING';
}

export interface SourceOutcome extends SourceCheck {
  /** Blocks publishing. Empty when the findings are settled. */
  blocking: ValidationIssue[];
  /** To be acknowledged before publishing. */
  warnings: ValidationIssue[];
  /** True when there is nothing left to settle. */
  resolved: boolean;
}

/**
 * Decide what blocks publishing, given what the row stores now and how staff settled it.
 *
 * - A row whose sheet says ON BOOKING stays "price on request" unless staff give a price with a
 *   reason and an acknowledgement (`staff_price`). Without that, a numeric mode blocks, and so
 *   does any price the model returned for it.
 * - A row whose stored mode differs from what the printed cells say blocks until staff accept it.
 * - Every other finding blocks until staff say they checked the original (`accepted_source`).
 */
export function judgeSource(input: {
  check: SourceCheck;
  /** The mode stored now. */
  pricingMode: PricingMode;
  review: SourceReviewInput | null;
  label: string;
  path: string;
}): SourceOutcome {
  const { check, pricingMode, review, label, path } = input;
  const blocking: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const findings: SourceFinding[] = check.findings.filter((f) => !SOFT_SOURCE_CODES.has(f.code));
  for (const soft of check.findings.filter((f) => SOFT_SOURCE_CODES.has(f.code))) {
    warnings.push({ code: soft.code, message: `"${label}": ${soft.message}`, path });
  }

  if (check.onRequestSource) {
    const keptOnRequest = pricingMode === 'on_request';
    const staffPriced = !keptOnRequest && review?.resolution === 'staff_price';
    if (!keptOnRequest && !staffPriced) {
      findings.push({
        code: 'mode_conflicts_with_source',
        message: `The sheet says this row is price on request, but it is stored as ${modeWords(pricingMode)}. To give a price, confirm it as a staff price with a reason.`,
      });
    }
    const unsettledByStaffPrice = findings.filter((f) => !STAFF_PRICE_SETTLES.has(f.code));
    const settled =
      (keptOnRequest && (findings.length === 0 || review?.resolution === 'keep_on_request')) ||
      (staffPriced && unsettledByStaffPrice.length === 0);
    if (!settled) {
      for (const finding of staffPriced ? unsettledByStaffPrice : findings) {
        blocking.push({ code: finding.code, message: `"${label}": ${finding.message}`, path });
      }
    }
    if (staffPriced && settled) {
      warnings.push({
        code: 'on_request_price_staff_confirmed',
        message: `"${label}": the sheet says ON BOOKING. The price stored here was given by staff, not read from the sheet. Reason: ${review?.reason ?? 'none given'}.`,
        path,
      });
    }
    return { ...check, findings, blocking, warnings, resolved: settled };
  }

  if (check.derivedMode !== null && pricingMode !== check.derivedMode) {
    findings.push({
      code: 'mode_conflicts_with_source',
      message: `The printed cells say ${modeWords(check.derivedMode)}, but this row is stored as ${modeWords(pricingMode)}.`,
    });
  }
  const settled = findings.length === 0 || review?.resolution === 'accepted_source';
  if (!settled) {
    for (const finding of findings) {
      blocking.push({ code: finding.code, message: `"${label}": ${finding.message}`, path });
    }
  }
  return { ...check, findings, blocking, warnings, resolved: settled };
}
