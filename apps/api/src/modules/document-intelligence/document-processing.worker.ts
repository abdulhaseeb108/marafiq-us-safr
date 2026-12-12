import { randomUUID } from 'node:crypto';
import type { OcrProvider } from '../../adapters/ocr/ocr.js';
import type { StorageAdapter } from '../../adapters/storage/storage.js';
import {
  UnavailableMalwareScanner,
  type MalwareScanner,
} from '../../adapters/malware-scanning/scanner.js';
import { authoritativeScanner } from '../source-documents/scan-gate.js';
import { SourceDocumentModel } from '../rate-sheets/rate-sheet.model.js';
import {
  failClaimedDocumentJob,
  claimNextDocumentJob,
  processClaimedDocumentJob,
  recoverExpiredDocumentJobs,
} from './document-processing.queue.js';
import type { DocumentParserLimits } from './document-parser-limits.js';
import { persistDocumentEvidence } from './document-evidence.service.js';
import { parseSupplierDocument } from './document-parsers.js';
import { errorName, log } from '../../lib/logger.js';

const LEASE_DURATION_MS = 120_000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const SCAN_TIMEOUT_MS = 30_000;
/** Added around the scan time limit for the gate's own database steps. */
const SCAN_GATE_MARGIN_MS = 5_000;
const RETRY_DELAY_MS = 5_000;
const POLL_INTERVAL_MS = 1_000;

/**
 * How long production keeps a job waiting for an unreachable scanner (ClamAV can need a
 * few minutes to fetch its signatures after a restart) before the job gives up.
 */
export const SCAN_UNAVAILABLE_WINDOW_MS = 30 * 60_000;
const SCAN_UNAVAILABLE_RETRY_MS = 15_000;

export interface DocumentProcessingWorkerTiming {
  leaseDurationMs: number;
  heartbeatIntervalMs: number;
  scanTimeoutMs: number;
  retryDelayMs: number;
  pollIntervalMs: number;
  /** 0 (the default here) turns the wait off; server.ts passes SCAN_UNAVAILABLE_WINDOW_MS. */
  scanUnavailableWindowMs: number;
  scanUnavailableRetryDelayMs: number;
}

export interface DocumentProcessingWorkerOptions {
  storage: StorageAdapter;
  limits: DocumentParserLimits;
  scanner?: MalwareScanner;
  /** Reads scanned pages and images. Without one they are kept unread, as before. */
  ocr?: OcrProvider;
  ocrMaxPages?: number;
  workerId?: string;
  timing?: Partial<DocumentProcessingWorkerTiming>;
}

export interface DocumentProcessingWorker {
  stop(): Promise<void>;
}

async function processOne(
  job: Awaited<ReturnType<typeof claimNextDocumentJob>> & {},
  options: DocumentProcessingWorkerOptions,
  scanner: MalwareScanner,
  timing: DocumentProcessingWorkerTiming,
): Promise<void> {
  // Either path's uploads: a job exists only where one of them queued it.
  const document = await SourceDocumentModel.findById(job.sourceDocumentId).select(
    '_id fileKey fileName mimeType',
  );
  if (!document) {
    await failClaimedDocumentJob(
      job._id,
      job.lease?.token ?? '',
      {
        stage: 'scan',
        code: 'source_document_missing',
        message: 'The source document record is missing.',
      },
      { retryDelayMs: timing.retryDelayMs },
    );
    return;
  }

  const data = await options.storage.get(document.fileKey);
  await processClaimedDocumentJob(
    job._id,
    job.lease?.token ?? '',
    // The document's one verdict, shared with AI reading; not a scan of this job's own.
    authoritativeScanner(document._id, scanner, timing.scanTimeoutMs),
    { data, fileName: document.fileName, mimeType: document.mimeType },
    {
      scanTimeoutMs: timing.scanTimeoutMs + SCAN_GATE_MARGIN_MS,
      leaseDurationMs: timing.leaseDurationMs,
      heartbeatIntervalMs: timing.heartbeatIntervalMs,
      retryDelayMs: timing.retryDelayMs,
      scanUnavailableWindowMs: timing.scanUnavailableWindowMs,
      scanUnavailableRetryDelayMs: timing.scanUnavailableRetryDelayMs,
    },
    async (context) => {
      const parsed = await parseSupplierDocument(data, document.mimeType, options.limits, {
        ocr: options.ocr,
        ocrMaxPages: options.ocrMaxPages,
        // Stops OCR page by page once this job has lost its lease.
        assertActive: () => context.assertActive(),
      });
      context.assertActive();
      for (const evidence of parsed.evidence) {
        await persistDocumentEvidence(context, document.id, evidence);
      }
      return { status: parsed.status, value: undefined, warnings: parsed.warnings };
    },
  );
}

/** Runs a single durable queue consumer; all parser calls pass through the scan gate. */
export function startDocumentProcessingWorker(
  options: DocumentProcessingWorkerOptions,
): DocumentProcessingWorker {
  const workerId = options.workerId ?? `document-worker:${randomUUID()}`;
  const scanner = options.scanner ?? new UnavailableMalwareScanner();
  const timing: DocumentProcessingWorkerTiming = {
    leaseDurationMs: LEASE_DURATION_MS,
    heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    scanTimeoutMs: SCAN_TIMEOUT_MS,
    retryDelayMs: RETRY_DELAY_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
    scanUnavailableWindowMs: 0,
    scanUnavailableRetryDelayMs: SCAN_UNAVAILABLE_RETRY_MS,
    ...options.timing,
  };
  for (const [name, value] of Object.entries(timing)) {
    const minimum = name === 'retryDelayMs' || name === 'scanUnavailableWindowMs' ? 0 : 1;
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new RangeError(`${name} must be a positive safe integer.`);
    }
  }
  if (timing.heartbeatIntervalMs >= timing.leaseDurationMs) {
    throw new RangeError('heartbeatIntervalMs must be shorter than leaseDurationMs.');
  }
  let stopping = false;
  let wakeDelay: (() => void) | undefined;

  const wait = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        wakeDelay = undefined;
        resolve();
      }, timing.pollIntervalMs);
      wakeDelay = () => {
        clearTimeout(timer);
        wakeDelay = undefined;
        resolve();
      };
    });

  const loop = async () => {
    while (!stopping) {
      try {
        await recoverExpiredDocumentJobs({
          batchSize: 100,
          retryDelayMs: timing.retryDelayMs,
        });
        const job = await claimNextDocumentJob(workerId, {
          leaseDurationMs: timing.leaseDurationMs,
        });
        if (job) {
          try {
            await processOne(job, options, scanner, timing);
          } catch (error) {
            if (error instanceof Error && error.name === 'JobLeaseLostError') continue;
            log.error('Document processing attempt failed', { error: errorName(error) });
          }
          continue;
        }
      } catch (error) {
        log.error('Document processing worker iteration failed', { error: errorName(error) });
      }
      if (!stopping) await wait();
    }
  };

  const running = loop();
  return {
    async stop() {
      stopping = true;
      wakeDelay?.();
      await running;
    },
  };
}
