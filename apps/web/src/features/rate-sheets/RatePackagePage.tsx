/**
 * Review screen (docs/03 section 2.6): the original sheet on the left, the
 * editable pack on the right, problems highlighted on the rows they concern.
 */
import { formatMinor, type HotelRateView, type ValidationIssue } from '@marafiq/shared';
import { useMemo } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { PackComparisonPanel } from './PackComparisonPanel';
import { useNarrowScreen } from '../../hooks/useNarrowScreen';
import { Alert, Button, Success, errorDetail, errorText } from '../../components/admin-ui';
import { IssueBox } from './pack-parts';
import { LOW_CONFIDENCE, type RowFilter } from './pack-values';
import { useRatePack } from './useRatePack';
import { useHotelLinking } from './useHotelLinking';
import { OriginalSheet } from './OriginalSheet';
import { PackActions } from './PackActions';
import { PackFields } from './PackFields';
import { PackRows } from './PackRows';

export function RatePackagePage() {
  const { t } = useTranslation();
  const { packageId = '' } = useParams();
  const state = useRatePack(packageId);
  const linking = useHotelLinking(packageId, state);
  const {
    pack,
    doc,
    hotels,
    hotelsFailed,
    notice,
    failure,
    busy,
    outOfDate,
    alsoChanged,
    refusals,
    setReloads,
    filter,
    setFilter,
  } = state;
  const act = linking.act;
  const narrow = useNarrowScreen();

  const issuesByRow = useMemo(() => {
    const map = new Map<string, { blocking: ValidationIssue[]; warnings: ValidationIssue[] }>();
    const add = (issue: ValidationIssue, kind: 'blocking' | 'warnings') => {
      if (!issue.path?.startsWith('rate:')) return;
      const key = issue.path.slice(5);
      const entry = map.get(key) ?? { blocking: [], warnings: [] };
      entry[kind].push(issue);
      map.set(key, entry);
    };
    pack?.validation.blocking.forEach((issue) => add(issue, 'blocking'));
    pack?.validation.warnings.forEach((issue) => add(issue, 'warnings'));
    return map;
  }, [pack]);

  if (!pack) {
    return <p>{failure ? errorText(failure.error, t, 'load') : t('admin.common.loading')}</p>;
  }

  const base = `/admin/rate-packages/${pack.id}`;
  const changed = new Set(
    pack.comparison?.rows.flatMap((r) => (r.rateId && r.status !== 'unchanged' ? [r.rateId] : [])),
  );
  /** Rows with something to check: a problem, doubt, kept price or change. */
  const needsAttention = (rate: HotelRateView) =>
    issuesByRow.has(rate.id) ||
    changed.has(rate.id) ||
    !rate.hotelId ||
    Boolean(rate.keptFrom) ||
    rate.nameDecision?.state === 'unresolved' ||
    rate.nameDecision?.state === 'stale' ||
    (rate.confidence < LOW_CONFIDENCE && !rate.edited);
  const attentionCount = pack.rates.filter(needsAttention).length;
  const isClear = (rate: HotelRateView) => !needsAttention(rate) && !issuesByRow.has(rate.id);
  const clearRowCount = pack.rates.filter(isClear).length;
  const warningRowCount = pack.rates.filter(
    (r) => issuesByRow.get(r.id)?.warnings.length && !issuesByRow.get(r.id)?.blocking.length,
  ).length;
  const nights =
    pack.nightFrom && pack.nightTo
      ? Math.round((Date.parse(pack.nightTo) - Date.parse(pack.nightFrom)) / 86_400_000)
      : null;
  const inFilter = (rate: HotelRateView) => {
    if (filter === 'all') return true;
    if (filter === 'attention') return needsAttention(rate);
    if (filter === 'blocking') return Boolean(issuesByRow.get(rate.id)?.blocking.length);
    if (filter === 'warnings') return Boolean(issuesByRow.get(rate.id)?.warnings.length);
    if (filter === 'clear') return isClear(rate);
    return rate.id === filter.row;
  };
  const shownRates = pack.rates.filter(inFilter);
  const problemRowCount = pack.rates.filter((r) => issuesByRow.get(r.id)?.blocking.length).length;
  const rowOf = (issue: ValidationIssue) => {
    const rate = pack.rates.find((r) => issue.path === `rate:${r.id}`);
    return rate ? { id: rate.id, name: rate.hotelName ?? rate.printed.name } : null;
  };
  /** Narrows the list and takes the screen and the keyboard to it. */
  const show = (next: RowFilter) => {
    setFilter(next);
    const list = document.getElementById('pack-rows');
    list?.focus({ preventScroll: true });
    list?.scrollIntoView?.({ block: 'start' });
  };
  const editable = pack.status === 'draft' || pack.status === 'needs_review';
  const blocked = busy || outOfDate;
  const locked = !editable || blocked;
  const expectedRevision = pack.revision;
  const { blocking, warnings } = pack.validation;
  const fileUrl = `/api/v1/admin/source-documents/${pack.sourceDocumentId}/file`;

  const patchPack = (body: object) =>
    act(() => api(base, { method: 'PATCH', body: { ...body, expectedRevision } }));
  const patchRate = (rate: HotelRateView, body: object) =>
    act(() =>
      api(`/admin/hotel-rates/${rate.id}`, {
        method: 'PATCH',
        body: { ...body, expectedRevision },
      }),
    );

  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link
          to="/admin/rate-sheets"
          className="inline-flex items-center gap-1 text-emerald-900 underline"
        >
          <ArrowLeft className="size-4.5 rtl:-scale-x-100" />
          {t('admin.pack.back')}
        </Link>
      </p>
      <div>
        <h1 className="text-2xl font-bold break-words">
          {t('admin.pack.verifyTitle', { name: pack.packName })}
        </h1>
        <p className="text-sm">
          {t('admin.pack.verifySub')} · {t(`admin.pack.status.${pack.status}`)} · v{pack.version}
          {pack.publishedByName && ` · ${pack.publishedByName}`}
        </p>
      </div>
      <ul className="flex flex-wrap gap-2 text-sm">
        {[
          `${t('admin.pack.chip.supplier')}: ${pack.supplierName}`,
          pack.nightFrom && pack.nightTo
            ? `${t('admin.pack.chip.dates')}: ${pack.nightFrom} – ${pack.nightTo}${
                nights ? ` (${t('admin.pack.chip.nights', { count: nights })})` : ''
              }`
            : null,
          pack.visa.directPerPersonMinor !== null
            ? `${t('admin.pack.chip.visa')}: SAR ${formatMinor(pack.visa.directPerPersonMinor)} / ${t('admin.pack.chip.person')}`
            : null,
        ]
          .filter((text): text is string => !!text)
          .map((text) => (
            <li key={text} className="rounded-full border border-slate-300 bg-white px-3 py-1">
              <bdi>{text}</bdi>
            </li>
          ))}
        <li>
          <a
            href={fileUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex rounded-full border border-slate-300 bg-white px-3 py-1 underline"
          >
            {t('admin.pack.chip.original')}
          </a>
        </li>
      </ul>
      {failure && (
        <div id="pack-failure">
          <Alert>{errorDetail(failure.error, t, 'pack')}</Alert>
        </div>
      )}
      {notice && <Success>{notice}</Success>}
      {hotelsFailed && <Alert>{t('admin.errors.hotels_load_failed')}</Alert>}
      {outOfDate && (
        <div className="rounded-md border border-amber-500 bg-amber-50 p-3 text-sm text-amber-900">
          <p>{t('admin.pack.outOfDate')}</p>
          <Button className="mt-2" onClick={() => setReloads((count) => count + 1)}>
            {t('admin.pack.reload')}
          </Button>
        </div>
      )}
      {alsoChanged && (
        <p role="status" className="rounded-md border border-amber-500 bg-amber-50 p-3 text-sm">
          {t('admin.pack.alsoChanged')}
        </p>
      )}

      <PackActions
        pack={pack}
        state={state}
        act={act}
        lead={
          <div className="min-w-0 sm:me-auto">
            <p className="font-semibold">
              {t('admin.pack.progress', { done: clearRowCount, total: pack.rates.length })}
            </p>
            <div
              role="progressbar"
              aria-label={t('admin.pack.progressLabel')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={
                pack.rates.length ? Math.round((clearRowCount / pack.rates.length) * 100) : 0
              }
              className="mt-1 h-2 w-full min-w-48 rounded-full bg-slate-200"
            >
              <div
                className="h-2 rounded-full bg-emerald-700"
                style={{
                  width: `${pack.rates.length ? Math.round((clearRowCount / pack.rates.length) * 100) : 0}%`,
                }}
              />
            </div>
            <p className="mt-1 text-sm">
              <span className="text-red-800">
                {t('admin.pack.blockingCount', { count: blocking.length })}
              </span>
              {' · '}
              <span className="text-amber-900">
                {t('admin.pack.warningCount', { count: warnings.length })}
              </span>
            </p>
          </div>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="space-y-6">
          {(blocking.length > 0 || warnings.length > 0) && (
            <div className="space-y-3">
              {blocking.length > 0 && (
                <IssueBox
                  tone="red"
                  title={t('admin.pack.blockingTitle', { count: blocking.length })}
                  issues={blocking}
                  hints={editable}
                  rowName={rowOf}
                  listRows
                  onShowAll={() => show('blocking')}
                  onShowRow={(row) => show({ row })}
                />
              )}
              {warnings.length > 0 && (
                <IssueBox
                  tone="amber"
                  title={t('admin.pack.warningTitle', { count: warnings.length })}
                  issues={warnings}
                  hints={editable}
                  rowName={rowOf}
                  listRows={false}
                  onShowAll={() => show('warnings')}
                  onShowRow={(row) => show({ row })}
                />
              )}
            </div>
          )}

          {pack.comparison && (
            <PackComparisonPanel comparison={pack.comparison} onShowRow={(row) => show({ row })} />
          )}

          <PackRows
            pack={pack}
            hotels={hotels}
            state={state}
            linking={linking}
            issuesByRow={issuesByRow}
            shownRates={shownRates}
            attentionCount={attentionCount}
            problemRowCount={problemRowCount}
            warningRowCount={warningRowCount}
            clearRowCount={clearRowCount}
            editable={editable}
            blocked={blocked}
            locked={locked}
            patchRate={patchRate}
          />

          <details className="rounded-md border border-slate-300 bg-white p-3">
            <summary className="min-h-11 cursor-pointer py-2 font-medium">
              {t('admin.pack.headerTitle')} · {t('admin.pack.visaTitle')}
            </summary>
            <PackFields pack={pack} locked={locked} refusals={refusals} patchPack={patchPack} />
          </details>
        </div>
        <OriginalSheet doc={doc} fileUrl={fileUrl} />
      </div>
      {editable && narrow && (
        <div className="sticky bottom-0 -mx-4 border-t border-slate-300 bg-white p-3">
          <a
            href="#pack-actions"
            className="flex min-h-11 items-center justify-center rounded-md border border-emerald-800 text-sm font-medium text-emerald-900"
          >
            {t('admin.pack.goToPublish')}
          </a>
        </div>
      )}
    </div>
  );
}
