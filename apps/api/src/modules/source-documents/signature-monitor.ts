/**
 * Watches the scanner's daily signature database so that updates which stop arriving are
 * noticed. It only asks the scanner what it has: it never downloads or updates anything.
 * Updating is the scanner host's job (ClamAV's freshclam, run daily by whoever hosts it).
 *
 * This is a warning, not a rule: old signatures do not by themselves block anything.
 * What blocks is a verdict that is not current (scan-freshness.ts).
 */
import {
  readScannerVersion,
  type MalwareScanner,
  type ScannerVersion,
} from '../../adapters/malware-scanning/scanner.js';
import { log } from '../../lib/logger.js';

/** Two missed daily updates. */
export const SIGNATURE_WARN_AGE_MS = 48 * 60 * 60 * 1000;
const VERSION_TIMEOUT_MS = 5_000;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * clamd's build date ("Wed Nov 25 11:26:59 2026") names no time zone. It is read as UTC
 * here, so the age can be wrong by up to about 14 hours: good enough to notice that
 * updates have stopped, and used for nothing else. Null if the text is not understood.
 */
export function approximateBuildTime(text: string): number | null {
  const found = /^\w{3} (\w{3}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(text.trim());
  if (!found) return null;
  const month = MONTHS.indexOf(String(found[1]));
  if (month < 0) return null;
  const [day, hour, minute, second, year] = found.slice(2).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  return Date.UTC(year, month, day, hour, minute, second);
}

export type SignatureStatus =
  | { state: 'unknown' }
  | { state: 'age_unknown'; version: ScannerVersion }
  | { state: 'recent' | 'outdated'; version: ScannerVersion; approximateAgeHours: number };

export async function checkSignatureStatus(
  scanner: MalwareScanner,
  now: Date = new Date(),
): Promise<SignatureStatus> {
  const version = await readScannerVersion(scanner, VERSION_TIMEOUT_MS);
  if (!version) return { state: 'unknown' };
  const built = approximateBuildTime(version.signatureBuildDate);
  if (built === null) return { state: 'age_unknown', version };
  const age = now.getTime() - built;
  return {
    state: age > SIGNATURE_WARN_AGE_MS ? 'outdated' : 'recent',
    version,
    approximateAgeHours: Math.round(age / 3_600_000),
  };
}

/** Logs a warning whenever the signatures cannot be shown to be recent. */
export async function reportSignatureStatus(
  scanner: MalwareScanner,
  now: Date = new Date(),
): Promise<SignatureStatus> {
  const status = await checkSignatureStatus(scanner, now);
  if (status.state === 'unknown') {
    log.warn(
      'malware scanner: its version cannot be read, so no file can be cleared for reading or publishing',
    );
  } else if (status.state === 'age_unknown') {
    log.warn('malware scanner: the signature build date is not understood; check updates by hand', {
      signatureVersion: status.version.signatureVersion,
    });
  } else if (status.state === 'outdated') {
    log.warn('malware scanner: signatures look out of date; check that daily updates are running', {
      signatureVersion: status.version.signatureVersion,
      approximateAgeHours: status.approximateAgeHours,
    });
  }
  return status;
}
