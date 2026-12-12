# Marafiq Us Safar: Phase 7 Hardening

**As of:** 17 Nov 2026 · **Status:** Built as a patch on `phase-6-leads-quotes`, not merged · Task IDs refer to [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md) · Approvals (APR-xx) are in [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md)

> **17 Nov 2026 update.** The build pack's own Phase 7 prompt (`docs/04-BUILD-PHASES.md`) was read and takes precedence over this brief. Hosting is Cloudflare Pages (web) plus Railway or a small VPS (API), with a Pages Function keeping `/api` on the site's origin. Rate limits follow `docs/02`: 60 per minute on all public routes and 5 accepted inquiries per hour, plus 20 unknown quote links per 15 minutes. **Done in the patch:** SEC-01 to SEC-05, SEC-08 (value to confirm on staging), SEC-09, OPS-01 to OPS-04 (restore verified locally), REL-05 (`docs/DEPLOY.md`). **Not done:** SEC-06 (simultaneous duplicate inquiries), SEC-07 (persistent login limiter), SEC-10 (extraction job recovery), OPS-05 to OPS-07, REL-01 to REL-04 and REL-06 to REL-07, which need real accounts. The design notes below are kept as written; where they differ from the patch, the patch and `docs/DEPLOY.md` are correct.

This is the working brief for build Phase 7: hardening, deploy guide and backups. It adds no new tasks. It groups the existing SEC, OPS and REL tasks into work packages and gives each one a design note and a test list.

**Evidence labels** are defined in [PROJECT_MASTER_PLAN.md](PROJECT_MASTER_PLAN.md). Everything under "Design note" is a **[Proposal]**: check it against the actual code and `docs/04-BUILD-PHASES.md` before implementing. This brief was written from the audit, not from the repository, so it names no file paths.

## 1. Scope

| In scope | Tasks |
|---|---|
| Security middleware and abuse protection | SEC-01 to SEC-06 |
| Authentication and infrastructure safety | SEC-07 to SEC-10 |
| Monitoring and logging | OPS-01, OPS-02 |
| Data safety | OPS-03 to OPS-07 |
| Deployment | REL-01 to REL-07 |

| Out of scope for Phase 7 | Where it lives |
|---|---|
| Dashboard, audit-log screen, Phase 4A | Stage S4 (FEAT-01 to FEAT-03) |
| Placeholders, legal text, Urdu review | Stage S6 (BIZ-01 to BIZ-09) |
| SEO, pre-rendering, bundle split | Stage S7 |
| Any change to the pricing formula | Not permitted here (BR-06) |

## 2. Entry conditions

Do not start Phase 7 until all of these are true:

- [ ] Phases 3–6 are merged to `main` and CI is green (VER-11)
- [ ] Both Playwright suites pass (VER-01, VER-02)
- [ ] Hosting is decided (APR-01); needed for WP3 and WP6
- [ ] The single-instance question is decided (APR-03); needed for WP3
- [ ] The backup method is decided (APR-12); needed for WP5

Work on a new branch from `main`. One work package per pull request.

## 3. Current state [Confirmed]

| Area | Today |
|---|---|
| Security headers | None; no helmet in the code |
| CORS | No allow-list; `WEB_ORIGIN` is in `.env.example` but unused |
| Rate limiting | Login only, in memory; every public route is unlimited |
| Spam protection | Honeypot from the spec is missing |
| Inquiry de-duplication | Works in sequence; two simultaneous identical submissions can both be stored |
| Index sync | Runs at startup, can drop indexes, and only warns on failure |
| Background work | Inside the API process; a restart mid-extraction loses the job |
| Monitoring | None; `SENTRY_DSN` is in `.env.example` but unused |
| Logging | Console only; contains no personal data |
| Backups | None |
| Deployment | Nothing set up; no guide |

**Already in place, and not to be weakened:** argon2 hashing; httpOnly SameSite=Strict cookies; mandatory role declaration on admin routes; 2FA for admins; quote-token hash storage; consistent error format; startup validation of environment variables; production guards for R2, Resend and an https `PUBLIC_SITE_URL`.

## 4. Work packages

Recommended order: WP1, WP2, WP3, WP4, WP5, WP6. WP4 and WP5 do not depend on WP1–WP3 and can be done in parallel by a second person.

### WP1: Security headers and CORS

| | |
|---|---|
| **Tasks** | SEC-01, SEC-02 |
| **Depends on** | VER-11 |
| **Goal** | Every response carries protective headers, and only the site's own origin can call the API with credentials. |

**Design note [Proposal]**

- Add helmet as early middleware, before the routes.
- Write the content security policy for what the app really loads. Check fonts, images, the Sentry endpoint (WP4) and any inline styles. Start in report-only mode locally, fix violations, then enforce.
- Read the CORS allow-list from `WEB_ORIGIN`. Allow credentials only for listed origins. Add `WEB_ORIGIN` to the production startup guard so the API will not start without it.
- If the web app and API end up on the same origin under the chosen host, CORS can be closed entirely; decide this with APR-01.

**Tests to add**

| # | Test | Expected |
|---|---|---|
| WP1-T1 | Headers on a public, an auth and an admin response | All present |
| WP1-T2 | Request from the allowed origin | CORS headers returned |
| WP1-T3 | Request from another origin | No CORS headers |
| WP1-T4 | Production start without `WEB_ORIGIN` | Startup fails |
| WP1-T5 | Every page in the browser | No policy violation in the console |

**Done when:** WP1-T1 to T5 pass, and both Playwright suites still pass.

### WP2: Abuse protection on public routes

| | |
|---|---|
| **Tasks** | SEC-03, SEC-04, SEC-05, SEC-06 |
| **Depends on** | VER-11; SEC-08 for correct client IPs in production |
| **Goal** | The inquiry form cannot be flooded, quote tokens cannot be guessed at speed, and duplicates cannot slip through. |

**Design note [Proposal]**

- **Rate limits (SEC-03, SEC-04):** use three tiers. Suggested starting values, to be confirmed by the owner and tuned on staging:

  | Tier | Routes | Suggested limit per IP |
  |---|---|---|
  | General public | Hotels, calculate | 60 requests per minute |
  | Inquiry submission | Inquiry create | 5 per 10 minutes |
  | Quote-token lookup | Quote link read and accept | 10 per minute, counting failures more strictly |

- Limited requests return HTTP 429 in the existing standard error format, with a retry hint.
- The calculator calls the calculate route on each change for the live price summary, so check the real call rate of a normal session before fixing the general limit.
- **Limiter store:** in memory is acceptable only while APR-03 is "one instance". Use the same store choice as SEC-07 so there is one mechanism, not two.
- **Honeypot (SEC-05):** one extra field that real users never see or reach, hidden from assistive technology and excluded from tab order. If it is filled, respond exactly as for a success but store nothing and send nothing. Validate it in the shared schema so web and API agree.
- **Duplicate race (SEC-06):** enforce de-duplication in the database with a unique key over the same fields the current dedupe logic compares, and handle the duplicate-key error by returning the existing reference number. Read the existing dedupe rule first and keep its meaning (BR-04).

**Tests to add**

| # | Test | Expected |
|---|---|---|
| WP2-T1 | Exceed each tier's limit | HTTP 429, standard error format |
| WP2-T2 | Normal calculator session | Never limited |
| WP2-T3 | Honeypot filled | Success-shaped response; no inquiry; no email |
| WP2-T4 | Honeypot field in the web form | Not visible, not focusable, not announced |
| WP2-T5 | Two identical inquiries in parallel | One record; same reference to both |
| WP2-T6 | Repeated invalid quote tokens | HTTP 429; a valid link still works afterwards |
| WP2-T7 | Existing inquiry and quote tests | Unchanged and passing |

**Done when:** WP2-T1 to T7 pass.

### WP3: Authentication and infrastructure safety

| | |
|---|---|
| **Tasks** | SEC-07, SEC-08, SEC-09, SEC-10 |
| **Depends on** | VER-11, APR-01, APR-03 |
| **Goal** | Protections survive a restart, the API sees real client IPs, and startup cannot silently damage or skip indexes. |

**Design note [Proposal]**

- **Login limiter (SEC-07):** move the counters to a persistent store. MongoDB with an expiring index avoids adding new infrastructure.
- **Proxy trust (SEC-08):** set Express's proxy trust to the exact number of proxies in front of the API on the chosen host. Never trust all proxies, or a caller can forge their IP and bypass every rate limit.
- **Index sync (SEC-09):** in production, create missing indexes but never drop automatically, and fail startup if a required index cannot be created. Make index removal a deliberate, documented step in the deploy guide. The unique index from SEC-06 depends on this being reliable.
- **Job recovery (SEC-10):** on startup, find extraction jobs left in a running state and either re-queue them or mark them failed with a status staff can see. State the one-instance constraint in the deploy guide.

**Tests to add**

| # | Test | Expected |
|---|---|---|
| WP3-T1 | Failed logins, restart, try again | Still locked out |
| WP3-T2 | Forged forwarding header on staging | Logged IP unchanged |
| WP3-T3 | Production start with a missing required index that cannot be built | Startup fails |
| WP3-T4 | Production start with an extra index | Nothing dropped |
| WP3-T5 | Stop the process mid-extraction, restart | Job retried or visibly failed |

**Done when:** WP3-T1 to T5 pass.

### WP4: Monitoring and logging

| | |
|---|---|
| **Tasks** | OPS-01, OPS-02 |
| **Depends on** | VER-11 |
| **Goal** | A production failure is noticed and can be traced. |

**Design note [Proposal]**

- **Sentry (OPS-01):** initialise in the API and the web app from `SENTRY_DSN`, tagged with environment and release. Strip request bodies, cookies and query strings from events so no customer data or quote token is sent. Do nothing when the variable is unset, so local development is unaffected.
- **Logs (OPS-02):** one JSON line per request with a request ID, route, status and duration. Return the request ID in the standard error body so a customer report can be matched to a log line. Keep the current rule: no personal data in logs. Never log quote tokens.

**Tests to add**

| # | Test | Expected |
|---|---|---|
| WP4-T1 | Forced error in the API and in the web app on staging | Both appear in Sentry |
| WP4-T2 | Sentry event for a failed inquiry | Contains no name, phone, email or token |
| WP4-T3 | Log line shape | Valid JSON with the agreed fields |
| WP4-T4 | Search logs after a full flow test | No personal data, no token |

**Done when:** WP4-T1 to T4 pass.

### WP5: Data safety

| | |
|---|---|
| **Tasks** | OPS-03, OPS-04, OPS-05, OPS-06, OPS-07 |
| **Depends on** | VER-03, APR-09, APR-12, BIZ-07 |
| **Goal** | Leads and quotes can be recovered, environments cannot mix, and no single lost device locks out the business. |

**Design note [Proposal]**

- **Separate databases (OPS-05) first:** three databases with three sets of credentials. The dev `.env` currently points at Atlas, so confirm what data is in that database before reusing or renaming it.
- **Backups (OPS-03):** the method depends on the Atlas tier [Verify]. Whichever method is chosen, store backups privately, apart from the live database, and alert on failure. Backups contain customer data, so restrict access as tightly as the database itself.
- **Uploaded documents:** decide whether R2 objects need their own protection, such as bucket versioning. A database restore without the matching files leaves broken links.
- **Restore (OPS-04):** a backup is not done until a restore has worked. Rehearse on staging and record the steps and the time taken.
- **Admins (OPS-06):** create the second admin with 2FA as soon as staging exists. Write the lost-device procedure and rehearse it once.
- **Retention (OPS-07):** implement only after BIZ-07 defines the rule.

**Tests to add**

| # | Test | Expected |
|---|---|---|
| WP5-T1 | Run a backup | Artefact exists in private storage |
| WP5-T2 | Restore into an empty database | Record counts match; an existing quote link opens |
| WP5-T3 | Break the backup on purpose | An alert is raised |
| WP5-T4 | Dev credentials against production | Refused |
| WP5-T5 | Lost-device recovery on staging | Admin regains access by the written procedure |
| WP5-T6 | Retention job on dated records | Old records handled as the policy states |

**Done when:** WP5-T1 to T6 pass and the restore procedure is written down.

### WP6: Deployment

| | |
|---|---|
| **Tasks** | REL-01 to REL-07 |
| **Depends on** | WP1 to WP5; APR-01; S6 content for REL-07 |
| **Goal** | Anyone on the team can deploy, roll back and verify the site from a written guide. |

**The deploy guide (REL-05) must contain:**

1. Architecture summary and the one-instance constraint
2. Accounts and access needed: host, Atlas, R2, Resend, Anthropic, Sentry, domain registrar
3. Environment variables per environment, taken from `.env.example`, with where each secret is stored
4. First-time setup: database, users, indexes, buckets, sending domain and DNS records
5. Deploy steps for the API and the web app
6. Post-deploy checks: health endpoint, login, one calculation, one test inquiry
7. Rollback steps
8. Index changes as a deliberate step (SEC-09)
9. Backup schedule and the restore procedure (OPS-03, OPS-04)
10. Admin recovery procedure (OPS-06)
11. Key rotation and what to do if a secret leaks

**Tests**

| # | Test | Expected |
|---|---|---|
| WP6-T1 | API started in production mode on staging | All startup guards pass |
| WP6-T2 | A second person deploys from the guide alone | Succeeds without help |
| WP6-T3 | Rollback rehearsal on staging | Previous version restored |
| WP6-T4 | Full QA checklist on staging | [TESTING_AND_QA.md](TESTING_AND_QA.md) §8 passes |
| WP6-T5 | Cookies over HTTPS on staging | Secure, httpOnly, SameSite=Strict |

**Done when:** WP6-T1 to T5 pass and REL-07 is signed.

## 5. Environment variables touched by Phase 7

| Variable | Today | After Phase 7 |
|---|---|---|
| `WEB_ORIGIN` | In `.env.example`, unused | Drives the CORS allow-list; required in production |
| `SENTRY_DSN` | In `.env.example`, unused | Enables Sentry; optional locally |
| `PUBLIC_SITE_URL` | Guarded: must be https in production | Unchanged |
| Proxy trust setting | Not matched to a host | Set per environment (name to be chosen in code) |
| Rate-limit values | None | Configurable, with safe defaults (names to be chosen in code) |

Update `.env.example` in the same change that introduces or starts reading a variable.

## 6. Risks while doing this work

| Risk | Mitigation |
|---|---|
| A strict content security policy breaks the public site | Report-only first; run both Playwright suites before enforcing |
| Rate limits block the calculator's live price updates | Measure a real session first (WP2-T2) |
| Rate limits break the API test suite | Disable or raise limits in the test environment by configuration, not by removing the middleware |
| A new unique index fails on existing duplicate data | Check for existing duplicates before creating it |
| Sentry or logs capture customer data or tokens | Scrub by default; WP4-T2 and WP4-T4 |
| Wrong proxy trust makes every user share one IP, or lets IPs be forged | WP3-T2 on staging before launch |
| Hardening changes behaviour of working features | The 945 existing tests and both Playwright suites must stay green in every pull request |

## 7. Phase 7 exit criteria

Phase 7 is complete when:

- [ ] SEC-01 to SEC-10 are Completed
- [ ] OPS-01 to OPS-07 are Completed (OPS-07 may wait for BIZ-07, with the owner's approval)
- [ ] REL-01 to REL-07 are Completed
- [ ] Every test in section 4 passes and is part of the automated suite where it can be
- [ ] Existing unit, API and Playwright suites pass
- [ ] The deploy guide has been followed successfully by a second person
- [ ] A restore has been tested on staging
- [ ] [PROJECT_STATUS.md](PROJECT_STATUS.md) shows Phase 7 as Complete, with a dated entry in [CHANGELOG_AND_PROGRESS.md](CHANGELOG_AND_PROGRESS.md)
