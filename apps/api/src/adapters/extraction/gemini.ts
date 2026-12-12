import {
  EXTRACTION_SCHEMA_TEXT,
  EXTRACTION_SYSTEM_PROMPT,
  ExtractionFormatError,
  ExtractionProviderError,
  parseModelJson,
  type ExtractionAdapter,
  type ExtractionInput,
} from './extraction.js';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Gemini accepts about 20 MB per request, counted after base64 (which adds a
 * third). Larger files are refused up front with a clear reason instead of
 * failing after an upload.
 */
export const GEMINI_MAX_INLINE_BYTES = 14 * 1024 * 1024;

/** Statuses worth trying again: rate limits and "high demand" errors. */
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/** The model declined to answer. Asking again with the same file will not help. */
const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'IMAGE_SAFETY',
]);

export interface GeminiRetryEvent {
  /** 1 for the first retry. */
  attempt: number;
  delayMs: number;
  reason: 'rate_limited' | 'unavailable' | 'timeout';
}

export interface GeminiExtractionConfig {
  apiKey: string;
  /** A plain model id such as "gemini-3.6-flash". It becomes part of the request path. */
  model: string;
  /** Per attempt, covering the whole streamed answer. */
  requestTimeoutMs?: number;
  /** Retries after the first try. */
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Stops retrying once this much time has gone by since extract() began. */
  totalTimeoutMs?: number;
  maxInlineBytes?: number;
  maxOutputTokens?: number;
  /** Requests in flight at once; more would only invite rate limits. */
  maxConcurrent?: number;
  /** Told about each retry (status and timing only; never content or the key). */
  onRetry?: (event: GeminiRetryEvent) => void;
  // Test seams.
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

/** A failure the retry loop may try again. Never leaves this file. */
class RetryableError extends Error {
  constructor(
    readonly reason: GeminiRetryEvent['reason'],
    readonly retryAfterMs?: number,
  ) {
    super(`Gemini request failed (${reason}).`);
    this.name = 'GeminiRetryableError';
  }
}

/** Exponential backoff, capped, with jitter so parallel retries do not line up. */
export function backoffDelayMs(
  retriesSoFar: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** retriesSoFar);
  return Math.round(exponential * (0.5 + random() / 2));
}

/** Retry-After as seconds or an HTTP date. Returns milliseconds, or undefined if absent or unusable. */
export function parseRetryAfterMs(
  value: string | null,
  now: number = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly max: number) {}

  async acquire(): Promise<() => void> {
    if (this.active < this.max) this.active += 1;
    else await new Promise<void>((resolve) => this.waiting.push(resolve)); // slot handed over
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    };
  }
}

const isAbort = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

/**
 * Reads rate sheets with Google Gemini, behind the same ExtractionAdapter as
 * Claude. It is only used when EXTRACTION_PROVIDER=gemini.
 *
 * - The file goes inline in the request (never through Google's File API, which
 *   stores uploads). The key travels in a header, never in the URL.
 * - Rate limits, "high demand" errors, dropped connections and timeouts are
 *   retried with exponential backoff and jitter. Refusals are not.
 * - An answer that is not usable JSON, or is cut off, raises
 *   ExtractionFormatError so the caller's single re-ask applies, exactly as for
 *   Claude. Nothing here fills in or repairs a value: missing stays missing.
 * - Every error message is a fixed phrase. Response bodies, URLs and the key
 *   are never copied into an error, a log line or the stored result.
 */
export class GeminiExtraction implements ExtractionAdapter {
  readonly model: string;

  private readonly apiKey: string;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly totalTimeoutMs: number;
  private readonly maxInlineBytes: number;
  private readonly maxOutputTokens: number;
  private readonly slots: Semaphore;
  private readonly onRetry: ((event: GeminiRetryEvent) => void) | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly now: () => number;

  constructor(config: GeminiExtractionConfig) {
    // Refuse a malformed key or model without echoing either value.
    if (!/^[\x21-\x7e]{8,256}$/.test(config.apiKey)) {
      throw new RangeError('The Gemini API key is not in a valid format.');
    }
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(config.model)) {
      throw new RangeError('The Gemini model id is not in a valid format.');
    }
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.requestTimeoutMs = config.requestTimeoutMs ?? 300_000;
    this.maxRetries = config.maxRetries ?? 4;
    this.baseDelayMs = config.baseDelayMs ?? 2_000;
    this.maxDelayMs = config.maxDelayMs ?? 30_000;
    this.totalTimeoutMs = config.totalTimeoutMs ?? 20 * 60_000;
    this.maxInlineBytes = config.maxInlineBytes ?? GEMINI_MAX_INLINE_BYTES;
    this.maxOutputTokens = config.maxOutputTokens ?? 60_000;
    this.slots = new Semaphore(config.maxConcurrent ?? 2);
    this.onRetry = config.onRetry;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.sleep = config.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = config.random ?? Math.random;
    this.now = config.now ?? Date.now;
  }

  async extract(input: ExtractionInput): Promise<unknown> {
    if (input.file.length > this.maxInlineBytes) {
      throw new ExtractionProviderError(
        'file_too_large',
        'The file is too large to send to Gemini.',
      );
    }
    const release = await this.slots.acquire();
    try {
      return await this.withRetries(this.buildBody(input));
    } finally {
      release();
    }
  }

  private buildBody(input: ExtractionInput): string {
    const retryNote = input.previousError
      ? `\n\nYour previous answer was rejected: ${input.previousError}\nReturn the corrected JSON only.`
      : '';
    return JSON.stringify({
      systemInstruction: { parts: [{ text: EXTRACTION_SYSTEM_PROMPT }] },
      contents: [
        {
          role: 'user',
          parts: [
            { inline_data: { mime_type: input.mimeType, data: input.file.toString('base64') } },
            { text: EXTRACTION_SCHEMA_TEXT + retryNote },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0,
        maxOutputTokens: this.maxOutputTokens,
      },
    });
  }

  private async withRetries(body: string): Promise<unknown> {
    const deadline = this.now() + this.totalTimeoutMs;
    let last: RetryableError | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await this.attempt(body);
      } catch (error) {
        if (!(error instanceof RetryableError)) throw error;
        last = error;
        if (attempt === this.maxRetries) break;
        const delay =
          error.retryAfterMs ??
          backoffDelayMs(attempt, this.baseDelayMs, this.maxDelayMs, this.random);
        // A server asking for longer than we will wait, or a spent time budget: stop now.
        if (delay > this.maxDelayMs || this.now() + delay >= deadline) break;
        this.onRetry?.({ attempt: attempt + 1, delayMs: delay, reason: error.reason });
        await this.sleep(delay);
      }
    }
    throw new ExtractionProviderError(
      last?.reason === 'timeout' ? 'provider_timeout' : 'provider_unavailable',
      last?.reason === 'timeout'
        ? 'Gemini did not answer in time.'
        : 'Gemini is unavailable or busy. Try again later.',
    );
  }

  /** One request. Throws RetryableError, ExtractionFormatError or ExtractionProviderError. */
  private async attempt(body: string): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(
        `${API_BASE}/models/${this.model}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: { 'x-goog-api-key': this.apiKey, 'content-type': 'application/json' },
          body,
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        },
      );
    } catch (error) {
      throw new RetryableError(isAbort(error) ? 'timeout' : 'unavailable');
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined); // the body is never read or kept
      throw this.errorForStatus(response.status, response.headers.get('retry-after'));
    }
    return this.readAnswer(response);
  }

  private errorForStatus(status: number, retryAfter: string | null): Error {
    if (RETRYABLE_STATUSES.has(status)) {
      return new RetryableError(
        status === 429 ? 'rate_limited' : status === 408 ? 'timeout' : 'unavailable',
        parseRetryAfterMs(retryAfter, this.now()),
      );
    }
    if (status === 401 || status === 403) {
      return new ExtractionProviderError('provider_auth', 'Gemini refused the API key.');
    }
    return new ExtractionProviderError('provider_rejected', 'Gemini refused the request.');
  }

  /** Reads the streamed answer, then turns it into parsed JSON. */
  private async readAnswer(response: Response): Promise<unknown> {
    if (!response.body) throw new RetryableError('unavailable');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    let text = '';
    let finishReason: string | undefined;
    let blocked = false;

    const handleLine = (rawLine: string): void => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      let event: unknown;
      try {
        event = JSON.parse(line.slice(5));
      } catch {
        throw new ExtractionFormatError('The answer stream could not be read');
      }
      const chunk = event as {
        promptFeedback?: { blockReason?: string };
        error?: { code?: number };
        candidates?: {
          finishReason?: string;
          content?: { parts?: { text?: string; thought?: boolean }[] };
        }[];
      };
      if (chunk.error) throw this.errorForStatus(Number(chunk.error.code) || 0, null);
      if (chunk.promptFeedback?.blockReason) blocked = true;
      const candidate = chunk.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (!part.thought && typeof part.text === 'string') text += part.text; // never the model's notes
      }
      if (candidate?.finishReason) finishReason = candidate.finishReason;
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        let newline = buffered.indexOf('\n');
        while (newline >= 0) {
          handleLine(buffered.slice(0, newline));
          buffered = buffered.slice(newline + 1);
          newline = buffered.indexOf('\n');
        }
      }
      buffered += decoder.decode();
      handleLine(buffered);
    } catch (error) {
      if (error instanceof ExtractionFormatError || error instanceof ExtractionProviderError)
        throw error;
      if (error instanceof RetryableError) throw error;
      throw new RetryableError(isAbort(error) ? 'timeout' : 'unavailable'); // dropped or timed out mid-answer
    }

    if (blocked || (finishReason && BLOCKED_FINISH_REASONS.has(finishReason))) {
      throw new ExtractionProviderError('provider_blocked', 'Gemini declined to read this file.');
    }
    // No finish reason means the stream ended early: treat it as a dropped connection.
    if (!finishReason) throw new RetryableError('unavailable');
    if (finishReason === 'MAX_TOKENS') {
      throw new ExtractionFormatError('The answer was cut off before the JSON was complete');
    }
    if (finishReason !== 'STOP') {
      throw new ExtractionFormatError('The answer did not finish normally');
    }
    if (text.trim() === '') throw new ExtractionFormatError('The answer was empty');
    return parseModelJson(text);
  }
}
