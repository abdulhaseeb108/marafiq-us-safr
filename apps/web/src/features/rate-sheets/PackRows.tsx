import {
  type HotelRateView,
  type HotelView,
  type RatePackageDetailResponse,
  type ValidationIssue,
} from '@marafiq/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Button, Note, Section } from '../../components/admin-ui';
import { type Act } from './pack-values';
import { type RatePackState } from './useRatePack';
import { type HotelLinking } from './useHotelLinking';
import { RateRow } from './RateRow';

/** The rows of a pack, filtered as asked, and adding one. */
export function PackRows({
  pack,
  hotels,
  state,
  linking,
  issuesByRow,
  shownRates,
  attentionCount,
  problemRowCount,
  warningRowCount,
  clearRowCount,
  editable,
  blocked,
  locked,
  patchRate,
}: {
  pack: RatePackageDetailResponse;
  hotels: HotelView[];
  state: RatePackState;
  linking: HotelLinking;
  issuesByRow: Map<string, { blocking: ValidationIssue[]; warnings: ValidationIssue[] }>;
  shownRates: HotelRateView[];
  attentionCount: number;
  problemRowCount: number;
  warningRowCount: number;
  clearRowCount: number;
  editable: boolean;
  blocked: boolean;
  locked: boolean;
  patchRate: (rate: HotelRateView, body: object) => ReturnType<Act>;
}) {
  const { t } = useTranslation();
  const { filter, setFilter, busy, refusals } = state;
  const act = linking.act;
  const [newRowHotel, setNewRowHotel] = useState('');
  const [query, setQuery] = useState('');
  const needle = query.trim().toUpperCase();
  const visible = needle
    ? shownRates.filter((rate) =>
        (rate.hotelName ?? rate.printed.name).toUpperCase().includes(needle),
      )
    : shownRates;
  const base = `/admin/rate-packages/${pack.id}`;
  const expectedRevision = pack.revision;
  return (
    <Section title={t('admin.pack.ratesTitle', { count: pack.rates.length })}>
      <Note>{t('admin.pack.ratesHint')}</Note>
      <div
        id="pack-rows"
        tabIndex={-1}
        role="group"
        aria-label={t('admin.pack.ratesTitle', { count: pack.rates.length })}
        className="mt-3 flex scroll-mt-4 flex-wrap gap-x-5 gap-y-1 border-b border-slate-300"
      >
        {(
          [
            [
              'blocking',
              t('admin.pack.filter.problems', { total: problemRowCount }),
              problemRowCount > 0,
              'bg-red-600',
            ],
            [
              'warnings',
              t('admin.pack.filter.warningRows', { total: warningRowCount }),
              warningRowCount > 0,
              'bg-amber-500',
            ],
            [
              'clear',
              t('admin.pack.filter.clear', { total: clearRowCount }),
              clearRowCount > 0,
              'bg-emerald-600',
            ],
            [
              'attention',
              t('admin.pack.filter.attention', { total: attentionCount }),
              true,
              'bg-slate-400',
            ],
            ['all', t('admin.pack.filter.all', { total: pack.rates.length }), true, ''],
          ] as const
        )
          .filter(([, , show]) => show)
          .map(([key, label, , dot]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={`-mb-px min-h-11 border-b-2 px-1 text-sm font-medium ${
                filter === key
                  ? 'border-emerald-800 text-emerald-900'
                  : 'border-transparent text-slate-700'
              }`}
            >
              {dot && (
                <span
                  aria-hidden="true"
                  className={`me-2 inline-block size-2.5 rounded-full ${dot}`}
                />
              )}
              {label}
            </button>
          ))}
      </div>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('admin.pack.searchHotel')}
        aria-label={t('admin.pack.searchHotel')}
        className="mt-3 min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 text-base sm:text-sm"
      />
      {filter === 'attention' && attentionCount === 0 && <Note>{t('admin.pack.filter.none')}</Note>}
      {filter !== 'all' && filter !== 'attention' && (
        <p role="status" className="mt-2 text-sm text-slate-700">
          {shownRates.length > 0
            ? t(`admin.pack.filter.showing_${typeof filter === 'string' ? filter : 'row'}`)
            : t('admin.pack.filter.cleared')}{' '}
          <button
            type="button"
            onClick={() => setFilter('all')}
            className="min-h-11 font-medium underline"
          >
            {t('admin.pack.filter.showAll')}
          </button>
        </p>
      )}
      <ul className="mt-3 space-y-3">
        {visible.map((rate) => (
          <RateRow
            key={rate.id}
            rate={rate}
            issues={issuesByRow.get(rate.id)}
            hotels={hotels}
            expectedRevision={expectedRevision}
            editable={editable}
            blocked={blocked}
            locked={locked}
            busy={busy}
            refusals={refusals}
            act={act}
            patchRate={patchRate}
            linking={linking}
          />
        ))}
      </ul>

      {editable && (
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <div className="w-full max-w-full min-w-0 sm:w-auto">
            <label htmlFor="new-row-hotel" className="block text-sm font-medium">
              {t('admin.pack.addRow')}
            </label>
            <select
              id="new-row-hotel"
              value={newRowHotel}
              onChange={(e) => setNewRowHotel(e.target.value)}
              className="mt-1 min-h-11 w-full rounded-md border border-slate-400 bg-white px-2 text-base sm:w-auto sm:max-w-full sm:text-sm"
            >
              <option value="">{t('admin.pack.chooseHotel')}</option>
              {hotels
                // A kept price can be replaced by adding the hotel again.
                .filter(
                  (hotel) =>
                    !pack.rates.some((rate) => rate.hotelId === hotel.id && !rate.keptFrom),
                )
                .map((hotel) => (
                  <option key={hotel.id} value={hotel.id}>
                    {hotel.canonicalName} ({t(`admin.hotels.cities.${hotel.city}`)})
                  </option>
                ))}
            </select>
          </div>
          <Button
            variant="secondary"
            disabled={blocked || !newRowHotel}
            onClick={() =>
              void act(() =>
                api(`${base}/hotel-rates`, {
                  method: 'POST',
                  body: { hotelId: newRowHotel, pricingMode: 'on_request', expectedRevision },
                }),
              ).then((ok) => ok && setNewRowHotel(''))
            }
          >
            {t('admin.pack.addRowButton')}
          </Button>
        </div>
      )}
    </Section>
  );
}
