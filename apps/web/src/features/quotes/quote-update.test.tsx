/**
 * A quote holding a price that can no longer be used: what the customer and staff see.
 * Made-up data.
 */
import type { PublicQuoteView, PublicUser, QuoteDetail } from '@marafiq/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import i18n from '../../i18n';
import en from '../../locales/en.json';
import ur from '../../locales/ur.json';

const TOKEN = 'x'.repeat(43);
const QUOTE_ID = '64b7f0c2a1b2c3d4e5f6b001';

const line = {
  description: 'Made-up Lodge, double, 2 nights',
  supplier: 'Made-up Supplier',
  quantity: 4,
  unitAmountMinor: 10_000,
  currency: 'SAR' as const,
  notes: '',
  amountMinor: 40_000,
  amountMinorSAR: 40_000,
  amountMinorPKR: 3_000_000,
};

const publicQuote = (overrides: Partial<PublicQuoteView> = {}): PublicQuoteView => ({
  reference: 'MSF-2031-000001',
  version: 1,
  status: 'sent',
  travelerName: 'Test Traveler',
  lineItems: [line],
  exclusions: [],
  terms: '',
  fx: { rate: '75.00', effectiveAt: '2031-01-01T00:00:00.000Z' },
  totals: { totalMinorPKR: 3_000_000, totalMinorSAR: 40_000 },
  sentAt: '2031-01-01T00:00:00.000Z',
  expiresAt: '2031-02-01T00:00:00.000Z',
  acceptedAt: null,
  canAccept: true,
  needsUpdate: false,
  viaOlderLink: false,
  hasNewerVersion: false,
  ...overrides,
});

const staffQuote = (status: QuoteDetail['status'], affectedLines: number[]): QuoteDetail => ({
  id: QUOTE_ID,
  leadId: '64b7f0c2a1b2c3d4e5f6a001',
  reference: 'MSF-2031-000001',
  version: 1,
  status,
  lineItems: [line],
  exclusions: [],
  terms: '',
  fx: { rate: '75.00', effectiveAt: '2031-01-01T00:00:00.000Z' },
  totals: { totalMinorPKR: 3_000_000, totalMinorSAR: 40_000 },
  expiresAt: '2031-02-01T00:00:00.000Z',
  sentAt: null,
  acceptedAt: null,
  previousId: null,
  replacedById: null,
  history: [],
  missingFromCalculation: [],
  affectedLines,
});

const staff: PublicUser = {
  id: '64b7f0c2a1b2c3d4e5f60718',
  email: 'sales@example.com',
  name: 'Test sales',
  role: 'sales',
  active: true,
  twoFactorEnabled: false,
  lastLoginAt: null,
  createdAt: new Date('2026-11-11T00:00:00Z'),
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function open(path: string, routes: Record<string, () => Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`;
      return routes[key]?.() ?? json(404, { error: { code: 'not_found', message: 'x' } });
    }),
  );
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const openStaffQuote = (quote: QuoteDetail) =>
  open(`/admin/quotes/${QUOTE_ID}`, {
    'GET /auth/me': () => json(200, staff),
    [`GET /admin/quotes/${QUOTE_ID}`]: () => json(200, quote),
  });

// The staff screens load on demand and are slow to draw the first time. Paid once here.
beforeAll(async () => {
  await import('../../app/AdminRoutes');
  await i18n.changeLanguage('en');
  openStaffQuote(staffQuote('draft', []));
  await screen.findByRole('heading', { name: /MSF-2031-000001/ }, { timeout: 8000 });
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => vi.unstubAllGlobals());

describe('the customer’s quote page', () => {
  const GET = `GET /public/quotes/${TOKEN}`;
  const accept = () => screen.queryByRole('button', { name: en.quote.accept });

  it('offers no acceptance for a quote that needs updating, and no reason', async () => {
    open(`/q/${TOKEN}`, {
      [GET]: () => json(200, publicQuote({ canAccept: false, needsUpdate: true })),
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(en.quote.needsUpdate);
    expect(accept()).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/malware|infect|virus/i);
  });

  it('says the same when that is found only as the customer accepts', async () => {
    let found = false;
    open(`/q/${TOKEN}`, {
      [GET]: () => json(200, publicQuote(found ? { canAccept: false, needsUpdate: true } : {})),
      [`POST /public/quotes/${TOKEN}/accept`]: () => {
        found = true;
        return json(409, { error: { code: 'quote_needs_update', message: 'x' } });
      },
    });
    const ui = userEvent.setup();
    await ui.click(await screen.findByRole('button', { name: en.quote.accept }));
    await ui.click(screen.getByRole('button', { name: en.quote.acceptConfirm }));

    expect(await screen.findByText(en.quote.needsUpdate)).toBeInTheDocument();
    // Not the "may have expired or been replaced" message as well.
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText(en.quote.acceptFailed)).not.toBeInTheDocument();
    expect(accept()).not.toBeInTheDocument();
  });

  it('has its wording in Urdu too', () => {
    for (const key of ['needsUpdateTitle', 'needsUpdate'] as const) {
      expect(ur.quote[key]).not.toBe(en.quote[key]);
    }
    expect(Object.keys(ur.admin.quotes.affected)).toEqual(Object.keys(en.admin.quotes.affected));
  });
});

describe('the staff quote screen', () => {
  it.each([
    ['draft', 'Replace, save, send'],
    ['sent', 'Customer cannot accept'],
    ['accepted', 'tell the customer'],
    ['replaced', 'Do not reuse'],
  ] as const)('explains affected lines on a %s quote', async (status, words) => {
    openStaffQuote(staffQuote(status, [1]));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(words);
    expect(alert).toHaveTextContent(/ine\(s\) 1\b/);
  });

  it('shows no such warning when no line is affected', async () => {
    openStaffQuote(staffQuote('sent', []));

    await screen.findByRole('heading', { name: /MSF-2031-000001/ });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
