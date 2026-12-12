/**
 * Two separate processes publishing overlapping packs: the protection has to live in the
 * database, not in one process. In-memory database, synthetic data, stand-in services.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { afterEach, describe, expect, inject, it } from 'vitest';
import { liveOverlaps, raceApp } from '../../test/pack-race.js';
import { RatePackageModel, SourceDocumentModel } from './rate-sheet.model.js';

const API = fileURLToPath(new URL('../../../', import.meta.url));
const running: (() => void)[] = [];
afterEach(() => running.splice(0).forEach((stop) => stop()));

function startPublisher(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/test/publish-process.ts'], {
    cwd: API,
    env: { ...process.env, ...env },
  });
  running.push(() => child.kill());
  const said: string[] = [];
  let rest = '';
  let errors = '';
  child.stdout.on('data', (chunk: Buffer) => {
    const lines = (rest + chunk.toString()).split('\n');
    rest = lines.pop()!;
    said.push(...lines.filter((l) => l.startsWith('@@')).map((l) => l.slice(2).trim()));
  });
  child.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()));
  const find = (start: string) => said.find((line) => line.startsWith(start));
  return {
    find,
    tell: (word: string) => child.stdin.write(`${word}\n`),
    async waitFor(start: string, ms = 60_000): Promise<string> {
      const deadline = Date.now() + ms;
      for (;;) {
        const line = find(start);
        if (line) return line;
        if (Date.now() > deadline || (child.exitCode !== null && !find(start))) {
          throw new Error(`no "${start}"; said ${said.join(', ')} ${errors.slice(0, 600)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    },
  };
}

describe('two API processes', () => {
  it('cannot both publish overlapping packs', async () => {
    const t = await raceApp();
    const a = await t.drafts('process one');
    const b = await t.drafts('process two');
    const documents = await SourceDocumentModel.find({
      _id: { $in: [a.documentId, b.documentId] },
    }).lean();
    const files = await Promise.all(
      documents.map(async (d) => ({
        key: d.fileKey,
        base64: (await t.storage.get(d.fileKey)).toString('base64'),
      })),
    );
    const url = new URL(inject('mongoUri'));
    url.pathname = `/${mongoose.connection.name}`;
    const shared = { RACE_MONGO_URI: url.toString(), RACE_FILES: JSON.stringify(files) };

    const first = startPublisher({
      ...shared,
      RACE_PACK: a.packs[0]!.id,
      RACE_PARK_AT_COMMIT: '1',
    });
    const second = startPublisher({ ...shared, RACE_PACK: b.packs[0]!.id });
    await Promise.all([first.waitFor('at-file'), second.waitFor('at-file')]);
    first.tell('go');
    await first.waitFor('at-commit');
    second.tell('go');
    // The first has not committed. The only acceptable evidence that the two processes
    // met is the database refusing the second this supplier's lock. There is no time-out
    // that lets the test carry on: without that report it fails here.
    await second.waitFor(`blocked supplier:${t.supplierId}`, 30_000);
    expect(first.find('result')).toBeUndefined();
    expect(second.find('result')).toBeUndefined();
    first.tell('commit');
    const results = [await first.waitFor('result'), await second.waitFor('result')];

    expect(results).toEqual(['result published', 'result refused blocking_errors']);
    expect(await liveOverlaps(t.supplierId)).toBe(0);
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(1);
  }, 180_000);
});
