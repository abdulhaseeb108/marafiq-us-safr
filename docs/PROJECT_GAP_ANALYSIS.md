# Marafiq Us Safar: Gap Analysis

**As of:** 16 Nov 2026 · **Source:** project status audit of the same date · Labels are defined in [PROJECT_MASTER_PLAN.md](PROJECT_MASTER_PLAN.md)

Every gap below maps to at least one task in [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md). Severity uses the same scale as task priority: Critical, High, Medium, Low.

**Revised 16 Nov 2026** after the documentation review against the repository and `docs/01`–`06`. See [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md) §6.

## 1. Production blockers

These must all be closed before production.

| # | Blocker | Why it blocks | Tasks |
|---|---|---|---|
| B1 | Phases 3–6 exist on one machine only, inside OneDrive | One disk failure or sync fault loses about 29,000 lines | GIT-01, GIT-02, GIT-03 |
| B2 | No public rate limits and no honeypot | The inquiry form can be flooded and staff inboxes spammed | SEC-03, SEC-04, SEC-05 |
| B3 | No security headers or CORS allow-list | Baseline web protections are absent | SEC-01, SEC-02 |
| B4 | No backups and no tested restore | Leads and quotes are the business records | OPS-03, OPS-04 |
| B5 | Resend, R2 and Anthropic never run for real | Quote links reaching customers depends on email; rate reading depends on Anthropic | VER-04, VER-05, VER-06 |
| B6 | Placeholders and unreviewed legal text | Publishing licence placeholders or unreviewed terms is a legal exposure | BIZ-01 to BIZ-04, BIZ-09 |
| B7 | Urdu text is an unreviewed AI draft | Half the audience reads it; errors in religious-travel wording damage trust | BIZ-05 |
| B8 | Acceptance checks for Phases 3, 5 and 6 not run | The phases are not proven complete | VER-01, VER-02, VER-04 |
| B9 | Atlas version and replica set unconfirmed | The quote index needs MongoDB 6.0+, and production is meant to use real transactions rather than the standalone fallback | VER-03 |
| B10 | No hosting, domain, HTTPS or deploy guide | Nothing can be deployed or reproduced | REL-01 to REL-07 |

## 2. Missing functionality

| Gap | Evidence | Severity | Tasks |
|---|---|---|---|
| Admin dashboard (new leads, expiring quotes, rate packs) | Placeholder welcome line; no backend. In the spec. | High | FEAT-01 |
| Audit-log admin screen | API only. In the spec. | High | FEAT-02 |
| Honeypot on the inquiry form | In the spec; missing | Critical | SEC-05 |
| Phase 4A malware scanner | Not configured; every job ends `scan_unavailable` | Medium | FEAT-03 |
| Phase 4A user interface | None | Medium | FEAT-03 |
| Self-service staff password change | Admin must reset passwords | Low | OPT-01 |
| Sole-admin 2FA recovery | Needs a database fix today | High | OPS-06 |
| Backup and restore scripts | None. `docs/01` §9 specifies a nightly `mongodump` to the bucket with a tested restore (APR-12) | Critical | OPS-03, OPS-04 |
| Dependency audit in CI | Required by `docs/04` Phase 7; missing | Medium | SEC-11 |
| Deploy guide and launch checklist | None | High | REL-05, REL-07 |
| Data-retention rule | None defined | High | BIZ-07, OPS-07 |
| HTML emails | Plain text only | Low | OPT-02 |

## 3. Bugs

| Bug | State | Severity | Tasks |
|---|---|---|---|
| Duplicate rate-sheet upload | A fix and a regression suite are in the code and pass. Still seen on the owner's machine afterwards; parked. The three checks to make are listed in `docs/05` "Parked". | High | VER-07 |
| Concurrent duplicate inquiry | Two identical submissions at the same instant can both be stored | High | SEC-06 |
| Index sync at startup can drop indexes; failure only logs a warning | API carries on with possibly missing indexes | High | SEC-09 |
| Extraction job interrupted by a restart | Background work runs inside the API process. A rate-sheet read can be started again after 10 minutes (`docs/05` decision 68); the Phase 4A worker has not been checked | Medium | SEC-10 |
| Login limiter resets on restart | In memory only | High | SEC-07 |
| "7 Nights" shown before any date is chosen (calculator Step 1) | Seen in a screenshot, not in the audit. [Verify] whether intended. | Low | FEAT-04 |

## 4. Technical debt

| Debt | Impact | Severity | Tasks |
|---|---|---|---|
| Background work inside the API process | Lost jobs on restart; blocks running more than one instance | Medium | SEC-10, APR-03 |
| `WEB_ORIGIN` and `SENTRY_DSN` in `.env.example` but unused | Configuration suggests protections that do not exist | Critical / High | SEC-02, OPS-01 |
| Docs disagree with code: Node 20 in `CLAUDE.md` and `README-START-HERE.md` vs 22; `confirmed` status in `docs/01` §5 and `CLAUDE.md` rule 2 | Misleads developers and AI coding tools | Medium | DOC-01, DOC-02 |
| Phases 3, 4, 4A squashed into one commit; Phase 6 one commit of 56 files | Hard to review or roll back | Low | APR-05 (accept; do not rewrite history) |
| Empty parent Git repo | Risk of a confusing nested repo | Low | GIT-04 |
| Repo name differs from product name | Confusion | Low | APR-04 |
| API test suite takes about 8.5 minutes | Slow feedback | Low | OPT-04 |
| 9 moderate `npm audit` findings in dev tooling | Not shipped to production; hygiene | Low | OPT-03 |
| 3 uploaded PDFs in local dev storage | Stray files outside R2 | Low | OPT-06 |
| Playwright CI jobs exist on the phase branches but have never run | Browser regressions go unnoticed until the branches are pushed | Medium | GIT-02, OPT-05 |

## 5. Security gaps

| Gap | Evidence | Severity | Tasks |
|---|---|---|---|
| No helmet / security headers | Not in code | Critical | SEC-01 |
| No CORS allow-list | Not in code | Critical | SEC-02 |
| No rate limiting on public routes, including inquiry | Login only | Critical | SEC-03 |
| No rate limiting on quote-token lookups | Confirmed | Critical | SEC-04 |
| No spam protection | Honeypot missing | Critical | SEC-05 |
| Login limiter in memory | Resets on restart; breaks with multiple instances | High | SEC-07 |
| Proxy trust is fixed at one hop in production and has not been checked against a host | Client IPs, and therefore rate limits, may be wrong behind a proxy | High | SEC-08 |
| Single admin with 2FA | Lock-out risk | High | OPS-06 |
| Dev `.env` points at Atlas | Dev and live data can mix by accident | High | OPS-05 |
| No security scanning beyond `npm audit` | Confirmed | Medium | See [TESTING_AND_QA.md](TESTING_AND_QA.md) §6 |
| No error monitoring | Attacks and failures invisible | High | OPS-01, OPS-02 |

**Security strengths to preserve [Confirmed]:** argon2 hashing; httpOnly SameSite=Strict cookies; mandatory role declaration on admin routes; 2FA for admins; token hash storage for quote links; consistent error format with no internal leakage; logs contain no personal data; `.env` never committed.

## 6. UI/UX gaps

| Gap | Evidence | Severity | Tasks |
|---|---|---|---|
| Contact details show "[CLIENT TO PROVIDE]" | Confirmed | Critical | BIZ-03 |
| Footer licence placeholders | Confirmed | Critical | BIZ-02 |
| Legal pages marked "[LEGAL REVIEW NEEDED]" | Confirmed | Critical | BIZ-04 |
| Visa checklist marked "[CLIENT TO CONFIRM]" | Confirmed | Medium | BIZ-08 |
| Urdu not reviewed by a native speaker | Confirmed | Critical | BIZ-05 |
| Dashboard is a placeholder | Confirmed | High | FEAT-01 |
| No audit-log screen | Confirmed | High | FEAT-02 |
| Nothing checked by hand in a browser | Confirmed | High | VER-09 |
| Accessibility score unverified | Measured once at 100 (performance 99; `docs/05` decision 115); not re-measured | Medium | VER-10 |
| Calculator Step 1: counters lack age ranges; infant "+" disabled without explanation; Continue button below the fold | Screenshot review, not the audit [Verify] | Low | FEAT-04 |
| Emails are plain text | Confirmed | Low | OPT-02 |

## 7. Performance and SEO gaps

| Gap | Evidence | Severity | Tasks |
|---|---|---|---|
| Every page shares one title and description | Confirmed | High | SEO-01 |
| No pre-rendering, although the open-decisions doc promises it | Confirmed | High | SEO-02 |
| No sitemap (`robots.txt` exists) | Confirmed | Medium | SEO-03 |
| Public bundle 577 kB (175 kB gzipped) in one chunk | Confirmed | Medium | PERF-01 |
| Performance score unverified | Measured once at 99; spec requires 85 or higher | Medium | VER-10, PERF-02 |

## 8. Business, legal and operational gaps

| Gap | Severity | Tasks |
|---|---|---|
| Registered company name, address and NTN not supplied | Critical | BIZ-01 |
| Licence category, number, issuing authority and service-fulfilment statement missing | Critical | BIZ-02 |
| Phone, WhatsApp, email, address and office hours missing | Critical | BIZ-03 |
| Privacy policy, terms, quote terms and consent wording unreviewed | Critical | BIZ-04 |
| Supplier assumptions unconfirmed: visa rate meaning, flat-room rows, two-hotels-one-rate rows | High (a wrong assumption misprices every quote) | BIZ-06 |
| No data-retention rule | High | BIZ-07 |
| No verified email sending domain | Critical | REL-03 |
| No separate production database | High | OPS-05 |

## 9. Contradictions and unknowns

| Item | Detail | Resolution |
|---|---|---|
| Node version | `CLAUDE.md` and `README-START-HERE.md` say 20; `.nvmrc`, `engines` and CI require 22; audit machine ran 24. Owner decision is Node 22. | DOC-01; VER-12; run verification on Node 22 |
| `confirmed` status | `docs/01` §5 and `CLAUDE.md` rule 2 mention it; code has no such status. Owner decision is no `confirmed` or `booked` in v1. | DOC-02 |
| Repository name | Remote is `Marafiq-ul-Safar`; product is "Marafiq Us Safar" | APR-04 |
| Hosting | `docs/04` Phase 7 names Cloudflare Pages for the web app and a small VPS or Railway for the API. Earlier project notes mention Render. Owner has not confirmed either. | APR-01 |
| WhatsApp rate-sheet intake | In the original project brief. `docs/01` §1 lists "WhatsApp API automation" as out of scope for this version. Owner to confirm that this covers rate-sheet intake. | APR-14 |
| Phase 6 patch | Applies neither forward nor in reverse | VER-08 |
| Quality scores | Performance 99 and accessibility 100 measured once (`docs/05` decision 115), not re-measured. The spec's requirement is performance 85 or higher. | VER-10, APR-13 |
| Margin on the visa | BR-02 (owner) says margin excludes the visa. The engine applies markup to every SAR line, visa included, as `docs/03` §5 describes. No effect while markup is 0%. | APR-18 |
| Source of the SAR/PKR rate | BR-01 (owner) says an exchange-rate API. The code has admin-entered rates only and calls no external API. | APR-19 |
| Backup method | `docs/01` §9 specifies a nightly `mongodump` to the bucket; these documents treated the method as open. | APR-12 |
| Inquiry rate limit | `docs/02` §4 says 5 inquiries per hour per IP; the first draft of the Phase 7 brief suggested 5 per 10 minutes. The spec value now stands unless the owner approves another. | SEC-03 |
| GitHub Actions history | Not checked. CI triggers on every pull request whatever its base. | GIT-02 |
