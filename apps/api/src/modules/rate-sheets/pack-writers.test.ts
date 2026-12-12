/**
 * Every place that writes packs, rows or visa prices through their models. A new one fails
 * this test, so that someone checks it goes through pack-mutation.ts before the list below
 * is changed.
 *
 * This helps catch an omission; it is not a security boundary. It cannot see `.save()` or
 * `.deleteOne()` on a record already loaded, or writes made past the models.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../', import.meta.url));

const WRITE =
  /\b(?:RatePackageModel|HotelRateModel|VisaRateModel)(?:\.collection)?\s*\.\s*(?:create|insertMany|insertOne|save|updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|replaceOne|findOneAndReplace|deleteOne|deleteMany|findOneAndDelete|findByIdAndDelete|bulkWrite)\b|\bnew (?:RatePackageModel|HotelRateModel|VisaRateModel)\b/g;

/** file -> how many such writes it is known to make, and why each is safe. */
const REVIEWED: Record<string, number> = {
  // Deleting a sheet that never went live: inside its supplier's rate change, which refuses
  // published and superseded packs.
  'modules/rate-sheets/delete-document.ts': 3,
  // Inside claimPack.
  'modules/rate-sheets/pack-mutation.ts': 1,
  // A new visa record in an edit of a draft's header.
  'modules/rate-sheets/pack-header-edit.ts': 1,
  // The supplier's printed spelling recorded on a row of an editable pack (a text note: no price,
  // status or pack state).
  'modules/rate-sheets/pack-judge.ts': 1,
  // The replacement claim, inside the publish's rate change.
  'modules/rate-sheets/publish-checks.ts': 1,
  // "Create a rate for each": copies of one row for the other hotels, removed again when the
  // decision is changed or reversed. Both run inside changeRow's rate change.
  'modules/rate-sheets/name-decision.service.ts': 2,
  // A new row of a draft, inside its rate change.
  'modules/rate-sheets/pack-rows.ts': 1,
  // Automatic publishing's and correction's review draft (the draft, its visa prices, the rows moved
  // to it and the rows copied to it), all inside a rate change.
  'modules/rate-sheets/pack-publish.ts': 4,
  // Rollback's copy of the earlier pack, its rows and visa prices, inside its rate change.
  'modules/rate-sheets/pack-rollback.ts': 3,
  // AI drafts, saved inside the reading's rate change.
  'modules/rate-sheets/document-ingest.ts': 3,
  // A pack typed by hand.
  'modules/rate-sheets/document-manual-pack.ts': 2,
  // Hotel merge, and unlinking a deleted hotel from draft rows. Both inside a rate change.
  'modules/hotels/hotels.service.ts': 4,
  // Keeping and dropping earlier prices: only inside the rate change of an AI reading or of
  // a header edit.
  'modules/rate-sheets/carry-over.ts': 4,
  // The infection flag, which deliberately does not wait for the locks.
  'modules/source-documents/scan-gate.ts': 1,
  // Fills an empty database for browser tests; refuses to run in production.
  'scripts/e2e-seed.ts': 3,
};

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'test' ? [] : sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('writes to packs, rows and visa prices', () => {
  it('are only in the places that have been reviewed', () => {
    const found = Object.fromEntries(
      sources(SRC)
        .map((path): [string, number] => [
          relative(SRC, path).replaceAll('\\', '/'),
          readFileSync(path, 'utf8').match(WRITE)?.length ?? 0,
        ])
        .filter(([, count]) => count > 0),
    );
    expect(found).toEqual(REVIEWED);
  });
});
