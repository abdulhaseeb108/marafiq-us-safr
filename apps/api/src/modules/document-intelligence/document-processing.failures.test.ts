/**
 * Failures that a retry cannot fix (a locked, damaged, oversized or unsafe file) end at
 * once with a reason staff can act on. Everything else keeps its retry budget.
 * All documents are synthetic.
 */
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OcrProvider } from '../../adapters/ocr/ocr.js';
import { OcrUnavailableError } from '../../adapters/ocr/ocr.js';
import { MemoryStorage, sourceDocumentKey } from '../../adapters/storage/storage.js';
import { STAND_IN_VERSION, fakePdf } from '../../test/helpers.js';
import { SourceDocumentModel } from '../rate-sheets/rate-sheet.model.js';
import { DocumentEvidenceModel } from './document-evidence.model.js';
import { DEFAULT_DOCUMENT_PARSER_LIMITS } from './document-parser-limits.js';
import type { DocumentIntelligenceMimeType } from './document-formats.js';
import { DocumentProcessingJobModel } from './document-processing.model.js';
import { enqueueDocumentJob } from './document-processing.queue.js';
import {
  startDocumentProcessingWorker,
  type DocumentProcessingWorker,
} from './document-processing.worker.js';

/**
 * A PDF that asks for a password: a standard security handler whose stored password check
 * values cannot match the empty password.
 */
function lockedPdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
    `<< /Filter /Standard /V 1 /R 2 /P -4 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> >>`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 4 0 R /ID [<${'33'.repeat(16)}> <${'33'.repeat(16)}>] >>\n`;
  body += `startxref\n${start}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** A one-page PDF with no text and no image: it can only be read by OCR. */
function blankPagePdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

let worker: DocumentProcessingWorker | undefined;
afterEach(async () => {
  await worker?.stop();
  worker = undefined;
});

async function runToEnd(
  data: Buffer,
  mimeType: DocumentIntelligenceMimeType,
  options: { ocr?: OcrProvider; maxPdfPages?: number } = {},
) {
  const storage = new MemoryStorage();
  const supplierId = new mongoose.Types.ObjectId();
  const sha256 = createHash('sha256').update(data).digest('hex');
  const fileKey = sourceDocumentKey(String(supplierId), sha256, mimeType);
  await storage.put(fileKey, data);
  const document = await SourceDocumentModel.create({
    supplierId,
    intakePipeline: 'document-intelligence',
    fileKey,
    fileName: 'synthetic.pdf',
    mimeType,
    sizeBytes: data.length,
    sha256,
    receivedAt: new Date(),
    extractionStatus: 'uploaded',
  });
  const job = await enqueueDocumentJob({
    sourceDocumentId: document._id,
    idempotencyKey: sha256,
    pipelineVersion: 'test',
  });
  const scan = vi.fn(async () => ({ status: 'clean' as const }));
  worker = startDocumentProcessingWorker({
    storage,
    limits: {
      ...DEFAULT_DOCUMENT_PARSER_LIMITS,
      ...(options.maxPdfPages ? { maxPdfPages: options.maxPdfPages } : {}),
    },
    scanner: { scan, version: async () => STAND_IN_VERSION },
    ocr: options.ocr,
    timing: {
      leaseDurationMs: 20_000,
      heartbeatIntervalMs: 500,
      scanTimeoutMs: 2_000,
      retryDelayMs: 0,
      pollIntervalMs: 10,
    },
  });
  await vi.waitFor(
    async () => {
      const current = await DocumentProcessingJobModel.findById(job._id);
      expect(['failed', 'processed', 'partial', 'unmapped']).toContain(current?.status);
    },
    { timeout: 15_000, interval: 25 },
  );
  return { job: (await DocumentProcessingJobModel.findById(job._id))!, scan };
}

describe('failures a retry cannot fix', () => {
  it.each([
    ['a password-protected PDF', lockedPdf(), 'password_protected', /password/i],
    ['a damaged PDF', fakePdf('damaged'), 'malformed_document', /damaged or incomplete/i],
  ])('%s fails on the first attempt with its own reason', async (_label, data, code, message) => {
    const { job, scan } = await runToEnd(data, 'application/pdf');
    expect(job.status).toBe('failed');
    expect(job.attempts).toBe(1);
    expect(job.lastFailure).toMatchObject({ stage: 'parse', code });
    expect(job.lastFailure?.message).toMatch(message);
    expect(job.malwareScanStatus).toBe('clean'); // it was scanned before it was opened
    expect(scan).toHaveBeenCalledTimes(1);
    expect(await DocumentEvidenceModel.countDocuments()).toBe(0);
  });

  it('a file over a processing limit fails at once and says so', async () => {
    const twoPages = Buffer.from(
      blankPagePdf()
        .toString('latin1')
        .replace('/Kids [3 0 R] /Count 1', '/Kids [3 0 R 3 0 R] /Count 2'),
      'latin1',
    );
    const { job } = await runToEnd(twoPages, 'application/pdf', { maxPdfPages: 1 });
    expect(job).toMatchObject({ status: 'failed', attempts: 1 });
    expect(job.lastFailure?.code).toBe('processing_limit_exceeded');
  });

  it('the stored reason never repeats anything from inside the file', async () => {
    const { job } = await runToEnd(fakePdf('SECRET-CONTENT-1234'), 'application/pdf');
    expect(JSON.stringify(job.lastFailure)).not.toContain('SECRET-CONTENT-1234');
  });
});

describe('failures that may clear', () => {
  it('an unavailable OCR engine keeps the whole retry budget', async () => {
    const recognize = vi.fn(async () => {
      throw new OcrUnavailableError('ocr_engine_failed_to_start');
    });
    const { job } = await runToEnd(blankPagePdf(), 'application/pdf', {
      ocr: { name: 'stub', recognize, close: async () => undefined },
    });
    expect(job).toMatchObject({ status: 'failed', attempts: 3 });
    expect(job.lastFailure?.code).toBe('parse_failed');
    expect(recognize).toHaveBeenCalledTimes(3);
  });
});
