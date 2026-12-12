/**
 * Which uploaded files a pack's prices come from: the sheet it was made from, and the
 * earlier sheets that any kept prices were read from (carry-over.ts). Everything that asks
 * "is this pack's file safe?" must ask about all of them.
 *
 * One query at a time, so that it is also safe inside a transaction.
 */
import { HotelRateModel, VisaRateModel } from './rate-sheet.model.js';

const hasKept = { 'carried.sourceDocumentId': { $exists: true } };

/** Pack id -> its file ids without repeats, its own sheet first. */
export async function sourceIdsByPack(
  packs: readonly { _id: unknown; sourceDocumentId?: unknown }[],
): Promise<Map<string, string[]>> {
  const found = new Map<string, Set<string>>(
    packs.map((pack) => [
      String(pack._id),
      new Set(pack.sourceDocumentId ? [String(pack.sourceDocumentId)] : []),
    ]),
  );
  if (packs.length > 0) {
    const filter = { packageId: { $in: packs.map((pack) => pack._id) }, ...hasKept };
    const select = 'packageId carried.sourceDocumentId';
    const rows = await HotelRateModel.find(filter as never)
      .select(select)
      .lean();
    const visas = await VisaRateModel.find(filter as never)
      .select(select)
      .lean();
    for (const price of [...rows, ...visas]) {
      const source = price.carried?.sourceDocumentId;
      if (source) found.get(String(price.packageId))?.add(String(source));
    }
  }
  return new Map([...found].map(([packId, ids]) => [packId, [...ids]]));
}

/** The packs that keep at least one price read from this file. */
export async function packIdsKeepingPricesFrom(documentId: unknown): Promise<string[]> {
  const filter = { 'carried.sourceDocumentId': documentId } as never;
  const rows = await HotelRateModel.find(filter).select('packageId').lean();
  const visas = await VisaRateModel.find(filter).select('packageId').lean();
  return [...new Set([...rows, ...visas].map((price) => String(price.packageId)))];
}
