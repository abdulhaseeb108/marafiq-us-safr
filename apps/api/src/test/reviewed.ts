/**
 * Acts like a client that has just read the pack it is about to change: it adds the current
 * revision and, where a test says warnings were accepted, the fingerprint of the stored
 * ones. Anything a test sets itself, even to undefined, is left exactly as the test has it.
 *
 * It reads through the driver, so that hooks a test puts on the models are not set off.
 */
import { Types } from 'mongoose';
import { previewRollback } from '../modules/rate-sheets/packages.service.js';
import { HotelRateModel, RatePackageModel } from '../modules/rate-sheets/rate-sheet.model.js';
import { warningsFingerprint } from '../modules/rate-sheets/review.js';

const ADMIN = '/api/v1/admin';
const NOBODY = '0'.repeat(24);
const PACK_CHANGE = new RegExp(
  `^${ADMIN}/rate-packages/([0-9a-f]{24})(?:/(publish|reject|rollback|validate|hotel-rates))?$`,
);
const ROW_CHANGE = new RegExp(`^${ADMIN}/hotel-rates/([0-9a-f]{24})(?:/confirm-hotel)?(\\?.*)?$`);

type Method = 'post' | 'patch' | 'delete';

const stored = async (packId: unknown) =>
  packId
    ? await RatePackageModel.collection.findOne({ _id: new Types.ObjectId(String(packId)) })
    : null;

export async function asReviewed(
  method: Method,
  url: string,
  given: object = {},
): Promise<{ url: string; body: Record<string, unknown> }> {
  const body = { ...given } as Record<string, unknown>;
  const onPack = PACK_CHANGE.exec(url);
  const onRow = ROW_CHANGE.exec(url);
  if (!onPack && !onRow) return { url, body };
  const row = onRow
    ? await HotelRateModel.collection.findOne({ _id: new Types.ObjectId(onRow[1]) })
    : null;
  const pack = await stored(onPack ? onPack[1] : row?.packageId);
  const revision = (pack?.revision as number | undefined) ?? 0;

  if (method === 'delete') {
    if (url.includes('expectedRevision')) return { url, body };
    return { url: `${url}?expectedRevision=${revision}`, body };
  }
  if (!('expectedRevision' in body)) body.expectedRevision = revision;

  const action = onPack?.[2];
  if (action === 'publish') {
    // "I have read the warnings", as a test says it. What is sent names which ones.
    const read = body.acknowledgeWarnings === true;
    delete body.acknowledgeWarnings;
    if (read && !('acknowledgedWarnings' in body)) {
      const warnings = (pack?.validation?.warnings ?? []) as {
        code: string;
        message: string;
        path?: string;
      }[];
      body.acknowledgedWarnings = warningsFingerprint(warnings) ?? undefined;
    }
  }
  if (action === 'rollback' && !('previousId' in body)) {
    const previous = await stored(pack?.supersedesId);
    const summary = await previewRollback(String(onPack?.[1])).catch(() => null);
    body.previousId = previous ? String(previous._id) : NOBODY;
    body.previousRevision = (previous?.revision as number | undefined) ?? 0;
    if (!('acknowledgedWarnings' in body) && summary?.warningsFingerprint) {
      body.acknowledgedWarnings = summary.warningsFingerprint;
    }
  }
  return { url, body };
}
