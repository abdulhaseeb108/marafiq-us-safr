/**
 * Forwarding a request to the container with a limit on how long the container may take to
 * START answering. The limit covers the wait for response HEADERS only (upload time included):
 * it is cleared once the headers arrive, so a long download or a slow body is not cut off, and
 * a body that stalls after the headers is not covered either.
 */

const MIB = 1024 * 1024;

/** A request that sends a body of at least 1 MiB, or of unknown size, is treated as an upload. */
export function isLargeUpload(request: Request): boolean {
  if (request.method === 'GET' || request.method === 'HEAD' || request.body === null) return false;
  const length = request.headers.get('content-length');
  if (length === null || !/^\d+$/.test(length)) return true;
  return Number(length) >= MIB;
}

export function timeoutFor(request: Request, limits: { normal: number; upload: number }): number {
  return isLargeUpload(request) ? limits.upload : limits.normal;
}

/** Same JSON error shape as the API's own errors. */
export function gatewayTimeout(): Response {
  return new Response(
    JSON.stringify({
      error: { code: 'gateway_timeout', message: 'The server took too long to respond' },
    }),
    { status: 504, headers: { 'Content-Type': 'application/json' } },
  );
}

export class ForwardTimeoutError extends Error {
  constructor() {
    super('forwarded request timed out');
    this.name = 'ForwardTimeoutError';
  }
}

/**
 * Runs `send` and rejects with ForwardTimeoutError if the headers take longer than `ms`. The
 * abort signal is passed to `send`, but the race does not depend on it being honoured.
 */
export async function withHeaderTimeout(
  send: (signal: AbortSignal) => Promise<Response>,
  ms: number,
): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ForwardTimeoutError());
    }, ms);
  });
  try {
    return await Promise.race([send(controller.signal), expired]);
  } catch (error) {
    // `send` itself may reject because of the abort: report that as the timeout it was.
    if (controller.signal.aborted) throw new ForwardTimeoutError();
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer); // headers arrived (or failed): the rest of the body is not timed
  }
}
