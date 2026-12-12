# Marafiq Us Safar: Project Master Plan

**Version:** 1.0 · **Date:** 16 Nov 2026 · **Source:** project status audit of 16 Nov 2026, plus owner decisions recorded in [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md)

This is the entry point to the project documentation set. The ten documents together are the single source of truth for remaining work. The build documents `docs/01`–`06` remain the specification and take precedence where they hold more detail.

| Document | Use it for |
|---|---|
| PROJECT_MASTER_PLAN.md (this file) | Overview, goals, architecture, phases |
| [PROJECT_STATUS.md](PROJECT_STATUS.md) | Where every phase and feature stands today |
| [PROJECT_GAP_ANALYSIS.md](PROJECT_GAP_ANALYSIS.md) | Every known gap and the task that closes it |
| [PROJECT_ROADMAP.md](PROJECT_ROADMAP.md) | Remaining stages in dependency order |
| [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md) | Every task with acceptance criteria and status |
| [TESTING_AND_QA.md](TESTING_AND_QA.md) | Existing tests, missing tests, QA checklist |
| [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) | Launch requirements and launch checklist |
| [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md) | Decisions made, business rules, approvals needed |
| [PHASE_7_HARDENING.md](PHASE_7_HARDENING.md) | Working brief for build Phase 7: work packages, design notes, tests |
| [CHANGELOG_AND_PROGRESS.md](CHANGELOG_AND_PROGRESS.md) | Progress tracker, changelog, session, decision and verification logs |

## How to read the evidence labels

Every factual statement in these documents carries one of these labels where it matters:

| Label | Meaning |
|---|---|
| **[Confirmed]** | Verified by the audit on 16 Nov 2026 (code read, or a check that was run) |
| **[Claimed]** | Stated in project docs but not re-measured by the audit |
| **[Owner]** | Stated by the project owner outside the audit; not verified against code |
| **[Verify]** | Unknown or contradictory; must be checked before relying on it |
| **[Proposal]** | A recommendation in these documents; not an existing requirement |

**Limit of this documentation:** it was written from the audit report only. The repository and the build documents (`CLAUDE.md`, `docs/01`–`06`) were not read while writing it. Where the build documents contain more detail, they take precedence and these documents should be corrected.

**Review of 16 Nov 2026:** the set was then compared with the repository and with `docs/01`–`06`, and corrected. The corrections are listed in [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md) §6. Two owner statements were found to contradict the code (BR-01 and BR-02) and are left open as APR-18 and APR-19.

## 1. Project overview

Marafiq Us Safar is a bilingual (English and Urdu) Umrah planning website for travellers from Pakistan. **[Confirmed]**

The working flow is:

1. Staff upload supplier rate sheets.
2. The system extracts the rates with AI; staff review, publish and can roll back.
3. The public calculator prices trips from published rates only.
4. A customer submits an inquiry.
5. Staff build a quote and send it by private link.
6. The customer accepts the quote. Acceptance means "request accepted"; supplier confirmation happens offline. **[Owner]**

There are no online payments and no customer accounts. **[Confirmed]**

This build is a greenfield replacement for the earlier MERN site, not an extension of it. **[Owner]**

## 2. Product objectives

1. Give travellers an accurate, self-service Umrah estimate in English or Urdu.
2. Turn estimates into inquiries that staff can manage as a lead pipeline.
3. Let staff issue versioned quotes through secure private links.
4. Keep published prices trustworthy: only reviewed and published supplier rates feed the calculator.
5. Handle customer data carefully: no passport, CNIC or card data is collected, and consent is recorded with a version. **[Confirmed]**

## 3. Current status

| Item | Status |
|---|---|
| Stage | Late MVP build; local only **[Confirmed]** |
| Build phases complete | 0, 1, 2, 4 |
| Built, awaiting verification | 3, 5, 6 |
| Partially complete | 4A |
| Not started | 7 |
| Planned MVP build | About 75% **[Confirmed estimate from audit]** |
| Progress to launch | About 55–60% **[Confirmed estimate from audit]** |
| Local testing | Ready |
| Staging | Not ready |
| Production | Not ready |
| Deployed anywhere | No |

Detail: [PROJECT_STATUS.md](PROJECT_STATUS.md).

## 4. Technology stack

| Layer | Technology | Evidence |
|---|---|---|
| Frontend | React 19, Vite, TypeScript, Tailwind, react-i18next; single-page app | [Confirmed] |
| Backend | Node, Express 5, TypeScript; one folder per domain | [Confirmed] |
| Runtime | Node 22 required by the project; `CLAUDE.md` says 20; audit machine ran 24 | [Confirmed] mismatch, see DOC-01 |
| Database | MongoDB via Mongoose; needs MongoDB 6.0+. Uses transactions on a replica set and falls back to ordered writes on a standalone server | [Confirmed] in code; Atlas version [Verify] |
| Shared package | Zod schemas, status tables, money helpers | [Confirmed] |
| File storage | Cloudflare R2 | Adapter exists; not configured [Confirmed] |
| Email | Resend | Adapter exists; never sent for real [Confirmed] |
| AI extraction | Anthropic API | Only ever run mocked [Confirmed] |
| Testing | Unit and API tests (in-memory MongoDB), Playwright | [Confirmed] |
| CI | GitHub Actions `ci.yml`, on pushes to `main` and on every pull request. Three jobs on the phase branches: checks, Playwright mocked, Playwright full flow. `main` has the checks job only until VER-11. | [Confirmed] |
| Hosting | Not confirmed. `docs/04` Phase 7 names Cloudflare Pages (web) and a small VPS or Railway (API) | See APR-01 |

## 5. Architecture overview

- **Monorepo, three packages:** web, API and shared. **[Confirmed]**
- **API:** REST under `/api/v1`, split into public, auth and admin routes. Every admin route must declare its allowed roles, so a route cannot exist without a role check. **[Confirmed]**
- **Authentication:** argon2 password hashing; 15-minute access token and 7-day refresh token in httpOnly, SameSite=Strict cookies; TOTP two-factor authentication required for admins. **[Confirmed]**
- **Public and staff separation:** the staff area loads separately, so customers never download it. **[Confirmed]**
- **Quote links:** only the hash of the token is stored. **[Confirmed]**
- **External services:** R2, Resend and Anthropic each fall back to a local stand-in when not configured. **[Confirmed]**
- **Production guards:** the API refuses to start in production without R2, Resend and an https `PUBLIC_SITE_URL`. **[Confirmed]**
- **Background work:** runs inside the API process. A restart mid-extraction loses the job, and more than one instance would break the in-memory login limiter. **[Confirmed]** weakness, see SEC-07 and SEC-10.

## 6. Development phases

### 6.1 Build phases (existing plan, numbering preserved)

Defined in `docs/04-BUILD-PHASES.md`; Phase 4A was added in `docs/06-PHASE-4A-DOCUMENT-INTELLIGENCE.md`.

| Phase | Scope | Status |
|---|---|---|
| 0 | Monorepo, shared money/status/schemas, CI, health endpoint | Complete |
| 1 | Staff login, 2FA, users, roles, audit | Complete (audit-log screen missing) |
| 2 | Suppliers, hotels, settings, FX, flight estimates | Complete |
| 3 | Rate-sheet upload, AI extraction, review, publish, rollback | Needs verification |
| 4 | Pricing engine, public calculate API | Complete |
| 4A | Document intake with evidence records | Partially complete |
| 5 | Public site and calculator UI | Needs verification |
| 6 | Inquiries, lead pipeline, quotes, quote links, email | Needs verification |
| 7 | Hardening, deploy guide, backups | Not started |

### 6.2 Completion stages (remaining work)

The remaining work is organised into nine stages. They are called "stages" so they are never confused with build phases. Detail: [PROJECT_ROADMAP.md](PROJECT_ROADMAP.md).

| Stage | Name | Relates to build phase |
|---|---|---|
| S1 | Secure the work | All (Git and docs) |
| S2 | Verify what is built | 3, 5, 6 |
| S3 | Security hardening | 7 |
| S4 | Complete specified features | 1, 4A, 5 |
| S5 | Reliability and operations | 7 |
| S6 | Business, legal and language content | Runs in parallel from day one |
| S7 | SEO and performance | 5 |
| S8 | Production preparation and launch | 7 |
| S9 | Optional improvements | After launch |

## 7. Final project goals

The project is finished when all of the following are true:

1. All code is on GitHub, merged to `main`, with CI green.
2. All automated suites pass, including both Playwright suites.
3. One real rate sheet has gone end to end with real Anthropic, R2 and Resend services.
4. Public routes are protected by security headers, a CORS allow-list, rate limits and a honeypot.
5. Backups run on a schedule and a restore has been tested.
6. Errors are reported to monitoring, and logs are structured.
7. No placeholder text remains in either language, and legal and Urdu content is signed off.
8. Supplier pricing assumptions are confirmed in writing.
9. The dashboard and audit-log screen specified for staff exist.
10. A written deploy guide reproduces the deployment, and the launch checklist is signed off.
11. The site is running as a pilot on its production domain over HTTPS.
