/**
 * Rate sheet ingestion (Phase 3): what the extraction model must return, the
 * request bodies of the review screen, and the shapes the admin API returns.
 */
import { z } from 'zod';
import type { ExtractionStatus, RatePackageStatus } from '../status.js';
import { RATE_PACKAGE_STATUSES } from '../status.js';
import { SourceCellsSchema, type SourceCells } from '../cells.js';
import { citySchema, pricingModeSchema } from './collections.js';
import { isoDate, objectId } from './common.js';

// --- extraction result ------------------------------------------------------
/** SAR amount as printed, up to two decimal places, or null when empty or unreadable. */
const printedAmount = z.number().finite().nullish();

export const ExtractedHotelRowSchema = z.object({
  city: citySchema,
  /** Exactly as printed. */
  name: z.string().trim().min(1).max(200),
  aliasesPrinted: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
  distanceText: z.string().trim().max(300).nullish(),
  distanceMeters: z.number().finite().nullish(),
  transportText: z.string().trim().max(300).nullish(),
  /**
   * The row's cells copied exactly as printed (cells.ts). When present, the server reads
   * the prices and the pricing mode from this text and treats the fields below as the
   * model's own claim, to be checked against it. Absent on older answers and on providers
   * that were not asked for it: those rows are handled as before.
   */
  cells: SourceCellsSchema.optional(),
  /**
   * Other hotel names printed on the same line at the same rate. The row stays one entry; the
   * names are kept for staff to confirm, never copied into separate rows.
   */
  sharedWith: z.array(z.string().trim().min(1).max(200)).max(5).default([]),
  pricingMode: pricingModeSchema,
  /** The ROOM column (per room, per night). */
  room: printedAmount,
  perPerson: z
    .object({
      quint: printedAmount,
      quad: printedAmount,
      triple: printedAmount,
      double: printedAmount,
    })
    .default({}),
  flatNote: z.string().trim().max(600).nullish(),
  page: z.number().int().min(1).default(1),
  row: z.number().int().min(0).default(0),
  confidence: z.number().min(0).max(1).default(0.5),
});

export const ExtractedPackSchema = z.object({
  supplierName: z.string().nullish(),
  packName: z.string().trim().min(1).max(120),
  seasonLabel: z.string().trim().max(120).nullish(),
  /** Null when the model could not read it; that blocks publishing. */
  nightFrom: isoDate.nullable(),
  nightTo: isoDate.nullable(),
  effectiveFrom: isoDate.nullish(),
  issueDate: isoDate.nullish(),
  /** Not restricted here: a non-SAR sheet must be flagged, not thrown away. */
  currency: z.string().trim().min(1).max(10),
  visa: z.object({
    directPerPerson: printedAmount,
    indirectByGroupSize: z
      .object({ '1': printedAmount, '2': printedAmount, '3': printedAmount, '4': printedAmount })
      .default({}),
    infant: printedAmount,
    notes: z.string().trim().max(600).nullish(),
  }),
  hotels: z.array(ExtractedHotelRowSchema).max(200),
  warnings: z.array(z.string()).default([]),
});

/**
 * One uploaded file often holds several packs (the WMT PDF has three, one per
 * page), so the model returns a list. docs/03 section 3 describes one entry.
 */
export const ExtractionResultSchema = z.object({
  packs: z.array(ExtractedPackSchema).min(1).max(12),
});

export type ExtractedHotelRow = z.infer<typeof ExtractedHotelRowSchema>;
export type ExtractedPack = z.infer<typeof ExtractedPackSchema>;
export type ExtractionResult = z.infer<typeof ExtractionResultSchema>;

// --- review screen request bodies ------------------------------------------
/** Halalas. Zero is storable so staff can see it; validation then blocks it. */
const editableMinor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();

/**
 * The pack revision the client was looking at. Required for every change to an existing
 * pack: missing or malformed is refused (400), out of date is refused (409 pack_changed).
 * For a row it is the revision of the row's pack.
 */
const expectedRevision = z.number().int().min(0);
/**
 * The fingerprint of the exact warnings staff read and accepted (the API sends it with
 * them). Leave it out when there were none. If the warnings are different by the time the
 * change is made, it is refused (409 warnings_changed).
 */
const acknowledgedWarnings = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'Expected a warnings fingerprint')
  .optional();
/** expectedRevision names what to check; on its own it changes nothing. */
const changesSomething = (body: object) =>
  Object.keys(body).some((key) => key !== 'expectedRevision');

export const UpdateRatePackageBodySchema = z
  .object({
    packName: z.string().trim().min(1).max(120).optional(),
    seasonLabel: z.string().trim().max(120).nullable().optional(),
    nightFrom: isoDate.nullable().optional(),
    nightTo: isoDate.nullable().optional(),
    effectiveFrom: isoDate.nullable().optional(),
    issueDate: isoDate.nullable().optional(),
    /** The published pack this one replaces, or null for none. */
    supersedesId: objectId.nullable().optional(),
    visa: z
      .object({
        directPerPersonMinor: editableMinor.optional(),
        indirectByGroupSizeMinor: z
          .object({
            '1': editableMinor.optional(),
            '2': editableMinor.optional(),
            '3': editableMinor.optional(),
            '4': editableMinor.optional(),
          })
          .optional(),
        infantMinor: editableMinor.optional(),
        appliesNote: z.string().trim().max(600).nullable().optional(),
      })
      .optional(),
    expectedRevision,
  })
  .refine(changesSomething, { message: 'Nothing to update' });

/**
 * Staff settling a row whose reading disagrees with the printed cells.
 *  - accepted_source: "I checked the original; the stored figures are what it prints."
 *  - keep_on_request: the row stays "price on request"; any figure the model returned is discarded.
 *  - staff_price: staff give a price for a row the sheet marks ON BOOKING. Needs a reason and
 *    an explicit acknowledgement. The price is recorded as staff-confirmed, not as extracted.
 */
export const SOURCE_REVIEW_RESOLUTIONS = [
  'accepted_source',
  'keep_on_request',
  'staff_price',
] as const;
export type SourceReviewResolution = (typeof SOURCE_REVIEW_RESOLUTIONS)[number];

export const SourceReviewBodySchema = z.object({
  resolution: z.enum(SOURCE_REVIEW_RESOLUTIONS),
  reason: z.string().trim().min(5).max(300).optional(),
  /** Must be true for staff_price: staff accept that this price is not on the supplier sheet. */
  acknowledged: z.boolean().optional(),
  /**
   * Must be true for accepted_source: the person opened the original page and compared this row
   * with it. Accepting a reading is a statement about the original, never a click-through.
   */
  inspectedOriginal: z.boolean().optional(),
  /**
   * The row picture the person looked at (GET /hotel-rates/:id/source-inspection). Required for a
   * row whose position on its page is known: the server draws the picture again and refuses the
   * decision unless it hashes to this value.
   */
  inspection: z.object({ cropSha256: z.string().regex(/^[0-9a-f]{64}$/i) }).optional(),
});
export type SourceReviewBody = z.infer<typeof SourceReviewBodySchema>;

const perPersonEdit = z.object({
  quint: editableMinor.optional(),
  quad: editableMinor.optional(),
  triple: editableMinor.optional(),
  double: editableMinor.optional(),
});

export const UpdateHotelRateBodySchema = z
  .object({
    pricingMode: pricingModeSchema.optional(),
    roomPriceMinor: editableMinor.optional(),
    perPersonMinor: perPersonEdit.optional(),
    flatNote: z.string().trim().max(600).nullable().optional(),
    /** How staff settled a conflict between the reading and the printed sheet (below). */
    sourceReview: SourceReviewBodySchema.optional(),
    expectedRevision,
  })
  .refine(changesSomething, { message: 'Nothing to update' });

/** Add a row by hand, for a hotel the extraction missed. */
export const AddHotelRateBodySchema = z.object({
  hotelId: objectId,
  pricingMode: pricingModeSchema,
  roomPriceMinor: editableMinor.default(null),
  perPersonMinor: perPersonEdit.default({}),
  flatNote: z.string().trim().max(600).nullable().default(null),
  /** Needed for a price on a hotel whose row the page image showed as ON BOOKING or unclear. */
  sourceReview: SourceReviewBodySchema.optional(),
  expectedRevision,
});

/**
 * Staff saying what a joined or unclear hotel name on one printed row means. Either decision is
 * about the original page, so it names the row picture and file the person looked at, and says why.
 *  - shared: one row, one price, several approved hotels. No further rows or prices are made.
 *  - each: the same, but every chosen hotel gets a rate of its own with the same figures.
 *  - one_hotel: the complete printed name is one approved hotel. No alias is learned.
 *  - reversed: the earlier decision is withdrawn; it stays in the history.
 */
export const NAME_DECISIONS = ['shared', 'each', 'one_hotel', 'reversed'] as const;
export type NameDecisionKind = (typeof NAME_DECISIONS)[number];

const hex64 = z.string().regex(/^[0-9a-f]{64}$/i);
const nameDecisionBasics = {
  reason: z.string().trim().min(5).max(300),
  inspection: z.object({ cropSha256: hex64, documentSha256: hex64 }),
  expectedRevision,
};

const manyHotels = {
  hotelIds: z
    .array(objectId)
    .min(2)
    .max(6)
    .refine((ids) => new Set(ids).size === ids.length, 'Each hotel can be chosen only once'),
  confirmShownTogether: z.literal(true),
  confirmPriceApplies: z.literal(true),
  ...nameDecisionBasics,
};

export const NameDecisionBodySchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('shared'), ...manyHotels }),
  z.object({ decision: z.literal('each'), ...manyHotels }),
  z.object({
    decision: z.literal('one_hotel'),
    hotelId: objectId,
    confirmOneHotel: z.literal(true),
    ...nameDecisionBasics,
  }),
  z.object({ decision: z.literal('reversed'), ...nameDecisionBasics }),
]);
export type NameDecisionBody = z.infer<typeof NameDecisionBodySchema>;

/** Resolve a name the system did not recognise. */
export const ConfirmHotelBodySchema = z.discriminatedUnion('action', [
  /** It is a new hotel: create it from what the sheet prints. */
  z.object({ action: z.literal('create'), expectedRevision }),
  /**
   * It is an existing hotel under another name: remember the name as an alias. If the printed
   * name does not look like the hotel, the request is refused (409 weak_name_match) unless
   * `confirmWeakMatch` is true; a confirmed weak link applies to this row only and teaches nothing.
   */
  z.object({
    action: z.literal('map'),
    hotelId: objectId,
    confirmWeakMatch: z.boolean().optional(),
    expectedRevision,
  }),
]);

export const PublishBodySchema = z.object({ expectedRevision, acknowledgedWarnings });

export const RejectBodySchema = z.object({
  reason: z.string().trim().max(300).optional(),
  expectedRevision,
});

/** Recheck saves the result of validation, so it names the revision it was asked about. */
export const ValidateBodySchema = z.object({ expectedRevision });

/** Names both packs a rollback acts on, as they were in the summary staff read. */
export const RollbackBodySchema = z.object({
  expectedRevision,
  previousId: objectId,
  previousRevision: z.number().int().min(0),
  acknowledgedWarnings,
});

/** A row deletion has no body, so the revision travels in the query string. */
export const DeleteHotelRateQuerySchema = z.object({
  expectedRevision: z
    .string()
    .regex(/^\d{1,9}$/, 'Expected a whole number from 0 up')
    .transform(Number),
});

export const RatePackageListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(RATE_PACKAGE_STATUSES).optional(),
  supplierId: objectId.optional(),
});

export type UpdateRatePackageBody = z.infer<typeof UpdateRatePackageBodySchema>;
export type UpdateHotelRateBody = z.infer<typeof UpdateHotelRateBodySchema>;
export type AddHotelRateBody = z.infer<typeof AddHotelRateBodySchema>;
export type ConfirmHotelBody = z.infer<typeof ConfirmHotelBodySchema>;
export type PublishBody = z.infer<typeof PublishBodySchema>;
export type RejectBody = z.infer<typeof RejectBodySchema>;
export type RollbackBody = z.infer<typeof RollbackBodySchema>;
export type RatePackageListQuery = z.infer<typeof RatePackageListQuerySchema>;

// --- admin API responses ----------------------------------------------------
export type PricingMode = z.infer<typeof pricingModeSchema>;

export interface ValidationIssue {
  /** Stable machine code, e.g. "derived_mismatch". */
  code: string;
  message: string;
  /** What it points at, e.g. "rate:<hotelRateId>" or "visa" or "header". */
  path?: string;
}

export interface PackageValidation {
  blocking: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface PerPersonMinor {
  quint: number | null;
  quad: number | null;
  triple: number | null;
  double: number | null;
}

/**
 * What the page image shows for a row's price area (apps/api page-layout.ts): separate price
 * cells, one merged cell (ON BOOKING), or something in between. Geometry only, never a price.
 */
export const ROW_LAYOUT_VERDICTS = ['merged', 'separated', 'ambiguous'] as const;
export type RowLayoutVerdict = (typeof ROW_LAYOUT_VERDICTS)[number];

/** The page-image evidence for a row: the verdict and where the row sits on its page image. */
export interface RowLayoutView {
  verdict: RowLayoutVerdict;
  page?: number;
  /** The row's band, in pixels of an image width x height (the page as rendered for the check). */
  top?: number;
  bottom?: number;
  width?: number;
  height?: number;
}

/** What the model returned for a row, exactly as read. Whole SAR as printed, not halalas. */
export interface ExtractedRowView {
  /** What the page image shows for the row's price area; absent when it was not checked. */
  layout?: RowLayoutView | null;
  /** The row's cells as printed, when the reading included them. */
  cells?: SourceCells | null;
  /** The model's own distance reading; the stored distance comes from cells.distance. */
  distanceText?: string | null;
  distanceMeters?: number | null;
  /** Other hotel names the model saw on the same printed line. */
  sharedWith?: string[];
  pricingMode: PricingMode | null;
  room: number | null;
  perPerson: {
    quint: number | null;
    quad: number | null;
    triple: number | null;
    double: number | null;
  };
  flatNote: string | null;
}

/** What the system stored from the model's row at ingestion, before any staff edit. */
export interface IngestedRowView {
  pricingMode: PricingMode | null;
  roomPriceMinor: number | null;
  perPersonMinor: PerPersonMinor;
}

/** Where a price kept from an earlier sheet was read, and that sheet's issue date. */
export interface KeptFrom {
  sourceDocumentId: string;
  issueDate: string | null;
}

/** What the printed cells say about a row, and whether anything disagrees with them. */
export interface SourceEvidenceView {
  /** The pricing mode the printed cells give; null when they say nothing. */
  derivedMode: PricingMode | null;
  /** Everything that disagrees with the printed cells, in plain words. */
  findings: { code: string; message: string }[];
  /** True when a person has settled the findings (see SourceReviewBodySchema). */
  resolved: boolean;
}

export interface SourceReviewView {
  resolution: SourceReviewResolution;
  reason: string | null;
  /** True when the person confirmed they compared the row with the original page. */
  inspectedOriginal?: boolean;
  /** What they were shown: the original file, page, crop box and crop hash (source-inspection.ts). */
  inspection?: {
    documentId: string;
    documentSha256: string;
    page: number;
    cropSha256: string;
  } | null;
  byName: string | null;
  at: string | null;
}

/** Where a row's current prices came from. */
export type PriceOrigin = 'extracted' | 'staff_edited' | 'staff_confirmed';

/** Why a recorded name decision no longer matches what it was made on. */
export type NameDecisionStaleReason =
  | 'source_changed'
  | 'crop_changed'
  | 'text_changed'
  | 'hotel_changed'
  | 'link_changed'
  | 'duplicate_row';

export interface NameDecisionEntry {
  id: string;
  decision: NameDecisionKind;
  /** The hotels chosen, with the names they had then. */
  hotels: { id: string; name: string }[];
  reason: string;
  byName: string | null;
  at: string;
  page: number;
  cropSha256: string;
  documentSha256: string;
  printedText: string;
}

/** Present on rows whose hotel name is joined or unclear. */
export interface NameDecisionView {
  state: 'unresolved' | 'decided' | 'stale' | 'reversed';
  staleReason: NameDecisionStaleReason | null;
  /** False when the row was not located on its page, so no decision can be tied to it. */
  canDecide: boolean;
  /** The complete name as the sheet printed it. */
  printedText: string;
  /** The hotel names joined in the row name by "/"; one entry when it is not joined. */
  names?: string[];
  /** The name exactly as the reader gave it. */
  nameAsRead: string | null;
  /** Newest first. The first is the one in force unless the state says otherwise. */
  history: NameDecisionEntry[];
}

export interface HotelRateView {
  /** Source evidence for the row; absent on rows read before cells were recorded. */
  sourceEvidence?: SourceEvidenceView | null;
  sourceReview?: SourceReviewView | null;
  nameDecision?: NameDecisionView | null;
  priceOrigin?: PriceOrigin;
  /** Set when the new sheet did not give this hotel and its earlier price was kept. */
  keptFrom?: KeptFrom | null;
  id: string;
  packageId: string;
  /** Null until staff confirm which hotel the printed name means. */
  hotelId: string | null;
  hotelName: string | null;
  printed: {
    city: 'makkah' | 'madinah';
    name: string;
    aliases: string[];
    distanceText: string | null;
    distanceMeters: number | null;
    transportText: string | null;
    /** Small text printed beside the hotel name. Never a distance, never a price. */
    descriptor?: string | null;
    /** How the pages of the original spell the hotel, when that differs from `name`. */
    sourceSpelling?: string | null;
    /** The complete printed text of a name that was split into name + sharedWith (or not split). */
    sourceText?: string | null;
    /** Other hotel names printed on the same line at the same rate (one source row). */
    sharedWith?: string[];
  };
  /** A close match offered to staff. Never applied automatically. */
  suggestedHotelId: string | null;
  suggestedHotelName: string | null;
  pricingMode: PricingMode;
  roomPriceMinor: number | null;
  perPersonMinor: PerPersonMinor;
  flatNote: string | null;
  sourcePage: number;
  sourceRow: number;
  confidence: number;
  /** True once a staff user changed the extracted values. */
  edited: boolean;
  /**
   * The model's original answer for this row, the stored result of it at ingestion, and what the
   * system changed in between (plain language). Optional: rows made by hand, and rows read before
   * this was recorded, have none. The current values are the fields above.
   */
  extracted?: ExtractedRowView | null;
  ingested?: IngestedRowView | null;
  systemChanges?: string[];
}

export interface VisaRateView {
  directPerPersonMinor: number | null;
  indirectByGroupSizeMinor: {
    '1': number | null;
    '2': number | null;
    '3': number | null;
    '4': number | null;
  };
  infantMinor: number | null;
  /** Staff only until confirmed with the supplier. */
  appliesNote: string | null;
}

export interface RatePackageSummary {
  id: string;
  supplierId: string;
  sourceDocumentId: string;
  packName: string;
  seasonLabel: string | null;
  nightFrom: string | null;
  nightTo: string | null;
  issueDate: string | null;
  status: RatePackageStatus;
  version: number;
  blockingCount: number;
  warningCount: number;
  publishedAt: Date | null;
}

/**
 * What the API sends for one pack. `revision` is kept apart from RatePackageDetail so that
 * screens which only list packs are unaffected.
 */
export interface RatePackageDetailResponse extends RatePackageDetail {
  /** Send it back as expectedRevision with every change. */
  revision: number;
  /** Names exactly these warnings; null when there are none. */
  warningsFingerprint: string | null;
  /** Set when the visa prices were kept from an earlier sheet. */
  visaKeptFrom?: KeptFrom | null;
  /** For a draft that replaces a published pack: what publishing it would change. */
  comparison?: PackComparison | null;
}

export type ComparisonStatus =
  'needs_check' | 'removed' | 'missing_kept' | 'changed' | 'new' | 'unchanged';

export interface ComparedPrices {
  pricingMode: PricingMode;
  roomPriceMinor: number | null;
  perPersonMinor: PerPersonMinor;
  flatNote: string | null;
}

export interface ComparisonRow {
  /** The draft's row; null for a hotel that publishing would remove. */
  rateId: string | null;
  name: string;
  city: 'makkah' | 'madinah';
  status: ComparisonStatus;
  before: ComparedPrices | null;
  after: ComparedPrices | null;
}

export interface PackComparison {
  with: { id: string; packName: string; version: number; issueDate: string | null };
  /** True when the nights and currency match, so what the sheet leaves out is kept. */
  keepsMissing: boolean;
  rows: ComparisonRow[];
  visa: { status: 'kept' | 'changed' | 'unchanged'; before: VisaRateView; after: VisaRateView };
}

/** What staff read before rolling back, judged on what is stored at that moment. */
export interface RollbackPreview {
  /** The live pack that would be replaced. */
  revision: number;
  previous: {
    id: string;
    revision: number;
    packName: string;
    version: number;
    nightFrom: string | null;
    nightTo: string | null;
    rowCount: number;
  };
  /** What validating the earlier version finds now: problems first, then warnings. */
  blocking: ValidationIssue[];
  warnings: ValidationIssue[];
  warningsFingerprint: string | null;
}

export interface RatePackageDetail extends RatePackageSummary {
  supplierName: string;
  effectiveFrom: string | null;
  currency: string;
  supersedesId: string | null;
  publishedByName: string | null;
  validation: PackageValidation;
  visa: VisaRateView;
  rates: HotelRateView[];
  /** Published packs this one could be marked as replacing. */
  replaceable: { id: string; packName: string; nightFrom: string | null; nightTo: string | null }[];
  canRollback: boolean;
}

export interface SourceDocumentView {
  id: string;
  supplierId: string;
  supplierName: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  receivedAt: Date;
  uploadedByName: string | null;
  extractionStatus: ExtractionStatus;
  extractionModel: string | null;
  /** A plain message for staff. Raw model output is never returned by the API. */
  extractionError: string | null;
  /** The same outcome as a code, so the screen can show it in the viewer's language. */
  extractionErrorCode?: ExtractionErrorCode | null;
  /** A malware scan has found this file, or an identical upload, infected. */
  infected?: boolean;
  notes: string | null;
  packages: RatePackageSummary[];
}

/** Why a reading produced no drafts, as far as staff need to know. */
export type ExtractionErrorCode =
  | 'scan_infected'
  | 'scan_failed'
  | 'file_too_large'
  | 'reading_outdated'
  | 'reading_not_saved'
  | 'read_failed';

/** Upload limits, shared so the browser can check before sending. */
export const RATE_SHEET_MAX_BYTES = 20 * 1024 * 1024;
export const RATE_SHEET_MIME_TYPES = ['application/pdf', 'image/png', 'image/jpeg'] as const;
export type RateSheetMimeType = (typeof RATE_SHEET_MIME_TYPES)[number];
