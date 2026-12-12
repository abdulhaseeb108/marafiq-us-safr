# Marafiq Us Safar: Production Readiness

**As of:** 16 Nov 2026 · **Verdict:** not ready for staging or production · Task IDs refer to [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md)

State values used below: **Ready**, **Partly**, **Missing**, **Verify**.

**Revised 16 Nov 2026** after the documentation review against the repository and `docs/01`–`06`. See [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md) §6.

## 1. Hosting

| Requirement | State | Notes | Task |
|---|---|---|---|
| Hosting platform chosen | Missing | `docs/04` Phase 7 names Cloudflare Pages (web) and a small VPS or Railway (API); the owner has not confirmed it | APR-01 |
| API host | Missing | Must run a long-lived Node 22 process, because background work runs inside the API | REL-01 |
| Web host | Missing | Static hosting for the built single-page app and pre-rendered pages | REL-01 |
| Single API instance | Constraint | More than one instance breaks the in-memory login limiter and job handling | APR-03, SEC-07, SEC-10 |
| Proxy trust setting | Verify | One proxy hop is trusted in production today. It must match the host, or rate limits see the wrong IP | SEC-08 |
| Staging environment | Missing | | REL-06 |
| Deploy guide | Missing | | REL-05 |

## 2. Domain and HTTPS

| Requirement | State | Task |
|---|---|---|
| Production domain | Missing; name [Verify] with client | REL-01 |
| HTTPS certificate | Missing | REL-01 |
| `PUBLIC_SITE_URL` is https | Enforced by the startup guard [Confirmed] | REL-02 |
| Cookies marked Secure over HTTPS | Verify on staging | REL-06 |

## 3. Environment variables

| Requirement | State | Task |
|---|---|---|
| Variables validated at startup | Ready [Confirmed] | None |
| Production guard for R2, Resend and https site URL | Ready [Confirmed] | None |
| `WEB_ORIGIN` | In `.env.example` but nothing reads it | SEC-02 |
| `SENTRY_DSN` | In `.env.example` but nothing reads it | OPS-01 |
| Anthropic, Resend and R2 keys for staging and production | Missing | REL-02 |
| Secrets stored only in the host's secret store | Missing | REL-02 |
| `.env` never committed | Ready [Confirmed] | None |

Take the authoritative variable list from `.env.example` in the repository.

## 4. Database

| Requirement | State | Task |
|---|---|---|
| MongoDB 6.0 or newer | Verify | VER-03 |
| Replica set (needed for real transactions; the code falls back to ordered writes without one) | Verify | VER-03 |
| Separate production database and user | Missing; the dev `.env` already points at Atlas | OPS-05 |
| Separate staging database | Missing | OPS-05 |
| Safe index management | Missing; startup sync can drop indexes and only warns on failure | SEC-09 |
| Network access limited to the API host | Verify | REL-02 |

## 5. Email service

| Requirement | State | Task |
|---|---|---|
| Resend adapter | Ready in code; never sent for real | VER-05 |
| API key | Missing | REL-02 |
| Verified sending domain and DNS records | Missing | REL-03 |
| English and Urdu emails checked in real inboxes | Missing | VER-05 |
| Urdu email wording reviewed | Missing | BIZ-05 |
| HTML emails | Not required for launch | OPT-02 |

## 6. File storage

| Requirement | State | Task |
|---|---|---|
| R2 adapter | Ready in code; not configured | VER-06 |
| Private buckets for staging and production | Missing | REL-04 |
| 3 PDFs in local dev storage | Outstanding | OPT-06 |

## 7. Security

| Requirement | State | Task |
|---|---|---|
| Password hashing (argon2) | Ready [Confirmed] | None |
| Session cookies httpOnly, SameSite=Strict | Ready [Confirmed] | None |
| Role check on every admin route | Ready [Confirmed] | None |
| 2FA for admins | Ready [Confirmed] | None |
| Quote token stored as hash only | Ready [Confirmed] | None |
| Error responses leak nothing internal | Ready [Confirmed] | None |
| Security headers | Missing | SEC-01 |
| CORS allow-list | Missing | SEC-02 |
| Public rate limiting | Missing (login only) | SEC-03, SEC-04 |
| Spam protection (honeypot) | Missing | SEC-05 |
| Duplicate-inquiry race | Open | SEC-06 |
| Persistent login limiter | Missing | SEC-07 |
| Second admin and 2FA recovery | Missing | OPS-06 |
| Production dependencies free of known vulnerabilities | Ready today (0 found) | Re-check at REL-06 |
| Dependency audit in CI | Missing | SEC-11 |
| Job recovery after a restart | Partly: rate-sheet reads can be retried after 10 minutes; Phase 4A worker not checked | SEC-10 |

## 8. Monitoring and logging

| Requirement | State | Task |
|---|---|---|
| Error monitoring | Missing | OPS-01 |
| Structured logs | Missing; console only | OPS-02 |
| No personal data in logs | Ready [Confirmed]; keep it so | OPS-02 |
| Health endpoint | Ready [Confirmed] (Phase 0) | None |
| Uptime check on the health endpoint | Missing [Proposal] | REL-06 |
| Alert when a backup fails | Missing | OPS-03 |

## 9. Backups

| Requirement | State | Task |
|---|---|---|
| Backup method, frequency and retention agreed | Missing. `docs/01` §9 specifies a nightly `mongodump` to the bucket; the owner has not confirmed it | APR-12 |
| Scheduled backup | Missing | OPS-03 |
| Tested restore with a written procedure | Missing | OPS-04 |
| Backups stored privately, apart from the live database | Missing | OPS-03 |

## 10. Legal requirements

| Requirement | State | Task |
|---|---|---|
| Registered company name, address, NTN | Missing | BIZ-01 |
| Licence category, number, issuing authority | Placeholders in the footer | BIZ-02 |
| Service-fulfilment statement | Placeholder | BIZ-02 |
| Contact details and office hours | Placeholders | BIZ-03 |
| Terms and quote terms | Marked "[LEGAL REVIEW NEEDED]" | BIZ-04 |
| Visa checklist | Marked "[CLIENT TO CONFIRM]" | BIZ-08 |

Legal wording must come from the client's legal adviser. These documents do not supply or assess legal text.

## 11. Privacy and consent

| Requirement | State | Task |
|---|---|---|
| Data minimisation: no passport, CNIC or card data | Ready [Confirmed] | None |
| Consent recorded with a version | Ready [Confirmed] | None |
| Reviewed privacy policy | Missing | BIZ-04 |
| Reviewed consent wording | Missing; raise the consent version when it changes | BIZ-04 |
| Retention rule defined | Missing | BIZ-07 |
| Retention rule implemented | Missing | OPS-07 |
| Quote pages and staff area excluded from search indexing | Missing | SEO-03 |

## 12. Performance and SEO

| Requirement | State | Task |
|---|---|---|
| Performance and accessibility scores | Measured once at 99 and 100 (`docs/05` decision 115); not re-measured. The spec requires performance 85 or higher | VER-10, PERF-02 |
| Per-page titles and descriptions | Missing | SEO-01 |
| Pre-rendered marketing pages | Missing | SEO-02 |
| Sitemap and robots file | Partly: `robots.txt` exists; no sitemap | SEO-03 |
| Public bundle size | 577 kB (175 kB gzipped), one chunk | PERF-01 |

## 13. Final launch checklist

Tick each item with a date and a name. Launch only when every item is ticked (REL-07).

### Code and tests

- [ ] All code merged to `main`; CI green (VER-11)
- [ ] 945 or more unit and API tests pass; lint, types and build clean
- [ ] Both Playwright suites pass (VER-01, VER-02)
- [ ] `npm audit` shows 0 production vulnerabilities
- [ ] No open Critical or High defect

### Security

- [ ] Security headers and CORS allow-list live (SEC-01, SEC-02)
- [ ] Rate limits live on public, inquiry and quote-token routes (SEC-03, SEC-04)
- [ ] Honeypot live (SEC-05)
- [ ] Duplicate-inquiry race closed (SEC-06)
- [ ] Login limiter persistent (SEC-07)
- [ ] Proxy trust setting correct for the host (SEC-08)
- [ ] Index sync safe (SEC-09)
- [ ] Job recovery after a restart proven (SEC-10)
- [ ] Dependency audit runs in CI (SEC-11)

### Services

- [ ] Production API starts with all guards satisfied (REL-02)
- [ ] Real rate sheet extracted and published in production or staging (VER-04)
- [ ] Sending domain verified; email delivered in English and Urdu (REL-03, VER-05)
- [ ] R2 production bucket private (REL-04)
- [ ] MongoDB 6.0+ replica set; production database separate (VER-03, OPS-05)

### Operations

- [ ] Sentry receiving errors from API and web (OPS-01)
- [ ] Structured logs available (OPS-02)
- [ ] Backup scheduled; restore tested (OPS-03, OPS-04)
- [ ] Two admin accounts with 2FA; recovery procedure written (OPS-06)
- [ ] Deploy guide followed successfully by a second person (REL-05)

### Content and legal

- [ ] Placeholder sweep returns zero matches (BIZ-09)
- [ ] Company, licence and contact details confirmed by the client (BIZ-01 to BIZ-03)
- [ ] Legal texts and consent wording signed off (BIZ-04)
- [ ] Urdu signed off by a native reviewer (BIZ-05)
- [ ] Supplier pricing assumptions confirmed in writing (BIZ-06)
- [ ] Margin on the visa and the source of the SAR/PKR rate decided (APR-18, APR-19)
- [ ] Retention rule agreed and implemented (BIZ-07, OPS-07)

### Product

- [ ] Dashboard and audit-log screen live, or deferral approved under APR-07 (FEAT-01, FEAT-02)
- [ ] Phase 4A resolved (FEAT-03)
- [ ] Per-page titles live; sitemap published (SEO-01, SEO-03)
- [ ] Performance gate met on staging (PERF-02)
- [ ] Full QA checklist passed on staging (REL-06)

### Sign-off

- [ ] Project owner sign-off
- [ ] Client sign-off
- [ ] Pilot scope and monitoring period agreed (APR-16)
