# Document reading: running it locally and fixing problems

Never put real keys, passwords or connection strings in this file, in an issue or in a log
you share. Only variable **names** appear here. Test with invented documents.

## What exists today

There are **two separate paths**. They are not connected to each other.

| | Rate sheets | Document intelligence |
|---|---|---|
| Formats | PDF, PNG, JPEG | PDF, PNG, JPEG, XLSX, CSV |
| Reading | An AI provider reads the **original file** | Text parser; Tesseract OCR for scans and images |
| Result | Draft rate packs for review | Unreviewed evidence records |
| Staff screen | Yes (Rate sheets) | **No: API only** |
| Review, publish, calculator | Yes | **No** |

Only the rate-sheet path can lead to published rates. It does not use Tesseract. Document
intelligence does not use an AI provider and cannot create or publish a rate. There is no
screen or API to accept or reject evidence yet.

## Software

| Software | Needed for | Cost |
|---|---|---|
| Node.js 22.12 or later, npm | Everything | Free, open source |
| MongoDB 6.0 or later **running as a replica set** (one member is enough) | Everything: publishing and evidence writes use transactions | Community Server is free to run yourself; hosted services may charge |
| ClamAV (`clamd`) | Malware scanning | Free, open source. Needs about 2 to 3 GB of memory and downloads its signatures |
| Tesseract | OCR | Free, open source. **Nothing to install**: the engine comes with the npm packages and the English and Urdu data are in `apps/api/assets/tessdata` |
| A Claude or Gemini API key | Automatic reading of rate sheets only | **Usage may be charged.** Without a key, sheets are typed in by hand |

Hosting, file storage (R2), email and error reporting may cost money in production
(`docs/DEPLOY.md`). Nothing in this guide needs them locally: files are kept in a local
folder and email is only logged.

## Settings (names only)

Put values in your own `.env` at the repository root. `.env.example` lists every name.

| Area | Names |
|---|---|
| Required | `MONGODB_URI`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `TOTP_ENC_KEY`, `PORT` |
| First sign-in | `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` (remove the password afterwards) |
| Scanning | `CLAMAV_HOST`, `CLAMAV_PORT` |
| OCR | `OCR_ENABLED`, `OCR_LANGUAGES`, `OCR_TIMEOUT_MS`, `OCR_MAX_PAGES` |
| Limits | The `DOCUMENT_*` names (`docs/06`) |
| AI reading | `EXTRACTION_PROVIDER` (`claude` is the default, or `gemini`), `ANTHROPIC_API_KEY`, `EXTRACTION_MODEL`, `GEMINI_API_KEY`, `GEMINI_EXTRACTION_MODEL`, `GEMINI_TIMEOUT_MS`, `GEMINI_MAX_RETRIES` |

The chosen provider is never swapped for the other one. If its key is missing, automatic
reading is off.

OCR is **off unless `OCR_ENABLED` turns it on**. The bundled languages are `eng` and `urd`.
Any other language needs its data file added to `apps/api/assets/tessdata`; nothing is
downloaded while the application runs.

## Starting it

1. `npm install`
2. Start MongoDB as a replica set.
3. Start `clamd` and set `CLAMAV_HOST` and `CLAMAV_PORT` (see `docs/DEPLOY.md`,
   "Malware scanning"). Its `StreamMaxLength` must be at least the upload size limit.
4. `npm run seed` to add the starting data. It only adds what is missing.
5. `npm run dev` builds the shared package, then starts it, the API and the web app.
   The **document worker runs inside the API process**; there is nothing else to start.

To start them one at a time: `npm run build -w @marafiq/shared`, then
`npm run dev -w @marafiq/api` and `npm run dev -w @marafiq/web`. The web development
server forwards `/api` to the address in `apps/web/vite.config.ts`. Set `PORT` to match
it, or set `VITE_API_PROXY`. Run only one API process.

Read the API's start-up log. It says whether files are scanned, whether OCR is on, and how
rate sheets are read.

## Scanning rules

- Document intelligence parses nothing without a `clean` verdict. With no scanner, files
  wait unparsed. This is the same in development and production.
- Rate sheets: with `CLAMAV_HOST` set, only a `clean` file is sent for reading.
  **In development with no scanner, a rate sheet is read without being scanned.** In
  production, reading is refused.
- Staff can download an original before its scan has finished. Only files found to be
  infected are blocked.

## Tests

| Command | What it runs |
|---|---|
| `npm test` | Every workspace. API tests start their own temporary in-memory database |
| `npm run typecheck -w @marafiq/api` (also `shared`, `web`) | Types |
| `npm run lint` | Lint and formatting |
| `npm run build` | Production builds |
| `npm run e2e` | Browser tests of the public site with a mocked API |
| `npm run e2e:flow` | The whole flow against a real database that it **wipes**; read `apps/web/playwright.config.ts` first |

Automated tests use stand-ins for the AI providers and for ClamAV, so a passing run
**does not** prove that either real service works. The OCR tests include some that run the
real Tesseract engine on invented images.

To check a real ClamAV, upload the standard EICAR test file as a document-intelligence
source. Its status must become `infected` and it must never be parsed (`docs/DEPLOY.md`).

## Using the document-intelligence API

Admin and operations staff only, under `/api/v1/admin/document-intelligence`:
upload to `/source-documents`, then read `/source-documents/:id/processing` and
`/source-documents/:id/evidence`.

| Status | Meaning |
|---|---|
| `queued` | Waiting for the worker |
| `scanning` | Being scanned |
| `scan_unavailable` | No clean verdict after every attempt. Not parsed |
| `infected` | Quarantined. Not parsed, not downloadable |
| `parsing` | Text extraction or OCR is running (there is no separate OCR status) |
| `processed` | Read |
| `partial` | Read in part; see the warnings |
| `unmapped` | Kept, but nothing could be read, or the format has no parser |
| `failed` | See `lastFailure` |

## Troubleshooting

### Scanner

| What you see | Likely cause and fix |
|---|---|
| `scanner_not_configured` | `CLAMAV_HOST` is not set |
| `scanner_unreachable`, or the log says ClamAV is not answering | `clamd` is not running or the host or port is wrong. It can take a few minutes to load its signatures |
| `scanner_size_limit` | Raise `StreamMaxLength` in the ClamAV settings |
| `scan_timeout` | `clamd` is overloaded or short of memory |

### OCR

| What you see | Likely cause and fix |
|---|---|
| "OCR was not performed" | `OCR_ENABLED` is off |
| "page(s) were not read because OCR is limited to…" | Raise `OCR_MAX_PAGES` |
| "have only a few characters of digital text beside an image" | The page is a scan with a footer or stamp, and the scan was not read. Turn OCR on, or check the page limit |
| "page(s) could not be read by OCR" or "no text that OCR could recognise" | Unreadable or blank page. Get a clearer copy |
| Job `failed` with `parse_failed` after retries | The OCR engine did not start or ran out of time (`OCR_TIMEOUT_MS`), or another temporary fault |
| Many low-confidence lines | Normal for photos, coloured tables and Urdu script. **Do not rely on OCR text for prices.** Compare every figure with the original |

Only the rotation recorded by a camera is corrected. A page scanned sideways or upside down
is not turned.

### Failures that are not retried

`password_protected`, `malformed_document`, `processing_limit_exceeded` and
`unsafe_content` mean the file itself is the problem. Fix the file and upload it again. A
changed file is a new upload. The same bytes from the same supplier are refused as a
duplicate, in either path.

### AI reading (rate sheets)

The screen says that reading failed, and the sheet can be read again or typed by hand. The
reason is in the audit log. Check that the chosen provider has a key, that the file is
within the provider's size limit, and that the provider is available. A refused key is not
retried. A reading interrupted by a restart is marked failed after about ten minutes.

## Retries

- Document intelligence retries a temporary failure automatically, up to three attempts in
  total. A job that ended `failed` or `scan_unavailable` can be retried with
  `POST /source-documents/:id/retry`. It is scanned again.
- Repeating a job does not create a second copy of the same evidence.
- Reading a rate sheet again retires its earlier unpublished packs. A sheet with published
  rates cannot be read again; upload the new sheet.

## Reviewing and publishing rates (rate-sheet path only)

1. **Rate sheets:** upload, then **Read the sheet** (or **Enter by hand**).
2. Open a pack. Compare every figure with the original shown beside it.
3. Correct figures, link or add hotels, and remove wrong rows.
4. Problems in red must be fixed. They cannot be acknowledged away. Read the warnings and
   tick the box.
5. **Publish these rates.** Nothing is published automatically.
6. The public calculator uses published rates only. A published pack can be replaced by a
   new one, or rolled back to the previous version.
