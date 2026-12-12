/**
 * The answer shape given to OpenAI as a strict JSON Schema. It guides the model;
 * ExtractionResultSchema (packages/shared) stays the authority that accepts or
 * refuses the answer.
 *
 * Written by hand because strict mode requires every property to be listed as
 * required and has no optional or default values, which the Zod schema uses.
 * `null` is allowed exactly where Zod allows it, so "not on the sheet" can be
 * said and a missing value is never filled in. openai-schema.test.ts keeps the
 * two in step.
 */
export interface JsonSchema {
  type?: string | string[];
  enum?: string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: false;
  items?: JsonSchema;
}

const text: JsonSchema = { type: 'string' };
const textOrNull: JsonSchema = { type: ['string', 'null'] };
const dateOrNull: JsonSchema = { type: ['string', 'null'], description: 'YYYY-MM-DD' };
const numberOrNull: JsonSchema = { type: ['number', 'null'] };
const integer: JsonSchema = { type: 'integer' };
const listOfText: JsonSchema = { type: 'array', items: text };

function object(properties: Record<string, JsonSchema>): JsonSchema {
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

/** Each cell exactly as printed; null for a blank cell. See packages/shared cells.ts. */
const printedCells = object({
  distance: textOrNull,
  quint: textOrNull,
  quad: textOrNull,
  triple: textOrNull,
  double: textOrNull,
  room: textOrNull,
  rowLabel: textOrNull,
  captions: object({
    quint: textOrNull,
    quad: textOrNull,
    triple: textOrNull,
    double: textOrNull,
    room: textOrNull,
  }),
  descriptor: textOrNull,
});

const hotel = object({
  city: { type: 'string', enum: ['makkah', 'madinah'] },
  name: text,
  aliasesPrinted: listOfText,
  distanceText: textOrNull,
  distanceMeters: numberOrNull,
  transportText: textOrNull,
  cells: printedCells,
  sharedWith: listOfText,
  pricingMode: { type: 'string', enum: ['derived_per_person', 'flat_per_room', 'on_request'] },
  room: numberOrNull,
  perPerson: object({
    quint: numberOrNull,
    quad: numberOrNull,
    triple: numberOrNull,
    double: numberOrNull,
  }),
  flatNote: textOrNull,
  page: integer,
  row: integer,
  confidence: { type: 'number', description: 'From 0 to 1' },
});

const pack = object({
  supplierName: textOrNull,
  packName: text,
  seasonLabel: textOrNull,
  nightFrom: dateOrNull,
  nightTo: dateOrNull,
  effectiveFrom: dateOrNull,
  issueDate: dateOrNull,
  currency: text,
  visa: object({
    directPerPerson: numberOrNull,
    indirectByGroupSize: object({
      '1': numberOrNull,
      '2': numberOrNull,
      '3': numberOrNull,
      '4': numberOrNull,
    }),
    infant: numberOrNull,
    notes: textOrNull,
  }),
  hotels: { type: 'array', items: hotel },
  warnings: listOfText,
});

export const OPENAI_EXTRACTION_SCHEMA = object({ packs: { type: 'array', items: pack } });
