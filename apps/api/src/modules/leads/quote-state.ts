/** Keeping a quote's stored state and its lead in step. */
import { QUOTE_TRANSITIONS, assertTransition } from '@marafiq/shared';
import { notFound } from '../../lib/http-error.js';
import { SYSTEM_ACTOR } from '../../lib/actor.js';
import { recordAudit } from '../audit/audit.service.js';
import { QuoteModel, type QuoteDoc } from './lead.model.js';

/** Paths a concurrent writer can change on a sent quote. */
const LIVE_QUOTE_PATHS = ['status', 'acceptedAt', 'expiresAt', 'replacedById'] as const;

/**
 * After a conditional write did not match, bring the in-memory quote up to date
 * with what is stored (callers keep using the same object). The paths are not
 * marked modified, so nothing stale can be written back later.
 */
export async function syncQuoteState(quote: QuoteDoc): Promise<QuoteDoc> {
  const current = await QuoteModel.findById(quote._id).select(LIVE_QUOTE_PATHS.join(' ')).lean();
  if (!current) throw notFound('Quote');
  for (const path of LIVE_QUOTE_PATHS) {
    quote.set(path, current[path]);
    quote.unmarkModified(path);
  }
  return quote;
}

/** A sent quote past its expiry becomes "expired" the first time anyone looks. */
export async function refreshExpiry(quote: QuoteDoc, now: Date = new Date()): Promise<QuoteDoc> {
  if (quote.status !== 'sent' || quote.expiresAt.getTime() > now.getTime()) return quote;
  assertTransition(QUOTE_TRANSITIONS, 'sent', 'expired');
  // Conditional on the stored state, not this copy: the customer may have
  // accepted it (or staff replaced or declined it) since it was read, and an
  // accepted quote must never become "expired".
  const expired = await QuoteModel.updateOne(
    { _id: quote._id, status: 'sent', expiresAt: { $lte: now } },
    { $set: { status: 'expired' } },
  );
  if (expired.matchedCount === 0) return syncQuoteState(quote);
  quote.set('status', 'expired');
  quote.unmarkModified('status');
  await recordAudit({
    actor: SYSTEM_ACTOR,
    action: 'quote.expire',
    entityType: 'quote',
    entityId: quote.id as string,
    before: { status: 'sent' },
    after: { status: 'expired' },
  });
  return quote;
}
