/**
 * Prices from a file with an infection on record reach no customer: not a new calculation,
 * not the public hotel list, and not a quote made from an earlier calculation. Synthetic
 * suppliers, hotels and prices in the in-memory server only.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { CalculateInputSchema, INQUIRY_SOURCES } from '@marafiq/shared';
import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_ACTOR } from '../../lib/actor.js';
import { AuditEventModel } from '../audit/audit.model.js';
import { DocumentProcessingJobModel } from '../document-intelligence/document-processing.model.js';
import { FxRateModel } from '../fx/fx.model.js';
import { HotelModel } from '../hotels/hotel.model.js';
import { LeadModel, QuoteModel, TravelerModel } from '../leads/lead.model.js';
import {
  acceptPublicQuote,
  createQuote,
  getPublicQuote,
  getQuoteDetail,
  newQuoteVersion,
  sendQuote,
  updateQuote,
} from '../leads/quotes.service.js';
import {
  HotelRateModel,
  RatePackageModel,
  SourceDocumentModel,
  VisaRateModel,
} from '../rate-sheets/rate-sheet.model.js';
import { markDocumentInfected } from '../source-documents/scan-gate.js';
import { SupplierModel } from '../suppliers/supplier.model.js';
import { calculateNow, listPublicHotels, saveCalculation } from './pricing.service.js';

const ARRIVAL = '2031-03-10';
const CHEAP = 11_100;
const DEAR = 33_300;

let hotelId: string;

/** A published pack with one hotel row and visa prices, read from its own made-up file. */
async function publishedPack(label: string, doubleMinor: number, bytes = label) {
  const supplierId = new Types.ObjectId();
  const documentId = new Types.ObjectId();
  const packId = new Types.ObjectId();
  await SupplierModel.collection.insertOne({
    _id: supplierId,
    name: `Synthetic ${label}`,
    searchName: `synthetic ${label}`,
  });
  await SourceDocumentModel.collection.insertOne({
    _id: documentId,
    supplierId,
    sha256: `synthetic-hash-${bytes}`,
    fileKey: `synthetic/${label}`,
    fileName: `${label}.pdf`,
  });
  await RatePackageModel.collection.insertOne({
    _id: packId,
    supplierId,
    sourceDocumentId: documentId,
    packName: `Synthetic pack ${label}`,
    status: 'published',
    version: 1,
    currency: 'SAR',
    nightFrom: '2031-01-01',
    nightTo: '2031-12-31',
    issueDate: '2031-01-01',
    publishedAt: new Date('2031-01-02T00:00:00Z'),
  });
  await HotelRateModel.collection.insertOne({
    packageId: packId,
    hotelId: new Types.ObjectId(hotelId),
    pricingMode: 'derived_per_person',
    roomPriceMinor: null,
    perPersonMinor: { quint: null, quad: null, triple: null, double: doubleMinor },
  });
  await VisaRateModel.collection.insertOne({
    packageId: packId,
    direct: { perPersonMinor: doubleMinor },
  });
  return { packId: String(packId), documentId };
}

const input = () =>
  CalculateInputSchema.parse({
    arrivalDate: ARRIVAL,
    nightsMakkah: 2,
    nightsMadinah: 0,
    order: 'makkah_first',
    travelers: { adults: 2 },
    rooms: [{ occupancy: 'double', persons: 2 }],
    hotels: { makkah: hotelId },
    visa: 'direct',
    flight: 'self',
  });

const packsUsed = async () =>
  (await calculateNow(input())).rateVersionSnapshot.map((version) => version.packageId);

/** An inquiry whose saved calculation was priced now. */
async function inquiry() {
  const calculationId = await saveCalculation(await calculateNow(input()));
  const traveler = await TravelerModel.create({
    name: 'Synthetic Traveler',
    phone: '+923000000000',
    language: 'en',
  });
  const lead = await LeadModel.create({
    reference: 'MSF-2031-000001',
    travelerId: traveler._id,
    contact: { name: 'Synthetic Traveler', email: null, language: 'en' },
    calculationId,
    source: INQUIRY_SOURCES[0],
    status: 'new',
    consent: { textVersion: '1', acceptedAt: new Date() },
    dedupeKey: 'synthetic',
  });
  return lead.id as string;
}

const send = (quoteId: string) =>
  sendQuote(quoteId, SYSTEM_ACTOR, {
    email: { send: () => Promise.reject(new Error('no email in this test')) } as never,
    config: { publicSiteUrl: 'http://site.invalid', staffNotifyEmail: undefined },
  });

beforeEach(async () => {
  const hotel = await HotelModel.create({
    city: 'makkah',
    canonicalName: 'Synthetic Alpha',
    searchNames: ['synthetic alpha'],
  });
  hotelId = hotel.id as string;
  await FxRateModel.collection.insertOne({
    base: 'SAR',
    quote: 'PKR',
    rate: '75.00',
    effectiveAt: new Date('2020-01-01T00:00:00Z'),
    createdAt: new Date('2020-01-01T00:00:00Z'),
  });
});

describe('new calculations and the public hotel list', () => {
  it('stop using a pack once its file is recorded as infected, and use a clean one', async () => {
    const infected = await publishedPack('infected', CHEAP);
    const clean = await publishedPack('clean', DEAR);
    expect(await packsUsed()).toContain(infected.packId);

    await markDocumentInfected(infected.documentId);

    expect(await packsUsed()).toEqual([clean.packId]);
    const [hotel] = await listPublicHotels('makkah', new Date('2031-02-01T00:00:00Z'));
    expect(hotel?.fromPerPerson?.packName).toBe('Synthetic pack clean');
    // The pack stays published: staff decide what happens to it.
    expect((await RatePackageModel.findById(infected.packId))?.status).toBe('published');
  });

  it('offer no price when the only pack is from an infected file', async () => {
    const only = await publishedPack('only', CHEAP);
    await markDocumentInfected(only.documentId);

    const result = await calculateNow(input());
    expect(result.lineItems).toEqual([]);
    expect(result.rateVersionSnapshot).toEqual([]);
    expect(result.missing.length).toBeGreaterThan(0);
    expect(await listPublicHotels('makkah', new Date('2031-02-01T00:00:00Z'))).toEqual([]);
  });

  it.each(['flag only', 'verdict only', 'processing job only', 'identical file'])(
    'honour an infection recorded as: %s',
    async (how) => {
      const marked = await publishedPack('marked', CHEAP, 'shared-bytes');
      const clean = await publishedPack('clean', DEAR);
      if (how === 'flag only') {
        await RatePackageModel.collection.updateOne(
          { _id: new Types.ObjectId(marked.packId) },
          { $set: { sourceFlag: { code: 'infected_source', flaggedAt: new Date() } } },
        );
      } else if (how === 'verdict only') {
        await SourceDocumentModel.collection.updateOne(
          { _id: marked.documentId },
          { $set: { malwareScanStatus: 'infected' } },
        );
      } else if (how === 'processing job only') {
        await DocumentProcessingJobModel.collection.insertOne({
          sourceDocumentId: marked.documentId,
          idempotencyKey: 'synthetic-own-job',
          status: 'infected',
        });
      } else {
        // The same bytes from another supplier, which no published pack was read from.
        await SourceDocumentModel.collection.insertOne({
          _id: new Types.ObjectId(),
          supplierId: new Types.ObjectId(),
          sha256: 'synthetic-hash-shared-bytes',
          fileKey: 'synthetic/twin',
          fileName: 'twin.pdf',
          malwareScanStatus: 'infected',
        });
      }
      expect(await packsUsed()).toEqual([clean.packId]);
    },
  );
});

describe('quotes made from an earlier calculation', () => {
  it('copy no infected price into a new quote, and say so', async () => {
    const only = await publishedPack('only', CHEAP);
    const leadId = await inquiry();
    await markDocumentInfected(only.documentId);

    const quote = await createQuote(leadId, SYSTEM_ACTOR);

    expect(quote.lineItems).toEqual([]);
    expect(quote.missingFromCalculation.join(' ')).toContain('failed the malware scan');
  });

  it('refuse to send a draft made before the infection, until the prices are replaced', async () => {
    const only = await publishedPack('only', CHEAP);
    const leadId = await inquiry();
    const draft = await createQuote(leadId, SYSTEM_ACTOR);
    expect(draft.lineItems.length).toBeGreaterThan(0);
    await markDocumentInfected(only.documentId);

    expect((await getQuoteDetail(draft.id)).missingFromCalculation.join(' ')).toContain(
      'failed the malware scan',
    );
    await expect(send(draft.id)).rejects.toMatchObject({
      status: 409,
      code: 'infected_source_prices',
    });
    expect((await QuoteModel.findById(draft.id))?.status).toBe('draft');

    await updateQuote(
      draft.id,
      {
        lineItems: [
          {
            description: 'Priced again by staff',
            supplier: 'Synthetic other source',
            quantity: 1,
            unitAmountMinor: DEAR,
            currency: 'SAR',
            notes: 'checked by hand',
          },
        ],
        exclusions: [],
        terms: 'Synthetic terms',
        expiresOn: '2031-02-01',
      },
      SYSTEM_ACTOR,
    );
    await expect(send(draft.id)).resolves.toMatchObject({ emailed: false });
  });

  it('send a quote whose source file is not infected', async () => {
    await publishedPack('clean', DEAR);
    const leadId = await inquiry();
    const draft = await createQuote(leadId, SYSTEM_ACTOR);
    expect(draft.lineItems.length).toBeGreaterThan(0);

    await expect(send(draft.id)).resolves.toMatchObject({ emailed: false });
  });
});

describe('accepting a quote that was already sent', () => {
  // A way back out of a request's transaction, taken while there is none.
  const outsideAnyTransaction = AsyncLocalStorage.snapshot();
  afterEach(() => vi.restoreAllMocks());

  const deps = {
    email: { send: () => Promise.reject(new Error('no email in this test')) } as never,
    config: { publicSiteUrl: 'http://site.invalid', staffNotifyEmail: undefined },
  };
  const accept = (token: string) => acceptPublicQuote(token, false, {}, deps);

  async function sent(label = 'only') {
    const pack = await publishedPack(label, CHEAP);
    const leadId = await inquiry();
    const draft = await createQuote(leadId, SYSTEM_ACTOR);
    const { link } = await send(draft.id);
    return { ...pack, leadId, quoteId: draft.id, token: link.split('/q/')[1] as string };
  }

  const statuses = async (quoteId: string, leadId: string) => [
    (await QuoteModel.findById(quoteId))?.status,
    (await LeadModel.findById(leadId))?.status,
  ];
  const audits = (action: string) => AuditEventModel.countDocuments({ action });

  const otherSource = {
    lineItems: [
      {
        description: 'Priced again by staff',
        supplier: 'Synthetic other source',
        quantity: 1,
        unitAmountMinor: DEAR,
        currency: 'SAR' as const,
        notes: 'checked by hand',
      },
    ],
    exclusions: [],
    terms: 'Synthetic terms',
    expiresOn: '2031-02-01',
  };

  it('is refused once its price file is infected, changing neither quote nor inquiry', async () => {
    const q = await sent();
    expect(await getPublicQuote(q.token, false)).toMatchObject({
      canAccept: true,
      needsUpdate: false,
    });
    expect((await getQuoteDetail(q.quoteId)).affectedLines).toEqual([]);

    await markDocumentInfected(q.documentId);

    await expect(accept(q.token)).rejects.toMatchObject({
      status: 409,
      code: 'quote_needs_update',
      message: 'This quote needs to be updated before it can be accepted. Please contact us.',
    });
    expect(await statuses(q.quoteId, q.leadId)).toEqual(['sent', 'quote_sent']);
    expect((await QuoteModel.findById(q.quoteId))?.acceptedAt).toBeNull();
    expect(await audits('quote.accept')).toBe(0);
    expect(await audits('quote.accept_blocked')).toBe(1);

    const view = await getPublicQuote(q.token, false);
    expect(view).toMatchObject({ status: 'sent', canAccept: false, needsUpdate: true });
    // The customer is not told why.
    expect(JSON.stringify(view)).not.toMatch(/malware|infect|virus/i);
    const staff = await getQuoteDetail(q.quoteId);
    expect(staff.affectedLines).toEqual(staff.lineItems.map((_line, index) => index + 1));
  });

  it('works again through a new version priced from another source', async () => {
    const q = await sent();
    await markDocumentInfected(q.documentId);
    const copy = await newQuoteVersion(q.quoteId, SYSTEM_ACTOR);
    await expect(send(copy.id)).rejects.toMatchObject({ code: 'infected_source_prices' });

    await updateQuote(copy.id, otherSource, SYSTEM_ACTOR);
    const { link } = await send(copy.id);

    const accepted = await accept(link.split('/q/')[1] as string);
    expect(accepted).toMatchObject({ status: 'accepted', needsUpdate: false });
  });

  it('leaves a quote whose price file is clean as it was', async () => {
    const q = await sent();
    const unrelated = await publishedPack('unrelated', DEAR);
    await markDocumentInfected(unrelated.documentId);

    await expect(accept(q.token)).resolves.toMatchObject({ status: 'accepted' });
    expect(await statuses(q.quoteId, q.leadId)).toEqual(['accepted', 'accepted']);
  });

  it('does not undo an earlier acceptance, and shows staff the affected lines', async () => {
    const q = await sent();
    await accept(q.token);

    await markDocumentInfected(q.documentId);

    await expect(accept(q.token)).resolves.toMatchObject({
      status: 'accepted',
      needsUpdate: false,
    });
    expect(await statuses(q.quoteId, q.leadId)).toEqual(['accepted', 'accepted']);
    expect((await getQuoteDetail(q.quoteId)).affectedLines?.length).toBeGreaterThan(0);
  });

  it('sees an infection recorded while the acceptance is under way', async () => {
    const q = await sent();
    const real = SourceDocumentModel.updateMany.bind(SourceDocumentModel);
    let holds = 0;
    vi.spyOn(SourceDocumentModel, 'updateMany').mockImplementation(((...args: unknown[]) => {
      holds += 1;
      const write = () => (real as (...a: unknown[]) => PromiseLike<unknown>)(...args);
      if (holds > 1) return write();
      // The acceptance has started and read the quote's calculation. Before it holds the
      // file, the infection is recorded and committed by someone else.
      return (async () => {
        await outsideAnyTransaction(() => markDocumentInfected(q.documentId));
        return write();
      })();
    }) as never);

    await expect(accept(q.token)).rejects.toMatchObject({ code: 'quote_needs_update' });

    // The first attempt collided with the infection and ran again.
    expect(holds).toBe(2);
    expect(await statuses(q.quoteId, q.leadId)).toEqual(['sent', 'quote_sent']);
    expect(await audits('quote.accept')).toBe(0);
  });
});
