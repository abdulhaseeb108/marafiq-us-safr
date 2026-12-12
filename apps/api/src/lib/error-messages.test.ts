/**
 * What the API says when it refuses something. All data here is invented; the AI reader and
 * the malware scanner are stand-ins.
 */
import {
  CreateFlightEstimateBodySchema,
  CreateHotelBodySchema,
  CreateSupplierBodySchema,
  CreateUserBodySchema,
  InquiryBodySchema,
  LoginBodySchema,
  UpdateQuoteBodySchema,
  UpdateSettingsBodySchema,
} from '@marafiq/shared';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { extractionErrorCode } from '../modules/rate-sheets/documents.service.js';
import {
  fakePdf,
  makeSheetApp,
  seedSupplier,
  signInWithRole,
  uploadSheet,
} from '../test/helpers.js';
import { HttpError } from './http-error.js';
import { parseOrThrow } from '../middleware/validate.js';

const LIBRARY_WORDING = /Too small|Too big|Invalid |expected /;

const WORDS = JSON.parse(
  readFileSync(new URL('../../../web/src/locales/en.json', import.meta.url), 'utf8'),
) as { validation: { rules: Record<string, string> } };

function refusalOf(schema: z.ZodType, data: unknown): HttpError {
  try {
    parseOrThrow(schema, data);
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('the input was accepted');
}

describe('refused input', () => {
  const bad: [string, z.ZodType, unknown][] = [
    ['supplier', CreateSupplierBodySchema, { name: '', type: 'x', email: 'abc' }],
    [
      'hotel',
      CreateHotelBodySchema,
      { city: 'makkah', canonicalName: '', aliases: ['a'.repeat(200)], starRating: 9 },
    ],
    ['user', CreateUserBodySchema, { email: 'x', name: '', role: '', password: 'a' }],
    ['sign-in', LoginBodySchema, {}],
    [
      'settings',
      UpdateSettingsBodySchema,
      { markupPercent: null, estimateExpiryHours: 0, responseTimeText: '' },
    ],
    [
      'flight estimate',
      CreateFlightEstimateBodySchema,
      { originCity: '', destination: 'JED', lowMinor: 0, highMinor: 'x', validTo: '', source: '' },
    ],
    [
      'quote',
      UpdateQuoteBodySchema,
      {
        lineItems: [{ description: '', supplier: '', quantity: 0, unitAmountMinor: -1 }],
        exclusions: [],
        terms: '',
        expiresOn: 'tomorrow',
      },
    ],
    ['inquiry', InquiryBodySchema, { traveler: { name: '', phone: '12', email: 'x' } }],
  ];

  it.each(bad)('never uses library wording: %s', (_name, schema, data) => {
    const error = refusalOf(schema, data);
    expect(error.status).toBe(400);
    expect(error.code).toBe('validation_error');
    expect(Object.keys(error.fields ?? {})).not.toHaveLength(0);
    expect(Object.keys(error.fieldRules ?? {})).toEqual(Object.keys(error.fields ?? {}));
    for (const message of Object.values(error.fields ?? {})) {
      expect(message).not.toMatch(LIBRARY_WORDING);
    }
    // The website must have wording for every rule the API can send.
    for (const { rule } of Object.values(error.fieldRules ?? {})) {
      if (rule !== 'required') expect(WORDS.validation.rules).toHaveProperty(rule);
    }
  });

  it('names the rule broken, with the limit', () => {
    const { fieldRules } = refusalOf(CreateSupplierBodySchema, {
      name: 'a'.repeat(200),
      type: 'x',
      email: 'abc',
    });
    expect(fieldRules).toEqual({
      name: { rule: 'too_long', max: 160 },
      type: { rule: 'choice' },
      email: { rule: 'email' },
    });
  });

  it('calls blank and missing values required', () => {
    const { fieldRules } = refusalOf(CreateSupplierBodySchema, { name: '   ' });
    expect(fieldRules).toEqual({ name: { rule: 'required' }, type: { rule: 'required' } });
  });
});

describe('outcome codes for a reading', () => {
  it('treats anything unrecognised as a failed reading, and nothing as no error', () => {
    expect(extractionErrorCode('Extraction failed — enter manually or retry')).toBe('read_failed');
    expect(extractionErrorCode(null)).toBeNull();
  });
});

describe('over HTTP', () => {
  it('sends rules with a refused supplier, and a plain refusal without permission', async () => {
    const { app } = makeSheetApp();
    const { jar } = await signInWithRole(app, 'ops');
    const refused = await request(app)
      .post('/api/v1/admin/suppliers')
      .set('Cookie', jar.header())
      .send({ name: '', type: 'hotel_operator' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.fieldRules).toEqual({ name: { rule: 'required' } });
    expect(JSON.stringify(refused.body)).not.toMatch(LIBRARY_WORDING);

    const { jar: finance } = await signInWithRole(app, 'finance');
    const denied = await request(app)
      .post('/api/v1/admin/suppliers')
      .set('Cookie', finance.header())
      .send({ name: 'Fabricated Test Travel', type: 'hotel_operator' });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('forbidden');
  });

  it('says a file is needed when an upload has none', async () => {
    const { app } = makeSheetApp();
    const { jar } = await signInWithRole(app, 'ops');
    const res = await request(app)
      .post('/api/v1/admin/source-documents')
      .set('Cookie', jar.header())
      .field('supplierId', '64b7f0c2a1b2c3d4e5f600b1');
    expect(res.status).toBe(400);
    expect(res.body.error.fieldRules).toEqual({ file: { rule: 'file_required' } });
  });

  it.each([
    ['an infected file', { status: 'infected' as const }, 'scan_infected'],
    ['a scan that fails', { status: 'error' as const, code: 'scanner_error' }, 'scan_failed'],
  ])('reports %s by code, without asking the AI', async (_what, verdict, expected) => {
    const { app, scanner, extraction } = makeSheetApp();
    const { jar } = await signInWithRole(app, 'ops');
    const supplier = await seedSupplier({ name: 'Fabricated Test Travel' });
    const uploaded = await uploadSheet(app, jar, {
      supplierId: supplier.id,
      fileName: 'made-up.pdf',
      content: fakePdf(expected),
    });
    scanner.verdict = verdict;
    const id = uploaded.body.id as string;
    await request(app)
      .post(`/api/v1/admin/source-documents/${id}/extract`)
      .set('Cookie', jar.header());

    const doc = await request(app)
      .get(`/api/v1/admin/source-documents/${id}`)
      .set('Cookie', jar.header());
    expect(doc.body.extractionErrorCode).toBe(expected);
    expect(extraction.calls).toHaveLength(0);

    if (expected !== 'scan_infected') return;
    // "View original" in a browser gets a readable page; programs still get the code.
    const url = `/api/v1/admin/source-documents/${id}/file`;
    const page = await request(app)
      .get(url)
      .set('Cookie', jar.header())
      .set('Accept', 'text/html,application/xhtml+xml,*/*;q=0.8');
    expect(page.status).toBe(409);
    expect(page.type).toBe('text/html');
    expect(page.text).toContain('Security warning');
    expect(page.text).not.toContain('"error"');
    const data = await request(app).get(url).set('Cookie', jar.header());
    expect(data.body.error.code).toBe('infected_document');
  });

  it('reports a reading the AI could not do', async () => {
    const { app, extraction } = makeSheetApp();
    const { jar } = await signInWithRole(app, 'ops');
    const supplier = await seedSupplier({ name: 'Fabricated Test Travel' });
    const uploaded = await uploadSheet(app, jar, {
      supplierId: supplier.id,
      fileName: 'made-up.pdf',
      content: fakePdf('ai-fails'),
    });
    // Replaced outright, so it can never fall back to a saved sample answer.
    extraction.extract = async () => {
      throw new Error('stand-in failure');
    };
    const id = uploaded.body.id as string;
    await request(app)
      .post(`/api/v1/admin/source-documents/${id}/extract`)
      .set('Cookie', jar.header());
    const doc = await request(app)
      .get(`/api/v1/admin/source-documents/${id}`)
      .set('Cookie', jar.header());
    expect(doc.body.extractionErrorCode).toBe('read_failed');
  });
});
