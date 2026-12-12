/**
 * What the page image shows for a row's price cells is enforced when a sheet is read:
 *  - one merged cell (ON BOOKING) stores no price, whatever the model returned;
 *  - an unclear price area stores no price and needs staff;
 *  - separate cells change nothing;
 *  - a page whose band count differs from its row count is not paired, and nothing changes.
 * The reading itself is kept on the row for staff. The page images are stood in for here; the
 * detector has its own tests (page-layout.test.ts).
 */
import type { Express } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CookieJar,
  FILE_A,
  FixtureExtraction,
  fixturePacks,
  makeSheetApp,
  seedSheetHotels,
  seedSupplier,
  seedUser,
  signInAs,
  uploadAndExtract,
} from '../../test/helpers.js';
import type { PageLayout, RowLayoutVerdict } from './page-layout.js';
import { HotelRateModel, RatePackageModel } from './rate-sheet.model.js';

const state = vi.hoisted(() => ({ layouts: new Map<number, unknown>() }));
vi.mock('./page-layout-loader.js', () => ({
  detectPageLayouts: vi.fn(async () => state.layouts),
}));

interface Row {
  name: string;
  room?: number | null;
  page: number;
  row: number;
  pricingMode: string;
  cells?: unknown;
}
interface Answer {
  packs: { packName: string; hotels: Row[] }[];
}

const layoutOf = (verdicts: RowLayoutVerdict[]): PageLayout => ({
  bands: verdicts.map((verdict, i) => ({ top: i * 40, bottom: i * 40 + 36, verdict })),
  separators: [848, 920, 987],
  width: 1309,
  height: 1852,
});

/** The cells a priced Al Kiswah row prints: 100-SR under each column with ROOM BASIS captions. */
const pricedCells = (figure: string) => ({
  distance: '4-STAR SHUTTLE SERVICE',
  quint: 'ROOM BASIS',
  quad: figure,
  triple: figure,
  double: figure,
  room: figure,
  rowLabel: null,
  captions: {
    quint: null,
    quad: 'ROOM BASIS',
    triple: 'ROOM BASIS',
    double: 'ROOM BASIS',
    room: 'ROOM BASIS',
  },
  descriptor: null,
});

let app: Express;
let jar: CookieJar;
let extraction: FixtureExtraction;
let supplierId: string;
let answer: Answer;

beforeEach(async () => {
  state.layouts = new Map();
  ({ app, extraction } = makeSheetApp());
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  supplierId = (await seedSupplier({ name: 'Waqar-e-Madina Group (WMT)' })).id;
  await seedSheetHotels();
  answer = fixturePacks(FILE_A) as Answer;
  // As the model read it: Al Kiswah on pack 2 got a price although the sheet says ON BOOKING.
  const kiswah = answer.packs[1]?.hotels.find((h) => h.name === 'AL KISWAH TOWER') as Row;
  kiswah.cells = pricedCells('100-SR');
  Object.assign(kiswah, {
    pricingMode: 'flat_per_room',
    room: 100,
    perPerson: { quint: null, quad: 100, triple: 100, double: 100 },
  });
});

/** Every page separated, except the verdicts given for pack 2 (page 2), by hotel name. */
function layoutsFor(overrides: Record<string, RowLayoutVerdict>, bandsOnPage3?: number) {
  const layouts = new Map<number, PageLayout>();
  for (const pack of answer.packs) {
    const rows = [...pack.hotels].sort((a, b) => a.row - b.row);
    const page = rows[0]?.page as number;
    const verdicts = rows.map((r) =>
      page === 2 ? (overrides[r.name] ?? 'separated') : 'separated',
    );
    layouts.set(
      page,
      layoutOf(page === 3 && bandsOnPage3 ? verdicts.slice(0, bandsOnPage3) : verdicts),
    );
  }
  return layouts;
}

async function read() {
  extraction.queue.push(answer);
  const doc = await uploadAndExtract(app, jar, supplierId);
  const pack = doc.packages.find((p) => p.packName === 'Ramadan Pack 02');
  const rate = async (name: string, packName = 'Ramadan Pack 02') => {
    const p = doc.packages.find((x) => x.packName === packName);
    const row = await HotelRateModel.findOne({ packageId: p?.id, 'printed.name': name }).lean();
    if (!row) throw new Error(`no row ${name}`);
    return row;
  };
  const blocking = async (rateId: unknown) => {
    const full = await RatePackageModel.findById(pack?.id).lean();
    return (full?.validation?.blocking ?? [])
      .filter((b) => b.path === `rate:${String(rateId)}`)
      .map((b) => b.code);
  };
  return { rate, blocking };
}

describe('merged and unclear price cells', () => {
  it('stores no price for a merged cell, keeps the reading, and blocks until staff settle it', async () => {
    state.layouts = layoutsFor({ 'AL KISWAH TOWER': 'merged' });
    const { rate, blocking } = await read();
    const kiswah = await rate('AL KISWAH TOWER');
    expect(kiswah.pricingMode).toBe('on_request');
    expect(kiswah.roomPriceMinor ?? null).toBeNull();
    expect(kiswah.perPersonMinor?.quad ?? null).toBeNull();
    expect((kiswah.extracted as { layout: { verdict: string } }).layout.verdict).toBe('merged');
    // The model's own reading is still there for the reviewer.
    expect((kiswah.extracted as { cells: { quad: string } }).cells.quad).toBe('100-SR');
    expect(await blocking(kiswah._id)).toContain('on_request_has_price');
  });

  it('stores no price for an unclear price area and blocks until staff settle it', async () => {
    const fundaq = answer.packs[1]?.hotels.find((h) => h.name === 'FUNDAQ BILAL') as Row;
    fundaq.cells = pricedCells('325-SR');
    state.layouts = layoutsFor({ 'FUNDAQ BILAL': 'ambiguous' });
    const { rate, blocking } = await read();
    const row = await rate('FUNDAQ BILAL');
    expect(row.pricingMode).toBe('on_request');
    expect(row.roomPriceMinor ?? null).toBeNull();
    expect(await blocking(row._id)).toContain('layout_cell_unclear');
  });

  it('leaves separated rows and other pages alone', async () => {
    state.layouts = layoutsFor({ 'AL KISWAH TOWER': 'merged' });
    const { rate } = await read();
    const qasr = await rate('QASR AL SHARQ TOWER');
    expect(qasr.pricingMode).not.toBe('on_request');
    expect(qasr.roomPriceMinor).not.toBeNull();
    expect((qasr.extracted as { layout: { verdict: string } }).layout.verdict).toBe('separated');
    // The same hotel on another page is priced there and unaffected.
    const other = await rate('AL KISWAH TOWER', 'Ramadan Pack 01');
    expect(other.pricingMode).toBe('flat_per_room');
    expect(other.roomPriceMinor).toBe(30_000);
  });

  it('pairs nothing when a page has a different number of bands than rows', async () => {
    state.layouts = layoutsFor({ 'AL KISWAH TOWER': 'merged' }, 27);
    const { rate } = await read();
    const kiswah3 = await rate('AL KISWAH TOWER', 'Shawal');
    expect(kiswah3.pricingMode).toBe('flat_per_room');
    expect((kiswah3.extracted as { layout?: unknown }).layout).toBeUndefined();
  });

  it('does nothing when no page could be looked at', async () => {
    const { rate } = await read();
    const kiswah = await rate('AL KISWAH TOWER');
    expect(kiswah.pricingMode).toBe('flat_per_room');
    expect((kiswah.extracted as { layout?: unknown }).layout).toBeUndefined();
  });
});
