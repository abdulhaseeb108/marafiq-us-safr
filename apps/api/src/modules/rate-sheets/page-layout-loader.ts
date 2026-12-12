import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
import { DEFAULT_DOCUMENT_PARSER_LIMITS } from '../document-intelligence/document-parser-limits.js';
import { renderPdfPageToPng } from '../document-intelligence/document-ocr.js';
import { analyzePageLayout, type PageLayout } from './page-layout.js';

/** Most pages looked at. A rate sheet is a handful of pages; this only bounds a hostile file. */
const MAX_LAYOUT_PAGES = 25;
/** Widest image a page is measured on. The same cap is applied when a row is shown again. */
const MAX_PAGE_WIDTH = 2400;

async function sized(png: Buffer): Promise<Buffer> {
  return sharp(png).resize({ width: MAX_PAGE_WIDTH, withoutEnlargement: true }).png().toBuffer();
}

async function toGray(png: Buffer) {
  const { data, info } = await sharp(png).grayscale().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
}

/**
 * Draws pages of a rate sheet as PNG images, exactly as the layout check measured them (same
 * renderer, same size cap), and hands each to `visit` (1-based page). `only` limits it to one
 * page. Local only: no network, no model.
 */
async function eachPageImage(
  file: Buffer,
  mimeType: string,
  visit: (page: number, png: Buffer) => Promise<void>,
  only?: number,
): Promise<void> {
  if (mimeType === 'application/pdf') {
    const loadingTask = getDocument({
      data: new Uint8Array(file),
      useSystemFonts: false,
      disableFontFace: true,
      enableXfa: false,
      stopAtErrors: true,
    });
    const document = await loadingTask.promise;
    try {
      const pages = Math.min(document.numPages, MAX_LAYOUT_PAGES);
      for (let number = only ?? 1; number <= (only ?? pages); number += 1) {
        if (number < 1 || number > pages) return;
        const page = await document.getPage(number);
        await visit(
          number,
          await sized(await renderPdfPageToPng(document, page, DEFAULT_DOCUMENT_PARSER_LIMITS)),
        );
      }
    } finally {
      await loadingTask.destroy();
    }
  } else if (mimeType.startsWith('image/')) {
    if (only === undefined || only === 1) await visit(1, await sized(file));
  }
}

/**
 * Looks at the page images of a rate sheet and reports, per page (1-based), where each table row's
 * price cells are separate or merged (page-layout.ts).
 *
 * It is evidence, never a requirement: a file that cannot be drawn, or a page whose layout is not
 * recognised, simply has no entry. The caller treats a missing page as "not checked".
 */
export async function detectPageLayouts(
  file: Buffer,
  mimeType: string,
): Promise<Map<number, PageLayout>> {
  const layouts = new Map<number, PageLayout>();
  try {
    await eachPageImage(file, mimeType, async (number, png) => {
      const layout = analyzePageLayout(await toGray(png));
      if (layout) layouts.set(number, layout);
    });
  } catch {
    // Evidence only: a file that cannot be drawn is simply not checked.
  }
  return layouts;
}

/** One page as the layout check saw it, or null when it cannot be drawn. */
export async function renderSourcePage(
  file: Buffer,
  mimeType: string,
  pageNumber: number,
): Promise<{ png: Buffer; width: number; height: number } | null> {
  let found: Buffer | null = null;
  try {
    await eachPageImage(
      file,
      mimeType,
      async (_number, png) => {
        found = png;
      },
      pageNumber,
    );
  } catch {
    return null;
  }
  if (!found) return null;
  const meta = await sharp(found as Buffer).metadata();
  return { png: found, width: meta.width ?? 0, height: meta.height ?? 0 };
}
