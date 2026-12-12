# Marafiq Us Safar: Changelog and Progress

**Started:** 16 Nov 2026 · Task IDs refer to [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md)

This file is the running record of the project. It has three parts: a progress tracker, a changelog, and a work-session log.

## How to maintain this file

1. **At the end of every work session,** add a session entry in section 4 (newest first).
2. **When a task is completed,** set its status in IMPLEMENTATION_CHECKLIST.md, update the counts in section 1, and add a line under "Unreleased" in section 3.
3. **When a stage or build phase completes,** update section 2 and [PROJECT_STATUS.md](PROJECT_STATUS.md).
4. **When something is merged to `main`,** record the commit hash.
5. Record only what was actually done and verified. Write "not verified" where a check was not run.
6. Never delete old entries. Correct a mistake with a new dated entry.

## 1. Progress tracker

**Last updated:** 17 Nov 2026

| Stage | Name | Tasks | Completed | In progress | Status |
|---|---|---|---|---|---|
| S1 | Secure the work | 7 | 1 | 2 | In progress |
| S2 | Verify what is built | 11 | 0 | 0 | Not started |
| S3 | Security hardening | 10 | 0 | 7 | In progress (Phase 7 patch) |
| S4 | Complete specified features | 4 | 0 | 1 | In progress (FEAT-01 on `feature/staff-dashboard`, not committed) |
| S5 | Reliability and operations | 7 | 0 | 4 | In progress (Phase 7 patch) |
| S6 | Business, legal and language content | 9 | 0 | 0 | Not started |
| S7 | SEO and performance | 5 | 0 | 0 | Not started |
| S8 | Production preparation and launch | 8 | 0 | 1 | In progress (DEPLOY.md) |
| S9 | Optional improvements | 6 | 0 | 0 | Not started |
| **Total** | | **67** | **1** | **15** | |

| Measure | Value | Source |
|---|---|---|
| Planned MVP build | About 75% | Audit, 16 Nov 2026 |
| Progress to launch | About 55–60% | Audit, 16 Nov 2026 |
| Unit and API tests passing | 945 on Phase 6; 981 with the Phase 7 patch | 17 Nov 2026 |
| Playwright tests passing | Not run (6 exist) | Audit, 16 Nov 2026 |
| Open approvals | 17 (APR-01 to APR-17) | [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md) |

**Current task:** Phase 7 patch review and merge · **Next task:** check CI on pull requests 1–3 (GIT-02), then apply the Phase 7 patch

## 2. Build phase and milestone record

Completion dates before 16 Nov 2026 are not in the audit; fill them in from Git history if needed.

| Build phase | Status on 16 Nov 2026 | Branch | Commit | On `main`? | Date completed |
|---|---|---|---|---|---|
| 0 | Complete | `main` | `456d201` | Yes | Not recorded |
| 1 | Complete | `main` | `456d201` | Yes | Not recorded |
| 2 | Complete | `main` | `456d201` | Yes | Not recorded |
| 3 | Needs verification | `baseline/phase-3-4-4a` | `de7ce2a` | No | |
| 4 | Complete | `baseline/phase-3-4-4a` | `de7ce2a` | No | Not recorded |
| 4A | Partially complete | `baseline/phase-3-4-4a` | `de7ce2a` | No | |
| 5 | Needs verification | `phase-5-public-site` | `c60e0f6` | No | |
| 6 | Needs verification | `phase-6-leads-quotes` | `b40c2f1` | No | |
| 7 | Built, not merged | `phase-7-hardening` (patch) | based on `b40c2f1` | No | |

| Milestone | Tasks that prove it | Date reached |
|---|---|---|
| M1: All code on GitHub | GIT-01 | 17 Nov 2026 (Phases 3–6; Phase 7 still a patch) |
| M2: CI has run on Phases 3–6 | GIT-02 | |
| M3: Browser suites pass | VER-01, VER-02 | |
| M4: Real-services pass complete | VER-04, VER-05, VER-06 | |
| M5: Phases 3–6 merged to `main` | VER-11 | |
| M6: Security hardening complete | SEC-01 to SEC-10 | |
| M7: Backups with tested restore | OPS-03, OPS-04 | |
| M8: All content approved, zero placeholders | BIZ-09 | |
| M9: Staging passes full QA | REL-06 | |
| M10: Launch checklist signed | REL-07 | |
| M11: Pilot live | REL-08 | |

## 3. Changelog

Format: grouped by release, newest first. Categories: **Added**, **Changed**, **Fixed**, **Security**, **Removed**, **Docs**. End each line with its task ID and, once merged, the commit hash.

### Unreleased: Staff dashboard (`feature/staff-dashboard` from `b40c2f1`, not committed)

- **Added:** `GET /api/v1/admin/dashboard` for every staff role: new-lead count; sent quotes expiring within 48 hours (still-sent quotes past expiry, drafts, accepted, declined, expired and replaced excluded); published rate packs whose last night is within 14 days (Pakistan date); last published rate version. Quotes section for admin, sales and finance only; rate sections for admin and ops only (docs/02 §3, decision 133). No customer names or contact details; `Cache-Control: no-store` (FEAT-01)
- **Added:** dashboard page with the four figures, links to the lead list, the quote builder and the rate sheets; loading, empty and error states with Try again; one column on phones, two on wider screens; English and Urdu (Urdu is an AI draft, BIZ-05) (FEAT-01)
- **Changed:** the lead list reads `?status=` from the address so the dashboard links open it filtered; unknown values are ignored (FEAT-01)
- **Changed:** `RATE_SHEET_ROLES` exported from the rate-sheet routes so the dashboard uses the same role list (no behaviour change)

### Unreleased: Phase 7 hardening (patch on `phase-6-leads-quotes`, not merged)

- **Security:** helmet headers on every API response; frames limited to the same origin so the PDF preview still works (SEC-01)
- **Security:** CORS allow-list from `WEB_ORIGIN`, blank for the same-origin deployment (SEC-02)
- **Security:** per-IP rate limits: 60/min on `/public`, 5 accepted inquiries/hour, 20 unknown quote links/15 min; HTTP 429 with `Retry-After` (SEC-03, SEC-04)
- **Security:** inquiry honeypot and a link-count spam check; spam gets a decoy reference, nothing stored or sent (SEC-05)
- **Security:** configurable `TRUST_PROXY_HOPS` and `ORIGIN_PROXY_SECRET`; Cloudflare Pages Function forwards `/api/*` with the real visitor IP (SEC-08, value to confirm on staging)
- **Fixed:** production start-up no longer drops database indexes; `db:indexes` script for deliberate changes; driver values kept out of index warnings (SEC-09)
- **Added:** Sentry for the API with scrubbed events (OPS-01)
- **Added:** structured JSON request logs with request ids and route patterns, never URLs (OPS-02)
- **Added:** `npm run backup` (mongodump to a separate private R2 bucket, SHA-256, retention) and `npm run restore` (checksum, explicit target, live-database guard) (OPS-03, OPS-04)
- **Added:** `npm audit --audit-level=high` in CI
- **Added:** `apps/web/public/_headers` content security policy and caching for Cloudflare Pages
- **Docs:** `docs/DEPLOY.md` with environment variables and launch checklist (REL-05); `CLAUDE.md` now says Node 22 (DOC-01); decisions 44, 45, 103 updated and 139–144 added in `docs/05`

### Documentation set v1.0: 16 Nov 2026

- **Docs:** project status audit carried out. No project files were changed by the audit.
- **Docs:** created PROJECT_MASTER_PLAN, PROJECT_STATUS, PROJECT_GAP_ANALYSIS, PROJECT_ROADMAP, IMPLEMENTATION_CHECKLIST, TESTING_AND_QA, PRODUCTION_READINESS, PROJECT_DECISIONS, PHASE_7_HARDENING and this file. They are not yet in the repository (DOC-03).

### Built before the audit (state on 16 Nov 2026)

Reconstructed from the audit, not from commit messages. Nothing here has been deployed.

| Build phase | What was built | Where |
|---|---|---|
| 0 | Monorepo; shared money, status and schema package; CI; health endpoint | `main` |
| 1 | Staff login, 2FA, users, roles, audit API | `main` |
| 2 | Suppliers, hotels, settings, FX, flight estimates | `main` |
| 3 | Rate-sheet upload, AI extraction, review, publish, rollback | `baseline/phase-3-4-4a`, local only |
| 4 | Pricing engine and public calculate API | `baseline/phase-3-4-4a`, local only |
| 4A | Document intake API and worker with evidence records | `baseline/phase-3-4-4a`, local only |
| 5 | Public site (9 pages plus quote page), calculator UI, review fixes | `phase-5-public-site`, local only |
| 6 | Inquiries, lead pipeline, quotes, quote links, email adapters | `phase-6-leads-quotes`, local only |

## 4. Work-session log

Newest first. Copy the template for each session.

### 2026-11-17: Staff dashboard (FEAT-01)

- **Who:** Shahbaz, with Claude
- **Branch:** `feature/staff-dashboard`, created from `phase-6-leads-quotes` at `b40c2f1`; nothing committed or pushed. The Phase 7 patch was not applied.
- **Tasks worked on:** FEAT-01 (started before VER-11 with the owner's approval)
- **Done:** see "Unreleased: Staff dashboard" above
- **Verified by:** Node 22.23.5, npm 10.9.9, local MongoDB 8.2.6 (standalone) for the flow suite. `npm run lint`, `npm run typecheck --workspaces --if-present`, `npm run build`: clean. `npm test`: 970 passed (shared 88, API 801, web 81). `npm run e2e`: 8 passed (5 existing + 3 dashboard). `npm run e2e:flow`: 2 passed.
- **Commits:** none
- **Problems found:** a first full run failed the Phase 6 flow test: Playwright matches link names by substring, so dashboard links containing "leads" collided with the menu's "Leads" link. Fixed by renaming the dashboard links ("Open new inquiries", "Open sent quotes") and adding a unit test that keeps "Leads" unique; the flow test itself was not changed. The known flaky web test (`renders the shell without admin-only links for sales`) failed once in an early targeted run and passed in every later run.
- **Decisions made or needed:** owner to approve the commit; FEAT-01 stays In Progress until then
- **Next:** owner review and commit; then the Phase 7 decisions from the readiness review

### 2026-11-17: Phase 7 hardening

- **Who:** Shahbaz, with Claude
- **Branch:** `phase-7-hardening`, built on `phase-6-leads-quotes` at `b40c2f1`; delivered as a patch, nothing pushed
- **Tasks worked on:** GIT-01 (confirmed done), SEC-01 to SEC-05, SEC-08, SEC-09, OPS-01 to OPS-04, REL-05, DOC-01
- **Done:** see "Unreleased" above
- **Verified by:** baseline on untouched `b40c2f1` with MongoDB 8.0.23: 945 tests pass (88 shared, 784 API, 73 web). Phase 7 branch: 981 tests pass, lint, Prettier, type checks, build, `npm audit --audit-level=high`. API started against a seeded database: headers present, sixth inquiry in an hour refused with 429, logs show route patterns only. Backup and restore run against MongoDB 8.0: restored counts matched the source in all 20 collections; a tampered archive was refused; a restore onto the live database without the override was refused. Done with mongodump 4.3.2; production needs Database Tools 100.3+, whose config-file path was not run.
- **Not verified:** Playwright suites (browser download blocked here; CI runs them), CSP in a real browser, any real Cloudflare, Railway, Atlas, R2, Resend or Sentry account, `TRUST_PROXY_HOPS` on a real host
- **Commits:** none
- **Problems found:** none new
- **Decisions made or needed:** hosting follows the build pack (Cloudflare Pages + Railway or VPS); backup schedule still open (APR-12)
- **Next:** check CI on pull requests 1–3; review and apply the patch; deploy to staging and run docs/DEPLOY.md section 9

### Template

```
### YYYY-MM-DD: short title

- **Who:**
- **Branch:**
- **Tasks worked on:** (IDs)
- **Done:**
- **Verified by:** (tests run and results, or "not verified")
- **Commits:** (hashes)
- **Problems found:** (new task IDs created, if any)
- **Decisions made or needed:** (DEC or APR IDs)
- **Next:**
```

### 2026-11-16: Audit and documentation

- **Who:** Shahbaz, with Claude
- **Branch:** `phase-6-leads-quotes` at `b40c2f1`; no changes made
- **Tasks worked on:** none; planning only
- **Done:** status audit; ten planning documents written; 67 tasks and 17 approvals defined
- **Verified by:** audit ran shared, web and API tests (945 pass), lint, type checks, build and `npm audit`. Playwright, Lighthouse and real services were not run.
- **Commits:** none
- **Problems found:** see [PROJECT_GAP_ANALYSIS.md](PROJECT_GAP_ANALYSIS.md)
- **Decisions made or needed:** APR-01 to APR-17 are open
- **Next:** GIT-01, then GIT-02; send the client the S6 input list

## 5. Decision and approval log

Record each approval here when it is given, then update [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md).

| Date | ID | Decision | Decided by |
|---|---|---|---|
| | | | |

## 6. Verification log

Record every acceptance check here, pass or fail, so "verified" always has evidence behind it.

| Date | Check | Task | Result | Evidence |
|---|---|---|---|---|
| 16 Nov 2026 | Shared, web and API tests | Audit | 945 passed | Audit report |
| 16 Nov 2026 | Lint, format, types, build | Audit | Clean | Audit report |
| 16 Nov 2026 | `npm audit` | Audit | 0 production; 9 moderate dev | Audit report |
| 17 Nov 2026 | Baseline tests on `b40c2f1`, MongoDB 8.0.23 | Audit re-check | 945 passed | Session log |
| 17 Nov 2026 | Full suite on the Phase 7 patch | Phase 7 | 981 passed (88 shared, 819 API, 74 web) | Session log |
| 17 Nov 2026 | Lint, Prettier, types, build, `npm audit --audit-level=high` on the Phase 7 patch | Phase 7 | Clean; 9 moderate dev-only advisories remain | Session log |
| 17 Nov 2026 | Backup and restore, local MongoDB 8.0 | OPS-04 (local) | Counts matched in 20 collections | Session log |
| 17 Nov 2026 | Lint, types, build, unit/API tests on `feature/staff-dashboard`, Node 22 | FEAT-01 | Clean; 970 passed (88 shared, 801 API, 81 web) | Session log |
| 17 Nov 2026 | Playwright mocked suite on `feature/staff-dashboard`, Node 22 | FEAT-01 | 8 passed (5 existing, 3 dashboard) | Session log |
| 17 Nov 2026 | Playwright full flow on `feature/staff-dashboard`, Node 22, MongoDB 8.2.6 standalone | FEAT-01 | 2 passed | Session log |
| | Playwright mocked suite | VER-01 | | |
| | Playwright full flow | VER-02 | | |
| | Atlas version and replica set | VER-03 | | |
| | Real rate sheet end to end | VER-04 | | |
| | Real email, English and Urdu | VER-05 | | |
| | R2 upload and privacy | VER-06 | | |
| | Lighthouse baseline | VER-10 | | |
| | Restore test | OPS-04 | | |
