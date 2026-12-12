/** What staff are shown about a quote, and lines priced from an infected file. */
import {
  quoteLineAmounts,
  type CalculationResult,
  type QuoteDetail,
  type QuoteLineView,
} from '@marafiq/shared';
import { HttpError } from '../../lib/http-error.js';
import { getCalculation, packsWithInfectedSource } from '../pricing/pricing.service.js';
import { QuoteModel, type LeadDoc, type QuoteDoc } from './lead.model.js';
import { quoteSummary } from './leads.service.js';
import { id, iso, loadQuote, loadLeadOf } from './quote-common.js';
import { refreshExpiry } from './quote-state.js';
import { linesCopiedFrom } from './quote-draft.js';

export function lineViews(quote: QuoteDoc): QuoteLineView[] {
  return quote.lineItems.map((line) => {
    const base = {
      description: line.description,
      supplier: line.supplier,
      quantity: line.quantity,
      unitAmountMinor: line.unitAmountMinor,
      currency: line.currency as 'SAR' | 'PKR',
      notes: line.notes ?? '',
    };
    const amounts = quote.fx?.rate
      ? quoteLineAmounts(base, quote.fx.rate)
      : {
          amountMinor: base.quantity * base.unitAmountMinor,
          amountMinorSAR: base.currency === 'SAR' ? base.quantity * base.unitAmountMinor : 0,
          amountMinorPKR: base.currency === 'PKR' ? base.quantity * base.unitAmountMinor : 0,
        };
    return { ...base, ...amounts };
  });
}

/** The calculation's priced lines whose source file has an infection on record. */
export async function infectedLines(calculation: CalculationResult | null) {
  if (!calculation) return [];
  const infected = await packsWithInfectedSource(
    calculation.rateVersionSnapshot.map((version) => version.packageId),
  );
  return calculation.lineItems.filter(
    (line) => line.kind !== 'flight' && infected.has(line.source.packageId),
  );
}

export type CalculationLines = CalculationResult['lineItems'];

function missingFrom(calculation: CalculationResult | null, infected: CalculationLines): string[] {
  if (!calculation) return [];
  const missing = calculation.missing.map((m) => m.message);
  if (infected.length > 0) {
    missing.push(
      `${infected.length} price(s) in the saved calculation come from a supplier file that failed the malware scan. Do not use them: get these prices from another source.`,
    );
  }
  return missing;
}

export async function getQuoteDetail(quoteId: string): Promise<QuoteDetail> {
  const quote = await refreshExpiry(await loadQuote(quoteId));
  const lead = await loadLeadOf(quote);
  const history = await QuoteModel.find({ leadId: lead._id }).sort({ version: -1 }).lean();
  const calculation = lead.calculationId ? await getCalculation(id(lead.calculationId)) : null;
  const infected = await infectedLines(calculation);
  return {
    id: quote.id as string,
    leadId: lead.id as string,
    reference: lead.reference,
    version: quote.version,
    status: quote.status as QuoteDetail['status'],
    lineItems: lineViews(quote),
    exclusions: [...quote.exclusions],
    terms: quote.terms ?? '',
    fx: quote.fx?.rate
      ? {
          rate: quote.fx.rate,
          ...(quote.fx.usdRate ? { usdRate: quote.fx.usdRate } : {}),
          effectiveAt: (quote.fx.effectiveAt as Date).toISOString(),
        }
      : null,
    totals: {
      totalMinorPKR: quote.totals?.totalMinorPKR ?? 0,
      totalMinorSAR: quote.totals?.totalMinorSAR ?? 0,
    },
    expiresAt: quote.expiresAt.toISOString(),
    sentAt: iso(quote.sentAt),
    acceptedAt: iso(quote.acceptedAt),
    previousId: quote.previousId ? id(quote.previousId) : null,
    replacedById: quote.replacedById ? id(quote.replacedById) : null,
    history: history.map(quoteSummary),
    missingFromCalculation: missingFrom(calculation, infected),
    affectedLines: linesCopiedFrom(quote, calculation, infected),
  };
}

export const calculationOf = async (lead: LeadDoc) =>
  lead.calculationId ? getCalculation(id(lead.calculationId)) : null;

/** The lines holding a price from a file with an infection on record, as things stand now. */
export async function affectedLineNumbers(quote: QuoteDoc, lead: LeadDoc): Promise<number[]> {
  const calculation = await calculationOf(lead);
  return linesCopiedFrom(quote, calculation, await infectedLines(calculation));
}

/**
 * A draft made before an infection was found, or a copy of an older quote, can still hold
 * prices copied from the infected file. Such a quote is not sent.
 */
export async function assertNoInfectedPrices(quote: QuoteDoc, lead: LeadDoc): Promise<void> {
  const numbers = await affectedLineNumbers(quote, lead);
  if (numbers.length === 0) return;
  throw new HttpError(
    409,
    'infected_source_prices',
    `Line(s) ${numbers.join(', ')} use prices from a supplier file that failed the malware scan. Remove them or enter prices from another source, save, then send.`,
  );
}
