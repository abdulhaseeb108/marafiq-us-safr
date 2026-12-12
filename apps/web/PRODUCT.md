# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The primary user is a family organiser in or from Pakistan, pricing an Umrah trip for their family on a mobile phone and often sharing the estimate on WhatsApp. They need no account.

Staff (admin, sales, ops, finance) use a separate admin area to upload and review supplier rate sheets, publish rates, manage leads and build quotes.

## Product Purpose

A bilingual (English and Urdu) Umrah planning and assisted-quote website. The traveler gets an estimate from published supplier rates and can request a confirmed quote, which staff build, date and send as a private link. There are no online payments in this version.

## Positioning

Transparent, sourced prices: every price shows its supplier, pack dates, sheet issue date, currency, that rates can change without notice, and when the estimate or quote expires. Anything without a published price says "Request a quote" and is left out of the total.

## Operating Context

- Supplier rate sheets arrive as PDF or images from WhatsApp. An AI model reads them into drafts, and nothing is published until staff review it.
- Travelers use the calculator mostly on phones, and share estimates by WhatsApp, copied text or print/PDF.
- Hotel and visa prices are in SAR and shown with PKR at a stated exchange rate. PKR is the default currency.

## Capabilities and Constraints

- Public site: Home, Umrah calculator, Hotels, Flights, Visa consultation, Transport, FAQ, Policies, Contact and a private quote page.
- The words "booked" and "confirmed" are never shown to a customer unless the order status is confirmed.
- Missing prices, hotels or dates are never invented, and live fares are never estimated from static data.
- No claims of halal certification, guaranteed visas or "best price".
- Passport numbers, CNIC and card data are not collected.
- Out of scope: online payments, customer accounts, live hotel or flight search, ticketing, visa processing and Hajj.
- Product detail lives in `docs/01-PRODUCT-SPEC.md`; open decisions and their defaults in `docs/05-OPEN-DECISIONS.md`.

## Brand Commitments

- Display name: Marafiq Us Safar.
- Voice: plain and respectful, in English and Urdu.

## Evidence on Hand

No logo, brand colors, photos or testimonials have been supplied. Do not invent them. Registered legal entity details and licence particulars are not supplied and must not be implied. Urdu copy and legal text are drafts awaiting review.

## Product Principles

1. Show where every price came from and when it stops being valid.
2. Say what is not priced instead of guessing.
3. Design for a phone first, in both English and Urdu.
4. An estimate is for planning; a person checks availability before any quote.
5. Keep status wording accurate.

## Accessibility & Inclusion

WCAG 2.2 AA target. Mobile first, tested at 360px. Full right-to-left Urdu layout with a Nastaliq font stack and comfortable line height.
