/**
 * Uploading and reviewing a sheet on a phone. The test environment cannot lay anything
 * out, so this covers behaviour: what is shown, left out or reachable. Made-up data.
 */
import type { HotelRateView, PublicUser } from '@marafiq/shared';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import i18n from '../i18n';
import en from '../locales/en.json';
import ur from '../locales/ur.json';

const PACK_ID = '64b7f0c2a1b2c3d4e5f60aaa';
const DOC_ID = '64b7f0c2a1b2c3d4e5f60ccc';

const staff: PublicUser = {
  id: '64b7f0c2a1b2c3d4e5f60718',
  email: 'ops@example.com',
  name: 'Test ops',
  role: 'ops',
  active: true,
  twoFactorEnabled: false,
  lastLoginAt: null,
  createdAt: new Date('2026-11-11T00:00:00Z'),
};

const rate = (id: string, name: string, overrides: Partial<HotelRateView> = {}): HotelRateView => ({
  id,
  packageId: PACK_ID,
  hotelId: id,
  hotelName: name,
  printed: {
    city: 'makkah',
    name,
    aliases: [],
    distanceText: null,
    distanceMeters: null,
    transportText: null,
  },
  suggestedHotelId: null,
  suggestedHotelName: null,
  pricingMode: 'derived_per_person',
  roomPriceMinor: 40_000,
  perPersonMinor: { quint: null, quad: 10_000, triple: null, double: null },
  flatNote: null,
  sourcePage: 1,
  sourceRow: 1,
  confidence: 0.99,
  edited: false,
  ...overrides,
});

const pack = (overrides: Record<string, unknown> = {}) => ({
  id: PACK_ID,
  supplierId: 's1',
  sourceDocumentId: DOC_ID,
  supplierName: 'Test supplier',
  packName: 'Test Pack',
  seasonLabel: null,
  nightFrom: '2031-01-01',
  nightTo: '2031-01-10',
  issueDate: null,
  effectiveFrom: null,
  currency: 'SAR',
  status: 'needs_review',
  version: 1,
  blockingCount: 0,
  warningCount: 0,
  publishedAt: null,
  publishedByName: null,
  supersedesId: null,
  validation: { blocking: [], warnings: [] },
  visa: {
    directPerPersonMinor: null,
    indirectByGroupSizeMinor: { '1': null, '2': null, '3': null, '4': null },
    infantMinor: null,
    appliesNote: null,
  },
  rates: [
    rate('r1', 'Quiet Hotel'),
    rate('r2', 'Doubtful Hotel', { confidence: 0.5 }),
    rate('r3', 'Kept Hotel', { keptFrom: { sourceDocumentId: 'old', issueDate: null } }),
  ],
  replaceable: [],
  canRollback: false,
  revision: 0,
  warningsFingerprint: null,
  ...overrides,
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const paged = (items: unknown[]) => json(200, { items, page: 1, limit: 50, total: items.length });

type Routes = Record<string, () => Response | Promise<Response>>;

function open(path: string, routes: Routes) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`;
      return routes[key]?.() ?? json(401, { error: { code: 'unauthenticated', message: 'x' } });
    }),
  );
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const review = (detail = pack(), mimeType = 'application/pdf') =>
  open(`/admin/rate-sheets/${PACK_ID}`, {
    'GET /auth/me': () => json(200, staff),
    [`GET /admin/rate-packages/${PACK_ID}`]: () => json(200, detail),
    [`GET /admin/source-documents/${DOC_ID}`]: () =>
      json(200, { id: DOC_ID, mimeType, fileName: 'sheet', packages: [] }),
    'GET /admin/hotels?limit=200': () => paged([]),
  });

/** Stands in for the browser's answer to "is this a phone-sized screen?". */
const screenIs = (size: 'phone' | 'wide') =>
  vi.stubGlobal('matchMedia', () => ({
    matches: size === 'phone',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

const row = (name: string) => screen.queryByRole('listitem', { name });

beforeAll(async () => {
  // Loading the staff screens the first time can outlast an element search.
  await import('./AdminRoutes');
  await i18n.changeLanguage('en');
  review();
  await screen.findByRole('button', { name: 'Remove the row for Quiet Hotel' }, { timeout: 8000 });
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => vi.unstubAllGlobals());

describe('reviewing on a phone', () => {
  it('leaves the PDF to the phone’s own viewer and offers a way back to Publish', async () => {
    screenIs('phone');
    review();

    expect(await screen.findByText(en.admin.pack.phoneOriginal)).toBeInTheDocument();
    expect(screen.queryByTitle(en.admin.pack.original)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.admin.pack.openOriginal })).toHaveAttribute(
      'href',
      `/api/v1/admin/source-documents/${DOC_ID}/file`,
    );
    expect(screen.getByRole('link', { name: en.admin.pack.goToPublish })).toHaveAttribute(
      'href',
      '#pack-actions',
    );
    expect(document.getElementById('pack-actions')).toContainElement(
      screen.getByRole('button', { name: en.admin.pack.publish }),
    );
  });

  it('still shows a photo of a sheet on the page', async () => {
    screenIs('phone');
    review(pack(), 'image/jpeg');

    expect(await screen.findByRole('img', { name: en.admin.pack.original })).toBeInTheDocument();
  });

  it('keeps the PDF beside the figures on a wide screen, with no extra bar', async () => {
    screenIs('wide');
    review();

    expect(await screen.findByTitle(en.admin.pack.original)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: en.admin.pack.goToPublish })).not.toBeInTheDocument();
  });

  it('offers no way to Publish on a pack that can no longer change', async () => {
    screenIs('phone');
    review(pack({ status: 'published' }));

    await screen.findByText(en.admin.pack.phoneOriginal);
    expect(screen.queryByRole('link', { name: en.admin.pack.goToPublish })).not.toBeInTheDocument();
  });

  it('can show only the rows to check, and all of them again', async () => {
    screenIs('phone');
    review();
    const ui = userEvent.setup();
    const only = await screen.findByRole('button', { name: 'Rows to check (2)' });
    expect(row('Quiet Hotel')).toBeInTheDocument();

    await ui.click(only);

    expect(only).toHaveAttribute('aria-pressed', 'true');
    expect(row('Quiet Hotel')).not.toBeInTheDocument();
    expect(row('Doubtful Hotel')).toBeInTheDocument();
    expect(row('Kept Hotel')).toBeInTheDocument();

    await ui.click(screen.getByRole('button', { name: 'All rows (3)' }));
    expect(row('Quiet Hotel')).toBeInTheDocument();
  });

  it('counts rows with a warning or a changed price, and says when none is marked', async () => {
    screenIs('phone');
    const prices = {
      pricingMode: 'derived_per_person',
      roomPriceMinor: 1,
      perPersonMinor: { quint: null, quad: null, triple: null, double: null },
      flatNote: null,
    };
    const visa = pack().visa;
    review(
      pack({
        rates: [rate('r1', 'Warned Hotel'), rate('r2', 'Changed Hotel'), rate('r3', 'Quiet Hotel')],
        validation: {
          blocking: [],
          warnings: [{ code: 'price_change', message: 'Check', path: 'rate:r1' }],
        },
        comparison: {
          with: { id: 'old', packName: 'Live', version: 1, issueDate: null },
          keepsMissing: true,
          rows: (['r2', 'r3'] as const).map((rateId) => ({
            rateId,
            name: rateId,
            city: 'makkah',
            status: rateId === 'r2' ? 'changed' : 'unchanged',
            before: prices,
            after: prices,
          })),
          visa: { status: 'unchanged', before: visa, after: visa },
        },
      }),
    );

    expect(await screen.findByRole('button', { name: 'Rows to check (2)' })).toBeInTheDocument();
    cleanup();
    review(pack({ rates: [rate('r3', 'Quiet Hotel')] }));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Rows to check (0)' }));
    expect(screen.getByText(en.admin.pack.filter.none)).toBeInTheDocument();
  });
});

describe('uploading on a phone', () => {
  it('says the file is being sent, and does not send it twice', async () => {
    let finish: (response: Response) => void = () => undefined;
    let uploads = 0;
    open('/admin/rate-sheets', {
      'GET /auth/me': () => json(200, staff),
      'GET /admin/suppliers?limit=100': () =>
        paged([{ id: 's1', name: 'Test supplier', active: true }]),
      'GET /admin/source-documents?limit=50': () => paged([]),
      'POST /admin/source-documents': () => {
        uploads += 1;
        return new Promise<Response>((resolve) => (finish = resolve));
      },
    });
    const ui = userEvent.setup();
    await ui.selectOptions(await screen.findByLabelText(en.admin.sheets.supplier), 's1');
    await ui.upload(
      screen.getByLabelText(en.admin.sheets.file),
      new File(['%PDF-1.4 made up'], 'made-up.pdf', { type: 'application/pdf' }),
    );

    await ui.click(screen.getByRole('button', { name: en.admin.sheets.upload }));

    const sending = screen.getByRole('button', { name: en.admin.sheets.uploading });
    expect(sending).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(en.admin.sheets.keepOpen);
    await ui.click(sending);
    expect(uploads).toBe(1);

    finish(json(201, {}));
    // The "keep this page open" note goes, and success is said only now.
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(en.admin.success.fileUploaded),
    );
    expect(screen.queryByText(en.admin.sheets.keepOpen)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.admin.sheets.upload })).toBeInTheDocument();
  });
});

describe('sending a sheet to AI', () => {
  const sheet = (extractionStatus: string, packages: unknown[] = []) => ({
    id: DOC_ID,
    supplierName: 'Test supplier',
    fileName: 'made-up.pdf',
    mimeType: 'application/pdf',
    receivedAt: '2031-01-01T00:00:00.000Z',
    uploadedByName: null,
    extractionStatus,
    extractionError: null,
    packages,
  });

  it('waits for the button, which says where the file goes', async () => {
    const asked: string[] = [];
    open('/admin/rate-sheets', {
      'GET /auth/me': () => json(200, staff),
      'GET /admin/suppliers?limit=100': () =>
        paged([{ id: 's1', name: 'Test supplier', active: true }]),
      'GET /admin/source-documents?limit=50': () => paged([sheet('uploaded')]),
      'POST /admin/source-documents': () => {
        asked.push('upload');
        return json(201, sheet('uploaded'));
      },
      [`POST /admin/source-documents/${DOC_ID}/extract`]: () => {
        asked.push('send to AI');
        return json(202, sheet('extracting'));
      },
    });
    const ui = userEvent.setup();
    const send = await screen.findByRole('button', { name: en.admin.sheets.read });
    expect(screen.getByText(en.admin.sheets.aiNotice)).toBeInTheDocument();

    await ui.selectOptions(screen.getByLabelText(en.admin.sheets.supplier), 's1');
    await ui.upload(
      screen.getByLabelText(en.admin.sheets.file),
      new File(['%PDF-1.4 made up'], 'made-up.pdf', { type: 'application/pdf' }),
    );
    await ui.click(screen.getByRole('button', { name: en.admin.sheets.upload }));
    await waitFor(() => expect(asked).toEqual(['upload']));

    await waitFor(() => expect(send).toBeEnabled());
    await ui.click(send);

    await waitFor(() => expect(asked).toEqual(['upload', 'send to AI']));
  });

  it('says nothing about sending where there is no button to send', async () => {
    open('/admin/rate-sheets', {
      'GET /auth/me': () => json(200, staff),
      'GET /admin/suppliers?limit=100': () => paged([]),
      'GET /admin/source-documents?limit=50': () => paged([sheet('extracting')]),
    });

    await screen.findByText('made-up.pdf');
    expect(screen.queryByText(en.admin.sheets.aiNotice)).not.toBeInTheDocument();
  });
});

describe('the new wording', () => {
  it('exists in Urdu too', () => {
    expect(Object.keys(ur.admin.pack.filter)).toEqual(Object.keys(en.admin.pack.filter));
    for (const key of ['uploading', 'keepOpen', 'read', 'readAgain', 'aiNotice'] as const) {
      expect(ur.admin.sheets[key]).not.toBe(en.admin.sheets[key]);
    }
    for (const key of ['phoneOriginal', 'goToPublish'] as const) {
      expect(ur.admin.pack[key]).not.toBe(en.admin.pack[key]);
    }
  });
});
