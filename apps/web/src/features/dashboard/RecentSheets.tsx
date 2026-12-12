import type { SourceDocumentView } from '@marafiq/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';

const ROWS = 5;

/** The latest rate packs read from uploaded sheets. For the roles that work with rate sheets. */
export function RecentSheets({
  day,
  dateTime,
}: {
  day: (date: string) => string;
  dateTime: (at: string) => string;
}) {
  const { t } = useTranslation();
  const [sheets, setSheets] = useState<SourceDocumentView[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    api<{ items: SourceDocumentView[] }>('/admin/source-documents?limit=20').then(
      (data) => live && setSheets(data.items),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);

  const rows = (sheets ?? [])
    .flatMap((sheet) =>
      sheet.packages.map((pack) => ({
        pack,
        supplier: sheet.supplierName,
        updated: String(pack.publishedAt ?? sheet.receivedAt),
      })),
    )
    .sort((a, b) => b.updated.localeCompare(a.updated))
    .slice(0, ROWS);

  return (
    <section
      aria-labelledby="dash-activity"
      className="min-w-0 rounded-lg border border-slate-200 bg-white p-5"
    >
      <h2 id="dash-activity" className="text-lg font-semibold">
        {t('admin.dashboard.activity.title')}
      </h2>
      {failed ? (
        <p className="mt-3 text-sm text-slate-700">{t('admin.dashboard.activity.failed')}</p>
      ) : sheets === null ? (
        <p className="mt-3 text-sm text-slate-700">{t('admin.common.loading')}</p>
      ) : rows.length === 0 ? (
        <p className="mt-3 text-sm text-slate-700">{t('admin.dashboard.activity.empty')}</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="bg-slate-50">
              <tr>
                {['pack', 'supplier', 'validity', 'status', 'updated'].map((column) => (
                  <th key={column} scope="col" className="px-3 py-2 text-start font-semibold">
                    {t(`admin.dashboard.activity.${column}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ pack, supplier, updated }) => (
                <tr key={pack.id} className="border-t border-slate-200">
                  <td className="px-3 py-2">
                    <Link
                      to={`/admin/rate-sheets/${pack.id}`}
                      className="inline-flex min-h-11 items-center underline"
                    >
                      {pack.packName}
                    </Link>
                  </td>
                  <td className="px-3 py-2">{supplier}</td>
                  <td className="px-3 py-2">
                    {pack.nightFrom && pack.nightTo
                      ? `${day(pack.nightFrom)} – ${day(pack.nightTo)}`
                      : '—'}
                  </td>
                  <td className="px-3 py-2">
                    <span className="inline-block whitespace-nowrap rounded-full bg-emerald-100 px-3 py-1 text-xs font-medium">
                      {t(`admin.pack.status.${pack.status}`)}
                    </span>
                  </td>
                  <td className="px-3 py-2">{dateTime(updated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
