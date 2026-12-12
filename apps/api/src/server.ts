import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { LogEmail, ResendEmail, type EmailAdapter } from './adapters/email/email.js';
import { createExtractionSetup } from './adapters/extraction/provider.js';
import { ExchangeApiFx, type FxProvider } from './adapters/fx/fx.js';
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
  SCAN_UNAVAILABLE_WINDOW_MS,
  startDocumentProcessingWorker,
  type DocumentProcessingWorker,
} from './modules/document-intelligence/document-processing.worker.js';
import { recoverRateSheetText } from './modules/document-intelligence/rate-sheet-text.js';
import { refreshFxRate } from './modules/fx/fx.auto.js';
import { recoverStaleExtractions } from './modules/rate-sheets/documents.service.js';
import { reportSignatureStatus } from './modules/source-documents/signature-monitor.js';
import { seedFirstAdmin } from './modules/users/user.seed.js';

// One .env at the repo root (same relative path from src/ and dist/).
dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
let apiServer: Server | undefined;
let documentWorker: DocumentProcessingWorker | undefined;
let ocrProvider: OcrProvider | undefined;
let extractionSweep: NodeJS.Timeout | undefined;
let signatureCheck: NodeJS.Timeout | undefined;
let fxUpdate: NodeJS.Timeout | undefined;
let shuttingDown = false;

/** Well inside the time after which a reading counts as interrupted (documents.service.ts). */
const PAGE_TEXT_WAIT_MS = 3 * 60 * 1000;

/** How often the scanner is asked whether its signatures are still being updated. */
const SIGNATURE_CHECK_MS = 60 * 60 * 1000;

/** How often readings interrupted by a restart are looked for (documents.service.ts). */
const EXTRACTION_SWEEP_MS = 60 * 1000;

/** How often the outside source is asked; it publishes once a day. */
const FX_UPDATE_MS = 60 * 60 * 1000;

async function updateFx(provider: FxProvider): Promise<void> {
  try {
    const result = await refreshFxRate(provider);
    if (result === 'added') log.info('exchange rate updated');
    if (result === 'large_change') {
      log.warn('fetched exchange rate differs by more than 30%: not saved, check it by hand');
    }
  } catch (error) {
    // The last saved rate stays in use.
    log.warn('exchange rate could not be fetched', { error: errorName(error) });
  }
}

async function sweepStaleExtractions(): Promise<void> {
  try {
    const marked = await recoverStaleExtractions(SYSTEM_ACTOR);
    if (marked > 0) log.warn('interrupted rate-sheet readings marked failed', { count: marked });
  } catch (error) {
    log.error('extraction sweep failed', { error: errorName(error) });
    reportError(error, { area: 'extraction-sweep' });
  }
}

async function sweepRateSheetText(): Promise<void> {
  try {
    const recovered = await recoverRateSheetText();
    if (recovered.queued > 0 || recovered.woken > 0) {
      log.info('rate sheet text extraction queued again', recovered);
    }
  } catch (error) {
    log.error('rate sheet text sweep failed', { error: errorName(error) });
    reportError(error, { area: 'rate-sheet-text-sweep' });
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
    // Timing and counts only: never the file, the answer or the key.
    onOpenAiRetry: (event) => log.warn('OpenAI request retry', { ...event }),
    onOpenAiUsage: (event) => log.info('OpenAI request usage', { ...event }),
  });
  const extraction = extractionSetup.adapter;
  log.info(`Rate sheets: files in ${storage.name}; reading ${extractionSetup.description}.`);

  // One scanner and one verdict per document (source-documents/scan-gate.ts). In every
  // environment nothing is read without a clean verdict.
  const scanner = env.CLAMAV_HOST
    ? new ClamAvScanner({ host: env.CLAMAV_HOST, port: env.CLAMAV_PORT })
    : undefined;
  if (extraction && !scanner) {
    log.warn(
      'Rate sheets: CLAMAV_HOST is not set, so automatic reading is refused until malware scanning is configured.',
    );
  }

  log.info(`Email: ${email.name}.`);

  const host = env.NODE_ENV === 'development' ? '127.0.0.1' : undefined;
  const config = configFromEnv(env);
  const server = createApp({
    config,
    deps: {
      storage,
      extraction,
      scanner,
      inlineJobs: false,
      email,
      autoProcess: env.AUTO_PROCESS_UPLOADS,
      pageTextWaitMs: PAGE_TEXT_WAIT_MS,
    },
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
  // Automatic publishing checks prices against the text of their page, and supplier sheets are
  // usually pictures: without OCR there is no text, so nothing could be published.
  ocrProvider =
    env.OCR_ENABLED || env.AUTO_PROCESS_UPLOADS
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
    // A scanner that is still starting (ClamAV fetching signatures) is waited for, not failed.
    timing: { scanUnavailableWindowMs: SCAN_UNAVAILABLE_WINDOW_MS },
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

  if (scanner) {
    await reportSignatureStatus(scanner);
    signatureCheck = setInterval(() => {
      void reportSignatureStatus(scanner);
    }, SIGNATURE_CHECK_MS);
    signatureCheck.unref();
  }

  if (env.FX_AUTO_UPDATE) {
    const provider = new ExchangeApiFx();
    log.info(`Exchange rate: updated automatically from ${provider.name}.`);
    // Not awaited: a slow or unreachable source must not delay the start.
    void updateFx(provider);
    fxUpdate = setInterval(() => void updateFx(provider), FX_UPDATE_MS);
    fxUpdate.unref();
  }

  await sweepStaleExtractions();
  await sweepRateSheetText();
  extractionSweep = setInterval(() => {
    void sweepStaleExtractions();
    void sweepRateSheetText();
  }, EXTRACTION_SWEEP_MS);
  extractionSweep.unref();
  log.info(`API listening on port ${env.PORT} (${env.NODE_ENV})`);
}

async function shutdown(reason: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`API shutting down (${reason}).`);
  if (extractionSweep) clearInterval(extractionSweep);
  if (signatureCheck) clearInterval(signatureCheck);
  if (fxUpdate) clearInterval(fxUpdate);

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
