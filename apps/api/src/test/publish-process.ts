/**
 * One API process publishing one pack, for the two-process race test. It shares nothing
 * with the test but the database. It pauses where told and reports what it is doing on
 * stdout; the test steers it through stdin. In-memory database and synthetic files only.
 */
import { createInterface } from 'node:readline';
import { MemoryStorage } from '../adapters/storage/storage.js';
import { connectDb, disconnectDb } from '../db/connect.js';
import { HttpError } from '../lib/http-error.js';
import { AuditEventModel } from '../modules/audit/audit.model.js';
import { publishPackage } from '../modules/rate-sheets/packages.service.js';
import { asReviewed } from './reviewed.js';
import { RateLockModel } from '../modules/rate-sheets/rate-lock.model.js';
import { StandInScanner } from './helpers.js';
import { isLocalTestMongoUri } from './local-mongo.js';

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const say = (message: string) => process.stdout.write(`@@${message}\n`);

const waiting = new Map<string, () => void>();
createInterface({ input: process.stdin }).on('line', (line) => waiting.get(line.trim())?.());
const told = (word: string) => new Promise<void>((resolve) => waiting.set(word, resolve));

async function main(): Promise<void> {
  const uri = required('RACE_MONGO_URI');
  // Checked before anything connects. The message leaves the address out.
  if (!isLocalTestMongoUri(uri)) throw new Error('in-memory server only');
  await connectDb(uri);

  const storage = new MemoryStorage();
  const files = JSON.parse(required('RACE_FILES')) as { key: string; base64: string }[];
  for (const file of files) await storage.put(file.key, Buffer.from(file.base64, 'base64'));
  const read = storage.get.bind(storage);
  const go = told('go');
  storage.get = async (key) => {
    say('at-file'); // past its first checks
    await go;
    return read(key);
  };

  if (process.env.RACE_PARK_AT_COMMIT) {
    const create = AuditEventModel.create.bind(AuditEventModel) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    const commit = told('commit');
    AuditEventModel.create = (async (...args: unknown[]) => {
      if ((args[0] as { action?: string }).action === 'ratePackage.publish') {
        say('at-commit');
        await commit;
      }
      return create(...args);
    }) as never;
  }

  // Says which rate lock the database refused: proof that it met the other process.
  const locks = RateLockModel as unknown as {
    updateOne: (...args: unknown[]) => PromiseLike<unknown>;
  };
  const updateOne = locks.updateOne.bind(RateLockModel);
  let reported = false;
  locks.updateOne = async (...args: unknown[]) => {
    try {
      return await updateOne(...args);
    } catch (error) {
      if ((error as { code?: number }).code === 112 && !reported) {
        reported = true;
        say(`blocked ${(args[0] as { _id: string })._id}`);
      }
      throw error;
    }
  };

  try {
    const packId = required('RACE_PACK');
    const sent = await asReviewed('post', `/api/v1/admin/rate-packages/${packId}/publish`, {
      acknowledgeWarnings: true,
    });
    await publishPackage(
      packId,
      sent.body.acknowledgedWarnings as string | undefined,
      { role: 'system' },
      { storage, scanner: new StandInScanner() },
      sent.body.expectedRevision as number,
    );
    say('result published');
  } catch (error) {
    say(`result refused ${error instanceof HttpError ? error.code : (error as Error).name}`);
  }
  await disconnectDb();
}

void main().then(
  () => process.exit(0),
  (error: unknown) => {
    say(`result crashed ${(error as Error).name}`);
    process.exit(1);
  },
);
