/**
 * The extraction prompt is one shared text, used by every provider. A live
 * model run once shifted a room-basis hotel's figures one column to the left
 * ("read the five numbers left to right" is ambiguous when a cell holds a label
 * instead of a price). These tests pin the wording that prevents it. They cannot
 * prove a model obeys it: the occupancy warning remains a safety net.
 */
import { describe, expect, it } from 'vitest';
import { EXTRACTION_SCHEMA_TEXT, EXTRACTION_SYSTEM_PROMPT } from './extraction.js';

const prompt = EXTRACTION_SYSTEM_PROMPT;

describe('extraction prompt: column anchoring', () => {
  it('names the real column headers, in order, and ties each field to a header', () => {
    expect(prompt).toContain('SHARING QUINT LIMITED, QUAD, TRPL, DUBL and ROOM');
    expect(prompt).toMatch(/cell of the column it sits under: quint, quad, triple, double, room/);
  });

  it('says what each column is: four per-person prices and one whole-room price', () => {
    expect(prompt).toMatch(/per-person prices for five-, four-, three- and two-person sharing/);
    expect(prompt).toMatch(/ROOM is the price of the whole room/);
  });

  it('no longer tells the model to count figures from the left', () => {
    expect(prompt).not.toMatch(/read the five numbers left to right/i);
    expect(prompt).toMatch(/Never count figures from the left/);
  });

  it('forbids shifting a figure because another cell is empty', () => {
    expect(prompt).toMatch(
      /never shift a figure into a neighbouring column because another cell is empty/i,
    );
  });

  it('forbids calculating, replacing or copying prices between cells, rows and packs', () => {
    expect(prompt).toMatch(/never calculate one from another, never replace one with another/);
    expect(prompt).toMatch(/never fill a blank cell from a neighbour, another row, another hotel/);
  });

  it('asks for captions, the name descriptor and shared-row hotels', () => {
    expect(prompt).toMatch(/cells\.captions/);
    expect(prompt).toMatch(/identical figures alone do not make a row flat_per_room/);
    expect(prompt).toMatch(/cells\.descriptor/);
    expect(prompt).toMatch(/ONE row for the first hotel and list the other name in sharedWith/);
    expect(prompt).toMatch(/mark the row on_request/);
    expect(prompt).toMatch(/never in cells\.distance/);
    expect(prompt).toMatch(/each hotel has its own line with its own figures/);
    expect(EXTRACTION_SCHEMA_TEXT).toMatch(/"captions"/);
    expect(EXTRACTION_SCHEMA_TEXT).toMatch(/"sharedWith"/);
  });

  it('keeps the distance out of every price field', () => {
    expect(prompt).toMatch(/ONLY what the DISTANCE column prints in cells\.distance/);
    expect(prompt).toMatch(/a distance such as "250 m" or "120" is never a price/);
  });

  it('copies cells verbatim first, then fills the fields from what was copied', () => {
    expect(prompt).toMatch(/copy each row's cells into "cells", character for character/);
    expect(prompt).toMatch(/A blank cell is null/);
    expect(prompt).toMatch(
      /quint, quad, triple, double and room are the numbers printed in those cells/,
    );
  });

  it('keeps every printed figure of a ROOM BASIS row in the cell that prints it', () => {
    expect(prompt).toMatch(/marked ROOM BASIS\. Keep every figure in the cell that prints it/);
  });

  it('gives no price for an ON BOOKING row, even a remembered one', () => {
    expect(prompt).toMatch(/"on_request": the row says ON BOOKING, ON REQUEST or PRICE ON REQUEST/);
    expect(prompt).toMatch(/all null, even if you remember a price for this hotel/);
  });

  it('still covers the other rules that were already there', () => {
    expect(prompt).toMatch(/"derived_per_person": a normal row of per-person prices/);
    expect(prompt).toMatch(/never invent or guess a value/);
  });

  it('the schema the model must return asks for the printed cells', () => {
    for (const field of ['"cells"', '"rowLabel"', '"distance"']) {
      expect(EXTRACTION_SCHEMA_TEXT).toContain(field);
    }
  });

  it('the schema the model must return still has all four occupancy fields', () => {
    for (const field of ['"quint"', '"quad"', '"triple"', '"double"']) {
      expect(EXTRACTION_SCHEMA_TEXT).toContain(field);
    }
  });
});

describe('extraction prompt: merged ON BOOKING cells and source spelling', () => {
  it('no longer claims every ON BOOKING row prints ROOM BASIS in DIST and QUINT', () => {
    expect(prompt).not.toMatch(/Only an ON BOOKING row prints ROOM BASIS in both/);
    expect(prompt).toMatch(/but not always: its DIST cell can hold ordinary service text/);
    expect(prompt).toMatch(/4-STAR SHUTTLE SERVICE/);
  });

  it('decides ON BOOKING from the merged cell over the price columns, not from DIST or QUINT', () => {
    expect(prompt).toMatch(
      /ONE merged cell reading ON BOOKING, ON REQUEST or PRICE ON REQUEST covers its price columns/,
    );
    expect(prompt).toMatch(/Do not decide from the DIST or QUINT cell and do not assume a layout/);
    expect(prompt).toMatch(
      /copy its text into cells\.rowLabel, leave every price cell null and mark the row on_request/,
    );
  });

  it('forbids copying prices from another page or pack, and treats unclear cells as unknown', () => {
    expect(prompt).toMatch(/not evidence that this row is priced/);
    expect(prompt).toMatch(/never fill a cell from memory, from another page or from another pack/);
    expect(prompt).toMatch(/leave those cells null and lower the row's confidence/);
    expect(prompt).toMatch(/never invent or guess a value/);
  });

  it('keeps every figure under its printed column heading', () => {
    expect(prompt).toMatch(/Never count figures from the left/);
    expect(prompt).toMatch(/cell of the column it sits under/);
  });

  it("keeps the supplier's spelling, even where it looks wrong", () => {
    expect(prompt).toMatch(
      /letter for letter, including spellings that look wrong \(for example MILLENIUM\)/,
    );
    expect(prompt).toMatch(/never correct, complete or normalise a supplier's spelling/);
  });
});
