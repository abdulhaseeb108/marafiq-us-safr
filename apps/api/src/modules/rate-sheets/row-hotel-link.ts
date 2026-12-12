/** Staff decide which hotel a printed name means. */
import { type City, type ConfirmHotelBody, type RatePackageDetail } from '@marafiq/shared';
import { HttpError, notFound } from '../../lib/http-error.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { createHotel, updateHotel } from '../hotels/hotels.service.js';
import { type HotelRateDoc, type RatePackageDoc } from './rate-sheet.model.js';
import { nameStrength } from './name-strength.js';
import { isJoinedName, loadNameDecisions } from './name-decisions.js';
import { rateSnapshot } from './pack-common.js';
import { sharedNameUnclearOf, revalidate } from './pack-judge.js';
import { changeRow, clearTheWay } from './pack-rows.js';

/** Staff decide what an unrecognised printed name means. */
export async function confirmHotel(
  rateId: string,
  body: ConfirmHotelBody,
  actor: Actor,
): Promise<RatePackageDetail> {
  const options = { expectedRevision: body.expectedRevision, linksHotels: true };
  // A hotel created or taught a name here is part of the same change: refused, it is undone.
  return changeRow(rateId, options, (rate, pack) => confirmRow(rate, pack, body, actor));
}

/** The body of a hotel confirmation, run inside its rate change. */
async function confirmRow(
  rate: HotelRateDoc,
  pack: RatePackageDoc,
  body: ConfirmHotelBody,
  actor: Actor,
): Promise<void> {
  const before = rateSnapshot(rate);
  const printed = rate.printed;
  let weakMatch = false;
  if (!printed) throw notFound('Rate row');

  // A name decision in force fixes which hotel the row is; it is changed by deciding again.
  const decided = (await loadNameDecisions(pack, [rate])).get(String(rate._id));
  if (decided?.current) {
    throw new HttpError(
      409,
      'name_decision_exists',
      'Staff have recorded a decision about this name. Reverse it before linking the row another way.',
    );
  }

  let hotelId: string;
  if (body.action === 'create') {
    // The joined text is not a hotel name until someone has looked at the row and said so.
    if (isJoinedName(printed.name)) {
      throw new HttpError(
        409,
        'name_decision_required',
        'This printed name joins several names. Add the hotel or hotels on the Hotels page if needed, then record a decision on the original row.',
      );
    }
    const hotel = await createHotel(
      {
        city: printed.city as City,
        canonicalName: printed.name,
        aliases: [...printed.aliases],
        distanceMeters: printed.distanceMeters ?? null,
        distanceNote: printed.distanceText ?? '',
        transport: /shuttle|bus/i.test(printed.transportText ?? '')
          ? 'shuttle'
          : /walk/i.test(printed.transportText ?? '')
            ? 'walking'
            : 'unknown',
        starRating: null,
      },
      actor,
    );
    hotelId = hotel.id;
  } else {
    const hotel = await HotelModel.findById(body.hotelId);
    if (!hotel || hotel.mergedIntoId || hotel.deletedAt) throw notFound('Hotel');
    if (hotel.city !== printed.city) {
      throw new HttpError(
        400,
        'different_city',
        `"${printed.name}" is listed under ${printed.city}, but ${hotel.canonicalName} is in ${hotel.city}.`,
      );
    }
    await clearTheWay(pack, hotel._id);
    // Remembering a spelling makes the next sheet link by itself, so a wrong link would go on
    // misleading later sheets. A name that does not look like the hotel is therefore only linked
    // after an explicit confirmation, and then for this row alone: it is not remembered.
    const strength = nameStrength(printed.name, [hotel.canonicalName, ...hotel.aliases]);
    weakMatch = strength === 'weak';
    if (weakMatch && body.confirmWeakMatch !== true) {
      throw new HttpError(
        409,
        'weak_name_match',
        `"${printed.name}" does not look like "${hotel.canonicalName}". Check that this row really is that hotel. If it is, confirm explicitly: it will be linked for this row only and the name will not be remembered for future sheets.`,
        { printedName: printed.name, hotelName: hotel.canonicalName },
      );
    }
    // An exact match is already one of the hotel's names (a row can still be unlinked when
    // several rows claimed the hotel), so there is nothing to learn and adding it would fail.
    // A joined name that nobody has settled may be several hotels. Remembered as one hotel's
    // name, the next sheet would link it silently and never ask again.
    const unsettled = sharedNameUnclearOf(rate) !== null || isJoinedName(printed.name);
    if (strength !== 'weak' && strength !== 'exact' && !unsettled) {
      await updateHotel(hotel.id as string, { aliases: [...hotel.aliases, printed.name] }, actor);
    }
    hotelId = hotel.id as string;
  }

  rate.set('hotelId', hotelId);
  rate.set('suggestedHotelId', undefined);
  await rate.save();
  await revalidate(pack);
  await recordAudit({
    actor,
    action: 'hotelRate.confirm_hotel',
    entityType: 'hotelRate',
    entityId: rate.id as string,
    before,
    after: {
      ...rateSnapshot(rate),
      how: body.action,
      // A confirmed weak link is recorded, and its name was not added to the hotel.
      ...(weakMatch ? { weakMatchConfirmed: true, aliasLearned: false } : {}),
    },
    ip: actor.ip,
  });
}
