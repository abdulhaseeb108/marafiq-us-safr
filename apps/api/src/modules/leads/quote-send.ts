/** Sending a quote and renewing its link. */
import {
  QUOTE_TRANSITIONS,
  assertTransition,
  type Language,
  type LeadStatus,
  type SendQuoteResponse,
} from '@marafiq/shared';
import { HttpError, conflict, isDuplicateKeyError } from '../../lib/http-error.js';
import { inTransaction } from '../../lib/transaction.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { quoteSent, sendQuietly } from './emails.js';
import { LeadModel, QuoteModel, TravelerModel, leadContact } from './lead.model.js';
import { OPEN_LEAD_STATUSES, advanceLead, leadClosed, type LeadsDeps } from './leads.service.js';
import { id, newToken, quoteLink, loadQuote, loadLeadOf } from './quote-common.js';
import { refreshExpiry } from './quote-state.js';
import { getQuoteDetail, assertNoInfectedPrices } from './quote-views.js';
import { otherQuoteSent, expiryInPast } from './quote-draft.js';

const alreadySent = () => new HttpError(409, 'quote_not_draft', 'This quote was already sent.');

const previousAccepted = () =>
  new HttpError(
    409,
    'previous_accepted',
    'The customer already accepted the previous version. Talk to them before sending a new one.',
  );

/** POST /admin/quotes/:id/send: freezes the draft, makes the link, replaces the previous version. */
export async function sendQuote(
  quoteId: string,
  actor: Actor,
  deps: LeadsDeps,
): Promise<SendQuoteResponse> {
  const quote = await loadQuote(quoteId);
  if (quote.status !== 'draft') throw alreadySent();
  if (quote.lineItems.length === 0) {
    throw new HttpError(400, 'quote_empty', 'Add at least one line before sending.');
  }
  if (!quote.fx?.rate) throw new HttpError(400, 'quote_unsaved', 'Save the quote before sending.');
  if (quote.expiresAt.getTime() <= Date.now()) {
    throw expiryInPast();
  }
  const lead = await loadLeadOf(quote);
  await assertNoInfectedPrices(quote, lead);
  const previous = quote.previousId ? await QuoteModel.findById(quote.previousId) : null;
  if (previous) {
    await refreshExpiry(previous);
    if (previous.status === 'accepted') throw previousAccepted();
  }
  // A closed lead (lost, declined, accepted) gets no more quotes: refuse before writing.
  if (!OPEN_LEAD_STATUSES.includes(lead.status as LeadStatus)) throw leadClosed();
  // The customer holds one quote at a time. The version this draft replaces is
  // dealt with below; any other sent quote for the lead stops the send.
  const notOthers = [quote._id, ...(previous ? [previous._id] : [])];
  for (const other of await QuoteModel.find({
    leadId: lead._id,
    status: 'sent',
    _id: { $nin: notOthers },
  })) {
    await refreshExpiry(other);
    if (other.status === 'sent') throw otherQuoteSent(other.id as string);
  }

  const { token, hash } = newToken();
  const send = async () => {
    // Writes below are conditional on the stored state, not the copies loaded
    // above. The lead goes first: it may have been closed since it was read, and
    // this write only matches an open lead, so a closed lead stops the send
    // before any quote is touched, even without transactions (with one, a close
    // at the same moment also conflicts with this write). Then the previous
    // version (the customer may accept it at this moment), then the draft
    // (another staff click may send it), so a refusal leaves nothing half-done.
    // This lead write is also what makes two sends (or a send and a new draft)
    // for one lead conflict inside transactions; see "One live quote per lead".
    const openLead = await LeadModel.findOneAndUpdate(
      { _id: lead._id, status: { $in: OPEN_LEAD_STATUSES } },
      { $set: { updatedAt: new Date() }, $inc: { quoteRevision: 1 } },
      { returnDocument: 'after' },
    );
    if (!openLead) throw leadClosed();
    // Again on the stored state, before anything else is touched.
    const otherSent = await QuoteModel.findOne({
      leadId: lead._id,
      status: 'sent',
      _id: { $nin: notOthers },
    })
      .select('_id')
      .lean();
    if (otherSent) throw otherQuoteSent(id(otherSent._id));
    await advanceLead(openLead, 'quote_sent', actor);
    if (previous) {
      // The old link now shows "This quote was replaced" and leads to this one.
      assertTransition(QUOTE_TRANSITIONS, 'sent', 'replaced');
      let previousStatus = 'replaced';
      const replaced = await QuoteModel.updateOne(
        { _id: previous._id, status: 'sent' },
        { $set: { status: 'replaced', replacedById: quote._id } },
      );
      let alreadyLinked = false;
      if (replaced.matchedCount === 0) {
        // Not "sent" any more (expired or declined): only link it, unless accepted.
        // (The link does not change the status, so the copy from before the write has it.)
        const linked = await QuoteModel.findOneAndUpdate(
          { _id: previous._id, status: { $ne: 'accepted' } },
          { $set: { replacedById: quote._id } },
          { returnDocument: 'before' },
        ).lean();
        if (!linked) throw previousAccepted();
        previousStatus = linked.status;
        // Another click on "Send" for this same draft got here first: nothing changed,
        // so nothing to record (that click records it; this one stops at the draft below).
        alreadyLinked = id(linked.replacedById) === id(quote._id);
      }
      if (!alreadyLinked) {
        await recordAudit({
          actor,
          action: 'quote.replace',
          entityType: 'quote',
          entityId: previous.id as string,
          after: { status: previousStatus, replacedBy: quote.id as string },
        });
      }
    }
    assertTransition(QUOTE_TRANSITIONS, 'draft', 'sent');
    const sentAt = new Date();
    const sent = await QuoteModel.updateOne(
      { _id: quote._id, status: 'draft' },
      { $set: { status: 'sent', sentAt, publicTokenHash: hash } },
    );
    if (sent.matchedCount === 0) throw alreadySent();
    quote.set({ status: 'sent', sentAt, publicTokenHash: hash });
    await recordAudit({
      actor,
      action: 'quote.send',
      entityType: 'quote',
      entityId: quote.id as string,
      before: { status: 'draft' },
      after: { status: 'sent', version: quote.version },
    });
  };
  try {
    await inTransaction(send);
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    // The index refused "sent": another quote for this lead was sent between
    // the check and the write. A transaction has undone everything already.
    // Without one, the step that replaced the previous version is taken back
    // (each write matches only what this send itself stored, so after a
    // rolled-back transaction they match nothing).
    const other = await QuoteModel.findOne({
      leadId: lead._id,
      status: 'sent',
      _id: { $ne: quote._id },
    })
      .select('_id')
      .lean();
    if (previous) {
      const unlinked = await QuoteModel.updateOne(
        { _id: previous._id, status: { $ne: 'replaced' }, replacedById: quote._id },
        { $set: { replacedById: null } },
      );
      // Back to "sent" if no other quote holds that place. If one does, it is
      // the quote the customer now has: the old link leads there, not to a draft.
      const undone = await QuoteModel.updateOne(
        { _id: previous._id, status: 'replaced', replacedById: quote._id },
        { $set: other ? { replacedById: other._id } : { status: 'sent', replacedById: null } },
      ).catch((undoError: unknown) => {
        if (isDuplicateKeyError(undoError)) return { matchedCount: 0 };
        throw undoError;
      });
      if (unlinked.matchedCount + undone.matchedCount > 0) {
        await recordAudit({
          actor,
          action: 'quote.replace_undone',
          entityType: 'quote',
          entityId: previous.id as string,
          after: { notReplacedBy: quote.id as string, replacedBy: other ? id(other._id) : null },
        });
      }
    }
    throw other ? otherQuoteSent(id(other._id)) : conflict();
  }

  const link = quoteLink(deps, token);
  // Only the email given with this lead's inquiry; no email given = staff share the link.
  const traveler = await TravelerModel.findById(lead.travelerId).select('name language').lean();
  const contact = leadContact(lead, traveler);
  const emailed = contact.email
    ? await sendQuietly(
        deps.email,
        quoteSent(
          contact.email,
          contact.language as Language,
          lead.reference,
          quote.version,
          link,
          quote.expiresAt,
        ),
      )
    : false;
  return { link, emailed, quote: await getQuoteDetail(quote.id as string) };
}

/** POST /admin/quotes/:id/link: a fresh link for a sent quote; the old link stops working. */
export async function rotateQuoteLink(
  quoteId: string,
  actor: Actor,
  deps: LeadsDeps,
): Promise<{ link: string }> {
  const quote = await refreshExpiry(await loadQuote(quoteId));
  const notSent = () =>
    new HttpError(409, 'quote_not_sent', 'Only a sent quote has a link to renew.');
  if (quote.status !== 'sent') throw notSent();
  const { token, hash } = newToken();
  // Conditional on the stored state, not the copy checked above (and never a
  // save of that copy, which would write it back): the customer may accept the
  // quote, or staff replace or decline it, at this moment. Then the link they
  // hold stays as it is and nothing is renewed.
  const renewed = await QuoteModel.updateOne(
    { _id: quote._id, status: 'sent', expiresAt: { $gt: new Date() } },
    { $set: { publicTokenHash: hash } },
  );
  if (renewed.matchedCount === 0) throw notSent();
  await recordAudit({
    actor,
    action: 'quote.link_renewed',
    entityType: 'quote',
    entityId: quote.id as string,
  });
  return { link: quoteLink(deps, token) };
}
