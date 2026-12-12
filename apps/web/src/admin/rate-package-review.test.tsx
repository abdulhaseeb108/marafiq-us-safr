import type { HotelRateView, PublicUser, RatePackageDetail } from '@marafiq/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import i18n from '../i18n';
import en from '../locales/en.json';
import ur from '../locales/ur.json';

const PACK_ID = '64b7f0c2a1b2c3d4e5f60aaa';
const RATE_ID = '64b7f0c2a1b2c3d4e5f60bbb';
const DOC_ID = '64b7f0c2a1b2c3d4e5f60ccc';
const HOTEL_ID = '64b7f0c2a1b2c3d4e5f60ddd';
const OTHER_HOTEL_ID = '64b7f0c2a1b2c3d4e5f60eee';
const CONFIRM = `POST /admin/hotel-rates/${RATE_ID}/confirm-hotel`;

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

const row = (overrides: Partial<HotelRateView> = {}): HotelRateView => ({
  id: RATE_ID,
  packageId: PACK_ID,
  hotelId: 'h1',
  hotelName: 'Test Hotel',
  printed: {
    city: 'makkah',
    name: 'TEST HOTEL',
    aliases: [],
    distanceText: null,
    distanceMeters: null,
    transportText: null,
  },
  suggestedHotelId: null,
  suggestedHotelName: null,
  pricingMode: 'derived_per_person',
  roomPriceMinor: 120_000,
  perPersonMinor: { quint: null, quad: 30_000, triple: 40_000, double: 60_000 },
  flatNote: null,
  sourcePage: 1,
  sourceRow: 1,
  confidence: 0.99,
  edited: false,
  ...overrides,
});

const pack = (rate: HotelRateView) =>
  ({
    id: PACK_ID,
    supplierId: 's1',
    sourceDocumentId: DOC_ID,
    supplierName: 'Test supplier',
    packName: 'Test Pack',
    seasonLabel: null,
    nightFrom: '2027-05-03',
    nightTo: '2027-05-21',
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
    rates: [rate],
    replaceable: [],
    canRollback: false,
  }) satisfies Record<keyof RatePackageDetail, unknown>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const hotel = (id: string, canonicalName: string) => ({
  id,
  city: 'makkah',
  canonicalName,
  aliases: [],
});

/** Opens the review screen against a fake API; `extra` answers the writes. */
function open(
  rate: HotelRateView,
  extra: Record<string, (body: Record<string, unknown>) => Response> = {},
) {
  const routes: typeof extra = {
    'GET /auth/me': () => json(200, staff),
    [`GET /admin/rate-packages/${PACK_ID}`]: () => json(200, pack(rate)),
    [`GET /admin/source-documents/${DOC_ID}`]: () =>
      json(200, { id: DOC_ID, mimeType: 'application/pdf', fileName: 'sheet.pdf', packages: [] }),
    'GET /admin/hotels?limit=200': () =>
      json(200, {
        items: [hotel(HOTEL_ID, 'Alpha Towers'), hotel(OTHER_HOTEL_ID, 'Beta Palace')],
        page: 1,
        limit: 200,
        total: 2,
      }),
    ...extra,
  };
  const sent: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`;
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      if (key === CONFIRM) sent.push(body);
      return routes[key]?.(body) ?? json(401, { error: { code: 'unauthenticated', message: 'x' } });
    }),
  );
  render(
    <MemoryRouter initialEntries={[`/admin/rate-sheets/${PACK_ID}`]}>
      <App />
    </MemoryRouter>,
  );
  return { sent };
}

// Two one-off costs can each outlast the 1 s an element search waits on a busy
// machine: loading the staff screens (the app loads them on demand) and drawing
// the review screen for the first time. Pay both here, not inside the first test.
beforeAll(async () => {
  await import('./AdminRoutes');
  await i18n.changeLanguage('en');
  open(row());
  // Only this warm-up waits longer; every test keeps the default timeouts.
  await screen.findByRole('button', { name: 'Remove the row for Test Hotel' }, { timeout: 8000 });
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => vi.unstubAllGlobals());

describe('reading history on a rate row', () => {
  const history = (overrides: Partial<HotelRateView> = {}) =>
    row({
      // The model answers in SAR; the other two columns arrive in halalas.
      extracted: {
        pricingMode: 'derived_per_person',
        room: 1200,
        perPerson: { quint: 1200, quad: 66.67, triple: 400, double: 66.6667 },
        flatNote: null,
      },
      ingested: {
        pricingMode: 'derived_per_person',
        roomPriceMinor: 120_000,
        perPersonMinor: { quint: null, quad: 6667, triple: 40_000, double: null },
      },
      systemChanges: ['Quint SAR 1200 repeated the room price and was cleared.'],
      // Staff changed triple afterwards.
      perPersonMinor: { quint: null, quad: 6667, triple: 41_050, double: 60_000 },
      edited: true,
      ...overrides,
    });

  const cells = (table: HTMLElement, label: string) =>
    within(within(table).getByRole('rowheader', { name: label }).closest('tr')!)
      .getAllByRole('cell')
      .map((cell) => cell.textContent);

  it('shows what was read, stored and current in the same unit', async () => {
    open(history());
    const table = await screen.findByRole('table', { name: 'Reading history for Test Hotel' });

    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Model read', 'Stored when read', 'Current']);
    // 1200 SAR and 120000 halalas read the same: no factor of 100 anywhere.
    expect(cells(table, 'Room')).toEqual(['1,200', '1,200', '1,200']);
    expect(cells(table, 'Quint')).toEqual(['1,200', '—', '—']);
    // Halalas are kept, never cut off.
    expect(cells(table, 'Quad')).toEqual(['66.67', '66.67', '66.67']);
    // A staff edit changes only the current column.
    expect(cells(table, 'Triple')).toEqual(['400', '400', '410.50']);
    // A figure that is not a whole number of halalas is shown as returned.
    expect(cells(table, 'Double')).toEqual(['66.6667', '—', '600']);

    expect(screen.getByText('What the system changed')).toBeInTheDocument();
    expect(
      screen.getByText('Quint SAR 1200 repeated the room price and was cleared.'),
    ).toBeInTheDocument();
    expect(table.closest('details')).toHaveAttribute('open');
  });

  it('shows a negative model figure as returned instead of failing', async () => {
    open(
      history({
        extracted: {
          pricingMode: null,
          room: -5,
          perPerson: { quint: null, quad: null, triple: null, double: null },
          flatNote: null,
        },
      }),
    );
    const table = await screen.findByRole('table', { name: 'Reading history for Test Hotel' });
    expect(cells(table, 'Room')[0]).toBe('-5');
    expect(cells(table, 'Priced')[0]).toBe('—');
  });

  it('stays closed when the system changed nothing', async () => {
    open(history({ systemChanges: [] }));
    const table = await screen.findByRole('table', { name: 'Reading history for Test Hotel' });
    expect(table.closest('details')).not.toHaveAttribute('open');
    expect(screen.queryByText('What the system changed')).not.toBeInTheDocument();
  });

  it.each([
    ['null', { extracted: null, ingested: null, systemChanges: [] }],
    ['absent', {}],
  ])('is not shown when the extraction is %s', async (_label, overrides) => {
    open(row(overrides));
    expect(await screen.findByLabelText('Room price for Test Hotel')).toBeInTheDocument();
    expect(screen.queryByText('Compare with what was read')).not.toBeInTheDocument();
  });
});

const unlinked = row({
  hotelId: null,
  hotelName: null,
  printed: { ...row().printed, name: 'PRINTED NAME' },
  suggestedHotelId: HOTEL_ID,
  suggestedHotelName: 'Alpha Towers',
});
const linked = () => json(200, pack(row({ hotelName: 'Alpha Towers' })));
const refuseUnconfirmed = (body: Record<string, unknown>) =>
  body.confirmWeakMatch === true
    ? linked()
    : json(409, {
        error: {
          code: 'weak_name_match',
          message: 'x',
          fields: { printedName: 'PRINTED NAME', hotelName: 'Alpha Towers' },
        },
      });

describe('confirming a doubtful hotel link', () => {
  async function askToLink() {
    const ui = userEvent.setup();
    const yes = await screen.findByRole('button', { name: 'Yes, same hotel' });
    // The hotel list loads after the pack; the button waits for a chosen hotel.
    await screen.findByRole('option', { name: 'Alpha Towers (close match)' });
    await ui.click(yes);
    return ui;
  }

  it('asks first, then re-sends with confirmWeakMatch only after staff agree', async () => {
    const { sent } = open(unlinked, { [CONFIRM]: refuseUnconfirmed });
    const ui = await askToLink();

    const prompt = await screen.findByRole('alertdialog');
    expect(prompt).toHaveTextContent('“PRINTED NAME” does not look like “Alpha Towers”');
    expect(prompt).toHaveTextContent('Confirming links this row only');
    expect(sent).toEqual([{ action: 'map', hotelId: HOTEL_ID }]);

    await ui.click(within(prompt).getByRole('button', { name: 'Confirm for this row only' }));

    expect(await screen.findByLabelText('Room price for Alpha Towers')).toBeInTheDocument();
    expect(sent).toEqual([
      { action: 'map', hotelId: HOTEL_ID },
      { action: 'map', hotelId: HOTEL_ID, confirmWeakMatch: true },
    ]);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('sends nothing more when staff cancel', async () => {
    const { sent } = open(unlinked, { [CONFIRM]: refuseUnconfirmed });
    const ui = await askToLink();

    await ui.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it('drops the pending confirmation when another hotel is chosen', async () => {
    const { sent } = open(unlinked, { [CONFIRM]: refuseUnconfirmed });
    const ui = await askToLink();
    await screen.findByRole('alertdialog');

    await ui.selectOptions(
      screen.getByLabelText('This name is not a known hotel. Is it one of these?'),
      OTHER_HOTEL_ID,
    );

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Confirm for this row only' }),
    ).not.toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it('shows any other refusal as an ordinary error, with no confirm button', async () => {
    open(unlinked, {
      [CONFIRM]: () => json(409, { error: { code: 'hotel_already_in_pack', message: 'x' } }),
    });
    await askToLink();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That hotel already has a row in this pack.',
    );
    expect(
      screen.queryByRole('button', { name: 'Confirm for this row only' }),
    ).not.toBeInTheDocument();
  });
});

describe('keyboard focus around the confirmation', () => {
  const button = (name: string) => screen.getByRole('button', { name });

  /** Starts from the mapping list and reaches the button with the keyboard only. */
  async function askByKeyboard() {
    const ui = userEvent.setup();
    await screen.findByRole('option', { name: 'Alpha Towers (close match)' });
    screen.getByLabelText('This name is not a known hotel. Is it one of these?').focus();
    await ui.tab();
    expect(button('Yes, same hotel')).toHaveFocus();
    await ui.keyboard('{Enter}');
    const prompt = await screen.findByRole('alertdialog');
    await waitFor(() => expect(prompt).toHaveFocus());
    return { ui, prompt };
  }

  it('moves to the prompt, then tabs through Confirm and Cancel and back', async () => {
    open(unlinked, { [CONFIRM]: refuseUnconfirmed });
    const { ui, prompt } = await askByKeyboard();

    expect(prompt).toHaveAccessibleName(/does not look like/);
    expect(prompt).toHaveAccessibleDescription(/this row only/);
    await ui.tab();
    expect(button('Confirm for this row only')).toHaveFocus();
    await ui.tab();
    expect(button('Cancel')).toHaveFocus();
    await ui.tab({ shift: true });
    expect(button('Confirm for this row only')).toHaveFocus();
  });

  it.each([
    ['Enter on Cancel', '{Tab}{Tab}{Enter}'],
    ['Escape', '{Escape}'],
  ])('returns to "Yes, same hotel" after %s', async (_label, keys) => {
    const { sent } = open(unlinked, { [CONFIRM]: refuseUnconfirmed });
    const { ui } = await askByKeyboard();

    for (const key of keys.match(/\{\w+\}/g)!) {
      if (key === '{Tab}') await ui.tab();
      else await ui.keyboard(key);
    }

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(button('Yes, same hotel')).toHaveFocus();
    expect(sent).toHaveLength(1);
  });

  it('lands on the linked row after confirming, and Tab continues inside it', async () => {
    open(unlinked, { [CONFIRM]: refuseUnconfirmed });
    const { ui } = await askByKeyboard();
    await ui.tab();
    await ui.keyboard('{Enter}');

    const row = await screen.findByRole('listitem', { name: 'Alpha Towers' });
    await waitFor(() => expect(row).toHaveFocus());
    await ui.tab();
    expect(button('Remove the row for Alpha Towers')).toHaveFocus();
  });

  it('lands on the row, with the error shown, if confirming fails', async () => {
    open(unlinked, {
      [CONFIRM]: (body) =>
        body.confirmWeakMatch === true
          ? json(409, { error: { code: 'hotel_already_in_pack', message: 'x' } })
          : refuseUnconfirmed(body),
    });
    const { ui } = await askByKeyboard();
    await ui.tab();
    await ui.keyboard('{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That hotel already has a row in this pack.',
    );
    const row = screen.getByRole('listitem', { name: 'PRINTED NAME' });
    await waitFor(() => expect(row).toHaveFocus());
  });
});

describe('locale keys for the review screen', () => {
  const NEW_ERRORS = ['weak_name_match', 'scanner_not_configured', 'infected_document'] as const;

  it('has every new key in both English and Urdu', () => {
    for (const code of NEW_ERRORS) {
      expect(en.admin.errors[code]).toBeTruthy();
      expect(ur.admin.errors[code]).toBeTruthy();
      expect(ur.admin.errors[code]).not.toBe(en.admin.errors[code]);
    }
    for (const block of ['history', 'weakMatch'] as const) {
      expect(Object.keys(ur.admin.pack[block])).toEqual(Object.keys(en.admin.pack[block]));
    }
  });
});
