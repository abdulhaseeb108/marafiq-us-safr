/**
 * Permission sweep (docs/02 section 3). Every protected route must be listed
 * here: no token -> 401, wrong role -> 403, allowed role -> success.
 * A second test fails if a route is mounted under /admin but missing below.
 */
import { ROLES, type Role } from '@marafiq/shared';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { asReviewed } from './reviewed.js';
import { listAdminRoutes } from '../app.js';
import { SourceDocumentModel } from '../modules/rate-sheets/rate-sheet.model.js';
import {
  fakePdf,
  makeSheetApp,
  seedFlightEstimate,
  seedHotel,
  seedLeadScenario,
  seedSheetScenario,
  seedSupplier,
  seedUser,
  signInAs,
  uploadSheet,
  signInWithRole,
  TEST_PASSWORD,
} from './helpers.js';

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

interface RouteContext {
  userId: string;
  supplierId: string;
  hotelId: string;
  duplicateHotelId: string;
  flightEstimateId: string;
  documentId: string;
  intelligenceDocumentId: string;
  /** An uploaded sheet with nothing published from it. */
  deletableDocumentId: string;
  reviewPackageId: string;
  rateId: string;
  candidateRateId: string;
  inspectRateId: string;
  inspectHashes: { cropSha256: string; documentSha256: string };
  rollbackPackageId: string;
  leadId: string;
  draftQuoteId: string;
  sentQuoteId: string;
}

interface ProtectedRoute {
  method: Method;
  /** Express path pattern, as mounted. */
  pattern: string;
  allowed: readonly Role[];
  /** Which seeded entity fills :id. Defaults to the user. */
  id?: (ctx: RouteContext) => string;
  body?: (ctx: RouteContext) => object;
  /** Sent as a multipart upload instead of JSON. */
  upload?: (ctx: RouteContext) => { fields: Record<string, string>; file: Buffer; name: string };
}

const ANY_STAFF = ROLES;
const ADMIN_ONLY = ['admin'] as const;
const ADMIN_OPS = ['admin', 'ops'] as const;
const ADMIN_SALES = ['admin', 'sales'] as const;
const QUOTE_READERS = ['admin', 'sales', 'finance'] as const;
const inThreeDays = () => new Date(Date.now() + 3 * 24 * 3_600_000).toISOString().slice(0, 10);

const PROTECTED_ROUTES: ProtectedRoute[] = [
  { method: 'get', pattern: '/api/v1/auth/me', allowed: ANY_STAFF },

  // users (Phase 1)
  { method: 'get', pattern: '/api/v1/admin/users', allowed: ADMIN_ONLY },
  {
    method: 'post',
    pattern: '/api/v1/admin/users',
    allowed: ADMIN_ONLY,
    body: () => ({
      email: `new${Date.now()}@example.com`,
      name: 'New User',
      role: 'ops',
      password: TEST_PASSWORD,
    }),
  },
  { method: 'get', pattern: '/api/v1/admin/users/:id', allowed: ADMIN_ONLY },
  {
    method: 'patch',
    pattern: '/api/v1/admin/users/:id',
    allowed: ADMIN_ONLY,
    body: () => ({ name: 'Renamed' }),
  },
  { method: 'post', pattern: '/api/v1/admin/users/:id/deactivate', allowed: ADMIN_ONLY },
  { method: 'post', pattern: '/api/v1/admin/users/:id/reset-2fa', allowed: ADMIN_ONLY },
  { method: 'get', pattern: '/api/v1/admin/audit', allowed: ADMIN_ONLY },

  // dashboard: every staff role; the sections inside follow the matrix (dashboard.test.ts)
  { method: 'get', pattern: '/api/v1/admin/dashboard', allowed: ANY_STAFF },

  // suppliers
  { method: 'get', pattern: '/api/v1/admin/suppliers', allowed: ADMIN_OPS },
  {
    method: 'post',
    pattern: '/api/v1/admin/suppliers',
    allowed: ADMIN_OPS,
    body: () => ({ name: `Supplier ${Math.random()}`, type: 'hotel_operator' }),
  },
  {
    method: 'get',
    pattern: '/api/v1/admin/suppliers/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.supplierId,
  },
  {
    method: 'patch',
    pattern: '/api/v1/admin/suppliers/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.supplierId,
    body: () => ({ notes: 'Called about rates' }),
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/suppliers/:id/deactivate',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.supplierId,
  },

  // hotels: every staff role may read, only admin and ops may write
  { method: 'get', pattern: '/api/v1/admin/hotels', allowed: ANY_STAFF },
  {
    method: 'get',
    pattern: '/api/v1/admin/hotels/:id',
    allowed: ANY_STAFF,
    id: (ctx) => ctx.hotelId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/hotels',
    allowed: ADMIN_OPS,
    body: () => ({ city: 'makkah', canonicalName: `Hotel ${Math.random()}` }),
  },
  {
    method: 'delete',
    pattern: '/api/v1/admin/hotels/:id',
    allowed: ADMIN_ONLY,
    id: (ctx) => ctx.hotelId,
  },
  {
    method: 'patch',
    pattern: '/api/v1/admin/hotels/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.hotelId,
    body: () => ({ distanceNote: 'Shahra Ajiad' }),
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/hotels/:id/deactivate',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.hotelId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/hotels/:id/merge',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.duplicateHotelId,
    body: (ctx) => ({ targetId: ctx.hotelId }),
  },

  // settings and FX: admin only
  { method: 'get', pattern: '/api/v1/admin/settings', allowed: ADMIN_ONLY },
  {
    method: 'put',
    pattern: '/api/v1/admin/settings',
    allowed: ADMIN_ONLY,
    body: () => ({ markupPercent: 0 }),
  },
  { method: 'get', pattern: '/api/v1/admin/fx', allowed: ADMIN_ONLY },
  {
    method: 'post',
    pattern: '/api/v1/admin/fx',
    allowed: ADMIN_ONLY,
    body: () => ({ rate: '75.00' }),
  },

  // flight estimates
  { method: 'get', pattern: '/api/v1/admin/flight-estimates', allowed: ADMIN_OPS },
  {
    method: 'post',
    pattern: '/api/v1/admin/flight-estimates',
    allowed: ADMIN_OPS,
    body: () => ({
      originCity: `City ${Math.random()}`,
      destination: 'JED',
      lowMinor: 15_000_000,
      highMinor: 21_000_000,
      validTo: '2027-12-31',
      source: 'partner quote',
    }),
  },
  {
    method: 'get',
    pattern: '/api/v1/admin/flight-estimates/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.flightEstimateId,
  },
  {
    method: 'patch',
    pattern: '/api/v1/admin/flight-estimates/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.flightEstimateId,
    body: () => ({ note: 'Updated note' }),
  },

  // rate sheets: upload, review and publish are admin and ops
  {
    method: 'post',
    pattern: '/api/v1/admin/source-documents',
    allowed: ADMIN_OPS,
    upload: (ctx) => ({
      fields: { supplierId: ctx.supplierId },
      file: fakePdf(`sweep ${Math.random()}`),
      name: 'sheet.pdf',
    }),
  },
  { method: 'get', pattern: '/api/v1/admin/source-documents', allowed: ADMIN_OPS },
  {
    method: 'delete',
    pattern: '/api/v1/admin/source-documents/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.deletableDocumentId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/document-intelligence/source-documents',
    allowed: ADMIN_OPS,
    upload: (ctx) => ({
      fields: { supplierId: ctx.supplierId },
      file: fakePdf(`intelligence sweep ${Math.random()}`),
      name: 'supplier.pdf',
    }),
  },
  {
    method: 'get',
    pattern: '/api/v1/admin/document-intelligence/source-documents/:id/file',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.intelligenceDocumentId,
  },
  {
    method: 'get',
    pattern: '/api/v1/admin/document-intelligence/source-documents/:id/processing',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.intelligenceDocumentId,
  },
  {
    method: 'get',
    pattern: '/api/v1/admin/document-intelligence/source-documents/:id/evidence',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.intelligenceDocumentId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/document-intelligence/source-documents/:id/retry',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.intelligenceDocumentId,
  },
  {
    method: 'get',
    pattern: '/api/v1/admin/source-documents/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.documentId,
  },
  {
    method: 'get',
    pattern: '/api/v1/admin/source-documents/:id/file',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.documentId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/source-documents/:id/extract',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.documentId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/source-documents/:id/rate-packages',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.documentId,
    body: () => ({ packName: 'Typed In' }),
  },
  { method: 'get', pattern: '/api/v1/admin/rate-packages', allowed: ADMIN_OPS },
  {
    method: 'get',
    pattern: '/api/v1/admin/rate-packages/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.reviewPackageId,
  },
  {
    method: 'patch',
    pattern: '/api/v1/admin/rate-packages/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.reviewPackageId,
    body: () => ({ packName: 'Renamed Pack' }),
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/rate-packages/:id/validate',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.reviewPackageId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/rate-packages/:id/publish',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.reviewPackageId,
    body: () => ({ acknowledgeWarnings: true }),
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/rate-packages/:id/reject',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.reviewPackageId,
  },
  {
    method: 'get',
    pattern: '/api/v1/admin/rate-packages/:id/rollback-preview',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.rollbackPackageId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/rate-packages/:id/rollback',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.rollbackPackageId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/rate-packages/:id/correction',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.rollbackPackageId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/rate-packages/:id/hotel-rates',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.reviewPackageId,
    body: (ctx) => ({ hotelId: ctx.duplicateHotelId, pricingMode: 'on_request' }),
  },
  {
    method: 'patch',
    pattern: '/api/v1/admin/hotel-rates/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.rateId,
    body: () => ({ flatNote: 'Checked against the sheet' }),
  },
  {
    // The original row, drawn from the stored file: staff who review rates only.
    method: 'get',
    pattern: '/api/v1/admin/hotel-rates/:id/source-inspection',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.inspectRateId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/hotel-rates/:id/name-decision',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.inspectRateId,
    body: (ctx) => ({
      decision: 'one_hotel',
      hotelId: ctx.hotelId,
      confirmOneHotel: true,
      reason: 'Seen on the original row',
      inspection: ctx.inspectHashes,
      expectedRevision: 0,
    }),
  },
  {
    method: 'delete',
    pattern: '/api/v1/admin/hotel-rates/:id',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.rateId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/hotel-rates/:id/confirm-hotel',
    allowed: ADMIN_OPS,
    id: (ctx) => ctx.candidateRateId,
    body: () => ({ action: 'create' }),
  },

  // leads: every staff role reads; admin and sales manage (Phase 6)
  { method: 'get', pattern: '/api/v1/admin/leads', allowed: ANY_STAFF },
  { method: 'get', pattern: '/api/v1/admin/leads/assignees', allowed: ADMIN_SALES },
  {
    method: 'get',
    pattern: '/api/v1/admin/leads/:id',
    allowed: ANY_STAFF,
    id: (ctx) => ctx.leadId,
  },
  {
    method: 'patch',
    pattern: '/api/v1/admin/leads/:id',
    allowed: ADMIN_SALES,
    id: (ctx) => ctx.leadId,
    body: () => ({ status: 'contacted' }),
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/leads/:id/notes',
    allowed: ADMIN_SALES,
    id: (ctx) => ctx.leadId,
    body: () => ({ body: 'Called; will send a quote today' }),
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/leads/:id/messages',
    allowed: ADMIN_SALES,
    id: (ctx) => ctx.leadId,
    body: () => ({ body: 'Sent the hotel options on WhatsApp', channel: 'whatsapp_manual' }),
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/leads/:id/quotes',
    allowed: ADMIN_SALES,
    id: (ctx) => ctx.leadId,
  },

  // quotes: admin and sales build and send; finance reads; ops has no access
  {
    method: 'get',
    pattern: '/api/v1/admin/quotes/:id',
    allowed: QUOTE_READERS,
    id: (ctx) => ctx.draftQuoteId,
  },
  {
    method: 'put',
    pattern: '/api/v1/admin/quotes/:id',
    allowed: ADMIN_SALES,
    id: (ctx) => ctx.draftQuoteId,
    body: () => ({
      lineItems: [
        {
          description: 'Visa',
          supplier: 'WMT',
          quantity: 2,
          unitAmountMinor: 55_000,
          currency: 'SAR',
        },
      ],
      exclusions: ['Meals'],
      terms: 'Terms',
      expiresOn: inThreeDays(),
    }),
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/quotes/:id/send',
    allowed: ADMIN_SALES,
    id: (ctx) => ctx.draftQuoteId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/quotes/:id/new-version',
    allowed: ADMIN_SALES,
    id: (ctx) => ctx.sentQuoteId,
  },
  {
    method: 'post',
    pattern: '/api/v1/admin/quotes/:id/link',
    allowed: ADMIN_SALES,
    id: (ctx) => ctx.sentQuoteId,
  },
];

function send(app: Express, route: ProtectedRoute, ctx: RouteContext, cookie?: string) {
  const path = route.pattern.replace(':id', route.id ? route.id(ctx) : ctx.userId);
  let req = request(app)[route.method](path);
  if (cookie) req = req.set('Cookie', cookie);
  if (route.upload) {
    const { fields, file, name } = route.upload(ctx);
    for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
    return req.attach('file', file, { filename: name, contentType: 'application/pdf' });
  }
  return route.body ? req.send(route.body(ctx)) : req;
}

/**
 * The same request, for the roles that are allowed to make it. A rate pack change must name
 * the revision its sender read (and the warnings accepted), so those are filled in.
 */
async function sendAllowed(app: Express, route: ProtectedRoute, ctx: RouteContext, cookie: string) {
  if (route.upload || route.method === 'get') return send(app, route, ctx, cookie);
  const path = route.pattern.replace(':id', route.id ? route.id(ctx) : ctx.userId);
  const reviewed = await asReviewed(
    route.method as 'post' | 'patch' | 'delete',
    path,
    route.body ? (route.body(ctx) as object) : {},
  );
  const req = request(app)[route.method](reviewed.url).set('Cookie', cookie);
  const empty = Object.keys(reviewed.body).length === 0;
  return route.method === 'delete' || (empty && !route.body) ? req : req.send(reviewed.body);
}

describe('permission sweep', () => {
  let app: Express;
  let ctx: RouteContext;

  beforeEach(async () => {
    const sheets = makeSheetApp();
    app = sheets.app;
    const [user, supplier, hotel, duplicate, flight] = await Promise.all([
      seedUser({ role: 'finance', email: 'target@example.com' }),
      seedSupplier(),
      seedHotel({ canonicalName: 'Qila Ajiyad' }),
      seedHotel({ canonicalName: 'Qila Ajyad Old' }),
      seedFlightEstimate(),
    ]);
    const scenario = await seedSheetScenario(sheets.storage, {
      supplierId: supplier.id,
      hotelId: hotel.id,
    });
    const uploader = await seedUser({ role: 'ops' });
    const upload = await request(app)
      .post('/api/v1/admin/document-intelligence/source-documents')
      .set('Cookie', (await signInAs(app, uploader)).header())
      .field('supplierId', supplier.id)
      .attach('file', fakePdf('permission sweep intelligence'), {
        filename: 'supplier.pdf',
        contentType: 'application/pdf',
      });
    expect(upload.status).toBe(201);
    // Evidence is shown only for a file with a clean verdict, and this sweep is about roles.
    await SourceDocumentModel.updateOne(
      { _id: upload.body.documentId },
      { $set: { malwareScanStatus: 'clean' } },
    );
    const spare = await uploadSheet(app, await signInAs(app, uploader), {
      supplierId: supplier.id,
      fileName: 'spare.pdf',
    });
    expect(spare.status).toBe(201);
    const leads = await seedLeadScenario();
    ctx = {
      userId: user.id,
      supplierId: supplier.id,
      hotelId: hotel.id,
      duplicateHotelId: duplicate.id,
      flightEstimateId: flight.id,
      intelligenceDocumentId: upload.body.documentId as string,
      deletableDocumentId: spare.body.id as string,
      ...scenario,
      ...leads,
    };
  });

  it('lists every route mounted under /admin', () => {
    const listed = PROTECTED_ROUTES.filter((r) => r.pattern.startsWith('/api/v1/admin')).map(
      (r) => `${r.method.toUpperCase()} ${r.pattern}`,
    );
    expect(listAdminRoutes().sort()).toEqual(listed.sort());
  });

  describe.each(PROTECTED_ROUTES)('$method $pattern', (route) => {
    it('returns 401 without a token', async () => {
      const res = await send(app, route, ctx);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('unauthenticated');
    });

    it('returns 401 for a garbage token', async () => {
      const res = await send(app, route, ctx, 'msf_access=not-a-jwt');
      expect(res.status).toBe(401);
    });

    const denied = ROLES.filter((role) => !route.allowed.includes(role));
    if (denied.length > 0) {
      it.each(denied)('returns 403 for role %s', async (role) => {
        const { jar } = await signInWithRole(app, role);
        const res = await send(app, route, ctx, jar.header());
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('forbidden');
      });
    }

    it.each([...route.allowed])('succeeds for role %s', async (role) => {
      const { jar } = await signInWithRole(app, role);
      const res = await sendAllowed(app, route, ctx, jar.header());
      expect(res.status).toBeGreaterThanOrEqual(200);
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    });
  });

  it('keeps public routes open', async () => {
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
    expect((await request(app).get('/api/v1/public/config')).status).toBe(200);
  });
});
