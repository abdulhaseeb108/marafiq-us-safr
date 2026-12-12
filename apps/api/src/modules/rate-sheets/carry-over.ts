/**
 * Updating a published price list with a new sheet. When a draft replaces a published pack
 * for exactly the same nights, whatever the new sheet does not give is kept from that pack,
 * marked with where and when it was read. Staff see each kept price as a warning and either
 * accept it or remove the row.
 *
 * Packs for other nights are never mixed: their prices are for other dates.
 *
 * Everything that writes here runs only inside a rate change (pack-mutation.ts).
 */
import {
  HotelRateModel,
  RatePackageModel,
  VisaRateModel,
  type RatePackageDoc,
  type VisaRateDoc,
} from './rate-sheet.model.js';

interface Dated {
  nightFrom?: string | null;
  nightTo?: string | null;
  currency: string;
}

const sameNightsAndCurrency = (a: Dated, b: Dated): boolean =>
  Boolean(a.nightFrom && a.nightTo) &&
  a.nightFrom === b.nightFrom &&
  a.nightTo === b.nightTo &&
  a.currency === b.currency;

/** The published pack this draft updates, or null if it updates none. */
export async function updatedPack(pack: RatePackageDoc): Promise<RatePackageDoc | null> {
  if (!pack.supersedesId) return null;
  const target = await RatePackageModel.findOne({
    _id: pack.supersedesId,
    supplierId: pack.supplierId,
    status: 'published',
  });
  return target && sameNightsAndCurrency(pack, target) ? target : null;
}

/**
 * The one published pack a newly read draft clearly updates. Clear means: it is the only
 * live pack of the supplier touching those nights, its nights and currency are the same,
 * and no other pack in the same reading is for those nights. Anything else is left for staff.
 */
export async function clearMatch(
  pack: RatePackageDoc,
  reading: readonly { nightFrom: string | null; nightTo: string | null }[],
): Promise<RatePackageDoc | null> {
  const { nightFrom, nightTo } = pack;
  if (!nightFrom || !nightTo) return null;
  const alike = reading.filter((p) => p.nightFrom === nightFrom && p.nightTo === nightTo);
  if (alike.length !== 1) return null;
  const touching = await RatePackageModel.find({
    supplierId: pack.supplierId,
    status: 'published',
    nightFrom: { $lte: nightTo },
    nightTo: { $gte: nightFrom },
  });
  const only = touching.length === 1 ? touching[0] : undefined;
  return only && sameNightsAndCurrency(pack, only) ? only : null;
}

const noVisaPrices = (visa: VisaRateDoc | null): boolean =>
  [
    visa?.direct?.perPersonMinor,
    visa?.indirectByGroupSize?.['1'],
    visa?.indirectByGroupSize?.['2'],
    visa?.indirectByGroupSize?.['3'],
    visa?.indirectByGroupSize?.['4'],
    visa?.infantMinor,
  ].every((amount) => amount === null || amount === undefined);

/**
 * Copies into the draft each hotel of `target` that the draft has no linked row for, and the
 * visa prices if the draft has none at all. An unrecognised row does not count as the hotel:
 * linking it later removes the kept copy.
 */
export async function keepEarlierPrices(
  pack: RatePackageDoc,
  target: RatePackageDoc,
): Promise<void> {
  const origin = (
    carried: { sourceDocumentId: unknown; issueDate?: string | null } | null | undefined,
  ) => ({
    // A price already kept once stays tied to the sheet it was first read from.
    sourceDocumentId: carried ? carried.sourceDocumentId : target.sourceDocumentId,
    issueDate: (carried ? carried.issueDate : target.issueDate) ?? null,
    fromPackageId: target._id,
  });

  const earlier = await HotelRateModel.find({ packageId: target._id })
    .sort({ sourcePage: 1, sourceRow: 1, _id: 1 })
    .lean();
  const own = await HotelRateModel.find({ packageId: pack._id })
    .select('hotelId suggestedHotelId extracted')
    .lean();
  const have = new Set(own.map((row) => String(row.hotelId)));
  // A row the page image showed as ON BOOKING (or unclear) is the sheet's answer for that hotel,
  // even before staff link it: an older price is never carried over it.
  for (const row of own) {
    const verdict = (row.extracted as { layout?: { verdict?: string } } | undefined)?.layout
      ?.verdict;
    if (row.suggestedHotelId && (verdict === 'merged' || verdict === 'ambiguous')) {
      have.add(String(row.suggestedHotelId));
    }
  }
  const missing = earlier.filter((row) => row.hotelId && !have.has(String(row.hotelId)));
  if (missing.length > 0) {
    await HotelRateModel.insertMany(
      missing.map((row) => ({
        packageId: pack._id,
        hotelId: row.hotelId,
        printed: row.printed,
        pricingMode: row.pricingMode,
        roomPriceMinor: row.roomPriceMinor,
        perPersonMinor: row.perPersonMinor,
        flatNote: row.flatNote,
        sourcePage: row.sourcePage,
        sourceRow: row.sourceRow,
        confidence: row.confidence,
        edited: row.edited,
        carried: origin(row.carried),
      })),
    );
  }

  const visa = await VisaRateModel.findOne({ packageId: pack._id });
  const old = await VisaRateModel.findOne({ packageId: target._id });
  if (old && noVisaPrices(visa) && !noVisaPrices(old)) {
    await VisaRateModel.updateOne(
      { packageId: pack._id },
      {
        $set: {
          direct: { perPersonMinor: old.direct?.perPersonMinor ?? null },
          indirectByGroupSize: {
            '1': old.indirectByGroupSize?.['1'] ?? null,
            '2': old.indirectByGroupSize?.['2'] ?? null,
            '3': old.indirectByGroupSize?.['3'] ?? null,
            '4': old.indirectByGroupSize?.['4'] ?? null,
          },
          infantMinor: old.infantMinor ?? null,
          ...(old.appliesNote ? { appliesNote: old.appliesNote } : {}),
          carried: origin(old.carried),
        },
      },
      { upsert: true },
    );
  }
}

/** Removes everything a draft kept from another pack, before it is paired differently. */
export async function dropKeptPrices(packId: RatePackageDoc['_id']): Promise<void> {
  const kept = { packageId: packId, 'carried.sourceDocumentId': { $exists: true } } as never;
  await HotelRateModel.deleteMany(kept);
  await VisaRateModel.updateOne(kept, {
    $set: {
      direct: { perPersonMinor: null },
      indirectByGroupSize: { '1': null, '2': null, '3': null, '4': null },
      infantMinor: null,
    },
    $unset: { carried: 1, appliesNote: 1 },
  });
}
