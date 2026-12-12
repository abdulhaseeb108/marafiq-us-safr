/**
 * Recording what a joined or unclear hotel name on one printed row means.
 *
 * A decision rests on the row picture the person was shown: the server draws it again from the
 * stored original, and both the picture's hash and the file's hash must match. It records which
 * approved hotels the row stands for and links the row to one of them. It never touches the
 * printed text or a price and creates no hotel or alias. Only "each" adds rows: a copy of the
 * row's figures for every other chosen hotel, removed again when the decision is changed or
 * reversed. A change or reversal is a new record beside the old one.
 */
import type { NameDecisionBody, RatePackageDetail } from '@marafiq/shared';
import mongoose from 'mongoose';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import { HttpError, notFound } from '../../lib/http-error.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { UserModel } from '../users/user.model.js';
import { NameDecisionModel, type NameDecisionDoc } from './name-decision.model.js';
import { isNameInQuestion, printedTextOf } from './name-decisions.js';
import { changeRow, clearTheWay, revalidate } from './packages.service.js';
import { HotelRateModel, type HotelRateDoc, type RatePackageDoc } from './rate-sheet.model.js';
import { cropBoxFor, verifyInspection, type SourceInspection } from './source-inspection.js';

const refuse = (code: string, message: string) => new HttpError(409, code, message);

const notApplicable = () =>
  refuse(
    'name_decision_not_applicable',
    'This row has one hotel name, so there is nothing to decide about it.',
  );

/** The row picture, drawn now, matched against what the person reports having seen. */
async function verifiedEvidence(
  rateId: string,
  shown: NameDecisionBody['inspection'],
  storage: StorageAdapter,
): Promise<SourceInspection> {
  const row = mongoose.isValidObjectId(rateId)
    ? await HotelRateModel.findById(rateId).lean()
    : null;
  if (!row) throw notFound('Rate row');
  if (row.carried || (!row.nameDecisionId && !isNameInQuestion(row))) throw notApplicable();
  const inspection = await verifyInspection(row, shown, storage);
  if (inspection.documentSha256 !== shown.documentSha256.toLowerCase()) {
    throw refuse(
      'document_mismatch',
      'The original file is not the one you looked at. Open the original row again.',
    );
  }
  return inspection;
}

/** Between the check and the change the row must still be where it was drawn from. */
function assertSameSource(
  rate: HotelRateDoc,
  pack: RatePackageDoc,
  evidence: SourceInspection,
): void {
  const now = cropBoxFor(rate.extracted);
  const same =
    now !== null &&
    String(pack.sourceDocumentId) === evidence.documentId &&
    now.page === evidence.page &&
    (['left', 'top', 'width', 'height', 'renderWidth', 'renderHeight'] as const).every(
      (key) => now[key] === evidence.box[key],
    );
  if (!same) {
    throw refuse('crop_mismatch', 'The row changed while you were deciding. Open it again.');
  }
}

const linkedByOthers = async (pack: RatePackageDoc, rate: HotelRateDoc, hotelId: string) =>
  HotelRateModel.exists({ packageId: pack._id, _id: { $ne: rate._id }, hotelId });

/**
 * Takes back the link a decision in force made, if the row still has it. The earlier hotel is
 * not restored when another row has been linked to it since: one row per hotel.
 */
async function undoLink(
  rate: HotelRateDoc,
  pack: RatePackageDoc,
  active: NameDecisionDoc,
): Promise<void> {
  // Rates made for the other hotels of a split row go with the decision.
  if (active.decision === 'each') {
    await HotelRateModel.deleteMany({ packageId: pack._id, splitFromId: rate._id });
  }
  const applied = active.appliedHotelId ? String(active.appliedHotelId) : null;
  const previous = active.previousHotelId ? String(active.previousHotelId) : null;
  if (applied === previous || String(rate.hotelId ?? '') !== (applied ?? '')) return;
  const free = previous !== null && !(await linkedByOthers(pack, rate, previous));
  rate.set('hotelId', free ? previous : undefined);
}

/** The chosen hotels, each of them approved and in the city the row is printed under. */
async function approvedHotels(rate: HotelRateDoc, hotelIds: string[]) {
  const found = await HotelModel.find({ _id: { $in: hotelIds }, active: true, mergedIntoId: null })
    .select('city canonicalName')
    .lean();
  return hotelIds.map((hotelId) => {
    const hotel = found.find((h) => String(h._id) === hotelId);
    if (!hotel || hotel.city !== rate.printed?.city) {
      throw refuse(
        'hotel_not_approved',
        'Choose approved hotels in the same city as the row. A hotel that was merged, deactivated or does not exist cannot be chosen.',
      );
    }
    return { id: hotelId, name: hotel.canonicalName };
  });
}

/** Links the row to the one hotel it will be listed under. */
async function link(rate: HotelRateDoc, pack: RatePackageDoc, hotelId: string): Promise<void> {
  if (String(rate.hotelId ?? '') === hotelId) return;
  // As when staff link a row: a price kept from an earlier sheet gives way, another row refuses.
  await clearTheWay(pack, hotelId);
  rate.set('hotelId', hotelId);
}

async function applySharedLink(
  rate: HotelRateDoc,
  pack: RatePackageDoc,
  hotelIds: string[],
): Promise<void> {
  if (rate.hotelId && !hotelIds.includes(String(rate.hotelId))) {
    throw refuse(
      'linked_hotel_not_selected',
      'The row is linked to a hotel that is not among the ones you chose. Include it, or decide that the row is one hotel.',
    );
  }
  // No hotel may end up with this price and a row of its own as well.
  for (const hotelId of hotelIds) {
    if (await linkedByOthers(pack, rate, hotelId)) {
      throw refuse(
        'hotel_already_in_pack',
        'One of the chosen hotels already has its own row in this pack. Remove that row first, so the hotel is not priced twice.',
      );
    }
  }
  if (!rate.hotelId) await link(rate, pack, hotelIds[0] as string);
}

/** One rate for each chosen hotel: this row keeps the first, the others get a copy of its figures. */
async function applyEachLink(
  rate: HotelRateDoc,
  pack: RatePackageDoc,
  hotels: { id: string; name: string }[],
): Promise<void> {
  await applySharedLink(
    rate,
    pack,
    hotels.map((hotel) => hotel.id),
  );
  const own = String(rate.hotelId);
  const copy = rate.toObject() as unknown as Record<string, unknown> & {
    printed: Record<string, unknown>;
  };
  for (const hotel of hotels.filter((h) => h.id !== own)) {
    await HotelRateModel.create({
      ...copy,
      _id: new mongoose.Types.ObjectId(),
      createdAt: undefined,
      updatedAt: undefined,
      nameDecisionId: undefined,
      suggestedHotelId: undefined,
      hotelId: hotel.id,
      splitFromId: rate._id,
      printed: {
        ...copy.printed,
        name: hotel.name,
        aliases: [],
        sourceText: undefined,
        sharedWith: undefined,
      },
    });
  }
}

const chosenIds = (body: NameDecisionBody): string[] => {
  if (body.decision === 'shared' || body.decision === 'each') return body.hotelIds;
  return body.decision === 'one_hotel' ? [body.hotelId] : [];
};

const summary = (decision: NameDecisionDoc) => ({
  decisionId: String(decision._id),
  decision: decision.decision,
  hotelIds: decision.hotels.map((hotel) => String(hotel.id)),
});

async function record(
  rate: HotelRateDoc,
  pack: RatePackageDoc,
  body: NameDecisionBody,
  evidence: SourceInspection,
  actor: Actor,
): Promise<void> {
  assertSameSource(rate, pack, evidence);
  const earlier = rate.nameDecisionId
    ? await NameDecisionModel.findById(rate.nameDecisionId)
    : null;
  const active = earlier && earlier.decision !== 'reversed' ? earlier : null;
  if (body.decision === 'reversed' && !active) {
    throw refuse('nothing_to_reverse', 'There is no decision in force on this row.');
  }
  // What the row was linked to before any decision about it.
  if (active) await undoLink(rate, pack, active);
  const previousHotelId = rate.hotelId ? String(rate.hotelId) : null;

  const hotels = await approvedHotels(rate, chosenIds(body));
  if (body.decision === 'one_hotel') await link(rate, pack, body.hotelId);
  if (body.decision === 'shared') await applySharedLink(rate, pack, body.hotelIds);
  if (body.decision === 'each') await applyEachLink(rate, pack, hotels);

  const user = actor.id ? await UserModel.findById(actor.id).select('name').lean() : null;
  const _id = new mongoose.Types.ObjectId();
  const [decision] = await NameDecisionModel.create([
    {
      _id,
      rowKey: earlier?.rowKey ?? rate._id,
      rateId: rate._id,
      packageId: pack._id,
      decision: body.decision,
      hotels,
      reason: body.reason,
      printedText: printedTextOf(rate),
      evidence,
      previousHotelId,
      appliedHotelId: rate.hotelId ?? null,
      supersedesId: earlier?._id ?? null,
      by: actor.id,
      byName: user?.name,
      at: new Date(),
    },
  ]);
  rate.set('nameDecisionId', _id);
  await rate.save();
  await revalidate(pack);

  await recordAudit({
    actor,
    action: `hotelRate.nameDecision.${body.decision}`,
    entityType: 'hotelRate',
    entityId: rate.id as string,
    before: {
      hotelId: previousHotelId,
      ...(earlier ? summary(earlier) : {}),
    },
    after: {
      ...summary(decision as NameDecisionDoc),
      linkedHotelId: rate.hotelId ? String(rate.hotelId) : null,
      reason: body.reason,
      printedText: printedTextOf(rate),
      evidence,
    },
    ip: actor.ip,
  });
}

export async function decideName(
  rateId: string,
  body: NameDecisionBody,
  actor: Actor,
  storage: StorageAdapter,
): Promise<RatePackageDetail> {
  const evidence = await verifiedEvidence(rateId, body.inspection, storage);
  const options = { expectedRevision: body.expectedRevision, linksHotels: true };
  return changeRow(rateId, options, (rate, pack) => record(rate, pack, body, evidence, actor));
}
