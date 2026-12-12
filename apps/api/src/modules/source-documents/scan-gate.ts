/**
 * The one authoritative malware verdict for a source document.
 *
 * Every branch that reads an uploaded file (document text/OCR and AI rate reading) and
 * every step that makes its rates live (publish, rollback) asks here first. The verdict
 * lives on the source document:
 *
 *  - `infected`: final. Nothing turns it back into anything else (the model enforces this
 *    too, see rate-sheet.model.ts). It also applies to every upload of identical bytes;
 *  - `clean`: counts only while it is current (scan-freshness.ts) for exactly the bytes
 *    whose SHA-256 is on the document. Otherwise the file is scanned again;
 *  - scanning: exactly one caller claims the scan (one atomic update) and runs it.
 *    Everyone else waits, and nobody accepts the earlier verdict meanwhile.
 *
 * Anything that is not an explicit, current clean verdict means "do not use". A failed
 * rescan keeps the earlier record as history, and that record stops counting.
 */
import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import {
  readScannerVersion,
  scanDocument,
  type MalwareScanFailure,
  type MalwareScanner,
  type MalwareScanResult,
  type ScannerVersion,
} from '../../adapters/malware-scanning/scanner.js';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import { SYSTEM_ACTOR } from '../../lib/actor.js';
import { HttpError } from '../../lib/http-error.js';
import { errorName, log } from '../../lib/logger.js';
import { inTransaction } from '../../lib/transaction.js';
import { recordAudit } from '../audit/audit.service.js';
import { withRateMutation, type RateMutationScope } from '../rate-sheets/pack-mutation.js';
import { packIdsKeepingPricesFrom } from '../rate-sheets/pack-sources.js';
import { RatePackageModel, SourceDocumentModel } from '../rate-sheets/rate-sheet.model.js';
import { findKnownInfection } from './known-infection.js';
import { CLEAN_SCAN_MAX_AGE_MS, scanStaleness } from './scan-freshness.js';

export const SCAN_TIMEOUT_MS = 30_000;
/** A version question gets this long. Two of them must fit in the claim margin. */
const VERSION_TIMEOUT_MS = 5_000;
/** A claim outlives its scan by this much; after that another caller may take it over. */
const CLAIM_MARGIN_MS = 15_000;
const WAIT_POLL_MS = 100;

/** The code recorded on a published package whose source file was later found infected. */
export const INFECTED_SOURCE_FLAG = 'infected_source';
export const INFECTED_SOURCE_MESSAGE =
  'The source file of this pack failed the malware scan, so it cannot be published or restored.';

const SOURCE_MISSING_MESSAGE =
  'The record of the file this pack came from is missing, so it cannot be published or restored.';
const FILE_UNAVAILABLE_MESSAGE =
  'The file this pack came from cannot be read, so it cannot be published or restored.';
const FILE_MISMATCH_MESSAGE =
  'The stored file is not the one that was uploaded, so this pack cannot be published or restored.';
const NO_SCANNER_MESSAGE =
  'Publishing is switched off until malware scanning is set up. The source file must pass a scan first.';
const SCAN_FAILED_MESSAGE =
  'The source file could not be given a current malware scan, so nothing was published. Try again shortly.';
const SCAN_CHANGED_MESSAGE =
  'The malware scan of the source file is no longer current, so nothing was saved. Try again.';

export interface DocumentScanRequest {
  documentId: string | mongoose.Types.ObjectId;
  /** The exact bytes the caller is about to read. */
  data: Buffer;
  /** Absent means no scanner is configured, so no verdict can be shown to be current. */
  scanner: MalwareScanner | undefined;
  timeoutMs?: number;
  /** Stops waiting for another caller's scan. */
  signal?: AbortSignal;
}

/** Proof of one current clean verdict, to be checked again where it is relied on. */
export interface ScanClearance {
  documentId: mongoose.Types.ObjectId;
  sha256: string;
  engineVersion: string;
  signatureVersion: number;
  scannedAt: Date;
}

export type ScanOutcome =
  | { result: { status: 'clean' }; clearance: ScanClearance }
  | { result: MalwareScanFailure; clearance?: undefined };

/** No signature or other scanner detail leaves this module. */
const INFECTED: ScanOutcome = { result: { status: 'infected' } };
const failed = (status: 'error' | 'unavailable', code: string): ScanOutcome => ({
  result: { status, code },
});

const readState = (documentId: string | mongoose.Types.ObjectId) =>
  SourceDocumentModel.findById(documentId)
    .select('sha256 fileName mimeType malwareScanStatus malwareScan')
    .lean();
type ScanState = NonNullable<Awaited<ReturnType<typeof readState>>>;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const sha256Of = (data: Buffer) => createHash('sha256').update(data).digest('hex');

const cleared = (state: ScanState): ScanOutcome => {
  const scan = state.malwareScan?.lastScan;
  const { engineVersion, signatureVersion, scannedAt } = scan ?? {};
  // A verdict that cannot be dated is not one, whatever else was said about it.
  if (!engineVersion || !signatureVersion || !scannedAt) return failed('error', 'scan_superseded');
  return {
    result: { status: 'clean' },
    clearance: {
      documentId: state._id,
      sha256: state.sha256,
      engineVersion,
      signatureVersion,
      scannedAt,
    },
  };
};

/**
 * Records that a document is infected, and with it every upload of identical bytes, and
 * flags every published package read from any of them, as one unit. Each upload keeps its
 * own supplier details. Published rates are NOT withdrawn: staff decide that. Safe to call
 * again; it records only what is missing. A verdict only ever changes towards `infected`
 * here, and never away from it anywhere.
 */
export async function markDocumentInfected(
  documentId: string | mongoose.Types.ObjectId,
): Promise<{ flaggedPackageIds: string[] }> {
  const flaggedPackageIds = await inTransaction(async () => {
    const named = await SourceDocumentModel.findById(documentId).select('_id sha256').lean();
    if (!named) return [];
    const twins = named.sha256
      ? await SourceDocumentModel.find({ sha256: named.sha256, _id: { $ne: named._id } })
          .select('_id')
          .sort({ _id: 1 })
          .lean()
      : [];

    const flagged: string[] = [];
    // One after another: a transaction's session handles one call at a time.
    for (const [index, target] of [named, ...twins].entries()) {
      // The document is written first: it is what publishing also writes, so the two can
      // never both succeed without seeing each other.
      const before = await SourceDocumentModel.findOneAndUpdate(
        { _id: target._id },
        {
          $set: { malwareScanStatus: 'infected', 'malwareScan.checkedAt': new Date() },
          $unset: {
            'malwareScan.token': 1,
            'malwareScan.expiresAt': 1,
            'malwareScan.failureStatus': 1,
            'malwareScan.failureCode': 1,
            'malwareScan.failedAt': 1,
          },
        },
        { returnDocument: 'before' },
      );
      if (!before) continue;

      // Read from this file, or keeping a price that was.
      const keeping = await packIdsKeepingPricesFrom(before._id);
      const affected = await RatePackageModel.find({
        $or: [{ sourceDocumentId: before._id }, { _id: { $in: keeping } }],
        status: 'published',
        'sourceFlag.code': { $ne: INFECTED_SOURCE_FLAG },
      }).lean();
      for (const pack of affected) {
        await RatePackageModel.updateOne(
          { _id: pack._id },
          { $set: { sourceFlag: { code: INFECTED_SOURCE_FLAG, flaggedAt: new Date() } } },
        );
        await recordAudit({
          actor: SYSTEM_ACTOR,
          action: 'ratePackage.flag_infected_source',
          entityType: 'ratePackage',
          entityId: String(pack._id),
          // Enough to find the rates and the file without opening either.
          after: {
            flag: INFECTED_SOURCE_FLAG,
            sourceDocumentId: String(before._id),
            supplierId: String(pack.supplierId),
            packName: pack.packName,
            version: pack.version,
            nightFrom: pack.nightFrom,
            nightTo: pack.nightTo,
            status: pack.status,
          },
        });
      }
      const ids = affected.map((pack) => String(pack._id));
      flagged.push(...ids);
      if (before.malwareScanStatus !== 'infected') {
        await recordAudit({
          actor: SYSTEM_ACTOR,
          action: 'sourceDocument.malware_detected',
          entityType: 'sourceDocument',
          entityId: String(before._id),
          after: {
            supplierId: String(before.supplierId),
            publishedPackagesFlagged: ids,
            ...(index > 0 ? { basis: 'identical_file' } : {}),
          },
        });
      }
    }
    return flagged;
  });

  if (flaggedPackageIds.length > 0) {
    log.warn('published rates come from an infected source document: staff must investigate', {
      documentId: String(documentId),
      packageIds: flaggedPackageIds.join(','),
    });
  }
  return { flaggedPackageIds };
}

/**
 * True when an infection is on record anywhere for this document (known-infection.ts). It
 * is then written to the document, and published packs are flagged, before returning.
 */
export async function recordKnownInfection(
  documentId: string | mongoose.Types.ObjectId,
): Promise<boolean> {
  const state = await readState(documentId);
  if (!state || !(await findKnownInfection(state))) return false;
  await markDocumentInfected(documentId); // also finishes any flag still missing
  return true;
}

/** Waits until the caller holding the claim is done. Null: judge the record afresh. */
async function waitForClaimHolder(
  request: DocumentScanRequest,
  attempt: number,
  deadline: number,
): Promise<ScanOutcome | null> {
  while (Date.now() < deadline) {
    if (request.signal?.aborted) return failed('error', 'scan_aborted');
    await pause(WAIT_POLL_MS);
    const state = await readState(request.documentId);
    if (!state) return failed('error', 'source_document_missing');
    if (state.malwareScanStatus === 'infected') return INFECTED;
    const scan = state.malwareScan;
    if (!scan?.token) {
      // The scan we waited for failed: share its failure, do not repeat it.
      return scan?.attempt === attempt && scan.failureCode
        ? failed(scan.failureStatus === 'unavailable' ? 'unavailable' : 'error', scan.failureCode)
        : null;
    }
    if (scan.expiresAt && scan.expiresAt.getTime() <= Date.now()) return null; // abandoned
  }
  return failed('error', 'scan_timeout');
}

/** Runs the scan this caller has claimed and stores how it ended. */
async function runClaimedScan(
  request: DocumentScanRequest & { scanner: MalwareScanner },
  claimed: { sha256: string; fileName: string; mimeType: string },
  token: string,
  timeoutMs: number,
): Promise<ScanOutcome> {
  const startedAt = new Date(); // the verdict's age counts from here
  // Asked before and after: a verdict is dated only if both answers agree.
  const before = await readScannerVersion(request.scanner, VERSION_TIMEOUT_MS);
  const scanned: MalwareScanResult = await scanDocument(
    request.scanner,
    { data: request.data, fileName: claimed.fileName, mimeType: claimed.mimeType },
    timeoutMs,
  );
  const stamp = (result: 'clean' | 'infected', version: ScannerVersion | null) => ({
    result,
    sha256: claimed.sha256,
    scannedAt: startedAt,
    // Left out, never guessed, when the scanner did not report them.
    ...(version ?? {}),
  });

  if (scanned.status === 'infected') {
    // Recorded even if the claim has since been taken over: infected always wins.
    log.warn('malware scan reported an infected upload', {
      documentId: String(request.documentId),
      signature: scanned.signature ?? 'unnamed',
    });
    await markDocumentInfected(request.documentId);
    await SourceDocumentModel.updateOne(
      { _id: request.documentId },
      { $set: { 'malwareScan.lastScan': stamp('infected', before) } },
    );
    return INFECTED;
  }

  let failure: Extract<MalwareScanResult, { code: string }>;
  if (scanned.status !== 'clean') {
    failure = scanned;
  } else {
    const after = await readScannerVersion(request.scanner, VERSION_TIMEOUT_MS);
    if (!before || !after) {
      failure = { status: 'unavailable', code: 'scanner_version_unavailable' };
    } else if (
      before.engineVersion !== after.engineVersion ||
      before.signatureVersion !== after.signatureVersion
    ) {
      failure = { status: 'error', code: 'scanner_version_changed' };
    } else {
      // Only while the claim is still ours and the file is not infected.
      const stored = await SourceDocumentModel.updateOne(
        {
          _id: request.documentId,
          malwareScanStatus: { $ne: 'infected' },
          'malwareScan.token': token,
        },
        {
          $set: {
            malwareScanStatus: 'clean',
            'malwareScan.checkedAt': startedAt,
            'malwareScan.lastScan': stamp('clean', after),
          },
          $unset: {
            'malwareScan.token': 1,
            'malwareScan.expiresAt': 1,
            'malwareScan.failureStatus': 1,
            'malwareScan.failureCode': 1,
            'malwareScan.failedAt': 1,
          },
        },
      );
      // An identical upload may have been found infected while this one was scanned.
      if (await recordKnownInfection(request.documentId)) return INFECTED;
      if (stored.matchedCount !== 1) return failed('error', 'scan_superseded');
      const state = await readState(request.documentId);
      return state ? cleared(state) : failed('error', 'source_document_missing');
    }
  }

  await SourceDocumentModel.updateOne(
    { _id: request.documentId, 'malwareScan.token': token },
    {
      $set: {
        'malwareScan.failureStatus': failure.status,
        'malwareScan.failureCode': failure.code,
        'malwareScan.failedAt': new Date(),
      },
      $unset: { 'malwareScan.token': 1, 'malwareScan.expiresAt': 1 },
    },
  );
  return { result: failure };
}

/**
 * The current verdict for this document and these bytes, scanning at most once at a time.
 * Only `clean` permits using the file, and it comes with the proof to check again.
 */
export async function ensureCurrentScan(request: DocumentScanRequest): Promise<ScanOutcome> {
  const timeoutMs = request.timeoutMs ?? SCAN_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const first = await readState(request.documentId);
  if (!first) return failed('error', 'source_document_missing');
  if (await recordKnownInfection(request.documentId)) return INFECTED;
  if (sha256Of(request.data) !== first.sha256) return failed('error', 'content_mismatch');
  const { scanner } = request;
  if (!scanner) return failed('unavailable', 'scanner_not_configured');

  while (Date.now() < deadline) {
    if (request.signal?.aborted) return failed('error', 'scan_aborted');
    const version = await readScannerVersion(
      scanner,
      Math.min(VERSION_TIMEOUT_MS, deadline - Date.now()),
    );
    // Read after asking the scanner, so a rescan that has started by now is seen.
    const state = await readState(request.documentId);
    if (!state) return failed('error', 'source_document_missing');
    if (state.malwareScanStatus === 'infected') return INFECTED;
    if (version && !scanStaleness(state, version, new Date())) return cleared(state);

    const now = new Date();
    const scan = state.malwareScan;
    if (scan?.token && scan.expiresAt && scan.expiresAt.getTime() > now.getTime()) {
      const shared = await waitForClaimHolder(request, scan.attempt ?? 0, deadline);
      if (shared) return shared;
      continue;
    }

    const token = randomUUID();
    const claimed = await SourceDocumentModel.findOneAndUpdate(
      {
        _id: request.documentId,
        malwareScanStatus: { $ne: 'infected' },
        // Not if anyone has scanned since the record was judged just above.
        'malwareScan.attempt': scan?.attempt ?? null,
        $or: [{ 'malwareScan.token': null }, { 'malwareScan.expiresAt': { $lte: now } }],
      },
      {
        $set: {
          'malwareScan.token': token,
          'malwareScan.expiresAt': new Date(now.getTime() + timeoutMs + CLAIM_MARGIN_MS),
        },
        $inc: { 'malwareScan.attempt': 1 },
      },
      { returnDocument: 'after' },
    ).lean();
    if (!claimed) continue;
    return runClaimedScan({ ...request, scanner }, claimed, token, timeoutMs);
  }
  return failed('error', 'scan_timeout');
}

/** The verdict alone, for callers that only decide whether to read the file. */
export async function ensureDocumentScan(request: DocumentScanRequest): Promise<MalwareScanResult> {
  return (await ensureCurrentScan(request)).result;
}

const infectedError = () => new HttpError(409, 'infected_document', INFECTED_SOURCE_MESSAGE);

/**
 * What publish and rollback require before they start: the source record exists, its
 * stored file is the uploaded one, and it has a current clean verdict (rescanning now if
 * the recorded one is stale). Throws otherwise.
 */
export async function requireCurrentCleanSource(
  documentId: mongoose.Types.ObjectId | null | undefined,
  deps: { storage: StorageAdapter; scanner?: MalwareScanner },
): Promise<ScanClearance> {
  const source =
    documentId && mongoose.isValidObjectId(documentId)
      ? await SourceDocumentModel.findById(documentId).select('_id fileKey').lean()
      : null;
  if (!source) throw new HttpError(409, 'source_document_missing', SOURCE_MISSING_MESSAGE);
  // Said first: an infected file is the reason even if it can no longer be read.
  if (await recordKnownInfection(source._id)) throw infectedError();

  let data: Buffer;
  try {
    data = await deps.storage.get(source.fileKey);
  } catch (error) {
    // The name only: a storage message can name keys or hosts.
    log.error('a source file could not be read', {
      documentId: String(source._id),
      error: errorName(error),
    });
    throw new HttpError(409, 'source_file_unavailable', FILE_UNAVAILABLE_MESSAGE);
  }

  const outcome = await ensureCurrentScan({
    documentId: source._id,
    data,
    scanner: deps.scanner,
  });
  if (outcome.clearance) return outcome.clearance;
  const { result } = outcome;
  if (result.status === 'infected') throw infectedError();
  if (result.code === 'source_document_missing') {
    throw new HttpError(409, 'source_document_missing', SOURCE_MISSING_MESSAGE);
  }
  if (result.code === 'content_mismatch') {
    throw new HttpError(409, 'source_file_mismatch', FILE_MISMATCH_MESSAGE);
  }
  if (result.code === 'scanner_not_configured') {
    throw new HttpError(503, 'scanner_not_configured', NO_SCANNER_MESSAGE);
  }
  throw new HttpError(503, 'scan_failed', SCAN_FAILED_MESSAGE);
}

/** The first write of a protected transaction: the verdict relied on must still stand. */
async function lockClearance(clearance: ScanClearance): Promise<void> {
  const locked = await SourceDocumentModel.updateOne(
    {
      _id: clearance.documentId,
      sha256: clearance.sha256,
      malwareScanStatus: 'clean',
      'malwareScan.token': null,
      'malwareScan.failureCode': null,
      'malwareScan.lastScan.result': 'clean',
      'malwareScan.lastScan.sha256': clearance.sha256,
      'malwareScan.lastScan.engineVersion': clearance.engineVersion,
      'malwareScan.lastScan.signatureVersion': clearance.signatureVersion,
      'malwareScan.lastScan.scannedAt': { $gte: new Date(Date.now() - CLEAN_SCAN_MAX_AGE_MS) },
    },
    // A write, so that a verdict changed at the same moment makes one of the two retry.
    { $inc: { publishGuard: 1 } },
  );
  const state = await readState(clearance.documentId);
  if (!state) throw new HttpError(409, 'source_document_missing', SOURCE_MISSING_MESSAGE);
  if (await findKnownInfection(state)) throw infectedError();
  if (locked.matchedCount !== 1) {
    throw new HttpError(409, 'scan_not_current', SCAN_CHANGED_MESSAGE);
  }
}

/**
 * Runs `work` as one unit, only if each verdict given still stands inside it:
 * clean, at most 72 hours old, the same scan versions, no rescan under way or failed, and
 * no infection on record. It is a rate change (rate-sheets/pack-mutation.ts): it holds the
 * locks for `scope` and is refused without transactions.
 */
export async function withClearedSource<T>(
  clearance: ScanClearance | readonly ScanClearance[],
  work: () => Promise<T>,
  scope: RateMutationScope = {},
): Promise<T> {
  const clearances = [clearance].flat() as ScanClearance[];
  try {
    return await withRateMutation(scope, async () => {
      for (const one of clearances) await lockClearance(one);
      return work();
    });
  } catch (error) {
    // Outside the abandoned transaction, so that the record of it is kept.
    if (error instanceof HttpError && error.code === 'infected_document') {
      for (const one of clearances) await recordKnownInfection(one.documentId);
    }
    throw error;
  }
}

/** Presents the authoritative verdict to code that expects a scanner (the document worker). */
export function authoritativeScanner(
  documentId: string | mongoose.Types.ObjectId,
  scanner: MalwareScanner | undefined,
  timeoutMs: number,
): MalwareScanner {
  return {
    scan: (input) =>
      ensureDocumentScan({
        documentId,
        data: input.data,
        scanner,
        timeoutMs,
        signal: input.signal,
      }),
  };
}
