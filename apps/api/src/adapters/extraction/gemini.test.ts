import { ExtractionResultSchema } from '@marafiq/shared';
import { describe, expect, it, vi } from 'vitest';
import { fixturePacks } from '../../test/helpers.js';
import {
  EXTRACTION_SCHEMA_TEXT,
  EXTRACTION_SYSTEM_PROMPT,
  ExtractionFormatError,
  ExtractionProviderError,
  type ExtractionInput,
} from './extraction.js';
import {
  GeminiExtraction,
  backoffDelayMs,
  parseRetryAfterMs,
  type GeminiExtractionConfig,
  type GeminiRetryEvent,
} from './gemini.js';

const KEY = 'AIzaSyTEST-KEY-0123456789abcdefghijklmnop';
const encoder = new TextEncoder();

// --- stand-in for the Gemini streaming API ----------------------------------

function streamOf(payload: string, chunkSize: number): ReadableStream<Uint8Array> {
  const bytes = encoder.encode(payload);
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
}

/** An SSE answer, cut into chunks of `chunkSize` bytes (small sizes split lines and characters). */
function sse(events: unknown[], chunkSize = 4096, init: ResponseInit = {}): Response {
  const payload = events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join('');
  return new Response(streamOf(payload, chunkSize), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    ...init,
  });
}

/** The model's text, delivered in two events, ending with the given finish reason. */
function answer(
  text: string,
  finishReason: string | undefined = 'STOP',
  chunkSize = 4096,
): Response {
  const half = Math.floor(text.length / 2);
  return sse(
    [
      { candidates: [{ content: { role: 'model', parts: [{ text: text.slice(0, half) }] } }] },
      {
        candidates: [
          {
            content: { role: 'model', parts: [{ text: text.slice(half) }] },
            ...(finishReason ? { finishReason } : {}),
          },
        ],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
      },
    ],
    chunkSize,
  );
}

const failure = (status: number, headers: Record<string, string> = {}, body = '{}') =>
  new Response(body, { status, headers });

type Step = Response | Error;

function setup(steps: Step[], config: Partial<GeminiExtractionConfig> = {}) {
  const queue = [...steps];
  const calls: { url: string; init: RequestInit }[] = [];
  const sleeps: number[] = [];
  const retries: GeminiRetryEvent[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = queue.shift();
    if (!next) throw new Error('the test queued no response for this call');
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  const adapter = new GeminiExtraction({
    apiKey: KEY,
    model: 'gemini-3.6-flash',
    fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 1, // full, un-jittered delays
    onRetry: (event) => retries.push(event),
    ...config,
  });
  return { adapter, calls, sleeps, retries, fetchImpl };
}

const input = (overrides: Partial<ExtractionInput> = {}): ExtractionInput => ({
  file: Buffer.from('%PDF-1.4 scanned sheet'),
  mimeType: 'application/pdf',
  fileName: 'sheet.pdf',
  ...overrides,
});

const timeoutError = () => Object.assign(new Error('timed out'), { name: 'TimeoutError' });

/** Everything an error could leak: message, name, stack and own properties. */
function everythingAbout(error: unknown): string {
  return `${String(error)}\n${(error as Error).stack}\n${JSON.stringify(error, Object.getOwnPropertyNames(error as object))}`;
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

// --- request ------------------------------------------------------------------

describe('GeminiExtraction request', () => {
  it('sends the file inline with the shared prompt, the key in a header and nowhere else', async () => {
    const { adapter, calls } = setup([answer('{"packs":[]}')]);
    await adapter.extract(input());

    const [{ url, init }] = calls as [(typeof calls)[number]];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent?alt=sse',
    );
    expect(url).not.toContain(KEY);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    expect(init.body as string).not.toContain(KEY);

    const body = JSON.parse(init.body as string);
    expect(body.systemInstruction.parts[0].text).toBe(EXTRACTION_SYSTEM_PROMPT);
    expect(body.contents[0].parts[1].text).toBe(EXTRACTION_SCHEMA_TEXT);
    expect(body.contents[0].parts[0].inline_data).toEqual({
      mime_type: 'application/pdf',
      data: Buffer.from('%PDF-1.4 scanned sheet').toString('base64'),
    });
    expect(body.generationConfig).toMatchObject({
      responseMimeType: 'application/json',
      temperature: 0,
    });
  });

  it.each(['application/pdf', 'image/png', 'image/jpeg'] as const)(
    'sends a scanned %s with its own media type',
    async (mimeType) => {
      const { adapter, calls } = setup([answer('{"packs":[]}')]);
      await adapter.extract(input({ mimeType }));
      const body = JSON.parse(calls[0]?.init.body as string);
      expect(body.contents[0].parts[0].inline_data.mime_type).toBe(mimeType);
    },
  );

  it('tells the model what was wrong with its previous answer on the re-ask', async () => {
    const { adapter, calls } = setup([answer('{"packs":[]}')]);
    await adapter.extract(input({ previousError: 'packs.0.packName: Required' }));
    const text = JSON.parse(calls[0]?.init.body as string).contents[0].parts[1].text as string;
    expect(text).toContain('packs.0.packName: Required');
    expect(text).toContain('Return the corrected JSON only.');
  });

  it('refuses a file too large to send inline, without calling the API', async () => {
    const { adapter, fetchImpl } = setup([], { maxInlineBytes: 10 });
    const error = await failureOf(adapter.extract(input({ file: Buffer.alloc(11) })));
    expect(error).toMatchObject({ name: 'ExtractionProviderError', code: 'file_too_large' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

// --- answers --------------------------------------------------------------------

describe('GeminiExtraction answers', () => {
  it('returns the real WMT extraction unchanged, and it passes the project schema', async () => {
    const wanted = fixturePacks('WMT_RAMADAN_27_OCT_2026.pdf');
    const { adapter } = setup([answer(JSON.stringify(wanted))]);
    const got = await adapter.extract(input());
    expect(got).toEqual(wanted);
    expect(ExtractionResultSchema.safeParse(got).success).toBe(true);
  });

  it('keeps tables, mixed Urdu and English names, source references and missing values exactly as sent', async () => {
    const sent = {
      packs: [
        {
          supplierName: 'واقار مدینہ Waqar-e-Madina',
          packName: 'RAMADAN-PACK-01',
          seasonLabel: null,
          nightFrom: '2027-02-06',
          nightTo: null, // unreadable: must stay null, never guessed
          effectiveFrom: null,
          issueDate: null,
          currency: 'SAR',
          visa: {
            directPerPerson: 550,
            indirectByGroupSize: { '1': 700, '2': null, '3': 650, '4': 625 },
            infant: null,
            notes: null,
          },
          hotels: [
            {
              city: 'makkah',
              name: 'QASR AL SHARQ TOWER قصر الشرق',
              aliasesPrinted: ['HIBA HIJRAH-6'],
              distanceText: null,
              distanceMeters: null,
              transportText: 'SHUTTLE SERVICE',
              pricingMode: 'derived_per_person',
              room: 150,
              perPerson: { quint: 30, quad: 38, triple: null, double: 75 },
              flatNote: null,
              page: 1,
              row: 1,
              confidence: 0.9,
            },
            {
              city: 'makkah',
              name: 'VOCO',
              aliasesPrinted: [],
              distanceText: null,
              distanceMeters: null,
              transportText: null,
              pricingMode: 'on_request',
              room: null,
              perPerson: { quint: null, quad: null, triple: null, double: null },
              flatNote: 'ON BOOKING',
              page: 1,
              row: 11,
              confidence: 0.8,
            },
          ],
          warnings: ['nightTo not legible'],
        },
      ],
    };
    // Tiny 5-byte chunks cut lines and multi-byte Urdu characters in half.
    const { adapter } = setup([answer(JSON.stringify(sent), 'STOP', 5)]);
    const got = (await adapter.extract(input())) as typeof sent;

    expect(got).toEqual(sent); // nothing added, repaired or filled in
    const hotels = got.packs[0]?.hotels ?? [];
    expect(got.packs[0]?.nightTo).toBeNull();
    expect(got.packs[0]?.visa.indirectByGroupSize['2']).toBeNull();
    expect(hotels[0]?.perPerson.triple).toBeNull();
    expect(hotels.map((hotel) => [hotel.page, hotel.row])).toEqual([
      [1, 1],
      [1, 11],
    ]);
    expect(hotels[1]?.pricingMode).toBe('on_request');
    expect(got.packs[0]?.supplierName).toBe('واقار مدینہ Waqar-e-Madina');
    expect(ExtractionResultSchema.safeParse(got).success).toBe(true);
  });

  it('accepts JSON wrapped in a code fence', async () => {
    const { adapter } = setup([answer('```json\n{"packs":[]}\n```')]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
  });

  it("ignores the model's reasoning notes", async () => {
    const response = sse([
      { candidates: [{ content: { parts: [{ text: 'secret reasoning {', thought: true }] } }] },
      { candidates: [{ content: { parts: [{ text: '{"packs":[]}' }] }, finishReason: 'STOP' }] },
    ]);
    const { adapter } = setup([response]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
  });
});

// --- bad answers ------------------------------------------------------------------

describe('GeminiExtraction unusable answers', () => {
  it.each([
    ['invalid JSON (a leading zero)', answer('{"packs":[{"quint": 06}]}')],
    ['no JSON at all', answer('Sorry, I cannot read this.')],
    ['an empty answer', answer('')],
    ['an answer cut off by the token limit', answer('{"packs":[{"packName":"A"', 'MAX_TOKENS')],
    ['an answer that did not finish normally', answer('{"packs":[]}', 'OTHER')],
  ])(
    'raises ExtractionFormatError for %s, so the caller can re-ask once',
    async (_name, response) => {
      const { adapter, fetchImpl } = setup([response]);
      const error = await failureOf(adapter.extract(input()));
      expect(error).toBeInstanceOf(ExtractionFormatError);
      expect(fetchImpl).toHaveBeenCalledTimes(1); // a bad answer is not retried here
    },
  );

  it('raises ExtractionFormatError for an unreadable stream event', async () => {
    const response = new Response(streamOf('data: {not json\r\n\r\n', 64), { status: 200 });
    const { adapter } = setup([response]);
    await expect(adapter.extract(input())).rejects.toBeInstanceOf(ExtractionFormatError);
  });

  it.each([
    ['a blocked prompt', sse([{ promptFeedback: { blockReason: 'OTHER' } }])],
    ['a safety stop', answer('', 'SAFETY')],
    ['a recitation stop', answer('', 'RECITATION')],
  ])('does not retry %s', async (_name, response) => {
    const { adapter, fetchImpl } = setup([response]);
    const error = await failureOf(adapter.extract(input()));
    expect(error).toMatchObject({ name: 'ExtractionProviderError', code: 'provider_blocked' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

// --- reliability -------------------------------------------------------------------

describe('GeminiExtraction retries', () => {
  it('waits as the server asks on a rate limit, then succeeds', async () => {
    const { adapter, sleeps, retries } = setup([
      failure(429, { 'retry-after': '3' }),
      answer('{"packs":[]}'),
    ]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(sleeps).toEqual([3000]);
    expect(retries).toEqual([{ attempt: 1, delayMs: 3000, reason: 'rate_limited' }]);
  });

  it('backs off exponentially through "high demand" errors, then succeeds', async () => {
    const { adapter, sleeps, retries, fetchImpl } = setup([
      failure(503),
      failure(503),
      failure(503),
      answer('{"packs":[]}'),
    ]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(sleeps).toEqual([2000, 4000, 8000]);
    expect(retries.map((r) => r.reason)).toEqual(['unavailable', 'unavailable', 'unavailable']);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('gives up after the retry budget with a plain provider_unavailable error', async () => {
    const { adapter, sleeps, fetchImpl } = setup(Array.from({ length: 5 }, () => failure(503)));
    const error = await failureOf(adapter.extract(input()));
    expect(error).toMatchObject({ name: 'ExtractionProviderError', code: 'provider_unavailable' });
    expect(fetchImpl).toHaveBeenCalledTimes(5); // first try + 4 retries
    expect(sleeps).toEqual([2000, 4000, 8000, 16000]);
  });

  it('honours maxRetries', async () => {
    const { adapter, fetchImpl } = setup([failure(503), failure(503)], { maxRetries: 1 });
    await expect(adapter.extract(input())).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('caps one delay at maxDelayMs', async () => {
    const { adapter, sleeps } = setup(
      [failure(503), failure(503), failure(503), answer('{"packs":[]}')],
      { baseDelayMs: 10_000, maxDelayMs: 15_000 },
    );
    await adapter.extract(input());
    expect(sleeps).toEqual([10_000, 15_000, 15_000]);
  });

  it('retries a dropped connection', async () => {
    const { adapter, fetchImpl } = setup([new TypeError('fetch failed'), answer('{"packs":[]}')]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('retries a stream that ends before the model finished', async () => {
    const early = sse([{ candidates: [{ content: { parts: [{ text: '{"packs":[' }] } }] }]);
    const { adapter, fetchImpl } = setup([early, answer('{"packs":[]}')]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('retries an error event sent inside the stream', async () => {
    const mid = sse([{ error: { code: 503, status: 'UNAVAILABLE' } }]);
    const { adapter, fetchImpl } = setup([mid, answer('{"packs":[]}')]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('retries a request that times out, and reports provider_timeout when it keeps timing out', async () => {
    const recovered = setup([timeoutError(), answer('{"packs":[]}')]);
    await expect(recovered.adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(recovered.retries[0]?.reason).toBe('timeout');

    const stuck = setup(Array.from({ length: 5 }, () => timeoutError()));
    await expect(stuck.adapter.extract(input())).rejects.toMatchObject({
      name: 'ExtractionProviderError',
      code: 'provider_timeout',
    });
  });

  it('retries a stream that fails part-way through', async () => {
    const broken = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"{"}]}}]}\r\n\r\n'),
          );
          controller.error(timeoutError());
        },
      }),
      { status: 200 },
    );
    const { adapter, retries } = setup([broken, answer('{"packs":[]}')]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(retries[0]?.reason).toBe('timeout');
  });

  it('stops at once when the server asks for a longer wait than we allow', async () => {
    const { adapter, fetchImpl, sleeps } = setup([failure(429, { 'retry-after': '120' })]);
    await expect(adapter.extract(input())).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('stops retrying once the total time budget is spent', async () => {
    let clock = 0;
    const { adapter, fetchImpl } = setup([failure(503), failure(503), failure(503)], {
      totalTimeoutMs: 5000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    await expect(adapter.extract(input())).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(fetchImpl).toHaveBeenCalledTimes(2); // 2 s wait fits; the next 4 s wait would not
  });

  it.each([
    [400, 'provider_rejected'],
    [404, 'provider_rejected'],
    [413, 'provider_rejected'],
    [401, 'provider_auth'],
    [403, 'provider_auth'],
  ])('does not retry HTTP %i (%s)', async (status, code) => {
    const { adapter, fetchImpl, sleeps } = setup([failure(status)]);
    await expect(adapter.extract(input())).rejects.toMatchObject({
      name: 'ExtractionProviderError',
      code,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('runs at most maxConcurrent requests at once', async () => {
    let active = 0;
    let peak = 0;
    const fetchImpl = (async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return answer('{"packs":[]}');
    }) as unknown as typeof fetch;
    const adapter = new GeminiExtraction({
      apiKey: KEY,
      model: 'gemini-3.6-flash',
      fetchImpl,
      maxConcurrent: 2,
    });
    await Promise.all(Array.from({ length: 6 }, () => adapter.extract(input())));
    expect(peak).toBe(2);
  });

  it('frees its slot after a failure, so later files are not blocked', async () => {
    const { adapter } = setup([failure(400), answer('{"packs":[]}')], { maxConcurrent: 1 });
    await expect(adapter.extract(input())).rejects.toBeInstanceOf(ExtractionProviderError);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
  });
});

// --- secrets -------------------------------------------------------------------------

describe('GeminiExtraction secrets', () => {
  const bodyThatEchoesTheKey = JSON.stringify({ error: { message: `bad key ${KEY} for sk-leak` } });

  it.each([
    [
      'rate limit exhausted',
      () => Array.from({ length: 5 }, () => failure(429, {}, bodyThatEchoesTheKey)),
    ],
    [
      'server error exhausted',
      () => Array.from({ length: 5 }, () => failure(503, {}, bodyThatEchoesTheKey)),
    ],
    ['key refused', () => [failure(403, {}, bodyThatEchoesTheKey)]],
    ['request refused', () => [failure(400, {}, bodyThatEchoesTheKey)]],
    [
      'network error',
      () => Array.from({ length: 5 }, () => new TypeError(`fetch failed for ${KEY}`)),
    ],
  ])('never puts the key or a response body in an error: %s', async (_name, steps) => {
    const { adapter, retries } = setup(steps());
    const error = await failureOf(adapter.extract(input()));
    const text = everythingAbout(error);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('sk-leak');
    expect(JSON.stringify(retries)).not.toContain(KEY);
  });

  it('never echoes a key or model it refuses to accept', () => {
    const make = (config: Partial<GeminiExtractionConfig>) =>
      new GeminiExtraction({ apiKey: KEY, model: 'gemini-3.6-flash', ...config });
    for (const apiKey of ['', 'short', 'has a space in it 12345', `${KEY}\r\nx-evil: 1`]) {
      const error = (() => {
        try {
          make({ apiKey });
        } catch (e) {
          return e as Error;
        }
        throw new Error('expected the key to be refused');
      })();
      expect(error).toBeInstanceOf(RangeError);
      expect(error.message).not.toContain(apiKey || 'never-empty-match');
    }
    for (const model of ['', '../../etc', 'gemini 3', 'Gemini-3', 'a/b', 'x?key=1']) {
      expect(() => make({ model })).toThrow(RangeError);
    }
    expect(() => make({ model: 'gemini-3.6-flash' })).not.toThrow();
  });
});

// --- helpers -------------------------------------------------------------------------

describe('backoffDelayMs', () => {
  it('doubles up to the cap, with jitter between half and all of the delay', () => {
    expect([0, 1, 2, 3].map((n) => backoffDelayMs(n, 2000, 30_000, () => 1))).toEqual([
      2000, 4000, 8000, 16_000,
    ]);
    expect(backoffDelayMs(10, 2000, 30_000, () => 1)).toBe(30_000);
    expect(backoffDelayMs(2, 2000, 30_000, () => 0)).toBe(4000);
  });
});

describe('parseRetryAfterMs', () => {
  it('reads seconds, HTTP dates, and ignores anything else', () => {
    expect(parseRetryAfterMs('7')).toBe(7000);
    expect(parseRetryAfterMs('1.5')).toBe(1500);
    expect(
      parseRetryAfterMs(
        'Wed, 21 Oct 2026 07:28:10 GMT',
        Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'),
      ),
    ).toBe(10_000);
    expect(
      parseRetryAfterMs(
        'Wed, 21 Oct 2026 07:28:00 GMT',
        Date.parse('Wed, 21 Oct 2026 08:00:00 GMT'),
      ),
    ).toBe(0);
    expect(parseRetryAfterMs('soon')).toBeUndefined();
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });
});
