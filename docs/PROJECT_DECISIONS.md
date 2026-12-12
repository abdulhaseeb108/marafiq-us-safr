# Marafiq Us Safar: Project Decisions

**As of:** 16 Nov 2026 · Labels are defined in [PROJECT_MASTER_PLAN.md](PROJECT_MASTER_PLAN.md)

This file records what has been decided, the business rules, the known limitations, and what still needs the owner's approval. Existing decisions must not be changed silently: a change needs a new dated entry here.

## 1. Product decisions (existing)

| ID | Decision | Source |
|---|---|---|
| DEC-01 | This build is a greenfield replacement for the earlier MERN site, not an extension of it. | [Owner] |
| DEC-02 | The site is bilingual: English and Urdu. | [Confirmed] |
| DEC-03 | There are no online payments. | [Confirmed] |
| DEC-04 | Customers have no accounts. They reach their quote through a private link. | [Confirmed] |
| DEC-05 | Version 1 has no `confirmed` or `booked` status. Accepting a quote means "request accepted"; supplier confirmation happens offline. | [Owner]; code agrees, spec does not (DOC-02) |
| DEC-06 | Extras always show "Request a quote" in the calculator. | [Confirmed] by design |
| DEC-07 | The calculator prices trips only from rates that staff have reviewed and published. Published rate packs can be rolled back. | [Confirmed] |
| DEC-08 | No passport, CNIC or card data is collected. The consent version is stored with each inquiry. | [Confirmed] |
| DEC-09 | Admins must use two-factor authentication. | [Confirmed] |

## 2. Technical decisions (existing)

| ID | Decision | Source |
|---|---|---|
| DEC-10 | Node 22 is the runtime. | [Owner]; project requires 22; `CLAUDE.md` wrongly says 20 (DOC-01) |
| DEC-11 | Monorepo with web, API and shared packages; Zod schemas, status tables and money helpers are shared by both sides. | [Confirmed] |
| DEC-12 | Frontend: React 19, Vite, TypeScript, Tailwind, react-i18next, as a single-page app. The staff area loads separately from the public site. | [Confirmed] |
| DEC-13 | Backend: Express 5 and TypeScript, one folder per domain; MongoDB through Mongoose. | [Confirmed] |
| DEC-14 | REST API under `/api/v1`, split into public, auth and admin. Every admin route must declare its allowed roles. | [Confirmed] |
| DEC-15 | argon2 passwords; 15-minute access token and 7-day refresh token in httpOnly, SameSite=Strict cookies. | [Confirmed] |
| DEC-16 | Only the hash of a quote-link token is stored. | [Confirmed] |
| DEC-17 | External services: Cloudflare R2 (files), Resend (email), Anthropic (rate-sheet reading). Each has a local stand-in for development. | [Confirmed] |
| DEC-18 | The API refuses to start in production without R2, Resend and an https `PUBLIC_SITE_URL`. | [Confirmed] |
| DEC-19 | CI runs on pushes to `main` and on every pull request, whatever its base. On the phase branches it has three jobs: checks, Playwright mocked, Playwright full flow. | [Confirmed] |
| DEC-20 | Marketing pages are to be pre-rendered. | [Claimed] in the open-decisions doc; not built (SEO-02) |

## 3. Business rules

| ID | Rule | Source |
|---|---|---|
| BR-01 | The SAR/PKR rate comes from an exchange-rate API. | [Owner]. **Contradicted by the code:** rates are entered by an admin (with history and future dating) and no exchange-rate API is called. Unresolved; see APR-19. |
| BR-02 | Margin applies to everything except the visa. | [Owner]. **Contradicted by the code and by `docs/03` §5:** the engine applies markup to every SAR line, visa lines included. No effect while markup is 0% (the default). Unresolved; see APR-18. |
| BR-03 | The visa price comes from the supplier sheets. | [Owner]; the meaning of the visa rate is still an open supplier question (BIZ-06) |
| BR-04 | Inquiries get reference numbers, are de-duplicated, and record consent. | [Confirmed] |
| BR-05 | Quotes are versioned and protected by concurrency guards. | [Confirmed] |
| BR-06 | The pricing formula must not be changed without first documenting the existing rule and updating the engine tests (T1–T8 and property tests). | Project working rule |

**Supplier assumptions built into pricing [Verify]:** the meaning of the visa rate, how flat-room rows are treated, and how two-hotels-one-rate rows are treated. These are assumptions until the supplier confirms them (BIZ-06).

## 4. Known limitations (accepted for now)

| ID | Limitation | Revisit under |
|---|---|---|
| LIM-01 | Background work runs inside the API process; one instance only | APR-03, SEC-10 |
| LIM-02 | Login rate limiter is in memory | SEC-07 |
| LIM-03 | Emails are plain text | OPT-02 |
| LIM-04 | Staff cannot change their own password | OPT-01 |
| LIM-05 | Quote builder needs MongoDB 6.0+. Real transactions need a replica set; on a standalone server the code uses ordered writes and a unique index instead | VER-03 |
| LIM-06 | Phase 4A does nothing useful without a scanner | APR-02 |
| LIM-07 | Phases 3, 4 and 4A are one squashed commit; Phase 6 is one commit | APR-05 |
| LIM-08 | The API test suite takes about 8.5 minutes | OPT-04 |

## 5. Decisions requiring owner approval

Each item names the tasks it blocks. Recommendations are proposals, not decisions.

| ID | Decision needed | Options | Recommendation [Proposal] | Blocks |
|---|---|---|---|---|
| APR-01 | Hosting for the API and the web app | Confirm the build plan (`docs/04` Phase 7: Cloudflare Pages for the web app, a small VPS or Railway for the API); or a Node host such as Render with static hosting for the web app; or another combination | Decide before S3, because proxy and rate-limit settings depend on it. Choose a host that runs a long-lived Node process, since background work runs inside the API. | SEC-08, REL-01 to REL-06 |
| APR-02 | Phase 4A (document intelligence) | (a) Configure a malware scanner and build the UI; (b) disable the worker for MVP and keep the code; (c) remove it | (b): it is not on the launch path, and an idle worker is wasted cost and risk | FEAT-03 |
| APR-03 | Single API instance for MVP | (a) Accept one instance; (b) move jobs and the limiter to shared infrastructure now | (a), with job recovery on restart (SEC-10) and a persistent login limiter (SEC-07) | SEC-07, SEC-10 |
| APR-04 | Repository name | Keep `Marafiq-ul-Safar`; or rename to match "Marafiq Us Safar" | Rename only after all branches are pushed and merged; GitHub redirects the old URL | None |
| APR-05 | Squashed commit history | Accept as it is; or rewrite history | Accept. Rewriting history is risky and adds no user value. Use small commits from now on. | None |
| APR-06 | How Phases 3–6 reach `main` | Stacked pull requests merged in order; or one combined pull request | Stacked pull requests, so CI runs on each phase | GIT-02, VER-11 |
| APR-07 | Dashboard and audit-log screen timing | Before launch; or after the pilot | Before launch, as the audit classifies both as important and both are in the spec | FEAT-01, FEAT-02 |
| APR-08 | Pre-rendering approach | Build-time pre-rendering of marketing pages; or per-page titles only for launch | Per-page titles first (SEO-01), then pre-rendering (SEO-02) as its own change | SEO-02 |
| APR-09 | Data-retention period for inquiries, leads and quotes | To be set by the client with legal advice | None; this is a legal and business choice | BIZ-07, OPS-07 |
| APR-10 | Who performs the legal review and the native Urdu review | Client's own adviser and reviewer; or reviewers arranged by More X Tech | Client names both reviewers now, because both reviews are on the critical path | BIZ-04, BIZ-05 |
| APR-11 | Supplier answers on the three pricing assumptions | Written answers from the supplier | Send the three questions immediately | BIZ-06 |
| APR-12 | Backup method, frequency and retention | Confirm the spec (`docs/01` §9: nightly `mongodump` to the bucket, restore tested); or managed Atlas backups; or both | Depends on the Atlas tier [Verify]. Whichever is chosen, a tested restore is mandatory (OPS-04). | OPS-03, OPS-04 |
| APR-13 | Performance and accessibility targets | Keep the spec's gate (`docs/01` §9: Lighthouse performance 85 or higher on home and calculator at 360 px); or set a higher gate nearer the 99 and 100 last measured | Set a gate that staging must meet, measured on mobile, and never below the spec's 85 | PERF-02 |
| APR-14 | WhatsApp rate-sheet intake | Part of launch; or after launch; or out of scope. `docs/01` §1 lists "WhatsApp API automation" as out of scope for this version; the owner is asked to confirm that this covers rate-sheet intake | After launch. It is in the original brief but absent from the audited phase plan, and staff upload already covers the need. | None |
| APR-15 | Front-end ideas from the Al Raqeem review (named stepper, age hints, dual-currency total, "How it works", FAQ, WhatsApp hand-off) | Adopt some, all or none | Pick items after S2; none is required for launch. Selected items become new tasks. | FEAT-04 (partly) |
| APR-16 | Pilot definition | Audience, length and success measure | Define before REL-08 | REL-08 |
| APR-17 | Whether optional tasks OPT-01 to OPT-06 are in scope | Per task | After launch, except OPT-05, which only covers CI failures exposed by GIT-02 | S9 |
| APR-18 | Does margin apply to the visa? BR-02 says no; the engine and `docs/03` §5 apply it to every line. | (a) Keep the code: margin on every line, and correct BR-02; (b) exclude the visa: a pricing-rule change under BR-06, with engine tests updated first | None; this is a business choice. It has no effect on prices while markup is 0%. | T-PR-2; any non-zero markup |
| APR-19 | Where does the SAR/PKR rate come from? BR-01 says an exchange-rate API; the code has admin entry only. | (a) Keep admin entry and correct BR-01; (b) add an exchange-rate API as a new feature task | None; this is a business choice. Option (b) is new scope and would need its own task and tests. | None today; a new FEAT task if (b) |
| APR-20 | Who provides the real Anthropic, Resend and R2 keys and the throwaway environment for the real-services pass, and who pays for the usage | Owner supplies keys; or More X Tech creates trial accounts | Decide before step 7 of the roadmap | VER-04, VER-05, VER-06 |
| APR-21 | Which branch the ten planning documents are committed on | The current phase branch; or a separate documentation branch merged with VER-11; or directly on `main` | None | DOC-03 |

## 6. Change log

| Date | Change | By |
|---|---|---|
| 16 Nov 2026 | Initial version created from the project status audit | Documentation pass |
| 16 Nov 2026 | Documentation review against the repository and `docs/01`–`06`. BR-01 and BR-02 marked as contradicted by the code and left unresolved (APR-18, APR-19). LIM-05 and DEC-19 corrected. APR-01, APR-12, APR-13 and APR-14 now state what the build documents already say; none is decided. APR-20 and APR-21 added. No existing decision was changed. | Documentation review, approved by the owner |
| 16 Nov 2026 | Checklist corrections from the same review. Added VER-12 (machine preparation) and SEC-11 (dependency audit in CI). Removed two circular dependencies: PERF-02 no longer depends on REL-06, and REL-06 no longer depends on OPS-03, OPS-04 and OPS-06, which are completed on staging inside it. Added dependencies: VER-08 before VER-11; SEC-09 before SEC-06; VER-12 before VER-01 and VER-02; APR-20 before VER-04 and VER-06; APR-21 and REL-01 where needed. Re-scoped OPT-05, SEC-08, SEC-10, VER-07 and DOC-01 to DOC-03 to match the code. Tightened acceptance criteria for SEC-01, SEC-03, FEAT-01, OPS-03, OPS-06, BIZ-05, BIZ-09, SEO-03 and PERF-02. Inquiry rate limit set back to the spec's 5 per hour. | Documentation review, approved by the owner |
