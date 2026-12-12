import type { PublicUser } from '@marafiq/shared';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../lib/api';
import { AuthProvider, useAuth } from './AuthContext';
import { IDLE_LIMIT_MS } from './idle';

const user = { id: '64b7f0c2a1b2c3d4e5f60718', role: 'admin' } as PublicUser;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const calls: string[] = [];
/** The access cookie has run out until a refresh is made. */
let expired = false;

beforeEach(() => {
  calls.length = 0;
  expired = false;
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`;
      calls.push(key);
      if (key === 'POST /auth/refresh') {
        expired = false;
        return json(200, { user });
      }
      if (key === 'POST /auth/logout') return new Response(null, { status: 204 });
      return expired ? json(401, { error: { code: 'unauthenticated' } }) : json(200, user);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('session renewal', () => {
  it('renews once for requests that expire together', async () => {
    expired = true;
    await Promise.all([api('/admin/a'), api('/admin/b'), api('/admin/c')]);
    expect(calls.filter((c) => c === 'POST /auth/refresh')).toHaveLength(1);
  });
});

describe('idle sign-out', () => {
  function Status() {
    const { state } = useAuth();
    return <p>{state.status === 'anonymous' && state.idle ? 'idle' : state.status}</p>;
  }
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  async function open() {
    vi.useFakeTimers();
    render(
      <AuthProvider>
        <Status />
      </AuthProvider>,
    );
    await wait(0);
  }
  const minutes = (n: number) => n * 60 * 1000;

  it('signs out after 20 minutes without activity', async () => {
    await open();
    await wait(IDLE_LIMIT_MS - minutes(1));
    expect(screen.getByText('authenticated')).toBeInTheDocument();
    await wait(minutes(2));
    expect(screen.getByText('idle')).toBeInTheDocument();
    expect(calls).toContain('POST /auth/logout');
  });

  it('stays signed in while the admin is working', async () => {
    await open();
    for (let i = 0; i < 4; i += 1) {
      await wait(minutes(15));
      window.dispatchEvent(new Event('keydown'));
    }
    expect(screen.getByText('authenticated')).toBeInTheDocument();
  });

  it('signs out a reopened browser that was left too long', async () => {
    localStorage.setItem('marafiq.admin.lastActivity', String(Date.now() - IDLE_LIMIT_MS - 1));
    await open();
    expect(screen.getByText('idle')).toBeInTheDocument();
    expect(calls).toContain('POST /auth/logout');
  });
});
