/** Changing a row's figures, and the staff decision when they differ from the sheet. */
import {
  type PricingMode,
  type RatePackageDetail,
  type SourceReviewBody,
  type UpdateHotelRateBody,
} from '@marafiq/shared';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { UserModel } from '../users/user.model.js';
import { HotelRateModel, type HotelRateDoc } from './rate-sheet.model.js';
import { describeRowHistory } from './row-history.js';
import { hasSourceCrop, verifyInspection, type SourceInspection } from './source-inspection.js';
import { compareWithSource } from './source-evidence.js';
import { rateSnapshot, sourceReviewRefused } from './pack-common.js';
import { revalidate } from './pack-judge.js';
import { changeRow } from './pack-rows.js';

/**
 * Applies the staff decision about a row whose reading disagrees with the printed cells, and
 * refuses a change that would turn a row the sheet marks ON BOOKING into a priced row without
 * one. Runs before the row is saved, on the values it is about to hold. Returns the review it
 * recorded, if any.
 */
async function settleSourceReview(
  rate: HotelRateDoc,
  requested: SourceReviewBody | undefined,
  actor: Actor,
  /** The row picture the person was shown, already checked against the original. */
  verified: SourceInspection | null = null,
): Promise<{ resolution: SourceReviewBody['resolution']; reason: string | null } | null> {
  const history = describeRowHistory(rate.extracted, rate.ingested);
  const check = compareWithSource(history.extracted, rate.printed?.distanceMeters ?? null);
  const mode = rate.pricingMode as PricingMode;

  if (check?.onRequestSource && mode !== 'on_request') {
    const alreadyStaffPriced = rate.sourceReview?.resolution === 'staff_price';
    if (requested?.resolution !== 'staff_price' && !alreadyStaffPriced) {
      throw sourceReviewRefused(
        'on_request_override_required',
        'The sheet says this hotel is ON BOOKING. To give it a price, confirm it as a staff price: add a reason and acknowledge that the price is not on the supplier sheet.',
      );
    }
  }
  if (!requested) return null;

  if (requested.resolution === 'staff_price') {
    if (!check?.onRequestSource || mode === 'on_request') {
      throw sourceReviewRefused(
        'source_review_not_applicable',
        'A staff price applies only to a priced row whose sheet says ON BOOKING.',
      );
    }
    if (requested.acknowledged !== true || !requested.reason) {
      throw sourceReviewRefused(
        'staff_price_needs_reason',
        'A staff price needs a reason and an acknowledgement that it is not on the supplier sheet.',
      );
    }
  } else if (requested.resolution === 'keep_on_request') {
    if (!check?.onRequestSource || mode !== 'on_request') {
      throw sourceReviewRefused(
        'source_review_not_applicable',
        'Keeping a row as price on request applies only to a row the sheet marks ON BOOKING that is stored as price on request.',
      );
    }
  } else if (!check || check.onRequestSource) {
    throw sourceReviewRefused(
      'source_review_not_applicable',
      'There is nothing to accept on this row: it has no differences from the printed cells.',
    );
  } else if (!verified && (requested.inspectedOriginal !== true || !requested.reason)) {
    // Accepting a reading is a statement about the original page: it needs the person to say they
    // compared the row with it, and what they saw.
    throw sourceReviewRefused(
      'inspection_required',
      'To accept this reading, open the original page, compare this row with it, confirm that you did, and say what you saw.',
    );
  }

  const user = actor.id ? await UserModel.findById(actor.id).select('name').lean() : null;
  rate.set('sourceReview', {
    resolution: requested.resolution,
    reason: requested.reason,
    inspectedOriginal: verified ? true : requested.inspectedOriginal === true,
    ...(verified ? { inspection: verified } : {}),
    by: actor.id,
    byName: user?.name,
    at: new Date(),
  });
  return { resolution: requested.resolution, reason: requested.reason ?? null };
}

/** Change a row's figures. Marks it edited, so reviewers can see a person touched it. */
export async function updateHotelRate(
  rateId: string,
  body: UpdateHotelRateBody,
  actor: Actor,
  storage?: StorageAdapter,
): Promise<RatePackageDetail> {
  // A decision about a row whose place on its page is known rests on the row picture the person
  // was shown: drawn again from the stored original, it must hash to what they report. This runs
  // for every resolution and cannot be skipped by leaving the field out.
  let verified: SourceInspection | null = null;
  if (body.sourceReview) {
    const current = await HotelRateModel.findById(rateId).lean();
    if (current && hasSourceCrop(current.extracted)) {
      if (!body.sourceReview.reason) {
        throw sourceReviewRefused(
          'inspection_required',
          'Say what you saw in the original row: a reason is required.',
        );
      }
      if (!body.sourceReview.inspection) {
        throw sourceReviewRefused(
          'inspection_required',
          'Open the original row picture and confirm it before deciding: this row was located on its page.',
        );
      }
      if (!storage) {
        throw sourceReviewRefused(
          'inspection_unavailable',
          'The original cannot be checked here, so this decision cannot be recorded.',
        );
      }
      verified = await verifyInspection(current, body.sourceReview.inspection, storage);
    }
  }
  return changeRow(rateId, body, async (rate, pack) => {
    const before = rateSnapshot(rate);

    if (body.pricingMode !== undefined) rate.pricingMode = body.pricingMode;
    if (body.roomPriceMinor !== undefined) rate.roomPriceMinor = body.roomPriceMinor;
    for (const key of ['quint', 'quad', 'triple', 'double'] as const) {
      const amount = body.perPersonMinor?.[key];
      if (amount !== undefined) rate.set(`perPersonMinor.${key}`, amount);
    }
    if (body.flatNote !== undefined) rate.set('flatNote', body.flatNote ?? undefined);
    const review = await settleSourceReview(rate, body.sourceReview, actor, verified);
    // A row that is price on request holds no price, whatever was typed or set before.
    if (rate.pricingMode === 'on_request') {
      rate.roomPriceMinor = null;
      for (const key of ['quint', 'quad', 'triple', 'double'] as const) {
        rate.set(`perPersonMinor.${key}`, null);
      }
    }
    rate.edited = true;
    await rate.save();
    await revalidate(pack);

    if (review) {
      // Its own entry, so "who gave a price for an ON BOOKING row, and why" can be found.
      await recordAudit({
        actor,
        action: `hotelRate.sourceReview.${review.resolution}`,
        entityType: 'hotelRate',
        entityId: rate.id as string,
        after: {
          resolution: review.resolution,
          reason: review.reason ?? null,
          inspection: verified,
        },
        ip: actor.ip,
      });
    }
    await recordAudit({
      actor,
      action: 'hotelRate.update',
      entityType: 'hotelRate',
      entityId: rate.id as string,
      before,
      after: rateSnapshot(rate),
      ip: actor.ip,
    });
  });
}
