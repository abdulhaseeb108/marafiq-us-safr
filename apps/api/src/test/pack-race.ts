/**
 * Helpers for staging races between requests, with synthetic data only.
 *
 * No delay decides the order. One request is held at a chosen call, the competing change
 * is made, and only then is the first let go. When the competitor cannot finish while the
 * first is held, the helpers wait until the database is visibly making it wait.
 */
import type { RatePackageDetail } from '@marafiq/shared';
import request, { type Response } from 'supertest';
import { expect, vi } from 'vitest';
import {
  HotelRateModel,
  RatePackageModel,
  VisaRateModel,
} from '../modules/rate-sheets/rate-sheet.model.js';
import { AuditEventModel } from '../modules/audit/audit.model.js';
import { RateLockModel } from '../modules/rate-sheets/rate-lock.model.js';
import { loadSavedAnswer, seedSyntheticHotels } from './gemini-answers.js';
import { fakePdf, makeSheetApp, seedSupplier, seedUser, signInAs, uploadSheet } from './helpers.js';
import { asReviewed } from './reviewed.js';

export const DOCS = '/api/v1/admin/source-documents';
export const PACKS = '/api/v1/admin/rate-packages';
export const RATES = '/api/v1/admin/hotel-rates';

/** A value a test cannot do without. */
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('A value the test needs is missing.');
  return value;
}

// --- holding a call -----------------------------------------------------------------

export interface Gate {
  /** Resolves when the held call arrives. */
  reached: Promise<void>;
  release(): void;
}

function newGate() {
  let arrive!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const opened = new Promise<void>((resolve) => (release = resolve));
  return { reached, release, arrive, opened };
}

/**
 * Holds the next `times` calls of `target[method]` that match, each at its own gate.
 * Later calls, and calls that do not match, run as usual.
 */
export function holdCalls(
  target: object,
  method: string,
  options: { times?: number; match?: (args: unknown[]) => boolean } = {},
): Gate[] {
  const gates = Array.from({ length: options.times ?? 1 }, newGate);
  const holder = target as Record<string, (...args: unknown[]) => unknown>;
  const original = required(holder[method]);
  let taken = 0;
  vi.spyOn(holder, method).mockImplementation(async function (this: unknown, ...args: unknown[]) {
    if (taken < gates.length && (options.match?.(args) ?? true)) {
      const gate = required(gates[taken++]);
      gate.arrive();
      await gate.opened;
    }
    return original.apply(this, args);
  });
  return gates;
}

/** Like holdCalls, for one call, but holds it after it has done its work. */
export function holdAfter(target: object, method: string): Gate {
  const gate = newGate();
  const holder = target as Record<string, (...args: unknown[]) => unknown>;
  const original = required(holder[method]);
  let taken = false;
  vi.spyOn(holder, method).mockImplementation(async function (this: unknown, ...args: unknown[]) {
    const first = !taken;
    taken = true;
    const result = await original.apply(this, args);
    if (first) {
      gate.arrive();
      await gate.opened;
    }
    return result;
  });
  return gate;
}

/** Holds a transaction just before it commits: at the audit entry written inside it. */
export const holdBeforeCommit = (action: string): Gate =>
  required(
    holdCalls(AuditEventModel, 'create', {
      match: ([entry]) => (entry as { action?: string }).action === action,
    })[0],
  );

// --- evidence that two requests really overlapped --------------------------------

export interface Pending {
  done: boolean;
  result: Promise<Response>;
}

/** Sends a request now (supertest otherwise waits until it is awaited). */
export function launch(test: PromiseLike<Response>): Pending {
  const pending = { done: false } as Pending;
  // `then` is called here and now, which is what sends the request. Wrapping what it
  // returns only gives callers a real promise.
  pending.result = Promise.resolve(
    test.then((response) => {
      pending.done = true;
      return response;
    }),
  );
  return pending;
}

/** The database's answer to a write another uncommitted transaction has already made. */
const WRITE_CONFLICT = 112;

export const HOTEL_LINKS = 'hotel-links';
export const supplierLock = (supplierId: string) => `supplier:${supplierId}`;

/** Records every rate lock that a transaction found taken by another, uncommitted one. */
export function watchLockConflicts() {
  const conflicts: string[] = [];
  const holder = RateLockModel as unknown as {
    updateOne: (...args: unknown[]) => PromiseLike<unknown>;
  };
  const original = holder.updateOne.bind(RateLockModel);
  vi.spyOn(holder, 'updateOne').mockImplementation((async (...args: unknown[]) => {
    try {
      return await original(...args);
    } catch (error) {
      if ((error as { code?: number }).code === WRITE_CONFLICT) {
        conflicts.push((args[0] as { _id: string })._id);
      }
      throw error;
    }
  }) as never);
  return {
    mark: () => conflicts.length,
    since: (mark: number): string[] => [...new Set(conflicts.slice(mark))].sort(),
  };
}

export type Overlap = { competitor: 'finished' } | { competitor: 'blocked'; on: string[] };

/** The competitor was made to wait: the database refused it this lock while it was held. */
export const blockedOn = (lock: string): Overlap => ({ competitor: 'blocked', on: [lock] });
/** The competitor ran from start to finish while the first request was still open. */
export const ranAlongside: Overlap = { competitor: 'finished' };

const NO_EVIDENCE_AFTER_MS = 30_000;

/**
 * What the competitor did while `holder` was still open. It only ever returns on evidence:
 * a lock the database refused the competitor, or the competitor finishing. It throws if the
 * first request had already finished, so the two could only have run one after the other,
 * and if time passes with no evidence either way. Waiting is never taken as proof.
 */
export async function observeOverlap(
  holder: { done: boolean },
  competitor: { done: boolean },
  conflicts: { since: (mark: number) => string[] },
  mark: number,
  giveUpAfterMs = NO_EVIDENCE_AFTER_MS,
): Promise<Overlap> {
  const deadline = Date.now() + giveUpAfterMs;
  for (;;) {
    if (holder.done) {
      throw new Error('Not concurrent: the first request had already finished.');
    }
    if (competitor.done) return ranAlongside;
    const refused = conflicts.since(mark);
    if (refused.length > 0) return { competitor: 'blocked', on: refused };
    if (Date.now() >= deadline) {
      throw new Error(
        'No evidence of concurrency: the competitor neither finished nor met a lock.',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Releases a held request, first making sure it was in fact still open until now. */
export function letGo(held: { done: boolean }, gate: Gate): void {
  expect(held.done, 'the held request must still be open when it is released').toBe(false);
  gate.release();
}

// --- an application with synthetic sheets --------------------------------------------

export async function raceApp() {
  const sheets = makeSheetApp();
  const { app, extraction, storage, scanner } = sheets;
  // Without this, an unexpected extract call would fall back to a real-data fixture.
  const answer = extraction.extract.bind(extraction);
  extraction.extract = async (input) => {
    if (extraction.queue.length === 0) throw new Error('no synthetic answer was queued');
    return answer(input);
  };
  const jar = await signInAs(app, await seedUser({ role: 'ops' }));
  const supplierId = (await seedSupplier({ name: 'Example Test Supplier' })).id;
  await seedSyntheticHotels();

  const get = (url: string) => request(app).get(url).set('Cookie', jar.header());
  // Each change is sent as by someone who has just read the pack (test/reviewed.ts).
  const change = async (method: 'post' | 'patch' | 'delete', url: string, body: object = {}) => {
    const sent = await asReviewed(method, url, body);
    const started = request(app)[method](sent.url).set('Cookie', jar.header());
    return method === 'delete' ? started : started.send(sent.body);
  };
  const post = (url: string, body: object = {}) => change('post', url, body);
  const patch = (url: string, body: object) => change('patch', url, body);
  const del = (url: string) => change('delete', url);

  const upload = async (label: string, supplier = supplierId) => {
    const res = await uploadSheet(app, jar, {
      supplierId: supplier,
      fileName: `${label}.pdf`,
      content: fakePdf(label),
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const readWithAi = (documentId: string) => {
    extraction.queue.push(loadSavedAnswer('file2-live'));
    return post(`${DOCS}/${documentId}/extract`);
  };
  const detail = async (packId: string) =>
    (await get(`${PACKS}/${packId}`)).body as RatePackageDetail & { revision?: number };
  /** An uploaded and read sheet: three drafts, ordered by first night. */
  const drafts = async (label: string, supplier = supplierId) => {
    const documentId = await upload(label, supplier);
    expect((await readWithAi(documentId)).status).toBe(202);
    const found = await RatePackageModel.find({
      sourceDocumentId: documentId,
      status: 'needs_review',
    }).sort({ nightFrom: 1 });
    const packs = await Promise.all(found.map((pack) => detail(pack.id as string)));
    expect(packs).toHaveLength(3);
    return { documentId, packs };
  };
  const publish = (packId: string, body: object = {}) =>
    post(`${PACKS}/${packId}/publish`, { acknowledgeWarnings: true, ...body });
  const reject = (packId: string, body: object = {}) => post(`${PACKS}/${packId}/reject`, body);
  const rollback = (packId: string, body: object = {}) => post(`${PACKS}/${packId}/rollback`, body);
  /** Gives a draft the nights of another, so that the two overlap. */
  const sameNights = async (packId: string, as: RatePackageDetail) => {
    const res = await patch(`${PACKS}/${packId}`, { nightFrom: as.nightFrom, nightTo: as.nightTo });
    expect(res.status).toBe(200);
  };
  /** `old` published, then replaced by the published `next`. */
  const replacement = async (label = 'pair') => {
    const first = await drafts(`${label} earlier`);
    const old = required(first.packs[0]);
    expect((await publish(old.id)).status).toBe(200);
    const second = await drafts(`${label} later`);
    const next = required(second.packs[0]);
    await sameNights(next.id, old);
    expect((await patch(`${PACKS}/${next.id}`, { supersedesId: old.id })).status).toBe(200);
    expect((await publish(next.id)).status).toBe(200);
    return { first, second, old, next };
  };

  return {
    ...sheets,
    storage,
    scanner,
    jar,
    supplierId,
    get,
    post,
    patch,
    del,
    upload,
    readWithAi,
    detail,
    drafts,
    publish,
    reject,
    rollback,
    sameNights,
    replacement,
  };
}

export type RaceApp = Awaited<ReturnType<typeof raceApp>>;

// --- what is stored ------------------------------------------------------------------

/** The parts of a pack that publishing validates, from the database. */
export async function stored(packId: string) {
  const pack = required(await RatePackageModel.findById(packId).lean());
  const rows = await HotelRateModel.find({ packageId: packId }).lean();
  const visa = await VisaRateModel.findOne({ packageId: packId }).lean();
  return {
    status: pack.status,
    packName: pack.packName,
    nightFrom: pack.nightFrom,
    nightTo: pack.nightTo,
    visaDirect: visa?.direct?.perPersonMinor ?? null,
    rows: rows
      .map(
        (r) =>
          `${String(r.hotelId ?? '-')}|${r.pricingMode}|${r.roomPriceMinor}|${r.flatNote ?? ''}`,
      )
      .sort(),
  };
}

/** The same parts, as a response described them. */
export function described(body: RatePackageDetail) {
  return {
    status: body.status,
    packName: body.packName,
    nightFrom: body.nightFrom,
    nightTo: body.nightTo,
    visaDirect: body.visa.directPerPersonMinor,
    rows: body.rates
      .map((r) => `${r.hotelId ?? '-'}|${r.pricingMode}|${r.roomPriceMinor}|${r.flatNote ?? ''}`)
      .sort(),
  };
}

/** Pairs of this supplier's published packs that cover a night in common. */
export async function liveOverlaps(supplierId: string): Promise<number> {
  const live = await RatePackageModel.find({ supplierId, status: 'published' }).lean();
  let pairs = 0;
  for (const [index, a] of live.entries()) {
    for (const b of live.slice(index + 1)) {
      const [from, to] = [required(a.nightFrom), required(a.nightTo)];
      if (from <= required(b.nightTo) && required(b.nightFrom) <= to) pairs += 1;
    }
  }
  return pairs;
}

export const auditCount = (action: string) => AuditEventModel.countDocuments({ action });
