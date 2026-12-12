import type { FieldRule } from '@marafiq/shared';

/**
 * Fetch wrapper for the staff API. Auth lives in httpOnly cookies, so there is
 * no token handling here: the browser sends the cookies, and on a 401 we try
 * one silent refresh before giving up.
 */
export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fields?: Record<string, string>,
    public readonly fieldRules?: Record<string, FieldRule>,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

const BASE = '/api/v1';

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** A file upload. Sent as multipart; do not set `body` as well. */
  form?: FormData;
  body?: unknown;
  /** Set false for the auth endpoints themselves. */
  retryOn401?: boolean;
}

async function send(path: string, options: Options): Promise<Response> {
  const json = options.body !== undefined;
  return fetch(`${BASE}${path}`, {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    // For a form the browser sets the multipart header and boundary itself.
    headers: json ? { 'Content-Type': 'application/json' } : undefined,
    body: options.form ?? (json ? JSON.stringify(options.body) : undefined),
  });
}

let renewal: Promise<boolean> | null = null;

async function renew(): Promise<boolean> {
  // Another tab may have renewed while this one waited for its turn.
  if ((await send('/auth/me', {})).ok) return true;
  return (await send('/auth/refresh', { method: 'POST' })).ok;
}

/**
 * A refresh token works once: the server ends the whole sign-in if it sees one
 * twice. So requests that fail together share one renewal, and tabs take turns.
 */
function renewSession(): Promise<boolean> {
  renewal ??= (async () => {
    // Web Locks is missing in some old browsers and in the test DOM.
    const locks = (navigator as { locks?: LockManager }).locks;
    return locks ? await locks.request('marafiq-session-renewal', renew) : await renew();
  })().finally(() => {
    renewal = null;
  });
  return renewal;
}

/** Requests that change nothing staff or customers could lose track of. */
const SAFE_TO_REPEAT = /^\/(auth\/|public\/calculate)/;

/**
 * No answer came back. For a change, nobody can know whether the server made it, so
 * it must not be reported as failed (or as done).
 */
function noAnswer(path: string, method: Options['method'] = 'GET'): ApiRequestError {
  const unconfirmed = method !== 'GET' && !SAFE_TO_REPEAT.test(path);
  return new ApiRequestError(0, unconfirmed ? 'action_unconfirmed' : 'network_error', 'No answer');
}

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  let res: Response;
  try {
    res = await send(path, options);
    if (res.status === 401 && options.retryOn401 !== false) {
      if (await renewSession()) res = await send(path, options);
    }
  } catch {
    throw noAnswer(path, options.method);
  }
  if (res.status === 204) return undefined as T;

  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = (
      data as {
        error?: {
          code?: string;
          message?: string;
          fields?: Record<string, string>;
          fieldRules?: Record<string, FieldRule>;
        };
      } | null
    )?.error;
    throw new ApiRequestError(
      res.status,
      error?.code ?? 'unknown',
      error?.message ?? 'Request failed',
      error?.fields,
      error?.fieldRules,
    );
  }
  return data as T;
}
