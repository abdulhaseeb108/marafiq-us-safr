import type { ComparedPrices, ComparisonStatus, PackComparison } from '@marafiq/shared';
import { useTranslation } from 'react-i18next';

const OCCUPANCIES = ['quint', 'quad', 'triple', 'double'] as const;
/** The groups worth reading, in order. Unchanged hotels are only counted. */
const LISTED: readonly ComparisonStatus[] = [
  'needs_check',
  'removed',
  'missing_kept',
  'changed',
  'new',
];
const TONE: Record<ComparisonStatus, string> = {
  needs_check: 'bg-red-100 text-red-900',
  removed: 'bg-red-100 text-red-900',
  missing_kept: 'bg-amber-100 text-amber-900',
  changed: 'bg-sky-100 text-sky-900',
  new: 'bg-emerald-100 text-emerald-900',
  unchanged: 'bg-slate-100 text-slate-900',
};

const sar = (minor: number | null) => (minor === null ? '—' : String(minor / 100));

/** What publishing this draft would change, hotel by hotel. It changes nothing itself. */
export function PackComparisonPanel({
  comparison,
  onShowRow,
}: {
  comparison: PackComparison;
  /** Opens that row alone; a plain anchor could point at a row the list is not showing. */
  onShowRow: (rateId: string) => void;
}) {
  const { t } = useTranslation();

  const describe = (prices: ComparedPrices) => {
    const parts = [t(`admin.pack.modes.${prices.pricingMode}`)];
    if (prices.pricingMode !== 'on_request') {
      parts.push(`${t('admin.pack.room')} ${sar(prices.roomPriceMinor)}`);
      for (const key of OCCUPANCIES) {
        if (prices.perPersonMinor[key] !== null) {
          parts.push(`${t(`admin.pack.occupancy.${key}`)} ${sar(prices.perPersonMinor[key])}`);
        }
      }
    }
    if (prices.flatNote) parts.push(prices.flatNote);
    return parts.join(' · ');
  };

  const count = (status: ComparisonStatus) =>
    comparison.rows.filter((row) => row.status === status).length;
  const visaLine = (visa: PackComparison['visa']['before']) =>
    [
      visa.directPerPersonMinor,
      ...(['1', '2', '3', '4'] as const).map((size) => visa.indirectByGroupSizeMinor[size]),
      visa.infantMinor,
    ]
      .map(sar)
      .join(' / ');

  return (
    <section
      aria-label={t('admin.pack.compare.title', { name: comparison.with.packName })}
      className="space-y-3 rounded-md border border-slate-300 bg-white p-3 text-sm"
    >
      <h2 className="text-lg font-semibold">
        {t('admin.pack.compare.title', { name: comparison.with.packName })}
      </h2>
      <p>
        {t(comparison.keepsMissing ? 'admin.pack.compare.keeps' : 'admin.pack.compare.replaces')}
      </p>
      <ul className="flex flex-wrap gap-2">
        {[...LISTED, 'unchanged' as const].map((status) => (
          <li key={status} className={`rounded px-2 py-0.5 ${TONE[status]}`}>
            {t(`admin.pack.compare.status.${status}`)}: {count(status)}
          </li>
        ))}
      </ul>
      <details>
        <summary className="min-h-11 cursor-pointer py-2 font-medium">
          {t('admin.pack.compare.details')}
        </summary>
        <ul className="space-y-2">
          {comparison.rows
            .filter((row) => row.status !== 'unchanged')
            .map((row, index) => (
              <li key={row.rateId ?? `removed-${index}`} className="border-t border-slate-200 pt-2">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{row.name}</span>
                  <span className="text-slate-700">{t(`admin.hotels.cities.${row.city}`)}</span>
                  <span className={`rounded px-2 py-0.5 text-xs ${TONE[row.status]}`}>
                    {t(`admin.pack.compare.status.${row.status}`)}
                  </span>
                  {row.rateId && (
                    <a
                      href={`#rate-${row.rateId}`}
                      onClick={(event) => {
                        event.preventDefault();
                        if (row.rateId) onShowRow(row.rateId);
                      }}
                      className="inline-flex min-h-11 items-center text-emerald-900 underline"
                    >
                      {t('admin.pack.compare.goToRow')}
                    </a>
                  )}
                </p>
                {row.before && (
                  <p className="break-words">
                    {t('admin.pack.compare.old')}: <bdi>{describe(row.before)}</bdi>
                  </p>
                )}
                {row.after && row.status !== 'missing_kept' && (
                  <p className="break-words">
                    {t('admin.pack.compare.new')}: <bdi>{describe(row.after)}</bdi>
                  </p>
                )}
              </li>
            ))}
        </ul>
      </details>
      <div className="border-t border-slate-200 pt-2">
        <p className="font-medium">
          {t('admin.pack.visaTitle')}: {t(`admin.pack.compare.visa.${comparison.visa.status}`)}
        </p>
        {comparison.visa.status === 'changed' && (
          <>
            <p>
              {t('admin.pack.compare.old')}:{' '}
              <span dir="ltr">{visaLine(comparison.visa.before)}</span>
            </p>
            <p>
              {t('admin.pack.compare.new')}:{' '}
              <span dir="ltr">{visaLine(comparison.visa.after)}</span>
            </p>
          </>
        )}
      </div>
    </section>
  );
}
