/**
 * What the model read for a row, what the system stored from it, and what is
 * stored now. Read-only: it exists so staff can compare against the original.
 */
import { formatMinor, type HotelRateView, type PricingMode } from '@marafiq/shared';
import { useTranslation } from 'react-i18next';

const FIGURES = ['room', 'quint', 'quad', 'triple', 'double'] as const;
const BLANK = '—';

/** Halalas -> "1,200" or "66.67". */
function fromMinor(minor: number | null): string {
  if (minor === null) return BLANK;
  // A bad stored figure is shown as it is; formatMinor would throw and blank the page.
  if (!Number.isSafeInteger(minor) || minor < 0) return String(minor / 100);
  return formatMinor(minor, { decimals: minor % 100 !== 0 });
}

/**
 * The model answers in SAR, everything else is in halalas. Both go through the
 * same formatter so equal amounts look equal. An answer that is not a whole
 * number of halalas (or is negative) is shown exactly as returned, never rounded.
 */
function fromModelSar(sar: number | null): string {
  if (sar === null) return BLANK;
  const minor = Math.round(sar * 100);
  const exact = minor >= 0 && Number.isSafeInteger(minor) && Math.abs(sar * 100 - minor) < 1e-6;
  return exact ? fromMinor(minor) : String(sar);
}

export function RowHistory({ rate, name }: { rate: HotelRateView; name: string }) {
  const { t } = useTranslation();
  const { extracted, ingested, systemChanges = [] } = rate;
  // Rows added by hand, and rows read before this was recorded, have no history.
  if (!extracted) return null;

  const modeName = (mode: PricingMode | null) =>
    mode === null ? BLANK : t(`admin.pack.modes.${mode}`);

  const lines = [
    {
      key: 'mode',
      label: t('admin.pack.mode'),
      cells: [
        modeName(extracted.pricingMode),
        modeName(ingested?.pricingMode ?? null),
        modeName(rate.pricingMode),
      ],
    },
    ...FIGURES.map((key) => ({
      key,
      label: key === 'room' ? t('admin.pack.room') : t(`admin.pack.occupancy.${key}`),
      cells: [
        fromModelSar(key === 'room' ? extracted.room : extracted.perPerson[key]),
        fromMinor(
          (key === 'room' ? ingested?.roomPriceMinor : ingested?.perPersonMinor[key]) ?? null,
        ),
        fromMinor(key === 'room' ? rate.roomPriceMinor : rate.perPersonMinor[key]),
      ],
    })),
  ];

  return (
    <details className="mt-3 text-sm" open={systemChanges.length > 0}>
      <summary className="min-h-11 cursor-pointer py-3 font-medium text-emerald-900">
        {t('admin.pack.history.title')}
      </summary>
      <div className="overflow-x-auto">
        <table
          aria-label={t('admin.pack.history.tableFor', { name })}
          className="w-full border-collapse"
        >
          <thead>
            <tr className="border-b border-slate-300">
              <td />
              {(['read', 'stored', 'current'] as const).map((column) => (
                <th key={column} scope="col" className="px-2 py-1 text-start font-medium">
                  {t(`admin.pack.history.${column}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.key} className="border-b border-slate-100">
                <th scope="row" className="px-2 py-1 text-start font-normal text-slate-700">
                  {line.label}
                </th>
                {line.cells.map((cell, index) => (
                  <td key={index} className="px-2 py-1 tabular-nums">
                    <bdi>{cell}</bdi>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-slate-700">{t('admin.pack.history.unit')}</p>
      {systemChanges.length > 0 && (
        <div className="mt-2">
          <p className="font-medium">{t('admin.pack.history.changes')}</p>
          {/* The server writes these sentences in English only. */}
          <ul lang="en" dir="ltr" className="list-disc space-y-1 ps-5 text-start">
            {systemChanges.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}
