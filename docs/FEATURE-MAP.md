# Feature map

Where each feature lives. Find the row, then open the folders in the columns.

- **Web** = `apps/web/src/features/<name>/`
- **API** = `apps/api/src/modules/<name>/`
- **Shared schemas** = `packages/shared/src/schemas/<file>.ts` (Zod schemas and types, re-exported from `@marafiq/shared`)

## Staff screens (`/admin/...`)

| Feature              | Web                                              | API module                                | Shared schemas                                              | Screen route                          |
| -------------------- | ------------------------------------------------ | ----------------------------------------- | ----------------------------------------------------------- | ------------------------------------- |
| Authentication       | `auth/` (`AuthContext`, `LoginPage`)             | `auth/` (also mounted at `/api/v1/auth`)  | `requests.ts`                                               | `/admin/login`                        |
| Users                | `users/`                                         | `users/`                                  | `requests.ts`, `collections.ts`                             | `/admin/users`                        |
| Dashboard            | `dashboard/`                                     | `dashboard/`                              | `dashboard.ts`                                              | `/admin`                              |
| Rate sheets          | `rate-sheets/` (list, package review, row history, pack comparison) | `rate-sheets/`            | `ingestion.ts`, `collections.ts`                            | `/admin/rate-sheets`, `/admin/rate-sheets/:packageId` |
| Suppliers            | `suppliers/`                                     | `suppliers/`                              | `masters.ts`, `collections.ts`                              | `/admin/suppliers`                    |
| Hotels (staff)       | `hotels/admin/`                                  | `hotels/`                                 | `masters.ts`, `collections.ts`                              | `/admin/hotels`                       |
| Exchange rates       | `fx/`                                            | `fx/`                                     | `masters.ts`, `collections.ts`                              | `/admin/fx`                           |
| Flight estimates     | `flight-estimates/`                              | `flight-estimates/`                       | `masters.ts`, `collections.ts`                              | `/admin/flight-estimates`             |
| Settings             | `settings/`                                      | `settings/`                               | `masters.ts`, `collections.ts`                              | `/admin/settings`                     |
| Leads                | `leads/`                                         | `leads/`                                  | `leads.ts`, `collections.ts`                                | `/admin/leads`, `/admin/leads/:leadId` |
| Quotes (staff)       | `quotes/admin/` (`QuoteBuilderPage`)             | `leads/` (`quotes.service.ts`, routes `/quotes/...`) | `leads.ts`                                       | `/admin/quotes/:quoteId`              |

## Public pages (customers)

| Feature              | Web                                              | API                                       | Shared schemas                | Page route          |
| -------------------- | ------------------------------------------------ | ----------------------------------------- | ----------------------------- | ------------------- |
| Umrah calculator     | `calculator/` (`UmrahPage`, `ResultView`, `form`, `notes`, `shareText`) | `pricing/` (engine), called through `public/` | `pricing.ts`            | `/umrah`            |
| Public hotels        | `hotels/public/`                                 | `public/` (`GET /public/hotels`)          | `pricing.ts`                  | `/hotels`           |
| Quote inquiries      | `inquiries/` (`InquiryPage`)                     | `leads/` (inquiry intake), called through `public/` | `leads.ts`          | `/request-quote`    |
| Customer quote link  | `quotes/public/` (`QuotePage`)                   | `leads/`, called through `public/`        | `leads.ts`                    | `/q/:token`         |
| Content pages        | `site/` (Home, Flights, Visa, Transport, FAQ, Policy, Contact) | `public/` (`GET /public/config`) | `masters.ts` (`PublicConfig`) | `/`, `/flights`, `/visa`, `/transport`, `/faq`, `/policies/:policy`, `/contact` |

## API-only modules (no screen of their own)

| Module                   | What it does                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `document-intelligence/` | Reads uploaded sheets (parsing, OCR, processing queue and worker). Used by rate sheets. |
| `source-documents/`      | Stores the original file and runs the malware-scan gate before any AI reading.        |
| `audit/`                 | Audit events for every status change. Admins can list them with `GET /api/v1/admin/audit`; the web app has no screen for it yet. |
| `health/`                | Health check endpoint.                                                                |
| `public/`                | The public API surface (`/api/v1/public/...`). It applies the public rate limits and calls the feature services above, so it is organised by audience, not by feature. |

## Things to know

- **Leads, quotes and inquiries share one API module** (`leads/`) because Lead, Quote and Message are one data model. The web app has a separate folder for each.
- **The calculator is called `calculator` on the web and `pricing` in the API.**
- **Folders with `admin/` and `public/` inside** (`hotels`, `quotes`) have both a staff screen and a customer page for the same feature.
- **Translations** are two files, `locales/en.json` and `locales/ur.json`. Their top-level keys follow the features: `home`, `hotels`, `flights`, `visa`, `transport`, `faq`, `policy`, `contact`, `calc`, `inquiry`, `quote`, `admin`.

## Shared code (not part of any one feature)

Web (`apps/web/src/`):

| Folder        | Holds                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------- |
| `app/`        | `App`, `AdminRoutes` (lazy-loaded), router base path, and tests that span several screens      |
| `layouts/`    | `AdminShell`, `PublicLayout`, admin `menu`                                                     |
| `components/` | `admin-ui`, `public-ui`, `CurrencyContext`, `LanguageSwitch`, error boundaries                 |
| `hooks/`      | `useResource`, `useNarrowScreen`, `usePublic`                                                  |
| `lib/`        | `api` client, `fieldMessages`, `format` (money and dates), `site` (contact details)            |

API (`apps/api/src/`): `adapters/` (storage, email, extraction, OCR, malware scanning), `middleware/` (CORS, origin lock, rate limits, validation), `lib/` (logging, crypto, transactions, errors), `config/`, `db/`, `scripts/` (seed, backup, restore) and `test/` (helpers and fixtures).

Shared package (`packages/shared/src/`): `money.ts` (all money arithmetic), `status.ts` (status words and transitions), `quote.ts`, `phone.ts`, `airports.ts` and `schemas/`.
