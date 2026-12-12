/** Adding and removing rows of a draft. */
import { type AddHotelRateBody, type RatePackageDetail } from '@marafiq/shared';
import { HttpError, notFound } from '../../lib/http-error.js';
import { normalizeName } from '../../lib/names.js';
import { withRateMutation } from './pack-mutation.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { HotelRateModel, type HotelRateDoc, type RatePackageDoc } from './rate-sheet.model.js';
import { describeRowHistory } from './row-history.js';
import {
  id,
  findPackageOr404,
  findRateOr404,
  assertEditable,
  claimDraft,
  rateSnapshot,
  sourceReviewRefused,
} from './pack-common.js';
import { getPackageDetail } from './pack-views.js';
import { revalidate } from './pack-judge.js';

/**
 * Changes one row of a draft: the pack is claimed first, and the row is read again inside
 * the change, so nothing rests on what was seen before it.
 */
export async function changeRow(
  rateId: string,
  options: { expectedRevision?: number; linksHotels?: boolean },
  work: (rate: HotelRateDoc, pack: RatePackageDoc) => Promise<void>,
): Promise<RatePackageDetail> {
  const first = await findRateOr404(rateId);
  const found = await findPackageOr404(id(first.packageId));
  assertEditable(found);
  await withRateMutation(
    { supplierId: found.supplierId, linksHotels: options.linksHotels },
    async () => {
      const pack = await claimDraft(found, options.expectedRevision);
      await work(await findRateOr404(rateId), pack);
    },
  );
  return getPackageDetail(found.id as string);
}

const alreadyInPack = () =>
  new HttpError(409, 'hotel_already_in_pack', 'That hotel already has a row in this pack.');

export async function addHotelRate(
  packageId: string,
  body: AddHotelRateBody,
  actor: Actor,
): Promise<RatePackageDetail> {
  const found = await findPackageOr404(packageId);
  assertEditable(found);
  await withRateMutation({ supplierId: found.supplierId, linksHotels: true }, async () => {
    const pack = await claimDraft(found, body.expectedRevision);
    await insertRow(pack, body, actor);
  });
  return getPackageDetail(packageId);
}

/**
 * Makes room for a row for this hotel. A price kept from an earlier sheet gives way to it;
 * any other row for the hotel means it is already in the pack. Only inside a rate change,
 * so a later refusal also undoes the removal.
 */
export async function clearTheWay(pack: RatePackageDoc, hotelId: unknown): Promise<void> {
  const existing = await HotelRateModel.find({ packageId: pack._id, hotelId: hotelId as never });
  if (existing.some((row) => !row.carried)) throw alreadyInPack();
  for (const row of existing) await row.deleteOne();
}

/** The body of a row addition, run inside its rate change. */
async function insertRow(
  pack: RatePackageDoc,
  body: AddHotelRateBody,
  actor: Actor,
): Promise<void> {
  const hotel = await HotelModel.findById(body.hotelId);
  if (!hotel || hotel.mergedIntoId || hotel.deletedAt) throw notFound('Hotel');
  await clearTheWay(pack, hotel._id);
  type Withheld = { hotelId: string | null; name: string | null };
  const isThisHotel = (entry: Withheld) =>
    (entry.hotelId && entry.hotelId === id(hotel._id)) ||
    (entry.name && normalizeName(entry.name) === normalizeName(hotel.canonicalName));
  const held = ((pack.get('withheld') as Withheld[] | undefined) ?? []).filter(isThisHotel);
  const review = body.sourceReview;
  if (held.length > 0 && body.pricingMode !== 'on_request') {
    if (review?.resolution !== 'staff_price' || review.acknowledged !== true || !review.reason) {
      throw sourceReviewRefused(
        'on_request_override_required',
        'The sheet showed this hotel as ON BOOKING (or unclear) and the row was removed. To give it a price, confirm a staff price: add a reason and acknowledge that the price is not on the supplier sheet.',
      );
    }
  }

  const last = await HotelRateModel.findOne({ packageId: pack._id }).sort({ sourceRow: -1 });
  const rate = await HotelRateModel.create({
    packageId: pack._id,
    hotelId: hotel._id,
    printed: { city: hotel.city, name: hotel.canonicalName },
    pricingMode: body.pricingMode,
    roomPriceMinor: body.roomPriceMinor,
    perPersonMinor: {
      quint: body.perPersonMinor.quint ?? null,
      quad: body.perPersonMinor.quad ?? null,
      triple: body.perPersonMinor.triple ?? null,
      double: body.perPersonMinor.double ?? null,
    },
    flatNote: body.flatNote ?? undefined,
    sourcePage: last?.sourcePage ?? 1,
    sourceRow: (last?.sourceRow ?? 0) + 1,
    confidence: 1, // typed by a person, not read by the model
    edited: true,
    ...(held.length > 0 && body.pricingMode !== 'on_request' && review
      ? {
          sourceReview: {
            resolution: 'staff_price',
            reason: review.reason,
            inspectedOriginal: review.inspectedOriginal === true,
            by: actor.id,
            at: new Date(),
          },
        }
      : {}),
  });
  if (held.length > 0) {
    pack.set(
      'withheld',
      ((pack.get('withheld') as Withheld[] | undefined) ?? []).filter(
        (entry) => !isThisHotel(entry),
      ),
    );
  }
  await revalidate(pack);
  await recordAudit({
    actor,
    action: 'hotelRate.create',
    entityType: 'hotelRate',
    entityId: rate.id as string,
    after: rateSnapshot(rate),
    ip: actor.ip,
  });
}

/**
 * Remove a row from an unpublished pack (the model read a row that is not on
 * the sheet, or read one twice). Rows of published packs are never deleted.
 */
export async function deleteHotelRate(
  rateId: string,
  actor: Actor,
  expectedRevision: number,
): Promise<RatePackageDetail> {
  return changeRow(rateId, { expectedRevision }, async (rate, pack) => {
    const before = rateSnapshot(rate);
    // A row the page image showed as ON BOOKING or unclear is remembered, so deleting it does not
    // open a way to type a price back in with no staff price, reason or acknowledgement.
    const layout = describeRowHistory(rate.extracted, rate.ingested).extracted?.layout;
    if (layout?.verdict === 'merged' || layout?.verdict === 'ambiguous') {
      pack.set('withheld', [
        ...((pack.get('withheld') as unknown[] | undefined) ?? []),
        {
          hotelId: rate.hotelId ? id(rate.hotelId) : null,
          name: rate.printed?.name ?? null,
          verdict: layout.verdict,
          page: rate.sourcePage ?? null,
          row: rate.sourceRow ?? null,
        },
      ]);
    }
    await rate.deleteOne();
    await revalidate(pack);
    await recordAudit({
      actor,
      action: 'hotelRate.delete',
      entityType: 'hotelRate',
      entityId: rate.id as string,
      before,
      ip: actor.ip,
    });
  });
}
