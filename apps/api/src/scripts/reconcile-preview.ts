/**
 * Read-only preview of existing records that need attention under the current scan rules
 * (modules/source-documents/reconciliation.ts). It prints a JSON report and changes
 * nothing: there is no option that applies anything.
 *
 *   npm run reconcile:preview -w @marafiq/api -- --storage-dir <folder>
 *
 * Choose exactly one of --storage-dir <folder>, --r2 or --no-files. --as-of <ISO time>
 * fixes the moment verdicts are judged against, so that a run can be repeated.
 *
 * It deliberately does NOT read .env and ignores MONGODB_URI: the database is named on
 * purpose in RECONCILE_MONGODB_URI (and R2 in RECONCILE_R2_ENDPOINT, _ACCESS_KEY_ID,
 * _SECRET_ACCESS_KEY and _BUCKET). Use a database user that can only read. Running it
 * against real data needs the owner's approval.
 */
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { LocalDiskStorage } from '../adapters/storage/local-disk.js';
import { R2Storage } from '../adapters/storage/r2.js';
import type { StorageAdapter } from '../adapters/storage/storage.js';
import { previewReconciliation } from '../modules/source-documents/reconciliation.js';

/** A mistake in how it was called. Its message is safe to print. */
class UsageError extends Error {}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new UsageError(`${name} is not set.`);
  return value;
}

function readOptions(): { storage?: Pick<StorageAdapter, 'get'>; asOf: Date } {
  let values: {
    'storage-dir'?: string;
    r2?: boolean;
    'no-files'?: boolean;
    'as-of'?: string;
  };
  try {
    ({ values } = parseArgs({
      options: {
        'storage-dir': { type: 'string' },
        r2: { type: 'boolean' },
        'no-files': { type: 'boolean' },
        'as-of': { type: 'string' },
      },
    }));
  } catch {
    throw new UsageError('Unknown option. See the top of scripts/reconcile-preview.ts.');
  }
  const chosen = [values['storage-dir'], values.r2, values['no-files']].filter(Boolean);
  if (chosen.length !== 1) {
    throw new UsageError('Choose exactly one of --storage-dir <folder>, --r2 or --no-files.');
  }
  const asOf = values['as-of'] ? new Date(values['as-of']) : new Date();
  if (Number.isNaN(asOf.getTime())) throw new UsageError('--as-of is not a date and time.');
  if (values['storage-dir']) {
    return { asOf, storage: new LocalDiskStorage(values['storage-dir']) };
  }
  if (values.r2) {
    return {
      asOf,
      storage: new R2Storage({
        endpoint: required('RECONCILE_R2_ENDPOINT'),
        accessKeyId: required('RECONCILE_R2_ACCESS_KEY_ID'),
        secretAccessKey: required('RECONCILE_R2_SECRET_ACCESS_KEY'),
        bucket: required('RECONCILE_R2_BUCKET'),
      }),
    };
  }
  return { asOf };
}

async function main(): Promise<void> {
  const options = readOptions();
  const uri = required('RECONCILE_MONGODB_URI');
  // Connecting must not create collections or indexes, which Mongoose does by default.
  await mongoose.connect(uri, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 10_000,
  });
  try {
    const report = await previewReconciliation(options);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  // Anything but a usage mistake is named only: its message can hold the connection string.
  const reason =
    error instanceof UsageError ? error.message : error instanceof Error ? error.name : 'unknown';
  console.error(`Reconciliation preview failed: ${reason}`);
  process.exitCode = 1;
});
