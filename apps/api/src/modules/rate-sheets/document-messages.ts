/** Messages and error codes of reading a sheet. */
import { type ExtractionErrorCode } from '@marafiq/shared';
import { HttpError } from '../../lib/http-error.js';

/** Shown to staff whenever extraction does not produce packs (docs/03 section 2.3). */
export const EXTRACTION_FAILED_MESSAGE = 'Extraction failed — enter manually or retry';

/** A document left "extracting" this long is assumed stuck and may be retried. */
export const EXTRACTION_STALE_MS = 20 * 60 * 1000;

export const SCAN_INFECTED_MESSAGE =
  'This file failed the malware scan, so it was not read. It cannot be used or downloaded.';

export const SCAN_UNAVAILABLE_MESSAGE =
  'The malware scan could not be completed, so the sheet was not read. Retry later, or enter it by hand.';

export const FILE_TOO_LARGE_MESSAGE =
  'This file is too large to read automatically. Enter the sheet by hand.';

export const READING_OUTDATED_MESSAGE =
  'This reading was discarded because the sheet changed while it was being read. Check its packs, and read it again if needed.';

export const READING_NOT_SAVED_MESSAGE =
  'The sheet was read, but the result could not be saved because other rate changes kept getting in the way. Read it again.';

/** The code for a stored outcome message. Anything unrecognised is a failed reading. */
export function extractionErrorCode(
  message: string | null | undefined,
): ExtractionErrorCode | null {
  if (!message) return null;
  const codes: Record<string, ExtractionErrorCode> = {
    [SCAN_INFECTED_MESSAGE]: 'scan_infected',
    [SCAN_UNAVAILABLE_MESSAGE]: 'scan_failed',
    [FILE_TOO_LARGE_MESSAGE]: 'file_too_large',
    [READING_OUTDATED_MESSAGE]: 'reading_outdated',
    [READING_NOT_SAVED_MESSAGE]: 'reading_not_saved',
  };
  return codes[message] ?? 'read_failed';
}

/**
 * Waits before each further try at saving an answer that other rate changes kept out. The
 * answer took minutes and may have cost money, so the save is tried again; the AI is not.
 * Together with the reading these must stay well within EXTRACTION_STALE_MS.
 */
export const SAVE_RETRY_DELAYS_MS: readonly number[] = [5_000, 20_000, 60_000];

export const isRateBusy = (error: unknown): boolean =>
  error instanceof HttpError && error.code === 'rate_busy';
