/** Publishing, correcting and rejecting packs. */
import {
  RATE_PACKAGE_TRANSITIONS,
  assertTransition,
  type RatePackageDetail,
  type RatePackageDetailResponse,
  type RatePackageStatus,
  type ValidationIssue,
} from '@marafiq/shared';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import { HttpError } from '../../lib/http-error.js';
import { errorName, log } from '../../lib/logger.js';
import {
  assertExpectedRevision,
  assertTransactions,
  claimPack,
  revisionOf,
  withRateMutation,
} from './pack-mutation.js';
import { withClearedSource } from '../source-documents/scan-gate.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import {
  HotelRateModel,
  RatePackageModel,
  VisaRateModel,
  type RatePackageDoc,
} from './rate-sheet.model.js';
import { loadNameDecisions } from './name-decisions.js';
import { verifyInspection, type SourceInspection } from './source-inspection.js';
import {
  EDITABLE,
  findPackageOr404,
  notPublishable,
  notRejectable,
  sortedRates,
  datesOverlap,
  syncDocumentStatus,
  packSnapshot,
} from './pack-common.js';
import { getPackageDetail } from './pack-views.js';
import { revalidate, saveValidation } from './pack-judge.js';
import {
  type SourceScanDeps,
  RefusedByValidation,
  overlapRefusal,
  claimReplacementTarget,
  otherLivePacks,
  assertAccepted,
  clearSources,
  scansRelied,
  acceptedEvidence,
} from './publish-checks.js';

/**
 * Before publishing, every name decision in force is checked against the original again: the row
 * picture drawn now must still hash to what was decided on. A change to the rows after this raises
 * the pack's revision, which refuses the publish.
 */
async function verifyNameDecisions(pack: RatePackageDoc, storage: StorageAdapter): Promise<void> {
  const rates = await sortedRates(pack._id);
  const decisions = await loadNameDecisions(pack, rates);
  for (const rate of rates) {
    const current = decisions.get(String(rate._id))?.current;
    if (!current) continue;
    const evidence = current.evidence as SourceInspection;
    try {
      await verifyInspection(rate, evidence, storage);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      throw new HttpError(
        409,
        'name_decision_stale',
        `"${rate.printed?.name ?? ''}": the row picture the name decision was made on can no longer be confirmed. Open the original row and decide again.`,
      );
    }
  }
}

/** Publishing without a person reading the warnings (auto-publish.ts). */
export interface AutomaticPublish {
  /** Rows kept off the website, moved to a draft that replaces the published pack. */
  holdBack: string[];
  /** Any warning this does not allow stops the publish. */
  allows: (warning: ValidationIssue) => boolean;
}

/** Moves the doubtful rows to a new draft, before the rest of the pack is judged. */
async function setAside(pack: RatePackageDoc, rateIds: string[]): Promise<RatePackageDoc> {
  const draft = await RatePackageModel.create({
    supplierId: pack.supplierId,
    sourceDocumentId: pack.sourceDocumentId,
    packName: pack.packName,
    seasonLabel: pack.seasonLabel,
    nightFrom: pack.nightFrom,
    nightTo: pack.nightTo,
    effectiveFrom: pack.effectiveFrom,
    issueDate: pack.issueDate,
    currency: pack.currency,
    withheld: pack.get('withheld') as unknown[] | undefined,
    status: 'draft',
    version: 1,
  });
  await HotelRateModel.updateMany(
    { _id: { $in: rateIds }, packageId: pack._id },
    { packageId: draft._id },
  );
  const visa = await VisaRateModel.findOne({ packageId: pack._id }).lean();
  if (visa) {
    const { _id, createdAt, updatedAt, ...fields } = visa;
    await VisaRateModel.create({ ...fields, packageId: draft._id });
  }
  return draft;
}

/** Gives the review draft the published rows too, so publishing it replaces the whole pack. */
async function completeReviewDraft(draft: RatePackageDoc, live: RatePackageDoc): Promise<void> {
  const rows = await HotelRateModel.find({ packageId: live._id }).lean();
  await HotelRateModel.insertMany(
    rows.map(({ _id, createdAt, updatedAt, ...row }) => ({ ...row, packageId: draft._id })),
  );
  draft.set('supersedesId', live._id);
  await revalidate(draft);
}

const notCorrectable = () =>
  new HttpError(409, 'not_correctable', 'Only a published pack can be corrected.');

/**
 * The editable copy of a published pack, made on first request. The published pack
 * is not changed: publishing the copy replaces it, and can be rolled back.
 */
export async function openCorrection(
  packageId: string,
  actor: Actor,
): Promise<RatePackageDetailResponse> {
  const found = await findPackageOr404(packageId);
  await assertTransactions();
  const draftId = await withRateMutation(
    // Rows are copied: no hotel merge may run beside it.
    { supplierId: found.supplierId, linksHotels: true },
    async () => {
      const live = await claimPack({
        packId: found._id,
        statuses: ['published'],
        refused: notCorrectable,
      });
      // Held-back rows may already have made one; a second would split the corrections.
      const open = await RatePackageModel.findOne({
        supersedesId: live._id,
        status: { $in: EDITABLE },
      }).sort({ _id: -1 });
      if (open) return open.id as string;

      const draft = await setAside(live, []);
      await completeReviewDraft(draft, live);
      await syncDocumentStatus(live.sourceDocumentId);
      await recordAudit({
        actor,
        action: 'ratePackage.correct',
        entityType: 'ratePackage',
        entityId: draft.id as string,
        after: packSnapshot(draft),
        ip: actor.ip,
      });
      return draft.id as string;
    },
  );
  return getPackageDetail(draftId);
}

export async function publishPackage(
  packageId: string,
  acknowledgedWarnings: string | undefined,
  actor: Actor,
  deps: SourceScanDeps,
  expectedRevision: number,
  automatic?: AutomaticPublish,
): Promise<RatePackageDetail> {
  const found = await findPackageOr404(packageId);
  if (!EDITABLE.includes(found.status as RatePackageStatus)) {
    throw notPublishable(found.status);
  }
  assertExpectedRevision(found, expectedRevision);
  // What the person publishing was working from. Any change after this refuses the publish.
  const seen = revisionOf(found);
  await assertTransactions();
  // Typed by hand or read by AI makes no difference: its file needs a current clean scan.
  // It can take a while, which is why everything is read again afterwards.
  const clearances = await clearSources(found, deps);
  await verifyNameDecisions(found, deps.storage);

  const publish = async () => {
    const pack = await claimPack({
      packId: found._id,
      statuses: EDITABLE,
      revision: seen,
      refused: notPublishable,
    });
    const target = pack.supersedesId ? await claimReplacementTarget(pack) : null;

    const draft = automatic?.holdBack.length ? await setAside(pack, automatic.holdBack) : null;

    // Judged on what is stored now, with every other change to this supplier shut out.
    const validation = await revalidate(pack);
    if (validation.blocking.length > 0) {
      throw new RefusedByValidation(
        409,
        'blocking_errors',
        `This pack has ${validation.blocking.length} problem(s) that must be fixed before publishing.`,
      );
    }
    // Judged on the warnings as they are now, not as they were when last saved.
    if (!automatic) assertAccepted(validation.warnings, acknowledgedWarnings);
    else if (!validation.warnings.every(automatic.allows)) {
      throw new RefusedByValidation(409, 'needs_review', 'This pack needs a person to check it.');
    }

    const before = packSnapshot(pack);
    let version = 1;
    if (target) {
      assertTransition(RATE_PACKAGE_TRANSITIONS, 'published', 'superseded');
      target.status = 'superseded';
      await target.save();
      await recordAudit({
        actor,
        action: 'ratePackage.supersede',
        entityType: 'ratePackage',
        entityId: target.id as string,
        before: { status: 'published' },
        after: { status: 'superseded', supersededBy: pack.id as string },
        ip: actor.ip,
      });
      version = target.version + 1;
    }

    assertTransition(RATE_PACKAGE_TRANSITIONS, 'needs_review', 'published');
    pack.status = 'published';
    pack.version = version;
    pack.publishedAt = new Date();
    pack.set('publishedBy', actor.id ?? null);
    await pack.save();

    // The rule itself, once more, on what is about to be committed.
    const others = await otherLivePacks(pack.supplierId, pack._id);
    if (others.some((o) => o.nightFrom && o.nightTo && datesOverlap(pack, o))) {
      throw overlapRefusal();
    }

    await syncDocumentStatus(pack.sourceDocumentId);
    await recordAudit({
      actor,
      action: 'ratePackage.publish',
      entityType: 'ratePackage',
      entityId: pack.id as string,
      before,
      after: {
        ...packSnapshot(pack),
        ...acceptedEvidence(validation.warnings),
        ...scansRelied(clearances),
        ...(automatic ? { automatic: true, heldForReview: automatic.holdBack.length } : {}),
      },
      ip: actor.ip,
    });
    if (draft) await completeReviewDraft(draft, pack);
  };

  try {
    await withClearedSource(clearances, publish, {
      supplierId: found.supplierId,
      // Rows are copied into the review draft: no hotel merge may run beside it.
      linksHotels: Boolean(automatic),
    });
  } catch (error) {
    // The refused transaction saved nothing, so the problems are saved on their own.
    if (error instanceof RefusedByValidation) {
      // If saving them fails too, the caller must still hear why publishing was refused.
      await saveValidation(found).catch((saveError: unknown) => {
        log.warn('the problems found while publishing could not be saved', {
          packageId,
          error: errorName(saveError),
        });
      });
    }
    throw error;
  }
  return getPackageDetail(packageId);
}

export async function rejectPackage(
  packageId: string,
  reason: string | undefined,
  actor: Actor,
  expectedRevision: number,
): Promise<RatePackageDetail> {
  const found = await findPackageOr404(packageId);
  if (!EDITABLE.includes(found.status as RatePackageStatus)) throw notRejectable(found.status);
  await withRateMutation({ supplierId: found.supplierId }, async () => {
    const pack = await claimPack({
      packId: found._id,
      statuses: EDITABLE,
      revision: expectedRevision,
      refused: notRejectable,
    });
    const from = pack.status as RatePackageStatus;
    assertTransition(RATE_PACKAGE_TRANSITIONS, from, 'rejected');
    const before = packSnapshot(pack);
    pack.status = 'rejected';
    await pack.save();
    await syncDocumentStatus(pack.sourceDocumentId);
    await recordAudit({
      actor,
      action: 'ratePackage.reject',
      entityType: 'ratePackage',
      entityId: pack.id as string,
      before,
      after: { ...packSnapshot(pack), ...(reason ? { reason } : {}) },
      ip: actor.ip,
    });
  });
  return getPackageDetail(packageId);
}
