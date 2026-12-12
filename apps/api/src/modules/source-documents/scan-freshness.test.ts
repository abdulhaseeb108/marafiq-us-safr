/** The freshness rule, clamd's version reply and the signature monitor. No real scanner. */
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ClamAvScanner, parseClamdVersion } from '../../adapters/malware-scanning/clamav.js';
import {
  readScannerVersion,
  type MalwareScanner,
} from '../../adapters/malware-scanning/scanner.js';
import { captureLogs } from '../../lib/logger.js';
import {
  CLEAN_SCAN_MAX_AGE_MS,
  recordStaleness,
  scanStaleness,
  type ScanRecord,
} from './scan-freshness.js';
import {
  approximateBuildTime,
  checkSignatureStatus,
  reportSignatureStatus,
} from './signature-monitor.js';

const VERSION = {
  engineVersion: '1.0.0',
  signatureVersion: 500,
  signatureBuildDate: 'Mon Jan  1 10:00:00 2029',
};
const NOW = new Date('2029-01-10T00:00:00Z');
const at = (msAgo: number) => new Date(NOW.getTime() - msAgo);

const current = (): ScanRecord => ({
  sha256: 'abc',
  malwareScanStatus: 'clean',
  malwareScan: { lastScan: { result: 'clean', sha256: 'abc', scannedAt: at(1000), ...VERSION } },
});
const withScan = (change: object): ScanRecord => ({
  ...current(),
  malwareScan: { lastScan: { ...current().malwareScan!.lastScan!, ...change } },
});

describe('when a clean verdict counts', () => {
  it('counts when complete, for these bytes, recent and from the same versions', () => {
    expect(scanStaleness(current(), VERSION, NOW)).toBeNull();
  });

  it('allows exactly 72 hours and not a millisecond more', () => {
    expect(CLEAN_SCAN_MAX_AGE_MS).toBe(72 * 3_600_000);
    expect(recordStaleness(withScan({ scannedAt: at(CLEAN_SCAN_MAX_AGE_MS) }), NOW)).toBeNull();
    expect(recordStaleness(withScan({ scannedAt: at(CLEAN_SCAN_MAX_AGE_MS + 1) }), NOW)).toBe(
      'expired',
    );
  });

  it('does not trust a scan time far in the future', () => {
    expect(recordStaleness(withScan({ scannedAt: at(-60_000) }), NOW)).toBeNull();
    expect(recordStaleness(withScan({ scannedAt: at(-3_600_000) }), NOW)).toBe('expired');
  });

  it.each([
    'result',
    'sha256',
    'engineVersion',
    'signatureVersion',
    'signatureBuildDate',
    'scannedAt',
  ])('does not count without %s', (field) => {
    expect(recordStaleness(withScan({ [field]: undefined }), NOW)).toBe('no_version_info');
  });

  it.each<[string, ScanRecord, string]>([
    ['no verdict', { ...current(), malwareScanStatus: undefined }, 'not_clean'],
    ['infected', { ...current(), malwareScanStatus: 'infected' }, 'not_clean'],
    ['a scan record without clean status', { sha256: 'abc' }, 'not_clean'],
    ['no scan record', { sha256: 'abc', malwareScanStatus: 'clean' }, 'no_version_info'],
    ['other bytes', withScan({ sha256: 'other' }), 'content_changed'],
    [
      'a rescan under way',
      { ...current(), malwareScan: { ...current().malwareScan, token: 't' } },
      'rescan_unfinished',
    ],
    [
      'a failed rescan',
      { ...current(), malwareScan: { ...current().malwareScan, failureCode: 'x' } },
      'rescan_failed',
    ],
  ])('does not count with %s', (_name, record, reason) => {
    expect(scanStaleness(record, VERSION, NOW)).toBe(reason);
  });

  it.each([{ signatureVersion: 501 }, { engineVersion: '1.0.1' }])(
    'does not count once the scanner reports %o',
    (change) => {
      expect(scanStaleness(current(), { ...VERSION, ...change }, NOW)).toBe(
        'scanner_version_changed',
      );
    },
  );
});

describe("clamd's VERSION reply", () => {
  it('gives the engine, the daily database and its build date as written', () => {
    expect(parseClamdVersion('ClamAV 1.5.5/28194/Wed Nov 25 11:26:59 2026\0')).toEqual({
      engineVersion: '1.5.5',
      signatureVersion: 28194,
      signatureBuildDate: 'Wed Nov 25 11:26:59 2026',
    });
  });

  it.each([
    'ClamAV 1.5.5',
    'ClamAV 1.5.5/abc/Wed Nov 25 11:26:59 2026',
    'ClamAV 1.5.5/28194/',
    'PONG',
    'UNKNOWN COMMAND',
    '',
  ])('gives nothing for %j', (reply) => {
    expect(parseClamdVersion(reply)).toBeNull();
  });
});

describe('asking a scanner for its version', () => {
  let server: Server | undefined;
  const asked: string[] = [];
  afterEach(async () => {
    asked.length = 0;
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });
  async function fakeClamd(reply: string | null): Promise<ClamAvScanner> {
    server = createServer((socket) => {
      socket.once('data', (data) => {
        asked.push(data.toString('latin1'));
        if (reply !== null) socket.end(reply);
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    return new ClamAvScanner({ host: '127.0.0.1', port: (server.address() as AddressInfo).port });
  }

  it('sends zVERSION to clamd and reads the answer', async () => {
    const scanner = await fakeClamd('ClamAV 1.0.0/500/Mon Jan  1 10:00:00 2029\0');
    expect(await readScannerVersion(scanner, 5000)).toEqual(VERSION);
    expect(asked).toEqual(['zVERSION\0']);
  });

  it('gives nothing when clamd stays silent', async () => {
    expect(await readScannerVersion(await fakeClamd(null), 200)).toBeNull();
  });

  it.each<[string, MalwareScanner]>([
    ['cannot be asked', { scan: async () => ({ status: 'clean' }) }],
    [
      'throws',
      {
        scan: async () => ({ status: 'clean' }),
        version: async () => {
          throw new Error('down');
        },
      },
    ],
    [
      'answers incompletely',
      {
        scan: async () => ({ status: 'clean' }),
        version: async () => ({ ...VERSION, signatureVersion: 0 }),
      },
    ],
  ])('gives nothing for a scanner that %s', async (_name, scanner) => {
    expect(await readScannerVersion(scanner, 1000)).toBeNull();
  });
});

describe('the signature monitor', () => {
  const scannerAt = (version: typeof VERSION | null): MalwareScanner => ({
    scan: async () => {
      throw new Error('monitoring never scans');
    },
    version: async () => version,
  });

  it('reads the build date without a time zone as UTC, only to judge its age', () => {
    expect(approximateBuildTime('Mon Jan  1 10:00:00 2029')).toBe(Date.UTC(2029, 0, 1, 10));
    expect(approximateBuildTime('25-11-2026')).toBeNull();
    expect(approximateBuildTime('Wed Xxx 25 11:26:59 2026')).toBeNull();
  });

  it('calls signatures recent up to 48 hours and outdated after', async () => {
    const built = Date.UTC(2029, 0, 1, 10);
    const status = (hours: number) =>
      checkSignatureStatus(scannerAt(VERSION), new Date(built + hours * 3_600_000));
    expect((await status(47)).state).toBe('recent');
    expect(await status(49)).toMatchObject({ state: 'outdated', approximateAgeHours: 49 });
  });

  it.each([
    [null, 'unknown', /version cannot be read/],
    [{ ...VERSION, signatureBuildDate: 'soon' }, 'age_unknown', /not understood/],
    [VERSION, 'outdated', /out of date/],
  ])('warns when it cannot show they are recent (%#)', async (version, state, message) => {
    const lines: string[] = [];
    const restore = captureLogs((_level, line) => lines.push(line));
    try {
      expect((await reportSignatureStatus(scannerAt(version), NOW)).state).toBe(state);
      expect(lines.join('\n')).toMatch(message);
    } finally {
      restore();
    }
  });
});
