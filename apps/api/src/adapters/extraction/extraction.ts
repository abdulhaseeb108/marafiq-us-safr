import type { RateSheetMimeType } from '@marafiq/shared';

export interface ExtractionInput {
  file: Buffer;
  mimeType: RateSheetMimeType;
  fileName: string;
  /** Set on the single retry: what was wrong with the first answer. */
  previousError?: string;
}

/**
 * Reads a rate sheet and returns the parsed JSON the model produced. The
 * caller validates it with Zod; nothing returned here is trusted.
 */
export interface ExtractionAdapter {
  /** Model id, stored on the source document. */
  readonly model: string;
  extract(input: ExtractionInput): Promise<unknown>;
}

/** The model answered, but not with usable JSON. Worth one retry. */
export class ExtractionFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExtractionFormatError';
  }
}

export type ExtractionProviderErrorCode =
  /** 429 / 5xx / network trouble that did not clear within the retry budget. */
  | 'provider_unavailable'
  | 'provider_timeout'
  /** 401 / 403: the key is wrong, revoked or not allowed. Never retried. */
  | 'provider_auth'
  /** 400 / 404 / 413 and similar: the request itself was refused. Never retried. */
  | 'provider_rejected'
  /** The provider declined to answer (safety or content policy). Never retried. */
  | 'provider_blocked'
  /** The file is too big to send to this provider. Never retried. */
  | 'file_too_large';

/**
 * The provider could not be used for this file, for a reason that is not about
 * the shape of its answer. The message is a fixed phrase: it never carries a
 * response body, a URL or a key. `code` is what gets recorded.
 */
export class ExtractionProviderError extends Error {
  constructor(
    readonly code: ExtractionProviderErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ExtractionProviderError';
  }
}

/** docs/03 section 3, extended for files that hold several packs. */
export const EXTRACTION_SYSTEM_PROMPT = `You read Umrah supplier rate sheets (Pakistan travel agencies; Urdu and English) and return structured data. Return ONLY JSON matching the schema provided. Do not add commentary or code fences.

A file may contain several packs, usually one per page, each with its own name and night dates. Return one entry in "packs" for each.

Copy hotel names exactly as printed, letter for letter, including spellings that look wrong (for example MILLENIUM): never correct, complete or normalise a supplier's spelling. Put "OLD NAME" variants into aliasesPrinted. The sheet has a Makkah section and a Madina section: set city from the section the row is in. Return one row per hotel. Only when ONE printed line names two hotels and carries ONE set of prices for both (for example "HOTEL A ... HOTEL B" followed by a single set of figures), return ONE row for the first hotel and list the other name in sharedWith; never copy the prices into a second row. When each hotel has its own line with its own figures (even if the same two names appear together on another page), return a separate row for each, with its own figures, and leave sharedWith empty. Decide this page by page: if the second name starts a new line that carries its own figures, it is a separate hotel with its own row.

The hotel table has these columns, left to right: HOTEL, DISTANCE, then the pricing columns SHARING QUINT LIMITED, QUAD, TRPL, DUBL and ROOM. QUINT, QUAD, TRIPLE and DOUBLE are per-person prices for five-, four-, three- and two-person sharing. ROOM is the price of the whole room. They are five separate cells: never calculate one from another, never replace one with another, never fill a blank cell from a neighbour, another row, another hotel or another pack.

First copy each row's cells into "cells", character for character, exactly as printed (for example "125", "777-SR", "ROOM BASIS", "ON BOOKING"). Put ONLY what the DISTANCE column prints in cells.distance: a distance such as "250 m" or "120" is never a price. Small text printed beside the hotel name (street, side, star rating, shuttle) is not the distance: put it in cells.descriptor. Put each figure or label in the cell of the column it sits under: quint, quad, triple, double, room. Never count figures from the left, and never shift a figure into a neighbouring column because another cell is empty. A blank cell is null. A label that spans the row (ROOM BASIS, ON BOOKING, ON REQUEST, PRICE ON REQUEST) goes in cells.rowLabel; a label printed inside a cell stays in that cell. Many rows print a small caption under each figure ("ROOM BASIS", "QUINT BED"): copy each into cells.captions under its column, null when none. A flat price per room is shown only by a ROOM BASIS label or caption: identical figures alone do not make a row flat_per_room. The DIST column holds only a distance or a service note (for example "STAR 300-M" or "SHUTTLE SERVICE"); a ROOM BASIS label in the QUINT cell belongs in cells.quint, never in cells.distance, and the first figure after it is QUAD, not QUINT. A row is ON BOOKING when ONE merged cell reading ON BOOKING, ON REQUEST or PRICE ON REQUEST covers its price columns instead of a separate cell under each column. Such a row often also prints ROOM BASIS in the DIST and QUINT cells, but not always: its DIST cell can hold ordinary service text (for example "4-STAR SHUTTLE SERVICE") and it is still ON BOOKING. Do not decide from the DIST or QUINT cell and do not assume a layout: read the price columns of the row in front of you. If one merged cell spans them, copy its text into cells.rowLabel, leave every price cell null and mark the row on_request. A priced row has its own cell under each column. A row that looks like a priced row of the same hotel on another page is not evidence that this row is priced. If you cannot tell whether the price cells are separate or one merged cell, or a cell is unreadable, leave those cells null and lower the row's confidence: never fill a cell from memory, from another page or from another pack. Check every figure against its column header on every row; never shift figures left or right. Each page is its own price list: read every row's cells from that page only. A hotel's price on another page, or in another pack, is never a reason to fill a cell. If this page prints ON BOOKING for a hotel, the row is on_request even when the same hotel has prices on the other pages.

Then fill the remaining fields from what you copied: quint, quad, triple, double and room are the numbers printed in those cells (null if the cell is blank or holds a label), and pricingMode is:
- "derived_per_person": a normal row of per-person prices (with or without a ROOM figure).
- "flat_per_room": the row is sold by the room: it is marked ROOM BASIS. Keep every figure in the cell that prints it, including a figure repeated under several columns, and explain in flatNote.
- "on_request": the row says ON BOOKING, ON REQUEST or PRICE ON REQUEST. A price is never given for it: quint, quad, triple, double and room are all null, even if you remember a price for this hotel from another row, pack or sheet.

Read the visa block in the header: the direct-flight rate, the indirect-flight rate for 1, 2, 3 and 4 pax, and the infant rate. Read dates from the header ("NIGHTS FROM ... > ...") and the effective and issue dates in the header and footer, as YYYY-MM-DD.

Ignore the terms and conditions paragraph. If any value is unclear, return null and lower that row's confidence; never invent or guess a value. The sheet may be a photo or scan; read carefully.`;

export const EXTRACTION_SCHEMA_TEXT = `Return this JSON shape. Amounts are whole SAR numbers as printed.

{
  "packs": [
    {
      "supplierName": "string|null",
      "packName": "string",
      "seasonLabel": "string|null",
      "nightFrom": "YYYY-MM-DD|null",
      "nightTo": "YYYY-MM-DD|null",
      "effectiveFrom": "YYYY-MM-DD|null",
      "issueDate": "YYYY-MM-DD|null",
      "currency": "SAR",
      "visa": {
        "directPerPerson": 0,
        "indirectByGroupSize": { "1": 0, "2": 0, "3": 0, "4": 0 },
        "infant": 0,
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
          "cells": {
            "distance": "string|null (the DISTANCE cell as printed)",
            "quint": "string|null (as printed)",
            "quad": "string|null (as printed)",
            "triple": "string|null (as printed)",
            "double": "string|null (as printed)",
            "room": "string|null (as printed)",
            "rowLabel": "string|null (ROOM BASIS / ON BOOKING / ON REQUEST spanning the row)",
            "captions": { "quint": "string|null", "quad": "string|null", "triple": "string|null", "double": "string|null", "room": "string|null" },
            "descriptor": "string|null (small text beside the hotel name)"
          },
          "sharedWith": ["other hotel names printed on the same line at the same rate"],
          "pricingMode": "derived_per_person|flat_per_room|on_request",
          "room": "number|null",
          "perPerson": { "quint": "number|null", "quad": "number|null", "triple": "number|null", "double": "number|null" },
          "flatNote": "string|null",
          "page": 1,
          "row": 1,
          "confidence": 0.0
        }
      ],
      "warnings": ["string"]
    }
  ]
}`;

/** Models sometimes wrap JSON in a code fence or a sentence; take the object. */
export function parseModelJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new ExtractionFormatError('The answer contained no JSON object');
  }
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new ExtractionFormatError('The answer was not valid JSON');
  }
}
