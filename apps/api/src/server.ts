import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { LogEmail, ResendEmail, type EmailAdapter } from './adapters/email/email.js';
import { createExtractionSetup } from './adapters/extraction/provider.js';
import { ClamAvScanner } from './adapters/malware-scanning/clamav.js';
import type { OcrProvider } from './adapters/ocr/ocr.js';
import { TesseractOcr } from './adapters/ocr/tesseract.js';
import { LocalDiskStorage } from './adapters/storage/local-disk.js';
import { R2Storage } from './adapters/storage/r2.js';
import type { StorageAdapter } from './adapters/storage/storage.js';
import { createApp } from './app.js';
import { configFromEnv } from './config/app-config.js';
import { loadEnv, type Env } from './config/env.js';
import { connectDb, disconnectDb, syncIndexes } from './db/connect.js';
import { configureLogger, errorName, log } from './lib/logger.js';
import { SYSTEM_ACTOR } from './lib/actor.js';
import { closeMonitoring, initMonitoring, reportError } from './lib/monitoring.js';
import {
  startDocumentProcessingWorker,
  type DocumentProcessingWorker,
} from './modules/document-intelligence/document-processing.worker.js';
import { recoverStaleExtractions } from './modules/rate-sheets/documents.service.js';
import { seedFirstAdmin } from './modules/users/users.seed.js';

// One .env at the repo root (same relative path from src/ and dist/).
dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
let apiServer: Server | undefined;
let documentWorker: DocumentProcessingWorker | undefined;
let ocrProvider: OcrProvider | undefined;
let extractionSweep: NodeJS.Timeout | undefined;
let shuttingDown = false;

/** How often readings interrupted by a restart are looked for (documents.service.ts). */
const EXTRACTION_SWEEP_MS = 60 * 1000;

async function sweepStaleExtractions(): Promise<void> {
  try {
    const marked = await recoverStaleExtractions(SYSTEM_ACTOR);
    if (marked > 0) log.warn('interrupted rate-sheet readings marked failed', { count: marked });
  } catch (error) {
    log.error('extraction sweep failed', { error: errorName(error) });
    reportError(error, { area: 'extraction-sweep' });
  }
}

function chooseStorage(env: Env): StorageAdapter {
  const { R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = env;
  if (R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET) {
    return new R2Storage({
      endpoint: R2_ENDPOINT,
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      bucket: R2_BUCKET,
    });
  }
  if (env.NODE_ENV === 'production') {
    // Uploaded sheets are the record of what suppliers quoted: do not keep them on a server disk.
    throw new Error(
      'R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET are required in production',
    );
  }
  return new LocalDiskStorage(`${repoRoot}.local-storage`);
}

function chooseEmail(env: Env): EmailAdapter {
  if (env.RESEND_API_KEY && env.MAIL_FROM)
    return new ResendEmail(env.RESEND_API_KEY, env.MAIL_FROM);
  if (env.NODE_ENV === 'production') {
    // Customers must get their quote links; a log-only adapter would drop them silently.
    throw new Error('RESEND_API_KEY and MAIL_FROM are required in production');
  }
  return new LogEmail();
}

async function main(): Promise<void> {
  const env = loadEnv();
  configureLogger({ json: env.NODE_ENV === 'production', silent: false });
  if (
    initMonitoring({
      dsn: env.SENTRY_DSN,
      environment: env.NODE_ENV,
      release: env.SENTRY_RELEASE,
    })
  ) {
    log.info('Error reporting: Sentry on.');
  }
  // Checked before connecting: a misconfigured production start never touches the database.
  const storage = chooseStorage(env);
  const email = chooseEmail(env);
  await connectDb(env.MONGODB_URI);
  // Production never drops an index on restart (db/connect.ts).
  for (const problem of await syncIndexes({ drop: env.NODE_ENV !== 'production' })) {
    log.warn('index problem: fix it, then restart', { problem });
  }

  const seeded = await seedFirstAdmin(env);
  if (seeded === 'created') {
    log.info(
      'First admin created from SEED_ADMIN_EMAIL. Sign in, set up 2FA, then remove SEED_ADMIN_PASSWORD from .env.',
    );
  }

  // One provider, chosen by EXTRACTION_PROVIDER (default: claude). No fallback between them.
  const extractionSetup = createExtractionSetup(env, {
    // Timing only: never the file, the answer or the key.
    onGeminiRetry: (event) =>
      log.warn('Gemini request retry', {
        attempt: event.attempt,
        delayMs: event.delayMs,
        reason: event.reason,
      }),
  });
  const extraction = extractionSetup.adapter;
  log.info(`Rate sheets: files in ${storage.name}; reading ${extractionSetup.description}.`);
  for (const warning of extractionSetup.warnings) log.warn(warning);

  // One scanner for both pipelines. Rate sheets are scanned before they are read; in
  // production nothing is read without a clean scan.
  const scanner = env.CLAMAV_HOST
    ? new ClamAvScanner({ host: env.CLAMAV_HOST, port: env.CLAMAV_PORT })
    : undefined;
  if (extraction && !scanner && env.NODE_ENV === 'production') {
    log.warn(
      'Rate sheets: CLAMAV_HOST is not set, so automatic reading is refused until malware scanning is configured.',
    );
  }

  log.info(`Email: ${email.name}.`);

  const host = env.NODE_ENV === 'development' ? '127.0.0.1' : undefined;
  const config = configFromEnv(env);
  const server = createApp({
    config,
    deps: { storage, extraction, scanner, inlineJobs: false, email },
  });
  apiServer = host ? server.listen(env.PORT, host) : server.listen(env.PORT);
  await new Promise<void>((resolve, reject) => {
    const onListening = () => {
      apiServer?.off('error', onError);
      resolve();
    };
    const onError = (error: Error) => {
      apiServer?.off('listening', onListening);
      reject(error);
    };
    apiServer?.once('error', onError);
    apiServer?.once('listening', onListening);
  });

  apiServer.on('error', (error) => {
    log.error('API server error', { error: errorName(error) });
    process.exitCode = 1;
    void shutdown('server error');
  });
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  // Lazy: the Tesseract engine only starts when the first scanned page arrives.
  ocrProvider = env.OCR_ENABLED
    ? new TesseractOcr({
        languages: env.OCR_LANGUAGES.split('+'),
        timeoutMs: env.OCR_TIMEOUT_MS,
        preprocessLimits: {
          maxImageSide: config.documentParserLimits.maxImageSide,
          maxImagePixels: config.documentParserLimits.maxImagePixels,
          targetLongSide: 2_000,
          maxScale: 3,
        },
      })
    : undefined;
  documentWorker = startDocumentProcessingWorker({
    storage,
    limits: config.documentParserLimits,
    scanner,
    ocr: ocrProvider,
    ocrMaxPages: env.OCR_MAX_PAGES,
  });
  log.info(
    ocrProvider
      ? `Document intelligence: scanned pages and images are read with OCR (${env.OCR_LANGUAGES}).`
      : 'Document intelligence: OCR is off (OCR_ENABLED); scanned pages and images stay unread.',
  );
  if (!scanner) {
    log.warn(
      'Document intelligence: malware scanner is not configured (CLAMAV_HOST); files will remain unparsed until scanning is available.',
    );
  } else if (await scanner.ping()) {
    log.info(`Document intelligence: files are scanned by ${scanner.name}.`);
  } else {
    // Not fatal: every scan fails closed, so files simply wait unparsed.
    log.warn(`Document intelligence: ${scanner.name} is not answering; files wait unparsed.`);
  }

  await sweepStaleExtractions();
  extractionSweep = setInterval(() => void sweepStaleExtractions(), EXTRACTION_SWEEP_MS);
  extractionSweep.unref();
  log.info(`API listening on port ${env.PORT} (${env.NODE_ENV})`);
}

async function shutdown(reason: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`API shutting down (${reason}).`);
  if (extractionSweep) clearInterval(extractionSweep);

  const server = apiServer;
  if (server?.listening) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    } catch (error) {
      log.error('API HTTP shutdown failed', { error: errorName(error) });
      process.exitCode = 1;
    }
  }

  const worker = documentWorker;
  documentWorker = undefined;
  if (worker) {
    try {
      await worker.stop();
    } catch (error) {
      log.error('Document processing worker shutdown failed', { error: errorName(error) });
      process.exitCode = 1;
    }
  }

  // After the worker has stopped, so no job is mid-OCR.
  const ocr = ocrProvider;
  ocrProvider = undefined;
  if (ocr) {
    try {
      await ocr.close();
    } catch (error) {
      log.error('OCR engine shutdown failed', { error: errorName(error) });
      process.exitCode = 1;
    }
  }

  try {
    await disconnectDb();
  } catch (error) {
    log.error('API database shutdown failed', { error: errorName(error) });
    process.exitCode = 1;
  }
  await closeMonitoring();
}

main().catch((error: unknown) => {
  // Message only: connection strings and secrets must not reach the logs.
  // Configuration problems name the variable and the reason, never its value
  // (config/env.ts), so the message is safe and is what the operator needs.
  log.error('API failed to start', {
    reason: error instanceof Error ? error.message : 'unknown error',
  });
  void disconnectDb()
    .catch((disconnectError: unknown) => {
      log.error('API database shutdown failed', { error: errorName(disconnectError) });
    })
    .finally(() => {
      process.exitCode = 1;
      void closeMonitoring();
    });
});
