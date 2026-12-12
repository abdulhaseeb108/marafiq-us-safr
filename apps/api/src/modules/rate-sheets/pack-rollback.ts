/** Going back to the version a pack replaced. */
import {
  RATE_PACKAGE_TRANSITIONS,
  assertTransition,
  type RatePackageDetail,
  type RollbackBody,
  type RollbackPreview,
} from '@marafiq/shared';
import { HttpError } from '../../lib/http-error.js';
import { warningsFingerprint } from './review.js';
import {
  assertExpectedRevision,
  assertTransactions,
  claimPack,
  packChanged,
  revisionOf,
} from './pack-mutation.js';
import { withClearedSource } from '../source-documents/scan-gate.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import {
  HotelRateModel,
  RatePackageModel,
  VisaRateModel,
  type RatePackageDoc,
} from './rate-sheet.model.js';
import {
  id,
  findPackageOr404,
  nothingToRollBack,
  datesOverlap,
  syncDocumentStatus,
  packSnapshot,
} from './pack-common.js';
import { getPackageDetail } from './pack-views.js';
import { judge } from './pack-judge.js';
import {
  type SourceScanDeps,
  otherLivePacks,
  assertAccepted,
  clearSources,
  scansRelied,
  acceptedEvidence,
} from './publish-checks.js';

/**
 * Undo a replacement. The pack that was live before comes back as a NEW
 * version (a copy, published), and the current one is superseded. Nothing is
 * overwritten, so the history shows exactly what was live and when.
 */
/** The live pack named and the one it replaced, or a refusal. */
async function rollbackPair(
  packageId: string,
): Promise<{ named: RatePackageDoc; earlier: RatePackageDoc }> {
  const named = await findPackageOr404(packageId);
  const earlier =
    named.status === 'published' && named.supersedesId
      ? await RatePackageModel.findById(named.supersedesId)
      : null;
  if (!earlier) throw nothingToRollBack();
  return { named, earlier };
}

/** What a rollback would bring back, and what is wrong or doubtful about it today. */
export async function previewRollback(packageId: string): Promise<RollbackPreview> {
  // The revisions are read before the rest: a change in between makes them too old.
  const { named, earlier } = await rollbackPair(packageId);
  const found = await judge(earlier, { replaces: named.id as string });
  return {
    revision: revisionOf(named),
    previous: {
      id: earlier.id as string,
      revision: revisionOf(earlier),
      packName: earlier.packName,
      version: earlier.version,
      nightFrom: earlier.nightFrom ?? null,
      nightTo: earlier.nightTo ?? null,
      rowCount: await HotelRateModel.countDocuments({ packageId: earlier._id }),
    },
    blocking: found.blocking,
    warnings: found.warnings,
    // Problems are accepted with the warnings: a rollback shows them and does not refuse.
    warningsFingerprint: warningsFingerprint([...found.blocking, ...found.warnings]),
  };
}

export async function rollbackPackage(
  packageId: string,
  body: RollbackBody,
  actor: Actor,
  deps: SourceScanDeps,
): Promise<RatePackageDetail> {
  const { named, earlier } = await rollbackPair(packageId);
  assertExpectedRevision(named, body.expectedRevision);
  const asReviewed = (previous: RatePackageDoc) =>
    id(previous._id) === body.previousId &&
    revisionOf(previous) === body.previousRevision &&
    previous.status === 'superseded';
  if (!asReviewed(earlier)) throw packChanged();
  await assertTransactions();
  // What matters is the file being restored. Rolling AWAY from an infected source is allowed.
  const clearances = await clearSources(earlier, deps);

  const restore = async () => {
    // Only while it is still published, and still as it was: a second rollback stops here.
    const current = await claimPack({
      packId: named._id,
      statuses: ['published'],
      revision: body.expectedRevision,
      refused: nothingToRollBack,
    });
    const previous = await RatePackageModel.findById(earlier._id);
    if (!previous || !asReviewed(previous)) throw packChanged();
    const others = await otherLivePacks(current.supplierId, current._id);
    if (others.some((other) => datesOverlap(previous, other))) {
      throw new HttpError(
        409,
        'rollback_overlaps',
        'The earlier version covers nights that another published pack now covers.',
      );
    }
    // Judged again here, before anything is changed, and compared with what was accepted.
    const judged = await judge(previous, { replaces: current.id as string });
    const accepted = [...judged.blocking, ...judged.warnings];
    assertAccepted(accepted, body.acknowledgedWarnings);
    const rates = await HotelRateModel.find({ packageId: previous._id }).lean();
    const visa = await VisaRateModel.findOne({ packageId: previous._id }).lean();

    // Built as a draft and published last: a half-finished copy is never live.
    const restored = await RatePackageModel.create({
      supplierId: previous.supplierId,
      sourceDocumentId: previous.sourceDocumentId,
      packName: previous.packName,
      seasonLabel: previous.seasonLabel,
      nightFrom: previous.nightFrom,
      nightTo: previous.nightTo,
      effectiveFrom: previous.effectiveFrom,
      issueDate: previous.issueDate,
      currency: previous.currency,
      status: 'draft',
      version: current.version + 1,
      supersedesId: current._id,
      validation: judged,
    });
    if (rates.length > 0) {
      await HotelRateModel.insertMany(
        rates.map(({ _id, createdAt, updatedAt, ...rate }) => ({
          ...rate,
          packageId: restored._id,
        })),
      );
    }
    if (visa) {
      const { _id, createdAt, updatedAt, ...fields } = visa;
      await VisaRateModel.create({ ...fields, packageId: restored._id });
    }

    assertTransition(RATE_PACKAGE_TRANSITIONS, 'published', 'superseded');
    current.status = 'superseded';
    await current.save();

    // A copy of reviewed, previously published data: it goes live without a
    // second review, which is the point of a rollback.
    restored.status = 'published';
    restored.publishedAt = new Date();
    restored.set('publishedBy', actor.id ?? null);
    await restored.save();
    await syncDocumentStatus(current.sourceDocumentId);
    await syncDocumentStatus(restored.sourceDocumentId);

    await recordAudit({
      actor,
      action: 'ratePackage.rollback',
      entityType: 'ratePackage',
      entityId: restored.id as string,
      before: { live: current.id as string, liveVersion: current.version },
      after: {
        ...packSnapshot(restored),
        restoredFrom: previous.id as string,
        restoredFromVersion: previous.version,
        ...acceptedEvidence(accepted),
        ...scansRelied(clearances),
      },
      ip: actor.ip,
    });
    return restored.id as string;
  };

  // It copies rows that point at hotels, so a hotel merge must not run beside it.
  const restoredId = await withClearedSource(clearances, restore, {
    supplierId: named.supplierId,
    linksHotels: true,
  });
  return getPackageDetail(restoredId);
}
