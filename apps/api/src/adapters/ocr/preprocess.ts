import sharp from 'sharp';
import { OcrInputError } from './ocr.js';

export interface PreprocessLimits {
  /** Longest allowed input side in pixels (matches DOCUMENT_MAX_IMAGE_SIDE). */
  maxImageSide: number;
  /** Largest allowed input area in pixels (matches DOCUMENT_MAX_IMAGE_PIXELS). */
  maxImagePixels: number;
  /** Images whose long side is below this are enlarged (up to maxScale). */
  targetLongSide: number;
  maxScale: number;
}

export const DEFAULT_PREPROCESS_LIMITS: Readonly<PreprocessLimits> = {
  maxImageSide: 10_000,
  maxImagePixels: 20_000_000,
  targetLongSide: 2_000,
  maxScale: 3,
};

/**
 * Cleans a photo or scan so Tesseract reads it better: honours the EXIF
 * rotation, drops colour, stretches contrast and enlarges small images.
 * Throws OcrInputError (never a raw sharp error) for anything unreadable or
 * over the size limits, before the pixels are decoded in full.
 */
export async function preprocessForOcr(
  input: Buffer,
  limits: Readonly<PreprocessLimits> = DEFAULT_PREPROCESS_LIMITS,
): Promise<Buffer> {
  if (input.length === 0) throw new OcrInputError('the image is empty');
  try {
    // limitInputPixels makes sharp refuse decompression bombs while reading the header.
    const probe = sharp(input, { limitInputPixels: limits.maxImagePixels, failOn: 'error' });
    const meta = await probe.metadata();
    const { width, height } = meta;
    if (!width || !height) throw new OcrInputError('the image has no readable size');
    if (Math.max(width, height) > limits.maxImageSide)
      throw new OcrInputError('the image side exceeds the limit');
    if (width * height > limits.maxImagePixels)
      throw new OcrInputError('the image pixel count exceeds the limit');

    // EXIF orientation 5-8 swaps width and height once rotated.
    const swapped = (meta.orientation ?? 1) >= 5;
    const longSide = Math.max(width, height);
    const scale =
      longSide >= limits.targetLongSide
        ? 1
        : Math.min(limits.maxScale, limits.targetLongSide / longSide);

    let pipeline = sharp(input, { limitInputPixels: limits.maxImagePixels, failOn: 'error' })
      .rotate() // applies EXIF orientation
      .flatten({ background: '#ffffff' }) // transparent PNGs become white, not black
      .grayscale()
      .toColourspace('b-w') // grayscale() alone still outputs 3 channels
      .normalize();
    if (scale > 1) {
      const outWidth = Math.round((swapped ? height : width) * scale);
      pipeline = pipeline.resize({ width: outWidth, kernel: 'lanczos3' });
    }
    return await pipeline.png().toBuffer();
  } catch (error) {
    if (error instanceof OcrInputError) throw error;
    throw new OcrInputError('the image could not be decoded');
  }
}
