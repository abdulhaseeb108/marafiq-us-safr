/**
 * The extraction prompt is one shared text, used by Claude and Gemini. A live
 * Gemini run once shifted a room-basis hotel's figures one column to the left
 * ("read the five numbers left to right" is ambiguous when a cell holds a label
 * instead of a price). These tests pin the wording that prevents it. They cannot
 * prove a model obeys it: the occupancy warning remains a safety net.
 */
import { describe, expect, it } from 'vitest';
import { EXTRACTION_SCHEMA_TEXT, EXTRACTION_SYSTEM_PROMPT } from './extraction.js';

const prompt = EXTRACTION_SYSTEM_PROMPT;

describe('extraction prompt: column anchoring', () => {
  it('names the real column headers, in order, and ties each field to a header', () => {
    expect(prompt).toContain('SHARING QUINT LIMITED, QUAD, TRPL, DUBL, ROOM');
    expect(prompt).toMatch(/whose header it sits under: quint, quad, triple, double, room/);
  });

  it('no longer tells the model to count figures from the left', () => {
    expect(prompt).not.toMatch(/read the five numbers left to right/i);
    expect(prompt).toMatch(/Never count figures from the left/);
  });

  it('forbids shifting a figure because another cell has no price', () => {
    expect(prompt).toMatch(
      /never shift a figure into a neighbouring column because another cell holds no price/i,
    );
  });

  it('says a label such as ROOM BASIS is an empty cell, and quint is then null', () => {
    expect(prompt).toMatch(
      /A cell that shows a label such as ROOM BASIS instead of a price is empty: return null/,
    );
    expect(prompt).toMatch(/the QUINT cell says ROOM BASIS, so quint is null/);
  });

  it('keeps the remaining figures in QUAD, TRPL and DUBL and the ROOM figure only in room', () => {
    expect(prompt).toMatch(/figures under QUAD, TRPL and DUBL stay in quad, triple and double/);
    expect(prompt).toMatch(/figure under ROOM goes in room only, never in double/);
    expect(prompt).toMatch(/keep any other printed figures in their own columns of perPerson/);
  });

  it('still covers the other row types and the rules that were already there', () => {
    expect(prompt).toMatch(/"derived_per_person": a normal row of five numbers/);
    expect(prompt).toMatch(/identical number such as "777-SR" under every column/);
    expect(prompt).toMatch(/"on_request": the row says "ON BOOKING"/);
    expect(prompt).toMatch(/never invent or guess a value/);
  });

  it('the schema the model must return still has all four occupancy fields', () => {
    for (const field of ['"quint"', '"quad"', '"triple"', '"double"']) {
      expect(EXTRACTION_SCHEMA_TEXT).toContain(field);
    }
  });
});
