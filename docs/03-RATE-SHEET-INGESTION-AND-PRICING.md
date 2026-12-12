# 03 — Rate Sheet Ingestion and Pricing Engine

## 1. What the first supplier sheets look like (reference)
Supplier: **Waqar-e-Madina Group (WMT)**, Islamabad. Three packs, all effective 27 Oct 2026, all prices in **SAR per night**:

| Pack | Nights (inclusive) |
|---|---|
| Ramadan Pack 01 | 6 Feb 2027 – 26 Feb 2027 |
| Ramadan Pack 02 | 27 Feb 2027 – 10 Mar 2027 |
| Shawal | 11 Mar 2027 – 6 Apr 2027 |

Header block on every pack: visa rate **550 SR** (direct flight, departure from Pakistan, transport by bus for 1–49 pax); **indirect flight via other country: 625 SR (4 pax), 650 SR (3 pax), 675 SR (2 pax), 700 SR (1 pax)**; **infant visa 460 SR**. Note: "Hotel voucher rates are not linked with visa issuance date." Footer: "Rates can be changed at any time without prior notice."

Hotel table columns: hotel name (with aliases like "OLD NAME: …"), distance/shuttle text, then `SHARING QUINT LIMITED | QUAD | TRPL | DUBL | ROOM` (per night; first four are per person, last is per room). Row types:
1. **Normal rows** — five numbers. Per-person values = `ceil(roomPrice / occupancy)` with occupancy 5/4/3/2. Example: Qila Ajiyad (Pack 01) room 200 → 40 / 50 / 67 / 100.
2. **Flat-room rows** — e.g. Fundaq Bilal and Al Kiswah Tower show one value like "200-SR" under all columns marked ROOM BASIS. Treat as `flat_per_room` (price per room per night regardless of occupancy). **Flag for staff confirmation** on first import.
3. **Room-basis rows** — the room price is what counts. In these rows the SHARING QUINT LIMITED cell holds the **label "ROOM BASIS"** (there is no quint price), and the figures under QUAD, TRPL and DUBL are shares of the ROOM figure (for example, with invented figures, 185 / 247 / 370 for a room of 740). Treat as `flat_per_room` using the ROOM value. Each figure belongs to the column whose header it sits under; a label instead of a price means "empty", never "shift the others left" (see decision 159).
4. **ON BOOKING rows** — Voco, Novotel Thakher, M Hotel, M Millenium Dana, Four Points. No price → `on_request`.
Sheets can arrive as a clean PDF and as a scanned copy with a different issue date (17 Oct vs 27 Oct seen). Treat a same-pack, different-date file as a **conflict** for staff to resolve.

Seed examples are in `docs/seed/waqar-sample.json`.

## 2. Pipeline
1. **Upload** (admin/ops): PDF, PNG, JPG, up to 20 MB. Store original in bucket; compute SHA-256; reject exact duplicates (same supplier + hash) with a link to the existing record.
2. **Detect text layer** (pdf text). If the PDF has usable text, pass both text and page images; otherwise page images only.
3. **Extract**: after a clean malware scan (required in production; an infected file is quarantined and never sent anywhere), call the configured provider (Claude by default, or OpenAI when `EXTRACTION_PROVIDER=openai`; same prompt, schema and re-ask rule) with the page images and the schema in §3, one request per file, `temperature` low, `max_tokens` large enough for ~60 rows per page. Parse the JSON, validate with Zod. If JSON fails to validate, retry once with the validation error appended; then mark `needs_review` with message "Extraction failed — enter manually or retry".
4. **Normalize**: map hotel names to `hotels` by exact canonical name, then aliases, then fuzzy match (token similarity ≥ 0.85 suggests, never auto-merges). Unknown names become `new_hotel_candidates` for staff to confirm.
5. **Validate** (§4). Produce `blocking` and `warnings`.
6. **Review screen**: left = original page image (zoom, page switcher); right = editable table (pack header, visa rates, hotel rows). Cells with confidence < 0.9 or failed checks are highlighted. Staff edits set `edited=true`.
7. **Publish** (blocked while blocking errors exist): in one transaction set the pack `published`, mark any overlapping previous pack of the same supplier `superseded`, bump `version`, write audit events. Rolling back republishes the previous version.
8. **Never** overwrite a published pack in place; always create a new version.

## 3. Extraction schema (Zod/JSON; the model must return only JSON)
```json
{
  "supplierName": "string",
  "packName": "string",
  "seasonLabel": "string|null",
  "nightFrom": "YYYY-MM-DD",
  "nightTo": "YYYY-MM-DD",
  "effectiveFrom": "YYYY-MM-DD|null",
  "issueDate": "YYYY-MM-DD|null",
  "currency": "SAR",
  "visa": {
    "directPerPerson": 550,
    "indirectByGroupSize": {"1": 700, "2": 675, "3": 650, "4": 625},
    "infant": 460,
    "notes": "string|null"
  },
  "hotels": [
    {
      "city": "makkah|madinah",
      "name": "string (as printed)",
      "aliasesPrinted": ["string"],
      "distanceText": "string|null",
      "distanceMeters": "number|null",
      "transportText": "string|null",
      "pricingMode": "derived_per_person|flat_per_room|on_request",
      "room": "number|null",
      "perPerson": {"quint": "number|null", "quad": "number|null", "triple": "number|null", "double": "number|null"},
      "flatNote": "string|null",
      "page": 1,
      "row": 1,
      "confidence": 0.0
    }
  ],
  "warnings": ["string"]
}
```
Amounts are whole SAR as printed (store as minor units after validation). Ignore the Urdu terms/conditions paragraph. Never guess a number that is unreadable; use `null` and lower `confidence`.

### Extraction prompt (system)
> You read Umrah supplier rate sheets (Pakistan travel agencies; Urdu and English) and return structured data. Return ONLY JSON matching the schema provided. Do not add commentary. Copy hotel names exactly as printed; put "OLD NAME" variants into `aliasesPrinted`. The hotel table columns are, left to right, SHARING QUINT LIMITED, QUAD, TRPL, DUBL, ROOM: put each figure in the field of the column whose header it sits under, never count figures from the left, and treat a cell that shows a label such as ROOM BASIS as empty (null), never shifting a neighbouring figure into it. If a row shows an identical number such as "777-SR" under every column with the label ROOM BASIS, set pricingMode `flat_per_room`, put that number in `room`, and explain in `flatNote`. If a row says "ON BOOKING", set pricingMode `on_request` with no prices. Read dates from the header ("NIGHTS FROM … > …") and the effective and issue dates in the header and footer. If any value is unclear, return null and lower the row's confidence; never invent values. The sheet may be a photo or scan; read carefully.

## 4. Validation rules
**Blocking (cannot publish):**
- Missing `nightFrom`/`nightTo`, or `nightTo < nightFrom`.
- `currency` is not SAR (flag; support only SAR in v1).
- Any hotel row with `derived_per_person` and no `room` value.
- Any `derived_per_person` row with a per-person amount (quint, quad, triple or double) that is greater than or equal to its `room` price (`per_person_not_below_room`). A per-person price is a share of the room price, so one that reaches it would charge every guest the whole room (2x to 4x too much). One issue per row, listing the occupancies. It cannot be cleared by acknowledging warnings; staff fix the figure, or set the row to flat per room.
- Any negative or zero price (except `on_request`).
- Pack dates overlap another **published** pack of the same supplier without being marked as a replacement.
- Unconfirmed `new_hotel_candidates` remain.
- Several rows name the same hotel but carry different prices (`hotel_claim_conflict`). None is linked; the message lists every row and price, and staff remove the rows that do not belong. Rows that agree on the price are one row printed twice: the first links and the rest stay unconfirmed.
- Visa `directPerPerson` or any group-size visa rate missing.

**Warnings (staff must acknowledge):**
- Derived check: for each normal row, `|perPerson[o] − ceil(room/o)| > 1` for any occupancy `o ∈ {5,4,3,2}` (printed value mismatches the room price).
- Price change > 25% vs the same hotel in the previous published pack of the same season label, or vs the nearest previous pack.
- Hotel count differs from previous pack by more than 3.
- Issue date older than 45 days or missing.
- A flat-room row seen for the first time (confirm meaning).
- A flat-room or room-basis row whose per-person figures do not fit its room price (`flat_occupancy_suspect`): a figure that is neither empty, nor exactly the room price ("777-SR" under every column), nor `ceil(room / occupancy)` within SAR 1 for its own column. The message lists the occupancies to check and says when the figures look shifted one column left. Nothing is corrected and nothing is blocked: the price comes from the ROOM figure alone.
- Same pack dates already exist with a different issue date (possible conflict/duplicate).
- Confidence < 0.9 on any price cell.

## 5. Money and FX
- Supplier amounts stored in SAR halalas (×100). Settings hold `fxRate` SAR→PKR as a decimal string; convert with integer math: `pkrMinor = round(sarMinor × rateScaled / scale)` where rate is scaled by 10,000. Displayed PKR rounds to whole rupees (half up) per line item; totals sum the rounded line items.
- **Markup** (default 0%): applied to SAR line amounts with `ceil` before FX. With markup 0 the customer sees prices exactly as given by the supplier. Always display supplier name and sheet issue date.
- Do not mix rounding rules; write one `money.ts` with tests (halala/paisa conversion, ceil division, rounding).

## 6. Pricing engine (`apps/api/src/modules/pricing/`)
Pure function: `calculate(inputs, ctx) → Calculation` where `ctx` contains published packages + rates + visa + flight estimates + settings + FX. No database calls inside; the service loads the context and passes it in so tests are deterministic.

**Steps**
1. Build the night list from `arrivalDate`, `nightsMakkah`, `nightsMadinah`, `order`. Each night: `{date, city}`. (Makkah first: nights start at arrival in Makkah, then Madinah; reverse if Madinah first.)
2. For each night and chosen hotel, find the **published** package (supplier of that hotel) whose `[nightFrom, nightTo]` contains the date. If none → add to `missing` as "No published rate for <hotel> on <date>" → "Request a quote".
3. Find the hotel's `hotelRate` in that package:
   - `derived_per_person`: for each room, take the room's occupancy type (`double|triple|quad|quint`), use `perPerson[type] × personsInRoom` per night. If the room is a **whole room** (private use), use `room` price per night.
   - `flat_per_room`: use `room` price per room per night.
   - `on_request`: add to `missing`.
4. Persons: adults count fully; children count as adults when `childAsAdult` is true (default); infants have no hotel charge when `infantHotelCharge = none` (default; flag in assumptions).
5. Group consecutive nights with the same hotel, package and rate into one line item ("Qila Ajiyad, 3 nights × 4 persons × SAR 50"). Show pack name and issue date in the line's note.
6. **Visa:** persons = adults + children. Direct: `directPerPerson × persons`. Indirect: rate chosen by group size (`min(persons,4)` → table lookup; if persons > 4 use the 4-pax rate and add an assumption "5+ travelers priced at the 4-pax rate — confirm"). Infants: `infant × infantCount`. Add assumption "Visa rates are per person and include bus transport for 1–49 pax as printed on the supplier sheet — confirm with supplier."
7. **Flights:** if the departure city has a valid `flightEstimates` row, add a **range** line (low–high per adult) and mark totals as a range; otherwise add to `missing` ("Flight: request a quote").
8. **Extras** (ziyarah, guide, mobility support, transfers) always go to `missing` as "Request a quote".
9. Totals: sum priced items. If any `missing` exists or a flight range exists, `isPartial = true` and the label reads "Estimate for priced items only". Per-person total = group total ÷ persons (ceil, PKR).
10. Attach `assumptions[]`, `exclusions[]` (hotel taxes not stated on sheet, flights if missing, meals, transfers outside bus, ziyarah, personal expenses, anything under "request a quote"), `expiresAt = min(now + expiryHours, earliest nightTo among used packs)`, and a hash.

## 7. Required test cases (use FX 75.00 PKR per SAR, markup 0, for tests)
All use Waqar-e-Madina sample data; see seed file.

| # | Scenario | Expected |
|---|---|---|
| T1 | 4 adults, 1 quad room, arrive 8 Feb 2027, Makkah first: 3 nights Qila Ajiyad, 2 nights Waqar Salmiya (Madinah), direct visa, no flight | Makkah 50×4×3 = SAR 600; Madinah 54×4×2 = SAR 432; visa 550×4 = SAR 2,200. Total **SAR 3,232**; per person **SAR 808**; PKR total **242,400**; partial (flight/extras missing) |
| T2 | 2 adults, 1 double room, Makkah only 4 nights from 25 Feb 2027 (Qila Ajiyad), crosses Pack 01→02 | Nights 25–26 at 100 pp (Pack 01), 27–28 at 175 pp (Pack 02): 2×(100×2 + 175×2) = **SAR 1,100** hotel; two line items with different pack names |
| T3 | Arrival 10 Apr 2027 (after Shawal pack) | Hotel lines go to `missing` with "Request a quote"; no hotel total |
| T4 | 2 adults, double room, 3 nights Qila Ajiyad from 15 Mar 2027 (Shawal) | 48×2×3 = **SAR 288**; derived check passes (room 95: 48 = ceil(47.5)) |
| T5 | Hotel is Voco (on booking) | Line is `missing`; total partial; no number invented |
| T6 | 2 adults + 1 infant, indirect visa, any hotel | Visa 675×2 + 460 = **SAR 1,810**; infant hotel charge 0 with an assumption note |
| T7 | Same inputs as T1 but publish a new pack version, then reload the saved calculation | Saved calculation totals unchanged (snapshot) |
| T8 | Money: 66.666… rounding | Per-person derived check uses `ceil`; PKR conversion rounds half up; totals equal sum of rounded lines |
| T9 | Upload exact duplicate PDF | Rejected as duplicate with link to existing |
| T10 | Same pack dates, different issue date | Flagged as conflict warning; cannot auto-publish |

Also add property tests: total never negative; changing FX changes PKR only; identical inputs + versions give identical hash.

## 8. Flight estimates (v1)
Staff enter flight estimates manually in Settings (origin city, JED/MED, low/high PKR per adult, valid-to date, source note). They are shown as ranges with "estimate, not a fare quote". There is no live fare API in v1 and no ticket issuing; tickets are issued by a partner agency outside the system.

## 9. Printed cells, ON BOOKING and staff prices (structural extraction)

The hotel table is read as a table, not as prose. Each row's columns are fixed: DISTANCE (information only), then QUINT, QUAD, TRIPLE, DOUBLE (per-person prices) and ROOM (the whole room).

- **The model copies, the server reads.** For each hotel row the model returns `cells`: every cell's text exactly as printed (blank = null, a label spanning the row in `rowLabel`). `packages/shared/src/cells.ts` decides what that text means (an amount, blank, ROOM BASIS, ON BOOKING / ON REQUEST, or other). When `cells` is present, the stored pricing mode and every stored figure come from it (`ingest-row.ts`); the model's own mode and numbers are kept in `extracted` and only compared.
- **Nothing is calculated, dropped or copied.** A blank cell stays null. A figure is never derived from, replaced by, or removed for equalling another column (a repeated room price under every column of a ROOM BASIS row is kept as printed; pricing of a per-room row uses the ROOM figure only). Distance is never read as a price.
- **ON BOOKING** is the existing `on_request` mode (no second status field). No figure is stored for it, whatever the model returned.
- **Checks** (`source-evidence.ts`, blocking, run in `validatePackage`): `on_request_has_price`, `room_cell_dropped`, `per_person_cell_dropped`, `figure_not_in_source` (a price the sheet does not print in that column, so also a price copied from another row, hotel or pack), `distance_in_price_field`, `mode_conflicts_with_source` (including a silent change of pricing mode), `source_cells_inconsistent`, `source_cells_missing`. Rows read without `cells` (older records, other providers) are not checked this way and behave as before.
- **Staff settle a difference** with `sourceReview` on `PATCH /admin/hotel-rates/:id`: `accepted_source` (checked the original), `keep_on_request`, or `staff_price`. A price for an ON BOOKING row is accepted only as `staff_price` with a reason and `acknowledged: true`; it is recorded on the row (`sourceReview`, who and when), audited (`hotelRate.sourceReview.staff_price`), shown as staff-confirmed rather than extracted, and raises the warning `on_request_price_staff_confirmed` at publish. The original cells and model answer are never changed.
- **Customers.** `GET /public/hotels` returns a per-pack price table (`rates`): the four sharing prices and the room price apart. An ON BOOKING pack has no amounts: the site shows "Price on request" and "Request Price", which opens the existing inquiry form (`source: hotels`) with `priceRequest {hotelId, packageId, nightFrom, nightTo}`. The lead keeps the hotel, pack, supplier and dates it was asked about.

### 9.1 Captions, the ON BOOKING layout, page evidence, DIST and shared lines

- **ROOM BASIS is read from captions, never from identical prices.** `cells.captions` holds the small caption printed under each figure. A row is `flat_per_room` only when a ROOM BASIS label or caption is printed; identical figures alone stay per person (and are blocked by `per_person_not_below_room`). Captions that differ (for example QUINT BED beside ROOM BASIS) keep the row per room and raise the warning `mixed_captions` for staff to confirm. A flat row whose reading kept only the room price is no longer reported as `per_person_cell_dropped`.
- **ON BOOKING layout.** ROOM BASIS printed in the DIST and QUINT cells beside one merged ON BOOKING cell is a normal `on_request` row, with no problem raised. An ON BOOKING row never stores a price; a figure printed in a price column of such a row is still `source_cells_inconsistent`. A `staff_price` only settles the ON BOOKING conflict itself (`mode_conflicts_with_source`, `on_request_has_price`, `source_cells_inconsistent`): it does not settle a distance in a price cell, and the numeric rules still run on the staff price.
- **Page evidence** (`page-evidence.ts`, from the stored `pdf_text` / `ocr_text` of each page). `figure_from_other_page` (blocking) is raised when neither the hotel nor its figures are found on the row's own page but both are found together on another page; the wording is "suspected", not "copied". Staff clear it by checking the original and choosing `accepted_source` (it then becomes the warning `figure_from_other_page_accepted`) or by typing the price. `figure_not_corroborated` (warning) is for a hotel found on its page whose figures were not read beside it (usually poor scan quality). Missing or too-thin page text confirms nothing; the pack shows `page_evidence_unavailable`. Rows whose figures staff typed in, and ON BOOKING rows, are not checked.
- **DIST and descriptors.** `cells.distance` is strictly the printed DIST column; the stored `printed.distanceText` / `distanceMeters` are read from it by the server (one length gives metres; several keep the text only). Small text beside the hotel name goes in `cells.descriptor`. A model distance that disagrees raises the warning `distance_cell_mismatch`. Distance never affects a price.
- **Several hotels on one printed line.** One rate entry is kept; the other names are listed in `sharedWith` and no price is made for them (§9.4).

### 9.2 Price-cell geometry from the page image (`page-layout.ts`)

Text recognition cannot read a bold merged ON BOOKING cell, and the model can copy a price from a look-alike row on another page. The page image does show it, as geometry: priced rows have vertical rules between the price columns; an ON BOOKING row replaces them with one merged cell, so the rules stop.

- After a reading, the server renders each page locally (no model, no network) and gives every table row a verdict: `merged`, `separated` or `ambiguous`. Bands are paired with rows only when the page's band count equals its row count; otherwise nothing is paired and nothing changes.
- `merged` and `ambiguous` rows are stored as price on request with no figure, whatever the model returned. The model's reading stays in `extracted` for staff. A merged row with a returned price blocks (`on_request_has_price`) until staff keep it on request or give a staff price; an ambiguous row blocks (`layout_cell_unclear`) the same way. `separated` changes nothing.
- The check is built for the column layout of the WMT sheets. On a page with another layout it finds no consistent rules and does not run (not checked, never "priced").
- Accepting a reading (`accepted_source`) needs `inspectedOriginal: true` and a reason. An acceptance recorded without that confirmation does not clear `figure_from_other_page`.
- Printed spelling and hotel identity are kept apart (§9.5).

### 9.3 Checking the original row, and tying a decision to it

For a row located on its page image (`extracted.layout` holds the page and the row's band), staff can open the original row:

- `GET /api/v1/admin/hotel-rates/:id/source-inspection` (admin and ops, signed in; `Cache-Control: private, no-store`; there is no public address) draws the stored original again and returns the row crop and the whole page with the row outlined, as PNG data, plus the crop box, the page, the original file's SHA-256 (checked against the hash stored at upload) and the crop's SHA-256 (the hash of the PNG shown). The original file is never changed. Each view is written to the audit history (`hotelRate.sourceInspection.viewed`).
- Every `sourceReview` decision (`accepted_source`, `keep_on_request`, `staff_price`) on such a row must carry a reason and `inspection.cropSha256`. The server draws the crop again and refuses the decision (409 `crop_mismatch`) unless it hashes to the same value, so a decision cannot be applied to another row, page, file or picture. Without the field it is refused (409 `inspection_required`); a service call that cannot reach the original is refused (`inspection_unavailable`).
- The row records `sourceReview.inspection` (document id, document SHA-256, page, crop SHA-256) with the person, time and reason; the audit entry `hotelRate.sourceReview.<resolution>` carries the same fields.
- Rows that were not located (other sheet layouts, older readings) fall back to a reason plus `inspectedOriginal: true`.
- A merged or unclear row that is deleted is remembered on the pack (`withheld`); adding a price for that hotel again needs a staff price with a reason and an acknowledgement. Earlier prices are not carried over such a row.
- The hash depends on the renderer: after a rendering-library upgrade a row picture may hash differently. Old decisions keep the hash they recorded; new decisions use the new one.

### 9.4 Shared price rows and names with a "/" (`shared-names.ts`)

The sheet's text cannot tell one price row shared by two hotels from one hotel whose name has a "/": both are one line with one set of figures. The server therefore splits a joined name (first hotel into `printed.name`, the others into `printed.sharedWith`, the whole text into `printed.sourceText`) only when **all** of these hold:

- every part has a word of three letters or more (a "/" between digits, as in `3/4` or `3 / 4`, belongs to a name);
- every part is an approved hotel of the row's city (name or alias), and they are different hotels; the joined name is not itself one;
- the reading has no other row for any of the other hotels on that page;
- the text of the row's page shows all the names on one line, each with its own words, with figures on that line or the next, and no other name on a priced line of its own.

Otherwise the complete name is kept, nothing is split, and the warning `shared_name_unclear` is raised. The row also stays unlinked, which blocks publishing (`hotel_unconfirmed`) until staff choose a hotel. Linking such a row never saves the joined text as an alias, so the next sheet asks again. A split row raises `shared_price_row`. No second rate or price is ever created.

Known limits:

- With few approved hotels almost no joined row splits. This is intended.
- A list the reader itself returned in `sharedWith` is kept as given (checked only for a priced line of its own, `shared_name_on_own_row`, blocking).
- Splitting happens when the sheet is read. Approving hotels or adding page text later does not re-split; staff handle the row, or the sheet is read again.
- OCR can damage a line so that names, or another hotel's separate line, are not seen. The first keeps the row whole; the second matters only if every part is already approved.
- Staff record what such a name means on the original row (§9.7). That does not edit `sharedWith` or the printed text.

### 9.5 Printed spelling and hotel identity

- `printed.name` is the name as read, `hotelId` the approved hotel, `printed.sourceSpelling` the supplier's spelling. None overwrites another, and no hotel is renamed.
- A different spelling is recorded only when the same one-letter variant is read on at least two pages and the name as read on none (`name_spelling_differs`). Punctuation and spacing alone do not count.
- `name_spelling_unverified`: a variant seen on one page only, or a row whose page has text but not the name. Nothing is recorded.
- No page text at all raises `page_evidence_unavailable`; text missing for some pages raises `page_evidence_partial`.
- Newer page text updates the record when an editable pack is validated. Text that cannot settle it leaves the record as it was. Judging an earlier version for rollback writes nothing.

### 9.6 Acknowledging warnings before publishing

- Publish and rollback (admin and ops only) require `acknowledgedWarnings`, a fingerprint of every current warning's code, row and text. The server judges the pack again first, so a changed warning gives 409 `warnings_changed`; none given gives 409 `warnings_not_acknowledged`.
- The audit entry records the person, time, fingerprint and each accepted warning's code and row.
- There is one acknowledgement for the pack. No reason and no per-warning tick is recorded for warnings (price decisions in §9.3 and name decisions in §9.7 do record a reason).

### 9.7 Staff decisions about a joined or unclear name (`name-decision.service.ts`)

For a row whose name is in question (a "/" list, `sharedWith`, `sourceText`, or left unclear), admin and ops can record, with `POST /api/v1/admin/hotel-rates/:id/name-decision`:

- `shared`: two to six approved hotels of the row's city, confirmation that the original shows the names together and that the price applies to them. One row and one price stay. The row keeps its linked hotel if that is one of them, otherwise it is linked to the first chosen. A hotel with its own row in the pack cannot be chosen.
- `one_hotel`: one approved hotel and confirmation that the whole printed name is that hotel. The row is linked to it.
- `reversed`: withdraws the decision in force and puts the earlier link back.

Every request needs a reason, `expectedRevision`, and `inspection.cropSha256` and `inspection.documentSha256` from the row picture the person opened (§9.3). The server draws the picture again and refuses a mismatch (409 `crop_mismatch`, `document_mismatch`). A row that was not located on its page cannot be decided and stays unresolved.

A decision never changes the printed text or a price, and creates no hotel, alias or row. From a joined name the confirm-hotel action cannot create a hotel (409 `name_decision_required`) and learns no alias; while a decision is in force it cannot relink the row (409 `name_decision_exists`).

Records are append-only (`nameDecisions`): document id and SHA-256, page, crop box and SHA-256, exact printed text, hotels, type, person, time, reason and the earlier record. Each also writes `hotelRate.nameDecision.<type>` to the audit history.

A decision in force answers only the name question: `shared_name_unclear` is dropped, and a shared decision raises `shared_price_row`, still to be acknowledged. It is **stale**, and raises the blocking `name_decision_stale`, when the file, the row's place on the page, the printed text, a chosen hotel or the row's link has changed, or another row is linked to a chosen hotel. Publishing also draws each decided row again and refuses if the picture no longer hashes the same.

Known limits:

- The public calculator prices only the row's linked hotel. The other hotels of a shared row are recorded, not priced.
- Reading the sheet again makes new rows without decisions. A price kept from an earlier pack does not carry the decision either.
- After a rendering-library upgrade, a draft's decisions may need to be made again before publishing.
