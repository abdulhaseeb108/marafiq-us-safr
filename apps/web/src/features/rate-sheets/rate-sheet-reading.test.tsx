/**
 * "Send to AI": what staff see from the click to the outcome. Every answer from the
 * server here is invented, and so is every name.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import i18n from '../../i18n';
import en from '../../locales/en.json';

const DOC = '64b7f0c2a1b2c3d4e5f600d1';
const LIST = 'GET /admin/source-documents?limit=50';
const EXTRACT = `POST /admin/source-documents/${DOC}/extract`;

const pack = (id: string, packName: string, status = 'needs_review') => ({
  id,
  packName,
  nightFrom: '2031-02-06',
  nightTo: '2031-02-26',
  status,
  version: 1,
  blockingCount: 0,
  warningCount: 0,
});
const OLD = pack('64b7f0c2a1b2c3d4e5f600a1', 'Invented pack (reading 1)');
const NEW = pack('64b7f0c2a1b2c3d4e5f600a2', 'Invented pack (reading 2)');

const sheet = (extractionStatus: string, packages: unknown[] = [], extra: object = {}) => ({
  id: DOC,
  supplierName: 'Fabricated Test Travel',
  fileName: 'made-up.pdf',
  mimeType: 'application/pdf',
  receivedAt: '2031-01-01T00:00:00.000Z',
  uploadedByName: null,
  extractionStatus,
  extractionError: null,
  extractionErrorCode: null,
  packages,
  ...extra,
});
const failed = { extractionError: 'a stored message', extractionErrorCode: 'read_failed' };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const paged = (items: unknown[]) => json(200, { items, page: 1, limit: 50, total: items.length });

/**
 * A fake API. `list` is what the sheet list shows now; sending to AI calls `onSend`,
 * which can change it.
 */
function open(
  first: unknown,
  onSend: (set: (next: unknown) => void) => Response | Promise<Response>,
) {
  const state = { list: first, sends: 0, listFails: false };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`;
      if (key === 'GET /auth/me') {
        return json(200, {
          id: '64b7f0c2a1b2c3d4e5f60718',
          email: 'ops@example.com',
          name: 'Test ops',
          role: 'ops',
          active: true,
          twoFactorEnabled: false,
          lastLoginAt: null,
          createdAt: '2026-11-11T00:00:00.000Z',
        });
      }
      if (key === 'GET /admin/suppliers?limit=100') return paged([]);
      if (key === LIST) {
        if (state.listFails) throw new TypeError('Failed to fetch');
        return paged([state.list]);
      }
      if (key === EXTRACT) {
        state.sends += 1;
        return onSend((next) => (state.list = next));
      }
      return json(404, { error: { code: 'not_found', message: 'x' } });
    }),
  );
  render(
    <MemoryRouter initialEntries={['/admin/rate-sheets']}>
      <App />
    </MemoryRouter>,
  );
  return state;
}

const sendButton = (name: string = en.admin.sheets.read) =>
  screen.findByRole('button', { name }, { timeout: 5000 });
const doneText = /Reading done at .+\. Check the draft\./;

beforeAll(async () => {
  await import('../../app/AdminRoutes');
});
beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => vi.unstubAllGlobals());

describe('sending a sheet to AI', () => {
  it('shows progress at once, then confirms with a link to the new draft', async () => {
    let answer: () => void = () => undefined;
    open(sheet('uploaded'), (set) => {
      return new Promise<Response>((resolve) => {
        answer = () => {
          set(sheet('needs_review', [NEW]));
          resolve(json(202, sheet('extracting')));
        };
      });
    });
    const ui = userEvent.setup();
    await ui.click(await sendButton());

    expect(screen.getByRole('status')).toHaveTextContent(en.admin.sheets.sending);
    expect(screen.queryByText(doneText)).not.toBeInTheDocument();
    answer();

    expect(await screen.findByText(doneText)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: `Open new draft “${NEW.packName}”` })).toHaveAttribute(
      'href',
      `/admin/rate-sheets/${NEW.id}`,
    );
    expect(screen.queryByText(en.admin.sheets.sending)).not.toBeInTheDocument();
  });

  it('does not confirm until the sheet is no longer being read', async () => {
    const state = open(sheet('uploaded'), (set) => {
      set(sheet('extracting'));
      return json(202, sheet('extracting'));
    });
    const ui = userEvent.setup();
    await ui.click(await sendButton());

    expect(await screen.findByText(en.admin.sheets.status.extracting)).toBeInTheDocument();
    expect(screen.queryByText(doneText)).not.toBeInTheDocument();
    state.list = sheet('needs_review', [NEW]);
    // The page refreshes by itself every 4 seconds.
    expect(await screen.findByText(doneText, {}, { timeout: 6000 })).toBeInTheDocument();
  }, 12_000);

  it('claims nothing if the refresh after the request fails, and catches up', async () => {
    const state: ReturnType<typeof open> = open(sheet('uploaded'), (set) => {
      set(sheet('needs_review', [NEW]));
      state.listFails = true;
      return json(202, sheet('extracting'));
    });
    const ui = userEvent.setup();
    await ui.click(await sendButton());

    expect(await screen.findByText(en.admin.errors.network_error)).toBeInTheDocument();
    expect(screen.queryByText(doneText)).not.toBeInTheDocument();
    expect(await sendButton()).toBeDisabled();
    state.listFails = false;
    expect(await screen.findByText(doneText, {}, { timeout: 6000 })).toBeInTheDocument();
  }, 12_000);

  it('shows the failure and no success, and a retry clears the old failure', async () => {
    let attempt = 0;
    open(sheet('uploaded'), (set) => {
      attempt += 1;
      set(attempt === 1 ? sheet('needs_review', [], failed) : sheet('needs_review', [NEW]));
      return json(202, sheet('extracting'));
    });
    const ui = userEvent.setup();
    await ui.click(await sendButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(en.admin.sheets.failure.read_failed);
    expect(screen.queryByText(doneText)).not.toBeInTheDocument();
    expect(screen.getByText(en.admin.sheets.status.read_failed)).toBeInTheDocument();
    expect(screen.queryByText(en.admin.sheets.status.needs_review)).toBeNull();

    const retry = await sendButton(en.admin.sheets.readAgain);
    expect(retry).toBeEnabled();
    await ui.click(retry);

    expect(await screen.findByText(doneText)).toBeInTheDocument();
    expect(screen.queryByText(en.admin.sheets.failure.read_failed)).not.toBeInTheDocument();
  });

  it('still says there is something to review if an older draft is left', async () => {
    open(sheet('needs_review', [OLD], failed), () => json(500, {}));

    expect(await screen.findByText(en.admin.sheets.status.needs_review)).toBeInTheDocument();
    expect(screen.queryByText(en.admin.sheets.status.read_failed)).toBeNull();
  });

  it('explains a request the server refuses, and lets staff try again', async () => {
    open(sheet('uploaded'), () =>
      json(409, { error: { code: 'extraction_in_progress', message: 'x' } }),
    );
    const ui = userEvent.setup();
    await ui.click(await sendButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      en.admin.errors.extraction_in_progress,
    );
    expect(screen.queryByText(en.admin.sheets.sending)).not.toBeInTheDocument();
    expect(await sendButton()).toBeEnabled();
  });

  it('sends once however fast the button is clicked', async () => {
    const state = open(sheet('uploaded'), () => new Promise<Response>(() => undefined));
    const ui = userEvent.setup();
    const send = await sendButton();
    await ui.dblClick(send);
    await ui.click(send);

    expect(send).toBeDisabled();
    expect(state.sends).toBe(1);
  });
});

describe('reading again when drafts exist', () => {
  const again = (set: (next: unknown) => void) => {
    set(sheet('needs_review', [NEW]));
    return json(202, sheet('extracting'));
  };

  it('asks first, and Cancel sends nothing', async () => {
    const state = open(sheet('needs_review', [OLD]), again);
    const ui = userEvent.setup();
    await ui.click(await sendButton(en.admin.sheets.readAgain));

    expect(screen.getByRole('group', { name: en.admin.sheets.replaceDrafts })).toBeInTheDocument();
    await ui.click(screen.getByRole('button', { name: en.admin.common.cancel }));

    expect(screen.queryByText(en.admin.sheets.replaceDrafts)).not.toBeInTheDocument();
    expect(state.sends).toBe(0);
    expect(screen.getByRole('link', { name: OLD.packName })).toBeInTheDocument();
  });

  it('Continue sends once and links only the new draft', async () => {
    const state = open(sheet('needs_review', [OLD]), again);
    const ui = userEvent.setup();
    await ui.click(await sendButton(en.admin.sheets.readAgain));
    await ui.click(screen.getByRole('button', { name: en.admin.sheets.replaceContinue }));

    expect(await screen.findByText(doneText)).toBeInTheDocument();
    await waitFor(() => expect(state.sends).toBe(1));
    expect(
      screen.getByRole('link', { name: `Open new draft “${NEW.packName}”` }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: `Open new draft “${OLD.packName}”` })).toBeNull();
  });
});

describe('a sheet that failed the malware scan', () => {
  const gone = () => {
    expect(screen.queryByRole('link', { name: en.admin.sheets.viewOriginal })).toBeNull();
    for (const name of [en.admin.sheets.read, en.admin.sheets.readAgain]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByRole('button', { name: en.admin.sheets.enterByHand })).toBeNull();
  };

  it('keeps a warning on the sheet and offers nothing to do with the file', async () => {
    open(sheet('uploaded', [], { infected: true }), () => json(500, {}));

    expect(await screen.findByRole('alert')).toHaveTextContent(en.admin.sheets.infected);
    expect(screen.queryByText(en.admin.sheets.status.uploaded)).toBeNull();
    gone();
  });

  it('shows the warning on the sheet once sending is refused for it', async () => {
    open(sheet('uploaded'), (set) => {
      set(sheet('uploaded', [], { infected: true }));
      return json(409, { error: { code: 'infected_document', message: 'x' } });
    });
    const ui = userEvent.setup();
    await ui.click(await sendButton());

    expect(await screen.findByText(en.admin.sheets.infected)).toBeInTheDocument();
    gone();
  });
});

describe('deleting a sheet', () => {
  const deletes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'DELETE');

  it('asks first, and Cancel deletes nothing', async () => {
    open(sheet('uploaded'), () => json(202, sheet('extracting')));
    const ui = userEvent.setup();
    await ui.click(await sendButton(en.admin.sheets.delete));

    expect(screen.getByText(en.admin.sheets.deleteConfirm)).toBeInTheDocument();
    await ui.click(screen.getByRole('button', { name: en.admin.common.cancel }));

    expect(screen.queryByText(en.admin.sheets.deleteConfirm)).not.toBeInTheDocument();
    expect(deletes()).toHaveLength(0);
  });

  it('deletes that sheet once it is confirmed', async () => {
    open(sheet('needs_review', [OLD]), () => json(202, sheet('extracting')));
    const ui = userEvent.setup();
    await ui.click(await sendButton(en.admin.sheets.delete));
    await ui.click(screen.getByRole('button', { name: en.admin.sheets.deleteContinue }));

    expect(deletes().map(([url]) => String(url))).toEqual([
      `/api/v1/admin/source-documents/${DOC}`,
    ]);
  });

  it('is not offered for a sheet whose prices are published', async () => {
    open(sheet('published', [pack(OLD.id, OLD.packName, 'published')]), () =>
      json(202, sheet('extracting')),
    );

    await screen.findByText('made-up.pdf', {}, { timeout: 5000 });
    expect(screen.queryByRole('button', { name: en.admin.sheets.delete })).not.toBeInTheDocument();
  });
});
