import OpenAI, { APIConnectionError, APIConnectionTimeoutError, APIError } from 'openai';
import type {
  Response as ModelResponse,
  ResponseCreateParamsStreaming,
  ResponseInputContent,
} from 'openai/resources/responses/responses';
import {
  EXTRACTION_SCHEMA_TEXT,
  EXTRACTION_SYSTEM_PROMPT,
  ExtractionFormatError,
  ExtractionProviderError,
  parseModelJson,
  type ExtractionAdapter,
  type ExtractionInput,
} from './extraction.js';
import { OPENAI_EXTRACTION_SCHEMA } from './openai-schema.js';
import { Semaphore, backoffDelayMs, parseRetryAfterMs } from './retry.js';

/** Fixed, so a stray OPENAI_BASE_URL cannot send supplier sheets somewhere else. */
const API_BASE = 'https://api.openai.com/v1';

/** OpenAI takes files under 50 MB; this stays below that after base64 adds a third. */
export const OPENAI_MAX_INLINE_BYTES = 36 * 1024 * 1024;

/**
 * The most time one extract() call may take, waiting and retries included. A
 * reading asks at most twice and is treated as stuck after twenty minutes
 * (EXTRACTION_STALE_MS), so two calls, the wait for page text and the save must fit inside that.
 * A three-page sheet of 85 rows has taken from over three to over four minutes.
 */
export const OPENAI_MAX_TIME_MS = 420_000;

/** Covers the model's reasoning as well as the answer. */
const MAX_OUTPUT_TOKENS = 60_000;

/** 429 codes about money or limits: waiting a few seconds will not help. */
const BILLING_CODES = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'api_key_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
]);

/** The provider declined on policy grounds. */
const BLOCKED_CODES = new Set([
  'bio_policy',
  'misalignment_policy_violation',
  'image_content_policy_violation',
  'content_policy_violation',
]);

/** Errors sent inside a stream, without an HTTP status, that may clear. */
const TRANSIENT_CODES = new Set(['server_error', 'server_is_overloaded', 'slow_down']);

export interface OpenAiRetryEvent {
  /** 1 for the first retry. */
  attempt: number;
  delayMs: number;
  reason: 'rate_limited' | 'unavailable' | 'timeout';
}

/** What one request used. Counts and ids only: never the file, the answer or the key. */
export interface OpenAiUsageEvent {
  model: string;
  outcome: 'completed' | 'incomplete' | 'failed';
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  durationMs: number;
  /** 1 for the first request of an extract() call. */
  attempt: number;
  requestId: string | null;
}

export interface OpenAiExtractionConfig {
  apiKey: string;
  /** A plain model id such as "gpt-6.2-sol". */
  model: string;
  /** For the whole extract() call. Never more than OPENAI_MAX_TIME_MS. */
  timeoutMs?: number;
  /** Retries after the first try. */
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxInlineBytes?: number;
  /** Requests in flight at once; more would only invite rate limits. */
  maxConcurrent?: number;
  /** Told about each retry (status and timing only). */
  onRetry?: (event: OpenAiRetryEvent) => void;
  /** Told what each answered request used. */
  onUsage?: (event: OpenAiUsageEvent) => void;
  // Test seams.
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

/** A failure the retry loop may try again. Never leaves this file. */
class RetryableError extends Error {
  constructor(
    readonly reason: OpenAiRetryEvent['reason'],
    readonly retryAfterMs?: number,
  ) {
    super(`OpenAI request failed (${reason}).`);
    this.name = 'OpenAiRetryableError';
  }
}

const timedOut = () =>
  new ExtractionProviderError('provider_timeout', 'OpenAI did not answer in time.');
const rejected = () =>
  new ExtractionProviderError('provider_rejected', 'OpenAI refused the request.');
const outOfCredit = () =>
  new ExtractionProviderError(
    'provider_rejected',
    'OpenAI refused the request: the account has no credit or has reached a spending limit.',
  );
const blocked = () =>
  new ExtractionProviderError('provider_blocked', 'OpenAI declined to read this file.');

/** An error code that arrived without a useful HTTP status. */
function errorForCode(code: string | null | undefined): Error {
  if (code === 'rate_limit_exceeded') return new RetryableError('rate_limited');
  if (!code || TRANSIENT_CODES.has(code)) return new RetryableError('unavailable');
  if (BILLING_CODES.has(code)) return outOfCredit();
  return BLOCKED_CODES.has(code) ? blocked() : rejected();
}

/** Turns whatever the SDK threw into one of our own errors. Nothing of it is copied. */
function translate(error: unknown, now: number): Error {
  if (
    error instanceof ExtractionFormatError ||
    error instanceof ExtractionProviderError ||
    error instanceof RetryableError
  ) {
    return error;
  }
  // The stream held something that is not JSON.
  if (error instanceof SyntaxError) {
    return new ExtractionFormatError('The answer stream could not be read');
  }
  if (error instanceof APIConnectionTimeoutError) return new RetryableError('timeout');
  if (error instanceof APIConnectionError) return new RetryableError('unavailable');
  if (!(error instanceof APIError)) return new RetryableError('unavailable'); // dropped mid-answer

  const status = error.status as number | undefined;
  const code = (error.code ?? undefined) as string | undefined;
  if (status === undefined) return errorForCode(code);
  if (status === 429) {
    if ((code && BILLING_CODES.has(code)) || error.type === 'insufficient_quota') {
      return outOfCredit();
    }
    const retryAfter = (error.headers as Headers | undefined)?.get('retry-after') ?? null;
    return new RetryableError('rate_limited', parseRetryAfterMs(retryAfter, now));
  }
  if (status === 408) return new RetryableError('timeout');
  if (status === 409 || status >= 500) {
    const retryAfter = (error.headers as Headers | undefined)?.get('retry-after') ?? null;
    return new RetryableError('unavailable', parseRetryAfterMs(retryAfter, now));
  }
  if (status === 401 || status === 403) {
    return new ExtractionProviderError('provider_auth', 'OpenAI refused the API key.');
  }
  return rejected();
}

/** The parsed JSON of a finished response, or the reason there is none. */
function answerOf(response: ModelResponse): unknown {
  let text = '';
  for (const item of response.output ?? []) {
    if (item.type !== 'message') continue; // never the model's reasoning
    for (const part of item.content) {
      if (part.type === 'refusal') throw blocked();
      if (part.type === 'output_text') text += part.text;
    }
  }
  if (text.trim() === '') throw new ExtractionFormatError('The answer was empty');
  return parseModelJson(text);
}

/**
 * Reads rate sheets with the OpenAI Responses API, behind the same
 * ExtractionAdapter as Claude. It is only used when EXTRACTION_PROVIDER=openai.
 *
 * - The file goes inline in the request (never through the Files API) under a
 *   neutral name, with `store: false`.
 * - Rate limits, server errors and dropped connections are retried with backoff.
 *   Refusals, a bad key and billing limits are not. SDK retries are off.
 * - An answer that is not usable JSON, or is cut off, raises
 *   ExtractionFormatError so the caller's single re-ask applies. Nothing here
 *   fills in or repairs a value: missing stays missing.
 * - Every error message is a fixed phrase. Response bodies and the key are never
 *   copied into an error, a log line or the stored result.
 */
export class OpenAiExtraction implements ExtractionAdapter {
  readonly model: string;

  private readonly client: OpenAI;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxInlineBytes: number;
  private readonly slots: Semaphore;
  private readonly onRetry: ((event: OpenAiRetryEvent) => void) | undefined;
  private readonly onUsage: ((event: OpenAiUsageEvent) => void) | undefined;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly now: () => number;

  constructor(config: OpenAiExtractionConfig) {
    // Refuse a malformed key or model without echoing either value.
    if (!/^[\x21-\x7e]{8,512}$/.test(config.apiKey)) {
      throw new RangeError('The OpenAI API key is not in a valid format.');
    }
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(config.model)) {
      throw new RangeError('The OpenAI model id is not in a valid format.');
    }
    this.model = config.model;
    this.client = new OpenAI({
      apiKey: config.apiKey,
      // Nothing about the request is taken from other OPENAI_* variables.
      adminAPIKey: null,
      organization: null,
      project: null,
      webhookSecret: null,
      baseURL: API_BASE,
      maxRetries: 0,
      logLevel: 'off', // debug logging would print the file and the answer
      fetch: config.fetchImpl,
    });
    this.timeoutMs = Math.min(config.timeoutMs ?? OPENAI_MAX_TIME_MS, OPENAI_MAX_TIME_MS);
    this.maxRetries = config.maxRetries ?? 2;
    this.baseDelayMs = config.baseDelayMs ?? 2_000;
    this.maxDelayMs = config.maxDelayMs ?? 30_000;
    this.maxInlineBytes = config.maxInlineBytes ?? OPENAI_MAX_INLINE_BYTES;
    this.slots = new Semaphore(config.maxConcurrent ?? 2);
    this.onRetry = config.onRetry;
    this.onUsage = config.onUsage;
    this.sleep = config.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = config.random ?? Math.random;
    this.now = config.now ?? Date.now;
  }

  async extract(input: ExtractionInput): Promise<unknown> {
    if (input.file.length > this.maxInlineBytes) {
      throw new ExtractionProviderError(
        'file_too_large',
        'The file is too large to send to OpenAI.',
      );
    }
    // Starts before the wait for a slot: the sheet already counts as being read.
    const deadline = this.now() + this.timeoutMs;
    const release = await this.slots.acquire();
    try {
      return await this.withRetries(this.buildRequest(input), deadline);
    } finally {
      release();
    }
  }

  private buildRequest(input: ExtractionInput): ResponseCreateParamsStreaming {
    const data = `data:${input.mimeType};base64,${input.file.toString('base64')}`;
    const file: ResponseInputContent =
      input.mimeType === 'application/pdf'
        ? { type: 'input_file', filename: 'rate-sheet.pdf', file_data: data, detail: 'high' }
        : { type: 'input_image', image_url: data, detail: 'high' };
    const retryNote = input.previousError
      ? `\n\nYour previous answer was rejected: ${input.previousError}\nReturn the corrected JSON only.`
      : '';
    return {
      model: this.model,
      instructions: EXTRACTION_SYSTEM_PROMPT,
      input: [
        {
          role: 'user',
          content: [file, { type: 'input_text', text: EXTRACTION_SCHEMA_TEXT + retryNote }],
        },
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'rate_sheet_extraction',
          strict: true,
          schema: OPENAI_EXTRACTION_SCHEMA as Record<string, unknown>,
        },
      },
      reasoning: { effort: 'medium' },
      max_output_tokens: MAX_OUTPUT_TOKENS,
      store: false,
      stream: true,
    };
  }

  private async withRetries(
    request: ResponseCreateParamsStreaming,
    deadline: number,
  ): Promise<unknown> {
    let last: RetryableError | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const remaining = deadline - this.now();
      if (remaining <= 0) break;
      try {
        return await this.attempt(request, remaining, attempt + 1);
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
    if (!last || last.reason === 'timeout') throw timedOut();
    throw new ExtractionProviderError(
      'provider_unavailable',
      'OpenAI is unavailable or busy. Try again later.',
    );
  }

  /** One request. Throws RetryableError, ExtractionFormatError or ExtractionProviderError. */
  private async attempt(
    request: ResponseCreateParamsStreaming,
    timeLeftMs: number,
    attempt: number,
  ): Promise<unknown> {
    const startedAt = this.now();
    // The SDK's own timeout stops at the response headers; this one covers the whole answer.
    const signal = AbortSignal.timeout(Math.ceil(timeLeftMs));
    try {
      const { data: stream, request_id: requestId } = await this.client.responses
        .create(request, { signal, timeout: Math.ceil(timeLeftMs) })
        .withResponse();
      for await (const event of stream) {
        if (event.type === 'error') throw errorForCode(event.code);
        if (
          event.type !== 'response.completed' &&
          event.type !== 'response.incomplete' &&
          event.type !== 'response.failed'
        ) {
          continue;
        }
        this.report(
          event.response,
          event.type.slice('response.'.length) as OpenAiUsageEvent['outcome'],
          { durationMs: this.now() - startedAt, attempt, requestId },
        );
        if (event.type === 'response.failed') {
          throw errorForCode(event.response.error?.code);
        }
        if (event.type === 'response.incomplete') {
          const reason = event.response.incomplete_details?.reason;
          if (reason === 'content_filter') throw blocked();
          throw new ExtractionFormatError(
            reason === 'max_output_tokens'
              ? 'The answer was cut off before the JSON was complete'
              : 'The answer did not finish normally',
          );
        }
        return answerOf(event.response);
      }
      // No final event: the connection dropped, or the deadline cut the stream off
      // (the SDK ends an aborted stream quietly).
      throw new RetryableError('unavailable');
    } catch (error) {
      // Our own deadline: the time is spent, and sending it all again would cost again.
      if (signal.aborted && !(error instanceof ExtractionProviderError)) throw timedOut();
      throw translate(error, this.now());
    }
  }

  private report(
    response: ModelResponse,
    outcome: OpenAiUsageEvent['outcome'],
    timing: Pick<OpenAiUsageEvent, 'durationMs' | 'attempt' | 'requestId'>,
  ): void {
    const usage = response.usage;
    if (!usage) return;
    this.onUsage?.({
      model: response.model || this.model,
      outcome,
      inputTokens: usage.input_tokens,
      cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0,
      outputTokens: usage.output_tokens,
      reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
      totalTokens: usage.total_tokens,
      ...timing,
    });
  }
}
