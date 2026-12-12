/**
 * Provider-independent OCR contract (same shape as the storage and malware
 * scanning adapters). Callers depend on this file only, so the engine can be
 * swapped (Tesseract, PaddleOCR sidecar, ...) without touching the pipeline.
 *
 * OCR output is *unreviewed evidence text*. It must never be turned into
 * rates or published without staff review (CLAUDE.md hard rule 5).
 */

export interface OcrBoundingBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrLine {
  text: string;
  /** 0 to 1. */
  confidence: number;
  bbox: OcrBoundingBox;
}

export interface OcrResult {
  /** Full recognised text, lines joined with "\n". */
  text: string;
  /** Mean line confidence, 0 to 1. 0 when nothing was recognised. */
  confidence: number;
  lines: OcrLine[];
  languages: string[];
  provider: string;
}

export interface OcrOptions {
  /** Tesseract-style codes, e.g. ["eng", "urd"]. Defaults to the provider's own. */
  languages?: string[];
  /** Hard time limit for this image. Defaults to the provider's own. */
  timeoutMs?: number;
}

export interface OcrProvider {
  readonly name: string;
  recognize(image: Buffer, options?: OcrOptions): Promise<OcrResult>;
  /** Releases engine resources. Safe to call more than once. */
  close(): Promise<void>;
}

/** The engine is missing, failed to start, or is not configured. */
export class OcrUnavailableError extends Error {
  constructor(readonly code: string) {
    super(`OCR is unavailable (${code}).`);
    this.name = 'OcrUnavailableError';
  }
}

export class OcrTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`OCR exceeded its time limit of ${timeoutMs} ms.`);
    this.name = 'OcrTimeoutError';
  }
}

/** The image is unreadable, too large, or otherwise not safe to process. */
export class OcrInputError extends Error {
  constructor(reason: string) {
    super(`OCR input rejected: ${reason}.`);
    this.name = 'OcrInputError';
  }
}

/** Explicit fail-closed adapter used when no OCR engine is configured. */
export class UnavailableOcrProvider implements OcrProvider {
  readonly name = 'unavailable';

  async recognize(): Promise<OcrResult> {
    throw new OcrUnavailableError('ocr_not_configured');
  }

  async close(): Promise<void> {}
}
