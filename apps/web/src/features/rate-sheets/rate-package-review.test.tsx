import type { HotelRateView, PublicUser, RatePackageDetailResponse } from '@marafiq/shared';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import i18n from '../../i18n';
import en from '../../locales/en.json';
import ur from '../../locales/ur.json';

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
    revision: 3,
    warningsFingerprint: null,
    visaKeptFrom: null,
    comparison: null,
  }) satisfies Record<keyof RatePackageDetailResponse, unknown>;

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
  await import('../../app/AdminRoutes');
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

describe('what the sheet printed, kept apart from what was read', () => {
  const cells = {
    distance: '250 m',
    quint: '50',
    quad: '63',
    triple: '84',
    double: '125',
    room: '250',
    rowLabel: null,
  };
  const PATCH = `PATCH /admin/hotel-rates/${RATE_ID}`;
  const evidence = (overrides: Partial<HotelRateView> = {}) =>
    row({
      extracted: {
        cells,
        pricingMode: 'derived_per_person',
        room: 250,
        perPerson: { quint: 50, quad: 63, triple: 84, double: 125 },
        flatNote: null,
      },
      sourceEvidence: { derivedMode: 'derived_per_person', findings: [], resolved: true },
      priceOrigin: 'extracted',
      ...overrides,
    });
  /** A row the sheet marks ON BOOKING, for which the model also returned a price. */
  const onBooking = (overrides: Partial<HotelRateView> = {}) =>
    evidence({
      pricingMode: 'on_request',
      roomPriceMinor: null,
      perPersonMinor: { quint: null, quad: null, triple: null, double: null },
      extracted: {
        cells: {
          ...cells,
          distance: null,
          quint: null,
          quad: null,
          triple: null,
          double: null,
          room: null,
          rowLabel: 'ON BOOKING',
        },
        pricingMode: 'on_request',
        room: 300,
        perPerson: { quint: null, quad: null, triple: null, double: null },
        flatNote: null,
      },
      sourceEvidence: {
        derivedMode: 'on_request',
        findings: [
          {
            code: 'on_request_has_price',
            message:
              'The sheet says "ON BOOKING" for this row, but the reading returned a price (ROOM 300). That price was not stored.',
          },
        ],
        resolved: false,
      },
      ...overrides,
    });
  const panel = () => screen.findByRole('region', { name: 'Printed sheet cells for Test Hotel' });

  it('shows the printed cells by column, with the distance apart', async () => {
    open(evidence());
    const region = await panel();
    const table = within(region).getByRole('table', { name: 'Printed cells for Test Hotel' });
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(headers).toEqual(['Distance', 'Quint', 'Quad', 'Triple', 'Double', 'Room', 'Row label']);
    const values = within(table)
      .getAllByRole('cell')
      .map((c) => c.textContent);
    expect(values).toEqual(['250 m', '50', '63', '84', '125', '250', '—']);
    expect(region).toHaveTextContent('Prices read from the sheet.');
  });

  it('shows nothing for a row read before the printed cells were recorded', async () => {
    open(row());
    await screen.findByRole('button', { name: 'Remove the row for Test Hotel' });
    expect(screen.queryByRole('region', { name: /Printed sheet cells/ })).toBeNull();
  });

  it('lists what differs from the sheet in plain words, and keeps an ON BOOKING row on request', async () => {
    const bodies: Record<string, unknown>[] = [];
    open(onBooking(), {
      [PATCH]: (body) => {
        bodies.push(body);
        return json(
          200,
          pack(
            onBooking({
              sourceEvidence: { derivedMode: 'on_request', findings: [], resolved: true },
            }),
          ),
        );
      },
    });
    const ui = userEvent.setup();
    const region = await panel();
    expect(region).toHaveTextContent(
      'Differences from the printed sheet (these block publishing):',
    );
    expect(region).toHaveTextContent(
      'the reading returned a price (ROOM 300). That price was not stored.',
    );
    expect(region).toHaveTextContent('ON BOOKING');
    await ui.click(within(region).getByRole('button', { name: 'Keep as price on request' }));
    await waitFor(() =>
      expect(bodies).toEqual([
        { sourceReview: { resolution: 'keep_on_request' }, expectedRevision: 3 },
      ]),
    );
  });

  it('asks for a room price, a reason and an acknowledgement before giving an ON BOOKING row a price', async () => {
    const bodies: Record<string, unknown>[] = [];
    open(onBooking(), {
      [PATCH]: (body) => {
        bodies.push(body);
        return json(
          200,
          pack(
            onBooking({
              pricingMode: 'derived_per_person',
              roomPriceMinor: 30_000,
              priceOrigin: 'staff_confirmed',
            }),
          ),
        );
      },
    });
    const ui = userEvent.setup();
    const region = await panel();
    await ui.click(within(region).getByRole('button', { name: 'Give a staff price…' }));
    expect(region).toHaveTextContent('A price entered here is yours, not the supplier’s');

    await ui.click(within(region).getByRole('button', { name: 'Save staff price' }));
    expect(region).toHaveTextContent('Enter a room price, a reason of at least 5 characters');
    expect(bodies).toEqual([]);

    await ui.type(within(region).getByLabelText('Room'), '300');
    await ui.type(
      within(region).getByLabelText('Reason (for example, who quoted it and when)'),
      'Quoted by phone on 3 March',
    );
    await ui.click(within(region).getByRole('checkbox'));
    await ui.click(within(region).getByRole('button', { name: 'Save staff price' }));
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          pricingMode: 'derived_per_person',
          roomPriceMinor: 30_000,
          sourceReview: {
            resolution: 'staff_price',
            reason: 'Quoted by phone on 3 March',
            acknowledged: true,
          },
          expectedRevision: 3,
        },
      ]),
    );
  });

  it('opens the staff-price form, and sends nothing, when the mode of an ON BOOKING row is changed', async () => {
    const bodies: unknown[] = [];
    open(onBooking(), {
      [PATCH]: (body) => {
        bodies.push(body);
        return json(200, pack(onBooking()));
      },
    });
    const ui = userEvent.setup();
    const region = await panel();
    await ui.selectOptions(screen.getByLabelText('How Test Hotel is priced'), 'derived_per_person');
    expect(within(region).getByRole('button', { name: 'Save staff price' })).toBeInTheDocument();
    expect(bodies).toEqual([]);
  });

  it('says a staff-confirmed price is not on the sheet, and by whom and why', async () => {
    open(
      onBooking({
        pricingMode: 'derived_per_person',
        roomPriceMinor: 30_000,
        priceOrigin: 'staff_confirmed',
        sourceReview: {
          resolution: 'staff_price',
          reason: 'Quoted by phone on 3 March',
          byName: 'Test ops',
          at: '2026-11-13T05:00:00.000Z',
        },
        sourceEvidence: {
          derivedMode: 'on_request',
          findings: [],
          resolved: true,
        },
      }),
    );
    const region = await panel();
    expect(region).toHaveTextContent('Staff-confirmed price: not printed on the sheet.');
    expect(region).toHaveTextContent('Price given by Test ops: “Quoted by phone on 3 March”');
    expect(within(region).queryByRole('button', { name: 'Give a staff price…' })).toBeNull();
  });

  it('lets staff accept the printed cells when a figure differs, and sends that decision', async () => {
    const bodies: unknown[] = [];
    open(
      evidence({
        sourceEvidence: {
          derivedMode: 'derived_per_person',
          findings: [
            {
              code: 'room_cell_dropped',
              message: 'The ROOM cell prints "250", but the reading left ROOM empty.',
            },
          ],
          resolved: false,
        },
      }),
      {
        [PATCH]: (body) => {
          bodies.push(body);
          return json(200, pack(evidence()));
        },
      },
    );
    const ui = userEvent.setup();
    const region = await panel();
    expect(within(region).queryByRole('button', { name: 'Keep as price on request' })).toBeNull();
    await ui.click(within(region).getByRole('button', { name: en.admin.pack.source.accept }));
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          sourceReview: {
            resolution: 'accepted_source',
            reason: 'Compared with the original: the prices are correct.',
            inspectedOriginal: true,
          },
          expectedRevision: 3,
        },
      ]),
    );
  });

  it('offers accept when only the page check blocks the row, and no printed cell differs', async () => {
    const flagged = evidence({
      sourceEvidence: { derivedMode: 'derived_per_person', findings: [], resolved: true },
    });
    const bodies: unknown[] = [];
    open(flagged, {
      [`GET /admin/rate-packages/${PACK_ID}`]: () =>
        json(200, {
          ...pack(flagged),
          validation: {
            blocking: [
              { code: 'figure_from_other_page', message: 'Check it.', path: `rate:${RATE_ID}` },
            ],
            warnings: [],
          },
        }),
      [PATCH]: (body) => {
        bodies.push(body);
        return json(200, pack(flagged));
      },
    });
    const ui = userEvent.setup();
    const region = await panel();
    await ui.click(within(region).getByRole('button', { name: en.admin.pack.source.accept }));
    await waitFor(() =>
      expect(bodies).toMatchObject([
        { sourceReview: { resolution: 'accepted_source', inspectedOriginal: true } },
      ]),
    );
  });

  it('offers accept on a draft row with an unconfirmed price, and no next step once locked', async () => {
    const warned = evidence({
      sourceEvidence: { derivedMode: 'derived_per_person', findings: [], resolved: true },
    });
    const withWarning = (status: string) => () =>
      json(200, {
        ...pack(warned),
        status,
        validation: {
          blocking: [],
          warnings: [
            { code: 'figure_not_corroborated', message: 'Check it.', path: `rate:${RATE_ID}` },
          ],
        },
      });
    const path = `GET /admin/rate-packages/${PACK_ID}`;
    open(warned, { [path]: withWarning('needs_review') });
    const region = await panel();
    expect(within(region).getByRole('button', { name: en.admin.pack.source.accept })).toBeEnabled();
    cleanup();

    open(warned, { [path]: withWarning('published') });
    const locked = await panel();
    expect(within(locked).queryByRole('button', { name: en.admin.pack.source.accept })).toBeNull();
    expect(screen.queryByText(en.admin.pack.issueAction.figure_not_corroborated)).toBeNull();
  });

  it('for a row located on its page, draws the original row and sends the decision with its hash', async () => {
    const bodies: unknown[] = [];
    const located = onBooking({
      extracted: {
        ...(onBooking().extracted as NonNullable<HotelRateView['extracted']>),
        layout: { verdict: 'merged', page: 2, top: 400, bottom: 440, width: 1000, height: 1400 },
      },
    });
    const HASH = 'ab'.repeat(32);
    open(located, {
      [`GET /admin/hotel-rates/${RATE_ID}/source-inspection`]: () =>
        json(200, {
          inspection: {
            documentId: DOC_ID,
            documentSha256: 'cd'.repeat(32),
            page: 2,
            cropSha256: HASH,
          },
          cropPng: 'AAAA',
          pagePng: 'BBBB',
          fileUrl: `/api/v1/admin/source-documents/${DOC_ID}/file`,
        }),
      [PATCH]: (body) => {
        bodies.push(body);
        return json(200, pack(located));
      },
    });
    const ui = userEvent.setup();
    const region = await panel();
    const keep = within(region).getByRole('button', { name: 'Keep as price on request' });
    expect(keep).toBeDisabled(); // nothing can be decided before the original row is shown
    await ui.click(within(region).getByRole('button', { name: 'Check the original row' }));
    expect(await within(region).findByAltText('Original row Test Hotel')).toBeInTheDocument();
    expect(
      within(region).getByRole('link', { name: 'Open the original file' }),
    ).toBeInTheDocument();
    await ui.click(keep);
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          sourceReview: {
            resolution: 'keep_on_request',
            reason: 'Compared with the original: the sheet says ON BOOKING.',
            inspectedOriginal: true,
            inspection: { cropSha256: HASH },
          },
          expectedRevision: 3,
        },
      ]),
    );
  });
});

describe('names kept apart on a rate row', () => {
  it('shows the approved hotel, the name as read, the printed spelling and the whole printed text separately', async () => {
    open(
      row({
        hotelName: 'Approved Internal Hotel',
        printed: {
          ...row().printed,
          name: 'M MILLENNIUM DANA',
          sourceSpelling: 'M MILLENIUM DANA',
          sourceText: 'M MILLENNIUM DANA/OTHER TOWER',
          sharedWith: ['OTHER TOWER'],
        },
      }),
    );
    expect(await screen.findByText(/Approved Internal Hotel/)).toBeInTheDocument();
    expect(screen.getByText(/printed as “M MILLENNIUM DANA”/)).toBeInTheDocument();
    expect(screen.getByText(/Pages print it as: M MILLENIUM DANA/)).toBeInTheDocument();
    expect(
      screen.getByText(/Printed on the sheet as: M MILLENNIUM DANA\/OTHER TOWER/),
    ).toBeInTheDocument();
  });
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
    expect(sent).toEqual([{ action: 'map', hotelId: HOTEL_ID, expectedRevision: 3 }]);

    await ui.click(within(prompt).getByRole('button', { name: 'Confirm for this row only' }));

    expect(await screen.findByLabelText('Room price for Alpha Towers')).toBeInTheDocument();
    expect(sent).toEqual([
      { action: 'map', hotelId: HOTEL_ID, expectedRevision: 3 },
      { action: 'map', hotelId: HOTEL_ID, confirmWeakMatch: true, expectedRevision: 3 },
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
    // Tab moves on to the next control inside the same row.
    expect(row).toContainElement(document.activeElement as HTMLElement);
    expect(row).not.toHaveFocus();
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

describe('what staff reviewed is what gets sent', () => {
  const FIRST = 'a'.repeat(64);
  const SECOND = 'b'.repeat(64);
  const GET = `GET /admin/rate-packages/${PACK_ID}`;
  const PUBLISH = `POST /admin/rate-packages/${PACK_ID}/publish`;
  const PATCH = `PATCH /admin/hotel-rates/${RATE_ID}`;
  const warned = (fingerprint: string, message: string, revision = 3) => ({
    ...pack(row()),
    revision,
    warningsFingerprint: fingerprint,
    validation: { blocking: [], warnings: [{ code: 'low_confidence', message }] },
  });
  const refusal = (code: string) => () => json(409, { error: { code, message: 'x' } });
  const room = () => screen.findByLabelText('Room price for Test Hotel');
  const publishButton = () => screen.getByRole('button', { name: en.admin.pack.publish });

  it('publishes with the revision and the fingerprint of the warnings ticked', async () => {
    const bodies: unknown[] = [];
    open(row(), {
      [GET]: () => json(200, warned(FIRST, 'First warning')),
      [PUBLISH]: (body) => {
        bodies.push(body);
        return json(200, { ...warned(FIRST, 'First warning', 4), status: 'published' });
      },
    });
    const ui = userEvent.setup();
    await room();
    expect(publishButton()).toBeDisabled();
    await ui.click(screen.getByRole('checkbox'));
    await ui.click(publishButton());

    await waitFor(() =>
      expect(bodies).toEqual([{ expectedRevision: 3, acknowledgedWarnings: FIRST }]),
    );
  });

  it('says why Publish is off, until it can be pressed', async () => {
    open(row(), { [GET]: () => json(200, warned(FIRST, 'First warning')) });
    const ui = userEvent.setup();
    await room();

    expect(publishButton()).toHaveAccessibleDescription(en.admin.pack.publishTickBox);
    await ui.click(screen.getByRole('checkbox'));

    expect(screen.queryByText(en.admin.pack.publishTickBox)).not.toBeInTheDocument();
  });

  it('counts the problems that keep Publish off', async () => {
    const issue = (code: string) => ({ code, message: code, path: 'header' });
    open(row(), {
      [GET]: () =>
        json(200, {
          ...pack(row()),
          validation: { blocking: [issue('missing_dates'), issue('visa_missing')], warnings: [] },
        }),
    });
    await room();

    expect(publishButton()).toBeDisabled();
    expect(publishButton()).toHaveAccessibleDescription(
      en.admin.pack.publishBlocked_other.replace('{{count}}', '2'),
    );
  });

  it('stops and waits to be asked before reloading when the warnings have changed', async () => {
    let loads = 0;
    let publishes = 0;
    open(row(), {
      [GET]: () => {
        loads += 1;
        return json(
          200,
          loads === 1 ? warned(FIRST, 'First warning') : warned(SECOND, 'New warning'),
        );
      },
      [PUBLISH]: () => {
        publishes += 1;
        return refusal('warnings_changed')();
      },
    });
    const ui = userEvent.setup();
    await room();
    await ui.click(screen.getByRole('checkbox'));
    await ui.click(publishButton());

    expect(await screen.findByRole('alert')).toHaveTextContent('Warnings changed');
    expect(loads).toBe(1);
    expect(publishes).toBe(1);
    expect(publishButton()).toBeDisabled();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.queryByText('New warning')).not.toBeInTheDocument();

    await ui.click(screen.getByRole('button', { name: 'Reload the pack' }));

    expect((await screen.findAllByText('New warning')).length).toBeGreaterThan(0);
    // The earlier tick does not count for the new warnings.
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(publishButton()).toBeDisabled();
    expect(publishes).toBe(1);
  });

  it('puts the saved figure back when a change is refused', async () => {
    open(row(), { [PATCH]: refusal('rate_busy') });
    const ui = userEvent.setup();
    const box = await room();
    await ui.clear(box);
    await ui.type(box, '999');
    await ui.tab();

    expect(await screen.findByRole('alert')).toHaveTextContent('nothing saved');
    await waitFor(async () => expect(await room()).toHaveValue('1200'));
  });

  it('does not reload, or drop the tick, when the language is changed', async () => {
    let loads = 0;
    open(row(), {
      [GET]: () => {
        loads += 1;
        return json(200, warned(FIRST, 'First warning'));
      },
    });
    const ui = userEvent.setup();
    await room();
    await ui.click(screen.getByRole('checkbox'));

    await act(() => i18n.changeLanguage('ur'));

    expect(await screen.findByRole('button', { name: ur.admin.pack.publish })).toBeEnabled();
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(loads).toBe(1);
  });

  it("says so when its own change also returns someone else's", async () => {
    open(row(), { [PATCH]: () => json(200, { ...pack(row()), revision: 5 }) });
    const ui = userEvent.setup();
    const box = await room();
    await ui.clear(box);
    await ui.type(box, '999');
    await ui.tab();

    expect(await screen.findByRole('status')).toHaveTextContent('Someone else also changed');
  });

  it('shows what a rollback would restore, and sends exactly that once accepted', async () => {
    const bodies: unknown[] = [];
    const previousId = '64b7f0c2a1b2c3d4e5f60fff';
    open(row(), {
      [GET]: () => json(200, { ...pack(row()), status: 'published', canRollback: true }),
      [`${GET}/rollback-preview`]: () =>
        json(200, {
          revision: 3,
          previous: {
            id: previousId,
            revision: 7,
            packName: 'Earlier Pack',
            version: 1,
            nightFrom: '2027-05-03',
            nightTo: '2027-05-21',
            rowCount: 4,
          },
          blocking: [],
          warnings: [{ code: 'issue_date_old', message: 'Old sheet' }],
          warningsFingerprint: SECOND,
        }),
      [`POST /admin/rate-packages/${PACK_ID}/rollback`]: (body) => {
        bodies.push(body);
        return refusal('pack_changed')();
      },
    });
    const ui = userEvent.setup();
    await ui.click(await screen.findByRole('button', { name: en.admin.pack.rollback }));

    const review = await screen.findByRole('group', { name: 'Check before going back' });
    expect(review).toHaveTextContent('"Earlier Pack" version 1');
    expect(review).toHaveTextContent('Old sheet');
    const confirm = within(review).getByRole('button', { name: 'Go back to this version' });
    expect(confirm).toBeDisabled();
    expect(bodies).toEqual([]);

    await ui.click(within(review).getByRole('checkbox'));
    await ui.click(confirm);

    expect(await screen.findByRole('alert')).toHaveTextContent('nothing saved');
    expect(bodies).toEqual([
      { expectedRevision: 3, previousId, previousRevision: 7, acknowledgedWarnings: SECOND },
    ]);
  });
});

describe('a name that is already a listed hotel', () => {
  it('offers that hotel instead of adding it twice', async () => {
    open(
      row({ hotelId: null, hotelName: null, printed: { ...row().printed, name: 'beta  palace' } }),
    );

    expect(await screen.findByText(/already in your list/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.admin.pack.newHotel })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.admin.pack.sameHotel })).toBeEnabled();
  });
});

describe('going straight to the problems', () => {
  it('shows only the rows with a problem, or only the one picked', async () => {
    const bad = row();
    const good = row({ id: '64b7f0c2a1b2c3d4e5f60999', hotelName: 'Gamma Inn' });
    open(bad, {
      [`GET /admin/rate-packages/${PACK_ID}`]: () =>
        json(200, {
          ...pack(bad),
          rates: [bad, good],
          validation: {
            blocking: [{ code: 'bad_price', message: 'Price is wrong', path: `rate:${bad.id}` }],
            warnings: [],
          },
        }),
    });
    const ui = userEvent.setup();
    const box = await screen.findByRole('alert');
    expect(screen.getByRole('listitem', { name: 'Gamma Inn' })).toBeInTheDocument();

    await ui.click(within(box).getByRole('button', { name: /must be fixed/ }));
    expect(screen.queryByRole('listitem', { name: 'Gamma Inn' })).not.toBeInTheDocument();

    await ui.click(screen.getByRole('button', { name: en.admin.pack.filter.showAll }));
    expect(screen.getByRole('listitem', { name: 'Gamma Inn' })).toBeInTheDocument();

    await ui.click(within(box).getByRole('button', { name: /Price is wrong/ }));
    expect(screen.getByRole('status')).toHaveTextContent(en.admin.pack.filter.showing_row);
    expect(screen.queryByRole('listitem', { name: 'Gamma Inn' })).not.toBeInTheDocument();
  });
});

describe('correcting a published pack', () => {
  it('offers a button that opens the editable copy', async () => {
    let asked = 0;
    open(row(), {
      [`GET /admin/rate-packages/${PACK_ID}`]: () =>
        json(200, { ...pack(row()), status: 'published' }),
      [`POST /admin/rate-packages/${PACK_ID}/correction`]: () => {
        asked += 1;
        return json(200, { ...pack(row()), status: 'needs_review' });
      },
    });

    const ui = userEvent.setup();
    await ui.click(await screen.findByRole('button', { name: en.admin.pack.correct }));

    await waitFor(() => expect(asked).toBe(1));
  });
});

describe('updating the live prices with a new sheet', () => {
  const GET = `GET /admin/rate-packages/${PACK_ID}`;
  const EARLIER_DOC = '64b7f0c2a1b2c3d4e5f60abc';
  const prices = (roomPriceMinor: number) => ({
    pricingMode: 'derived_per_person' as const,
    roomPriceMinor,
    perPersonMinor: { quint: null, quad: 30_000, triple: null, double: null },
    flatNote: null,
  });
  const visa = {
    directPerPersonMinor: null,
    indirectByGroupSizeMinor: { '1': null, '2': null, '3': null, '4': null },
    infantMinor: null,
    appliesNote: null,
  };
  const comparison = {
    with: { id: 'old', packName: 'Live Pack', version: 1, issueDate: '2027-01-01' },
    keepsMissing: true,
    rows: [
      {
        rateId: RATE_ID,
        name: 'Test Hotel',
        city: 'makkah',
        status: 'changed',
        before: prices(110_000),
        after: prices(120_000),
      },
      {
        rateId: null,
        name: 'Gone Hotel',
        city: 'makkah',
        status: 'removed',
        before: prices(90_000),
        after: null,
      },
      {
        rateId: 'same',
        name: 'Quiet Hotel',
        city: 'madinah',
        status: 'unchanged',
        before: prices(80_000),
        after: prices(80_000),
      },
    ],
    visa: { status: 'kept', before: visa, after: visa },
  };

  it('shows old and new prices, what would be removed, and only counts the unchanged', async () => {
    open(row(), { [GET]: () => json(200, { ...pack(row()), comparison }) });

    const panel = await screen.findByRole('region', {
      name: 'What changes compared with "Live Pack"',
    });
    expect(panel).toHaveTextContent(en.admin.pack.compare.keeps);
    expect(panel).toHaveTextContent('Changed: 1');
    expect(panel).toHaveTextContent('Would be removed: 1');
    expect(panel).toHaveTextContent('Unchanged: 1');
    expect(panel).toHaveTextContent(/Live now: .*1100/);
    expect(panel).toHaveTextContent(/After publishing: .*1200/);
    expect(panel).toHaveTextContent('Gone Hotel');
    expect(panel).not.toHaveTextContent('Quiet Hotel');
    expect(panel).toHaveTextContent('not read from the new sheet, old prices kept');
    expect(within(panel).getByRole('link', { name: 'Go to row' })).toHaveAttribute(
      'href',
      `#rate-${RATE_ID}`,
    );
  });

  it('marks a kept price, links its sheet, and lets the hotel be added again', async () => {
    const kept = row({
      hotelId: HOTEL_ID,
      hotelName: 'Alpha Towers',
      keptFrom: { sourceDocumentId: EARLIER_DOC, issueDate: '2027-01-01' },
    });
    open(kept);

    const item = await screen.findByRole('listitem', { name: 'Alpha Towers' });
    expect(item).toHaveTextContent('Kept from an earlier sheet dated 2027-01-01.');
    expect(within(item).getByRole('link', { name: 'Open that sheet' })).toHaveAttribute(
      'href',
      `/api/v1/admin/source-documents/${EARLIER_DOC}/file`,
    );
    const add = screen.getByLabelText(en.admin.pack.addRow);
    expect(await within(add).findByRole('option', { name: /Alpha Towers/ })).toBeInTheDocument();
  });
});

describe('locale keys for the review screen', () => {
  const NEW_ERRORS = [
    'weak_name_match',
    'scanner_not_configured',
    'infected_document',
    'pack_changed',
    'warnings_changed',
    'rate_busy',
  ] as const;

  it('has every new key in both English and Urdu', () => {
    for (const code of NEW_ERRORS) {
      expect(en.admin.errors[code]).toBeTruthy();
      expect(ur.admin.errors[code]).toBeTruthy();
      expect(ur.admin.errors[code]).not.toBe(en.admin.errors[code]);
    }
    for (const block of [
      'history',
      'weakMatch',
      'rollbackReview',
      'compare',
      'kept',
      'source',
    ] as const) {
      expect(Object.keys(ur.admin.pack[block])).toEqual(Object.keys(en.admin.pack[block]));
    }
  });
});

describe('deciding what a joined hotel name means', () => {
  const INSPECT = `GET /admin/hotel-rates/${RATE_ID}/source-inspection`;
  const DECIDE = `POST /admin/hotel-rates/${RATE_ID}/name-decision`;
  const crop = 'a'.repeat(64);
  const file = 'b'.repeat(64);
  const joined = (decision: Partial<NonNullable<HotelRateView['nameDecision']>> = {}) =>
    row({
      hotelId: null,
      hotelName: null,
      printed: { ...row().printed, name: 'ALPHA/BETA' },
      nameDecision: {
        state: 'unresolved',
        staleReason: null,
        canDecide: true,
        printedText: 'ALPHA/BETA',
        nameAsRead: 'ALPHA/BETA',
        history: [],
        ...decision,
      },
    });
  const entry = {
    id: 'd1',
    decision: 'one_hotel' as const,
    hotels: [{ id: HOTEL_ID, name: 'Alpha Towers' }],
    reason: 'One entrance on the sheet',
    byName: 'Test ops',
    at: '2026-12-10T10:00:00.000Z',
    page: 1,
    cropSha256: crop,
    documentSha256: file,
    printedText: 'ALPHA/BETA',
  };
  const routes = (sent: unknown[]) => ({
    [INSPECT]: () =>
      json(200, {
        inspection: { documentId: DOC_ID, documentSha256: file, page: 1, cropSha256: crop },
        cropPng: '',
        pagePng: '',
        fileUrl: '/f',
      }),
    [DECIDE]: (body: Record<string, unknown>) => {
      sent.push(body);
      return json(200, pack(joined()));
    },
  });
  const panel = (name = 'ALPHA/BETA') =>
    screen.findByRole('region', { name: `Hotel name on this row: ${name}` });

  const evidence = { cropSha256: crop, documentSha256: file };

  it('records a shared price with one click on the matched hotels', async () => {
    const sent: unknown[] = [];
    open(joined({ names: ['ALPHA TOWERS', 'BETA PALACE'] }), routes(sent));
    const section = await panel();
    expect(within(section).getByText('Not decided')).toBeInTheDocument();
    expect(section).toHaveTextContent('Two hotels on one line');
    const user = userEvent.setup();
    const both = await within(section).findByRole('button', { name: 'One shared rate for both' });
    await waitFor(() => expect(both).toBeEnabled());
    await user.click(both);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      decision: 'shared',
      hotelIds: [HOTEL_ID, OTHER_HOTEL_ID],
      confirmShownTogether: true,
      confirmPriceApplies: true,
      reason: 'Admin checked the original row',
      inspection: evidence,
      expectedRevision: 3,
    });
  });

  it('records one hotel with one click', async () => {
    const sent: unknown[] = [];
    open(joined({ names: ['ALPHA TOWERS', 'BETA PALACE'] }), routes(sent));
    const section = await panel();
    const user = userEvent.setup();
    const only = await within(section).findByRole('button', { name: 'Only Alpha Towers' });
    await waitFor(() => expect(only).toBeEnabled());
    await user.click(only);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ decision: 'one_hotel', hotelId: HOTEL_ID });
  });

  it('lets staff pick other hotels when the names are not matched', async () => {
    const sent: unknown[] = [];
    open(joined(), routes(sent));
    const section = await panel();
    const user = userEvent.setup();
    const save = await within(section).findByRole('button', { name: 'Save the chosen hotel' });
    expect(save).toBeDisabled();
    await user.click(within(section).getByRole('checkbox', { name: 'Alpha Towers' }));
    await user.click(within(section).getByRole('checkbox', { name: 'Beta Palace' }));
    const many = within(section).getByRole('button', { name: 'Create a rate for each (2)' });
    await waitFor(() => expect(many).toBeEnabled());
    await user.click(many);
    await waitFor(() => expect(sent[0]).toMatchObject({ decision: 'each' }));
  });

  it('shows the history and lets a decision in force be undone', async () => {
    const sent: unknown[] = [];
    open(joined({ state: 'stale', staleReason: 'crop_changed', history: [entry] }), routes(sent));
    const section = await panel();
    expect(within(section).getByText('Out of date: decide again')).toBeInTheDocument();
    expect(within(section).getByRole('alert')).toHaveTextContent('no longer at the same place');
    expect(
      within(section).getByText('latest, no longer valid', { exact: false }),
    ).toBeInTheDocument();
    const user = userEvent.setup();
    const undo = await within(section).findByRole('button', { name: 'Undo the decision' });
    await waitFor(() => expect(undo).toBeEnabled());
    await user.click(undo);
    await waitFor(() => expect(sent[0]).toMatchObject({ decision: 'reversed' }));
  });

  it('explains a row that cannot be decided, in English and Urdu', async () => {
    open(joined({ canDecide: false }), {});
    const section = await panel();
    expect(section).toHaveTextContent(en.admin.pack.nameDecision.cannot);
    expect(within(section).queryByRole('button')).toBeNull();
    await act(() => i18n.changeLanguage('ur'));
    expect(screen.getByText(ur.admin.pack.nameDecision.cannot)).toBeInTheDocument();
    expect(Object.keys(ur.admin.pack.nameDecision)).toEqual(
      Object.keys(en.admin.pack.nameDecision),
    );
  });
});
