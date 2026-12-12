/**
 * What people are told when something goes wrong, or goes right. Every answer from the
 * server here is invented, and so is every name.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { AppErrorBoundary } from '../components/AppErrorBoundary';
import i18n from '../i18n';
import { api, ApiRequestError } from '../lib/api';
import { fieldErrors, fieldMessage } from '../lib/fieldMessages';
import en from '../locales/en.json';
import ur from '../locales/ur.json';

const LIBRARY_WORDING = /Too small|Too big|Invalid input|Invalid option|expected string/i;

const staff = {
  id: '64b7f0c2a1b2c3d4e5f60718',
  email: 'ops@example.com',
  name: 'Test ops',
  role: 'ops',
  active: true,
  twoFactorEnabled: false,
  lastLoginAt: null,
  createdAt: '2026-11-11T00:00:00.000Z',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const paged = (items: unknown[]) => json(200, { items, page: 1, limit: 50, total: items.length });
const refusal = (status: number, code: string, extra: object = {}) =>
  json(status, { error: { code, message: 'server text that must not be shown', ...extra } });
const offline = () => {
  throw new TypeError('Failed to fetch');
};

type Routes = Record<string, () => Response>;

function mockApi(routes: Routes) {
  const all: Routes = { 'GET /auth/me': () => json(200, staff), ...routes };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`;
      return (all[key] ?? (() => refusal(401, 'unauthenticated')))();
    }),
  );
}

function open(path: string, routes: Routes) {
  mockApi(routes);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

// The staff screens load on demand; pay for that once, outside any one test's time limit.
beforeAll(async () => {
  await import('./AdminRoutes');
});
beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => vi.unstubAllGlobals());

describe('field messages', () => {
  const t = () => i18n.t;

  it('asks for the supplier name in plain words', () => {
    expect(fieldMessage(t(), 'name', { rule: 'required' }, 'supplier')).toBe(
      'Please enter the supplier name before continuing.',
    );
  });

  it('says "select" for lists, "enter" for typed fields, and names limits', () => {
    expect(fieldMessage(t(), 'supplierId', { rule: 'required' })).toBe('Please select a supplier.');
    expect(fieldMessage(t(), 'originCity', { rule: 'required' })).toBe(
      'Please enter the departure city.',
    );
    expect(fieldMessage(t(), 'aliases.2', { rule: 'too_long', max: 160 })).toBe(
      'Please use 160 characters or fewer.',
    );
    expect(fieldMessage(t(), 'starRating', { rule: 'number_max', max: 5 })).toBe(
      'Please enter 5 or a lower number.',
    );
  });

  it('never quotes a stored-unit limit for money', () => {
    expect(
      fieldMessage(t(), 'lineItems.0.unitAmountMinor', { rule: 'number_max', max: 1_000_000_000 }),
    ).toBe('Please enter a valid amount.');
  });

  it('falls back to safe wording and ignores the server text', () => {
    const error = new ApiRequestError(400, 'validation_error', 'x', {
      name: 'Too small: expected string to have >=1 characters',
    });
    expect(fieldErrors(error, t())).toEqual({ name: en.validation.check });
    expect(fieldMessage(t(), 'name', { rule: 'a_rule_added_later' })).toBe(en.validation.check);
  });

  it('keeps other error details out of the form', () => {
    const duplicate = new ApiRequestError(409, 'duplicate_document', 'x', { existingId: 'abc' });
    expect(fieldErrors(duplicate, t())).toEqual({});
  });

  it('has Urdu wording for every English message', () => {
    for (const section of ['rules', 'fields'] as const) {
      expect(Object.keys(ur.validation[section])).toEqual(Object.keys(en.validation[section]));
    }
    expect(Object.keys(ur.admin.sheets.failure)).toEqual(Object.keys(en.admin.sheets.failure));
    expect(Object.keys(ur.admin.success)).toEqual(Object.keys(en.admin.success));
  });
});

describe('no answer from the server', () => {
  const caught = async (request: Promise<unknown>) =>
    ((await request.catch((error: unknown) => error)) as ApiRequestError).code;

  it('is a connection problem when reading', async () => {
    mockApi({ 'GET /admin/suppliers': offline });
    expect(await caught(api('/admin/suppliers'))).toBe('network_error');
  });

  it('is unconfirmed, never failed or done, when changing something', async () => {
    mockApi({ 'POST /admin/suppliers': offline });
    expect(await caught(api('/admin/suppliers', { method: 'POST', body: {} }))).toBe(
      'action_unconfirmed',
    );
  });

  it('is a connection problem for sign-in and price estimates, which are safe to repeat', async () => {
    mockApi({ 'POST /auth/login': offline, 'POST /public/calculate': offline });
    for (const path of ['/auth/login', '/public/calculate']) {
      expect(await caught(api(path, { method: 'POST', body: {}, retryOn401: false }))).toBe(
        'network_error',
      );
    }
  });
});

describe('Suppliers page', () => {
  const addSupplier = async () => {
    const ui = userEvent.setup();
    await ui.click(await screen.findByRole('button', { name: en.admin.suppliers.add }));
  };

  it('shows the plain message beside the name, not the validation text', async () => {
    open('/admin/suppliers', {
      'GET /admin/suppliers': () => paged([]),
      'POST /admin/suppliers': () =>
        refusal(400, 'validation_error', {
          fields: { name: 'Please check this field and try again.' },
          fieldRules: { name: { rule: 'required' } },
        }),
    });
    await addSupplier();

    expect(
      await screen.findByText('Please enter the supplier name before continuing.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(en.admin.suppliers.name)).toHaveAttribute('aria-invalid', 'true');
    expect(document.body.textContent).not.toMatch(LIBRARY_WORDING);
    expect(screen.queryByText(en.admin.success.supplierAdded)).not.toBeInTheDocument();
  });

  it('says a supplier was added only when the server accepted it', async () => {
    open('/admin/suppliers', {
      'GET /admin/suppliers': () => paged([]),
      'POST /admin/suppliers': () => json(201, {}),
    });
    await addSupplier();
    expect(await screen.findByRole('status')).toHaveTextContent(en.admin.success.supplierAdded);
  });

  it.each([
    ['a server fault', () => refusal(500, 'internal_error'), en.admin.errors.save_failed],
    ['no permission', () => refusal(403, 'forbidden'), en.admin.errors.forbidden],
    ['a lost connection', offline, en.admin.errors.action_unconfirmed],
  ])('explains %s and claims no success', async (_what, answer, expected) => {
    open('/admin/suppliers', {
      'GET /admin/suppliers': () => paged([]),
      'POST /admin/suppliers': answer,
    });
    await addSupplier();
    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('server text that must not be shown');
  });

  it('says loading failed instead of loading for ever', async () => {
    open('/admin/suppliers', { 'GET /admin/suppliers': offline });
    expect(await screen.findByRole('alert')).toHaveTextContent(en.admin.errors.network_error);
    expect(screen.queryByText(en.admin.common.loading)).not.toBeInTheDocument();
  });
});

describe('Rate sheets page', () => {
  const SHEETS = 'GET /admin/source-documents?limit=50';
  const SUPPLIERS = 'GET /admin/suppliers?limit=100';
  const sheet = (extractionErrorCode: string) => ({
    id: '64b7f0c2a1b2c3d4e5f600d1',
    supplierName: 'Fabricated Test Travel',
    fileName: 'made-up.pdf',
    receivedAt: '2026-11-12T00:00:00.000Z',
    uploadedByName: 'Test ops',
    extractionStatus: 'needs_review',
    extractionError: 'a stored message',
    extractionErrorCode,
    packages: [],
  });
  const suppliers = () => paged([{ id: 's1', name: 'Fabricated Test Travel', active: true }]);

  it.each(Object.entries(en.admin.sheets.failure))('explains %s', async (code, expected) => {
    open('/admin/rate-sheets', { [SUPPLIERS]: suppliers, [SHEETS]: () => paged([sheet(code)]) });
    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
  });

  it('gives an infected file a security warning, not advice to try again', async () => {
    open('/admin/rate-sheets', {
      [SUPPLIERS]: suppliers,
      [SHEETS]: () => paged([sheet('scan_infected')]),
    });
    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent('Security warning');
    expect(warning).toHaveTextContent('contact the administrator');
    expect(warning).not.toHaveTextContent(/try again/i);
  });

  it('does not claim there are no suppliers when the list failed to load', async () => {
    open('/admin/rate-sheets', { [SUPPLIERS]: offline, [SHEETS]: () => paged([]) });
    expect(await screen.findByText(en.admin.errors.suppliers_load_failed)).toBeInTheDocument();
    expect(screen.queryByText(en.admin.sheets.needSupplier)).not.toBeInTheDocument();
  });

  it('says what is missing before upload, and explains a refused file', async () => {
    open('/admin/rate-sheets', {
      [SUPPLIERS]: suppliers,
      [SHEETS]: () => paged([]),
      'POST /admin/source-documents': () => refusal(400, 'unsupported_file'),
    });
    expect(await screen.findByText(en.admin.sheets.selectSupplierFirst)).toBeInTheDocument();
    const ui = userEvent.setup();
    await ui.selectOptions(screen.getByLabelText(en.admin.sheets.supplier), 's1');
    expect(screen.getByText(en.admin.sheets.chooseFileFirst)).toBeInTheDocument();
    await ui.upload(
      screen.getByLabelText(en.admin.sheets.file),
      new File(['%PDF-1.4 made up'], 'made-up.pdf', { type: 'application/pdf' }),
    );
    await ui.click(screen.getByRole('button', { name: en.admin.sheets.upload }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(en.admin.errors.unsupported_file),
    );
    expect(screen.queryByText(en.admin.success.fileUploaded)).not.toBeInTheDocument();
  });
});

describe('a page that crashes', () => {
  it('says so and offers a reload, without the technical detail', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = (): never => {
      throw new Error('TypeError: cannot read properties of undefined');
    };
    render(
      <AppErrorBoundary>
        <Broken />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(en.crash.title);
    expect(screen.getByRole('button', { name: en.crash.reload })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('TypeError');
    quiet.mockRestore();
  });
});
