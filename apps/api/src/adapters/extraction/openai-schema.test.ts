/**
 * The JSON Schema given to OpenAI must describe the same answer that Zod accepts:
 * the same fields, and `null` in exactly the same places.
 */
import {
  ExtractedHotelRowSchema,
  ExtractedPackSchema,
  ExtractionResultSchema,
} from '@marafiq/shared';
import { describe, expect, it } from 'vitest';
import { OPENAI_EXTRACTION_SCHEMA, type JsonSchema } from './openai-schema.js';

const typesOf = (schema: JsonSchema): string[] => [schema.type ?? []].flat();

/** An answer with every field filled, built from the JSON Schema. */
function filled(schema: JsonSchema): unknown {
  if (schema.enum) return schema.enum[0];
  const [type] = typesOf(schema);
  if (type === 'object') {
    return Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([key, child]) => [key, filled(child)]),
    );
  }
  if (type === 'array') return [filled(schema.items as JsonSchema)];
  if (type === 'string') return schema.description === 'YYYY-MM-DD' ? '2031-02-06' : 'Invented';
  return 1;
}

type Path = (string | number)[];

/** Every place in the answer, with the schema that describes it. */
function places(schema: JsonSchema, path: Path = []): { path: Path; schema: JsonSchema }[] {
  const here = path.length ? [{ path, schema }] : [];
  if (schema.items) return [...here, ...places(schema.items, [...path, 0])];
  return [
    ...here,
    ...Object.entries(schema.properties ?? {}).flatMap(([key, child]) =>
      places(child, [...path, key]),
    ),
  ];
}

describe('the OpenAI answer schema', () => {
  const all = [{ path: [] as Path, schema: OPENAI_EXTRACTION_SCHEMA }].concat(
    places(OPENAI_EXTRACTION_SCHEMA),
  );

  it('follows the strict-mode rules: every property required, no extras', () => {
    const objects = all.filter(({ schema }) => typesOf(schema).includes('object'));
    expect(objects.length).toBeGreaterThan(4);
    for (const { schema } of objects) {
      expect(schema.required).toEqual(Object.keys(schema.properties ?? {}));
      expect(schema.additionalProperties).toBe(false);
    }
    expect(OPENAI_EXTRACTION_SCHEMA.type).toBe('object');
  });

  it('lists the same fields as the Zod schema', () => {
    const pack = OPENAI_EXTRACTION_SCHEMA.properties!.packs!.items!;
    const hotel = pack.properties!.hotels!.items!;
    expect(Object.keys(pack.properties!)).toEqual(Object.keys(ExtractedPackSchema.shape));
    expect(Object.keys(hotel.properties!)).toEqual(Object.keys(ExtractedHotelRowSchema.shape));
    expect(Object.keys(pack.properties!.visa!.properties!)).toEqual(
      Object.keys(ExtractedPackSchema.shape.visa.shape),
    );
  });

  it('produces an answer Zod accepts and keeps whole', () => {
    const sample = filled(OPENAI_EXTRACTION_SCHEMA);
    expect(ExtractionResultSchema.parse(sample)).toEqual(sample);
  });

  it.each(places(OPENAI_EXTRACTION_SCHEMA).map((p) => [p.path.join('.'), p] as const))(
    'allows null at %s exactly when Zod does',
    (_name, { path, schema }) => {
      const sample = filled(OPENAI_EXTRACTION_SCHEMA);
      let parent = sample as Record<string | number, unknown>;
      for (const step of path.slice(0, -1)) {
        parent = parent[step] as Record<string | number, unknown>;
      }
      parent[path[path.length - 1] as string] = null;
      expect(ExtractionResultSchema.safeParse(sample).success).toBe(
        typesOf(schema).includes('null'),
      );
    },
  );
});
