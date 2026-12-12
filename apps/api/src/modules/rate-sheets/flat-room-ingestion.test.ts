/**
 * Reading a sheet whose flat-room rows repeat the room price in the per-person
 * fields (as a model did in a live test): every printed figure is stored as
 * printed, in its own column. A figure is never dropped because it equals the
 * room price, and the original answer is kept for audit. (Pricing of a flat-room
 * row uses the room figure only, so the repeats cannot change a price.)
 */
import type { RatePackageDetail, SourceDocumentView } from '@marafiq/shared';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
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
import { HotelRateModel, SourceDocumentModel } from './rate-sheet.model.js';

const PACKS = '/api/v1/admin/rate-packages';

interface Row {
  name: string;
  pricingMode: string;
  room: number | null;
  perPerson: {
    quint: number | null;
    quad: number | null;
    triple: number | null;
    double: number | null;
  };
}
interface Answer {
  packs: { packName: string; hotels: Row[] }[];
}

let app: Express;
let jar: CookieJar;
let extraction: FixtureExtraction;
let supplierId: string;

beforeEach(async () => {
  ({ app, extraction } = makeSheetApp());
  jar = await signInAs(app, await seedUser({ role: 'ops' }));
  supplierId = (await seedSupplier({ name: 'Waqar-e-Madina Group (WMT)' })).id;
  await seedSheetHotels();
});

const rowIn = (answer: Answer, pack: number, name: string): Row => {
  const row = answer.packs[pack]?.hotels.find((h) => h.name === name);
  if (!row) throw new Error(`no ${name} in pack ${pack}`);
  return row;
};
const echo = (row: Row, quint: boolean) => {
  const room = row.room as number;
  row.perPerson = { quint: quint ? room : null, quad: room, triple: room, double: room };
};

/** The WMT sheet, answered the way a model did in a live test. */
function repeatedFlatAnswer(): Answer {
  const answer = fixturePacks(FILE_A) as Answer;
  echo(rowIn(answer, 0, 'FUNDAQ BILAL'), true); // all four repeated
  echo(rowIn(answer, 1, 'FUNDAQ BILAL'), false); // quint null, the rest repeated
  echo(rowIn(answer, 0, 'AL KISWAH TOWER'), false); // quint null, the rest repeated
  echo(rowIn(answer, 2, 'AL KISWAH TOWER'), true); // all four repeated
  // Fundaq in pack 3 stays null as the fixture has it.
  rowIn(answer, 1, 'AKABIR HIJRAH/AREEJ WAFA/MATHER ELITE').perPerson.quint = 1000; // one repeat beside genuine figures
  rowIn(answer, 0, 'WAQAR ROTANA').perPerson.double = 225; // a per-person row that happens to equal its room price
  return answer;
}

async function readSheet(answer: Answer): Promise<{
  doc: SourceDocumentView;
  stored: (pack: string, name: string) => Promise<Row['perPerson'] & { room: number | null }>;
}> {
  extraction.queue.push(answer);
  const doc = await uploadAndExtract(app, jar, supplierId);
  const stored = async (packName: string, name: string) => {
    const pack = doc.packages.find((p) => p.packName === packName);
    const rate = await HotelRateModel.findOne({ packageId: pack?.id, 'printed.name': name }).lean();
    if (!rate) throw new Error(`no stored row ${name} in ${packName}`);
    return {
      room: rate.roomPriceMinor ?? null,
      quint: rate.perPersonMinor?.quint ?? null,
      quad: rate.perPersonMinor?.quad ?? null,
      triple: rate.perPersonMinor?.triple ?? null,
      double: rate.perPersonMinor?.double ?? null,
    };
  };
  return { doc, stored };
}

const NULLS = { quint: null, quad: null, triple: null, double: null };

const ECHO = (room: number) => ({ quint: room, quad: room, triple: room, double: room });

describe('reading a sheet that repeats the room price on flat-room rows', () => {
  it('stores every printed figure as printed, repeats included: nothing is dropped for equalling another column', async () => {
    const { stored } = await readSheet(repeatedFlatAnswer());
    // All four repeated.
    expect(await stored('Ramadan Pack 01', 'FUNDAQ BILAL')).toEqual({
      room: 20_000,
      ...ECHO(20_000),
    });
    // Quint null, the rest repeated.
    expect(await stored('Ramadan Pack 02', 'FUNDAQ BILAL')).toEqual({
      room: 32_500,
      quint: null,
      quad: 32_500,
      triple: 32_500,
      double: 32_500,
    });
    expect(await stored('Shawal', 'FUNDAQ BILAL')).toEqual({ room: 11_000, ...NULLS }); // was already null
  });

  it('stores Al Kiswah Tower the same way, with or without a null quint', async () => {
    const { stored } = await readSheet(repeatedFlatAnswer());
    expect(await stored('Ramadan Pack 01', 'AL KISWAH TOWER')).toEqual({
      room: 30_000,
      quint: null,
      quad: 30_000,
      triple: 30_000,
      double: 30_000,
    });
    // All four repeated in this pack.
    expect(await stored('Shawal', 'AL KISWAH TOWER')).toEqual({
      room: 10_000,
      ...ECHO(10_000),
    });
    // On booking in pack 2: no price, as before.
    expect(await stored('Ramadan Pack 02', 'AL KISWAH TOWER')).toEqual({ room: null, ...NULLS });
  });

  it("keeps Akabir Hijrah's printed figures, including a quint that repeats the room price", async () => {
    const { stored } = await readSheet(repeatedFlatAnswer());
    const name = 'AKABIR HIJRAH/AREEJ WAFA/MATHER ELITE';
    expect(await stored('Ramadan Pack 01', name)).toEqual({
      room: 60_000,
      quint: null,
      quad: 15_000,
      triple: 20_000,
      double: 30_000,
    });
    // Pack 2: quint repeated the room price (1000); it is kept, as is every other figure.
    expect(await stored('Ramadan Pack 02', name)).toEqual({
      room: 100_000,
      quint: 100_000,
      quad: 25_000,
      triple: 33_400,
      double: 50_000,
    });
  });

  it('leaves per-person rows exactly as read, even one whose figure equals its room price', async () => {
    const { stored } = await readSheet(repeatedFlatAnswer());
    expect(await stored('Ramadan Pack 01', 'QILA AJIYAD')).toEqual({
      room: 20_000,
      quint: 4_000,
      quad: 5_000,
      triple: 6_700,
      double: 10_000,
    });
    expect(await stored('Ramadan Pack 01', 'WAQAR ROTANA')).toEqual({
      room: 22_500,
      quint: 4_500,
      quad: 5_700,
      triple: 7_500,
      double: 22_500,
    });
  });

  it('keeps the original model answer untouched, for audit', async () => {
    const answer = repeatedFlatAnswer();
    const sent = structuredClone(answer);
    const { doc } = await readSheet(answer);
    const raw = (await SourceDocumentModel.findById(doc.id).lean())?.extractionRaw as Answer;
    expect(raw).toEqual(sent);
    expect(rowIn(raw, 0, 'FUNDAQ BILAL').perPerson).toEqual({
      quint: 200,
      quad: 200,
      triple: 200,
      double: 200,
    });
  });

  it('shows staff the printed figures in the review API, with the pricing mode unchanged', async () => {
    const { doc } = await readSheet(repeatedFlatAnswer());
    const pack = doc.packages.find((p) => p.packName === 'Ramadan Pack 01');
    const detail = (await request(app).get(`${PACKS}/${pack?.id}`).set('Cookie', jar.header()))
      .body as RatePackageDetail;
    const fundaq = detail.rates.find((r) => r.printed.name === 'FUNDAQ BILAL');
    expect(fundaq).toMatchObject({
      pricingMode: 'flat_per_room',
      roomPriceMinor: 20_000,
      perPersonMinor: ECHO(20_000),
      edited: false,
    });
    // Nothing was changed between the model's answer and what is stored.
    expect(fundaq?.systemChanges).toEqual([]);
  });

  it('is the same result as reading the fixture itself, where those fields were already null', async () => {
    const cleanDoc = await readSheet(fixturePacks(FILE_A) as Answer);
    const fundaqClean = await cleanDoc.stored('Ramadan Pack 01', 'FUNDAQ BILAL');
    expect(fundaqClean).toEqual({ room: 20_000, ...NULLS });
  });
});
