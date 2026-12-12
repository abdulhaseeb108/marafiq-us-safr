import { createHash } from 'node:crypto';
import { Schema, model } from 'mongoose';

/**
 * Failed sign-in and 2FA attempts, counted per key (IP, email, user) in a
 * fixed window (e.g. 5 per 15 minutes). Kept in MongoDB, so a lock-out
 * survives an API restart or deploy and is shared if a second API process is
 * ever added (the public rate limits stay in memory: lib/public-limits.ts).
 */
export interface LoginLimiter {
  /**
   * Counts one attempt before it is checked, so attempts sent at the same moment
   * cannot all slip under the limit. 0 when it may go ahead; otherwise seconds
   * until it may, and the refused attempt is not counted.
   */
  take(key: string, max?: number): Promise<number>;
  /** Gives back an attempt that turned out to be correct. */
  release(key: string): Promise<void>;
  reset(key: string): Promise<void>;
}

/**
 * The key is stored only as a SHA-256, so the collection holds no email
 * addresses or IPs. MongoDB deletes a row once its window has ended.
 */
const loginAttemptSchema = new Schema(
  {
    _id: { type: String, required: true },
    count: { type: Number, required: true },
    resetAt: { type: Date, required: true },
  },
  { collection: 'loginAttempts', versionKey: false },
);
loginAttemptSchema.index({ resetAt: 1 }, { expireAfterSeconds: 0 });
export const LoginAttemptModel = model('LoginAttempt', loginAttemptSchema);

const hashKey = (key: string) => createHash('sha256').update(`login-limit:${key}`).digest('hex');

export class MongoLoginLimiter implements LoginLimiter {
  constructor(
    private readonly options: { maxFailures: number; windowMs: number },
    private readonly now: () => number = Date.now,
  ) {}

  /** One atomic write: count up inside a live window, or start a new one. */
  async take(key: string, max: number = this.options.maxFailures): Promise<number> {
    const now = new Date(this.now());
    const newReset = new Date(now.getTime() + this.options.windowMs);
    const live = {
      $and: [{ $ne: [{ $type: '$resetAt' }, 'missing'] }, { $gt: ['$resetAt', now] }],
    };
    const counted = { $cond: [{ $lt: ['$count', max] }, { $add: ['$count', 1] }, '$count'] };
    // The row as it was before this write says whether there was room.
    const before = await LoginAttemptModel.findOneAndUpdate(
      { _id: hashKey(key) },
      [
        {
          $set: {
            count: { $cond: [live, counted, 1] },
            resetAt: { $cond: [live, '$resetAt', newReset] },
          },
        },
      ],
      // Mongoose 9 accepts an aggregation pipeline update only when asked to.
      { upsert: true, updatePipeline: true, returnDocument: 'before' },
    ).lean();
    if (!before || before.resetAt <= now || before.count < max) return 0;
    return Math.ceil((before.resetAt.getTime() - now.getTime()) / 1000);
  }

  async release(key: string): Promise<void> {
    await LoginAttemptModel.updateOne(
      { _id: hashKey(key), count: { $gt: 0 } },
      { $inc: { count: -1 } },
    );
  }

  async reset(key: string): Promise<void> {
    await LoginAttemptModel.deleteOne({ _id: hashKey(key) });
  }
}
