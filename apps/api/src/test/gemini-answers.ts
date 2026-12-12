/**
 * Synthetic extraction answers (see fixtures/gemini-answers/README.md), the invented hotels
 * they name, and stand-in PDF files. For data-quality regression tests. Nothing here comes
 * from a real supplier.
 */
import { readFileSync } from 'node:fs';
import { fakePdf } from './helpers.js';

export const SHEET_FILE_NAMES = {
  file1: 'SYNTHETIC SHEET ONE.pdf',
  file2: 'SYNTHETIC SHEET TWO.pdf',
} as const;

export type SavedAnswerName = 'file1-live' | 'file1-earlier' | 'file2-live' | 'file2-earlier';

const ANSWER_FILES: Record<SavedAnswerName, string> = {
  'file1-live': 'file1-live-adapter-run.json',
  'file1-earlier': 'file1-earlier-run.json',
  'file2-live': 'file2-live-adapter-run.json',
  'file2-earlier': 'file2-earlier-run.json',
};

export interface SavedRow {
  city: 'makkah' | 'madinah';
  name: string;
  aliasesPrinted: string[];
  pricingMode: 'derived_per_person' | 'flat_per_room' | 'on_request';
  room: number | null;
  perPerson: Record<'quint' | 'quad' | 'triple' | 'double', number | null>;
  page: number;
  row: number;
}
export interface SavedAnswer {
  packs: { packName: string; hotels: SavedRow[] }[];
}

/** A fresh copy each time, so a test may change it. */
export function loadSavedAnswer(name: SavedAnswerName): SavedAnswer {
  const url = new URL(`./fixtures/gemini-answers/${ANSWER_FILES[name]}`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as SavedAnswer;
}

/** The sheet each saved answer is an answer to. */
export const SHEET_OF_ANSWER: Record<SavedAnswerName, keyof typeof SHEET_FILE_NAMES> = {
  'file1-live': 'file1',
  'file1-earlier': 'file1',
  'file2-live': 'file2',
  'file2-earlier': 'file2',
};

/** A small stand-in with a PDF signature. */
export function sheetBytes(sheet: keyof typeof SHEET_FILE_NAMES): Buffer {
  return fakePdf(SHEET_FILE_NAMES[sheet]);
}

/** A stand-in the size of a scanned sheet (over 1 MB), to carry a large upload end to end. */
export function largeSheetBytes(sheet: keyof typeof SHEET_FILE_NAMES): Buffer {
  const filler = `% ${'synthetic filler '.repeat(8)}\n`;
  return Buffer.from(
    `%PDF-1.4\n% ${SHEET_FILE_NAMES[sheet]}\n${filler.repeat(12_000)}%%EOF\n`,
    'utf8',
  );
}

/**
 * The room-basis row as the invented sheet "prints" it, in all three packs. The QUINT cell is a
 * label: there is no quint price.
 */
export const SHEET_ROOM_BASIS_ROW = [
  { pack: 'Pack A', room: 740, quad: 185, triple: 247, double: 370 },
  { pack: 'Pack B', room: 1130, quad: 283, triple: 377, double: 565 },
  { pack: 'Pack C', room: 455, quad: 114, triple: 152, double: 228 },
] as const;

type City = 'makkah' | 'madinah';

/**
 * The invented hotel list. What matters is how the names relate: combined lines ("A/B"), a
 * line with an old name as an alias, and a near namesake of one fragment.
 */
export const SYNTHETIC_HOTELS: readonly { city: City; name: string; aliases?: string[] }[] = [
  { city: 'makkah', name: 'Juniper Specimen House' },
  { city: 'makkah', name: 'Slate Demo Tower' },
  { city: 'makkah', name: 'Quartz Trial Residence' },
  {
    city: 'makkah',
    name: 'Willow Sample House /Birch Annex-3/4 Poplar Mock Villa',
    aliases: ['Larch Mockup Corner'],
  },
  { city: 'makkah', name: 'Birch Old Annex-2' },
  { city: 'makkah', name: 'Coral Example Gate' },
  { city: 'makkah', name: 'Cedar Test Lodge/Maple Demo Court' },
  { city: 'makkah', name: 'Granite Pilot Inn/Amber Trial Stay/Cobalt Draft Suites' },
  { city: 'makkah', name: 'Pine Fixture Tower' },
  { city: 'makkah', name: 'Fern Placeholder Hotel' },
  { city: 'makkah', name: 'Onyx Pretend Palace' },
  { city: 'makkah', name: 'Topaz Dummy Resort' },
  { city: 'makkah', name: 'Zinc Pretend Arcade' },
  { city: 'madinah', name: 'Olive Specimen/Hazel Rehearsal' },
  { city: 'madinah', name: 'Ivory Mockup Plaza' },
  { city: 'madinah', name: 'Linen Sample Manor' },
  { city: 'madinah', name: 'Basalt Test Pavilion' },
  { city: 'madinah', name: 'Pearl Example Lodge' },
  { city: 'madinah', name: 'Indigo Demo Heights' },
  { city: 'madinah', name: 'Saffron Trial Garden' },
  { city: 'madinah', name: 'Marble Pilot Regency', aliases: ['Silk Orchard Keep'] },
  {
    city: 'madinah',
    name: 'Lotus Example Rest/Clover Mock Inn',
    aliases: ['Tulip Draft Quarter'],
  },
];

/** Creates the invented hotels through the same service the application uses. */
export async function seedSyntheticHotels(): Promise<void> {
  const { createHotel } = await import('../modules/hotels/hotels.service.js');
  for (const hotel of SYNTHETIC_HOTELS) {
    await createHotel(
      {
        city: hotel.city,
        canonicalName: hotel.name,
        aliases: hotel.aliases ?? [],
        distanceMeters: null,
        distanceNote: '',
        transport: 'unknown',
        starRating: null,
      },
      { role: 'system' },
    );
  }
}
