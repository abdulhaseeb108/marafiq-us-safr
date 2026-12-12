# Marafiq Us Safar: Project Roadmap

**As of:** 16 Nov 2026 · Task detail is in [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md) · Approvals (APR-xx) are in [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md)

The remaining work is organised into nine completion stages (S1–S9). The existing build phases 0–7 keep their numbering; stages only order the work that is left.

**Revised 16 Nov 2026** after the documentation review: test counts, task ranges and stage dependencies corrected; the circular dependencies between S5, S7 and S8 removed. See [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md) §6.

## 1. Execution order at a glance

```
S1 Secure the work ──► S2 Verify what is built ──► S3 Security hardening ──┐
                                                                           ├─► S7 SEO and performance ─► S8 Production and launch ─► S9 Optional
                                   S4 Complete specified features ─────────┤
                                   S5 Reliability and operations ──────────┘
S6 Business, legal and language content  (starts on day one, runs in parallel, must finish before S8 sign-off)
```

- **S1 then S2 are strictly first.** Nothing new is built on code that is unpushed and unverified.
- **S3, S4 and S5 start after the merge to `main` (VER-11).** They touch different modules and can overlap, but if only one person is working, do them in the order S3, S4, S5.
- **S6 depends on the client, not on code.** Start it immediately, because it is the most likely cause of a late launch.
- **Three S5 tasks finish on staging.** OPS-03 (backup), OPS-04 (restore) and OPS-06 (second admin) need a hosted environment, so they are completed on the staging deployment during REL-06. The rest of S5 comes before staging.

### Why this order

The priority rule for this project puts critical bugs and security first. Two things come before even that, because they protect everything else:

1. **Pushing the code (S1).** A lost repository is worse than any open bug.
2. **Running the unrun acceptance checks (S2).** Hardening code that may already be failing its own flow tests wastes effort.

After that, the order follows the priority rule: security (S3), missing specified features (S4), backend reliability (S5), then performance and SEO (S7), then production (S8), then optional work (S9).

## 2. Step-by-step execution roadmap

| Step | Action | Tasks |
|---|---|---|
| 1 | Push the three phase branches to GitHub | GIT-01 |
| 2 | Open stacked pull requests so CI runs (needs APR-06); record the result of all three CI jobs | GIT-02 |
| 3 | Send the client the list of business inputs and the three supplier questions | BIZ-01 to BIZ-08 (start) |
| 4 | Clone the repo outside OneDrive; remove the empty parent repo; fix the doc mismatches; commit these documents (needs APR-21) | GIT-03, GIT-04, DOC-01 to DOC-03 |
| 5 | Prepare the machine (Node 22, local MongoDB); run both Playwright suites on Node 22; fix failures | VER-12, VER-01, VER-02 |
| 6 | Confirm the Atlas version and replica set | VER-03 |
| 7 | One manual pass with real keys in a throwaway environment (needs APR-20): real sheet, publish, calculate, inquire, quote, email, accept | VER-04, VER-05, VER-06 |
| 8 | Reproduce or close the duplicate-upload bug; settle the Phase 6 patch question | VER-07, VER-08 |
| 9 | Manual browser walkthrough in English and Urdu; baseline Lighthouse | VER-09, VER-10 |
| 10 | Merge Phases 3–6 into `main` with CI green | VER-11 |
| 11 | Decide hosting and the single-instance question | APR-01, APR-03 |
| 12 | Build security hardening | SEC-01 to SEC-11 |
| 13 | Build the dashboard and audit-log screen; resolve Phase 4A | FEAT-01 to FEAT-04 |
| 14 | Add monitoring, logs and separate databases; implement the retention rule once it is agreed | OPS-01, OPS-02, OPS-05, OPS-07 |
| 15 | Per-page titles, pre-rendering, sitemap, bundle split | SEO-01 to SEO-03, PERF-01 |
| 16 | Insert approved business, legal and Urdu content; run the placeholder sweep | BIZ-09 |
| 17 | Provision hosting, domain, email domain and storage; write the deploy guide | REL-01 to REL-05 |
| 18 | Deploy to staging; set up backups and the second admin there; run full QA, the restore test and the performance gate | REL-06, OPS-03, OPS-04, OPS-06, PERF-02 |
| 19 | Walk the launch checklist and sign off | REL-07 |
| 20 | Launch as a pilot | REL-08 |
| 21 | Optional improvements | OPT-01 to OPT-06 |

## 3. Stages

### S1: Secure the work

| | |
|---|---|
| **Objective** | Remove the risk of losing Phases 3–6 and make the repository and its docs trustworthy. |
| **Tasks** | GIT-01, GIT-02, GIT-03, GIT-04, DOC-01, DOC-02, DOC-03 |
| **Dependencies** | None. GIT-01 is the first task of the project. |
| **Deliverables** | Three branches on GitHub; pull requests with CI results; a working copy outside OneDrive; corrected `CLAUDE.md`, `README-START-HERE.md` and spec; this documentation set committed in `docs/` alongside `docs/01`–`06`. |
| **Testing** | `git ls-remote origin` lists all four branches at the audited commits. A fresh clone passes unit tests, lint, type checks and build. `git fsck` is clean. |
| **Acceptance criteria** | Remote commits match `de7ce2a`, `c60e0f6` and `b40c2f1`. CI has run on each pull request and each result is recorded in [PROJECT_STATUS.md](PROJECT_STATUS.md). |
| **Definition of Done** | No project code exists only on one machine, and no doc contradicts the code on Node version or quote statuses. |

### S2: Verify what is built

| | |
|---|---|
| **Objective** | Prove that Phases 3, 5 and 6 meet their stated acceptance checks, with real services, and merge them. |
| **Tasks** | VER-01 to VER-12 |
| **Dependencies** | S1 (GIT-01, GIT-02). VER-12 (Node 22 and a local MongoDB) for VER-01 and VER-02. VER-04 to VER-06 need real keys for Anthropic, Resend and R2 in a throwaway environment (APR-20). VER-08 needs the patch file from the owner. |
| **Deliverables** | Passing Playwright runs; a written record of the real end-to-end pass; a closed or reproduced duplicate-upload bug; a baseline Lighthouse report; Phases 3–6 on `main`. |
| **Testing** | `npm run e2e` (5 tests) and `npm run e2e:flow` (2 tests) pass. Manual pass: upload a real sheet, review, publish, calculate, inquire, build a quote, receive the email, open the link, accept. |
| **Acceptance criteria** | All seven Playwright tests pass. A real quote email arrives in English and in Urdu. Atlas reports MongoDB 6.0 or newer and a replica set. `main` contains Phase 6 and CI on `main` is green. |
| **Definition of Done** | The phase table in [PROJECT_STATUS.md](PROJECT_STATUS.md) shows Phases 3, 5 and 6 as "Complete" with evidence, and no phase as "Needs verification". |

### S3: Security hardening (build Phase 7, part 1)

| | |
|---|---|
| **Objective** | Protect the public surface before it is exposed to the internet. |
| **Tasks** | SEC-01 to SEC-11 |
| **Dependencies** | VER-11. APR-01 (hosting) for SEC-08. APR-03 for SEC-07 and SEC-10. SEC-08 before SEC-03 and SEC-04. SEC-09 before SEC-06. |
| **Deliverables** | Security headers; CORS allow-list driven by `WEB_ORIGIN`; rate limits on all public routes; honeypot; duplicate-inquiry fix; persistent login limiter; proxy trust confirmed against the host; safe index sync; job recovery proven; dependency audit in CI. |
| **Testing** | New API tests for each control (see [TESTING_AND_QA.md](TESTING_AND_QA.md) §6). The existing 945 tests still pass. |
| **Acceptance criteria** | Requests above the limit receive HTTP 429, with the limits in `docs/02` §4 unless the owner approves others. A request from a non-allowed origin is refused. A honeypot submission creates no inquiry and sends no email. Two simultaneous identical inquiries store one record. |
| **Definition of Done** | Every row in the security gaps table of [PROJECT_GAP_ANALYSIS.md](PROJECT_GAP_ANALYSIS.md) §5 that maps to a SEC task is closed with a passing test. |

### S4: Complete specified features

| | |
|---|---|
| **Objective** | Build what the spec asks for and the code lacks. No new features. |
| **Tasks** | FEAT-01, FEAT-02, FEAT-03, FEAT-04 |
| **Dependencies** | VER-11. APR-02 for FEAT-03. APR-07 for timing. |
| **Deliverables** | Staff dashboard (new leads, quotes expiring in 48 hours, rate packs expiring in 14 days, last published rate version); audit-log screen; Phase 4A either working or switched off; a decision on each Step 1 observation. |
| **Testing** | API tests for the dashboard endpoint, including role checks. Web unit tests for both screens. Both screens checked in English and Urdu. |
| **Acceptance criteria** | Dashboard figures match the database for a seeded data set. The audit screen lists entries from `GET /admin/audit` with paging, visible only to permitted roles. No worker runs that can only produce `scan_unavailable`. |
| **Definition of Done** | No module in the spec is a placeholder, and Phase 4A has a recorded status in [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md). |

### S5: Reliability and operations (build Phase 7, part 2)

| | |
|---|---|
| **Objective** | Make failures visible and data recoverable. |
| **Tasks** | OPS-01 to OPS-07 |
| **Dependencies** | VER-11. APR-12 for backups. APR-09 and BIZ-07 for OPS-07. REL-01 (a hosted environment) for OPS-03, OPS-04 and OPS-06, which are completed on staging during REL-06. |
| **Deliverables** | Sentry on API and web; structured logs; scheduled backups; a tested restore; separate dev, staging and production databases; a second admin and a written 2FA recovery procedure; the retention rule implemented. |
| **Testing** | A forced test error appears in Sentry. A backup is restored into an empty database and record counts match. |
| **Acceptance criteria** | Restore completes within the agreed time and the restored app serves an existing quote link. Logs are JSON and contain no personal data. Two admin accounts with 2FA exist on staging, and in production before REL-07 sign-off. |
| **Definition of Done** | An operator can detect an outage, find its cause in logs, and restore yesterday's data using only the written procedures. |

### S6: Business, legal and language content (parallel)

| | |
|---|---|
| **Objective** | Replace every placeholder with approved content and confirm the pricing assumptions. |
| **Tasks** | BIZ-01 to BIZ-09 |
| **Dependencies** | The client and reviewers (APR-09, APR-10, APR-11). No code dependency to start. BIZ-09 runs last. |
| **Deliverables** | Company and licence details; contact details; reviewed legal texts and consent wording; reviewed Urdu for the site and emails; written supplier answers; a retention rule; a confirmed visa checklist. |
| **Testing** | Automated search for placeholder markers in both locale files, all page sources, the shared package and the built site. If a supplier answer changes pricing, the engine tests are updated first and still pass. |
| **Acceptance criteria** | Zero matches for `[CLIENT`, `[LICENCE`, `[ISSUING`, `[LEGAL REVIEW`, `[URDU REVIEW`, `[SERVICE FULFIL` and the `_review` key in the built site. Written sign-off exists for legal text and for Urdu. The consent version is raised if the consent wording changed. |
| **Definition of Done** | Everything a visitor can read is approved by the party responsible for it. |

### S7: SEO and performance

| | |
|---|---|
| **Objective** | Make the public pages findable and fast. |
| **Tasks** | SEO-01, SEO-02, SEO-03, PERF-01, PERF-02 |
| **Dependencies** | VER-11. Final content from S6 for titles and descriptions. APR-08 and APR-13. PERF-02 is measured on the staging deployment during REL-06, so it finishes inside S8. |
| **Deliverables** | A unique title and description per page in both languages; pre-rendered marketing pages; a sitemap named in the existing `robots.txt`; a split public bundle; a measured Lighthouse report. |
| **Testing** | Fetch each marketing page without JavaScript and check the title, description and main heading. Lighthouse on staging, mobile profile. |
| **Acceptance criteria** | No two public pages share a title. Quote pages and the staff area are excluded from indexing. The initial public chunk is smaller than the current 175 kB gzipped. Lighthouse meets the gate set in APR-13, which is never below the spec's performance 85. |
| **Definition of Done** | The claims in the docs about performance and pre-rendering are true and measured. |

### S8: Production preparation and launch

| | |
|---|---|
| **Objective** | Deploy reproducibly, prove it on staging, and launch a pilot. |
| **Tasks** | REL-01 to REL-08 |
| **Dependencies** | S3 complete. From S5: OPS-01, OPS-02 and OPS-05 before staging is deployed; OPS-03, OPS-04 and OPS-06 are completed on staging during REL-06. S6 complete before REL-07. S4 complete unless APR-07 defers it. APR-01 and APR-16. |
| **Deliverables** | Hosting, domain and HTTPS; production environment variables; verified sending domain; private R2 buckets; deploy guide; staging environment; signed launch checklist; live pilot. |
| **Testing** | Full QA checklist on staging ([TESTING_AND_QA.md](TESTING_AND_QA.md) §8). Restore test on staging. A second person follows the deploy guide from scratch. |
| **Acceptance criteria** | The API starts in production mode with all guards satisfied. Every item in the launch checklist of [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) §13 is ticked and dated. |
| **Definition of Done** | The site is live on its domain over HTTPS, monitored, backed up, and the pilot has started. |

### S9: Optional improvements

| | |
|---|---|
| **Objective** | Quality-of-life work that does not block launch. |
| **Tasks** | OPT-01 to OPT-06 |
| **Dependencies** | Launch, and APR-17. |
| **Deliverables** | Per task. |
| **Testing** | Per task. |
| **Acceptance criteria** | Per task in the checklist. |
| **Definition of Done** | Each task is either completed or explicitly declined in [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md). |

## 4. Critical path

`GIT-01 → GIT-02 → VER-12 → VER-01/02 → VER-04/05/06 → VER-11 → SEC-01 to SEC-05 → REL-01 to REL-05 → REL-06 (with OPS-03/04) → REL-07 → REL-08`

In parallel, and equally able to delay launch: `BIZ-01 to BIZ-06 → BIZ-09 → REL-07`.

## 5. Recommended first task

**GIT-01: push `baseline/phase-3-4-4a`, `phase-5-public-site` and `phase-6-leads-quotes` to `origin`.**

It takes minutes, changes no code, has no dependencies, and removes the largest single risk in the project. Do it before anything else, including moving the folder out of OneDrive.
