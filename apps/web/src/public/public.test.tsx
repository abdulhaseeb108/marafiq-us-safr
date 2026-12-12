import type { CalculationResult, PublicConfig, PublicHotel } from '@marafiq/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import i18n from '../i18n';
import ur from '../locales/ur.json';
import { isoToDmy } from '../components/dates';
import { addDays, todayInPakistan } from './format';
import { clearPublicCache } from './usePublic';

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

/** Type a city (name or airport code) into a city picker and choose it from the list. */
async function chooseCity(ui: ReturnType<typeof userEvent.setup>, box: HTMLElement, name: string) {
  await ui.click(box);
  await ui.type(box, name);
  await ui.click(await screen.findByRole('option', { name: new RegExp(name) }));
}

/** Open a hotel list and choose the hotel (the list fills once hotels load). */
async function pickHotel(ui: ReturnType<typeof userEvent.setup>, label: string, name: RegExp) {
  await ui.click(screen.getByLabelText(label));
  await ui.click(await screen.findByRole('option', { name }));
}

const next = (ui: ReturnType<typeof userEvent.setup>) =>
  ui.click(screen.getByRole('button', { name: 'Next' }));

/** Page 1 of the calculator: a valid arrival date only, then Next. */
async function passTripPage(ui: ReturnType<typeof userEvent.setup>) {
  const date = await screen.findByLabelText('Arrival date in Saudi Arabia');
  await ui.clear(date);
  await ui.type(date, isoToDmy(ARRIVAL));
  await next(ui);
}

/** Fills all four pages with test case T1 and stops on page 4, before "See my estimate". */
async function fillT1(ui: ReturnType<typeof userEvent.setup>) {
  await chooseCity(
    ui,
    await screen.findByRole('combobox', { name: 'Departure city' }),
    'Islamabad',
  );
  const date = screen.getByLabelText('Arrival date in Saudi Arabia');
  await ui.clear(date);
  await ui.type(date, isoToDmy(ARRIVAL));
  const makkah = screen.getByLabelText('Nights in Makkah');
  await ui.clear(makkah);
  await ui.type(makkah, '3');
  const madinah = screen.getByLabelText('Nights in Madinah');
  await ui.clear(madinah);
  await ui.type(madinah, '2');
  await next(ui);
  const adults = screen.getByLabelText('Adults');
  await ui.clear(adults);
  await ui.type(adults, '4');
  await ui.selectOptions(screen.getByLabelText('Room type'), 'quad');
  const persons = screen.getByLabelText('People in this room');
  await ui.clear(persons);
  await ui.type(persons, '4');
  await next(ui);
  await pickHotel(ui, 'Hotel in Makkah', /Qila Ajiyad/);
  await pickHotel(ui, 'Hotel in Madinah', /Waqar Salmiya/);
  await next(ui);
}

beforeEach(async () => {
  clearPublicCache();
  window.localStorage.clear();
  window.sessionStorage.clear();
  await i18n.changeLanguage('en');
});

afterEach(() => vi.unstubAllGlobals());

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
        /Waqar-e-Madina Group \(WMT\) · Ramadan Pack 01 · sheet dated 27 Oct 2026/,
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

  it('puts SAR first when the currency switch says SAR', async () => {
    mockApi(publicRoutes({ 'POST /public/calculate': () => json(200, t1Result()) }));
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.click(screen.getByRole('button', { name: 'Currency: PKR' }));
    await ui.click(screen.getByRole('menuitemradio', { name: 'SAR' }));
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    const total = (await screen.findByText('Total for priced items')).parentElement as HTMLElement;
    const amounts = within(total)
      .getAllByText(/^(SAR|PKR) /)
      .map((el) => el.textContent);
    expect(amounts).toEqual(['SAR 3,232', 'PKR 242,400']);
    expect(screen.getByRole('button', { name: 'Currency: SAR' })).toBeInTheDocument();
  });

  it('shows the result in Urdu, right to left', async () => {
    mockApi(publicRoutes({ 'POST /public/calculate': () => json(200, t1Result()) }));
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.click(screen.getByRole('button', { name: 'Language: English (EN)' }));
    await ui.click(screen.getByRole('menuitemradio', { name: 'اردو (UR)' }));
    await ui.click(screen.getByRole('button', { name: ur.calc.calculate }));

    expect(await screen.findByRole('heading', { name: ur.calc.resultTitle })).toBeInTheDocument();
    expect(screen.getByText(ur.calc.partialLabel)).toBeInTheDocument();
    const result = screen
      .getByRole('heading', { name: ur.calc.resultTitle })
      .closest('section') as HTMLElement;
    expect(within(result).getByText(ur.calc.notes.flight_no_estimate)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('checks each page before moving on, with links to the fields', async () => {
    const fetchMock = mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/umrah');
    expect(await screen.findByText('Step 1 of 4')).toBeInTheDocument();
    await next(ui);

    // Page 1 stays open with its own problem only.
    let summary = await screen.findByRole('alert');
    expect(summary).toHaveFocus();
    expect(within(summary).getByRole('link', { name: 'Choose your arrival date' })).toHaveAttribute(
      'href',
      '#f-arrivalDate',
    );
    expect(within(summary).getAllByRole('link')).toHaveLength(1);
    expect(screen.getByLabelText('Arrival date in Saudi Arabia')).toHaveAttribute(
      'aria-invalid',
      'true',
    );

    await passTripPage(ui);
    expect(screen.getByRole('heading', { name: /Travelers and rooms/ })).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const adults = screen.getByLabelText('Adults');
    await ui.clear(adults);
    await ui.type(adults, '3');
    await next(ui);

    summary = await screen.findByRole('alert');
    expect(
      within(summary).getByRole('link', { name: /Every adult and child needs a place/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('Back, the progress bar and the browser keep the answers and drop an old estimate', async () => {
    mockApi(publicRoutes({ 'POST /public/calculate': () => json(200, t1Result()) }));
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    expect(screen.getByText('Step 4 of 4')).toBeInTheDocument();
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    await screen.findByRole('heading', { name: 'Your estimate' });

    await ui.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Step 3 of 4')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Your estimate' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Hotel in Makkah')).toHaveTextContent('Qila Ajiyad');

    // Earlier pages open from the progress bar with the answers still there.
    const steps = screen.getByRole('navigation', { name: 'Calculator steps' });
    await ui.click(within(steps).getByRole('button', { name: /Your trip/ }));
    expect(screen.getByLabelText('Nights in Makkah')).toHaveValue(3);
    expect(screen.getByLabelText('Departure city')).toHaveValue('Islamabad (ISB)');
    // Pages already reached open directly; the current page is marked, not a button.
    await ui.click(within(steps).getByRole('button', { name: /Hotels/ }));
    expect(screen.getByText('Step 3 of 4')).toBeInTheDocument();
    expect(within(steps).queryByRole('button', { name: /Hotels/ })).not.toBeInTheDocument();
  });

  it('a fresh visit to a later page starts at page 1 (no skipping past unchecked answers)', async () => {
    mockApi(publicRoutes());
    renderAt('/umrah?step=4');
    expect(await screen.findByText('Step 1 of 4')).toBeInTheDocument();
    expect(screen.getByLabelText('Departure city')).toBeInTheDocument();
    const steps = screen.getByRole('navigation', { name: 'Calculator steps' });
    expect(within(steps).queryAllByRole('button')).toHaveLength(0);
  });

  it('shows field messages the server sends back', async () => {
    mockApi(
      publicRoutes({
        'POST /public/calculate': () =>
          json(400, {
            error: {
              code: 'validation_error',
              message: 'Please check the highlighted fields',
              fields: { arrivalDate: 'Choose today or a later date' },
            },
          }),
      }),
    );
    const ui = userEvent.setup();
    renderAt('/umrah');
    await fillT1(ui);
    await ui.click(screen.getByRole('button', { name: 'See my estimate' }));
    // The date is on page 1, so the calculator goes back there to show it.
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Choose today or a later date');
    expect(screen.getByText('Step 1 of 4')).toBeInTheDocument();
    expect(screen.getByLabelText('Arrival date in Saudi Arabia')).toBeInTheDocument();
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

  it('keeps rooms the right size when the room type changes', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/umrah');
    await passTripPage(ui);
    const type = await screen.findByLabelText('Room type');
    await ui.selectOptions(type, 'quad');
    const persons = screen.getByLabelText('People in this room');
    await ui.clear(persons);
    await ui.type(persons, '4');
    await ui.selectOptions(type, 'double');
    expect(screen.getByLabelText('People in this room')).toHaveValue(2);
    await ui.click(screen.getByRole('button', { name: 'Add a room' }));
    expect(screen.getAllByLabelText('Room type')).toHaveLength(2);
    await ui.click(screen.getByRole('button', { name: 'Remove room 2' }));
    expect(screen.getAllByLabelText('Room type')).toHaveLength(1);
  });
});

describe('public pages', () => {
  it('opens the mobile navigation and closes it with Escape or after navigation', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/');
    const menuButton = screen.getByRole('button', { name: 'Menu' });
    const navigation = screen.getByRole('navigation', { name: 'Main' });

    expect(menuButton).toHaveAttribute('aria-expanded', 'false');
    await ui.click(menuButton);
    expect(menuButton).toHaveAttribute('aria-expanded', 'true');
    expect(within(navigation).getByRole('link', { name: 'Request a quote' })).toBeInTheDocument();

    await ui.keyboard('{Escape}');
    expect(menuButton).toHaveAttribute('aria-expanded', 'false');

    await ui.click(menuButton);
    await ui.click(within(navigation).getByRole('link', { name: 'Hotels' }));
    expect(menuButton).toHaveAttribute('aria-expanded', 'false');
    expect(await screen.findByRole('heading', { name: 'Hotels', level: 1 })).toBeInTheDocument();
  });

  it('home links to the calculator; the service tabs open each page and mark it', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/');
    expect(screen.getByRole('link', { name: 'Start the Umrah calculator' })).toHaveAttribute(
      'href',
      '/umrah',
    );
    const tabs = screen.getByRole('navigation', { name: 'Main' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Umrah', 'Hotels', 'Flights', 'Visa consultation', 'Transport', 'FAQ', 'Contact']);
    await ui.click(within(tabs).getByRole('link', { name: 'Hotels' }));
    expect(await screen.findByRole('heading', { name: 'Hotels', level: 1 })).toBeInTheDocument();
    expect(within(tabs).getByRole('link', { name: 'Hotels' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('the home search bar opens the calculator on page 2 with the trip filled in', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/');
    const search = screen.getByRole('search', { name: 'Plan your Umrah trip' });
    await chooseCity(
      ui,
      await within(search).findByRole('combobox', { name: 'Departure city' }),
      'Islamabad',
    );
    await ui.type(within(search).getByLabelText('Arrival date in Saudi Arabia'), isoToDmy(ARRIVAL));
    const makkah = within(search).getByLabelText('Nights in Makkah');
    await ui.clear(makkah);
    await ui.type(makkah, '3');
    const adults = within(search).getByLabelText('Adults');
    await ui.clear(adults);
    await ui.type(adults, '3');
    await ui.click(within(search).getByRole('button', { name: 'Get my estimate' }));

    // Page 2: three adults start in two double rooms, shown for the traveler to change.
    expect(await screen.findByText('Step 2 of 4')).toBeInTheDocument();
    expect(screen.getByLabelText('Adults')).toHaveValue(3);
    expect(screen.getAllByLabelText('Room type')).toHaveLength(2);
    expect(
      screen.getAllByLabelText('People in this room').map((el) => (el as HTMLInputElement).value),
    ).toEqual(['2', '1']);
    // Page 1 kept the search answers.
    const steps = screen.getByRole('navigation', { name: 'Calculator steps' });
    await ui.click(within(steps).getByRole('button', { name: /Your trip/ }));
    expect(screen.getByLabelText('Departure city')).toHaveValue('Islamabad (ISB)');
    expect(screen.getByLabelText('Arrival date in Saudi Arabia')).toHaveValue(isoToDmy(ARRIVAL));
    expect(screen.getByLabelText('Nights in Makkah')).toHaveValue(3);
    expect(screen.getByLabelText('Nights in Madinah')).toHaveValue(4);
  });

  it('the home search bar asks for a date before searching', async () => {
    mockApi(publicRoutes());
    const ui = userEvent.setup();
    renderAt('/');
    const search = screen.getByRole('search', { name: 'Plan your Umrah trip' });
    await ui.click(within(search).getByRole('button', { name: 'Get my estimate' }));
    expect(within(search).getByRole('alert')).toHaveTextContent('Choose your arrival date');
    expect(within(search).getByLabelText('Arrival date in Saudi Arabia')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.queryByText(/Step \d of 4/)).not.toBeInTheDocument();
  });

  it('home shows hotels with a published price and where each price comes from', async () => {
    mockApi(publicRoutes());
    renderAt('/');
    const featured = (
      await screen.findByRole('heading', { name: 'Hotels with published rates' })
    ).closest('section') as HTMLElement;
    const qila = within(featured)
      .getByRole('heading', { name: 'Qila Ajiyad' })
      .closest('li') as HTMLElement;
    expect(qila).toHaveTextContent(/Waqar-e-Madina Group \(WMT\)/);
    expect(qila).toHaveTextContent(/sheet dated/);
    expect(within(featured).getByText('Rates can change without notice.')).toBeInTheDocument();
    expect(within(featured).getByRole('link', { name: 'See all hotels' })).toHaveAttribute(
      'href',
      '/hotels',
    );
    expect(screen.getByRole('link', { name: /^Madinah/ })).toHaveAttribute(
      'href',
      '/hotels#city-madinah',
    );
  });

  it('hotels list distance, transport and the lowest published price with its source', async () => {
    mockApi(publicRoutes());
    renderAt('/hotels');
    const qila = (await screen.findByRole('heading', { name: 'Qila Ajiyad' })).closest(
      'li',
    ) as HTMLElement;
    expect(qila).toHaveTextContent('about 1,100 m from the Haram · shuttle');
    expect(qila).toHaveTextContent('From PKR 1,425 per person per night');
    expect(qila).toHaveTextContent('(SAR 19)');
    expect(qila).toHaveTextContent('Waqar-e-Madina Group (WMT) · Shawal · sheet dated 27 Oct 2026');
    const salmiya = screen
      .getByRole('heading', { name: 'Waqar Salmiya/Jood Marjan' })
      .closest('li') as HTMLElement;
    expect(salmiya).toHaveTextContent('Near Bab Majidi · walking');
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

  it('in Urdu each hotel in the list keeps its English name isolated, and so does the choice', async () => {
    mockApi(publicRoutes());
    await i18n.changeLanguage('ur');
    const ui = userEvent.setup();
    renderAt('/umrah');
    const date = await screen.findByLabelText(ur.calc.arrivalDate);
    await ui.type(date, isoToDmy(ARRIVAL));
    await ui.click(screen.getByRole('button', { name: ur.calc.next }));
    await ui.click(screen.getByRole('button', { name: ur.calc.next }));
    const label = ur.calc.hotelIn.replace('{{city}}', ur.calc.city.makkah);
    await ui.click(screen.getByLabelText(label));
    const option = await screen.findByRole('option', { name: /Qila Ajiyad/ });
    const listed = within(option).getByText('Qila Ajiyad');
    expect(listed.tagName).toBe('BDI');
    expect(listed).toHaveAttribute('lang', 'en');
    await ui.click(option);
    const chosen = within(screen.getByLabelText(label)).getByText('Qila Ajiyad');
    expect(chosen.tagName).toBe('BDI');
    expect(chosen).toHaveAttribute('lang', 'en');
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
