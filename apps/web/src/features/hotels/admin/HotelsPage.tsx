import type { City, HotelView } from '@marafiq/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { Icon } from '../../../components/admin-icons';
import { Alert, Button, Note, Success, Textarea } from '../../../components/admin-ui';
import { usePublicHotels } from '../../../hooks/usePublic';
import { useResource } from '../../../hooks/useResource';
import { api } from '../../../lib/api';
import { downloadCsv } from '../../../lib/csv';
import { useAuth } from '../../auth/AuthContext';
import { AdminHotelCard } from './AdminHotelCard';
import { HotelFields } from './HotelFields';
import { EMPTY_HOTEL, bodyOf, hotelsCsv, isMissingInfo, tierOf } from './hotel-admin';

const CITIES: City[] = ['makkah', 'madinah'];
const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800';
const CONTROL = `min-h-11 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold ${FOCUS}`;

export function HotelsPage() {
  const { t } = useTranslation();
  const { state } = useAuth();
  const { items, error, loadFailed, notice, formErrors, busy, run } = useResource<HotelView>(
    '/admin/hotels?limit=200&includeInactive=true',
    'hotel',
  );
  // The published prices say which hotels a live rate pack covers.
  const published = usePublicHotels();
  // The dashboard's "Add hotel" opens the form straight away.
  const [params] = useSearchParams();
  const [adding, setAdding] = useState(() => params.has('add'));
  const [form, setForm] = useState(EMPTY_HOTEL);
  const [aliases, setAliases] = useState('');
  const [picked, setPicked] = useState<City | null>(null);
  const [within, setWithin] = useState('');
  const [tier, setTier] = useState('');
  const [missingOnly, setMissingOnly] = useState(false);
  const [query, setQuery] = useState('');

  const canEdit = state.status === 'authenticated' && ['admin', 'ops'].includes(state.user.role);
  const isAdmin = state.status === 'authenticated' && state.user.role === 'admin';

  async function add(event: FormEvent) {
    event.preventDefault();
    const ok = await run(
      () =>
        api('/admin/hotels', {
          method: 'POST',
          body: {
            ...bodyOf(form),
            aliases: aliases
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean),
          },
        }),
      'admin.success.hotelAdded',
    );
    if (ok) {
      setForm(EMPTY_HOTEL);
      setAliases('');
      setAdding(false);
      setPicked(form.city);
      setQuery('');
    }
  }

  const packsOf = new Map(
    (published.status === 'ready' ? published.data.items : []).map((hotel) => [
      hotel.id,
      new Set(hotel.rates.map((rate) => rate.packageId)).size,
    ]),
  );
  const all = items ?? [];
  const countIn = (value: City) => all.filter((hotel) => hotel.city === value).length;
  const city = picked ?? CITIES.find((value) => countIn(value) > 0) ?? 'makkah';
  const inCity = all.filter((hotel) => hotel.city === city);
  const tiers = [...new Set(inCity.map(tierOf).filter(Boolean))].sort();
  const wanted = query.trim().toLowerCase();
  const shown = inCity
    .filter(
      (hotel) =>
        (within === '' ||
          (hotel.distanceMeters !== null && hotel.distanceMeters <= Number(within))) &&
        (tier === '' || tierOf(hotel) === tier) &&
        (!missingOnly || isMissingInfo(hotel)) &&
        [hotel.canonicalName, ...hotel.aliases].some((name) => name.toLowerCase().includes(wanted)),
    )
    .sort(
      (a, b) =>
        (a.distanceMeters ?? Number.MAX_SAFE_INTEGER) -
        (b.distanceMeters ?? Number.MAX_SAFE_INTEGER),
    );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold">{t('admin.hotels.pageTitle')}</h1>
          <p className="text-sm text-slate-700">{t('admin.hotels.subtitle')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <button
              type="button"
              aria-expanded={adding}
              onClick={() => setAdding(!adding)}
              className={`inline-flex min-h-11 items-center gap-2 rounded-md bg-emerald-800 px-4 text-sm font-semibold text-white hover:bg-emerald-900 ${FOCUS}`}
            >
              <Icon name="plus" className="size-4" />
              {t('admin.hotels.add')}
            </button>
          )}
          <button
            type="button"
            disabled={all.length === 0}
            onClick={() => downloadCsv('hotels.csv', hotelsCsv(all))}
            className={`${CONTROL} inline-flex items-center gap-2 disabled:opacity-60`}
          >
            <Icon name="download" className="size-4" />
            {t('admin.hotels.export')}
          </button>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {notice && <Success>{notice}</Success>}

      {canEdit && adding && (
        <form
          onSubmit={add}
          noValidate
          aria-label={t('admin.hotels.addTitle')}
          className="grid gap-4 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-2"
        >
          <HotelFields prefix="h" value={form} errors={formErrors} onChange={setForm} />
          <div className="sm:col-span-2">
            <Textarea
              id="h-aliases"
              label={t('admin.hotels.aliases')}
              rows={3}
              value={aliases}
              error={Object.entries(formErrors).find(([key]) => key.startsWith('aliases'))?.[1]}
              onChange={(e) => setAliases(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={busy}>
              {t('admin.hotels.save')}
            </Button>
            <Note>{t('admin.hotels.starHint')}</Note>
          </div>
        </form>
      )}

      {items === null ? (
        !loadFailed && <p>{t('admin.common.loading')}</p>
      ) : (
        <section className="space-y-4">
          <h2 className="sr-only">{t('admin.hotels.listTitle')}</h2>
          <div className="inline-flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
            {CITIES.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={value === city}
                onClick={() => {
                  setPicked(value);
                  setTier('');
                }}
                className={`min-h-11 rounded-md px-4 text-sm font-semibold ${FOCUS} ${
                  value === city ? 'bg-emerald-800 text-white' : 'text-slate-700'
                }`}
              >
                {value === city && <span aria-hidden="true">✓ </span>}
                {t(`calc.city.${value}`)} ({t('hotels.count', { count: countIn(value) })})
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label={t('admin.hotels.filterDistance')}
              value={within}
              onChange={(e) => setWithin(e.target.value)}
              className={CONTROL}
            >
              <option value="">{t('admin.hotels.filterDistance')}</option>
              {[500, 1000].map((meters) => (
                <option key={meters} value={meters}>
                  {t('hotels.filter.within', { meters })}
                </option>
              ))}
            </select>
            <select
              aria-label={t('admin.hotels.filterTier')}
              value={tier}
              onChange={(e) => setTier(e.target.value)}
              className={`${CONTROL} max-w-56`}
            >
              <option value="">{t('admin.hotels.filterTier')}</option>
              {tiers.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-pressed={missingOnly}
              onClick={() => setMissingOnly(!missingOnly)}
              className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold ${FOCUS} ${
                missingOnly ? 'border-emerald-800 bg-emerald-100' : 'border-slate-300 bg-white'
              }`}
            >
              <Icon name="info" className="size-4" />
              {t('admin.hotels.missing')}
            </button>
            <div className="flex min-w-52 flex-1 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 sm:max-w-xs">
              <Icon name="search" className="size-4" />
              <input
                type="search"
                aria-label={t('hotels.search')}
                placeholder={t('hotels.search')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className={`min-h-11 w-full min-w-0 bg-transparent text-sm ${FOCUS}`}
              />
            </div>
            <p role="status" className="ms-auto text-sm text-slate-700">
              {t('hotels.showing', { count: shown.length, city: t(`calc.city.${city}`) })}
            </p>
          </div>
          <ul className="space-y-3">
            {shown.map((hotel) => (
              <AdminHotelCard
                key={hotel.id}
                hotel={hotel}
                packs={packsOf.get(hotel.id) ?? 0}
                others={inCity.filter((other) => other.id !== hotel.id && !other.mergedIntoId)}
                canEdit={canEdit}
                isAdmin={isAdmin}
                busy={busy}
                errors={formErrors}
                onSave={(body) =>
                  run(
                    () => api(`/admin/hotels/${hotel.id}`, { method: 'PATCH', body }),
                    'admin.success.saved',
                  )
                }
                onMerge={(targetId) =>
                  void run(
                    () =>
                      api(`/admin/hotels/${hotel.id}/merge`, {
                        method: 'POST',
                        body: { targetId },
                      }),
                    'admin.success.saved',
                  )
                }
                onDelete={() =>
                  void run(
                    () => api(`/admin/hotels/${hotel.id}`, { method: 'DELETE' }),
                    'admin.success.hotelDeleted',
                  )
                }
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
