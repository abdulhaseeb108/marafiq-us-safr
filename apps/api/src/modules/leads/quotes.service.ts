/**
 * Quotes (docs/01 section 7): drafts staff edit, versions, sending, and the
 * customer's private link.
 *
 * Link security: the token is 32 random bytes (base64url, 43 characters). Only
 * its sha256 is stored, so the database alone cannot recreate a link. Lookups
 * are by that hash only, and every unknown or malformed token gets the same
 * 404, so tokens cannot be guessed or enumerated. Public answers carry no
 * internal ids.
 *
 * The code is split by job into the files re-exported below; import from here.
 */
export { DEFAULT_QUOTE_TERMS, endOfDayPakistan, newToken, hashQuoteToken } from './quote-common.js';
export { refreshExpiry } from './quote-state.js';
export { getQuoteDetail } from './quote-views.js';
export { createQuote, updateQuote, newQuoteVersion } from './quote-draft.js';
export { sendQuote, rotateQuoteLink } from './quote-send.js';
export { getPublicQuote, acceptPublicQuote, askAboutPublicQuote } from './quote-public.js';
