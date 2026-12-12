/**
 * Staff decisions about what a joined or unclear hotel name means. Append-only: a change or a
 * reversal is a new record, and nothing here is updated or deleted.
 */
import { NAME_DECISIONS } from '@marafiq/shared';
import { Schema, model } from 'mongoose';

const { ObjectId, Mixed } = Schema.Types;

const nameDecisionSchema = new Schema(
  {
    /** Ties the decisions about one row together, also across a copy made by a rollback. */
    rowKey: { type: ObjectId, required: true },
    rateId: { type: ObjectId, ref: 'HotelRate', required: true },
    packageId: { type: ObjectId, ref: 'RatePackage', required: true },
    decision: { type: String, required: true, enum: NAME_DECISIONS },
    /** The approved hotels chosen, with their names at the time. Empty for a reversal. */
    hotels: {
      type: [
        new Schema(
          { id: { type: ObjectId, ref: 'Hotel', required: true }, name: String },
          { _id: false },
        ),
      ],
      default: [],
    },
    reason: { type: String, required: true },
    /** The complete printed name the person was looking at. */
    printedText: { type: String, required: true },
    /** The original file, page, crop box and crop hash, recomputed by the server. */
    evidence: { type: Mixed, required: true },
    /** The row's linked hotel before and after, so a reversal can put it back. */
    previousHotelId: { type: ObjectId, ref: 'Hotel', default: null },
    appliedHotelId: { type: ObjectId, ref: 'Hotel', default: null },
    supersedesId: { type: ObjectId, ref: 'NameDecision', default: null },
    by: { type: ObjectId, ref: 'User', required: true },
    byName: { type: String },
    at: { type: Date, required: true },
  },
  { collection: 'nameDecisions', versionKey: false },
);
nameDecisionSchema.index({ rowKey: 1, at: -1 });

export const NameDecisionModel = model('NameDecision', nameDecisionSchema);
export type NameDecisionDoc = InstanceType<typeof NameDecisionModel>;
