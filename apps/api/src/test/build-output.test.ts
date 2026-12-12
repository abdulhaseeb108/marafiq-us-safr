/**
 * What the production build compiles. TypeScript lists every file it would build with
 * tsconfig.build.json, including any pulled in by an import, so a production file that
 * imported a test helper would fail here too. Nothing is built or written.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const API = fileURLToPath(new URL('../../', import.meta.url));
const SRC = join(API, 'src');

/** Paths relative to src/, with forward slashes. */
let built: string[] = [];

beforeAll(() => {
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  built = execFileSync(process.execPath, [tsc, '-p', 'tsconfig.build.json', '--listFilesOnly'], {
    cwd: API,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
    .split(/\r?\n/)
    .filter(Boolean)
    .map((file) => relative(SRC, file))
    .filter((file) => !file.startsWith('..') && !isAbsolute(file))
    .map((file) => file.split(sep).join('/'));
}, 120_000);

describe('the production build', () => {
  it('lists the application (so the checks below are looking at something)', () => {
    expect(built).toContain('server.ts');
    expect(built).toContain('modules/rate-sheets/packages.service.ts');
    expect(built).toContain('adapters/malware-scanning/scanner.ts');
  });

  it('contains no test file and no test helper', () => {
    expect(built.filter((f) => f.startsWith('test/') || f.endsWith('.test.ts'))).toEqual([]);
  });

  // Finds classes declared as scanners, which is how every scanner here is written.
  it('declares no malware scanner except the two production ones', () => {
    const scanners = built.flatMap((file) =>
      [
        ...readFileSync(join(SRC, file), 'utf8').matchAll(
          /class\s+(\w+)[^{]*\bimplements\s+MalwareScanner\b/g,
        ),
      ].map((match) => match[1]),
    );
    expect(scanners.sort()).toEqual(['ClamAvScanner', 'UnavailableMalwareScanner']);
  });
});
