/**
 * Records whose only job is to be written. Two transactions that write the same one cannot
 * both commit: the database makes one of them start again, in whichever API process it
 * runs. A lock is held until its transaction ends, so there is nothing to expire or to
 * clean up (see pack-mutation.ts).
 */
import { Schema, model } from 'mongoose';

const rateLockSchema = new Schema(
  {
    /** "supplier:<id>" or "hotel-links". */
    _id: { type: String, required: true },
    sequence: { type: Number, required: true, default: 0 },
  },
  { collection: 'rateLocks', versionKey: false },
);

export const RateLockModel = model('RateLock', rateLockSchema);
