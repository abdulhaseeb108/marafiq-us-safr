/**
 * One inquiry sent several times must be stored once, however slow the first save
 * is, and a claim left behind by a request that never finished must not block the
 * traveler. Made-up inquiries with no trip to price, so no rate data is needed.
 */
import { CONSENT_TEXT_VERSION } from '@marafiq/shared';
import type { Express } from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryEmail } from '../../adapters/email/email.js';
import { MemoryStorage } from '../../adapters/storage/storage.js';
import { createApp } from '../../app.js';
import { testConfig } from '../../test/helpers.js';
import { LeadModel } from './lead.model.js';

const DAY_MS = 24 * 3_600_000;
/** Longer than the one second a waiting request used to allow. */
const SLOW_SAVE_MS = 2_000;

let app: Express;
let email: MemoryEmail;

beforeEach(() => {
  email = new MemoryEmail();
  app = createApp({ config: testConfig(), deps: { storage: new MemoryStorage(), email } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const submit = () =>
  request(app)
    .post('/api/v1/public/inquiries')
    .set('X-Forwarded-For', '203.0.113.20')
    .send({
      source: 'umrah',
      traveler: {
        name: 'Test Traveller',
        phone: '0300 0000000',
        email: 'traveller@example.com',
        language: 'en',
      },
      notes: 'made-up inquiry',
      consent: { accepted: true, textVersion: CONSENT_TEXT_VERSION },
    });

const claims = () => mongoose.connection.collection('inquiryClaims');
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A single-server MongoDB has no transactions: run the writes the same way. */
function withoutTransactions() {
  vi.spyOn(mongoose.connection, 'transaction').mockImplementation((async (
    work: () => Promise<unknown>,
  ) => {
    await work();
  }) as unknown as typeof mongoose.connection.transaction);
}

/** Every save of a lead takes a while; `failFirst` makes the first one fail. */
function slowSaves({ failFirst = false } = {}) {
  const create = LeadModel.create.bind(LeadModel) as (doc: unknown) => Promise<unknown>;
  let calls = 0;
  vi.spyOn(LeadModel, 'create').mockImplementation((async (doc: unknown) => {
    calls += 1;
    const call = calls;
    await pause(SLOW_SAVE_MS);
    if (failFirst && call === 1) throw new Error('disk full');
    return create(doc);
  }) as unknown as typeof LeadModel.create);
}

/** What a request that stopped half-way leaves: a claim of this age and no lead. */
async function leaveClaim(ageMs: number) {
  expect((await submit()).status).toBe(201);
  await LeadModel.deleteMany({});
  const result = await claims().updateMany(
    {},
    { $set: { expiresAt: new Date(Date.now() + DAY_MS - ageMs) } },
  );
  expect(result.modifiedCount).toBe(1);
  email.sent.length = 0;
}

async function expectOneInquiry(replies: Awaited<ReturnType<typeof submit>>[]) {
  expect(replies.map((r) => r.status)).toEqual(replies.map(() => 201));
  expect(new Set(replies.map((r) => r.body.reference)).size).toBe(1);
  expect(replies.filter((r) => r.body.duplicate === false)).toHaveLength(1);
  expect(await LeadModel.countDocuments()).toBe(1);
  expect(email.sent.filter((m) => m.kind === 'inquiry.ack')).toHaveLength(1);
}

const together = () => Promise.all([submit(), submit(), submit()]);

describe('the same inquiry while the first save is slow', () => {
  it('is stored once without transactions', async () => {
    withoutTransactions();
    slowSaves();
    await expectOneInquiry(await together());
  });

  it('is stored once with transactions', async () => {
    slowSaves();
    await expectOneInquiry(await together());
  });

  it('is saved by a waiting request when the first save fails', async () => {
    withoutTransactions();
    slowSaves({ failFirst: true });
    const replies = await together();
    expect(replies.map((r) => r.status).sort()).toEqual([201, 201, 500]);
    expect(await LeadModel.countDocuments()).toBe(1);
  });
});

describe('a claim with no lead behind it', () => {
  it('is replaced at once when it is old, and the inquiry is saved', async () => {
    withoutTransactions();
    await leaveClaim(5 * 60_000);
    const reply = await submit();
    expect(reply.status).toBe(201);
    expect(reply.body.duplicate).toBe(false);
    expect(await LeadModel.countDocuments()).toBe(1);
  });

  it('is replaced by only one of several requests', async () => {
    withoutTransactions();
    await leaveClaim(5 * 60_000);
    slowSaves();
    await expectOneInquiry(await together());
  });

  it('is left alone while recent: the traveler is asked to try again', async () => {
    withoutTransactions();
    await leaveClaim(0);
    const [before] = await claims().find().toArray();
    const reply = await submit();
    expect(reply.status).toBe(409);
    expect(await LeadModel.countDocuments()).toBe(0);
    expect(await claims().find().toArray()).toEqual([before]);
  });
});
