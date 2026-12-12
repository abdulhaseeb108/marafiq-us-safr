/**
 * What publishing a draft would change, hotel by hotel, against the pack it replaces.
 * A pure function: it decides nothing and changes nothing.
 */
import type {
  ComparedPrices,
  ComparisonRow,
  ComparisonStatus,
  HotelRateView,
  PackComparison,
  VisaRateView,
} from '@marafiq/shared';

const LOW_CONFIDENCE = 0.9;
/** The order staff should look at them in. */
const ORDER: readonly ComparisonStatus[] = [
  'needs_check',
  'removed',
  'missing_kept',
  'changed',
  'new',
  'unchanged',
];

const prices = (row: HotelRateView): ComparedPrices => ({
  pricingMode: row.pricingMode,
  roomPriceMinor: row.roomPriceMinor,
  perPersonMinor: { ...row.perPersonMinor },
  flatNote: row.flatNote,
});

const samePrices = (a: ComparedPrices, b: ComparedPrices): boolean =>
  a.pricingMode === b.pricingMode &&
  a.roomPriceMinor === b.roomPriceMinor &&
  (['quint', 'quad', 'triple', 'double'] as const).every(
    (key) => a.perPersonMinor[key] === b.perPersonMinor[key],
  ) &&
  (a.flatNote ?? '') === (b.flatNote ?? '');

const visaAmounts = (visa: VisaRateView) =>
  JSON.stringify([
    visa.directPerPersonMinor,
    ...(['1', '2', '3', '4'] as const).map((size) => visa.indirectByGroupSizeMinor[size]),
    visa.infantMinor,
  ]);

export function comparePacks(input: {
  replaced: PackComparison['with'];
  /** Whether what the sheet leaves out is kept: only for the same nights and currency. */
  keepsMissing: boolean;
  before: readonly HotelRateView[];
  after: readonly HotelRateView[];
  visaBefore: VisaRateView;
  visaAfter: VisaRateView;
  visaKept: boolean;
}): PackComparison {
  const old = new Map(input.before.flatMap((row) => (row.hotelId ? [[row.hotelId, row]] : [])));
  const times = new Map<string, number>();
  for (const row of input.after) {
    if (row.hotelId) times.set(row.hotelId, (times.get(row.hotelId) ?? 0) + 1);
  }

  const rows: ComparisonRow[] = input.after.map((row) => {
    const previous = row.hotelId ? old.get(row.hotelId) : undefined;
    const before = previous ? prices(previous) : null;
    const after = prices(row);
    const unclear =
      !row.hotelId ||
      (times.get(row.hotelId) ?? 0) > 1 ||
      (row.confidence < LOW_CONFIDENCE && !row.edited && !row.keptFrom);
    const status: ComparisonStatus = unclear
      ? 'needs_check'
      : row.keptFrom
        ? 'missing_kept'
        : !before
          ? 'new'
          : samePrices(before, after)
            ? 'unchanged'
            : 'changed';
    return {
      rateId: row.id,
      name: row.hotelName ?? row.printed.name,
      city: row.printed.city,
      status,
      before,
      after,
    };
  });

  for (const [hotelId, row] of old) {
    if (times.has(hotelId)) continue;
    rows.push({
      rateId: null,
      name: row.hotelName ?? row.printed.name,
      city: row.printed.city,
      status: 'removed',
      before: prices(row),
      after: null,
    });
  }

  rows.sort(
    (a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name),
  );

  return {
    with: input.replaced,
    keepsMissing: input.keepsMissing,
    rows,
    visa: {
      status: input.visaKept
        ? 'kept'
        : visaAmounts(input.visaBefore) === visaAmounts(input.visaAfter)
          ? 'unchanged'
          : 'changed',
      before: input.visaBefore,
      after: input.visaAfter,
    },
  };
}
