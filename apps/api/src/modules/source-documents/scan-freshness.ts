/**
 * When a recorded clean verdict still counts. A clean verdict is current only if all of
 * these hold; anything missing or unknown means it does not:
 *
 *  - the scan recorded the engine, the daily signature database, its build date, the file's
 *    SHA-256 and the time, and that SHA-256 is still the document's;
 *  - the scan is at most 72 hours old;
 *  - no later scan is unfinished or has failed;
 *  - the scanner still reports the same engine and daily database.
 */
import type { ScannerVersion } from '../../adapters/malware-scanning/scanner.js';

export const CLEAN_SCAN_MAX_AGE_MS = 72 * 60 * 60 * 1000;
/** How far ahead of this server's clock another server's scan time may be. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/** The parts of a source document the rules look at. */
export interface ScanRecord {
  sha256?: string | null;
  malwareScanStatus?: string | null;
  malwareScan?: {
    token?: string | null;
    failureCode?: string | null;
    lastScan?: {
      result?: string | null;
      sha256?: string | null;
      engineVersion?: string | null;
      signatureVersion?: number | null;
      signatureBuildDate?: string | null;
      scannedAt?: Date | null;
    } | null;
  } | null;
}

export type StaleReason =
  | 'not_clean'
  | 'rescan_unfinished'
  | 'rescan_failed'
  | 'no_version_info'
  | 'content_changed'
  | 'expired'
  | 'scanner_version_changed';

/** Everything that can be judged from the record alone, without asking the scanner. */
export function recordStaleness(record: ScanRecord, now: Date): StaleReason | null {
  if (record.malwareScanStatus !== 'clean') return 'not_clean';
  // Any claim, even an abandoned one, is a rescan that has not succeeded.
  if (record.malwareScan?.token) return 'rescan_unfinished';
  if (record.malwareScan?.failureCode) return 'rescan_failed';
  const scan = record.malwareScan?.lastScan;
  if (
    scan?.result !== 'clean' ||
    !scan.sha256 ||
    !scan.engineVersion ||
    !scan.signatureVersion ||
    !scan.signatureBuildDate ||
    !scan.scannedAt
  ) {
    return 'no_version_info';
  }
  if (scan.sha256 !== record.sha256) return 'content_changed';
  const age = now.getTime() - scan.scannedAt.getTime();
  if (!(age <= CLEAN_SCAN_MAX_AGE_MS && age >= -CLOCK_SKEW_MS)) return 'expired';
  return null;
}

/** The full rule, including what the scanner reports now. */
export function scanStaleness(
  record: ScanRecord,
  version: ScannerVersion,
  now: Date,
): StaleReason | null {
  const reason = recordStaleness(record, now);
  if (reason) return reason;
  const scan = record.malwareScan?.lastScan;
  return scan?.engineVersion === version.engineVersion &&
    scan.signatureVersion === version.signatureVersion
    ? null
    : 'scanner_version_changed';
}
