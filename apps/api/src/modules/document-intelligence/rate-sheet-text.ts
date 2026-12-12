/**
 * Links supporting text (digital text and OCR) to a rate-sheet upload. The same source
 * document gets a document-processing job; the worker scans it through the shared gate and
 * stores unreviewed evidence. That evidence is for people to read: nothing here, and
 * nothing that reads rate sheets with AI, uses it to make or change a rate.
 *
 * Queueing must never break an upload. The document is created marked `pending`; the mark
 * becomes `queued` once the job exists, or `failed` if it could not be made. The server's
 * sweep queues anything left `pending` or `failed`.
 */
import { createHash } from 'node:crypto';
import type mongoose from 'mongoose';
import { errorName, log } from '../../lib/logger.js';
import { SourceDocumentModel } from '../rate-sheets/rate-sheet.model.js';
import { DocumentProcessingJobModel } from './document-processing.model.js';
import { enqueueDocumentJob } from './document-processing.queue.js';
import { DOCUMENT_PIPELINE_VERSION } from './pipeline-version.js';

export const TEXT_QUEUE_FAILED = 'ocr_queue_failed';
/** An upload still `pending` after this long was interrupted before it could be queued. */
const PENDING_GRACE_MS = 60_000;

export function processingIdempotencyKey(document: { id: string; sha256: string }): string {
  return createHash('sha256')
    .update(`${document.id}:${document.sha256}:${DOCUMENT_PIPELINE_VERSION}`, 'utf8')
    .digest('hex');
}

/** Queues text extraction for a rate sheet. Never throws. Returns whether it is queued. */
export async function queueRateSheetText(document: {
  _id: mongoose.Types.ObjectId;
  id: string;
  sha256: string;
}): Promise<boolean> {
  try {
    await enqueueDocumentJob({
      sourceDocumentId: document._id,
      idempotencyKey: processingIdempotencyKey(document),
      pipelineVersion: DOCUMENT_PIPELINE_VERSION,
    });
    await SourceDocumentModel.updateOne(
      { _id: document._id },
      {
        $set: { 'textQueue.state': 'queued', 'textQueue.at': new Date() },
        $unset: { 'textQueue.failureCode': 1 },
      },
    );
    return true;
  } catch (error) {
    // Names only: the error can mention hosts.
    log.error('rate sheet text extraction could not be queued', {
      documentId: document.id,
      error: errorName(error),
    });
    try {
      await SourceDocumentModel.updateOne(
        { _id: document._id },
        {
          $set: {
            'textQueue.state': 'failed',
            'textQueue.at': new Date(),
            'textQueue.failureCode': TEXT_QUEUE_FAILED,
          },
        },
      );
    } catch (recordError) {
      // It stays `pending`, which the sweep also picks up.
      log.error('the queue failure could not be recorded', {
        documentId: document.id,
        error: errorName(recordError),
      });
    }
    return false;
  }
}

/**
 * The sweep. Queues rate sheets whose job was never made, and wakes jobs that gave up for
 * want of a scanner once the shared gate has since recorded a clean verdict. Sheets
 * uploaded before this existed carry no mark and are left alone.
 */
export async function recoverRateSheetText(
  now: Date = new Date(),
  limit = 50,
): Promise<{ queued: number; woken: number }> {
  const waiting = await SourceDocumentModel.find({
    intakePipeline: 'rate-sheet',
    $or: [
      { 'textQueue.state': 'failed' },
      {
        'textQueue.state': 'pending',
        'textQueue.at': { $lte: new Date(now.getTime() - PENDING_GRACE_MS) },
      },
    ],
  })
    .select('_id sha256')
    .limit(limit);
  let queued = 0;
  for (const document of waiting) {
    if (await queueRateSheetText(document)) queued += 1;
  }

  const stalled = await DocumentProcessingJobModel.find({ status: 'scan_unavailable' })
    .select('_id sourceDocumentId')
    .limit(limit)
    .lean();
  let woken = 0;
  for (const job of stalled) {
    const scannedClean = await SourceDocumentModel.exists({
      _id: job.sourceDocumentId,
      intakePipeline: 'rate-sheet',
      malwareScanStatus: 'clean',
      // Not while the latest rescan failed: the job would only give up again.
      'malwareScan.token': null,
      'malwareScan.failureCode': null,
    });
    if (!scannedClean) continue;
    const reset = await DocumentProcessingJobModel.updateOne(
      { _id: job._id, status: 'scan_unavailable' },
      {
        $set: { status: 'queued', malwareScanStatus: 'pending', attempts: 0, nextAttemptAt: now },
        $unset: { lease: 1, activeRunId: 1, lastFailure: 1, finishedAt: 1 },
      },
    );
    woken += reset.modifiedCount;
  }
  return { queued, woken };
}
