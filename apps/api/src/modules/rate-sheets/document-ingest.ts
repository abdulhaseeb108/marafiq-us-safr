/** Turning what was read into draft packs. */
import {
  ExtractionResultSchema,
  parseDistanceCell,
  parseMajorToMinor,
  type ExtractedPack,
  type ExtractionResult,
  type RateSheetMimeType,
} from '@marafiq/shared';
import mongoose from 'mongoose';
import {
  ExtractionFormatError,
  type ExtractionAdapter,
} from '../../adapters/extraction/extraction.js';
import { clearMatch, keepEarlierPrices } from './carry-over.js';
import { storedFigures } from './ingest-row.js';
import { assignRowLayouts, type PageLayout } from './page-layout.js';
import { priceSignature, resolveHotelClaims } from './hotel-claims.js';
import { HotelIndex } from './matching.js';
import { resolveSharedNames } from './shared-names.js';
import { loadPageTexts, revalidate } from './packages.service.js';
import {
  HotelRateModel,
  RatePackageModel,
  VisaRateModel,
  type SourceDocumentDoc,
} from './rate-sheet.model.js';

/** Whole SAR as printed -> halalas, without float arithmetic. Bad values become null. */
function toMinor(printed: number | null | undefined): number | null {
  if (printed === null || printed === undefined || !Number.isFinite(printed) || printed < 0) {
    return null;
  }
  try {
    return parseMajorToMinor(String(printed));
  } catch {
    return null;
  }
}

function describeProblems(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues
    .slice(0, 12)
    .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
    .join('; ')
    .slice(0, 1500);
}

/** Ask the model; if the answer does not fit the schema, ask once more with the reason. */
export async function extractWithRetry(
  adapter: ExtractionAdapter,
  doc: SourceDocumentDoc,
  file: Buffer,
): Promise<{ result: ExtractionResult | null; raw: unknown }> {
  let previousError: string | undefined;
  let raw: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      raw = await adapter.extract({
        file,
        mimeType: doc.mimeType as RateSheetMimeType,
        fileName: doc.fileName,
        previousError,
      });
    } catch (error) {
      if (!(error instanceof ExtractionFormatError)) throw error;
      previousError = error.message;
      continue;
    }
    const parsed = ExtractionResultSchema.safeParse(raw);
    if (parsed.success) return { result: parsed.data, raw };
    previousError = describeProblems(parsed.error.issues);
  }
  return { result: null, raw };
}

const ON_REQUEST_FIGURES = {
  pricingMode: 'on_request' as const,
  roomPriceMinor: null,
  perPersonMinor: { quint: null, quad: null, triple: null, double: null },
};

export async function ingestPack(
  doc: SourceDocumentDoc,
  extracted: ExtractedPack,
  hotels: HotelIndex,
  /** Every pack found in the same reading, this one included. */
  reading: readonly ExtractedPack[],
  /** What each page image shows for the price cells of its rows (page-layout.ts). */
  layouts: ReadonlyMap<number, PageLayout> | null = null,
): Promise<mongoose.Types.ObjectId> {
  const pack = await RatePackageModel.create({
    supplierId: doc.supplierId,
    sourceDocumentId: doc._id,
    packName: extracted.packName,
    seasonLabel: extracted.seasonLabel ?? undefined,
    nightFrom: extracted.nightFrom,
    nightTo: extracted.nightTo,
    effectiveFrom: extracted.effectiveFrom ?? null,
    issueDate: extracted.issueDate ?? null,
    currency: extracted.currency.toUpperCase(),
    status: 'draft',
    version: 1,
  });

  await VisaRateModel.create({
    packageId: pack._id,
    direct: { perPersonMinor: toMinor(extracted.visa.directPerPerson) },
    indirectByGroupSize: {
      '1': toMinor(extracted.visa.indirectByGroupSize['1']),
      '2': toMinor(extracted.visa.indirectByGroupSize['2']),
      '3': toMinor(extracted.visa.indirectByGroupSize['3']),
      '4': toMinor(extracted.visa.indirectByGroupSize['4']),
    },
    infantMinor: toMinor(extracted.visa.infant),
    appliesNote: extracted.visa.notes ?? undefined,
  });

  // First read every row: what the model said, what is stored from it, and which hotel it names.
  const layoutInfos = assignRowLayouts(
    extracted.hotels.map((row, index) => ({ page: row.page, row: row.row || index + 1 })),
    layouts,
  );
  // The text of each page, to tell one shared price row ("A/B" with one set of figures) from one
  // hotel whose name has a slash (shared-names.ts). Empty when it could not be read.
  const pageTexts = await loadPageTexts(doc._id);
  const prepared = extracted.hotels.map((read, index) => {
    const resolution = resolveSharedNames(
      {
        name: read.name,
        sharedWith: read.sharedWith,
        page: read.page,
        figuresPrinted: read.cells
          ? [
              read.cells.quint,
              read.cells.quad,
              read.cells.triple,
              read.cells.double,
              read.cells.room,
            ].some((cell) => typeof cell === 'string' && /\d/.test(cell))
          : read.room != null || Object.values(read.perPerson).some((n) => n != null),
        // The aliases printed beside the name count only for the complete name, not its parts.
        hotelIdOf: (name) =>
          hotels.match(read.city, name, name === read.name.trim() ? read.aliasesPrinted : [])
            .hotelId,
        otherRowNames: extracted.hotels
          .filter((other, at) => at !== index && other.page === read.page)
          .map((other) => other.name),
      },
      pageTexts,
    );
    // The row as stored: the same reading, with the hotel names as the sheet establishes them.
    const row = { ...read, name: resolution.name, sharedWith: resolution.sharedWith };
    // The distance is what the DIST column prints, read by the server; the model's own distance
    // reading is kept only to be compared with it (source-evidence.ts). It never touches a price.
    const printedDistance = row.cells
      ? parseDistanceCell(row.cells.distance)
      : { text: row.distanceText ?? null, meters: row.distanceMeters ?? null };
    const match = hotels.match(row.city, row.name, row.aliasesPrinted);
    const layoutInfo = layoutInfos[index] ?? null;
    const layout = layoutInfo?.verdict ?? null;
    // A merged (ON BOOKING) or unclear price area stores no price, whatever the model returned:
    // the reading stays in `extracted` for staff, who settle it against the original page.
    const { pricingMode, roomPriceMinor, perPersonMinor } =
      layout === 'merged' || layout === 'ambiguous'
        ? ON_REQUEST_FIGURES
        : storedFigures(row, toMinor);
    return {
      row,
      index,
      match,
      pricingMode,
      roomPriceMinor,
      perPersonMinor,
      printedDistance,
      layout,
      layoutInfo,
      resolution,
      nameAsRead: read.name,
    };
  });
  // Then decide which rows may link to the hotel they name. Rows that agree on the price are one
  // row printed twice: the first links, the rest stay unconfirmed for staff to remove. Rows that
  // disagree are a conflict: none links, and staff see every price (hotel-claims.ts).
  const claims = resolveHotelClaims(
    prepared.map((p) => ({
      hotelId: p.match.hotelId,
      signature: priceSignature({
        pricingMode: p.pricingMode,
        roomPriceMinor: p.roomPriceMinor,
        perPersonMinor: p.perPersonMinor,
      }),
    })),
  );
  const rows = prepared.map(
    ({
      row,
      index,
      match,
      pricingMode,
      roomPriceMinor,
      perPersonMinor,
      printedDistance,
      layoutInfo,
      resolution,
      nameAsRead,
    }) => {
      const claim = claims[index];
      const linked = claim === 'single' || claim === 'first';
      return {
        packageId: pack._id,
        hotelId: linked ? (match.hotelId ?? undefined) : undefined,
        suggestedHotelId:
          claim === 'duplicate' || claim === 'conflict'
            ? (match.hotelId ?? undefined)
            : (match.suggestedHotelId ?? undefined),
        printed: {
          city: row.city,
          name: row.name,
          aliases: row.aliasesPrinted,
          distanceText: printedDistance.text ?? undefined,
          distanceMeters:
            printedDistance.meters !== null && printedDistance.meters >= 0
              ? Math.round(printedDistance.meters)
              : undefined,
          transportText: row.transportText ?? undefined,
          descriptor: row.cells?.descriptor || undefined,
          sharedWith: row.sharedWith?.length ? row.sharedWith : undefined,
          // The complete printed text, when it was split or could not be: never lost to the split.
          sourceText: resolution.sourceText ?? undefined,
        },
        pricingMode,
        roomPriceMinor,
        perPersonMinor,
        flatNote: row.flatNote ?? undefined,
        sourcePage: row.page,
        sourceRow: row.row || index + 1,
        confidence: row.confidence,
        edited: false,
        // Kept so a reviewer can see the model's answer next to what was stored from it.
        extracted: {
          // What the page image shows for the price area; absent when it was not checked.
          ...(layoutInfo ? { layout: layoutInfo } : {}),
          // The cells as printed: the evidence every later check compares against.
          ...(row.cells ? { cells: row.cells } : {}),
          distanceText: row.distanceText ?? null,
          distanceMeters: row.distanceMeters ?? null,
          sharedWith: row.sharedWith ?? [],
          // The name exactly as the reader gave it, and how the server settled shared names.
          nameAsRead,
          sharedNames: { status: resolution.status, reason: resolution.reason },
          pricingMode: row.pricingMode,
          room: row.room ?? null,
          perPerson: {
            quint: row.perPerson.quint ?? null,
            quad: row.perPerson.quad ?? null,
            triple: row.perPerson.triple ?? null,
            double: row.perPerson.double ?? null,
          },
          flatNote: row.flatNote ?? null,
        },
        ingested: { pricingMode, roomPriceMinor, perPersonMinor },
      };
    },
  );
  if (rows.length > 0) await HotelRateModel.insertMany(rows);

  // A sheet for exactly the nights of one live pack updates it: what the sheet leaves out
  // is kept from that pack. Staff see every change, and nothing goes live until published.
  const updates = await clearMatch(pack, reading);
  if (updates) {
    pack.set('supersedesId', updates._id);
    await keepEarlierPrices(pack, updates);
  }

  // Moves the pack from draft to needs_review with its validation attached.
  await revalidate(pack);
  return pack._id;
}
