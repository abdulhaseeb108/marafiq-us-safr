import {
  PAKISTAN_AIRPORTS,
  type CalculationResult,
  type PublicConfig,
  type PublicHotel,
} from '@marafiq/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import i18n from '../i18n';
import en from '../locales/en.json';
import ur from '../locales/ur.json';
import { addDays, formatDay, todayInPakistan } from '../lib/format';
import { clearPublicCache } from '../hooks/usePublic';

const ARRIVAL = addDays(todayInPakistan(), 30);
const QILA = '64b7f0c2a1b2c3d4e5f60001';
const SALMIYA = '64b7f0c2a1b2c3d4e5f60002';
const PACK = '64b7f0c2a1b2c3d4e5f600a1';
const SUPPLIER = '64b7f0c2a1b2c3d4e5f600b1';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const config: PublicConfig = {
  languages: ['en', 'ur'],
  fx: { rate: '75.00', effectiveAt: new Date('2026-11-01T00:00:00Z') },
  markupApplied: false,
  showSupplierRates: true,
  responseTimeText: 'We usually reply within 24 hours.',
  departureCities: ['Islamabad', 'Lahore'],
};

const from = {
  supplierName: 'Waqar-e-Madina Group (WMT)',
  packName: 'Shawal',
  issueDate: '2026-10-27',
};
const hotels: PublicHotel[] = [
  {
    id: QILA,
    city: 'makkah',
    name: 'Qila Ajiyad',
    distanceMeters: 1100,
    distanceNote: '',
    transport: 'shuttle',
    ratesFrom: '2027-02-06',
    ratesTo: '2027-04-06',
    fromPerPerson: { ...from, minorSAR: 1900, minorPKR: 142_500 },
    fromPerRoom: null,
    onRequestOnly: false,
    rates: [],
  },
  {
    id: SALMIYA,
    city: 'madinah',
    name: 'Waqar Salmiya/Jood Marjan',
    distanceMeters: null,
    distanceNote: 'Near Bab Majidi',
    transport: 'walking',
    ratesFrom: '2027-02-06',
    ratesTo: '2027-04-06',
    fromPerPerson: { ...from, minorSAR: 3000, minorPKR: 225_000 },
    fromPerRoom: null,
    onRequestOnly: false,
    rates: [],
  },
];

const source = {
  packageId: PACK,
  version: 1,
  packName: 'Ramadan Pack 01',
  supplierId: SUPPLIER,
  supplierName: 'Waqar-e-Madina Group (WMT)',
  issueDate: '2026-10-27',
  nightFrom: '2027-02-06',
  nightTo: '2027-02-26',
};

/** T1 as the API returns it (docs/03 section 7). */
function t1Result(): CalculationResult {
  return {
    inputs: {
      departureCity: 'Islamabad',
      arrivalDate: ARRIVAL,
      flexibilityDays: 0,
      nightsMakkah: 3,
      nightsMadinah: 2,
      order: 'makkah_first',
      travelers: { adults: 4, children: 0, infants: 0 },
      rooms: [{ occupancy: 'quad', persons: 4 }],
      hotels: { makkah: QILA, madinah: SALMIYA },
      visa: 'direct',
      flight: 'estimate',
      extras: [],
    },
    rateVersionSnapshot: [
      { packageId: PACK, version: 1, supplierId: SUPPLIER, issueDate: '2026-10-27' },
    ],
    fx: { rate: '75.00', effectiveAt: new Date('2026-11-01T00:00:00Z') },
    markupPercent: 0,
    lineItems: [
      {
        kind: 'hotel',
        city: 'makkah',
        hotelId: QILA,
        hotelName: 'Qila Ajiyad',
        firstNight: ARRIVAL,
        lastNight: addDays(ARRIVAL, 2),
        nights: 3,
        occupancy: 'quad',
        persons: 4,
        rooms: 1,
        basis: 'per_person',
        unitMinorSAR: 5000,
        amountMinorSAR: 60_000,
        amountMinorPKR: 4_500_000,
        source,
        label: 'Qila Ajiyad, 3 nights × 4 persons × SAR 50',
      },
      {
        kind: 'hotel',
        city: 'madinah',
        hotelId: SALMIYA,
        hotelName: 'Waqar Salmiya/Jood Marjan',
        firstNight: addDays(ARRIVAL, 3),
        lastNight: addDays(ARRIVAL, 4),
        nights: 2,
        occupancy: 'quad',
        persons: 4,
        rooms: 1,
        basis: 'per_person',
        unitMinorSAR: 5400,
        amountMinorSAR: 43_200,
        amountMinorPKR: 3_240_000,
        source,
        label: 'Waqar Salmiya/Jood Marjan, 2 nights × 4 persons × SAR 54',
      },
      {
        kind: 'visa',
        visa: 'direct',
        persons: 4,
        unitMinorSAR: 55_000,
        amountMinorSAR: 220_000,
        amountMinorPKR: 16_500_000,
        source,
        label: 'Umrah visa (direct flight), 4 persons × SAR 550',
      },
    ],
    missing: [{ kind: 'flight', code: 'flight_no_estimate', message: 'Flight: request a quote' }],
    assumptions: [
      { code: 'visa_per_person_bus', message: 'Visa rates are per person…' },
      { code: 'rates_can_change', message: 'Rates can change without notice.' },
    ],
    exclusions: [
      { code: 'flights_missing', message: 'Flights (not priced in this estimate)' },
      { code: 'meals', message: 'Meals' },
    ],
    totals: {
      groupMinorSAR: 323_200,
      groupMinorPKR: 24_240_000,
      perPersonMinorSAR: 80_800,
      perPersonMinorPKR: 6_060_000,
      payingPersons: 4,
      isPartial: true,
      range: null,
    },
    calculatedAt: new Date('2026-11-13T10:00:00Z'),
    expiresAt: new Date('2026-11-16T10:00:00Z'),
    hash: 'a'.repeat(64),
    engineVersion: '1.0.0',
  };
}

type Handler = (init?: RequestInit) => Response;

function mockApi(routes: Record<string, Handler>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`;
    const handler = routes[key];
    return handler ? handler(init) : json(404, { error: { code: 'not_found', message: 'x' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const publicRoutes = (extra: Record<string, Handler> = {}) => ({
  'GET /public/config': () => json(200, config),
  'GET /public/hotels': () => json(200, { items: hotels }),
  ...extra,
});

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

/**
 * Fills the calculator for the worked example. This is setup, so each value is set in one
 * change: simulating every click and keypress took most of a test's time limit. Typing
 * into these fields is exercised by the tests that are about the fields.
 */
async function fillT1(ui: ReturnType<typeof userEvent.setup>) {
  fireEvent.change(await screen.findByRole('combobox', { name: 'Departure city' }), {
    target: { value: 'ISB' },
  });
  await ui.click(await screen.findByRole('option', { name: /Islamabad/ }));
  const enter = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  enter('Arrival date in Saudi Arabia', ARRIVAL.split('-').reverse().join('/'));
  enter('Nights in Makkah', '3');
  enter('Nights in Madinah', '2');
  await ui.click(screen.getByRole('radio', { name: /^Quad/ }));
  enter('Adults', '4');
  await screen.findByRole('option', { name: /Qila Ajiyad/ });
  await ui.selectOptions(screen.getByLabelText('Hotel in Makkah'), QILA);
  await ui.selectOptions(screen.getByLabelText('Hotel in Madinah'), SALMIYA);
}

// Drawing the calculator and searching it by role for the first time is much slower than
// every time after, and the first test paid for it: on a busy machine it ran close to, and
// past, its time limit. Paid here instead. Only this warm-up waits longer for the screen.
beforeAll(async () => {
  await i18n.changeLanguage('en');
  mockApi(publicRoutes());
  const warmUp = renderAt('/umrah');
  await screen.findByRole('button', { name: 'See my estimate' }, { timeout: 8000 });
  warmUp.unmount();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  clearPublicCache();
  window.localStorage.clear();
  window.sessionStorage.clear();
  await i18n.changeLanguage('en');
});

afterEach(() => vi.unstubAllGlobals());

describe('departure cities', () => {
  const openCities = async () =>
    userEvent.setup().click(await screen.findByRole('button', { name: 'Show all cities' }));
  const optionTexts = () =>
    within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .map((option) => option.textContent);

  it('lists every airport city with its code, even with no flight estimates', async () => {
    mockApi(
      publicRoutes({ 'GET /public/config': () => json(200, { ...config, departureCities: [] }) }),
    );
    renderAt('/umrah');
    await openCities();

    // The airports, plus "Other city".
    expect(optionTexts()).toHaveLength(PAKISTAN_AIRPORTS.length + 1);
    expect(screen.getByRole('option', { name: 'Karachi (KHI)' })).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'Islamabad / Rawalpindi (ISB)' }),
    ).toBeInTheDocument();
    expect(new Set(PAKISTAN_AIRPORTS.map((a) => a.code)).size).toBe(PAKISTAN_AIRPORTS.length);
    expect(new Set(PAKISTAN_AIRPORTS.map((a) => a.city)).size).toBe(PAKISTAN_AIRPORTS.length);
  });

  it('keeps a city staff added, without repeating a listed one', async () => {
    mockApi(
      publicRoutes({
        'GET /public/config': () =>
          json(200, { ...config, departureCities: [' lahore ', 'Invented Town'] }),
      }),
    );
    renderAt('/umrah');
    await openCities();

    expect(await screen.findByRole('option', { name: /Invented Town/ })).toBeInTheDocument();
    expect(optionTexts().filter((text) => /lahore/i.test(text ?? ''))).toEqual([
      'Lahore (LHE)Flight estimate',
    ]);
  });
});

describe('Umrah calculator', () => {
  it('sends the trip and shows T1: itemised, partial, PKR with SAR beside', async () => {
    let sent: unknown;
    mockApi(
      publicRoutes({
        'POST /public/calculate': (init) => {
          sent = JSON.parse(String(init?.body));
          return json(200, t1Result());
        },
      }),
    );
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));

    const heading = await screen.findByRole('heading', { name: 'Your estimate' });
    expect(heading).toHaveFocus();
    expect(sent).toMatchObject({
      departureCity: 'Islamabad',
      arrivalDate: ARRIVAL,
      nightsMakkah: 3,
      nightsMadinah: 2,
      travelers: { adults: 4, children: 0, infants: 0 },
      rooms: [{ occupancy: 'quad', persons: 4 }],
      hotels: { makkah: QILA, madinah: SALMIYA },
      visa: 'direct',
      flight: 'estimate',
    });

    const result = heading.closest('section') as HTMLElement;
    expect(within(result).getByText('Estimate for priced items only')).toBeInTheDocument();
    expect(within(result).getByText('Total for priced items')).toBeInTheDocument();
    expect(within(result).getByText('PKR 242,400')).toBeInTheDocument();
    expect(within(result).getByText('SAR 3,232')).toBeInTheDocument();
    expect(within(result).getByText('PKR 60,600')).toBeInTheDocument();
    expect(within(result).getByText('SAR 808')).toBeInTheDocument();
    expect(within(result).getByText('3 nights', { exact: false })).toBeInTheDocument();
    expect(
      within(result).getAllByText(
        /Waqar-e-Madina Group \(WMT\), Ramadan Pack 01, pack dates 6 Feb 2027 to 26 Feb 2027, sheet dated 27 Oct 2026/,
      ),
    ).toHaveLength(3);
    // The missing flight is "Request a quote" and not part of the total.
    const missing = within(result).getByRole('heading', { name: 'Not priced yet' })
      .nextElementSibling as HTMLElement;
    expect(missing).toHaveTextContent('Flight');
    expect(missing).toHaveTextContent('Request a quote');
    expect(within(result).getAllByText('Rates can change without notice.').length).toBeGreaterThan(
      0,
    );
    expect(within(result).getByText(/Valid until/)).toBeInTheDocument();
  });

  it('shows check-out as the morning after the last night', async () => {
    mockApi(publicRoutes({ 'POST /public/calculate': () => json(200, t1Result()) }));
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    const result = (await screen.findByRole('heading', { name: 'Your estimate' })).closest(
      'section',
    ) as HTMLElement;
    // The first stay's last night is ARRIVAL + 2, so the guest leaves on ARRIVAL + 3.
    const checkOut = formatDay(addDays(ARRIVAL, 3), 'en');
    expect(
      within(result).getByText(
        `3 nights: check-in ${formatDay(ARRIVAL, 'en')}, check-out ${checkOut}`,
      ),
    ).toBeInTheDocument();
  });

  it('asks for a departure city before estimating a flight', async () => {
    const fetchMock = mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/umrah');
    await ui.click(await screen.findByRole('button', { name: 'See my estimate' }));

    const summary = await screen.findByRole('alert');
    expect(
      within(summary).getByRole('link', { name: /Choose your departure city/ }),
    ).toHaveAttribute('href', '#f-departureCity');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    await ui.click(screen.getByRole('radio', { name: /I will arrange flights/ }));
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    expect(screen.queryByRole('link', { name: /Choose your departure city/ })).toBeNull();
  });

  it('puts SAR first when the currency switch says SAR', async () => {
    mockApi(publicRoutes({ 'POST /public/calculate': () => json(200, t1Result()) }));
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.selectOptions(screen.getByRole('combobox', { name: en.site.currency }), 'SAR');
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    const total = (await screen.findByText('Total for priced items')).parentElement as HTMLElement;
    const amounts = within(total)
      .getAllByText(/^(SAR|PKR) /)
      .map((el) => el.textContent);
    expect(amounts).toEqual(['SAR 3,232', 'PKR 242,400']);
    expect(screen.getByRole('combobox', { name: en.site.currency })).toHaveTextContent('SAR');
  });

  it('shows USD first, marked approximate, using the rate saved with the estimate', async () => {
    const priced = { ...t1Result(), fx: { ...t1Result().fx, usdRate: '280' } };
    mockApi(publicRoutes({ 'POST /public/calculate': () => json(200, priced) }));
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.selectOptions(screen.getByRole('combobox', { name: en.site.currency }), 'USD');
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    const total = (await screen.findByText('Total for priced items')).parentElement as HTMLElement;
    expect(within(total).getByText('USD 865.71')).toBeInTheDocument();
    expect(within(total).getByText('PKR 242,400 · SAR 3,232')).toBeInTheDocument();
    expect(screen.getByText(/USD amounts are approximate.*1 USD = PKR 280/)).toBeInTheDocument();
  });

  it('keeps PKR and SAR and says so when no USD rate is set', async () => {
    mockApi(publicRoutes({ 'POST /public/calculate': () => json(200, t1Result()) }));
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.selectOptions(screen.getByRole('combobox', { name: en.site.currency }), 'USD');
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    const total = (await screen.findByText('Total for priced items')).parentElement as HTMLElement;
    expect(within(total).getByText('PKR 242,400')).toBeInTheDocument();
    expect(within(total).queryByText(/^USD /)).toBeNull();
    expect(screen.getByText(en.site.usdUnavailable)).toBeInTheDocument();
  });

  it('switches between the bright and dark theme and remembers it', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/');
    const toggle = screen.getByRole('button', { name: en.site.darkTheme });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await ui.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('msf.theme')).toBe('dark');
    await ui.click(toggle);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('shows the result in Urdu, right to left', async () => {
    mockApi(publicRoutes({ 'POST /public/calculate': () => json(200, t1Result()) }));
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.click(screen.getByRole('button', { name: /^Language:/ }));
    await ui.click(screen.getByRole('menuitemradio', { name: /اردو/ }));
    await ui.click(screen.getByRole('button', { name: ur.calc.calculate }));

    expect(await screen.findByRole('heading', { name: ur.calc.resultTitle })).toBeInTheDocument();
    expect(screen.getByText(ur.calc.partialLabel)).toBeInTheDocument();
    const result = screen
      .getByRole('heading', { name: ur.calc.resultTitle })
      .closest('section') as HTMLElement;
    expect(within(result).getByText(ur.calc.notes.flight_no_estimate)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('lists problems before sending, with links to the fields', async () => {
    const fetchMock = mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/umrah');
    const adults = await screen.findByLabelText('Adults');
    await ui.clear(adults);
    await ui.type(adults, '49');
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveFocus();
    expect(within(summary).getByRole('link', { name: 'Choose your arrival date' })).toHaveAttribute(
      'href',
      '#f-arrivalDate',
    );
    expect(
      within(summary).getByRole('link', { name: /do not have enough beds/ }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Arrival date in Saudi Arabia')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('words the fields the server refuses, without showing its own text', async () => {
    mockApi(
      publicRoutes({
        'POST /public/calculate': () =>
          json(400, {
            error: {
              code: 'validation_error',
              message: 'Please check the highlighted fields',
              fields: { arrivalDate: 'Invalid ISO date' },
              fieldRules: { arrivalDate: { rule: 'date_past' } },
            },
          }),
      }),
    );
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Please choose today or a later date.');
    expect(summary).not.toHaveTextContent('Invalid ISO date');
  });

  it('asks for a quote instead of guessing when prices are unavailable', async () => {
    mockApi(
      publicRoutes({
        'POST /public/calculate': () =>
          json(503, { error: { code: 'prices_unavailable', message: 'x' } }),
      }),
    );
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Prices are not available right now',
    );
    expect(screen.queryByRole('heading', { name: 'Your estimate' })).not.toBeInTheDocument();
  });

  it('"Request a quote" opens the request form with the trip attached', async () => {
    mockApi(publicRoutes({ 'POST /public/calculate': () => json(200, t1Result()) }));
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    await screen.findByRole('heading', { name: 'Your estimate' });
    await ui.click(screen.getByRole('button', { name: 'Request a quote' }));

    expect(
      await screen.findByRole('heading', { name: 'Request a quote', level: 1 }),
    ).toBeInTheDocument();
    const trip = screen
      .getByRole('heading', { name: 'Your trip' })
      .closest('section') as HTMLElement;
    expect(trip).toHaveTextContent('Makkah 3 nights · Madinah 2 nights');
    expect(trip).toHaveTextContent('PKR 242,400 (SAR 3,232)');
  });

  it('adds rooms by itself when there are more people than beds', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/umrah');
    const roomTypes = () => screen.getAllByRole('group', { name: 'Room type' });
    expect(await screen.findAllByRole('group', { name: 'Room type' })).toHaveLength(1);
    expect(screen.queryByLabelText('People in this room')).not.toBeInTheDocument();
    expect(screen.queryByText(/People placed in rooms/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Adults'), { target: { value: '4' } });
    expect(roomTypes()).toHaveLength(2);
    await ui.click(screen.getAllByRole('radio', { name: /^Quad/ })[0] as HTMLElement);
    expect(roomTypes()).toHaveLength(1);
    await ui.click(screen.getByRole('button', { name: 'Add a room' }));
    expect(roomTypes()).toHaveLength(2);
    await ui.click(screen.getByRole('button', { name: 'Remove room 2' }));
    expect(roomTypes()).toHaveLength(1);
  });

  it('asks whether each child needs a bed, and only gives rooms to those who do', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/umrah');
    expect(screen.queryByRole('group', { name: 'Child 1' })).not.toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText('Children'), { target: { value: '1' } });
    const child = screen.getByRole('group', { name: 'Child 1' });
    expect(within(child).getByRole('radio', { name: 'Needs a bed' })).toBeChecked();
    expect(screen.getAllByRole('group', { name: 'Room type' })).toHaveLength(2);
    await ui.click(within(child).getByRole('radio', { name: 'No bed' }));
    expect(screen.getAllByRole('group', { name: 'Room type' })).toHaveLength(1);
  });

  it('does not accept more than 2 infants', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/umrah');
    const infants = await screen.findByLabelText('Infants');
    expect(infants).toHaveAttribute('max', '2');
    fireEvent.change(infants, { target: { value: '3' } });
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    expect(screen.getAllByText('At most 2 infants').length).toBeGreaterThan(0);
  });
});

describe('public pages', () => {
  it('home links to the calculator; the phone menu opens and closes', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/');
    expect(screen.getByRole('link', { name: 'Start the Umrah calculator' })).toHaveAttribute(
      'href',
      '/umrah',
    );
    const menu = screen.getByRole('button', { name: 'Menu' });
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    await ui.click(menu);
    expect(menu).toHaveAttribute('aria-expanded', 'true');
    await ui.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', {
        name: 'Hotels',
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Hotels', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('hotels list distance, transport and the lowest published price with its source', async () => {
    mockApi(publicRoutes());
    renderAt('/hotels');
    const qila = (await screen.findByRole('heading', { name: 'Qila Ajiyad' })).closest(
      'li',
    ) as HTMLElement;
    expect(qila).toHaveTextContent('1,100 m to Haram');
    expect(qila).not.toHaveTextContent('from the Haram');
    expect(qila).not.toHaveTextContent('Illustrative photo');
    expect(screen.getByText(/Photos are illustrative/)).toBeInTheDocument();
    expect(qila).toHaveTextContent('From PKR 1,425 per person per night');
    expect(qila).not.toHaveTextContent('SAR'); // one currency: the header's
    // The owner keeps supplier and sheet date off the card face; they are under View Details.
    expect(qila).not.toHaveTextContent('sheet dated');
    await userEvent.setup().click(screen.getByRole('button', { name: /Madinah/ }));
    const salmiya = screen
      .getByRole('heading', { name: 'Waqar Salmiya/Jood Marjan' })
      .closest('li') as HTMLElement;
    expect(salmiya).toHaveTextContent('Near Bab Majidi');
  });

  describe('hotel price table and Request Price (synthetic sheets)', () => {
    const PRICED = '64b7f0c2a1b2c3d4e5f60011';
    const BOOKING = '64b7f0c2a1b2c3d4e5f60012';
    const PACK_A = '64b7f0c2a1b2c3d4e5f600c1';
    const amount = (sar: number) => ({ minorSAR: sar * 100, minorPKR: sar * 7500 });
    const base = {
      city: 'makkah' as const,
      distanceMeters: 250,
      distanceNote: '',
      transport: 'walking' as const,
      ratesFrom: '2031-02-01',
      ratesTo: '2031-02-28',
    };
    const rateBase = {
      packageId: PACK_A,
      supplierName: 'Synthetic Supplier',
      packName: 'Pack One',
      issueDate: '2031-01-20',
      nightFrom: '2031-02-01',
      nightTo: '2031-02-28',
    };
    const list: PublicHotel[] = [
      {
        ...base,
        id: PRICED,
        name: 'Synthetic Alpha Tower',
        fromPerPerson: { ...from, minorSAR: 5000, minorPKR: 375_000 },
        fromPerRoom: null,
        onRequestOnly: false,
        rates: [
          {
            ...rateBase,
            status: 'priced',
            basis: 'per_person',
            perPerson: {
              quint: amount(50),
              quad: amount(63),
              triple: amount(84),
              double: amount(125),
            },
            room: amount(250),
          },
        ],
      },
      {
        ...base,
        id: BOOKING,
        name: 'Synthetic Echo Suites',
        fromPerPerson: null,
        fromPerRoom: null,
        onRequestOnly: true,
        rates: [
          {
            ...rateBase,
            status: 'on_request',
            basis: null,
            perPerson: { quint: null, quad: null, triple: null, double: null },
            room: null,
          },
        ],
      },
    ];
    const routes = () => publicRoutes({ 'GET /public/hotels': () => json(200, { items: list }) });
    const card = async (name: string) =>
      (await screen.findByRole('heading', { name, level: 3 })).closest('li') as HTMLElement;

    it('shows the four per-person prices and the room price on separate lines', async () => {
      mockApi(routes());
      renderAt('/hotels');
      const alpha = await card('Synthetic Alpha Tower');
      const line = (label: string) => within(alpha).getByText(label).closest('div') as HTMLElement;
      expect(line('Quint (5 sharing) · per person')).toHaveTextContent('PKR 3,750');
      expect(line('Quad (4 sharing) · per person')).toHaveTextContent('PKR 4,725');
      expect(line('Triple (3 sharing) · per person')).toHaveTextContent('PKR 6,300');
      expect(line('Double (2 sharing) · per person')).toHaveTextContent('PKR 9,375');
      expect(line('Whole room · per room')).toHaveTextContent('PKR 18,750');
      expect(alpha).toHaveTextContent('Synthetic Supplier');
      expect(within(alpha).queryByText('Price on request')).not.toBeInTheDocument();
      expect(within(alpha).queryByRole('link', { name: /Request the price/ })).toBeNull();
    });

    it('shows "Price on request" and a Request Price link for an ON BOOKING hotel, with no amount', async () => {
      mockApi(routes());
      renderAt('/hotels');
      const echo = await card('Synthetic Echo Suites');
      expect(within(echo).getAllByText('Price on request').length).toBeGreaterThan(0);
      expect(echo).not.toHaveTextContent(/PKR|SAR|USD/);
      const link = within(echo).getByRole('link', {
        name: 'Request the price of Synthetic Echo Suites',
      });
      expect(link).toHaveTextContent('Request Price');
      const target = new URL(link.getAttribute('href') as string, 'http://x.test');
      expect(target.pathname).toBe('/request-quote');
      expect(Object.fromEntries(target.searchParams)).toEqual({
        topic: 'hotels',
        hotel: BOOKING,
        pack: PACK_A,
        from: '2031-02-01',
        to: '2031-02-28',
      });
    });

    it('the form keeps the hotel, pack and dates and sends them with the request', async () => {
      const posted: unknown[] = [];
      mockApi({
        ...routes(),
        'POST /public/inquiries': (init) => {
          posted.push(JSON.parse(String(init?.body)));
          return json(201, {
            reference: 'MSF-2031-000001',
            duplicate: false,
            responseTimeText: 'x',
          });
        },
      });
      const ui = userEvent.setup();
      renderAt(
        `/request-quote?topic=hotels&hotel=${BOOKING}&pack=${PACK_A}&from=2031-02-01&to=2031-02-28`,
      );
      expect(await screen.findByText('Hotel: Synthetic Echo Suites')).toBeInTheDocument();
      expect(screen.getByText(/Dates: 1 Feb 2031 to 28 Feb 2031/)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText(/Your name/), { target: { value: 'Test Customer' } });
      fireEvent.change(screen.getByLabelText(/Mobile number/), {
        target: { value: '0300 1234567' },
      });
      await ui.click(screen.getByRole('checkbox'));
      await ui.click(screen.getByRole('button', { name: 'Send my request' }));
      await screen.findByText('MSF-2031-000001');
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({
        source: 'hotels',
        priceRequest: {
          hotelId: BOOKING,
          packageId: PACK_A,
          nightFrom: '2031-02-01',
          nightTo: '2031-02-28',
        },
      });
    });

    it('ignores a malformed hotel id in the link instead of sending it', async () => {
      const posted: unknown[] = [];
      mockApi({
        ...routes(),
        'POST /public/inquiries': (init) => {
          posted.push(JSON.parse(String(init?.body)));
          return json(201, {
            reference: 'MSF-2031-000002',
            duplicate: false,
            responseTimeText: 'x',
          });
        },
      });
      const ui = userEvent.setup();
      renderAt('/request-quote?topic=hotels&hotel=not-an-id');
      await screen.findByLabelText(/Your name/);
      fireEvent.change(screen.getByLabelText(/Your name/), { target: { value: 'Test Customer' } });
      fireEvent.change(screen.getByLabelText(/Mobile number/), {
        target: { value: '0300 1234567' },
      });
      await ui.click(screen.getByRole('checkbox'));
      await ui.click(screen.getByRole('button', { name: 'Send my request' }));
      await screen.findByText('MSF-2031-000002');
      expect(posted[0]).not.toHaveProperty('priceRequest');
    });
  });

  it('policies are marked for legal review and missing contact details are marked, not invented', async () => {
    mockApi(publicRoutes());
    renderAt('/policies/privacy');
    expect(screen.getByRole('heading', { name: 'Privacy policy', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('[LEGAL REVIEW NEEDED]')).toBeInTheDocument();
  });

  it('contact shows a marker for each detail the client has not given yet, and links to the form', async () => {
    mockApi(publicRoutes());
    renderAt('/contact');
    expect(screen.getAllByText('[CLIENT TO PROVIDE]')).toHaveLength(5);
    expect(await screen.findByText('We usually reply within 24 hours.')).toBeInTheDocument();
    // The link to the inquiry form, which says the request came from Contact.
    const links = screen
      .getAllByRole('link', { name: 'Request a quote' })
      .map((link) => link.getAttribute('href'));
    expect(links).toContain('/request-quote?topic=contact');
  });

  it('the visa page says decisions rest with the issuing authority and asks for no documents', () => {
    mockApi(publicRoutes());
    renderAt('/visa');
    expect(screen.getByText(/Visa decisions rest with the issuing authority/)).toBeInTheDocument();
    expect(screen.getByText(/do not send passport, CNIC or card numbers/)).toBeInTheDocument();
  });

  const FOOTER_NAME = 'Marafiq Us Safar — quote and planning service';
  const FOOTER_LICENCE =
    'Licence status: active — [LICENCE CATEGORY] · Licence no. [LICENCE NUMBER] · Issued by [ISSUING AUTHORITY]';
  const FOOTER_FULFILMENT = '[SERVICE FULFILMENT WORDING: CLIENT TO CONFIRM]';

  it('footer shows the business name, active licence status and placeholders for missing details (docs/05 #1, #2)', () => {
    mockApi(publicRoutes());
    renderAt('/');
    const footer = screen.getByRole('contentinfo');
    expect(within(footer).getByText(FOOTER_NAME)).toBeInTheDocument();
    expect(within(footer).getByText(FOOTER_LICENCE)).toBeInTheDocument();
    expect(within(footer).getByText(FOOTER_FULFILMENT)).toBeInTheDocument();
    expect(footer).not.toHaveTextContent('[COMPANY NAME]');
    expect(footer).not.toHaveTextContent('[URDU TRANSLATION NEEDED]');
    // No raw i18n key may leak into the page (an empty English value once did).
    expect(footer).not.toHaveTextContent(/site\.legal/);
  });

  it('in Urdu the footer keeps the English wording, isolated, and marks the missing translation', async () => {
    mockApi(publicRoutes());
    await i18n.changeLanguage('ur');
    renderAt('/');
    const footer = screen.getByRole('contentinfo');
    for (const line of [FOOTER_NAME, FOOTER_LICENCE, FOOTER_FULFILMENT]) {
      const element = within(footer).getByText(line);
      expect(element.tagName).toBe('BDI');
      expect(element).toHaveAttribute('lang', 'en');
    }
    expect(within(footer).getByText('[URDU TRANSLATION NEEDED]')).toBeInTheDocument();
    expect(footer).not.toHaveTextContent(/site\.legal/);
  });

  it('footer makes no unverified legal claims in either language', async () => {
    for (const language of ['en', 'ur']) {
      mockApi(publicRoutes());
      await i18n.changeLanguage(language);
      const { unmount } = renderAt('/');
      const text = screen.getByRole('contentinfo').textContent ?? '';
      for (const claim of [
        /licensed partners/i,
        /private limited|pvt\.? ?ltd|\bSMC\b/i,
        /\bregistered\b/i,
        /accredit|certif/i,
      ]) {
        expect(text).not.toMatch(claim);
      }
      unmount();
    }
  });

  it('hotels hold their place while loading, then show the list (no layout jump)', async () => {
    // The hotel list answers only when the test releases it.
    let release: (r: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => (release = resolve));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith('/public/hotels') ? pending : json(200, config),
      ),
    );
    const { container } = renderAt('/hotels');
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    const skeleton = container.querySelector('[aria-busy="true"]');
    expect(skeleton).not.toBeNull();
    expect(skeleton?.querySelectorAll('li').length).toBeGreaterThanOrEqual(4);
    release(json(200, { items: hotels }));
    expect(await screen.findByRole('heading', { name: 'Qila Ajiyad' })).toBeInTheDocument();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('in Urdu a hotel option keeps the English name isolated and the hint repeats it in full', async () => {
    mockApi(publicRoutes());
    await i18n.changeLanguage('ur');
    const ui = userEvent.setup();
    renderAt('/umrah');
    const label = ur.calc.hotelIn.replace('{{city}}', ur.calc.city.makkah);
    const option = await screen.findByRole('option', { name: /Qila Ajiyad/ });
    // U+2066 LEFT-TO-RIGHT ISOLATE ... U+2069 POP DIRECTIONAL ISOLATE around the name.
    expect(option.textContent?.startsWith('⁦Qila Ajiyad⁩')).toBe(true);
    await ui.selectOptions(screen.getByLabelText(label), QILA);
    const hint = screen.getByText('Qila Ajiyad', { selector: 'bdi' });
    expect(hint).toHaveAttribute('lang', 'en');
  });

  it('robots.txt lets search engines index public pages but not /admin or the API', async () => {
    const { default: robots } = await import('../../public/robots.txt?raw');
    const rules = robots
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    expect(rules).toEqual(['User-agent: *', 'Allow: /', 'Disallow: /admin', 'Disallow: /api/']);
    for (const page of ['/', '/umrah', '/hotels', '/flights', '/visa', '/faq', '/contact']) {
      const blocked = rules
        .filter((r) => r.startsWith('Disallow: '))
        .some((r) => page.startsWith(r.slice('Disallow: '.length)));
      expect(blocked).toBe(false);
    }
  });

  it('customer text never says "booked", "confirmed", "best price", "guaranteed" or "halal certified"', () => {
    const bundle = i18n.getResourceBundle('en', 'translation') as Record<string, unknown>;
    const { admin: _staffOnly, ...customer } = bundle;
    const text = JSON.stringify(customer).toLowerCase();
    for (const banned of [
      /\bbooked\b/,
      /\bconfirmed\b/,
      /best price/,
      /\bguaranteed\b/,
      /halal[ -]certified/,
    ]) {
      expect(text).not.toMatch(banned);
    }
    expect(text).toContain('we cannot guarantee a visa');
  });
});
