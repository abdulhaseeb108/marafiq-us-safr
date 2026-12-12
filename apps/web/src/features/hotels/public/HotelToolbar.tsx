import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { City, PublicHotelRate } from '@marafiq/shared';
import { focusRing } from '../../../components/public-ui';
import { formatDay } from '../../../lib/format';
import { MAX_DISTANCES, ROOM_TYPES, type Filters, type RoomType } from './hotel-view';

const ICONS = {
  distance:
    'M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11Zm0-8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  room: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5m2 3a6 6 0 0 1 3 6',
  dates: 'M4 6h16v15H4zM4 10h16M8 3v5M16 3v5',
  sort: 'M8 4v16m0 0-4-4m4 4 4-4M16 20V4m0 0-4 4m4-4 4 4',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm5-1.5L21 21',
};

function Icon({ path }: { path: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-5 shrink-0 text-ink-2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <path d={path} />
    </svg>
  );
}

const box =
  'flex min-h-14 items-center gap-2 rounded-xl border border-rule bg-paper-2 px-3 py-1 text-ink';

function Filter({
  label,
  icon,
  value,
  onChange,
  options,
}: {
  label: string;
  icon: ReactNode;
  value: string;
  onChange: (value: string) => void;
  options: [value: string, text: string][];
}) {
  return (
    <div className={`${box} min-w-0 flex-1 basis-40 sm:flex-none sm:basis-auto`}>
      {icon}
      <label className="min-w-0 flex-1">
        <span
          aria-hidden="true"
          className="block px-1 text-xs text-muted [html[lang=ur]_&]:leading-6"
        >
          {label}
        </span>
        <select
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`w-full max-w-56 text-ellipsis rounded bg-paper-2 text-sm font-semibold ${focusRing}`}
        >
          {options.map(([id, text]) => (
            <option key={id} value={id}>
              {text}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export const CITIES: City[] = ['makkah', 'madinah'];

/** City tabs, filters and the name search above a hotel list. */
export function HotelToolbar({
  counts,
  city,
  onCity,
  rates,
  filters,
  onFilters,
  query,
  onQuery,
}: {
  /** Hotels in each city; a city with none has no tab. */
  counts: Record<City, number>;
  city: City;
  onCity: (city: City) => void;
  /** The published packs of this city's hotels, for the dates filter. */
  rates: PublicHotelRate[];
  filters: Filters;
  onFilters: (filters: Filters) => void;
  query: string;
  onQuery: (query: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const packs = new Map(rates.map((r) => [r.packageId, r]));
  const change = (part: Partial<Filters>) => onFilters({ ...filters, ...part });

  return (
    <div className="space-y-3">
      <div className="inline-flex flex-wrap gap-1 rounded-full bg-paper-3 p-1">
        {CITIES.filter((value) => counts[value] > 0).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={value === city}
            onClick={() => {
              onCity(value);
              // Pack dates differ between the cities' hotels.
              change({ packageId: null });
            }}
            className={`min-h-11 rounded-full px-5 text-sm font-semibold ${focusRing} ${
              value === city ? 'bg-accent text-accent-ink' : 'text-ink-2'
            }`}
          >
            {value === city && <span aria-hidden="true">✓ </span>}
            {t(`calc.city.${value}`)}{' '}
            <span className="font-normal">({t('hotels.count', { count: counts[value] })})</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Filter
          label={t('hotels.filter.distance')}
          icon={<Icon path={ICONS.distance} />}
          value={String(filters.maxDistance ?? '')}
          onChange={(v) => change({ maxDistance: v === '' ? null : Number(v) })}
          options={[
            ['', t('hotels.filter.anyDistance')],
            ...MAX_DISTANCES.map((m): [string, string] => [
              String(m),
              t('hotels.filter.within', { meters: m }),
            ]),
          ]}
        />
        <Filter
          label={t('hotels.filter.roomType')}
          icon={<Icon path={ICONS.room} />}
          value={filters.roomType ?? ''}
          onChange={(v) => change({ roomType: v === '' ? null : (v as RoomType) })}
          options={[
            ['', t('hotels.filter.anyRoom')],
            ...ROOM_TYPES.map((type): [string, string] => [type, t(`hotels.short.${type}`)]),
          ]}
        />
        <Filter
          label={t('hotels.filter.dates')}
          icon={<Icon path={ICONS.dates} />}
          value={filters.packageId ?? ''}
          onChange={(v) => change({ packageId: v || null })}
          options={[
            ['', t('hotels.filter.anyDates')],
            ...[...packs.values()].map((p): [string, string] => [
              p.packageId,
              t('hotels.packLine', {
                pack: p.packName,
                from: formatDay(p.nightFrom, i18n.language),
                to: formatDay(p.nightTo, i18n.language),
              }),
            ]),
          ]}
        />
        <Filter
          label={t('hotels.filter.sort')}
          icon={<Icon path={ICONS.sort} />}
          value={filters.sort}
          onChange={(v) => change({ sort: v as Filters['sort'] })}
          options={[
            ['distance', t('hotels.filter.byDistance')],
            ['price', t('hotels.filter.byPrice')],
          ]}
        />
        <div className={`${box} min-w-48 flex-1 lg:ms-auto lg:max-w-64`}>
          <Icon path={ICONS.search} />
          <input
            type="search"
            aria-label={t('hotels.search')}
            placeholder={t('hotels.search')}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            className={`min-h-11 w-full min-w-0 bg-transparent text-sm ${focusRing}`}
          />
        </div>
      </div>
    </div>
  );
}
