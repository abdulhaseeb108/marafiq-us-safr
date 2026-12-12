import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  OcrInputError,
  OcrTimeoutError,
  OcrUnavailableError,
  UnavailableOcrProvider,
} from './ocr.js';
import { preprocessForOcr } from './preprocess.js';
import { TesseractOcr, type OcrWorker, type OcrWorkerFactory } from './tesseract.js';

async function png(width: number, height: number, fill = '#ffffff'): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: fill } })
    .png()
    .toBuffer();
}

const line = (text: string, confidence: number) => ({
  text,
  confidence,
  bbox: { x0: 1, y0: 2, x1: 3, y1: 4 },
});
const blocks = (...lines: ReturnType<typeof line>[]) => [{ paragraphs: [{ lines }] }];

function fakeWorker(
  result: ReturnType<typeof blocks>,
  delayMs = 0,
): OcrWorker & {
  calls: number;
  terminated: boolean;
} {
  const worker = {
    calls: 0,
    terminated: false,
    async recognize() {
      worker.calls += 1;
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { data: { blocks: result } };
    },
    async terminate() {
      worker.terminated = true;
    },
  };
  return worker;
}

describe('preprocessForOcr', () => {
  it('rejects empty and undecodable input with OcrInputError, not a raw sharp error', async () => {
    await expect(preprocessForOcr(Buffer.alloc(0))).rejects.toBeInstanceOf(OcrInputError);
    await expect(preprocessForOcr(Buffer.from('not an image'))).rejects.toBeInstanceOf(
      OcrInputError,
    );
  });

  it('rejects an image over the side or pixel limit before processing it', async () => {
    const image = await png(300, 100);
    const limits = { maxImageSide: 200, maxImagePixels: 1_000_000, targetLongSide: 0, maxScale: 1 };
    await expect(preprocessForOcr(image, limits)).rejects.toThrow(/side exceeds/);
    await expect(
      preprocessForOcr(image, { ...limits, maxImageSide: 1000, maxImagePixels: 20_000 }),
    ).rejects.toBeInstanceOf(OcrInputError);
  });

  it('enlarges a small image up to the scale cap, and leaves a large one alone', async () => {
    const limits = {
      maxImageSide: 10_000,
      maxImagePixels: 20_000_000,
      targetLongSide: 1000,
      maxScale: 3,
    };
    const small = await sharp(await preprocessForOcr(await png(200, 100), limits)).metadata();
    expect(small.width).toBe(600); // capped at 3x, not the 5x needed to reach 1000
    const large = await sharp(await preprocessForOcr(await png(1200, 600), limits)).metadata();
    expect(large.width).toBe(1200);
  });

  it('applies EXIF rotation and outputs one grey channel', async () => {
    const rotated = await sharp(await png(400, 200))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const out = await sharp(
      await preprocessForOcr(rotated, {
        maxImageSide: 10_000,
        maxImagePixels: 20_000_000,
        targetLongSide: 0,
        maxScale: 1,
      }),
    ).metadata();
    expect([out.width, out.height]).toEqual([200, 400]);
    expect(out.channels).toBe(1);
  });

  it('turns transparent areas white instead of black', async () => {
    const transparent = await sharp({
      create: { width: 50, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const { data } = await sharp(
      await preprocessForOcr(transparent, {
        maxImageSide: 10_000,
        maxImagePixels: 20_000_000,
        targetLongSide: 0,
        maxScale: 1,
      }),
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[0]).toBe(255);
  });
});

describe('TesseractOcr (with a stand-in engine)', () => {
  it('maps lines to the provider-independent result and normalises confidence to 0..1', async () => {
    const factory: OcrWorkerFactory = async () =>
      fakeWorker(blocks(line('Visa  SAR 3,400', 90), line('  ', 50), line('Hotel', 70)));
    const ocr = new TesseractOcr({ workerFactory: factory });
    const result = await ocr.recognize(await png(300, 100));
    expect(result.text).toBe('Visa SAR 3,400\nHotel'); // spaces collapsed, blank line dropped
    expect(result.lines).toHaveLength(2);
    expect(result.confidence).toBeCloseTo(0.8);
    expect(result.languages).toEqual(['eng', 'urd']);
    expect(result.provider).toBe('tesseract');
    await ocr.close();
  });

  it('reports zero confidence and no lines for a blank page, not an error', async () => {
    const ocr = new TesseractOcr({ workerFactory: async () => fakeWorker([]) });
    const result = await ocr.recognize(await png(300, 100));
    expect(result).toMatchObject({ text: '', confidence: 0, lines: [] });
    await ocr.close();
  });

  it('starts one worker per language set and reuses it', async () => {
    const factory = vi.fn<OcrWorkerFactory>(async () => fakeWorker(blocks(line('x', 99))));
    const ocr = new TesseractOcr({ workerFactory: factory });
    const image = await png(300, 100);
    await ocr.recognize(image);
    await ocr.recognize(image);
    expect(factory).toHaveBeenCalledTimes(1);
    await ocr.recognize(image, { languages: ['eng'] });
    expect(factory).toHaveBeenCalledTimes(2);
    expect(factory.mock.calls[1]?.[0]).toEqual(['eng']);
    await ocr.close();
  });

  it('runs one image at a time', async () => {
    let running = 0;
    let peak = 0;
    const worker: OcrWorker = {
      async recognize() {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running -= 1;
        return { data: { blocks: [] } };
      },
      async terminate() {},
    };
    const ocr = new TesseractOcr({ workerFactory: async () => worker });
    const image = await png(300, 100);
    await Promise.all([ocr.recognize(image), ocr.recognize(image), ocr.recognize(image)]);
    expect(peak).toBe(1);
    await ocr.close();
  });

  it('times out, terminates the stuck worker, and recovers with a fresh one', async () => {
    const stuck = fakeWorker(blocks(line('late', 90)), 500);
    const healthy = fakeWorker(blocks(line('ok', 90)));
    const workers = [stuck, healthy];
    const ocr = new TesseractOcr({ workerFactory: async () => workers.shift() as OcrWorker });
    const image = await png(300, 100);
    await expect(ocr.recognize(image, { timeoutMs: 30 })).rejects.toBeInstanceOf(OcrTimeoutError);
    expect(stuck.terminated).toBe(true);
    await expect(ocr.recognize(image)).resolves.toMatchObject({ text: 'ok' });
    await ocr.close();
  });

  it('turns a failed engine start into OcrUnavailableError without leaking the cause', async () => {
    const ocr = new TesseractOcr({
      workerFactory: async () => {
        throw new Error('ENOENT: C:\\secret\\path\\urd.traineddata');
      },
    });
    const error = await ocr.recognize(await png(300, 100)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrUnavailableError);
    expect((error as Error).message).not.toContain('secret');
    await ocr.close();
  });

  it('keeps working after one bad image', async () => {
    const ocr = new TesseractOcr({ workerFactory: async () => fakeWorker(blocks(line('ok', 90))) });
    await expect(ocr.recognize(Buffer.from('junk'))).rejects.toBeInstanceOf(OcrInputError);
    await expect(ocr.recognize(await png(300, 100))).resolves.toMatchObject({ text: 'ok' });
    await ocr.close();
  });

  it('refuses work after close and terminates its workers', async () => {
    const worker = fakeWorker(blocks(line('x', 90)));
    const ocr = new TesseractOcr({ workerFactory: async () => worker });
    await ocr.recognize(await png(300, 100));
    await ocr.close();
    await ocr.close(); // safe twice
    expect(worker.terminated).toBe(true);
    await expect(ocr.recognize(await png(300, 100))).rejects.toBeInstanceOf(OcrUnavailableError);
  });
});

describe('UnavailableOcrProvider', () => {
  it('fails closed', async () => {
    await expect(new UnavailableOcrProvider().recognize()).rejects.toMatchObject({
      name: 'OcrUnavailableError',
      code: 'ocr_not_configured',
    });
  });
});

describe('TesseractOcr (real engine, bundled language data)', () => {
  it('reads English rate lines including the numbers', { timeout: 60_000 }, async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="220">
      <rect width="100%" height="100%" fill="white"/>
      <text x="30" y="80" font-size="44" font-family="Arial, Helvetica, DejaVu Sans, sans-serif">Makkah Hotel Quad Room SAR 1,250 per night</text>
      <text x="30" y="160" font-size="44" font-family="Arial, Helvetica, DejaVu Sans, sans-serif">Visa 7 nights : 3,400</text></svg>`;
    const ocr = new TesseractOcr();
    try {
      const result = await ocr.recognize(await sharp(Buffer.from(svg)).png().toBuffer());
      expect(result.text).toContain('Hotel');
      expect(result.text).toContain('1,250');
      expect(result.text).toContain('3,400');
      expect(result.confidence).toBeGreaterThan(0.6);
      expect(result.lines.length).toBeGreaterThanOrEqual(2);
    } finally {
      await ocr.close();
    }
  });
});
