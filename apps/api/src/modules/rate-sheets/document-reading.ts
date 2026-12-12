/** One reading of a sheet: starting, finishing and recovering it. */
import { setTimeout as sleep } from 'node:timers/promises';
import { RATE_PACKAGE_TRANSITIONS, assertTransition } from '@marafiq/shared';
import mongoose from 'mongoose';
import {
  ExtractionProviderError,
  type ExtractionAdapter,
} from '../../adapters/extraction/extraction.js';
import type { MalwareScanner } from '../../adapters/malware-scanning/scanner.js';
import { type StorageAdapter } from '../../adapters/storage/storage.js';
import { HttpError } from '../../lib/http-error.js';
import { errorName, log } from '../../lib/logger.js';
import { reportError } from '../../lib/monitoring.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { assertTransactions, claimPack, revisionOf } from './pack-mutation.js';
import {
  ensureCurrentScan,
  recordKnownInfection,
  withClearedSource,
  type ScanClearance,
} from '../source-documents/scan-gate.js';
import { detectPageLayouts } from './page-layout-loader.js';
import { HotelIndex } from './matching.js';
import { revalidate, syncDocumentStatus } from './packages.service.js';
import {
  RatePackageModel,
  SourceDocumentModel,
  type SourceDocumentDoc,
} from './rate-sheet.model.js';
import {
  EXTRACTION_FAILED_MESSAGE,
  EXTRACTION_STALE_MS,
  SCAN_INFECTED_MESSAGE,
  SCAN_UNAVAILABLE_MESSAGE,
  FILE_TOO_LARGE_MESSAGE,
  READING_OUTDATED_MESSAGE,
  READING_NOT_SAVED_MESSAGE,
  SAVE_RETRY_DELAYS_MS,
  isRateBusy,
} from './document-messages.js';
import { findDocumentOr404 } from './document-files.js';
import { extractWithRetry, ingestPack } from './document-ingest.js';

/** The sheet changed while it was being read, so the answer no longer applies. */
class OutdatedReading extends Error {}

/** The packs of a sheet that a new reading would retire. */
const UNPUBLISHED = ['draft', 'needs_review'] as const;

interface SourcePack {
  _id: mongoose.Types.ObjectId;
  revision?: number | null;
}

/** Matches the document only while this reading is still the one in progress. */
const thisReading = (doc: SourceDocumentDoc) => ({
  _id: doc._id,
  extractionStatus: 'extracting' as const,
  extractionStartedAt: doc.extractionStartedAt ?? null,
});

/** The sheet's unpublished packs and their revisions, in a comparable form. */
const draftsNow = (packs: { _id: unknown; revision?: number | null }[]) =>
  packs
    .map((pack) => `${String(pack._id)}:${revisionOf(pack)}`)
    .sort()
    .join(',');

/** Raised inside completeExtraction when the scan does not allow reading. */
class ScanGateError extends Error {
  constructor(
    readonly code: string,
    readonly userMessage: string,
  ) {
    super(code);
    this.name = 'ScanGateError';
  }
}

/**
 * Checks that extraction may start and marks the document as extracting.
 * The claim is one atomic update, so two requests that arrive together cannot
 * both start reading the same sheet: exactly one wins and the rest get a 409.
 */
export async function beginExtraction(
  documentId: string,
  adapter: ExtractionAdapter | undefined,
  scanner: MalwareScanner | undefined,
): Promise<SourceDocumentDoc> {
  if (!adapter) {
    throw new HttpError(
      503,
      'extraction_not_configured',
      'Automatic reading is not set up (no extraction provider key is configured). Enter the sheet by hand.',
    );
  }
  // The same in every environment: without a scanner nothing is sent to be read.
  if (!scanner) {
    throw new HttpError(
      503,
      'scanner_not_configured',
      'Automatic reading is switched off until malware scanning is set up. Enter the sheet by hand.',
    );
  }
  const doc = await findDocumentOr404(documentId);
  if (await recordKnownInfection(doc._id)) {
    throw new HttpError(409, 'infected_document', SCAN_INFECTED_MESSAGE);
  }
  if (
    await RatePackageModel.exists({
      sourceDocumentId: doc._id,
      status: { $in: ['published', 'superseded'] },
    })
  ) {
    throw new HttpError(
      409,
      'already_published',
      'Rates from this sheet have been published. Upload the new sheet instead of reading this one again.',
    );
  }
  // Before anything is claimed or sent: without transactions the answer could not be saved.
  await assertTransactions();
  // What staff had when the reading was asked for. Anything made or changed after this
  // means the answer is out of date.
  const baseline = await RatePackageModel.find({
    sourceDocumentId: doc._id,
    status: { $in: [...UNPUBLISHED] },
  })
    .select('revision')
    .lean();
  // Claim it only if nobody is reading it, or the last reading is stale (a stopped server).
  const staleBefore = new Date(Date.now() - EXTRACTION_STALE_MS);
  const claimed = await SourceDocumentModel.findOneAndUpdate(
    {
      _id: doc._id,
      $or: [
        { extractionStatus: { $ne: 'extracting' } },
        { extractionStartedAt: { $exists: false } },
        { extractionStartedAt: null },
        { extractionStartedAt: { $lte: staleBefore } },
      ],
    },
    {
      $set: {
        extractionStatus: 'extracting',
        extractionStartedAt: new Date(),
        extractionBaseline: baseline.map((pack) => ({
          packageId: pack._id,
          revision: revisionOf(pack),
        })),
      },
      $unset: { extractionError: 1 },
    },
    { returnDocument: 'after' },
  );
  if (!claimed) {
    throw new HttpError(409, 'extraction_in_progress', 'This sheet is being read right now.');
  }
  return claimed;
}

/**
 * Nothing is sent to an extraction provider, and nothing it answers is kept, without a
 * current clean verdict (scan-gate.ts). Infected, stale and not rescanned, timed out,
 * unreachable, an unexpected answer, bytes that are not the uploaded ones, or no scanner:
 * all stop here, in every environment.
 */
async function requireCleanScan(
  doc: SourceDocumentDoc,
  file: Buffer,
  scanner: MalwareScanner | undefined,
): Promise<ScanClearance> {
  const { result, clearance } = await ensureCurrentScan({
    documentId: doc._id,
    data: file,
    scanner,
  });
  if (clearance) return clearance;
  if (result.status === 'infected') {
    throw new ScanGateError('scan_infected', SCAN_INFECTED_MESSAGE);
  }
  const code =
    result.code === 'scanner_not_configured' ? 'scan_not_configured' : `scan_${result.status}`;
  throw new ScanGateError(code, SCAN_UNAVAILABLE_MESSAGE);
}

/**
 * Throws if the answer in hand no longer applies: another reading has taken this one's
 * place, a pack from the sheet has been published or superseded, or a draft was made,
 * changed or removed since the reading was asked for. Returns the drafts to retire.
 * Only inside the rate change that saves the answer.
 */
async function draftsToRetire(doc: SourceDocumentDoc): Promise<SourcePack[]> {
  const current = await SourceDocumentModel.findOne(thisReading(doc))
    .select('extractionBaseline')
    .lean();
  if (!current) throw new OutdatedReading('another reading has replaced this one');
  const packs = await RatePackageModel.find({
    sourceDocumentId: doc._id,
    status: { $in: [...UNPUBLISHED, 'published', 'superseded'] },
  })
    .select('status revision')
    .lean();
  if (packs.some((p) => p.status === 'published' || p.status === 'superseded')) {
    throw new OutdatedReading('a pack from this sheet has been published');
  }
  const before = (current.extractionBaseline ?? []).map((entry) => ({
    _id: entry.packageId,
    revision: entry.revision,
  }));
  if (draftsNow(packs) !== draftsNow(before)) {
    throw new OutdatedReading('a draft from this sheet was made or changed');
  }
  return packs;
}

/** Ends this reading on the document. Does nothing if another reading has replaced it. */
async function finishReading(
  doc: SourceDocumentDoc,
  outcome: { raw?: unknown; model?: string; error?: string },
): Promise<boolean> {
  const set = {
    extractionStatus: 'needs_review' as const,
    ...(outcome.raw === undefined ? {} : { extractionRaw: outcome.raw }),
    ...(outcome.model ? { extractionModel: outcome.model } : {}),
    ...(outcome.error ? { extractionError: outcome.error } : {}),
  };
  const ended = await SourceDocumentModel.updateOne(thisReading(doc), {
    $set: set,
    $unset: { extractionBaseline: 1, ...(outcome.error ? {} : { extractionError: 1 }) },
  });
  return ended.matchedCount === 1;
}

/**
 * Reads the file and creates one pack per pack found, each awaiting review.
 * Never throws: any failure is recorded on the document for staff to see,
 * because this may run after the HTTP response has been sent.
 */
export async function completeExtraction(
  doc: SourceDocumentDoc,
  adapter: ExtractionAdapter,
  storage: StorageAdapter,
  actor: Actor,
  scanner: MalwareScanner | undefined,
  options: { saveRetryDelaysMs?: readonly number[] } = {},
): Promise<void> {
  const retryDelays = options.saveRetryDelaysMs ?? SAVE_RETRY_DELAYS_MS;
  let packsCreated = 0;
  let failure: string | null = null;
  let failureMessage: string | null = null;
  let ended = false;
  try {
    const file = await storage.get(doc.fileKey);
    await requireCleanScan(doc, file, scanner); // before anything leaves this server
    const { result, raw } = await extractWithRetry(adapter, doc, file);
    // What the page images show for each row's price cells: local geometry, no model, no network.
    const layouts = result ? await detectPageLayouts(file, doc.mimeType) : null;
    // Reading takes minutes. The verdict must be current again, rescanning if it has gone
    // stale; an infection or a failed rescan discards the answer.
    let clearance = await requireCleanScan(doc, file, scanner);

    // The drafts and the end of the reading are saved as one unit, and only if that verdict
    // still stands and the sheet has not changed, both judged inside it.
    const save = async () => {
      const stale = await draftsToRetire(doc);
      const answer = { raw, model: adapter.model };
      if (!result) {
        await finishReading(doc, { ...answer, error: EXTRACTION_FAILED_MESSAGE });
        return 0;
      }
      // Loaded here, under the hotel-links lock and again on every attempt: a list read
      // earlier could still name a hotel that has been merged away since.
      const hotels = await HotelIndex.load();
      // Earlier unpublished readings of this file are retired, not deleted.
      for (const old of stale) {
        const pack = await claimPack({
          packId: old._id,
          statuses: UNPUBLISHED,
          revision: revisionOf(old),
          refused: () => new HttpError(409, 'pack_changed', 'A draft changed.'),
        });
        assertTransition(
          RATE_PACKAGE_TRANSITIONS,
          pack.status as 'draft' | 'needs_review',
          'rejected',
        );
        pack.status = 'rejected';
        await pack.save();
      }
      const created: mongoose.Types.ObjectId[] = [];
      for (const extracted of result.packs) {
        created.push(await ingestPack(doc, extracted, hotels, result.packs, layouts));
      }
      // A pack is first judged before the packs after it exist. Judge the earlier ones again now
      // that every pack of the file is stored, so each sees the same hotel's price in the others
      // (a price carried from one pack to another shows in both).
      for (const packId of created.slice(0, -1)) {
        const earlier = await RatePackageModel.findById(packId);
        if (earlier) await revalidate(earlier);
      }
      await finishReading(doc, answer);
      await syncDocumentStatus(doc._id);
      return result.packs.length;
    };
    for (let retry = 0; ; retry++) {
      try {
        // The rows it creates point at hotels, so a hotel merge must not run beside it.
        packsCreated = await withClearedSource(clearance, save, {
          supplierId: doc.supplierId,
          linksHotels: true,
        });
        break;
      } catch (error) {
        const delay = retryDelays[retry];
        // A busy refusal saved nothing, so the whole save can safely be tried again.
        if (!isRateBusy(error) || delay === undefined) throw error;
        await sleep(delay);
        // Checked afresh: time has passed. `save` also rechecks that the answer still applies.
        clearance = await requireCleanScan(doc, file, scanner);
      }
    }
    ended = true;
    if (!result) failure = 'invalid_answer';
  } catch (error) {
    // The reason is kept out of the message: it can name hosts or keys.
    if (error instanceof OutdatedReading) {
      failure = 'reading_outdated';
      failureMessage = READING_OUTDATED_MESSAGE;
    } else if (error instanceof HttpError && error.code === 'infected_document') {
      failure = 'scan_infected';
      failureMessage = SCAN_INFECTED_MESSAGE;
    } else if (error instanceof HttpError && error.code === 'scan_not_current') {
      failure = 'scan_not_current';
      failureMessage = SCAN_UNAVAILABLE_MESSAGE;
    } else if (isRateBusy(error)) {
      failure = 'rate_busy';
      failureMessage = READING_NOT_SAVED_MESSAGE;
    } else if (error instanceof ScanGateError) {
      failure = error.code;
      failureMessage = error.userMessage;
    } else if (error instanceof ExtractionProviderError) {
      failure = error.code;
      if (error.code === 'file_too_large') failureMessage = FILE_TOO_LARGE_MESSAGE;
    } else {
      failure = error instanceof Error ? error.name : 'unknown';
    }
  }

  // This often runs with nobody waiting for it, so an error here must not escape: an
  // unhandled one stops the process. Each step is tried even if the other one fails.
  const notRecorded = (error: unknown) => {
    log.error('a rate-sheet reading could not be recorded', {
      documentId: doc.id as string,
      error: errorName(error),
    });
    reportError(error, { area: 'rate-sheet-reading' });
  };

  if (!ended) {
    try {
      // Nothing else was saved. The document is only touched if this reading is still its own.
      const recorded = await finishReading(doc, {
        error: failureMessage ?? EXTRACTION_FAILED_MESSAGE,
      });
      // A sheet that was published meanwhile should say so.
      if (recorded && failure === 'reading_outdated') await syncDocumentStatus(doc._id);
    } catch (error) {
      // A sheet left "reading" is marked failed later (recoverStaleExtractions).
      notRecorded(error);
    }
  }

  try {
    await recordAudit({
      actor,
      action: failure ? 'sourceDocument.extract_failed' : 'sourceDocument.extract',
      entityType: 'sourceDocument',
      entityId: doc.id as string,
      after: { model: adapter.model, packsCreated, ...(failure ? { failure } : {}) },
      ip: actor.ip,
    });
  } catch (error) {
    notRecorded(error);
  }
}

/**
 * Extraction runs inside the API process. If the process stops mid-way (a
 * restart or deploy), the document would stay "extracting" for ever and the
 * staff page would keep showing "reading". Once a reading is older than
 * EXTRACTION_STALE_MS it is marked failed exactly as a failed reading is, so
 * staff see "Extraction failed — enter manually or retry" and can retry.
 * Run at start-up and every minute (server.ts). Returns how many it marked.
 */
export async function recoverStaleExtractions(
  actor: Actor,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - EXTRACTION_STALE_MS);
  const stuck = await SourceDocumentModel.find({
    extractionStatus: 'extracting',
    $or: [{ extractionStartedAt: { $lt: cutoff } }, { extractionStartedAt: { $exists: false } }],
  })
    .select('_id extractionStartedAt')
    .limit(100)
    .lean();
  let marked = 0;
  for (const doc of stuck) {
    // Only if it is still the same stuck reading: a reading that has just
    // finished, or a fresh retry, is left alone.
    const result = await SourceDocumentModel.updateOne(
      {
        _id: doc._id,
        extractionStatus: 'extracting',
        extractionStartedAt: doc.extractionStartedAt ?? { $exists: false },
      },
      { $set: { extractionStatus: 'needs_review', extractionError: EXTRACTION_FAILED_MESSAGE } },
    );
    if (result.modifiedCount !== 1) continue;
    marked += 1;
    await recordAudit({
      actor,
      action: 'sourceDocument.extract_failed',
      entityType: 'sourceDocument',
      entityId: String(doc._id),
      after: { failure: 'interrupted' },
    });
  }
  return marked;
}
