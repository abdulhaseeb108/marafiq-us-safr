import { normalizeName } from '../../lib/names.js';
import { SUGGESTION_THRESHOLD, nameSimilarity } from './matching.js';

/**
 * How strongly a printed name points at a hotel, used when staff link a row to
 * a hotel by hand. Linking teaches the system the printed spelling, so the next
 * sheet with that spelling links by itself. A wrong link therefore does not
 * stay wrong once: it poisons later sheets. This says when a link looks wrong.
 *
 *  - exact:   the same name once case and spacing are ignored;
 *  - part:    the printed name is a run of whole words inside one of the hotel's
 *             names, or the other way round. Sheets print combined lines such as
 *             "CEDAR TEST LODGE/MAPLE DEMO COURT"; each half is part of that hotel;
 *  - similar: close enough to be suggested (a typo or word order);
 *  - weak:    none of those. Linking it needs an explicit confirmation, and the
 *             spelling is not learned.
 */
export type NameStrength = 'exact' | 'part' | 'similar' | 'weak';

const words = (name: string): string[] =>
  normalizeName(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');

/** Does `needle` appear as a run of consecutive whole words inside `haystack`? */
function containsRun(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    if (needle.every((word, offset) => haystack[start + offset] === word)) return true;
  }
  return false;
}

/** A run only counts when it is a real fragment, not one common word such as "hotel". */
function isMeaningfulRun(run: string[]): boolean {
  return run.length >= 2 && run.join('').length >= 6;
}

export function nameStrength(printedName: string, hotelNames: readonly string[]): NameStrength {
  const printed = words(printedName);
  if (printed.length === 0) return 'weak';
  const printedKey = normalizeName(printedName);

  let best: NameStrength = 'weak';
  for (const known of hotelNames) {
    if (normalizeName(known) === printedKey) return 'exact';
    const knownWords = words(known);
    const shorter = printed.length <= knownWords.length ? printed : knownWords;
    const longer = shorter === printed ? knownWords : printed;
    if (isMeaningfulRun(shorter) && containsRun(longer, shorter)) {
      best = 'part';
    } else if (best === 'weak' && nameSimilarity(printedName, known) >= SUGGESTION_THRESHOLD) {
      best = 'similar';
    }
  }
  return best;
}
