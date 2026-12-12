import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { OcrResult } from '../../adapters/ocr/ocr.js';
import type { DocumentEvidenceInput } from './document-evidence.service.js';
import type { DocumentParserLimits } from './document-parser-limits.js';

/** Lines Tesseract is less sure about. Staff are told how many there are. */
export const OCR_LOW_CONFIDENCE = 0.75;

/** Long side, in pixels, a PDF page is rendered to before OCR (about 240 dpi for A4). */
export const OCR_RENDER_LONG_SIDE = 2_000;

/** A single recognised line is never allowed to dominate an evidence record. */
const MAX_LINE_TEXT_CHARS = 2_000;

/**
 * Renders one PDF page to a PNG so it can be OCR'd. The size is capped by the
 * same image limits the upload path enforces, so a hostile page size cannot
 * allocate an unbounded canvas.
 */
export async function renderPdfPageToPng(
  document: PDFDocumentProxy,
  page: PDFPageProxy,
  limits: DocumentParserLimits,
): Promise<Buffer> {
  const base = page.getViewport({ scale: 1 });
  const longSide = Math.max(base.width, base.height);
  if (!(longSide > 0) || !Number.isFinite(longSide)) throw new RangeError('page size');

  let scale = OCR_RENDER_LONG_SIDE / longSide;
  scale = Math.min(scale, limits.maxImageSide / longSide);
  const pixelsAtScale = base.width * base.height * scale * scale;
  if (pixelsAtScale > limits.maxImagePixels) {
    scale *= Math.sqrt(limits.maxImagePixels / pixelsAtScale);
  }
  const viewport = page.getViewport({ scale });
  const width = Math.max(1, Math.floor(viewport.width));
  const height = Math.max(1, Math.floor(viewport.height));

  // pdfjs supplies a canvas factory backed by @napi-rs/canvas on Node.
  const factory = (
    document as unknown as {
      canvasFactory: {
        create(
          w: number,
          h: number,
        ): {
          canvas: { toBuffer(mime: 'image/png'): Buffer };
          context: unknown;
        };
        destroy(target: unknown): void;
      };
    }
  ).canvasFactory;
  const target = factory.create(width, height);
  try {
    await page.render({
      canvasContext: target.context,
      viewport,
      canvas: target.canvas,
    } as unknown as Parameters<PDFPageProxy['render']>[0]).promise;
    return target.canvas.toBuffer('image/png');
  } finally {
    factory.destroy(target);
  }
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

function jsonSize(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

export interface OcrEvidenceSummary {
  evidence: DocumentEvidenceInput[];
  lineCount: number;
  lowConfidenceLines: number;
}

/**
 * Turns an OCR result for one page into immutable, bounded evidence records.
 * The text is *unreviewed*: staff compare it to the original before using it.
 */
export function ocrResultToEvidence(
  result: OcrResult,
  page: number,
  maxChunkBytes: number,
): OcrEvidenceSummary {
  const lines = result.lines.map((line) => ({
    text:
      line.text.length > MAX_LINE_TEXT_CHARS ? line.text.slice(0, MAX_LINE_TEXT_CHARS) : line.text,
    confidence: round3(line.confidence),
    bbox: {
      x0: Math.round(line.bbox.x0),
      y0: Math.round(line.bbox.y0),
      x1: Math.round(line.bbox.x1),
      y1: Math.round(line.bbox.y1),
    },
  }));
  const lowConfidenceLines = lines.filter((line) => line.confidence < OCR_LOW_CONFIDENCE).length;
  const metadata = {
    parser: result.provider,
    ocrPerformed: true,
    languages: result.languages,
    pageConfidence: round3(result.confidence),
    lineCount: lines.length,
    lowConfidenceLines,
  };

  const evidence: DocumentEvidenceInput[] = [];
  let chunk: typeof lines = [];
  let segment = 0;
  const flush = () => {
    if (chunk.length === 0) return;
    segment += 1;
    evidence.push({
      kind: 'ocr_text',
      location: { page, segment },
      content: { lines: chunk },
      metadata,
    });
    chunk = [];
  };
  for (const line of lines) {
    if (chunk.length > 0 && jsonSize({ lines: [...chunk, line] }) > maxChunkBytes) flush();
    chunk.push(line);
  }
  flush();
  return { evidence, lineCount: lines.length, lowConfidenceLines };
}
