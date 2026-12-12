import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { City, PublicHotel } from '@marafiq/shared';
import { PageTitle, RequestQuoteLink } from '../../../components/public-ui';
import { UsdNote } from '../../../components/UsdNote';
import { usePublicHotels } from '../../../hooks/usePublic';
import { HotelCard } from './HotelCard';
import { CITIES, HotelToolbar } from './HotelToolbar';
import { NO_FILTERS, viewsFor, type Filters } from './hotel-view';

/**
 * Stands in for the hotel list while it loads: the same cards as the real list, so the notice
 * and footer below it do not jump when the hotels arrive (Lighthouse CLS).
 */
function HotelsSkeleton({ label }: { label: string }) {
  const bar = 'block rounded bg-paper-3 motion-safe:animate-pulse';
  return (
    <div aria-busy="true">
      <p role="status" className="sr-only">
        {label}
      </p>
      <ul aria-hidden="true" className="space-y-4">
        {[0, 1, 2, 3].map((card) => (
          <li key={card} className="rounded-2xl border border-rule bg-paper-2 p-4">
            <span className={`${bar} h-6 w-1/2`} />
            <span className={`${bar} mt-3 h-5 w-3/4`} />
            <span className={`${bar} mt-3 h-14 w-full`} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function HotelList({ items }: { items: PublicHotel[] }) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<City | null>(null);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [query, setQuery] = useState('');
  const counts = {
    makkah: items.filter((h) => h.city === 'makkah').length,
    madinah: items.filter((h) => h.city === 'madinah').length,
  };
  const city = picked ?? CITIES.find((value) => counts[value] > 0) ?? 'makkah';
  const inCity = items.filter((h) => h.city === city);
  const wanted = query.trim().toLowerCase();
  const views = viewsFor(
    inCity.filter((h) => h.name.toLowerCase().includes(wanted)),
    filters,
  );

  return (
    <section aria-labelledby="city-heading" className="space-y-4">
      <HotelToolbar
        counts={counts}
        city={city}
        onCity={setPicked}
        rates={inCity.flatMap((h) => h.rates)}
        filters={filters}
        onFilters={setFilters}
        query={query}
        onQuery={setQuery}
      />
      <h2 id="city-heading" className="sr-only">
        {t(`calc.city.${city}`)}
      </h2>
      <p role="status" className="text-sm text-muted">
        {t('hotels.showing', { count: views.length, city: t(`calc.city.${city}`) })}
      </p>
      <ul className="space-y-4">
        {views.map((view) => (
          <HotelCard key={view.hotel.id} view={view} />
        ))}
      </ul>
    </section>
  );
}

export function HotelsPage() {
  const { t } = useTranslation();
  const hotels = usePublicHotels();
  return (
    <div className="space-y-8">
      <PageTitle title={t('hotels.title')} intro={t('hotels.intro')} />
      {hotels.status === 'loading' && <HotelsSkeleton label={t('site.loading')} />}
      {hotels.status === 'error' && <p role="alert">{t('site.loadError')}</p>}
      {hotels.status === 'ready' && hotels.data.items.length === 0 && <p>{t('hotels.none')}</p>}
      {hotels.status === 'ready' && hotels.data.items.length > 0 && (
        <HotelList items={hotels.data.items} />
      )}
      {hotels.status === 'ready' && (
        <UsdNote
          usdRate={hotels.data.items
            .map((h) => h.fromPerPerson?.usdRate ?? h.fromPerRoom?.usdRate)
            .find(Boolean)}
        />
      )}
      <p className="text-sm text-ink-2">{t('site.ratesNotice')}</p>
      <RequestQuoteLink topic="hotels" />
    </div>
  );
}
