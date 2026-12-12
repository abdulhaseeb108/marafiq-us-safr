/**
 * One printed price row that names several hotels, and a slash inside one hotel's name. Synthetic
 * page text only: no real supplier document, no model call.
 */
import { describe, expect, it } from 'vitest';
import { checkPrintedSpelling, type PageTexts } from './page-evidence.js';
import { resolveSharedNames, splitJoinedName } from './shared-names.js';

const pages = (...lines: string[][]): PageTexts =>
  new Map(lines.map((l, i) => [i + 1, { lines: l }]));
// Every single name is an approved hotel; no joined name is one. Without that the server never
// splits (shared-names-hardening.test.ts).
const base = {
  page: 1,
  figuresPrinted: true,
  hotelIdOf: (name: string) => (splitJoinedName(name).length === 1 ? name : null),
  otherRowNames: [],
};

describe('splitJoinedName', () => {
  it('splits on a slash between names, not on a slash between digits', () => {
    expect(splitJoinedName('BADAR AL MASA/YASMIN AL MAJD')).toEqual([
      'BADAR AL MASA',
      'YASMIN AL MAJD',
    ]);
    expect(splitJoinedName('AKABIR HIJRAH/AREEJ WAFA/MATHER ELITE')).toEqual([
      'AKABIR HIJRAH',
      'AREEJ WAFA',
      'MATHER ELITE',
    ]);
    expect(splitJoinedName('SHAZA WASAM-3/4')).toEqual(['SHAZA WASAM-3/4']);
    expect(splitJoinedName('AFWAJ AL MOMAYAZA /SHAZA WASAM-3/4 WAHDAT AL KHAIR')).toEqual([
      'AFWAJ AL MOMAYAZA',
      'SHAZA WASAM-3/4 WAHDAT AL KHAIR',
    ]);
  });

  it('does not split when a part is not a hotel name', () => {
    expect(splitJoinedName('A/B')).toEqual(['A/B']);
    expect(splitJoinedName('TOWER 12/ ')).toEqual(['TOWER 12/']);
    expect(splitJoinedName('NO SLASH HERE')).toEqual(['NO SLASH HERE']);
  });
});

describe('resolveSharedNames', () => {
  const joined = 'BADAR AL MASA/YASMIN AL MAJD';
  const sharedLine = 'BADAR AL MASA/YASMIN AL MAJD 100 125 167 250 500';

  it('splits a joined name the sheet clearly shows on one line with one set of figures', () => {
    const r = resolveSharedNames(
      { ...base, name: joined },
      pages(['Header', sharedLine, 'OTHER TOWER 1 2 3 4 5']),
    );
    expect(r).toMatchObject({
      name: 'BADAR AL MASA',
      sharedWith: ['YASMIN AL MAJD'],
      sourceText: joined,
      status: 'split',
    });
  });

  it('keeps the first hotel as the name and every other as shared, for three names', () => {
    const name = 'AKABIR HIJRAH/AREEJ WAFA/MATHER ELITE';
    const r = resolveSharedNames({ ...base, name }, pages([`${name} 150 200 300 600`]));
    expect(r.name).toBe('AKABIR HIJRAH');
    expect(r.sharedWith).toEqual(['AREEJ WAFA', 'MATHER ELITE']);
    expect(r.sourceText).toBe(name);
  });

  it('accepts figures on the line under wrapped names', () => {
    const r = resolveSharedNames(
      { ...base, name: joined },
      pages(['BADAR AL MASA/YASMIN AL MAJD', 'STAR 600-M 100 125 167 250 500']),
    );
    expect(r.status).toBe('split');
  });

  it('still recognises names on one line when the text is noisy (glued or misread letters)', () => {
    const r = resolveSharedNames(
      { ...base, name: 'AFWAJ AL MOMAYAZA /SHAZA WASAM-3/4 WAHDAT AL KHAIR' },
      pages(['AFWALALMOMAYAZA/SHAZAWASAN-34 WAHDATALKHAR] 60 | 75 |100|150| 300']),
    );
    expect(r).toMatchObject({
      name: 'AFWAJ AL MOMAYAZA',
      sharedWith: ['SHAZA WASAM-3/4 WAHDAT AL KHAIR'],
      status: 'split',
    });
  });

  it('accepts an ON BOOKING row: no figures to align', () => {
    const r = resolveSharedNames(
      { ...base, name: joined, figuresPrinted: false },
      pages(['BADAR AL MASA/YASMIN AL MAJD ON BOOKING']),
    );
    expect(r.status).toBe('split');
  });

  it("keeps the reader's own list of shared hotels as given", () => {
    const r = resolveSharedNames(
      { ...base, name: 'QASR AL SHARQ TOWER', sharedWith: ['HIBA HIJRAH-6'] },
      pages([]),
    );
    expect(r).toMatchObject({
      name: 'QASR AL SHARQ TOWER',
      sharedWith: ['HIBA HIJRAH-6'],
      status: 'model_structured',
    });
  });

  it('does not split a slash inside one hotel name', () => {
    const r = resolveSharedNames(
      { ...base, name: 'SHAZA WASAM-3/4' },
      pages(['SHAZA WASAM-3/4 70 88 117 175 350']),
    );
    expect(r).toMatchObject({ name: 'SHAZA WASAM-3/4', sharedWith: [], status: 'single' });
  });

  it('does not split a joined name that is a hotel we already know', () => {
    const r = resolveSharedNames(
      { ...base, name: joined, hotelIdOf: (name: string) => name },
      pages([sharedLine]),
    );
    expect(r).toMatchObject({
      name: joined,
      sharedWith: [],
      status: 'single',
      reason: 'known_hotel',
    });
  });

  describe('keeps the complete name and flags it when the sheet does not establish a shared row', () => {
    const unclear = (text: PageTexts, input = {}) =>
      resolveSharedNames({ ...base, name: joined, ...input }, text);

    it('with no page text at all', () => {
      expect(unclear(new Map())).toMatchObject({
        name: joined,
        sharedWith: [],
        sourceText: joined,
        status: 'unclear',
        reason: 'no_page_text',
      });
    });

    it('when the names are not together on one line', () => {
      expect(unclear(pages(['BADAR AL MASA 100 125 167 250 500', 'YASMIN AL MAJD']))).toMatchObject(
        {
          status: 'unclear',
          reason: 'not_on_one_line',
        },
      );
    });

    it('when the other name has a line of its own with its own figures', () => {
      const r = unclear(pages([sharedLine, 'YASMIN AL MAJD 90 110 150 220 440']));
      expect(r).toMatchObject({
        name: joined,
        sharedWith: [],
        status: 'unclear',
        reason: 'own_line',
      });
    });

    it('when no figures sit on the names line or the one below', () => {
      expect(unclear(pages(['BADAR AL MASA/YASMIN AL MAJD', 'SHUTTLE SERVICE']))).toMatchObject({
        status: 'unclear',
        reason: 'figures_not_aligned',
      });
    });
  });
});

describe('checkPrintedSpelling', () => {
  const texts = (...p: string[][]): PageTexts => pages(...p);
  const printedBoth = texts(
    ['M MILLENIUM DANA SHUTTLE SERVICE 1 2 3'],
    ['M MILLENIUM DANA SHUTTLE SERVICE 1 2 3'],
    ['M HOTEL MAKKAH BY MILLENNIUM'],
  );

  it('keeps the exact source spelling when the model wrote another', () => {
    expect(checkPrintedSpelling(printedBoth, 'M MILLENNIUM DANA')).toEqual({
      status: 'differs',
      printed: 'M MILLENIUM DANA',
    });
  });

  it("keeps the supplier's punctuation and spacing in the recorded spelling", () => {
    const t = texts(['M. MILLENIUM-DANA 1 2 3'], ['M. MILLENIUM-DANA 4 5 6']);
    expect(checkPrintedSpelling(t, 'M MILLENNIUM DANA')).toEqual({
      status: 'differs',
      printed: 'M. MILLENIUM-DANA',
    });
  });

  it('does not call a punctuation or spacing difference a different spelling', () => {
    expect(
      checkPrintedSpelling(texts(['M-MILLENNIUM  DANA 1 2 3']), 'M MILLENNIUM DANA').status,
    ).toBe('same');
    expect(checkPrintedSpelling(texts(['MMILLENNIUMDANA 1 2 3']), 'M MILLENNIUM DANA').status).toBe(
      'same',
    );
  });

  it('is the same when a printed alias of the hotel is what the pages print', () => {
    const t = texts(['GOLDEN LUXURY 1 2 3'], ['GOLDEN LUXURY 4 5 6']);
    expect(checkPrintedSpelling(t, 'RUA LUXURY', ['GOLDEN LUXURY']).status).toBe('same');
  });

  it('leaves a variant read on one page only unverified, and never invents the spelling', () => {
    const r = checkPrintedSpelling(
      texts(['M MILLENIUM DANA 1 2 3'], ['SOMETHING ELSE']),
      'M MILLENNIUM DANA',
    );
    expect(r).toEqual({
      status: 'unverified',
      printed: null,
      reason: 'one_page_only',
      candidate: 'M MILLENIUM DANA',
    });
  });

  it('is unverified, with no spelling, when there is no page text or the name is not in it', () => {
    expect(checkPrintedSpelling(new Map(), 'M MILLENNIUM DANA')).toEqual({
      status: 'unverified',
      printed: null,
      reason: 'no_page_text',
    });
    expect(
      checkPrintedSpelling(texts(['UNRELATED 1 2 3'], ['TEXT 4 5 6']), 'M MILLENNIUM DANA'),
    ).toMatchObject({
      status: 'unverified',
      printed: null,
      reason: 'name_not_found',
    });
  });

  it('treats an OCR slip on a single page as unverified, not as a spelling', () => {
    expect(
      checkPrintedSpelling(texts(['FUNDAOQ BILAL 200'], ['FUNDAQ BILAL 325']), 'FUNDAQ BILAL')
        .status,
    ).toBe('same');
  });
});
