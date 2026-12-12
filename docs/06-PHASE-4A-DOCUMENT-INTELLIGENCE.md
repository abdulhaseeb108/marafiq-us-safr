# Phase 4A — Supplier document intake and evidence processing

Phase 4A adds an isolated document-intelligence intake path. It does not replace
the Phase 3 rate-sheet upload/extraction/review/publish workflow and does not
create canonical pricing records.

## Link to rate-sheet uploads

A rate-sheet upload also gets one processing job **on the same source document**, so its
digital text or OCR text is available as supporting evidence. Excel and CSV are not part
of this. The two branches are independent, and supporting text is never sent to an AI
provider and never makes or changes a rate. If the job cannot be queued the upload still
succeeds, the failure is recorded (`textQueue`), and the server's sweep queues it again.

Both paths use one malware verdict per document (`source-documents/scan-gate.ts`): one
caller scans while the others wait, a clean verdict is reused only while it is current
for the same bytes (at most 72 hours, same scanner versions, no unfinished or failed
rescan), anything else means "not read", and `infected` is final. The evidence list is
shown only for a document that has a clean verdict and no infection on record anywhere.

## Intake and processing

- Staff upload PDF, PNG, JPEG, XLSX, or UTF-8 CSV files through
  `POST /api/v1/admin/document-intelligence/source-documents`.
- Unknown formats are retained as `application/octet-stream` and, after a clean
  scan, finish unmapped without a parser or fabricated evidence.
- Original files use the existing private storage adapter and source-document
  key namespace. SHA-256 duplicate detection is scoped to the supplier.
- A MongoDB job is created with an idempotency key derived from the source
  document, content hash, and `p4a-v1` pipeline version.
- A single worker claims jobs atomically, scans before parsing, renews its lease,
  recovers expired leases, and retries within the job's bounded attempt budget.
- Evidence is immutable, bounded, and linked to its source document and job.
  PDF pages, spreadsheet sheets/cells, and CSV rows/columns are recorded only
  when the parser can establish them.
- Processing is at-least-once. Evidence writes use stable identity keys and
  MongoDB transactions; any future external side effect must also be idempotent.
- A failure that no retry can fix ends the job on that attempt, with its own
  `lastFailure.code`: `password_protected`, `malformed_document`,
  `processing_limit_exceeded` or `unsafe_content`. The message is a fixed phrase
  and carries nothing from the file. Every other failure keeps the retry budget.
- A PDF page with fewer than 40 characters of digital text (spaces not counted)
  that also carries an image is treated as a scan with a footer or stamp: the
  text is kept and the page is OCR'd too. If the image is not read (OCR off,
  over the page limit, unreadable or empty), the document is `partial` and says
  so. A page with 40 or more characters is not OCR'd, even if it has images.

## Malware and extraction policy

The scanner adapter is provider-independent, but no scanner provider is
configured in this phase. The server uses an explicit unavailable scanner and
logs that limitation at startup. Such jobs fail closed and end in the visible
`scan_unavailable` state after bounded retries. No parser is called unless a
scanner returns a valid `clean` verdict. An infected verdict is terminal, never reaches parsing, and is access-quarantined:
the staff download endpoint refuses the file while its original remains in
private storage.

There is no AI extraction. Digital PDF text, spreadsheet cells, and CSV values
are preserved as unreviewed evidence. Images and PDF pages without digital text
are handled by OCR when it is enabled (below); otherwise they are marked
unmapped with an explicit OCR-not-performed note. Unsupported or malformed
inputs fail visibly. Nothing is converted into rates or published
automatically.

## OCR (optional, off by default)

Set `OCR_ENABLED=true` to read scanned PDF pages and PNG/JPEG images with
Tesseract (free, open source, run inside the API; English and Urdu language
data is bundled in `apps/api/assets/tessdata`, nothing is downloaded at run
time).

- OCR runs only inside the parse step, so it only ever sees a file with a clean
  malware scan.
- A scanned PDF page is rendered to a PNG (about 2,000 px on the long side,
  capped by the image limits), cleaned with `sharp` (rotate, grayscale,
  contrast, enlarge small images), then read.
- Output is saved as `ocr_text` evidence: lines with confidence and position,
  split into bounded segments with page provenance. It is **unreviewed** and
  never becomes a rate by itself. Each document's warnings say how many pages
  were OCR'd and how many lines had low confidence (below 0.75).
- A page that cannot be drawn or decoded, or yields no text, stays an
  `image_reference` and the document finishes `partial` or `unmapped`.
- Timeouts and an engine that will not start fail the job, which retries within
  its bounded attempts and then ends visibly failed.
- Limits: `OCR_TIMEOUT_MS` per page (default 60,000), `OCR_MAX_PAGES` per
  document (default 25). Pages are read one at a time, and the job's lease is
  checked between pages.
- The engine starts on the first scanned page and stops with the API.

Accuracy on clean English and Naskh Urdu is good; on skewed, blurred or
Nastaliq photos it is lower and a line can be missed entirely. Treat OCR text
as a convenience for staff, not as data.

Tesseract and `sharp` need the API host to run Node with native modules
(`sharp`, `@napi-rs/canvas`). Confirm this on the staging image before enabling
OCR in production.

## Staff endpoints

- `GET /api/v1/admin/document-intelligence/source-documents/:id/processing`
- `GET /api/v1/admin/document-intelligence/source-documents/:id/file`
- `GET /api/v1/admin/document-intelligence/source-documents/:id/evidence?page=1&limit=50`
- `POST /api/v1/admin/document-intelligence/source-documents/:id/retry`

Manual retry is available for failed and scanner-unavailable jobs. Infected and
successfully processed jobs cannot be retried through this endpoint.

## Initial resource limits

All limits are configurable through `DOCUMENT_*` environment variables and
validated at startup. Defaults include:

| Resource | Default |
|---|---:|
| Upload bytes | 20 MiB |
| Concurrent in-memory uploads | 2 |
| Worker processing concurrency | 1 |
| PDF pages / page text | 100 / 1 MiB |
| Image side / pixels | 10,000 / 20 million |
| XLSX sheets / non-empty cells | 20 / 200,000 |
| XLSX expanded bytes / entry bytes | 64 MiB / 16 MiB |
| CSV records / columns / cells | 100,000 / 200 / 1,000,000 |
| Evidence records / total bytes / chunk bytes | 10,000 / 32 MiB / 48 KiB |

These are initial safeguards, not validated production sizing. Tune them only
after testing representative supplier documents and observing memory/runtime.
The upload path buffers at most the configured number of files concurrently;
the durable processing queue itself is MongoDB-backed, not in-memory.

## Deliberate Phase 4A exclusions

No supplier terminology mapping, canonical pricing conversion, human evidence
review UI, AI provider, rate creation, or publication is included. Those capabilities require later phases and must
continue to leave the existing pricing engine and WMT records unchanged.
