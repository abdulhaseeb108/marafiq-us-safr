import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyDrift, probeCompatibility } from './drift';

afterEach(() => vi.useRealTimers());

const base = {
  startedImage: 'image:1',
  currentImage: 'image:1',
  storedFingerprint: 'a',
  currentFingerprint: 'a',
};

describe('classifyDrift', () => {
  it('is none when image and settings match', () => {
    expect(classifyDrift(base)).toBe('none');
  });
  it('is env when only the settings differ', () => {
    expect(classifyDrift({ ...base, currentFingerprint: 'b' })).toBe('env');
  });
  it('is image when the image differs, whatever else differs', () => {
    expect(classifyDrift({ ...base, currentImage: 'image:2' })).toBe('image');
    expect(classifyDrift({ ...base, currentImage: 'image:2', currentFingerprint: 'b' })).toBe(
      'image',
    );
  });
  it('treats a missing startedImage as image drift', () => {
    expect(classifyDrift({ ...base, startedImage: undefined })).toBe('image');
  });
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const portReturning = (answer: () => Promise<Response> | Response) => ({
  fetch: vi.fn(async (_input: string, _init?: RequestInit) => answer()),
});

describe('probeCompatibility', () => {
  it('asks /api/v1/public/config with the current secret and no cookies', async () => {
    const port = portReturning(() => json(200, { languages: ['en'] }));
    await probeCompatibility(port, 'current-secret');
    const [url, init] = port.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://container/api/v1/public/config');
    expect(init.headers).toEqual({ 'X-Origin-Secret': 'current-secret' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.stringify(init)).not.toMatch(/cookie/i);
  });

  it('200 with a languages array is compatible', async () => {
    expect(
      await probeCompatibility(
        portReturning(() => json(200, { languages: [] })),
        's',
      ),
    ).toBe('compatible');
  });

  it('403 with error.code "forbidden" is incompatible', async () => {
    const port = portReturning(() => json(403, { error: { code: 'forbidden', message: 'no' } }));
    expect(await probeCompatibility(port, 's')).toBe('incompatible');
  });

  it.each([
    ['403, another code', () => json(403, { error: { code: 'nope' } })],
    ['403, no JSON', () => new Response('denied', { status: 403 })],
    ['500', () => json(500, { error: { code: 'forbidden' } })],
    ['503', () => json(503, {})],
    ['429', () => json(429, { error: { code: 'forbidden' } })],
    ['404', () => json(404, {})],
    ['200 without languages', () => json(200, { languages: 'en' })],
    ['200, null', () => json(200, null)],
    ['200, not JSON', () => new Response('ok')],
    ['a connection error', () => Promise.reject(new Error('refused'))],
  ])('%s is unknown', async (_name, answer) => {
    expect(await probeCompatibility(portReturning(answer), 's')).toBe('unknown');
  });

  it('a probe that never answers is unknown after 5 s, and is aborted', async () => {
    vi.useFakeTimers();
    const port = portReturning(() => new Promise<Response>(() => undefined));
    const pending = probeCompatibility(port, 's');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toBe('unknown');
    const init = port.fetch.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal?.aborted).toBe(true);
  });
});
