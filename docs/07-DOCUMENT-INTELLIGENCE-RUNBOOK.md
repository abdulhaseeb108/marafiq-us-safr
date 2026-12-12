# Document reading: running it locally and fixing problems

Never put real keys, passwords or connection strings in this file, in an issue or in a log
you share. Only variable **names** appear here. Test with invented documents.

## What exists today

There are **two paths**. A rate-sheet upload now also gets text extraction or OCR on the
same record, as supporting evidence only. There is no screen or API for that text yet.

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
| A Claude or OpenAI API key | Automatic reading of rate sheets only | **Usage may be charged.** Without a key, sheets are typed in by hand |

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
| AI reading | `EXTRACTION_PROVIDER` (`claude` is the default, or `openai`), `ANTHROPIC_API_KEY`, `EXTRACTION_MODEL`, `OPENAI_API_KEY`, `OPENAI_EXTRACTION_MODEL`, `OPENAI_TIMEOUT_MS`, `OPENAI_MAX_RETRIES` |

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

- **Nothing is parsed, OCR'd or sent to an AI without a `clean` verdict.** This is the same
  in development and production. With no scanner, document files wait unparsed and
  "Send to AI and read" is refused. Enter sheets by hand, or run ClamAV.
- Each uploaded file has **one** verdict, shared by both paths. `infected` is final and
  covers every upload of identical bytes.
- A clean verdict lasts at most **72 hours**, and ends sooner when clamd reports a new
  engine or daily signature database. The file is then scanned again before AI reading,
  publishing or rollback. If that rescan fails, the step is refused.
- Publishing and rollback need a current clean verdict, for hand-typed packs too.
- The evidence list is refused (409 `scan_required`) for a file with no clean verdict on
  its record or whose latest rescan failed, and (410) for an infected one.
- Update signatures daily with `freshclam`. The API only warns, in its log, when they
  look more than 48 hours old or the version cannot be read.
- A pack from an infected file cannot be published or restored. **Rates already published
  from it stay live and are flagged**: look for `ratePackage.flag_infected_source` in the
  audit log and investigate. No screen shows the flag yet.
- A rate sheet's text job that ended `scan_unavailable` starts again by itself once the
  file has a clean verdict.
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
| `MONGODB_TEST_STANDALONE=1 npx vitest run src/modules/rate-sheets/pack-transactions` (in `apps/api`) | That rate changes are refused on a database without transactions |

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
| `scanner_version_unavailable` | `clamd` did not report an engine and signature database. It may still be loading them |
| `scanner_version_changed` | Signatures were updated during the scan. Try again |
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

**Every new upload is sent to the AI provider automatically** once the file passes its
scan, which can cost money. Check the file and the supplier before uploading. A wrong
upload's drafts can be rejected, but the file has by then been sent. If other rate changes
keep the answer from being saved, the save is tried again three more times, after waits of
5, 20 and 60 seconds, without asking the AI again. If every try fails, the answer is lost
and the sheet must be read again (`rate_busy` in the audit log).

The screen says that reading failed, and the sheet can be read again or typed by hand. The
reason is in the audit log. Check that the chosen provider has a key, that the file is
within the provider's size limit, and that the provider is available. A refused key is not
retried. A reading interrupted by a restart is marked failed after about twenty minutes.

## Retries

- Document intelligence retries a temporary failure automatically, up to three attempts in
  total. A job that ended `failed` or `scan_unavailable` can be retried with
  `POST /source-documents/:id/retry`. It is scanned again.
- Repeating a job does not create a second copy of the same evidence.
- Reading a rate sheet again retires its earlier unpublished packs. A sheet with published
  rates cannot be read again; upload the new sheet.
- A reading is **discarded** (`reading_outdated`) if, while it ran, a pack from the sheet
  was published, a draft from it was made or changed (a hotel merge counts), a newer
  reading took over, or it was marked interrupted. Staff work is kept.

## Changing rates while others do

- Every change to packs, rows or visa prices, and every hotel merge, **needs a database
  with transactions** (a replica set). Without them it is refused (503
  `transactions_required`), including starting an AI reading. A single MongoDB server is
  not enough. Recording an infection still works.
- Changes among one supplier's packs happen one at a time, across all API processes. So do
  all changes that point rows at hotels.
- A publish is refused (409 `pack_changed`) if the pack changed after it was started, and
  (409 `replacement_target_changed`) if the pack it would replace is no longer published.
- Each pack has a `revision`, returned with the pack. **These requests to change an existing
  pack must send it back** as `expectedRevision` (in the query string when deleting a row):
  header, visa and row edits, adding or deleting a row, confirming a hotel, rechecking, publishing,
  rejecting and rolling back. A missing or malformed value is refused (400). An out-of-date
  one is refused (409 `pack_changed`).
- **Accepting warnings means accepting those exact warnings.** The pack is returned with a
  `warningsFingerprint`, and publishing sends it back as `acknowledgedWarnings`. The server
  checks the pack again when publishing. It refuses if there are warnings and none were
  accepted (409 `warnings_not_acknowledged`), or if they are no longer the ones accepted
  (409 `warnings_changed`). The old yes-or-no `acknowledgeWarnings` no longer counts.
  Publishing one pack can change another pack's warnings.
- **Rollback is read before it is done.** `GET /api/v1/admin/rate-packages/:id/rollback-preview` shows what
  would be restored and what checking it today finds. The rollback request sends back
  `expectedRevision`, `previousId`, `previousRevision` and, if anything was found,
  `acknowledgedWarnings`. Problems found in the earlier version must be accepted along with
  its warnings, and **by themselves they do not block a rollback**. Other rules still do:
  nights that another published pack now covers, and the source file checks under "Scanning
  rules".
- 503 `rate_busy`: other changes kept colliding for more than 15 seconds. Try again.
- The staff screens send these values. If a refusal means the screen may be out of date,
  changes stop until staff choose **Reload the pack**. The refusal codes named in this
  section and the next have messages in English and Urdu. The new Urdu wording still needs
  review by a fluent speaker. Warning text written by the server is in English.

## Using a phone

- The staff screens work in the phone's web browser; there is nothing to install. The phone
  must be able to reach the website: on a development machine the app only listens on that
  machine, and exposing it to a network needs its own decision.
- **From WhatsApp:** save the PDF to the phone first, then on **Rate sheets** choose the
  supplier and the file, and upload. Keep the page open until the upload finishes.
- On a narrow screen the PDF is not drawn inside the page. Use **Open in a new tab**,
  compare, and return. A photo of a sheet is still shown on the page.
- **Rows to check** shows only rows with a problem, a doubt, a kept price or a change. It
  hides nothing from publishing: the warnings still apply, and a row it leaves out can
  still have been misread without any sign.
- **Back to Publish and other actions** stays at the bottom of a draft.
- Checked in a desktop browser engine at a 360-pixel width with made-up data, in English
  and Urdu. **Not yet tried on a real phone**, or in Safari.

## Updating live prices with a new sheet

- A newly read pack is **marked as updating a live pack by itself** only when that is the one
  live pack of the same supplier touching those nights, the nights and currency are exactly
  the same, and the reading has no other pack for them. Otherwise staff choose under
  "Replaces", or correct the dates. One pack can replace only one live pack: a sheet that
  overlaps several cannot be published until its dates are settled.
- **Same nights and currency:** each hotel of the live pack that the new pack has no linked
  row for is copied in and marked as kept. If no visa price at all was read, the visa prices
  are kept too. A visa block read only in part is not filled in.
- **Other nights or currency:** nothing is kept. Publishing replaces the old pack completely.
- A **"missing" hotel may only be one the reader failed to read.** Every kept price, and
  every hotel that publishing would remove, is a warning that must be accepted. The pack
  screen also lists what changes, what is new, what is kept and what would be removed.
- An unrecognised name does not count as the hotel, so the old price is kept beside it.
  **Linking the row to the hotel, or adding the hotel by hand, replaces the kept price.**
- **To change a kept price, add that hotel under "Add a row" and type the new price.**
  Editing the kept row in place changes the figure, but it stays marked with the earlier
  sheet's date and file.
- A removed kept row stays removed. Changing which pack is replaced, or whether the nights
  match, starts again from the pack then chosen: kept prices, and edits made to them, are
  dropped and copied afresh.
- A kept price **keeps the date of the sheet it was first read from**: when two live packs
  could price a night, the newer sheet wins. It also stays tied to that file. Publishing and
  rollback need a current clean scan of every such file, and an infection found in one flags
  the pack and stops all of its prices being used.

## Prices from an infected file

- A published pack with an infection on record for its file stays published, but **its
  prices are left out of new calculations and the public hotel list**.
- A new quote made from an earlier calculation does not copy those prices, and the quote
  screen says how many were left out.
- Sending a draft that still has such a copied price is refused (409
  `infected_source_prices`). Staff remove the line or enter a price from another source,
  save, then send.
- **A sent quote that still has such a price cannot be accepted** (409 `quote_needs_update`),
  even if it was sent before the infection was found. The customer's page replaces **Accept**
  with a request to contact you, and gives no reason. The inquiry and quote are left as they
  were, and each attempt is recorded as `quote.accept_blocked` in the audit log. **No email
  or other alert is sent to staff.**
- The staff quote screen names the affected lines. For a sent quote, make a new version,
  replace those prices with ones from another source, and send it.
- **A quote accepted before the infection was recorded stays accepted.** Opening it shows
  the affected lines. Staff must find such quotes and talk to the customers: nothing lists
  them.
- On a database with transactions, an infection recorded while a quote is being accepted is
  not missed: either the acceptance sees it, or it is recorded after the acceptance. On a
  single server without transactions a short gap remains.
- **What this does not cover:**
  - A copied line whose supplier, amount, currency or note was changed is no longer
    recognised, and neither is a price typed in by hand.
  - Only prices traced to the inquiry's saved calculation are recognised.
  - An infection that is on record only on an old processing job, and is first written to
    the file's record during an acceptance, is not part of that protection against timing.
  - An infection recorded while a quote is being sent can be missed. Acceptance checks
    again.
  - The lead screen shows no warning.

  Staff must still investigate flagged rates and check quotes that used them.

## Reviewing and publishing rates (rate-sheet path only)

1. **Rate sheets:** choose the supplier (never chosen for you) and upload. **Uploading
   does not send the sheet to AI.** To have it read, press **Send to AI and read**; this
   needs a scanner and an AI provider, may cost money, and can then be left running. Or use
   **Enter by hand**.
2. Open a pack. Compare every figure with the original shown beside it.
3. Correct figures, link or add hotels, and remove wrong rows.
   If the screen shows what changes compared with a live pack, read that list too, and
   check against the sheet that anything listed as missing really is.
4. Problems in red must be fixed. They cannot be acknowledged away. Read the warnings and
   tick the box.
5. **Publish these rates.** Nothing is published automatically.
6. The public calculator uses published rates only, and none from an infected file. A
   published pack can be replaced by a new one, or rolled back to the previous version after
   reading the summary of what would be restored.
