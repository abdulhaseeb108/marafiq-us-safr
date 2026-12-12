# Marafiq Us Safar

A bilingual (English and Urdu, right-to-left) Umrah planning and assisted-quote website for travelers from Pakistan.

Staff upload supplier rate sheets (PDF or image). An AI vision model reads them, staff review and publish the rates, and the public calculator prices trips from the published rates. Customers can ask for a confirmed quote, and staff build and send a dated quote. There are no online payments in this version.

## Repository layout

| Folder            | What it holds                                                                       |
| ----------------- | ----------------------------------------------------------------------------------- |
| `apps/web`        | The website and staff admin: React, Vite, TypeScript, Tailwind, react-i18next       |
| `apps/api`        | The backend: Node 22, Express, TypeScript, MongoDB with Mongoose                    |
| `packages/shared` | Zod schemas, money helpers (`money.ts`) and status rules (`status.ts`) used by both |
| `docs/`           | Product spec, data model, deployment guide and the feature map                      |
| `deploy/backup/`  | Dockerfile for the nightly database backup job                                      |

To find where a feature lives in the web app, the API and the shared schemas, open [docs/FEATURE-MAP.md](docs/FEATURE-MAP.md).

## Requirements

- Node 22.12 or newer (see `.nvmrc`)
- A MongoDB replica set, version 6.0 or newer (MongoDB Atlas works). Quotes and rate publishing use transactions.
- An API key for the AI provider: Anthropic by default, or OpenAI

## Getting started

1. Install dependencies:

   ```
   npm install
   ```

2. Copy `.env.example` to `.env` and fill it in (database, JWT secrets, AI key). Never commit `.env`.

3. Create the starter data (the Waqar-e-Madina supplier and the default settings):

   ```
   npm run seed
   ```

   The first admin account is created by the API on its first start against an empty database, from `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `.env`.

4. Start everything:

   ```
   npm run dev
   ```

   The web app runs at http://localhost:5175 and forwards `/api` to the API. The proxy targets port 4002 by default. If your API runs on another port (for example `PORT=4000` from `.env.example`), start the web app with `VITE_API_PROXY=http://localhost:4000`, or set `PORT=4002`.

## Commands

| Command                      | What it does                                                                              |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| `npm run dev`                | Runs shared (watch), API and web together                                                 |
| `npm run build`              | Builds shared, API and web                                                                |
| `npm test`                   | Runs the Vitest tests in every workspace                                                  |
| `npm run lint`               | ESLint and a Prettier check                                                               |
| `npm run format`             | Formats the code with Prettier                                                            |
| `npm run e2e`                | Playwright end-to-end tests (needs `npx playwright install chromium` once, in `apps/web`) |
| `npm run e2e:flow`           | The full-flow Playwright test                                                             |
| `npm run seed`               | Seeds starter data                                                                        |
| `npm run backup` / `restore` | Database backup and restore (see docs/DEPLOY.md)                                          |

## Rules that matter

The full list is in [CLAUDE.md](CLAUDE.md). The main ones:

- Money is stored as integer minor units (SAR halalas, PKR paisa) and all arithmetic goes through `packages/shared/src/money.ts`. No floating point.
- Rows stay `draft` until a staff member clicks Publish; `AUTO_PROCESS_UPLOADS=true` (off by default) reads each upload at once and publishes the rows that pass every check. Publishing is blocked while a blocking validation error exists.
- A customer never sees "booked" or "confirmed" unless the order status is `confirmed`.
- Every price shows its supplier, rate-sheet issue date, pack dates, currency, expiry and the note that rates can change without notice.
- Passport numbers, CNIC and card data are not collected. Secrets never go in the repository.

## Documentation

| File                                          | Contents                                              |
| --------------------------------------------- | ----------------------------------------------------- |
| `docs/01-PRODUCT-SPEC.md`                     | What the site and admin portal do                     |
| `docs/02-DATA-MODEL-AND-API.md`               | Collections, statuses, permissions, API routes        |
| `docs/03-RATE-SHEET-INGESTION-AND-PRICING.md` | How rate sheets become published rates; pricing       |
| `docs/05-OPEN-DECISIONS.md`                   | Open questions and the defaults chosen                |
| `docs/DEPLOY.md`                              | Deployment, backups, restore and the launch checklist |
| `docs/FEATURE-MAP.md`                         | Where each feature lives in the code                  |
