import { fileURLToPath } from 'node:url';
import { createWorker, type Worker } from 'tesseract.js';
import {
  OcrTimeoutError,
  OcrUnavailableError,
  type OcrLine,
  type OcrOptions,
  type OcrProvider,
  type OcrResult,
} from './ocr.js';
import {
  DEFAULT_PREPROCESS_LIMITS,
  preprocessForOcr,
  type PreprocessLimits,
} from './preprocess.js';

/** Language data shipped with the API (apps/api/assets/tessdata), never downloaded at run time. */
export const BUNDLED_TESSDATA_DIR = fileURLToPath(
  new URL('../../../assets/tessdata', import.meta.url),
);

export const DEFAULT_OCR_LANGUAGES: readonly string[] = ['eng', 'urd'];
export const DEFAULT_OCR_TIMEOUT_MS = 60_000;

/** The slice of a tesseract.js worker this adapter uses (lets tests inject a fake). */
export interface OcrWorker {
  recognize(image: Buffer): Promise<{ data: { blocks?: TesseractBlock[] | null } }>;
  terminate(): Promise<unknown>;
}

interface TesseractBlock {
  paragraphs?: {
    lines?: {
      text: string;
      confidence: number;
      bbox: { x0: number; y0: number; x1: number; y1: number };
    }[];
  }[];
}

export type OcrWorkerFactory = (languages: string[], langPath: string) => Promise<OcrWorker>;

const defaultFactory: OcrWorkerFactory = async (languages, langPath) => {
  const worker: Worker = await createWorker(languages, 1, {
    langPath,
    gzip: false, // bundled files are plain .traineddata
    cacheMethod: 'none', // read straight from langPath, write nothing
  });
  return {
    recognize: (image) =>
      worker.recognize(image, {}, { blocks: true }) as unknown as ReturnType<
        OcrWorker['recognize']
      >,
    terminate: () => worker.terminate(),
  };
};

export interface TesseractOcrConfig {
  languages?: readonly string[];
  langPath?: string;
  timeoutMs?: number;
  preprocessLimits?: Readonly<PreprocessLimits>;
  /** Test seam. */
  workerFactory?: OcrWorkerFactory;
}

/**
 * Tesseract OCR behind the OcrProvider contract.
 *
 * - One worker per language set, created lazily and reused.
 * - Calls are serialised: Tesseract is CPU- and memory-heavy and the document
 *   worker already runs one job at a time.
 * - A call that overruns its time limit terminates its worker (the only way to
 *   stop Tesseract), and the next call starts a fresh one.
 */
export class TesseractOcr implements OcrProvider {
  readonly name = 'tesseract';

  private readonly languages: string[];
  private readonly langPath: string;
  private readonly timeoutMs: number;
  private readonly limits: Readonly<PreprocessLimits>;
  private readonly factory: OcrWorkerFactory;
  private workers = new Map<string, Promise<OcrWorker>>();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(config: TesseractOcrConfig = {}) {
    this.languages = [...(config.languages ?? DEFAULT_OCR_LANGUAGES)];
    this.langPath = config.langPath ?? BUNDLED_TESSDATA_DIR;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS;
    this.limits = config.preprocessLimits ?? DEFAULT_PREPROCESS_LIMITS;
    this.factory = config.workerFactory ?? defaultFactory;
  }

  recognize(image: Buffer, options: OcrOptions = {}): Promise<OcrResult> {
    const run = this.queue.then(() => this.recognizeNow(image, options));
    this.queue = run.catch(() => undefined); // one failure must not block the queue
    return run;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.queue.catch(() => undefined);
    const pending = [...this.workers.values()];
    this.workers.clear();
    await Promise.all(
      pending.map(async (workerPromise) => {
        try {
          await (await workerPromise).terminate();
        } catch {
          // already gone
        }
      }),
    );
  }

  private async recognizeNow(image: Buffer, options: OcrOptions): Promise<OcrResult> {
    if (this.closed) throw new OcrUnavailableError('ocr_closed');
    const languages = options.languages?.length ? [...options.languages] : this.languages;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;

    // Throws OcrInputError before any engine time is spent.
    const prepared = await preprocessForOcr(image, this.limits);

    const key = languages.join('+');
    const worker = await this.workerFor(key, languages);

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new OcrTimeoutError(timeoutMs)), timeoutMs);
    });
    try {
      const { data } = await Promise.race([worker.recognize(prepared), timeout]);
      return toResult(data.blocks ?? [], languages, this.name);
    } catch (error) {
      if (error instanceof OcrTimeoutError) await this.discard(key);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private workerFor(key: string, languages: string[]): Promise<OcrWorker> {
    const existing = this.workers.get(key);
    if (existing) return existing;
    const created = this.factory(languages, this.langPath).catch((cause: unknown) => {
      this.workers.delete(key);
      void cause; // detail may name server paths; callers get a stable code
      throw new OcrUnavailableError('ocr_engine_failed_to_start');
    });
    this.workers.set(key, created);
    return created;
  }

  private async discard(key: string): Promise<void> {
    const workerPromise = this.workers.get(key);
    this.workers.delete(key);
    try {
      await (await workerPromise)?.terminate();
    } catch {
      // already gone
    }
  }
}

function toResult(blocks: TesseractBlock[], languages: string[], provider: string): OcrResult {
  const lines: OcrLine[] = [];
  for (const block of blocks)
    for (const paragraph of block.paragraphs ?? [])
      for (const line of paragraph.lines ?? []) {
        const text = line.text.replace(/\s+/g, ' ').trim();
        if (!text) continue;
        lines.push({
          text,
          confidence: clamp01(line.confidence / 100),
          bbox: { ...line.bbox },
        });
      }
  const confidence = lines.length
    ? lines.reduce((sum, line) => sum + line.confidence, 0) / lines.length
    : 0;
  return {
    text: lines.map((line) => line.text).join('\n'),
    confidence,
    lines,
    languages,
    provider,
  };
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
