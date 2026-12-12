/**
 * The four collections behind rate sheets (docs/02 section 1):
 * sourceDocuments -> ratePackages -> hotelRates + visaRates.
 * Money is SAR halalas, stored as integers.
 */
import { EXTRACTION_STATUSES, RATE_PACKAGE_STATUSES, RATE_SHEET_MIME_TYPES } from '@marafiq/shared';
import { Schema, model } from 'mongoose';
import { DOCUMENT_INTELLIGENCE_MIME_TYPES } from '../document-intelligence/document-formats.js';

const { ObjectId, Mixed } = Schema.Types;

// --- sourceDocuments: the original file a supplier sent --------------------
const sourceDocumentSchema = new Schema(
  {
    supplierId: { type: ObjectId, ref: 'Supplier', required: true },
    intakePipeline: {
      type: String,
      enum: ['rate-sheet', 'document-intelligence'],
      default: 'rate-sheet',
      immutable: true,
    },
    fileKey: { type: String, required: true },
    fileName: { type: String, required: true },
    mimeType: {
      type: String,
      required: true,
      enum: [...new Set([...RATE_SHEET_MIME_TYPES, ...DOCUMENT_INTELLIGENCE_MIME_TYPES])],
    },
    sizeBytes: { type: Number, required: true },
    sha256: { type: String, required: true },
    receivedAt: { type: Date, required: true },
    uploadedBy: { type: ObjectId, ref: 'User' },
    extractionStatus: {
      type: String,
      required: true,
      enum: EXTRACTION_STATUSES,
      default: 'uploaded',
    },
    extractionStartedAt: { type: Date },
    /** The unpublished packs from this file as they were when the current reading began. */
    extractionBaseline: {
      type: [new Schema({ packageId: ObjectId, revision: Number }, { _id: false })],
      default: undefined,
    },
    extractionModel: { type: String },
    /** Raw model output, kept for diagnosis. Never returned by any API route. */
    extractionRaw: { type: Mixed },
    /** A plain message for staff when extraction failed. */
    extractionError: { type: String },
    /**
     * The one authoritative malware verdict (source-documents/scan-gate.ts). An
     * infected file is quarantined: it is never read, and never served for
     * download. `infected` is final (see the guards below the schema).
     */
    malwareScanStatus: { type: String, enum: ['clean', 'infected'] },
    /** Coordinates the scan: who is scanning now, and how the last try ended. */
    malwareScan: {
      token: { type: String },
      expiresAt: { type: Date },
      attempt: { type: Number },
      /** How the last try ended, if it gave no verdict. A clean record then stops counting. */
      failureStatus: { type: String },
      failureCode: { type: String },
      failedAt: { type: Date },
      checkedAt: { type: Date },
      /** What the last completed scan looked at and with what (scan-freshness.ts). */
      lastScan: {
        result: { type: String, enum: ['clean', 'infected'] },
        sha256: { type: String },
        engineVersion: { type: String },
        signatureVersion: { type: Number },
        /** As the scanner reported it; it names no time zone. */
        signatureBuildDate: { type: String },
        scannedAt: { type: Date },
      },
    },
    /** Written inside publishing transactions so they cannot miss a new infection. */
    publishGuard: { type: Number },
    /** Whether supporting text (OCR) has been queued for a rate sheet. */
    textQueue: {
      state: { type: String, enum: ['pending', 'queued', 'failed'] },
      at: { type: Date },
      failureCode: { type: String },
    },
    notes: { type: String, trim: true },
  },
  { collection: 'sourceDocuments', timestamps: true },
);
/*
 * `infected` is final. These guards make any other write of the verdict skip a document
 * that is already infected, whichever code makes it, including a save of a copy that was
 * loaded before the infection was recorded.
 */
const NOT_INFECTED = { malwareScanStatus: { $ne: 'infected' } };

sourceDocumentSchema.pre('save', function () {
  if (
    !this.isNew &&
    this.isModified('malwareScanStatus') &&
    this.malwareScanStatus !== 'infected'
  ) {
    this.$where = { ...this.$where, ...NOT_INFECTED };
  }
});

function changesVerdictAwayFromInfected(update: unknown): boolean {
  if (Array.isArray(update)) return JSON.stringify(update).includes('malwareScanStatus');
  const record = (update ?? {}) as Record<string, Record<string, unknown> | unknown>;
  const touched = (operator: string) => (record[operator] ?? {}) as Record<string, unknown>;
  if ('malwareScanStatus' in record) return record.malwareScanStatus !== 'infected';
  if ('malwareScanStatus' in touched('$unset') || 'malwareScanStatus' in touched('$rename')) {
    return true;
  }
  return ['$set', '$setOnInsert'].some((operator) => {
    const values = touched(operator);
    return 'malwareScanStatus' in values && values.malwareScanStatus !== 'infected';
  });
}

sourceDocumentSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate'], function () {
  // `and`, so the caller's own conditions on the verdict are kept as well.
  if (changesVerdictAwayFromInfected(this.getUpdate())) this.and([NOT_INFECTED]);
});
sourceDocumentSchema.pre(['replaceOne', 'findOneAndReplace'], function () {
  this.and([NOT_INFECTED]);
});

// The same file from the same supplier is a duplicate (docs/03 section 2.1).
sourceDocumentSchema.index({ supplierId: 1, sha256: 1 }, { unique: true });
// An infection is shared by every upload of identical bytes, whoever sent them.
sourceDocumentSchema.index({ sha256: 1 });

// --- ratePackages: one pack of nights and rates ----------------------------
const issueSchema = new Schema({ code: String, message: String, path: String }, { _id: false });

const ratePackageSchema = new Schema(
  {
    supplierId: { type: ObjectId, ref: 'Supplier', required: true },
    sourceDocumentId: { type: ObjectId, ref: 'SourceDocument', required: true },
    packName: { type: String, required: true, trim: true },
    seasonLabel: { type: String, trim: true },
    /** "YYYY-MM-DD", inclusive. Null on a draft whose dates could not be read. */
    nightFrom: { type: String, default: null },
    nightTo: { type: String, default: null },
    effectiveFrom: { type: String, default: null },
    issueDate: { type: String, default: null },
    currency: { type: String, required: true, default: 'SAR' },
    status: { type: String, required: true, enum: RATE_PACKAGE_STATUSES, default: 'draft' },
    version: { type: Number, required: true, default: 1 },
    /**
     * Raised by every change to the pack, its rows or visa prices, and by every change of
     * status (pack-mutation.ts). Not the version staff see. Missing means 0.
     */
    revision: { type: Number, default: 0 },
    /** The published pack this one replaces (or replaced) when published. */
    supersedesId: { type: ObjectId, ref: 'RatePackage', default: null },
    /**
     * Rows removed from this draft that the page image showed as ON BOOKING or unclear: the hotel
     * (and name) whose price may not be typed back in without a staff price, a reason and an
     * acknowledgement. Without this, deleting the row and adding it again would sidestep the check.
     */
    withheld: { type: [Schema.Types.Mixed], default: undefined },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: ObjectId, ref: 'User', default: null },
    /**
     * Set when the source file was found infected after these rates were published.
     * They stay published: staff investigate and decide.
     */
    sourceFlag: {
      code: { type: String },
      flaggedAt: { type: Date },
    },
    validation: {
      blocking: { type: [issueSchema], default: [] },
      warnings: { type: [issueSchema], default: [] },
    },
  },
  { collection: 'ratePackages', timestamps: true },
);
ratePackageSchema.index({ supplierId: 1, nightFrom: 1, nightTo: 1, status: 1 });
ratePackageSchema.index({ sourceDocumentId: 1 });

/**
 * Set on a price kept from the pack being replaced because the new sheet did not give it
 * (carry-over.ts). It stays as old as it was, and tied to the file it was read from, however
 * many packs it is copied through: the malware rules apply to that file too (pack-sources.ts).
 */
const carriedSchema = new Schema(
  {
    sourceDocumentId: { type: ObjectId, ref: 'SourceDocument', required: true },
    /** The issue date of the sheet it was read from. */
    issueDate: { type: String, default: null },
    /** The pack it was copied from. */
    fromPackageId: { type: ObjectId, ref: 'RatePackage', required: true },
  },
  { _id: false },
);

// --- hotelRates: one printed row -------------------------------------------
const hotelRateSchema = new Schema(
  {
    packageId: { type: ObjectId, ref: 'RatePackage', required: true },
    /** Unset while the printed name is an unconfirmed new-hotel candidate. */
    hotelId: { type: ObjectId, ref: 'Hotel' },
    /** What the sheet printed, kept so staff can check it against the original. */
    printed: {
      city: { type: String, required: true, enum: ['makkah', 'madinah'] },
      name: { type: String, required: true },
      aliases: { type: [String], default: [] },
      distanceText: { type: String },
      distanceMeters: { type: Number },
      transportText: { type: String },
      /** Small text printed beside the hotel name; never a distance or a price. */
      descriptor: { type: String },
      /**
       * How the pages of the original spell the hotel when that differs by a letter from the name
       * that was read (page-evidence.ts). The supplier's spelling, kept apart from `name` and from
       * the approved internal hotel name; never applied to either.
       */
      sourceSpelling: { type: String },
      /**
       * The complete printed name when it named several hotels and was split into name +
       * sharedWith (or could not be split): the sheet's own text, kept whole (shared-names.ts).
       */
      sourceText: { type: String },
      /** Other hotels printed on the same line at the same rate; staff confirm the shared price. */
      sharedWith: { type: [String], default: undefined },
    },
    /** A close match offered to staff; never applied automatically. */
    suggestedHotelId: { type: ObjectId, ref: 'Hotel' },
    pricingMode: {
      type: String,
      required: true,
      enum: ['derived_per_person', 'flat_per_room', 'on_request'],
    },
    /** Per room, per night. */
    roomPriceMinor: { type: Number, default: null },
    perPersonMinor: {
      quint: { type: Number, default: null },
      quad: { type: Number, default: null },
      triple: { type: Number, default: null },
      double: { type: Number, default: null },
    },
    flatNote: { type: String },
    sourcePage: { type: Number, required: true, default: 1 },
    sourceRow: { type: Number, required: true, default: 0 },
    confidence: { type: Number, required: true, default: 1 },
    /** True once a staff user changed the extracted values. */
    edited: { type: Boolean, required: true, default: false },
    /**
     * What the model returned for this row, exactly as read (SAR as printed). Written once at
     * ingestion and never changed, so a reviewer can always see the original next to what was
     * stored. Absent on rows created by hand and on rows read before this was recorded.
     */
    extracted: { type: Mixed },
    /**
     * What the system stored from it at ingestion, after normalisation and before any staff
     * edit. The current values are the fields above; comparing the three shows what the system
     * changed and what a person changed.
     */
    ingested: { type: Mixed },
    /**
     * How staff settled a disagreement between the reading and the cells the sheet printed
     * (source-evidence.ts). Absent unless they did. `staff_price` marks a price that staff gave
     * for a row the sheet says is ON BOOKING: it is theirs, not read from the sheet.
     */
    sourceReview: {
      type: new Schema(
        {
          resolution: {
            type: String,
            required: true,
            enum: ['accepted_source', 'keep_on_request', 'staff_price'],
          },
          reason: { type: String },
          /** The person confirmed they compared the row with the original page. */
          inspectedOriginal: { type: Boolean },
          /** The row picture they were shown, with the hashes that tie it to the original file. */
          inspection: { type: Schema.Types.Mixed },
          by: { type: ObjectId, ref: 'User', required: true },
          /** The user's name when they decided, so the record reads on its own. */
          byName: { type: String },
          at: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: undefined,
    },
    carried: { type: carriedSchema, default: undefined },
    /**
     * The latest staff decision about a joined or unclear name (name-decision.model.ts). Earlier
     * ones are kept there; this only says which is current.
     */
    nameDecisionId: { type: ObjectId, ref: 'NameDecision' },
    /** Set on a rate made for one hotel of a joined row ("create a rate for each"): the row it was made from. */
    splitFromId: { type: ObjectId, ref: 'HotelRate' },
  },
  { collection: 'hotelRates', timestamps: true },
);
// "One row per hotel in a pack" is enforced by validation (duplicate_hotel
// blocks publishing) and by the services, because unconfirmed rows have no
// hotel yet and a unique index would have to ignore them.
hotelRateSchema.index({ packageId: 1, hotelId: 1 });
hotelRateSchema.index({ hotelId: 1 });

// --- visaRates: the header block of one pack -------------------------------
const visaRateSchema = new Schema(
  {
    packageId: { type: ObjectId, ref: 'RatePackage', required: true, unique: true },
    direct: { perPersonMinor: { type: Number, default: null } },
    indirectByGroupSize: {
      '1': { type: Number, default: null },
      '2': { type: Number, default: null },
      '3': { type: Number, default: null },
      '4': { type: Number, default: null },
    },
    infantMinor: { type: Number, default: null },
    /** Shown to staff only until confirmed with the supplier. */
    appliesNote: { type: String },
    carried: { type: carriedSchema, default: undefined },
  },
  { collection: 'visaRates', timestamps: true },
);

export const SourceDocumentModel = model('SourceDocument', sourceDocumentSchema);
export const RatePackageModel = model('RatePackage', ratePackageSchema);
export const HotelRateModel = model('HotelRate', hotelRateSchema);
export const VisaRateModel = model('VisaRate', visaRateSchema);

// Taken from the models so they match exactly what queries return.
export type SourceDocumentDoc = InstanceType<typeof SourceDocumentModel>;
export type RatePackageDoc = InstanceType<typeof RatePackageModel>;
export type HotelRateDoc = InstanceType<typeof HotelRateModel>;
export type VisaRateDoc = InstanceType<typeof VisaRateModel>;
