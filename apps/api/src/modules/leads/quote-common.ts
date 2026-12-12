/** Dates, link tokens and loading that the other quote files share. */
import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { notFound } from '../../lib/http-error.js';
import { LeadModel, QuoteModel, type LeadDoc, type QuoteDoc } from './lead.model.js';
import { type LeadsDeps } from './leads.service.js';

export const id = (value: unknown) => String(value);

export const iso = (at: Date | null | undefined) => (at ? at.toISOString() : null);

export const DEFAULT_QUOTE_TERMS = [
  'Prices are in the currencies shown, converted at the exchange rate on this quote.',
  'Rates can change without notice until each supplier confirms.',
  'Accepting this quote is a request: we then confirm every part with the suppliers and arrange payment with you.',
  'Visa decisions rest with the issuing authority.',
].join('\n');

/** How long a new quote is valid by default, in days after today (Pakistan time). */
export const DEFAULT_VALID_DAYS = 3;

/** End of a day in Pakistan time (UTC+5, no daylight saving). */
export function endOfDayPakistan(date: string): Date {
  return new Date(`${date}T23:59:59.999+05:00`);
}

export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashQuoteToken(token) };
}

export function hashQuoteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export const quoteLink = (deps: LeadsDeps, token: string) =>
  `${deps.config.publicSiteUrl}/q/${token}`;

export async function loadQuote(quoteId: string): Promise<QuoteDoc> {
  const quote = mongoose.isValidObjectId(quoteId) ? await QuoteModel.findById(quoteId) : null;
  if (!quote) throw notFound('Quote');
  return quote;
}

export async function loadLeadOf(quote: QuoteDoc): Promise<LeadDoc> {
  const lead = await LeadModel.findById(quote.leadId);
  if (!lead) throw notFound('Lead');
  return lead;
}
