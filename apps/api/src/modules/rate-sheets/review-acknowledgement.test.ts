/**
 * What a person reviewed is what gets published or restored: every change names the
 * revision it was made from, and an acceptance names the exact warnings. Requests are sent
 * as written here, without the helper that fills these in. Synthetic data; stand-in
 * scanner and AI.
 */
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PACKS, RATES, auditCount, raceApp, stored, type RaceApp } from '../../test/pack-race.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { RatePackageModel } from './rate-sheet.model.js';
import { warningsFingerprint } from './review.js';

let t: RaceApp;

beforeEach(async () => {
  t = await raceApp();
});
afterEach(() => vi.restoreAllMocks());

const post = (url: string, body: object = {}) =>
  request(t.app).post(url).set('Cookie', t.jar.header()).send(body);
const patch = (url: string, body: object) =>
  request(t.app).patch(url).set('Cookie', t.jar.header()).send(body);
const del = (url: string) => request(t.app).delete(url).set('Cookie', t.jar.header());

const read = async (id: string) =>
  (await t.detail(id)) as unknown as {
    revision: number;
    status: string;
    warningsFingerprint: string | null;
    validation: { warnings: { code: string; message: string; path?: string }[] };
  };

/** Changes stored data the warnings depend on, without any change to the pack's revision. */
async function setIssueDate(id: string, issueDate: string | null) {
  const pack = (await RatePackageModel.findById(id))!;
  await RatePackageModel.collection.updateOne({ _id: pack._id }, { $set: { issueDate } });
}

/** A draft whose only certain warning is that it has no issue date. */
async function warned() {
  const id = (await t.drafts('warned')).packs[0]!.id;
  await setIssueDate(id, null);
  const res = await post(`${PACKS}/${id}/validate`, { expectedRevision: 0 });
  expect(res.status).toBe(200);
  const pack = await read(id);
  expect(pack.validation.warnings.map((w) => w.code)).toContain('issue_date_missing');
  return { id, ...pack };
}

const lastAudit = async (action: string) =>
  (await AuditEventModel.findOne({ action }).sort({ createdAt: -1, _id: -1 }).lean())!
    .after as Record<string, unknown>;

describe('the warnings fingerprint', () => {
  const one = { code: 'a', message: 'first', path: 'header' };
  const two = { code: 'b', message: 'second' };

  it('does not depend on the order the warnings were found in', () => {
    expect(warningsFingerprint([one, two])).toBe(warningsFingerprint([two, one]));
    expect(warningsFingerprint([])).toBeNull();
  });

  it('changes with the text, the code, the place or the number of warnings', () => {
    const original = warningsFingerprint([one]);
    for (const other of [
      [{ ...one, message: 'first!' }],
      [{ ...one, code: 'c' }],
      [{ ...one, path: 'visa' }],
      [one, one],
    ]) {
      expect(warningsFingerprint(other)).not.toBe(original);
    }
  });
});

describe('a change that names no revision', () => {
  it('is refused for every route, and changes nothing', async () => {
    const pack = (await t.drafts('unnamed')).packs[0]!;
    const row = pack.rates[0]!.id;
    const before = await stored(pack.id);

    const answers = [
      await patch(`${PACKS}/${pack.id}`, { packName: 'Renamed' }),
      await post(`${PACKS}/${pack.id}/validate`),
      await post(`${PACKS}/${pack.id}/publish`),
      await post(`${PACKS}/${pack.id}/reject`),
      await post(`${PACKS}/${pack.id}/rollback`),
      await post(`${PACKS}/${pack.id}/hotel-rates`, {
        hotelId: '0'.repeat(24),
        pricingMode: 'on_request',
      }),
      await patch(`${RATES}/${row}`, { flatNote: 'noted' }),
      await del(`${RATES}/${row}`),
      await post(`${RATES}/${row}/confirm-hotel`, { action: 'create' }),
    ];

    expect(answers.map((res) => res.status)).toEqual(answers.map(() => 400));
    expect(await stored(pack.id)).toEqual(before);
  });
});

describe('publishing a pack with warnings', () => {
  it('needs the fingerprint of those warnings; the old yes or no no longer counts', async () => {
    const pack = await warned();
    const publish = (extra: object) =>
      post(`${PACKS}/${pack.id}/publish`, { expectedRevision: pack.revision, ...extra });

    const none = await publish({});
    expect([none.status, none.body.error.code]).toEqual([409, 'warnings_not_acknowledged']);
    const boolean = await publish({ acknowledgeWarnings: true });
    expect([boolean.status, boolean.body.error.code]).toEqual([409, 'warnings_not_acknowledged']);
    expect((await publish({ acknowledgedWarnings: 'yes' })).status).toBe(400);
    const other = await publish({ acknowledgedWarnings: 'a'.repeat(64) });
    expect([other.status, other.body.error.code]).toEqual([409, 'warnings_changed']);
    expect((await read(pack.id)).status).toBe('needs_review');
    expect(await auditCount('ratePackage.publish')).toBe(0);

    const accepted = await publish({ acknowledgedWarnings: pack.warningsFingerprint });
    expect(accepted.status).toBe(200);
    expect(await lastAudit('ratePackage.publish')).toMatchObject({
      warningsFingerprint: pack.warningsFingerprint,
      warningsAcknowledged: pack.validation.warnings.length,
      warningCodes: expect.arrayContaining(['issue_date_missing']),
    });
  });

  it('is refused when the warnings are no longer the ones accepted, and saves the new ones', async () => {
    const pack = await warned();
    await setIssueDate(pack.id, '2001-01-01');

    const res = await post(`${PACKS}/${pack.id}/publish`, {
      expectedRevision: pack.revision,
      acknowledgedWarnings: pack.warningsFingerprint,
    });

    expect([res.status, res.body.error.code]).toEqual([409, 'warnings_changed']);
    const now = await read(pack.id);
    expect(now.status).toBe('needs_review');
    expect(now.warningsFingerprint).not.toBe(pack.warningsFingerprint);
    expect(now.validation.warnings.map((w) => w.code)).toContain('issue_date_old');
  });

  it('still gives the real reason when the new warnings cannot be saved', async () => {
    const pack = await warned();
    const save = RatePackageModel.prototype.save;
    let saves = 0;
    vi.spyOn(RatePackageModel.prototype, 'save').mockImplementation(function (
      this: InstanceType<typeof RatePackageModel>,
      ...args: unknown[]
    ) {
      saves += 1;
      // The first save is inside the refused publish; the second stores its problems.
      if (saves === 2) return Promise.reject(new Error('synthetic save failure'));
      return (save as (...a: unknown[]) => ReturnType<typeof save>).apply(this, args);
    });

    const res = await post(`${PACKS}/${pack.id}/publish`, { expectedRevision: pack.revision });

    expect(saves).toBe(2);
    expect([res.status, res.body.error.code]).toEqual([409, 'warnings_not_acknowledged']);
  });

  it('gives the same fingerprint when rechecked, and refuses a recheck from an old copy', async () => {
    const pack = await warned();
    const again = await post(`${PACKS}/${pack.id}/validate`, { expectedRevision: pack.revision });
    expect(again.body.warningsFingerprint).toBe(pack.warningsFingerprint);
    expect(again.body.revision).toBe(pack.revision);

    expect(
      (await patch(`${PACKS}/${pack.id}`, { expectedRevision: 0, seasonLabel: 'x' })).status,
    ).toBe(200);
    const old = await post(`${PACKS}/${pack.id}/validate`, { expectedRevision: pack.revision });
    expect([old.status, old.body.error.code]).toEqual([409, 'pack_changed']);
  });
});

describe('rolling back', () => {
  /** A live pack and the earlier one, which today has a warning. */
  async function rollbackSubject() {
    const { old, next } = await t.replacement();
    await setIssueDate(old.id, null);
    const preview = (await t.get(`${PACKS}/${next.id}/rollback-preview`)).body;
    const body = {
      expectedRevision: preview.revision as number,
      previousId: preview.previous.id as string,
      previousRevision: preview.previous.revision as number,
      acknowledgedWarnings: preview.warningsFingerprint as string,
    };
    const send = (extra: object = {}) =>
      post(`${PACKS}/${next.id}/rollback`, { ...body, ...extra });
    return { old, next, preview, send };
  }

  it('is summarised first, judged on what is stored today, without changing anything', async () => {
    const { old, next } = await t.replacement();
    await setIssueDate(old.id, null);
    const before = [await stored(old.id), await stored(next.id)];

    const res = await t.get(`${PACKS}/${next.id}/rollback-preview`);

    expect(res.status).toBe(200);
    expect(res.body.previous).toMatchObject({ id: old.id, packName: old.packName });
    expect(res.body.previous.rowCount).toBe(old.rates.length);
    expect(res.body.warnings.map((w: { code: string }) => w.code)).toContain('issue_date_missing');
    expect(res.body.warningsFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect([await stored(old.id), await stored(next.id)]).toEqual(before);
    expect(await auditCount('ratePackage.rollback')).toBe(0);
  });

  it('is refused unless it names the earlier pack as summarised and its warnings', async () => {
    const { old, next, send } = await rollbackSubject();
    for (const [extra, code] of [
      [{ previousId: next.id }, 'pack_changed'],
      [{ previousRevision: 999 }, 'pack_changed'],
      [{ expectedRevision: 999 }, 'pack_changed'],
      [{ acknowledgedWarnings: undefined }, 'warnings_not_acknowledged'],
      [{ acknowledgedWarnings: 'a'.repeat(64) }, 'warnings_changed'],
    ] as const) {
      const res = await send(extra);
      expect([res.status, res.body.error.code]).toEqual([409, code]);
    }
    expect((await read(next.id)).status).toBe('published');
    expect((await read(old.id)).status).toBe('superseded');
    expect(await auditCount('ratePackage.rollback')).toBe(0);
  });

  it('is refused when the warnings change after the summary was read', async () => {
    const { old, send } = await rollbackSubject();
    await setIssueDate(old.id, '2001-01-01');

    const res = await send();

    expect([res.status, res.body.error.code]).toEqual([409, 'warnings_changed']);
  });

  it('restores what was accepted, stores today’s warnings and records them', async () => {
    const { preview, send } = await rollbackSubject();

    const res = await send();

    expect(res.status).toBe(200);
    expect(res.body.warningsFingerprint).toBe(warningsFingerprint(res.body.validation.warnings));
    expect(res.body.validation.warnings.map((w: { code: string }) => w.code)).toContain(
      'issue_date_missing',
    );
    expect(await lastAudit('ratePackage.rollback')).toMatchObject({
      warningsFingerprint: preview.warningsFingerprint,
      warningCodes: expect.arrayContaining(['issue_date_missing']),
    });
  });
});
