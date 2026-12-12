/** Making and editing quote drafts and new versions. */
import {
  quoteTotals,
  type CalculationResult,
  type QuoteDetail,
  type UpdateQuoteBody,
} from '@marafiq/shared';
import mongoose from 'mongoose';
import {
  HttpError,
  conflict,
  isDuplicateKeyError,
  notFound,
  validationFailed,
} from '../../lib/http-error.js';
import { inTransaction } from '../../lib/transaction.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { getCurrentFx } from '../fx/fx.service.js';
import { addDays } from '../pricing/engine.js';
import { getCalculation, todayInPakistan } from '../pricing/pricing.service.js';
import { LeadModel, QuoteModel, type LeadDoc, type QuoteDoc } from './lead.model.js';
import { advanceLead } from './leads.service.js';
import {
  id,
  DEFAULT_QUOTE_TERMS,
  DEFAULT_VALID_DAYS,
  endOfDayPakistan,
  loadQuote,
} from './quote-common.js';
import { refreshExpiry } from './quote-state.js';
import { infectedLines, type CalculationLines, getQuoteDetail } from './quote-views.js';

/** A calendar date as customers read it, e.g. "10 Feb 2027". */
const stayDay = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));

/** Lines and exclusions to start from: the calculator's priced items, in SAR. */
function prefillFrom(calculation: CalculationResult | null, only?: CalculationLines) {
  if (!calculation) return { lineItems: [], exclusions: [] as string[] };
  const lineItems = (only ?? calculation.lineItems).flatMap((line) => {
    if (line.kind === 'flight') return [];
    const source = `${line.source.packName}, sheet dated ${line.source.issueDate ?? 'not stated'}`;
    const units =
      line.kind === 'hotel'
        ? (line.basis === 'per_person' ? line.persons : 1) * line.nights * line.rooms
        : line.persons;
    // Keep quantity x unit when it equals the amount (no markup); otherwise one line at the amount.
    const exact = units * line.unitMinorSAR === line.amountMinorSAR;
    const description =
      line.kind === 'hotel'
        ? `${line.hotelName} (${line.city === 'makkah' ? 'Makkah' : 'Madinah'}), ${line.occupancy.replace('_', ' ')}, check-in ${stayDay(line.firstNight)}, check-out ${stayDay(addDays(line.lastNight, 1))}, ${line.nights} night(s)`
        : line.label.replace(/ × SAR [\d,.]+$/, '');
    return [
      {
        description,
        supplier: line.source.supplierName,
        quantity: exact ? units : 1,
        unitAmountMinor: exact ? line.unitMinorSAR : line.amountMinorSAR,
        currency: 'SAR' as const,
        notes: source,
      },
    ];
  });
  const exclusions = calculation.exclusions
    .filter((note) => note.code !== 'request_a_quote')
    .map((note) => note.message);
  return { lineItems, exclusions };
}

/** What identifies a copied price: who it is from, the amount, and the sheet in its note. */
const priceKey = (line: {
  supplier?: string | null;
  currency?: string | null;
  unitAmountMinor?: number | null;
  notes?: string | null;
}) => JSON.stringify([line.supplier, line.currency, line.unitAmountMinor, line.notes ?? '']);

/**
 * The numbers (from 1) of the quote's lines that still hold a price copied from these lines
 * of the calculation. A line whose supplier, currency, amount or note no longer match was
 * changed by staff, who then answer for it.
 */
export function linesCopiedFrom(
  quote: QuoteDoc,
  calculation: CalculationResult | null,
  infected: CalculationLines,
): number[] {
  if (!calculation || infected.length === 0) return [];
  const blocked = new Set(prefillFrom(calculation, infected).lineItems.map(priceKey));
  return quote.lineItems.flatMap((line, index) => (blocked.has(priceKey(line)) ? [index + 1] : []));
}

/** The parts of a rate row that are stored on a quote. */
function snapshotOf(fx: { rate: string; usdRate?: string | null; effectiveAt: Date }) {
  return {
    rate: fx.rate,
    ...(fx.usdRate ? { usdRate: fx.usdRate } : {}),
    effectiveAt: fx.effectiveAt,
  };
}

async function currentFx() {
  const fx = await getCurrentFx(new Date());
  return fx ? snapshotOf(fx) : null;
}

async function nextVersion(leadId: mongoose.Types.ObjectId): Promise<number> {
  const last = await QuoteModel.findOne({ leadId }).sort({ version: -1 }).select('version').lean();
  return (last?.version ?? 0) + 1;
}

//
// A lead has at most one draft, one sent and one accepted quote. Three things
// keep that true when two requests arrive at the same moment:
//  1. Every change to a lead's quotes first writes the lead (lockLeadQuotes).
//     Inside transactions (production) two such changes then conflict, MongoDB
//     runs one of them again, and its checks see what the other one stored.
//  2. The checks run again inside that unit of work, on the stored state.
//  3. A unique index (ONE_LIVE_QUOTE_INDEX) refuses the second write whatever
//     happens, also on a single server without transactions. Its duplicate-key
//     error becomes a 409 here, never a 500.

const draftExists = (existingId: string) =>
  new HttpError(409, 'draft_exists', 'This lead already has a draft quote. Open it instead.', {
    existingId,
  });

const sentExists = (existingId: string) =>
  new HttpError(
    409,
    'open_quote_exists',
    'This lead has a sent quote. Make a new version of it instead.',
    { existingId },
  );

export const otherQuoteSent = (existingId: string) =>
  new HttpError(
    409,
    'other_quote_sent',
    'The customer already has another quote for this lead. Make a new version of that one instead.',
    { existingId },
  );

/**
 * Write the lead before changing its quotes, and return it as stored now.
 * See (1) above. Call it first inside inTransaction().
 */
async function lockLeadQuotes(leadId: mongoose.Types.ObjectId): Promise<LeadDoc> {
  const lead = await LeadModel.findOneAndUpdate(
    { _id: leadId },
    { $inc: { quoteRevision: 1 } },
    { returnDocument: 'after' },
  );
  if (!lead) throw notFound('Lead');
  return lead;
}

/** Refuse if the lead has a draft, or a sent quote the customer can still accept. */
async function assertNoOpenQuote(leadId: mongoose.Types.ObjectId, now: Date): Promise<void> {
  const open = await QuoteModel.findOne({
    leadId,
    $or: [{ status: 'draft' }, { status: 'sent', expiresAt: { $gt: now } }],
  })
    .select('status')
    .lean();
  if (!open) return;
  throw open.status === 'draft' ? draftExists(id(open._id)) : sentExists(id(open._id));
}

/** What to answer when the index refused a second draft: point at the one that won. */
async function draftConflict(leadId: mongoose.Types.ObjectId): Promise<HttpError> {
  const draft = await QuoteModel.findOne({ leadId, status: 'draft' }).select('_id').lean();
  return draft ? draftExists(id(draft._id)) : conflict();
}

/** POST /admin/leads/:id/quotes: a new draft, prefilled from the calculation. */
export async function createQuote(leadId: string, actor: Actor): Promise<QuoteDetail> {
  const found = mongoose.isValidObjectId(leadId) ? await LeadModel.findById(leadId) : null;
  if (!found) throw notFound('Lead');

  // The friendly check, which also expires a sent quote whose deadline passed.
  // It is repeated on the stored state inside the unit of work below.
  for (const open of await QuoteModel.find({
    leadId: found._id,
    status: { $in: ['draft', 'sent'] },
  })) {
    await refreshExpiry(open);
    if (open.status === 'draft') throw draftExists(open.id as string);
    if (open.status === 'sent') throw sentExists(open.id as string);
  }

  const calculation = found.calculationId ? await getCalculation(id(found.calculationId)) : null;
  // Prices from an infected file are not copied in; the quote screen says how many.
  const infected = new Set(await infectedLines(calculation));
  const prefill = prefillFrom(
    calculation,
    calculation?.lineItems.filter((line) => !infected.has(line)),
  );
  const fx = await currentFx();

  let quote: QuoteDoc;
  try {
    quote = await inTransaction(async () => {
      // Read again on every attempt: a retried transaction starts from the
      // stored lead, not from what an abandoned attempt left in memory.
      const lead = await lockLeadQuotes(found._id);
      await assertNoOpenQuote(lead._id, new Date());
      await advanceLead(lead, 'quote_in_progress', actor);
      const quote = await QuoteModel.create({
        leadId: lead._id,
        version: await nextVersion(lead._id),
        status: 'draft',
        lineItems: prefill.lineItems,
        exclusions: prefill.exclusions,
        terms: DEFAULT_QUOTE_TERMS,
        fx,
        totals: fx
          ? quoteTotals(prefill.lineItems, fx.rate)
          : { totalMinorPKR: 0, totalMinorSAR: 0 },
        expiresAt: endOfDayPakistan(addDays(todayInPakistan(), DEFAULT_VALID_DAYS)),
      });
      // Without transactions another draft may have been created AND sent
      // between the check above and this insert (the index only sees drafts
      // that are still drafts). Look once more now that ours is stored, and
      // withdraw it rather than leave a draft that could never be sent.
      const sent = await QuoteModel.findOne({
        leadId: lead._id,
        status: 'sent',
        expiresAt: { $gt: new Date() },
      })
        .select('_id')
        .lean();
      if (sent) {
        await QuoteModel.deleteOne({ _id: quote._id, status: 'draft' });
        throw sentExists(id(sent._id));
      }
      await recordAudit({
        actor,
        action: 'quote.create',
        entityType: 'quote',
        entityId: quote.id as string,
        after: {
          leadReference: lead.reference,
          version: quote.version,
          lines: prefill.lineItems.length,
        },
      });
      return quote;
    });
  } catch (error) {
    // Someone else's draft got there first (same version number, or the
    // one-draft index). Nothing of ours was stored.
    if (isDuplicateKeyError(error)) throw await draftConflict(found._id);
    throw error;
  }
  return getQuoteDetail(quote.id as string);
}

const notDraft = () =>
  new HttpError(409, 'quote_not_draft', 'Only a draft can be changed. Make a new version instead.');

export const expiryInPast = () =>
  validationFailed(
    { expiresOn: 'Choose today or a later date' },
    { expiresOn: { rule: 'date_past' } },
  );

/** PUT /admin/quotes/:id: drafts only. Totals and FX are recalculated here. */
export async function updateQuote(
  quoteId: string,
  body: UpdateQuoteBody,
  actor: Actor,
): Promise<QuoteDetail> {
  const quote = await loadQuote(quoteId);
  if (quote.status !== 'draft') throw notDraft();
  if (body.expiresOn < todayInPakistan()) {
    throw expiryInPast();
  }
  const fx = await currentFx();
  if (!fx) {
    throw new HttpError(503, 'prices_unavailable', 'Set an exchange rate before building quotes.');
  }
  const lineItems = body.lineItems.map((line) => ({ ...line, notes: line.notes ?? '' }));
  const before = { lines: quote.lineItems.length, totals: { ...quote.totals } };
  const totals = quoteTotals(lineItems, fx.rate);
  const expiresAt = endOfDayPakistan(body.expiresOn);
  // Conditional on the stored status, not the copy checked above: the draft may
  // be sent at this very moment, and a sent quote must never change.
  const updated = await QuoteModel.findOneAndUpdate(
    { _id: quote._id, status: 'draft' },
    { $set: { lineItems, exclusions: body.exclusions, terms: body.terms, fx, totals, expiresAt } },
    { returnDocument: 'after', runValidators: true },
  );
  if (!updated) throw notDraft();
  await recordAudit({
    actor,
    action: 'quote.update',
    entityType: 'quote',
    entityId: quote.id as string,
    before,
    after: { lines: lineItems.length, totals: { ...totals }, expiresAt },
  });
  return getQuoteDetail(quote.id as string);
}

/** POST /admin/quotes/:id/new-version: a draft copy of a sent quote. */
export async function newQuoteVersion(quoteId: string, actor: Actor): Promise<QuoteDetail> {
  const source = await refreshExpiry(await loadQuote(quoteId));
  const notSent = () =>
    new HttpError(409, 'quote_not_sent', 'Only a sent quote can get a new version.');
  if (source.status !== 'sent') throw notSent();
  const existingDraft = () =>
    QuoteModel.findOne({ leadId: source.leadId, status: 'draft' }).select('_id').lean();
  const draft = await existingDraft();
  if (draft) throw draftExists(id(draft._id));
  const fx =
    (await currentFx()) ??
    (source.fx?.rate
      ? snapshotOf({
          rate: source.fx.rate,
          usdRate: source.fx.usdRate,
          effectiveAt: source.fx.effectiveAt as Date,
        })
      : null);
  const lineItems = source.lineItems.map((line) => ({
    description: line.description,
    supplier: line.supplier,
    quantity: line.quantity,
    unitAmountMinor: line.unitAmountMinor,
    currency: line.currency,
    notes: line.notes ?? '',
  }));
  let copy: QuoteDoc;
  try {
    copy = await inTransaction(async () => {
      // Same protection as createQuote: see "One live quote per lead".
      await lockLeadQuotes(source.leadId);
      // On the stored state: the source may have been accepted, declined or
      // replaced, and another draft created, since the checks above.
      if (!(await QuoteModel.exists({ _id: source._id, status: 'sent' }))) throw notSent();
      const racing = await existingDraft();
      if (racing) throw draftExists(id(racing._id));
      const copy = await QuoteModel.create({
        leadId: source.leadId,
        version: await nextVersion(source.leadId),
        status: 'draft',
        lineItems,
        exclusions: [...source.exclusions],
        terms: source.terms,
        fx,
        totals: fx?.rate
          ? quoteTotals(
              lineItems as { quantity: number; unitAmountMinor: number; currency: 'SAR' | 'PKR' }[],
              fx.rate,
            )
          : { totalMinorPKR: 0, totalMinorSAR: 0 },
        expiresAt: endOfDayPakistan(addDays(todayInPakistan(), DEFAULT_VALID_DAYS)),
        previousId: source._id,
      });
      await recordAudit({
        actor,
        action: 'quote.new_version',
        entityType: 'quote',
        entityId: copy.id as string,
        after: { from: source.id as string, version: copy.version },
      });
      return copy;
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) throw await draftConflict(source.leadId);
    throw error;
  }
  return getQuoteDetail(copy.id as string);
}
