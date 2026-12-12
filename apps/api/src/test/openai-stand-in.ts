/**
 * Stands in for the OpenAI Responses API at the HTTP level, so tests run the real
 * SDK and adapter with no network, no key and no cost.
 */
const encoder = new TextEncoder();

/** Not a real key: it only has the shape of one. */
export const OPENAI_TEST_KEY = 'sk-proj-TEST-KEY-0123456789abcdefghijklmnop';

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

/** A raw SSE body, for answers that are deliberately malformed. */
export function rawSse(payload: string, chunkSize = 4096): Response {
  return new Response(streamOf(payload, chunkSize), {
    status: 200,
    headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req_test_1' },
  });
}

/** Events as the API frames them. Small chunk sizes split lines and characters. */
export function sse(events: { type: string }[], chunkSize = 4096): Response {
  return rawSse(
    events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
    chunkSize,
  );
}

export const USAGE = {
  input_tokens: 1200,
  input_tokens_details: { cached_tokens: 100 },
  output_tokens: 800,
  output_tokens_details: { reasoning_tokens: 300 },
  total_tokens: 2000,
};

export const finalEvent = (
  type: 'response.completed' | 'response.incomplete' | 'response.failed',
  response: Record<string, unknown> = {},
) => ({
  type,
  response: {
    id: 'resp_test',
    model: 'gpt-6.2-sol',
    status: type.slice('response.'.length),
    output: [],
    usage: USAGE,
    ...response,
  },
});

const message = (content: unknown[]) => ({ type: 'message', role: 'assistant', content });

/** A finished answer carrying this text. */
export function answer(text: string, chunkSize = 4096): Response {
  return sse(
    [
      { type: 'response.created' },
      finalEvent('response.completed', {
        output: [message([{ type: 'output_text', text, annotations: [] }])],
      }),
    ],
    chunkSize,
  );
}

export const jsonAnswer = (value: unknown): Response => answer(JSON.stringify(value));

export const refusal = (): Response =>
  sse([
    finalEvent('response.completed', {
      output: [message([{ type: 'refusal', refusal: 'I cannot help with that.' }])],
    }),
  ]);

export const incomplete = (reason: string, partial = '{"packs":['): Response =>
  sse([
    finalEvent('response.incomplete', {
      incomplete_details: { reason },
      output: [message([{ type: 'output_text', text: partial, annotations: [] }])],
    }),
  ]);

export const failedWith = (code: string): Response =>
  sse([finalEvent('response.failed', { error: { code, message: 'details' } })]);

/** An HTTP error. `error` is the body the API would send. */
export const failure = (
  status: number,
  headers: Record<string, string> = {},
  error: Record<string, unknown> = { message: 'nope' },
): Response =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** Response headers arrive, then nothing until the request is aborted. */
export const hangingAnswer =
  () =>
  async (init: RequestInit): Promise<Response> =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('event: response.created\n'));
          init.signal?.addEventListener('abort', () =>
            controller.error(new DOMException('aborted', 'AbortError')),
          );
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );

export type Step = Response | Error | ((init: RequestInit) => Promise<Response>);

export interface SentRequest {
  url: string;
  headers: Headers;
  body: string;
}

/** A fetch that answers from the queue and remembers what it was sent. */
export function fakeFetch(steps: Step[]): { fetchImpl: typeof fetch; requests: SentRequest[] } {
  const queue = [...steps];
  const requests: SentRequest[] = [];
  const fetchImpl = (async (url: string | URL | Request, init: RequestInit = {}) => {
    requests.push({
      url: String(url),
      headers: new Headers(init.headers),
      body: String(init.body),
    });
    const next = queue.shift();
    if (!next) throw new Error('the test queued no response for this call');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(init) : next;
  }) as typeof fetch;
  return { fetchImpl, requests };
}
