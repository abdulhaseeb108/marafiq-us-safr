import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  OcrInputError,
  OcrTimeoutError,
  type OcrLine,
  type OcrProvider,
  type OcrResult,
} from '../../adapters/ocr/ocr.js';
import { TesseractOcr } from '../../adapters/ocr/tesseract.js';
import { ocrResultToEvidence } from './document-ocr.js';
import { parseSupplierDocument } from './document-parsers.js';

// --- fixtures ---------------------------------------------------------------

interface PageSpec {
  text?: string;
  image?: Buffer; // a JPEG that fills the page (a "scan")
}

/** Builds a real multi-page PDF; a page with only an image has no digital text. */
function buildPdf(pages: PageSpec[]): Buffer {
  const objects: Buffer[] = [];
  const reserve = () => objects.push(Buffer.alloc(0));
  const catalog = reserve();
  const pagesRoot = reserve();
  const font = reserve();
  const kids: number[] = [];
  const text = (value: string) => Buffer.from(value, 'latin1');
  for (const spec of pages) {
    const page = reserve();
    const content = reserve();
    const image = spec.image ? reserve() : 0;
    kids.push(page);
    const stream =
      (spec.text ? `BT /F1 12 Tf 72 150 Td (${spec.text}) Tj ET\n` : '') +
      (spec.image ? 'q 595 0 0 192 0 0 cm /Im0 Do Q' : '');
    objects[content - 1] = text(
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    );
    objects[page - 1] = text(
      `<< /Type /Page /Parent ${pagesRoot} 0 R /MediaBox [0 0 595 192] /Resources << /Font << /F1 ${font} 0 R >>` +
        `${image ? ` /XObject << /Im0 ${image} 0 R >>` : ''} >> /Contents ${content} 0 R >>`,
    );
    if (spec.image) {
      objects[image - 1] = Buffer.concat([
        text(
          `<< /Type /XObject /Subtype /Image /Width 1240 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${spec.image.length} >>\nstream\n`,
        ),
        spec.image,
        text('\nendstream'),
      ]);
    }
  }
  objects[catalog - 1] = text(`<< /Type /Catalog /Pages ${pagesRoot} 0 R >>`);
  objects[pagesRoot - 1] = text(
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`,
  );
  objects[font - 1] = text('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  const parts: Buffer[] = [text('%PDF-1.4\n')];
  const offsets: number[] = [];
  let position = parts[0]?.length ?? 0;
  objects.forEach((object, index) => {
    offsets.push(position);
    const wrapped = Buffer.concat([text(`${index + 1} 0 obj\n`), object, text('\nendobj\n')]);
    parts.push(wrapped);
    position += wrapped.length;
  });
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(
    text(
      `${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${position}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}

async function scanJpeg(lines: string[]): Promise<Buffer> {
  const rows = lines
    .map(
      (line, index) =>
        `<text x="30" y="${90 + index * 100}" font-size="48" font-family="Arial, Helvetica, DejaVu Sans, sans-serif">${line}</text>`,
    )
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="400"><rect width="100%" height="100%" fill="white"/>${rows}</svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

const line = (text: string, confidence = 0.95): OcrLine => ({
  text,
  confidence,
  bbox: { x0: 1, y0: 2, x1: 30, y1: 12 },
});

function result(...lines: OcrLine[]): OcrResult {
  const confidence = lines.length ? lines.reduce((s, l) => s + l.confidence, 0) / lines.length : 0;
  return {
    text: lines.map((l) => l.text).join('\n'),
    confidence,
    lines,
    languages: ['eng'],
    provider: 'fake',
  };
}

function fakeOcr(
  respond: (image: Buffer, call: number) => OcrResult | Promise<OcrResult>,
): OcrProvider & { recognize: ReturnType<typeof vi.fn> } {
  let calls = 0;
  return {
    name: 'fake',
    recognize: vi.fn(async (image: Buffer) => respond(image, (calls += 1))),
    close: async () => {},
  };
}

// A real JPEG so the (real) page renderer has a valid image to draw.
const SCAN = await scanJpeg([
  'Madinah Hotel Double Room SAR 480 per night',
  'Visa 10 nights : 3,950',
]);
const scanned = (count = 1): PageSpec[] => Array.from({ length: count }, () => ({ image: SCAN }));

// --- tests --------------------------------------------------------------

describe('PDF OCR', () => {
  it('reads scanned pages into unreviewed ocr_text evidence and leaves digital pages alone', async () => {
    const ocr = fakeOcr(() => result(line('Visa SAR 3,400'), line('Hotel SAR 1,250')));
    const parsed = await parseSupplierDocument(
      buildPdf([{ text: 'Digital page' }, ...scanned(2)]),
      'application/pdf',
      {},
      { ocr },
    );
    expect(parsed.status).toBe('processed');
    expect(parsed.evidence.map((e) => [e.kind, e.location])).toEqual([
      ['pdf_text', { page: 1, segment: 1 }],
      ['ocr_text', { page: 2, segment: 1 }],
      ['ocr_text', { page: 3, segment: 1 }],
    ]);
    const ocrEvidence = parsed.evidence[1];
    expect(ocrEvidence?.content).toEqual({
      lines: [
        { text: 'Visa SAR 3,400', confidence: 0.95, bbox: { x0: 1, y0: 2, x1: 30, y1: 12 } },
        { text: 'Hotel SAR 1,250', confidence: 0.95, bbox: { x0: 1, y0: 2, x1: 30, y1: 12 } },
      ],
    });
    expect(ocrEvidence?.metadata).toMatchObject({
      parser: 'fake',
      ocrPerformed: true,
      lineCount: 2,
      lowConfidenceLines: 0,
    });
    expect(parsed.warnings).toEqual([
      expect.stringMatching(/^2 page\(s\) were read with OCR; the text is unreviewed/),
    ]);
    expect(ocr.recognize).toHaveBeenCalledTimes(2); // not for the digital page
  });

  it('hands the engine a real PNG of the page at OCR resolution', async () => {
    const ocr = fakeOcr(() => result(line('x')));
    await parseSupplierDocument(buildPdf(scanned(1)), 'application/pdf', {}, { ocr });
    const sent = ocr.recognize.mock.calls[0]?.[0] as Buffer;
    const meta = await sharp(sent).metadata();
    expect(meta.format).toBe('png');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(2000); // 595pt long side, scaled up
  });

  it('never calls OCR, and behaves exactly as before, when no provider is given', async () => {
    const parsed = await parseSupplierDocument(buildPdf(scanned(1)), 'application/pdf');
    expect(parsed.status).toBe('unmapped');
    expect(parsed.evidence).toEqual([
      expect.objectContaining({
        kind: 'image_reference',
        content: { type: 'page_without_digital_text', ocrPerformed: false },
      }),
    ]);
    expect(parsed.warnings).toEqual([
      '1 page(s) have no extractable digital text; OCR was not performed.',
    ]);
  });

  it('stops at the per-document OCR page limit and says so', async () => {
    const ocr = fakeOcr(() => result(line('ok')));
    const parsed = await parseSupplierDocument(
      buildPdf(scanned(3)),
      'application/pdf',
      {},
      { ocr, ocrMaxPages: 1 },
    );
    expect(ocr.recognize).toHaveBeenCalledTimes(1);
    expect(parsed.status).toBe('partial');
    expect(parsed.evidence.map((e) => e.kind)).toEqual([
      'ocr_text',
      'image_reference',
      'image_reference',
    ]);
    expect(parsed.warnings).toContain(
      '2 page(s) were not read because OCR is limited to 1 pages per document.',
    );
  });

  it('keeps a page where OCR found no text as a reference, marked as attempted', async () => {
    const parsed = await parseSupplierDocument(
      buildPdf(scanned(1)),
      'application/pdf',
      {},
      { ocr: fakeOcr(() => result()) },
    );
    expect(parsed.status).toBe('unmapped');
    expect(parsed.evidence[0]).toMatchObject({
      kind: 'image_reference',
      content: { type: 'page_without_digital_text', ocrPerformed: true },
    });
    expect(parsed.warnings).toEqual(['1 page(s) had no text that OCR could recognise.']);
  });

  it('skips a page the engine rejects as unreadable and carries on with the rest', async () => {
    const ocr = fakeOcr((_image, call) => {
      if (call === 1) throw new OcrInputError('the image could not be decoded');
      return result(line('page two'));
    });
    const parsed = await parseSupplierDocument(
      buildPdf(scanned(2)),
      'application/pdf',
      {},
      { ocr },
    );
    expect(parsed.status).toBe('partial');
    expect(parsed.evidence.map((e) => [e.kind, e.location.page])).toEqual([
      ['image_reference', 1],
      ['ocr_text', 2],
    ]);
    expect(parsed.warnings).toContain('1 page(s) could not be read by OCR.');
  });

  it('lets a timeout through as itself, so the job fails and retries instead of looking malformed', async () => {
    const ocr = fakeOcr(() => {
      throw new OcrTimeoutError(60_000);
    });
    await expect(
      parseSupplierDocument(buildPdf(scanned(1)), 'application/pdf', {}, { ocr }),
    ).rejects.toBeInstanceOf(OcrTimeoutError);
  });

  it('stops between pages when the job lease is lost, and propagates that error unchanged', async () => {
    class LeaseLost extends Error {}
    let checks = 0;
    const ocr = fakeOcr(() => result(line('ok')));
    await expect(
      parseSupplierDocument(
        buildPdf(scanned(3)),
        'application/pdf',
        {},
        {
          ocr,
          assertActive: () => {
            checks += 1;
            if (checks > 2) throw new LeaseLost();
          },
        },
      ),
    ).rejects.toBeInstanceOf(LeaseLost);
    expect(ocr.recognize.mock.calls.length).toBeLessThan(3);
  });

  it('reports low-confidence lines in the metadata and the warnings', async () => {
    const ocr = fakeOcr(() =>
      result(line('clear', 0.95), line('smudged', 0.4), line('faint', 0.6)),
    );
    const parsed = await parseSupplierDocument(
      buildPdf(scanned(1)),
      'application/pdf',
      {},
      { ocr },
    );
    expect(parsed.evidence[0]?.metadata).toMatchObject({ lowConfidenceLines: 2, lineCount: 3 });
    expect(parsed.warnings).toContain('2 OCR line(s) had low confidence; check them closely.');
  });
});

describe('a scanned page that also carries a little digital text', () => {
  // A footer, stamp or page number added to a scan must not hide the scan itself.
  const stamped = () => buildPdf([{ text: 'Page 1', image: SCAN }]);

  it('keeps the digital text and also reads the scan with OCR', async () => {
    const ocr = fakeOcr(() => result(line('Hotel SAR 1,250')));
    const parsed = await parseSupplierDocument(stamped(), 'application/pdf', {}, { ocr });
    expect(parsed.evidence.map((e) => [e.kind, e.location])).toEqual([
      ['pdf_text', { page: 1, segment: 1 }],
      ['ocr_text', { page: 1, segment: 1 }],
    ]);
    expect(ocr.recognize).toHaveBeenCalledTimes(1);
    expect(parsed.status).toBe('processed');
    expect(parsed.warnings).toEqual([expect.stringMatching(/^1 page\(s\) were read with OCR/)]);
  });

  it('says the scan was not read when OCR is off, instead of reporting the page as done', async () => {
    const parsed = await parseSupplierDocument(stamped(), 'application/pdf');
    expect(parsed.status).toBe('partial');
    expect(parsed.evidence.map((e) => e.kind)).toEqual(['pdf_text', 'image_reference']);
    expect(parsed.evidence[1]?.content).toEqual({
      type: 'page_with_unread_image',
      ocrPerformed: false,
    });
    expect(parsed.warnings).toEqual([
      '1 page(s) have only a few characters of digital text beside an image; the image was not read.',
    ]);
  });

  it('says so too when OCR finds nothing in the image', async () => {
    const parsed = await parseSupplierDocument(
      stamped(),
      'application/pdf',
      {},
      { ocr: fakeOcr(() => result()) },
    );
    expect(parsed.status).toBe('partial');
    expect(parsed.evidence.map((e) => e.kind)).toEqual(['pdf_text', 'image_reference']);
    expect(parsed.evidence[1]?.content).toMatchObject({ ocrPerformed: true });
  });

  it('does not OCR a page with real text beside an image, or a short page with no image', async () => {
    const ocr = fakeOcr(() => result(line('x')));
    const parsed = await parseSupplierDocument(
      buildPdf([
        { text: 'Madinah hotel rates for the whole season, all room types', image: SCAN },
        { text: 'Page 2' },
      ]),
      'application/pdf',
      {},
      { ocr },
    );
    expect(ocr.recognize).not.toHaveBeenCalled();
    expect(parsed.status).toBe('processed');
    expect(parsed.evidence.map((e) => e.kind)).toEqual(['pdf_text', 'pdf_text']);
    expect(parsed.warnings).toEqual([]);
  });

  it('counts such pages toward the per-document OCR limit', async () => {
    const ocr = fakeOcr(() => result(line('ok')));
    const parsed = await parseSupplierDocument(
      buildPdf([
        { text: 'Page 1', image: SCAN },
        { text: 'Page 2', image: SCAN },
      ]),
      'application/pdf',
      {},
      { ocr, ocrMaxPages: 1 },
    );
    expect(ocr.recognize).toHaveBeenCalledTimes(1);
    expect(parsed.status).toBe('partial');
    expect(parsed.warnings).toContain(
      '1 page(s) have only a few characters of digital text beside an image; the image was not read.',
    );
  });
});

describe('image OCR', () => {
  const png = async () =>
    sharp({ create: { width: 300, height: 100, channels: 3, background: '#fff' } })
      .png()
      .toBuffer();

  it('adds ocr_text evidence next to the image reference', async () => {
    const parsed = await parseSupplierDocument(
      await png(),
      'image/png',
      {},
      { ocr: fakeOcr(() => result(line('Visa 3,400'))) },
    );
    expect(parsed.status).toBe('processed');
    expect(parsed.evidence.map((e) => e.kind)).toEqual(['image_reference', 'ocr_text']);
    expect(parsed.evidence[0]?.content).toMatchObject({
      width: 300,
      height: 100,
      ocrPerformed: true,
    });
    expect(parsed.warnings[0]).toMatch(/^The image was read with OCR; the text is unreviewed/);
  });

  it('stays unmapped when the engine cannot read the image, and when it finds no text', async () => {
    const unreadable = await parseSupplierDocument(
      await png(),
      'image/png',
      {},
      {
        ocr: fakeOcr(() => {
          throw new OcrInputError('the image could not be decoded');
        }),
      },
    );
    expect(unreadable.status).toBe('unmapped');
    expect(unreadable.evidence).toEqual([
      expect.objectContaining({
        kind: 'image_reference',
        content: expect.objectContaining({ ocrPerformed: false }),
      }),
    ]);
    expect(unreadable.warnings).toEqual([
      'The image was kept as a reference; OCR could not read it.',
    ]);

    const blank = await parseSupplierDocument(
      await png(),
      'image/png',
      {},
      { ocr: fakeOcr(() => result()) },
    );
    expect(blank.status).toBe('unmapped');
    expect(blank.warnings).toEqual(['The image was kept as a reference; OCR recognised no text.']);
  });

  it('lets a timeout through so the job retries', async () => {
    const ocr = fakeOcr(() => {
      throw new OcrTimeoutError(1);
    });
    await expect(
      parseSupplierDocument(await png(), 'image/png', {}, { ocr }),
    ).rejects.toBeInstanceOf(OcrTimeoutError);
  });
});

describe('ocrResultToEvidence', () => {
  it('splits long pages into bounded, ordered segments without losing a line', () => {
    const lines = Array.from({ length: 40 }, (_, i) => line(`row ${i} SAR ${1000 + i}`));
    const { evidence, lineCount } = ocrResultToEvidence(result(...lines), 7, 600);
    expect(lineCount).toBe(40);
    expect(evidence.length).toBeGreaterThan(1);
    evidence.forEach((item, index) => {
      expect(item.location).toEqual({ page: 7, segment: index + 1 });
      expect(Buffer.byteLength(JSON.stringify(item.content))).toBeLessThanOrEqual(600);
    });
    const texts = evidence.flatMap((item) =>
      (item.content as { lines: { text: string }[] }).lines.map((l) => l.text),
    );
    expect(texts).toEqual(lines.map((l) => l.text));
  });

  it('produces no evidence for an empty result', () => {
    expect(ocrResultToEvidence(result(), 1, 600).evidence).toEqual([]);
  });
});

describe('with the real Tesseract engine', () => {
  it('reads a scanned PDF page: prices and numbers survive', { timeout: 90_000 }, async () => {
    const ocr = new TesseractOcr();
    try {
      const parsed = await parseSupplierDocument(
        buildPdf(scanned(1)),
        'application/pdf',
        {},
        { ocr },
      );
      expect(parsed.status).toBe('processed');
      const text = parsed.evidence
        .flatMap((e) => (e.content as { lines: { text: string }[] }).lines.map((l) => l.text))
        .join('\n');
      expect(text).toContain('Madinah');
      expect(text).toContain('480');
      expect(text).toContain('3,950');
    } finally {
      await ocr.close();
    }
  });

  it('reads a photo-style image the same way', { timeout: 90_000 }, async () => {
    const ocr = new TesseractOcr();
    try {
      const parsed = await parseSupplierDocument(SCAN, 'image/jpeg', {}, { ocr });
      expect(parsed.status).toBe('processed');
      expect(JSON.stringify(parsed.evidence)).toContain('3,950');
    } finally {
      await ocr.close();
    }
  });
});
