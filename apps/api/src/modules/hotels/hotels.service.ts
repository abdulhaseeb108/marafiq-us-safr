import type {
  City,
  CreateHotelBody,
  HotelListQuery,
  HotelView,
  Paged,
  Transport,
  UpdateHotelBody,
} from '@marafiq/shared';
import mongoose from 'mongoose';
import { HttpError, notFound } from '../../lib/http-error.js';
import { normalizeName, normalizedSet } from '../../lib/names.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { revalidate } from '../rate-sheets/pack-judge.js';
import { withRateMutation } from '../rate-sheets/pack-mutation.js';
import { HotelRateModel, RatePackageModel } from '../rate-sheets/rate-sheet.model.js';
import {
  DELETED_NAME_PREFIX,
  HotelModel,
  MERGED_NAME_PREFIX,
  type HotelDoc,
} from './hotel.model.js';

export function toHotelView(doc: HotelDoc): HotelView {
  return {
    id: doc.id as string,
    city: doc.city as City,
    canonicalName: doc.canonicalName,
    aliases: [...doc.aliases],
    distanceMeters: doc.distanceMeters ?? null,
    distanceNote: doc.distanceNote ?? '',
    transport: doc.transport as Transport,
    starRating: doc.starRating ?? null,
    active: doc.active,
    mergedIntoId: doc.mergedIntoId ? String(doc.mergedIntoId) : null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

const snapshot = (doc: HotelDoc) => {
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = toHotelView(doc);
  return rest;
};

async function findOr404(id: string): Promise<HotelDoc> {
  const doc = mongoose.isValidObjectId(id) ? await HotelModel.findById(id) : null;
  if (!doc || doc.deletedAt) throw notFound('Hotel');
  return doc;
}

/**
 * Every name a hotel answers to must be unique within its city, so a name on a
 * rate sheet always resolves to one hotel. Throws naming the hotel that holds
 * the clashing name, so staff can merge the two instead of guessing.
 */
async function assertNamesFree(
  city: City,
  names: readonly string[],
  exceptId?: mongoose.Types.ObjectId,
): Promise<string[]> {
  const search = normalizedSet(names);
  if (search.length !== names.length) {
    const repeated = names.find((name, index) =>
      normalizedSet(names.slice(0, index)).includes(normalizeName(name)),
    );
    throw new HttpError(
      409,
      'name_in_use',
      `"${repeated ?? ''}" is listed twice for this hotel. Each name may appear once.`,
    );
  }
  const clash = await HotelModel.findOne({
    city,
    searchNames: { $in: search },
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  });
  if (clash) {
    throw new HttpError(
      409,
      'name_in_use',
      `Another hotel in this city already uses that name: "${clash.canonicalName}". Merge the two instead.`,
    );
  }
  return search;
}

export async function createHotel(body: CreateHotelBody, actor: Actor): Promise<HotelView> {
  const names = [body.canonicalName, ...body.aliases];
  const searchNames = await assertNamesFree(body.city, names);
  const doc = await HotelModel.create({
    city: body.city,
    canonicalName: body.canonicalName,
    aliases: body.aliases,
    searchNames,
    distanceMeters: body.distanceMeters ?? undefined,
    distanceNote: body.distanceNote,
    transport: body.transport,
    starRating: body.starRating ?? undefined,
    active: true,
  });
  await recordAudit({
    actor,
    action: 'hotel.create',
    entityType: 'hotel',
    entityId: doc.id as string,
    after: snapshot(doc),
    ip: actor.ip,
  });
  return toHotelView(doc);
}

export async function listHotels(query: HotelListQuery): Promise<Paged<HotelView>> {
  const filter: Record<string, unknown> = { deletedAt: null };
  if (query.city) filter.city = query.city;
  if (!query.includeInactive) filter.active = true;

  const [docs, total] = await Promise.all([
    HotelModel.find(filter)
      .sort({ city: 1, canonicalName: 1, _id: 1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit),
    HotelModel.countDocuments(filter),
  ]);
  return { items: docs.map(toHotelView), page: query.page, limit: query.limit, total };
}

export async function getHotel(id: string): Promise<HotelView> {
  return toHotelView(await findOr404(id));
}

/** Resolve a name printed on a rate sheet. Merged-away hotels never match. */
export async function findHotelByName(city: City, name: string): Promise<HotelView | null> {
  const doc = await HotelModel.findOne({ city, searchNames: normalizeName(name) });
  return doc ? toHotelView(doc) : null;
}

export async function updateHotel(
  id: string,
  body: UpdateHotelBody,
  actor: Actor,
): Promise<HotelView> {
  const doc = await findOr404(id);
  const before = snapshot(doc);

  const city = body.city ?? doc.city;
  const canonicalName = body.canonicalName ?? doc.canonicalName;
  const aliases = body.aliases ?? [...doc.aliases];
  if (body.city !== undefined || body.canonicalName !== undefined || body.aliases !== undefined) {
    doc.searchNames = await assertNamesFree(city, [canonicalName, ...aliases], doc._id);
    doc.city = city;
    doc.canonicalName = canonicalName;
    doc.aliases = aliases;
  }
  if (body.distanceMeters !== undefined) {
    doc.distanceMeters = body.distanceMeters ?? undefined;
  }
  if (body.distanceNote !== undefined) doc.distanceNote = body.distanceNote;
  if (body.transport !== undefined) doc.transport = body.transport;
  if (body.starRating !== undefined) doc.starRating = body.starRating ?? undefined;
  if (body.active !== undefined) doc.active = body.active;
  await doc.save();

  let action = 'hotel.update';
  if (body.active !== undefined && body.active !== before.active) {
    action = body.active ? 'hotel.reactivate' : 'hotel.deactivate';
  }
  await recordAudit({
    actor,
    action,
    entityType: 'hotel',
    entityId: doc.id as string,
    before,
    after: snapshot(doc),
    ip: actor.ip,
  });
  return toHotelView(doc);
}

export function deactivateHotel(id: string, actor: Actor): Promise<HotelView> {
  return updateHotel(id, { active: false }, actor);
}

/**
 * Takes a hotel out of every list and the website and frees its names. Published and replaced
 * packs are never changed, so their rows keep pointing at the record. Draft rows are unlinked,
 * so that someone chooses a hotel again before publishing.
 */
export async function deleteHotel(id: string, actor: Actor): Promise<void> {
  await withRateMutation({ linksHotels: true }, async () => {
    const doc = await findOr404(id);
    const before = snapshot(doc);
    const used = await HotelRateModel.distinct('packageId', { hotelId: doc._id });
    const drafts = await RatePackageModel.find({
      _id: { $in: used },
      status: { $in: ['draft', 'needs_review'] },
    });
    const draftIds = drafts.map((pack) => pack._id);
    await HotelRateModel.updateMany(
      { packageId: { $in: draftIds }, hotelId: doc._id },
      { $unset: { hotelId: 1 } },
    );
    await RatePackageModel.updateMany({ _id: { $in: draftIds } }, { $inc: { revision: 1 } });

    doc.searchNames = [`${DELETED_NAME_PREFIX}${doc.id as string}`];
    doc.active = false;
    doc.deletedAt = new Date();
    await doc.save();
    // One at a time: this runs inside the rate change.
    for (const draft of await RatePackageModel.find({ _id: { $in: draftIds } })) {
      await revalidate(draft);
    }
    await recordAudit({
      actor,
      action: 'hotel.delete',
      entityType: 'hotel',
      entityId: doc.id as string,
      before,
      ip: actor.ip,
    });
  });
}

/**
 * Fold `duplicateId` into `targetId`: the duplicate's names become aliases of
 * the target, its rate rows move to the target, and the duplicate is
 * deactivated but kept for history. Nothing is deleted.
 *
 * It changes rows in packs, published ones included, so it is a rate change
 * (rate-sheets/pack-mutation.ts): it holds the hotel-links lock, raises the
 * revision of every pack it moves rows in, and needs transactions.
 */
export async function mergeHotels(
  duplicateId: string,
  targetId: string,
  actor: Actor,
): Promise<HotelView> {
  // Everything is judged inside the change: no row can be pointed at either hotel between
  // the checks and the move, and a publish or edit of an affected pack cannot slip past.
  const merged = await withRateMutation({ linksHotels: true }, () =>
    moveHotel(duplicateId, targetId),
  );
  const { duplicate, target, duplicateBefore, targetBefore } = merged;

  const detail = { mergedFrom: duplicate.canonicalName, mergedInto: target.canonicalName };
  await Promise.all([
    recordAudit({
      actor,
      action: 'hotel.merge',
      entityType: 'hotel',
      entityId: duplicate.id as string,
      before: duplicateBefore,
      after: { ...snapshot(duplicate), ...detail },
      ip: actor.ip,
    }),
    recordAudit({
      actor,
      action: 'hotel.merge',
      entityType: 'hotel',
      entityId: target.id as string,
      before: targetBefore,
      after: { ...snapshot(target), ...detail },
      ip: actor.ip,
    }),
  ]);
  return toHotelView(target);
}

/** The body of a merge, run inside its rate change: one database call at a time. */
async function moveHotel(duplicateId: string, targetId: string) {
  const duplicate = await findOr404(duplicateId);
  if (duplicateId === targetId) {
    throw new HttpError(400, 'cannot_merge_into_self', 'Choose a different hotel to merge into');
  }
  const target = await findOr404(targetId);

  if (duplicate.city !== target.city) {
    throw new HttpError(
      400,
      'different_city',
      'Hotels can only be merged within the same city. Correct the city first if one of them is wrong.',
    );
  }
  for (const doc of [duplicate, target]) {
    if (doc.mergedIntoId) {
      throw new HttpError(
        400,
        'already_merged',
        `"${doc.canonicalName}" has already been merged into another hotel.`,
      );
    }
  }

  // A pack holds one row per hotel, so two hotels priced in the same pack
  // cannot become one without someone choosing which price is right.
  const duplicatePacks = await HotelRateModel.distinct('packageId', { hotelId: duplicate._id });
  const targetPacks = await HotelRateModel.distinct('packageId', { hotelId: target._id });
  const targetPackIds = new Set(targetPacks.map(String));
  if (duplicatePacks.some((packId) => targetPackIds.has(String(packId)))) {
    throw new HttpError(
      409,
      'merge_conflict_rates',
      'Both hotels have a rate in the same pack. Remove one of the two rows there first.',
    );
  }

  const duplicateBefore = snapshot(duplicate);
  const targetBefore = snapshot(target);
  const movedNames = [duplicate.canonicalName, ...duplicate.aliases];

  // 1. Rates follow the hotel, in every pack including published ones. Each such pack
  // has changed, so anything decided on its old rows is refused.
  await HotelRateModel.updateMany({ hotelId: duplicate._id }, { hotelId: target._id });
  await RatePackageModel.updateMany({ _id: { $in: duplicatePacks } }, { $inc: { revision: 1 } });

  // 2. Release the duplicate's names so the target can take them.
  duplicate.searchNames = [`${MERGED_NAME_PREFIX}${duplicate.id as string}`];
  duplicate.active = false;
  duplicate.mergedIntoId = target._id;
  await duplicate.save();

  // 3. Give them to the target, keeping the order and dropping repeats.
  const seen = new Set(target.searchNames);
  for (const name of movedNames) {
    const key = normalizeName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    target.aliases.push(name);
    target.searchNames.push(key);
  }
  await target.save();

  return { duplicate, target, duplicateBefore, targetBefore };
}
