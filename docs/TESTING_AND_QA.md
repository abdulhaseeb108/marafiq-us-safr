# Marafiq Us Safar: Testing and QA

**As of:** 16 Nov 2026 · Task IDs refer to [IMPLEMENTATION_CHECKLIST.md](IMPLEMENTATION_CHECKLIST.md)

**Revised 16 Nov 2026** after the documentation review: the mocked Playwright suite has 5 tests, not 4; both Playwright suites are already CI jobs; the margin and FX scenarios now point at the open approvals. The 945 unit and API tests were re-run during the review and passed (on Node 24).

## 1. Existing tests (run on 16 Nov 2026)

| Suite | Scope | Result |
|---|---|---|
| Shared tests | Money helpers, status tables, schemas | 88 passed (4 files) |
| Web unit tests | Public site and calculator UI | 73 passed (4 files) |
| API tests | All domains, with integration tests on an in-memory MongoDB | 784 passed (29 files), 505 s |
| **Total** | | **945 passed** |
| ESLint, Prettier | Whole project | Clean |
| Type checking | Three packages | Clean |
| Build | Three packages | Succeeds |
| `npm audit` | Dependencies | 0 in production; 9 moderate in dev tooling |

**Notable strengths [Confirmed]:**

- Pricing engine tests T1–T8 use exact expected figures, plus property tests.
- A permission sweep checks role enforcement on admin routes.
- About 1,800 lines of API tests cover inquiries, leads, quotes and quote links.

**Existing but not run:**

| Suite | Tests | Why not run | Task |
|---|---|---|---|
| Playwright, mocked API | 5 (calculator in English and in Urdu, page widths in Urdu, keyboard use, staff-area load failure) | Writes build output into the project | VER-01 |
| Playwright, full flow | 2 | Needs a local MongoDB | VER-02 |

**Commands named in the audit:** `npm run e2e` and `npm run e2e:flow`. Take all other commands from the repository's `package.json`.

## 2. Testing gaps

| Gap | Risk | Task |
|---|---|---|
| Browser suites never run in this audit | Phases 5 and 6 unproven in a browser | VER-01, VER-02 |
| Rate-sheet extraction tested only with a mock | Real documents may extract wrongly | VER-04 |
| Email tested only with an in-memory adapter | Delivery, rendering and Urdu unproven | VER-05 |
| R2 never exercised | Upload or permissions may fail | VER-06 |
| Nothing checked by hand in a browser | Visual and usability defects unknown | VER-09 |
| Lighthouse and accessibility not re-measured | Claimed scores may be wrong | VER-10 |
| No tests for security controls, because the controls do not exist | Hardening could regress unnoticed | SEC-01 to SEC-11 |
| No concurrency test for duplicate inquiries | Known race | SEC-06 |
| No backup or restore test | Data loss | OPS-04 |
| No security scanning beyond `npm audit` | Unknown weaknesses | §6 below |
| Playwright CI jobs exist on the phase branches but have never run | Browser regressions | GIT-02, OPT-05 |
| CI never run on Phases 3–6 | Unknown CI result | GIT-02 |
| No test on the production Node version | Audit and review ran on Node 24; project requires 22 | VER-12, then run VER-01 and VER-02 on Node 22; CI uses Node 22 |

## 3. Required test scenarios

Each new control or feature needs at least the scenarios below. Add them in the same change as the code.

### 3.1 Rate-sheet workflow (Phase 3)

| # | Scenario | Expected |
|---|---|---|
| T-RS-1 | Upload a real supplier sheet with a real Anthropic key | Extracted rows match the sheet |
| T-RS-2 | Review, edit a row, publish | Calculator uses the published values |
| T-RS-3 | Roll back a published pack | Calculator returns to the previous values |
| T-RS-4 | Upload the same sheet twice, then twice in quick succession | Second upload answers 409 `duplicate_document`; no duplicate pack. Covered by the existing regression suite; repeat by hand in the browser (VER-07) |
| T-RS-5 | Restart the API during extraction | The sheet can be read again after 10 minutes, or is marked failed with a visible status (SEC-10) |

### 3.2 Calculator and pricing (Phases 4 and 5)

| # | Scenario | Expected |
|---|---|---|
| T-PR-1 | Existing engine tests T1–T8 and property tests | Unchanged and passing after every change |
| T-PR-2 | Margin on each component, with the visa included or excluded as APR-18 decides | Today the engine applies markup to visa lines; BR-02 says the visa is excluded. Write this test only after APR-18 is decided; change neither the engine nor tests T1–T8 before then (BR-06) |
| T-PR-3 | Each room type, with and without a separate bed for a child or infant | Totals match hand calculation |
| T-PR-4 | Extras | Always "Request a quote" (DEC-06) |
| T-PR-5 | No published rate for the chosen dates | Clear message, no wrong price |
| T-PR-6 | Each supplier assumption once confirmed (BIZ-06) | A test encodes the confirmed rule |

### 3.3 Inquiry, leads and quotes (Phase 6)

| # | Scenario | Expected |
|---|---|---|
| T-IQ-1 | Submit an inquiry with consent | Reference number issued; consent version stored |
| T-IQ-2 | Submit the same inquiry twice in sequence | De-duplicated |
| T-IQ-3 | Submit the same inquiry twice in parallel | One record (SEC-06) |
| T-IQ-4 | Honeypot filled | Nothing stored, no email (SEC-05) |
| T-IQ-5 | Exceed the inquiry rate limit | HTTP 429 (SEC-03) |
| T-QT-1 | Two staff edit one quote at once | Concurrency guard rejects the stale edit |
| T-QT-2 | Send a quote, open the link, accept | Status becomes "request accepted"; no `confirmed` status exists |
| T-QT-3 | Open an invalid or expired link | Generic error; nothing revealed |
| T-QT-4 | Repeated invalid tokens | HTTP 429 (SEC-04) |

### 3.4 Authentication and administration

| # | Scenario | Expected |
|---|---|---|
| T-AU-1 | Admin login without 2FA | Refused |
| T-AU-2 | Repeated failed logins, then a restart | Lock-out persists (SEC-07) |
| T-AU-3 | Each role against each admin route | Existing permission sweep passes, including new dashboard and audit routes |
| T-AU-4 | Lost 2FA device recovery | Works per the written procedure (OPS-06) |
| T-AD-1 | Dashboard counts against seeded data | Exact match (FEAT-01) |
| T-AD-2 | Audit screen as a non-permitted role | Not visible, API refuses (FEAT-02) |

## 4. Integration testing

| Area | Method | Status |
|---|---|---|
| API with database | In-memory MongoDB inside the API suite | Exists, passing |
| Transactions and quote concurrency | Real transactions need a replica set; on a standalone server the code uses ordered writes and the unique index. Confirm which mode the in-memory test database runs in [Verify] | Verify under VER-02 and VER-03 |
| Anthropic extraction | Real key in a throwaway environment | Missing (VER-04) |
| Resend email | Real key, real inbox | Missing (VER-05) |
| R2 storage | Real bucket | Missing (VER-06) |
| SAR/PKR rate | Rates are entered by an admin; the code calls no exchange-rate API (BR-01, APR-19). With no rate set, the calculate route answers 503 `prices_unavailable` (`docs/05` decision 99) | Exists for admin entry; add scenarios only if APR-19 adds an API |

## 5. End-to-end testing

| Suite | Coverage | Needed action |
|---|---|---|
| Playwright, mocked API (5 tests) | Public site, calculator and staff-area load failure | Run locally (VER-01); already a CI job, first run recorded under GIT-02 |
| Playwright, full flow (2 tests) | Inquiry to quote against a real local database | Run locally (VER-02); already a CI job, first run recorded under GIT-02 |
| Manual real-services pass | Sheet to accepted quote with real keys | Run once before merge (VER-04 to VER-06), and again on staging (REL-06) |

**Languages and layouts:** every end-to-end pass must be done in English and in Urdu (right-to-left), at a mobile width and a desktop width.

## 6. Security testing

There is no security testing beyond `npm audit` today. Minimum set before launch:

| # | Check | When | Task |
|---|---|---|---|
| ST-1 | Security headers present on all route groups | With SEC-01 | SEC-01 |
| ST-2 | CORS: allowed origin accepted, others refused | With SEC-02 | SEC-02 |
| ST-3 | Rate limits return HTTP 429 on public, inquiry and token routes | With SEC-03, SEC-04 | SEC-03, SEC-04 |
| ST-4 | Honeypot drops bot submissions | With SEC-05 | SEC-05 |
| ST-5 | Permission sweep covers every admin route, including new ones | Every change to admin routes | FEAT-01, FEAT-02 |
| ST-6 | Cookies are httpOnly, Secure and SameSite=Strict on staging over HTTPS | Staging | REL-06 |
| ST-7 | Error responses leak nothing internal in production mode | Staging | REL-06 |
| ST-8 | Quote-link tokens cannot be enumerated; invalid and expired links look the same | Staging | REL-06 |
| ST-9 | File upload: type and size limits enforced; stored objects are private | Staging | REL-04, REL-06 |
| ST-10 | `npm audit` shows 0 production vulnerabilities | Before each release | REL-06 |
| ST-11 | No secret in the repository or in the built web bundle | Before each release | REL-02 |
| ST-12 | Logs and Sentry events contain no personal data | Staging | OPS-01, OPS-02 |
| ST-13 | CI fails on a high or critical production dependency finding | With SEC-11 | SEC-11 |

**[Proposal]** Run an automated web scanner against staging once before launch. This is not in the audit; treat it as optional.

## 7. Regression rule

Before any merge to `main`:

1. Shared, web and API suites pass (945 tests today; the number only goes up).
2. ESLint, Prettier and type checks are clean.
3. All three packages build.
4. Pricing engine tests T1–T8 are unchanged, unless the change is an approved pricing rule change recorded in [PROJECT_DECISIONS.md](PROJECT_DECISIONS.md).
5. From VER-01 onward, the Playwright mocked suite passes.

## 8. Final QA checklist (run on staging, REL-06)

### Public site

- [ ] Every one of the 9 public pages loads in English and Urdu with its own title
- [ ] Layout is correct right-to-left in Urdu, at mobile and desktop widths
- [ ] No placeholder text anywhere (BIZ-09)
- [ ] Contact links (phone, WhatsApp, email) open correctly
- [ ] Footer licence and company details match client input
- [ ] Legal pages show the approved text

### Calculator

- [ ] All six steps complete for each room type
- [ ] Price summary updates live and matches a hand calculation for one case per room type
- [ ] Bed-required options change the price as expected
- [ ] Extras show "Request a quote"
- [ ] Behaviour is sensible when no rate exists for the dates

### Inquiry and quote

- [ ] Inquiry submits, shows a reference number and records consent
- [ ] Staff see the new lead
- [ ] Staff build, version and send a quote
- [ ] Customer receives the email in the chosen language
- [ ] Quote link opens; acceptance is recorded as "request accepted"
- [ ] Invalid link shows a generic error

### Staff area

- [ ] Login with 2FA works; lock-out works
- [ ] Dashboard figures are correct
- [ ] Audit-log screen shows recent actions
- [ ] Rate sheet upload, review, publish and rollback work with the real AI service
- [ ] Each role sees only what it should

### Operations

- [ ] A test error reaches Sentry
- [ ] Logs are structured and free of personal data
- [ ] Backup ran; restore tested (OPS-04)
- [ ] Rate limits and honeypot confirmed on staging
- [ ] Lighthouse meets the gate (PERF-02)

**Exit rule:** no open Critical or High defect, and every box ticked with a date and a name.
