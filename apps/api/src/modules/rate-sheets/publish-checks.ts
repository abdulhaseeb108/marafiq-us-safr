/** The checks publishing and rollback share: source scans and accepted warnings. */
import { type ValidationIssue } from '@marafiq/shared';
import mongoose from 'mongoose';
import type { MalwareScanner } from '../../adapters/malware-scanning/scanner.js';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import { HttpError } from '../../lib/http-error.js';
import { warningsFingerprint } from './review.js';
import { sourceIdsByPack } from './pack-sources.js';
import { requireCurrentCleanSource, type ScanClearance } from '../source-documents/scan-gate.js';
import { RatePackageModel, type RatePackageDoc } from './rate-sheet.model.js';
import { id } from './pack-common.js';

/** What publishing and rollback need to check the source file. */
export interface SourceScanDeps {
  storage: StorageAdapter;
  scanner?: MalwareScanner;
}

/** What the audit log keeps about the scan a publication relied on. */
const scanEvidence = (clearance: ScanClearance) => ({
  engineVersion: clearance.engineVersion,
  signatureVersion: clearance.signatureVersion,
  scannedAt: clearance.scannedAt.toISOString(),
});

const replacementChanged = () =>
  new HttpError(
    409,
    'replacement_target_changed',
    'The pack this one was going to replace is no longer published. Check what is live now, then choose again.',
  );

/** Publishing was refused by the pack's own validation, which staff should then see. */
export class RefusedByValidation extends HttpError {}

export const overlapRefusal = () =>
  new RefusedByValidation(
    409,
    'blocking_errors',
    'These nights overlap another published pack from this supplier.',
  );

/** Claims the published pack named as the one to replace; only inside withRateMutation. */
export async function claimReplacementTarget(pack: RatePackageDoc): Promise<RatePackageDoc> {
  const target = await RatePackageModel.findOneAndUpdate(
    { _id: pack.supersedesId, supplierId: pack.supplierId, status: 'published' },
    { $inc: { revision: 1 } },
    { returnDocument: 'after' },
  );
  if (!target) throw replacementChanged();
  return target;
}

export const otherLivePacks = (supplierId: mongoose.Types.ObjectId, but: mongoose.Types.ObjectId) =>
  RatePackageModel.find({ supplierId, status: 'published', _id: { $ne: but } });

/**
 * Refuses unless the acceptance given names exactly these warnings. With none to accept,
 * none may be named: an acceptance of warnings that have since gone is out of date too.
 */
export function assertAccepted(found: ValidationIssue[], accepted: string | undefined): void {
  if ((accepted ?? null) === warningsFingerprint(found)) return;
  if (accepted === undefined) {
    throw new RefusedByValidation(
      409,
      'warnings_not_acknowledged',
      `There are ${found.length} warning(s). Read them and confirm first.`,
    );
  }
  throw new RefusedByValidation(
    409,
    'warnings_changed',
    'The warnings are not the ones you accepted. Read them again, then confirm.',
  );
}

/**
 * A current clean verdict for every file the pack's prices come from, its own sheet first.
 * A change to which files those are also changes the pack's revision.
 */
export async function clearSources(
  pack: RatePackageDoc,
  deps: SourceScanDeps,
): Promise<ScanClearance[]> {
  const clearances = [await requireCurrentCleanSource(pack.sourceDocumentId, deps)];
  const all = (await sourceIdsByPack([pack])).get(pack.id as string) ?? [];
  for (const sourceId of all) {
    if (sourceId === id(pack.sourceDocumentId)) continue;
    clearances.push(await requireCurrentCleanSource(new mongoose.Types.ObjectId(sourceId), deps));
  }
  return clearances;
}

/** The scans relied on: the pack's own sheet, then any sheets kept prices came from. */
export const scansRelied = ([own, ...kept]: ScanClearance[]) => ({
  sourceScan: scanEvidence(own as ScanClearance),
  ...(kept.length > 0 ? { keptPriceScans: kept.map(scanEvidence) } : {}),
});

/** What the audit log keeps about the warnings a person accepted. */
export const acceptedEvidence = (warnings: ValidationIssue[]) => ({
  warningsAcknowledged: warnings.length,
  warningsFingerprint: warningsFingerprint(warnings),
  warningCodes: [...new Set(warnings.map((issue) => issue.code))].sort(),
  // Which warning on which row was accepted (ids and codes only, no text from the sheet).
  acceptedWarnings: warnings.map(({ code, path }) => ({ code, path: path ?? null })),
});
