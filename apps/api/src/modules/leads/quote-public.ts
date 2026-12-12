/** The customer's private link: viewing, accepting and asking about a quote. */
import {
  LEAD_TRANSITIONS,
  QUOTE_TOKEN_PATTERN,
  QUOTE_TRANSITIONS,
  assertTransition,
  type CustomerVisibleQuoteStatus,
  type PublicQuoteView,
} from '@marafiq/shared';
import { HttpError, isDuplicateKeyError } from '../../lib/http-error.js';
import { inTransaction } from '../../lib/transaction.js';
import { recordAudit, type Actor } from '../audit/audit.service.js';
import { holdPriceSources } from '../pricing/pricing.service.js';
import { sendQuietly, staffNotice } from './emails.js';
import {
  LeadModel,
  MessageModel,
  QuoteModel,
  TravelerModel,
  leadContact,
  type QuoteDoc,
} from './lead.model.js';
import { storedLeadStatus, syncLeadStatus, type LeadsDeps } from './leads.service.js';
import { iso, hashQuoteToken, loadQuote, loadLeadOf } from './quote-common.js';
import { syncQuoteState, refreshExpiry } from './quote-state.js';
import { lineViews, infectedLines, calculationOf, affectedLineNumbers } from './quote-views.js';
import { linesCopiedFrom } from './quote-draft.js';

const linkNotFound = () =>
  new HttpError(404, 'quote_not_found', 'This link is not valid. Please check it or contact us.');

/** The quote a token opens; with follow, the newest version it was replaced by. */
async function resolveToken(
  token: string,
  follow: boolean,
): Promise<{ quote: QuoteDoc; viaOlderLink: boolean }> {
  if (!QUOTE_TOKEN_PATTERN.test(token)) throw linkNotFound();
  let quote = await QuoteModel.findOne({ publicTokenHash: hashQuoteToken(token) });
  if (!quote) throw linkNotFound();
  await refreshExpiry(quote);
  let viaOlderLink = false;
  if (follow) {
    for (let hops = 0; quote.replacedById && hops < 50; hops += 1) {
      const next: QuoteDoc | null = await QuoteModel.findById(quote.replacedById);
      if (!next || next.status === 'draft') break;
      quote = await refreshExpiry(next);
      viaOlderLink = true;
    }
  }
  return { quote, viaOlderLink };
}

async function publicView(quote: QuoteDoc, viaOlderLink: boolean): Promise<PublicQuoteView> {
  const lead = await loadLeadOf(quote);
  const traveler = await TravelerModel.findById(lead.travelerId).select('name language').lean();
  // Only sent quotes have tokens, so a customer never sees a draft.
  const status = quote.status as CustomerVisibleQuoteStatus;
  // The customer is only told that it needs updating, never why.
  const needsUpdate = status === 'sent' && (await affectedLineNumbers(quote, lead)).length > 0;
  return {
    reference: lead.reference,
    version: quote.version,
    status,
    travelerName: leadContact(lead, traveler).name,
    lineItems: lineViews(quote),
    exclusions: [...quote.exclusions],
    terms: quote.terms ?? '',
    fx: {
      rate: quote.fx?.rate ?? '',
      ...(quote.fx?.usdRate ? { usdRate: quote.fx.usdRate } : {}),
      effectiveAt: ((quote.fx?.effectiveAt as Date | undefined) ?? quote.updatedAt).toISOString(),
    },
    totals: {
      totalMinorPKR: quote.totals?.totalMinorPKR ?? 0,
      totalMinorSAR: quote.totals?.totalMinorSAR ?? 0,
    },
    sentAt: (quote.sentAt ?? quote.updatedAt).toISOString(),
    expiresAt: quote.expiresAt.toISOString(),
    acceptedAt: iso(quote.acceptedAt),
    canAccept: status === 'sent' && !needsUpdate,
    needsUpdate,
    viaOlderLink,
    hasNewerVersion: Boolean(quote.replacedById),
  };
}

export async function getPublicQuote(token: string, follow: boolean): Promise<PublicQuoteView> {
  const { quote, viaOlderLink } = await resolveToken(token, follow);
  return publicView(quote, viaOlderLink);
}

/** "Accept quote": records the request; it does not book anything. */
export async function acceptPublicQuote(
  token: string,
  follow: boolean,
  request: { ip?: string },
  deps: LeadsDeps,
): Promise<PublicQuoteView> {
  const { quote, viaOlderLink } = await resolveToken(token, follow);
  const cannotAccept = (status: string) =>
    new HttpError(409, `quote_${status}`, 'This quote can no longer be accepted.');
  if (quote.status === 'accepted') return publicView(quote, viaOlderLink);
  if (quote.status !== 'sent') throw cannotAccept(quote.status);
  const lead = await loadLeadOf(quote);
  const actor: Actor = { role: 'public', ip: request.ip };
  // The link this request came in on must still be the quote's link when the
  // acceptance is written (staff may renew it at this moment because the old
  // one went to the wrong person). An older link followed to the newest
  // version belongs to a replaced quote, whose link cannot be renewed.
  const viaOwnLink = { publicTokenHash: hashQuoteToken(token) };
  let alreadyAccepted = false;
  let refused = false;
  let leadDeclined = false;
  let leadMoved = false;
  let otherAccepted = false;
  let linkRenewed = false;
  let blockedLines: number[] = [];
  const acceptedAt = new Date();
  const auditLeadMove = () =>
    recordAudit({
      actor,
      action: 'lead.status',
      entityType: 'lead',
      entityId: lead.id as string,
      before: { status: 'quote_sent' },
      after: { status: 'accepted' },
    });
  const accept = async () => {
    // MongoDB may run this more than once (a transaction that conflicted is
    // retried): every attempt starts from a clean slate, not from what an
    // abandoned attempt decided.
    alreadyAccepted = false;
    refused = false;
    leadDeclined = false;
    leadMoved = false;
    otherAccepted = false;
    linkRenewed = false;
    blockedLines = [];
    assertTransition(QUOTE_TRANSITIONS, 'sent', 'accepted');
    // A quote still holding a price from an infected file is not accepted, even if it was
    // sent before the infection was found. The files are held first, so an infection being
    // recorded at this moment is either seen here or waits until this has finished.
    // (Without transactions, as on a single server, a moment remains between the two.)
    const calculation = await calculationOf(lead);
    if (calculation) {
      await holdPriceSources(calculation.rateVersionSnapshot.map((version) => version.packageId));
      blockedLines = linesCopiedFrom(quote, calculation, await infectedLines(calculation));
      if (blockedLines.length > 0) return; // nothing of the lead or quote is written
    }
    // The lead first, conditional on its stored status: it decides a race with
    // a staff decline (which also writes the lead first). If staff declined it,
    // the quote is left alone and the customer is told; if this write wins,
    // the decline finds the lead accepted and touches nothing.
    assertTransition(LEAD_TRANSITIONS, 'quote_sent', 'accepted');
    const movedLead = await LeadModel.updateOne(
      { _id: lead._id, status: 'quote_sent' },
      { $set: { status: 'accepted' } },
    );
    leadMoved = movedLead.matchedCount === 1;
    if (!leadMoved) {
      const status = await storedLeadStatus(lead._id);
      syncLeadStatus(lead, status);
      if (status === 'declined') {
        leadDeclined = true;
        return; // nothing written
      }
      // A lead is accepted through one quote only.
      if (
        status === 'accepted' &&
        (await QuoteModel.exists({
          leadId: lead._id,
          status: 'accepted',
          _id: { $ne: quote._id },
        }))
      ) {
        otherAccepted = true;
        return; // nothing written
      }
      // Lost, or already accepted through this quote (a second click): the quote decides, as before.
    }
    // Conditional on the stored state at the moment of writing: staff may send
    // a newer version (which replaces this one) or decline it, and the deadline
    // may pass, between the checks above and this write.
    const accepted = await QuoteModel.updateOne(
      {
        _id: quote._id,
        status: 'sent',
        expiresAt: { $gt: acceptedAt },
        ...(viaOlderLink ? {} : viaOwnLink),
      },
      { $set: { status: 'accepted', acceptedAt } },
    );
    if (accepted.matchedCount === 0) {
      await syncQuoteState(quote);
      linkRenewed =
        !viaOlderLink && (await QuoteModel.countDocuments({ _id: quote._id, ...viaOwnLink })) === 0;
      if (quote.status === 'accepted') {
        // A second click: harmless. (With a renewed link: accepted on the new
        // link meanwhile; this old link gets the usual 404 below.)
        alreadyAccepted = !linkRenewed;
        // If this click moved the lead and the other one accepted the quote, record the move.
        if (leadMoved) await auditLeadMove();
      } else refused = true; // handled after the transaction
      if (refused && leadMoved) {
        // Undo our own lead step (only if still ours), so lead and quote agree.
        await LeadModel.updateOne(
          { _id: lead._id, status: 'accepted' },
          { $set: { status: 'quote_sent' } },
        );
        syncLeadStatus(lead, 'quote_sent');
        leadMoved = false;
      }
      return;
    }
    quote.set({ status: 'accepted', acceptedAt });
    quote.unmarkModified('status');
    quote.unmarkModified('acceptedAt');
    await recordAudit({
      actor,
      action: 'quote.accept',
      entityType: 'quote',
      entityId: quote.id as string,
      before: { status: 'sent' },
      after: { status: 'accepted', version: quote.version },
    });
    if (leadMoved) {
      syncLeadStatus(lead, 'accepted');
      await auditLeadMove();
    }
  };
  try {
    await inTransaction(accept);
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    // The index refused "accepted": another quote for this lead was accepted
    // at the same moment. That acceptance stands, and with it the accepted
    // lead; this quote is left as it was. Without transactions this request
    // may be the one that moved the lead, so that move is still recorded.
    if (leadMoved && (await storedLeadStatus(lead._id)) === 'accepted') await auditLeadMove();
    otherAccepted = true;
  }
  if (blockedLines.length > 0) {
    await recordAudit({
      actor,
      action: 'quote.accept_blocked',
      entityType: 'quote',
      entityId: quote.id as string,
      after: { reason: 'infected_source_prices', lines: blockedLines, version: quote.version },
    });
    throw new HttpError(
      409,
      'quote_needs_update',
      'This quote needs to be updated before it can be accepted. Please contact us.',
    );
  }
  if (otherAccepted) throw cannotAccept('other_accepted');
  if (linkRenewed) throw linkNotFound();
  if (leadDeclined) throw cannotAccept('declined');
  if (alreadyAccepted) {
    return publicView(await loadQuote(quote.id as string), viaOlderLink);
  }
  if (refused) {
    // Still "sent" here means the deadline passed before the write: expire it
    // (conditionally, outside the transaction so it is kept) and say so.
    await refreshExpiry(quote, acceptedAt);
    throw cannotAccept(quote.status);
  }
  if (deps.config.staffNotifyEmail) {
    await sendQuietly(
      deps.email,
      staffNotice(
        deps.config.staffNotifyEmail,
        'staff.quote_accepted',
        lead.reference,
        `${deps.config.publicSiteUrl}/admin/leads/${lead.id as string}`,
      ),
    );
  }
  return publicView(quote, viaOlderLink);
}

/** "Ask a question": a message to staff on the lead. */
export async function askAboutPublicQuote(
  token: string,
  follow: boolean,
  body: string,
  request: { ip?: string },
  deps: LeadsDeps,
): Promise<void> {
  const { quote } = await resolveToken(token, follow);
  const lead = await loadLeadOf(quote);
  const message = await MessageModel.create({
    leadId: lead._id,
    direction: 'inbound',
    channel: 'site',
    body,
    quoteId: quote._id,
  });
  await recordAudit({
    actor: { role: 'public', ip: request.ip },
    action: 'message.create',
    entityType: 'message',
    entityId: message.id as string,
    after: {
      leadReference: lead.reference,
      direction: 'inbound',
      channel: 'site',
      version: quote.version,
    },
  });
  if (deps.config.staffNotifyEmail) {
    await sendQuietly(
      deps.email,
      staffNotice(
        deps.config.staffNotifyEmail,
        'staff.question',
        lead.reference,
        `${deps.config.publicSiteUrl}/admin/leads/${lead.id as string}`,
      ),
    );
  }
}
