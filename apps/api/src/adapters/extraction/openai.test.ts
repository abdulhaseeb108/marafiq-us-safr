import { ExtractionResultSchema } from '@marafiq/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadSavedAnswer } from '../../test/gemini-answers.js';
import {
  OPENAI_TEST_KEY as KEY,
  USAGE,
  answer,
  failedWith,
  failure,
  fakeFetch,
  finalEvent,
  hangingAnswer,
  incomplete,
  rawSse,
  refusal,
  sse,
  type Step,
} from '../../test/openai-stand-in.js';
import {
  EXTRACTION_SCHEMA_TEXT,
  EXTRACTION_SYSTEM_PROMPT,
  ExtractionFormatError,
  ExtractionProviderError,
  type ExtractionInput,
} from './extraction.js';
import { OPENAI_EXTRACTION_SCHEMA } from './openai-schema.js';
import {
  OpenAiExtraction,
  type OpenAiExtractionConfig,
  type OpenAiRetryEvent,
  type OpenAiUsageEvent,
} from './openai.js';

const OK = () => answer('{"packs":[]}');

function setup(steps: Step[], config: Partial<OpenAiExtractionConfig> = {}) {
  const sleeps: number[] = [];
  const retries: OpenAiRetryEvent[] = [];
  const usage: OpenAiUsageEvent[] = [];
  const { fetchImpl, requests } = fakeFetch(steps);
  const adapter = new OpenAiExtraction({
    apiKey: KEY,
    model: 'gpt-6.2-sol',
    fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 1, // full, un-jittered delays
    onRetry: (event) => retries.push(event),
    onUsage: (event) => usage.push(event),
    ...config,
  });
  return { adapter, requests, sleeps, retries, usage };
}

const input = (overrides: Partial<ExtractionInput> = {}): ExtractionInput => ({
  file: Buffer.from('%PDF-1.4 invented sheet'),
  mimeType: 'application/pdf',
  fileName: 'Some Supplier Name.pdf',
  ...overrides,
});

const times = (count: number, make: () => Step): Step[] => Array.from({ length: count }, make);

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

afterEach(() => vi.unstubAllEnvs());

// --- request ------------------------------------------------------------------

describe('OpenAiExtraction request', () => {
  it('sends the PDF inline to the Responses API, with the shared prompt and a strict schema', async () => {
    const { adapter, requests } = setup([OK()]);
    await adapter.extract(input());

    const [sent] = requests as [(typeof requests)[number]];
    expect(sent.url).toBe('https://api.openai.com/v1/responses');
    expect(sent.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(sent.body).not.toContain(KEY);
    expect(sent.body).not.toContain('Some Supplier Name'); // the file name stays here

    const body = JSON.parse(sent.body);
    expect(body).toMatchObject({
      model: 'gpt-6.2-sol',
      instructions: EXTRACTION_SYSTEM_PROMPT,
      store: false,
      stream: true,
      reasoning: { effort: 'medium' },
      max_output_tokens: 60_000,
      text: { format: { type: 'json_schema', strict: true } },
    });
    expect(body.text.format.schema).toEqual(OPENAI_EXTRACTION_SCHEMA);
    expect(body.input).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'input_file',
            filename: 'rate-sheet.pdf',
            file_data: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 invented sheet').toString('base64')}`,
            detail: 'high',
          },
          { type: 'input_text', text: EXTRACTION_SCHEMA_TEXT },
        ],
      },
    ]);
    for (const unwanted of ['temperature', 'tools', 'previous_response_id']) {
      expect(body).not.toHaveProperty(unwanted);
    }
  });

  it.each(['image/png', 'image/jpeg'] as const)('sends a %s as an image', async (mimeType) => {
    const { adapter, requests } = setup([OK()]);
    await adapter.extract(input({ mimeType, file: Buffer.from('pixels') }));
    expect(JSON.parse(requests[0]!.body).input[0].content[0]).toEqual({
      type: 'input_image',
      image_url: `data:${mimeType};base64,${Buffer.from('pixels').toString('base64')}`,
      detail: 'high',
    });
  });

  it('tells the model what was wrong with its previous answer on the re-ask', async () => {
    const { adapter, requests } = setup([OK()]);
    await adapter.extract(input({ previousError: 'packs.0.packName: Required' }));
    const text = JSON.parse(requests[0]!.body).input[0].content[1].text as string;
    expect(text).toContain('packs.0.packName: Required');
    expect(text).toContain('Return the corrected JSON only.');
  });

  it('ignores OPENAI_* variables that would change where or as whom it sends', async () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://elsewhere.invalid/v1');
    vi.stubEnv('OPENAI_ORG_ID', 'org-stray');
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj-stray');
    const { adapter, requests } = setup([OK()]);
    await adapter.extract(input());
    expect(requests[0]!.url).toBe('https://api.openai.com/v1/responses');
    expect(requests[0]!.headers.get('openai-organization')).toBeNull();
    expect(requests[0]!.headers.get('openai-project')).toBeNull();
  });

  it('refuses a file too large to send inline, without calling the API', async () => {
    const { adapter, requests } = setup([], { maxInlineBytes: 10 });
    const error = await failureOf(adapter.extract(input({ file: Buffer.alloc(11) })));
    expect(error).toMatchObject({ name: 'ExtractionProviderError', code: 'file_too_large' });
    expect(requests).toHaveLength(0);
  });
});

// --- answers --------------------------------------------------------------------

describe('OpenAiExtraction answers', () => {
  it('returns a several-pack answer unchanged, and it passes the project schema', async () => {
    const wanted = loadSavedAnswer('file2-live');
    const { adapter } = setup([answer(JSON.stringify(wanted))]);
    const got = await adapter.extract(input());
    expect(got).toEqual(wanted);
    expect(wanted.packs.length).toBeGreaterThan(1);
    expect(ExtractionResultSchema.safeParse(got).success).toBe(true);
  });

  it('keeps mixed Urdu and English text and missing values exactly as sent', async () => {
    const sent = { packs: [{ supplierName: 'فرضی Invented Travel', nightTo: null, room: null }] };
    // Tiny 5-byte chunks cut lines and multi-byte Urdu characters in half.
    const { adapter } = setup([answer(JSON.stringify(sent), 5)]);
    await expect(adapter.extract(input())).resolves.toEqual(sent);
  });

  it('accepts JSON wrapped in a code fence', async () => {
    const { adapter } = setup([answer('```json\n{"packs":[]}\n```')]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
  });

  it("ignores the model's reasoning", async () => {
    const response = sse([
      finalEvent('response.completed', {
        output: [
          { type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking {' }] },
          { type: 'message', content: [{ type: 'output_text', text: '{"packs":[]}' }] },
        ],
      }),
    ]);
    const { adapter } = setup([response]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
  });

  it('reports the model and token counts, and nothing from the file or the answer', async () => {
    const { adapter, usage } = setup([answer('{"packs":[],"secretHotel":1}')]);
    await adapter.extract(input());
    expect(usage).toEqual([
      {
        model: 'gpt-6.2-sol',
        outcome: 'completed',
        inputTokens: USAGE.input_tokens,
        cachedInputTokens: 100,
        outputTokens: USAGE.output_tokens,
        reasoningTokens: 300,
        totalTokens: USAGE.total_tokens,
        durationMs: expect.any(Number),
        attempt: 1,
        requestId: 'req_test_1',
      },
    ]);
    expect(JSON.stringify(usage)).not.toContain('secretHotel');
  });

  it('reports what a cut-off answer used, since it is still paid for', async () => {
    const { adapter, usage } = setup([incomplete('max_output_tokens')]);
    await failureOf(adapter.extract(input()));
    expect(usage.map((u) => u.outcome)).toEqual(['incomplete']);
  });
});

// --- bad answers ------------------------------------------------------------------

describe('OpenAiExtraction unusable answers', () => {
  it.each([
    ['invalid JSON (a leading zero)', () => answer('{"packs":[{"quint": 06}]}')],
    ['no JSON at all', () => answer('Sorry, I cannot read this.')],
    ['an empty answer', () => answer('')],
    ['an answer cut off by the token limit', () => incomplete('max_output_tokens')],
    ['an answer that did not finish normally', () => incomplete('max_messages')],
    ['an unreadable stream event', () => rawSse('data: {not json\n\n')],
  ])(
    'raises ExtractionFormatError for %s, so the caller can re-ask once',
    async (_name, response) => {
      const { adapter, requests } = setup([response()]);
      const error = await failureOf(adapter.extract(input()));
      expect(error).toBeInstanceOf(ExtractionFormatError);
      expect(requests).toHaveLength(1); // a bad answer is not retried here
    },
  );

  it.each([
    ['a refusal', refusal],
    ['a content filter stop', () => incomplete('content_filter')],
    ['a policy failure', () => failedWith('image_content_policy_violation')],
  ])('does not retry %s', async (_name, response) => {
    const { adapter, requests } = setup([response()]);
    const error = await failureOf(adapter.extract(input()));
    expect(error).toMatchObject({ name: 'ExtractionProviderError', code: 'provider_blocked' });
    expect(requests).toHaveLength(1);
  });

  it('does not retry an image the API cannot read', async () => {
    const { adapter, requests } = setup([failedWith('invalid_image')]);
    await expect(adapter.extract(input())).rejects.toMatchObject({ code: 'provider_rejected' });
    expect(requests).toHaveLength(1);
  });
});

// --- reliability -------------------------------------------------------------------

describe('OpenAiExtraction retries', () => {
  it('waits as the server asks on a rate limit, then succeeds', async () => {
    const { adapter, sleeps, retries } = setup([failure(429, { 'retry-after': '3' }), OK()]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(sleeps).toEqual([3000]);
    expect(retries).toEqual([{ attempt: 1, delayMs: 3000, reason: 'rate_limited' }]);
  });

  it('backs off exponentially through server errors, then succeeds', async () => {
    const { adapter, sleeps, requests } = setup([failure(503), failure(500), OK()]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(sleeps).toEqual([2000, 4000]);
    expect(requests).toHaveLength(3); // the SDK adds no retries of its own
  });

  it('gives up after the retry budget with a plain provider_unavailable error', async () => {
    const { adapter, requests } = setup(times(3, () => failure(503)));
    await expect(adapter.extract(input())).rejects.toMatchObject({
      name: 'ExtractionProviderError',
      code: 'provider_unavailable',
    });
    expect(requests).toHaveLength(3); // first try + 2 retries
  });

  it('honours maxRetries', async () => {
    const { adapter, requests } = setup([failure(503)], { maxRetries: 0 });
    await expect(adapter.extract(input())).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(requests).toHaveLength(1);
  });

  it('caps one delay at maxDelayMs', async () => {
    const { adapter, sleeps } = setup([failure(503), failure(503), OK()], {
      baseDelayMs: 10_000,
      maxDelayMs: 15_000,
    });
    await adapter.extract(input());
    expect(sleeps).toEqual([10_000, 15_000]);
  });

  it.each<[string, () => Step, OpenAiRetryEvent['reason']]>([
    ['a dropped connection', () => new TypeError('fetch failed'), 'unavailable'],
    [
      'a connection that times out',
      () => Object.assign(new Error('timed out'), { name: 'AbortError' }),
      'timeout',
    ],
    ['HTTP 408', () => failure(408), 'timeout'],
    ['HTTP 409', () => failure(409), 'unavailable'],
    ['a stream that ends early', () => sse([{ type: 'response.created' }]), 'unavailable'],
    [
      'an error event inside the stream',
      () => rawSse('event: error\ndata: {"type":"error","code":"server_error"}\n\n'),
      'unavailable',
    ],
    ['a failed response', () => failedWith('server_error'), 'unavailable'],
    ['a rate limit inside the stream', () => failedWith('rate_limit_exceeded'), 'rate_limited'],
  ])('retries %s', async (_name, step, reason) => {
    const { adapter, requests, retries } = setup([step(), OK()]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(requests).toHaveLength(2);
    expect(retries[0]?.reason).toBe(reason);
  });

  it('retries a stream that fails part-way through', async () => {
    const broken = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError('terminated'));
        },
      }),
      { status: 200 },
    );
    const { adapter, requests } = setup([broken, OK()]);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
    expect(requests).toHaveLength(2);
  });

  it('cuts off an answer that never finishes, and does not send the file again', async () => {
    const { adapter, requests } = setup([hangingAnswer()], { timeoutMs: 50 });
    await expect(adapter.extract(input())).rejects.toMatchObject({
      name: 'ExtractionProviderError',
      code: 'provider_timeout',
    });
    expect(requests).toHaveLength(1);
  });

  it('reports provider_timeout when it keeps timing out', async () => {
    const { adapter } = setup(times(3, () => failure(408)));
    await expect(adapter.extract(input())).rejects.toMatchObject({ code: 'provider_timeout' });
  });

  it('stops at once when the server asks for a longer wait than we allow', async () => {
    const { adapter, requests, sleeps } = setup([failure(429, { 'retry-after': '120' })]);
    await expect(adapter.extract(input())).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('stops retrying once the total time budget is spent', async () => {
    let clock = 0;
    const { adapter, requests } = setup(
      times(3, () => failure(503)),
      {
        timeoutMs: 5000,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      },
    );
    await expect(adapter.extract(input())).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(requests).toHaveLength(2); // the 2 s wait fits; the next 4 s wait would not
  });

  it('never allows one call more than four minutes, whatever it is configured with', async () => {
    let clock = 0;
    const { adapter, requests } = setup(
      times(3, () => failure(503, { 'retry-after': '1' })),
      {
        timeoutMs: 3_600_000,
        now: () => clock,
        sleep: async () => {
          clock += 420_000;
        },
      },
    );
    await failureOf(adapter.extract(input()));
    expect(requests).toHaveLength(1);
  });

  it.each([
    [400, 'provider_rejected'],
    [404, 'provider_rejected'],
    [413, 'provider_rejected'],
    [422, 'provider_rejected'],
    [401, 'provider_auth'],
    [403, 'provider_auth'],
  ])('does not retry HTTP %i (%s)', async (status, code) => {
    const { adapter, requests, sleeps } = setup([failure(status)]);
    await expect(adapter.extract(input())).rejects.toMatchObject({
      name: 'ExtractionProviderError',
      code,
    });
    expect(requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it.each([
    [{ type: 'insufficient_quota', code: 'insufficient_quota' }],
    [{ type: 'insufficient_quota', code: 'something_new' }],
    [{ code: 'credit_balance_exhausted' }],
    [{ code: 'project_spend_limit_exceeded' }],
  ])('does not retry a billing limit: %o', async (error) => {
    const { adapter, requests } = setup([failure(429, {}, error)]);
    await expect(adapter.extract(input())).rejects.toMatchObject({ code: 'provider_rejected' });
    expect(requests).toHaveLength(1);
  });

  it('runs at most maxConcurrent requests at once', async () => {
    let active = 0;
    let peak = 0;
    const slow = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return OK();
    };
    const { adapter } = setup(
      times(6, () => slow),
      { maxConcurrent: 2 },
    );
    await Promise.all(Array.from({ length: 6 }, () => adapter.extract(input())));
    expect(peak).toBe(2);
  });

  it('counts the wait for a free slot against the time allowed, and sends nothing late', async () => {
    let clock = 0;
    const first = async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      clock += 10_000;
      return OK();
    };
    const { adapter, requests } = setup([first], {
      maxConcurrent: 1,
      timeoutMs: 5000,
      now: () => clock,
    });
    const [a, b] = await Promise.allSettled([adapter.extract(input()), adapter.extract(input())]);
    expect(a.status).toBe('fulfilled');
    expect(b).toMatchObject({ status: 'rejected', reason: { code: 'provider_timeout' } });
    expect(requests).toHaveLength(1);
  });

  it('frees its slot after a failure, so later files are not blocked', async () => {
    const { adapter } = setup([failure(400), OK()], { maxConcurrent: 1 });
    await expect(adapter.extract(input())).rejects.toBeInstanceOf(ExtractionProviderError);
    await expect(adapter.extract(input())).resolves.toEqual({ packs: [] });
  });
});

// --- secrets -------------------------------------------------------------------------

describe('OpenAiExtraction secrets', () => {
  const echo = { message: `bad key ${KEY} for sk-leak`, code: `x-${KEY}` };

  it.each([
    ['rate limit exhausted', () => times(3, () => failure(429, {}, { message: echo.message }))],
    ['server error exhausted', () => times(3, () => failure(503, {}, echo))],
    ['key refused', () => [failure(401, {}, echo)]],
    ['request refused', () => [failure(400, {}, echo)]],
    ['network error', () => times(3, () => new TypeError(`fetch failed for ${KEY}`))],
    ['failed response', () => [failedWith(`invalid ${KEY}`)]],
  ])('never puts the key or a response body in an error: %s', async (_name, steps) => {
    const { adapter, retries, usage } = setup(steps());
    const error = await failureOf(adapter.extract(input()));
    const text = everythingAbout(error);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain('sk-leak');
    expect(JSON.stringify([retries, usage])).not.toContain(KEY);
  });

  it('never echoes a key or model it refuses to accept', () => {
    const make = (config: Partial<OpenAiExtractionConfig>) =>
      new OpenAiExtraction({ apiKey: KEY, model: 'gpt-6.2-sol', ...config });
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
    for (const model of ['', '../../etc', 'gpt 6', 'GPT-6', 'a/b']) {
      expect(() => make({ model })).toThrow(RangeError);
    }
    expect(() => make({})).not.toThrow();
  });
});
