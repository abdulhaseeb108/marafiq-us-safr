# Marafiq Us Safar: Project Status

**As of:** 16 Nov 2026 · **Source:** project status audit of the same date · Labels are defined in [PROJECT_MASTER_PLAN.md](PROJECT_MASTER_PLAN.md)

Update this file whenever a stage in [PROJECT_ROADMAP.md](PROJECT_ROADMAP.md) completes or a verification result comes in.

**Revised 16 Nov 2026** after the documentation review against the repository and `docs/01`–`06`. Corrected: Playwright test counts, CI contents, working-tree state, the replica-set requirement, the duplicate-upload bug state and the Lighthouse wording. See [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md) §6.

## 1. Summary

| Item | Status |
|---|---|
| Overall | Late MVP build; runs locally only |
| Planned MVP build | About 75% (7 of 8 planned phases built, plus Phase 4A) |
| Progress to launch | About 55–60% |
| Tests and build | 945 unit/API tests pass; lint, types and build clean; browser tests not run |
| Git | Phases 3–6 exist only on one machine; the ten planning documents are untracked in `docs/` (DOC-03) |
| Production readiness | Not ready |
| Next action | GIT-01: push the three phase branches to GitHub |

## 2. Build phase status

| Phase | Scope | Implemented | Tested | Status | Remaining work (task IDs) |
|---|---|---|---|---|---|
| 0 | Monorepo, shared money/status/schemas, CI, health endpoint | Yes | 88 shared tests pass | **Complete** | None |
| 1 | Staff login, 2FA, users, roles, audit | Yes, API and UI | Auth, users, audit and permission tests pass | **Complete** | Audit-log screen (FEAT-02); self-service password change (OPT-01) |
| 2 | Suppliers, hotels, settings, FX, flight estimates | Yes, API and UI | Tests pass | **Complete** | None found |
| 3 | Rate-sheet upload, AI extraction, review, publish, rollback | Yes | Pass with mocked extraction only | **Needs verification** | Real sheet end to end (VER-04); duplicate-upload bug (VER-07) |
| 4 | Pricing engine, public calculate API | Yes | Engine tests T1–T8 and property tests pass | **Complete** | None found; depends on supplier assumptions (BIZ-06) |
| 4A | Document intake with evidence records | API and worker only | Tests pass | **Partially complete** | No scanner, so every job ends `scan_unavailable`; no UI (FEAT-03, APR-02) |
| 5 | Public site and calculator UI | Yes | 73 web tests pass; Playwright not run | **Needs verification** | Playwright (VER-01); Lighthouse (VER-10); placeholders (BIZ-01 to BIZ-09); pre-rendering (SEO-02) |
| 6 | Inquiries, lead pipeline, quotes, quote links, email | Yes | About 1,800 lines of API tests pass; flow test not run | **Needs verification** | Flow test (VER-02); real email (VER-05) |
| 7 | Hardening, deploy guide, backups | No | No | **Not started** | Stages S3, S5 and S8 |

## 3. Completed features

"Working" means unit and API tests pass. **None of these was checked by hand in a browser.** [Confirmed]

| Feature | Evidence | Known limits |
|---|---|---|
| Umrah calculator (API and UI) | Strong tests with exact expected figures | Extras always show "Request a quote" (by design) |
| Pricing engine | T1–T8 and property tests | Rests on unconfirmed supplier assumptions |
| Inquiry / request quote | Tests cover reference numbers, dedupe, consent | No rate limit, no honeypot, concurrent duplicate possible |
| Lead pipeline | API tests; list and detail pages | None found |
| Quote builder | Tests; versions and concurrency guards | Needs MongoDB 6.0+. Uses transactions on a replica set (Atlas); on a standalone server it falls back to ordered writes plus a unique index |
| Customer quote links | Tests; token hash only | No rate limit on token lookups |
| Staff authentication and 2FA | Tests | Login limiter is in memory |
| Staff users and roles | Tests including a permission sweep | Admin must reset passwords; sole-admin 2FA loss needs a database fix |
| Suppliers, hotels, settings, FX, flight estimates | Tests | None found |
| Rate-sheet workflow | Tests with mocked extraction, including a duplicate-upload regression suite | Never run with the real AI service |
| Public website: 9 content pages, the inquiry form and the quote page | Unit tests | Placeholders throughout |
| Urdu translation | 711 keys, none missing; `ur.json` also carries a `_review` marker key | AI draft, not reviewed by a native speaker |

## 4. Incomplete features

| Feature | Current state | Task |
|---|---|---|
| Admin dashboard | **17 Nov 2026:** built on `feature/staff-dashboard`, not yet committed or merged. `GET /admin/dashboard` (all staff roles; quotes section for admin, sales, finance; rate sections for admin, ops) and a dashboard page with the four figures from `docs/01` §6.2. Verified on Node 22: lint, types, build, 970 unit/API tests, 8 mocked browser tests, 2 full-flow tests. On `phase-6-leads-quotes` the dashboard is still the welcome-line placeholder | FEAT-01 |
| Audit-log screen | API exists (`GET /admin/audit`); no screen | FEAT-02 |
| Document intelligence (Phase 4A) | API and worker; no scanner, no UI; does nothing useful | FEAT-03 |
| Email notifications | Plain text only; never sent for real; Urdu emails unreviewed | VER-05, BIZ-05, OPT-02 |
| Security hardening | Public-surface protections absent: no security headers, CORS allow-list, public rate limits or honeypot. Already present: login limiter (in memory), one-hop proxy trust in production, Secure cookies outside development | SEC-01 to SEC-11 |
| Monitoring and logging | Console only | OPS-01, OPS-02 |
| Backups | None | OPS-03, OPS-04 |
| SEO | One shared title and description; no sitemap; no pre-rendering; `robots.txt` exists and disallows `/admin` and `/api/` | SEO-01 to SEO-03 |

## 5. Pending work by stage

| Stage | Name | Tasks | Started? |
|---|---|---|---|
| S1 | Secure the work | GIT-01 to GIT-04, DOC-01 to DOC-03 | No |
| S2 | Verify what is built | VER-01 to VER-12 | No |
| S3 | Security hardening | SEC-01 to SEC-11 | No |
| S4 | Complete specified features | FEAT-01 to FEAT-04 | No |
| S5 | Reliability and operations | OPS-01 to OPS-07 | No |
| S6 | Business, legal and language content | BIZ-01 to BIZ-09 | No |
| S7 | SEO and performance | SEO-01 to SEO-03, PERF-01, PERF-02 | No |
| S8 | Production preparation and launch | REL-01 to REL-08 | No |
| S9 | Optional improvements | OPT-01 to OPT-06 | No |

## 6. Testing status (run on 16 Nov 2026)

| Check | Result |
|---|---|
| Shared tests | 88 passed (4 files) |
| Web unit tests | 73 passed (4 files) |
| API tests, including integration on in-memory MongoDB | 784 passed (29 files), 505 s |
| ESLint, Prettier | Clean |
| Type checking | Clean in all three packages |
| Build | All three packages build |
| `npm audit` | 0 vulnerabilities in production dependencies; 9 moderate in dev tooling |
| Playwright, mocked API (5 tests) | **Not run** |
| Playwright, full flow (2 tests) | **Not run**; needs a local MongoDB |
| Lighthouse and accessibility | **Not re-measured**. Last recorded measurement: performance 99, accessibility 100 (`docs/05` decision 115). The spec requires performance 85 or higher (`docs/01` §9). |
| Real services (Anthropic, Resend, R2) | **Never exercised** |
| Security scanning beyond `npm audit` | None exists |
| GitHub Actions history | Not checked (`gh` not installed). On the phase branches `ci.yml` defines three jobs (`check`, `e2e`, `e2e-flow`); they have never run on Phases 3–6 because those branches are unpushed. On `main` it has the `check` job only. |

Detail: [TESTING_AND_QA.md](TESTING_AND_QA.md).

## 7. Git status

| Item | State |
|---|---|
| Repository | `marafiq-us-safar/` is the real repo |
| Parent folder `Marafiq` | A second, empty Git repo with no commits (GIT-04) |
| Current branch and HEAD | `phase-6-leads-quotes` at `b40c2f1` |
| Working tree | No tracked file modified or deleted; nothing staged or stashed. Ten untracked planning documents in `docs/` (checked 16 Nov 2026, after `docs/01`–`06` were restored from Git) |
| Remote `origin` | `github.com/abdulhaseeb108/Marafiq-ul-Safar`; one branch, `main`, at `456d201` |
| Ahead of `origin/main` | 4 commits, 136 files, about 29,000 added lines |
| Secrets | `.env` is ignored and has never been committed |

| Branch | Commit | Contains | On GitHub? |
|---|---|---|---|
| `main` | `456d201` | Phases 0–2 | Yes |
| `baseline/phase-3-4-4a` | `de7ce2a` | Phases 3, 4, 4A | **No** |
| `phase-5-public-site` | `c60e0f6` | Phase 5 and review fixes | **No** |
| `phase-6-leads-quotes` | `b40c2f1` | Phase 6 | **No** |

**Risks:**

- The only copy of Phases 3–6 is in a OneDrive folder, and OneDrive syncing a `.git` folder is a known cause of repository corruption.
- Phases 3, 4 and 4A are one squashed commit, and Phase 6 is one commit of 56 files, which makes review and rollback hard.
- A `git add` in the empty parent repo would create a confusing nested repo.
- The repo is named "Marafiq-ul-Safar" while the product is "Marafiq Us Safar" (APR-04).
- The patch `marafiq-phase6-integration-m1-l1-m4.patch` applies neither forward nor in reverse against HEAD, so it is unknown whether HEAD contains it (VER-08). The patch file is not in the repository or its parent folder.

## 8. Production readiness

| Environment | Ready? | Reason |
|---|---|---|
| Local testing | Yes | Tests, lint, types and build pass |
| Staging | No | No deploy guide, no hosting, no security hardening |
| Production | No | Technical and business blockers below |

**Open blockers:** unpushed code; no public rate limiting or honeypot; no security headers or CORS; no backups; no monitoring; real services never exercised; placeholders and unreviewed legal and Urdu content; supplier assumptions unconfirmed; no hosting or deploy guide.

Detail: [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md).

## 9. Items requiring verification

| Item | Why it is uncertain | Task |
|---|---|---|
| Playwright suites pass | Not run by the audit | VER-01, VER-02 |
| Real rate-sheet extraction works | Only mocked | VER-04 |
| Real email delivery works | Never sent | VER-05 |
| R2 storage works | Not configured | VER-06 |
| Atlas MongoDB version and replica set | Not checked | VER-03 |
| Duplicate-upload bug still exists | A fix and regression tests are in the code and pass; the bug was still seen on the owner's machine afterwards and was parked | VER-07 |
| HEAD contains the Phase 6 patch | Patch does not apply either way | VER-08 |
| Lighthouse and accessibility 99 / 100 | Measured once (`docs/05` decision 115), not re-measured | VER-10 |
| CI passes on Phases 3–6 | No branch pushed | GIT-02 |
| Margin on the visa (BR-02) | Owner says the visa is excluded; the engine and `docs/03` §5 apply markup to every line | APR-18 |
| Source of the SAR/PKR rate (BR-01) | Owner says an exchange-rate API; the code has admin entry only | APR-19 |
| Nights shown before a date is chosen, and other Step 1 observations | Seen in a screenshot, not in the audit | FEAT-04 |
