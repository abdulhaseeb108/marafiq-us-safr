/**
 * A per-person amount that reaches the room price is a blocking problem
 * (`per_person_not_below_room`), through the whole API: reading a sheet, staff
 * edits, adding a row by hand, and publishing. Acknowledging warnings must never
 * get such a pack published.
 */
import type { RatePackageDetail, SourceDocumentView } from '@marafiq/shared';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CookieJar,
  FILE_A,
  FILE_B,
  FixtureExtraction,
  fixturePacks,
  makeSheetApp,
  seedHotel,
  seedSheetHotels,
  seedSupplier,
  seedUser,
  signInAs,
  uploadAndExtract,
} from '../../test/helpers.js';
import { asReviewed } from '../../test/reviewed.js';
import { RatePackageModel } from './rate-sheet.model.js';

const PACKS = '/api/v1/admin/rate-packages';
const RATES = '/api/v1/admin/hotel-rates';
const CODE = 'per_person_not_below_room';

interface Answer {
  packs: {
    hotels: {
      name: string;
      pricingMode: string;
      room: number | null;
      perPerson: Record<'quint' | 'quad' | 'triple' | 'double', number | null>;
    }[];
  }[];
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

const get = (url: string) => request(app).get(url).set('Cookie', jar.header());
/**
 * Sends a change as someone who has just read the pack would: with its revision, and, where
 * the body says warnings were accepted, naming those warnings (test/reviewed.ts).
 */
async function send(method: 'post' | 'patch' | 'delete', url: string, body: object = {}) {
  const sent = await asReviewed(method, url, body);
  const started = request(app)[method](sent.url).set('Cookie', jar.header());
  return method === 'delete' ? started : started.send(sent.body);
}
const post = (url: string, body: object = {}) => send('post', url, body);
const patch = (url: string, body: object) => send('patch', url, body);
/** As staff do: rechecks the pack first, since publishing one can change another's warnings. */
const publish = async (packId: string, acknowledgeWarnings = true) => {
  await post(`${PACKS}/${packId}/validate`);
  return post(`${PACKS}/${packId}/publish`, { acknowledgeWarnings });
};

const detail = async (packId: string) =>
  (await get(`${PACKS}/${packId}`)).body as RatePackageDetail;
const packId = (doc: SourceDocumentView, name: string) => {
  const found = doc.packages.find((p) => p.packName === name);
  if (!found) throw new Error(`no pack ${name}`);
  return found.id;
};
const rowFor = (pack: RatePackageDetail, name: string) => {
  const row = pack.rates.find((r) => r.printed.name === name || r.hotelName === name);
  if (!row) throw new Error(`no row ${name}`);
  return row;
};
const blockingCodes = (pack: { validation: { blocking: { code: string }[] } }) =>
  pack.validation.blocking.map((issue) => issue.code);
const warningCodes = (pack: { validation: { warnings: { code: string }[] } }) =>
  pack.validation.warnings.map((issue) => issue.code);

/** The WMT sheet where Fundaq Bilal is wrongly read as per-person with its room price repeated. */
function misclassifiedAnswer(): Answer {
  const answer = fixturePacks(FILE_A) as Answer;
  const fundaq = answer.packs[0]?.hotels.find((h) => h.name === 'FUNDAQ BILAL');
  if (!fundaq) throw new Error('fixture changed');
  fundaq.pricingMode = 'derived_per_person';
  fundaq.perPerson = { quint: 200, quad: 200, triple: 200, double: 200 };
  return answer;
}

describe('reading a sheet where a flat-room hotel is misread as per-person', () => {
  it('8. flags the row as blocking, and publishing is refused even with warnings acknowledged', async () => {
    extraction.queue.push(misclassifiedAnswer());
    const doc = await uploadAndExtract(app, jar, supplierId);
    const first = packId(doc, 'Ramadan Pack 01');

    const pack = await detail(first);
    const row = rowFor(pack, 'FUNDAQ BILAL');
    expect(pack.validation.blocking.filter((i) => i.code === CODE)).toEqual([
      expect.objectContaining({ path: `rate:${row.id}` }),
    ]);
    expect(pack.validation.blocking.find((i) => i.code === CODE)?.message).toMatch(
      /quint .*quad .*triple .*double .*not below the room price of SAR 200/,
    );
    // No weaker duplicate warning for the same figures.
    expect(warningCodes(pack)).not.toContain('derived_mismatch');

    const refused = await publish(first, true); // warnings acknowledged
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('blocking_errors');
    expect((await detail(first)).status).toBe('needs_review');
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(0);
  });

  it('does not hold up the other packs of the same sheet', async () => {
    extraction.queue.push(misclassifiedAnswer());
    const doc = await uploadAndExtract(app, jar, supplierId);
    const second = packId(doc, 'Ramadan Pack 02');
    expect(blockingCodes(await detail(second))).toEqual([]);
    expect((await publish(second, true)).status).toBe(200);
  });
});

describe('staff cannot get around the rule', () => {
  let doc: SourceDocumentView;
  let first: string;

  beforeEach(async () => {
    doc = await uploadAndExtract(app, jar, supplierId);
    first = packId(doc, 'Ramadan Pack 01');
  });

  it('9a. typing the room price into a per-person field blocks the pack, and acknowledging does not help', async () => {
    const qila = rowFor(await detail(first), 'Qila Ajiyad'); // room 200; quad 50
    const edited = await patch(`${RATES}/${qila.id}`, { perPersonMinor: { quad: 20_000 } });
    expect(blockingCodes(edited.body)).toContain(CODE);

    const refused = await publish(first, true);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('blocking_errors');
    expect(await RatePackageModel.countDocuments({ status: 'published' })).toBe(0);
  });

  it('9b. adding a row by hand with per-person amounts at the room price is blocked too', async () => {
    const extra = await seedHotel({ city: 'makkah', canonicalName: 'Hand Added Hotel' });
    const added = await post(`${PACKS}/${first}/hotel-rates`, {
      hotelId: extra.id,
      pricingMode: 'derived_per_person',
      roomPriceMinor: 30_000,
      perPersonMinor: { quint: 30_000, quad: 30_000, triple: 30_000, double: 30_000 },
    });
    expect(added.status).toBe(201);
    expect(blockingCodes(added.body)).toContain(CODE);
    const refused = await publish(first, true);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'blocking_errors']);
  });

  it('9c. switching a cleaned flat row to per-person with no figures is not blocked by this rule, but typing the room price is', async () => {
    const fundaq = rowFor(await detail(first), 'FUNDAQ BILAL'); // flat, room 200, per-person null
    expect(fundaq.pricingMode).toBe('flat_per_room');

    const flipped = await patch(`${RATES}/${fundaq.id}`, { pricingMode: 'derived_per_person' });
    expect(blockingCodes(flipped.body)).not.toContain(CODE); // nulls are ignored

    const typed = await patch(`${RATES}/${fundaq.id}`, { perPersonMinor: { double: 20_000 } });
    expect(blockingCodes(typed.body)).toContain(CODE);
  });

  it('10. correcting the figure clears the block, and the pack then publishes', async () => {
    const qila = rowFor(await detail(first), 'Qila Ajiyad');
    await patch(`${RATES}/${qila.id}`, { perPersonMinor: { quad: 20_000 } });
    const refused = await publish(first, true);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'blocking_errors']);

    const fixed = await patch(`${RATES}/${qila.id}`, { perPersonMinor: { quad: 5_000 } });
    expect(blockingCodes(fixed.body)).toEqual([]);
    const published = await publish(first, true);
    expect(published.status).toBe(200);
    expect(published.body.status).toBe('published');
  });
});

describe('the real WMT sheets', () => {
  it('11. produce no blocking issues at all, in all six packs of both files', async () => {
    const a = await uploadAndExtract(app, jar, supplierId, FILE_A);
    const b = await uploadAndExtract(app, jar, supplierId, FILE_B);
    const ids = [...a.packages, ...b.packages].map((p) => p.id);
    expect(ids).toHaveLength(6);

    for (const id of ids) {
      const pack = await detail(id);
      expect(blockingCodes(pack), `${pack.packName}`).toEqual([]);
      expect(blockingCodes(pack)).not.toContain(CODE);
    }
  });
});
