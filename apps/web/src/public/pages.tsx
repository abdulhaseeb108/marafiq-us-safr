/** The public content pages (docs/01 section 3). The calculator lives in calculator/. */
import type { TFunction } from 'i18next';
import {
  BadgeCheck,
  CalendarDays,
  CarFront,
  ChevronRight,
  CircleHelp,
  ClipboardCheck,
  FileCheck,
  Hotel,
  Mail,
  MapPin,
  MapPinned,
  Plane,
  Search,
} from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { useCurrency } from './CurrencyContext';
import { SearchBar } from './home/SearchBar';
import { formatDay, ltr, money } from './format';
import { CONTACT } from './site';
import { Card, PageTitle, RequestQuoteLink, ReviewMarker, buttonSecondary, focusRing } from './ui';
import { usePublicConfig, usePublicHotels } from './usePublic';
import { cityWithCode, type PublicFromPrice, type PublicHotel } from '@marafiq/shared';

const STEPS = [
  { key: 1, Icon: CalendarDays },
  { key: 2, Icon: FileCheck },
  { key: 3, Icon: Mail },
] as const;

const SERVICES = [
  { key: 'umrah', Icon: MapPinned },
  { key: 'hotels', Icon: Hotel },
  { key: 'flights', Icon: Plane },
  { key: 'visa', Icon: ClipboardCheck },
  { key: 'transport', Icon: CarFront },
] as const;

const PROMISES = [
  { key: 1, Icon: BadgeCheck },
  { key: 2, Icon: CircleHelp },
  { key: 3, Icon: Search },
] as const;

const card = 'rounded-xl border border-slate-200 bg-white';

/** Distance to the Haram as the supplier states it, or "not stated". */
function distanceText(hotel: PublicHotel, t: TFunction, language: string): string {
  return (
    hotel.distanceNote ||
    (hotel.distanceMeters !== null
      ? t('hotels.distance', {
          meters: ltr(hotel.distanceMeters.toLocaleString('en-US'), language),
        })
      : t('hotels.distanceUnknown'))
  );
}

const CITIES = ['makkah', 'madinah'] as const;

/** Makkah and Madinah tiles, each opening that city's hotels. */
function Destinations() {
  const { t } = useTranslation();
  const hotels = usePublicHotels();
  return (
    <section aria-labelledby="destinations">
      <h2 id="destinations" className="text-2xl font-semibold tracking-tight sm:text-3xl">
        {t('home.destinationsTitle')}
      </h2>
      <p className="mt-1 text-slate-700">{t('home.destinationsIntro')}</p>
      <ul className="mt-4 grid gap-4 sm:grid-cols-2">
        {CITIES.map((city) => {
          const count =
            hotels.status === 'ready'
              ? hotels.data.items.filter((h) => h.city === city).length
              : null;
          return (
            <li key={city}>
              <Link
                to={`/hotels#city-${city}`}
                className={`flex min-h-32 items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 transition-colors hover:border-emerald-700 hover:bg-emerald-50/40 sm:min-h-36 sm:p-6 ${focusRing}`}
              >
                <span>
                  <span className="block text-xl font-semibold text-slate-900 sm:text-2xl">
                    {t(`calc.city.${city}`)}
                  </span>
                  {count !== null && (
                    <span className="mt-1 block text-sm text-slate-600">
                      {t('home.hotelCount', { count })}
                    </span>
                  )}
                </span>
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-slate-100 text-emerald-800">
                  <MapPin aria-hidden="true" className="size-5" />
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-5 shrink-0 text-slate-500 rtl:rotate-180"
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Up to four hotels with a published price, each with its source (CLAUDE.md rule 3). */
function FeaturedHotels() {
  const { t, i18n } = useTranslation();
  const hotels = usePublicHotels();
  if (hotels.status === 'error') return null;
  const priced =
    hotels.status === 'ready'
      ? hotels.data.items
          .filter((h) => !h.onRequestOnly && (h.fromPerPerson || h.fromPerRoom))
          .slice(0, 4)
      : [];
  if (hotels.status === 'ready' && priced.length === 0) return null;

  const bar = 'block rounded bg-slate-200 motion-safe:animate-pulse';
  return (
    <section aria-labelledby="featured" aria-busy={hotels.status === 'loading'}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id="featured" className="text-2xl font-semibold tracking-tight sm:text-3xl">
          {t('home.featuredTitle')}
        </h2>
        <Link
          to="/hotels"
          className={`rounded-sm font-semibold text-emerald-800 underline-offset-4 hover:underline ${focusRing}`}
        >
          {t('home.featuredAll')}
        </Link>
      </div>
      <p className="mt-1 text-slate-700">{t('home.featuredIntro')}</p>
      <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {hotels.status === 'loading'
          ? [0, 1, 2, 3].map((n) => (
              <li key={n} aria-hidden="true" className={`${card} overflow-hidden`}>
                <span className="block h-12 border-b border-slate-200 bg-slate-100 motion-safe:animate-pulse" />
                <span className="block space-y-2 p-4">
                  <span className={`${bar} h-5 w-3/4`} />
                  <span className={`${bar} h-4 w-1/2`} />
                  <span className={`${bar} h-10 w-full`} />
                </span>
              </li>
            ))
          : priced.map((hotel) => (
              <li key={hotel.id} className={`${card} flex flex-col overflow-hidden`}>
                <div className="flex h-12 items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 text-sm text-slate-700">
                  <Hotel aria-hidden="true" className="size-4 text-emerald-800" />
                  <span className="font-medium">{t(`calc.city.${hotel.city}`)}</span>
                </div>
                <div className="flex-1 space-y-1 p-4">
                  <h3 className="font-semibold" lang="en" dir="auto">
                    {hotel.name}
                  </h3>
                  <p className="text-sm text-slate-700">
                    {distanceText(hotel, t, i18n.language)} ·{' '}
                    {t(`hotels.transport.${hotel.transport}`)}
                  </p>
                  <div className="space-y-1 pt-2 text-sm">
                    {hotel.fromPerPerson && (
                      <FromPrice price={hotel.fromPerPerson} unit={t('hotels.perPersonNight')} />
                    )}
                    {!hotel.fromPerPerson && hotel.fromPerRoom && (
                      <FromPrice price={hotel.fromPerRoom} unit={t('hotels.perRoomNight')} />
                    )}
                    <p className="text-xs text-slate-600">
                      {t('hotels.ratesFor', {
                        from: formatDay(hotel.ratesFrom, i18n.language),
                        to: formatDay(hotel.ratesTo, i18n.language),
                      })}
                    </p>
                  </div>
                </div>
              </li>
            ))}
      </ul>
      <p className="mt-3 text-sm text-slate-700">{t('site.ratesNotice')}</p>
    </section>
  );
}

export function HomePage() {
  const { t } = useTranslation();
  return (
    <div className="space-y-12 sm:space-y-16">
      <div className="-mt-8">
        <section className="mx-[calc(50%_-_50vw)] bg-emerald-950 text-white">
          <div className="mx-auto max-w-7xl px-4 py-10 sm:py-14">
            <div className="max-w-4xl">
              <h1 className="text-3xl leading-tight font-semibold tracking-tight sm:text-5xl rtl:leading-[1.7]">
                {t('home.title')}
              </h1>
              <p className="mt-4 max-w-3xl text-base leading-7 text-emerald-50 sm:text-lg sm:leading-8">
                {t('home.intro')}
              </p>
            </div>
          </div>
        </section>
        <SearchBar />
        <p className="mt-3 text-sm text-slate-600">
          {t('home.searchMore')}{' '}
          <Link
            to="/umrah"
            className={`rounded-sm font-semibold text-emerald-800 underline ${focusRing}`}
          >
            {t('home.cta')}
          </Link>
        </p>
      </div>

      <section aria-labelledby="services">
        <h2 id="services" className="text-2xl font-semibold tracking-tight sm:text-3xl">
          {t('home.servicesTitle')}
        </h2>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {SERVICES.map(({ key, Icon }) => (
            <li key={key}>
              <Link
                to={`/${key}`}
                className={`flex h-full items-start gap-3 ${card} p-4 transition-colors hover:border-emerald-700 hover:bg-slate-50 lg:flex-col lg:p-5 ${focusRing}`}
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-800">
                  <Icon aria-hidden="true" className="size-5" />
                </span>
                <span>
                  <span className="font-semibold text-emerald-900">{t(`site.nav.${key}`)}</span>
                  <span className="mt-0.5 block text-sm text-slate-700">
                    {t(`home.service.${key}`)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <Destinations />
      <FeaturedHotels />

      <section aria-labelledby="how">
        <h2 id="how" className="text-2xl font-semibold tracking-tight sm:text-3xl">
          {t('home.howTitle')}
        </h2>
        <ol className="mt-4 grid gap-4 sm:grid-cols-3">
          {STEPS.map(({ key, Icon }) => (
            <li key={key} className={`${card} p-5`}>
              <div className="flex items-start justify-between">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-800 text-sm font-semibold text-white"
                >
                  {key}
                </span>
                <Icon aria-hidden="true" className="size-6 text-emerald-800" />
              </div>
              <h3 className="mt-3 font-semibold text-slate-900">
                <span className="sr-only">{key}. </span>
                {t(`home.stepTitle${key}`)}
              </h3>
              <p className="mt-1 text-sm text-slate-700">{t(`home.step${key}`)}</p>
            </li>
          ))}
        </ol>
      </section>

      <section
        aria-labelledby="honest"
        className="rounded-xl border border-slate-200 bg-white p-5 sm:p-7"
      >
        <h2 id="honest" className="text-2xl font-semibold tracking-tight sm:text-3xl">
          {t('home.honestTitle')}
        </h2>
        <ul className="mt-4 grid gap-4 md:grid-cols-3">
          {PROMISES.map(({ key, Icon }) => (
            <li key={key} className={`${card} p-4`}>
              <Icon aria-hidden="true" className="size-6 text-emerald-800" />
              <h3 className="mt-3 font-semibold text-slate-900">{t(`home.honestHead${key}`)}</h3>
              <p className="mt-1 text-sm text-slate-700">{t(`home.honest${key}`)}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function FromPrice({ price, unit }: { price: PublicFromPrice; unit: string }) {
  const { t, i18n } = useTranslation();
  const { primary } = useCurrency();
  const pkr = price.minorPKR === null ? null : money('PKR', price.minorPKR);
  const sar = price.minorSAR === null ? null : money('SAR', price.minorSAR);
  const [first, second] = primary === 'SAR' && sar ? [sar, pkr] : [pkr ?? sar, pkr ? sar : null];
  return (
    <p>
      <span className="font-semibold">
        {t('hotels.from', { price: ltr(first ?? '', i18n.language), unit })}
      </span>
      {second && <span className="text-slate-700"> ({second})</span>}
      <span className="block text-xs text-slate-600">
        {t('hotels.source', {
          supplier: ltr(price.supplierName, i18n.language),
          pack: ltr(price.packName, i18n.language),
          date: price.issueDate ? formatDay(price.issueDate, i18n.language) : '—',
        })}
      </span>
    </p>
  );
}

/**
 * Stands in for the hotel list while it loads: the same sections, card classes
 * and text sizes as the real list, so the notice and footer below it do not
 * jump when the hotels arrive (Lighthouse CLS). Height comes from the content,
 * not a fixed number, so it follows the font size and screen width.
 */
function HotelsSkeleton({ label }: { label: string }) {
  const bar = 'block rounded bg-slate-200 motion-safe:animate-pulse';
  return (
    <div aria-busy="true">
      <p role="status" className="sr-only">
        {label}
      </p>
      <div aria-hidden="true" className="space-y-6">
        {[0, 1].map((section) => (
          <div key={section}>
            <span className={`${bar} mb-3 h-7 w-32`} />
            <ul className="grid gap-3 sm:grid-cols-2">
              {[0, 1, 2, 3].map((card) => (
                <li key={card} className="rounded-lg border border-slate-200 bg-white p-4">
                  <span className={`${bar} h-6 w-3/4`} />
                  <span className={`${bar} mt-1 h-5 w-1/2`} />
                  <span className="mt-2 block space-y-1">
                    <span className={`${bar} h-5 w-2/3`} />
                    <span className={`${bar} h-4 w-1/2`} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function HotelCard({ hotel }: { hotel: PublicHotel }) {
  const { t, i18n } = useTranslation();
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-5 transition-colors hover:border-emerald-700 sm:p-6">
      <h3 className="text-lg font-semibold text-slate-950" lang="en" dir="auto">
        {hotel.name}
      </h3>
      <p className="text-sm text-slate-700">
        {distanceText(hotel, t, i18n.language)}
        {' · '}
        {t(`hotels.transport.${hotel.transport}`)}
      </p>
      <div className="mt-2 space-y-1 text-sm">
        {hotel.onRequestOnly && <p className="font-semibold">{t('calc.requestQuote')}</p>}
        {hotel.fromPerPerson && (
          <FromPrice price={hotel.fromPerPerson} unit={t('hotels.perPersonNight')} />
        )}
        {hotel.fromPerRoom && (
          <FromPrice price={hotel.fromPerRoom} unit={t('hotels.perRoomNight')} />
        )}
        <p className="text-xs text-slate-600">
          {t('hotels.ratesFor', {
            from: formatDay(hotel.ratesFrom, i18n.language),
            to: formatDay(hotel.ratesTo, i18n.language),
          })}
        </p>
      </div>
    </li>
  );
}

export function HotelsPage() {
  const { t } = useTranslation();
  const hotels = usePublicHotels();
  const { hash } = useLocation();
  // Opened from a city tile (/hotels#city-madinah): show that city once the list is in.
  useEffect(() => {
    if (hotels.status === 'ready' && hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hotels.status, hash]);
  return (
    <div className="space-y-6">
      <PageTitle title={t('hotels.title')} intro={t('hotels.intro')} />
      {hotels.status === 'loading' && <HotelsSkeleton label={t('site.loading')} />}
      {hotels.status === 'error' && <p role="alert">{t('site.loadError')}</p>}
      {hotels.status === 'ready' && hotels.data.items.length === 0 && <p>{t('hotels.none')}</p>}
      {hotels.status === 'ready' &&
        (['makkah', 'madinah'] as const).map((city) => {
          const list = hotels.data.items.filter((h) => h.city === city);
          if (list.length === 0) return null;
          return (
            <section key={city} aria-labelledby={`city-${city}`}>
              <h2
                id={`city-${city}`}
                className="mb-4 scroll-mt-32 text-2xl font-semibold tracking-tight sm:text-3xl"
              >
                {t(`calc.city.${city}`)}
              </h2>
              <ul className="grid gap-3 sm:grid-cols-2">
                {list.map((hotel) => (
                  <HotelCard key={hotel.id} hotel={hotel} />
                ))}
              </ul>
            </section>
          );
        })}
      <p className="text-sm text-slate-700">{t('site.ratesNotice')}</p>
      <RequestQuoteLink topic="hotels" />
    </div>
  );
}

export function FlightsPage() {
  const { t } = useTranslation();
  const config = usePublicConfig();
  const cities = config.status === 'ready' ? config.data.departureCities : [];
  return (
    <div className="space-y-6">
      <PageTitle title={t('flights.title')} intro={t('flights.intro')} />
      <Card>
        <p>{t('flights.estimates')}</p>
        {cities.length > 0 ? (
          <p className="mt-2 font-semibold">
            {cities.map((city) => cityWithCode(city)).join(' · ')}
          </p>
        ) : (
          config.status === 'ready' && <p className="mt-2">{t('flights.noEstimates')}</p>
        )}
        <p className="mt-3 text-sm text-slate-700">{t('flights.notAFare')}</p>
      </Card>
      <RequestQuoteLink topic="flights" />
    </div>
  );
}

export function VisaPage() {
  const { t } = useTranslation();
  const items = ['passport', 'photo', 'cnic', 'tickets', 'hotel', 'vaccination'] as const;
  return (
    <div className="space-y-6">
      <PageTitle title={t('visa.title')} intro={t('visa.intro')} />
      <Card title={t('visa.checklistTitle')}>
        <p className="mb-3">
          <ReviewMarker label="[CLIENT TO CONFIRM]" />
        </p>
        <ul className="list-disc space-y-2 ps-5">
          {items.map((item) => (
            <li key={item}>{t(`visa.items.${item}`)}</li>
          ))}
        </ul>
        <p className="mt-4 text-sm text-slate-700">{t('visa.noUpload')}</p>
      </Card>
      <p className="font-semibold">{t('visa.authority')}</p>
      <RequestQuoteLink topic="visa" />
    </div>
  );
}

export function TransportPage() {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      <PageTitle title={t('transport.title')} intro={t('transport.intro')} />
      <Card>
        <p>{t('transport.visaBus')}</p>
      </Card>
      <RequestQuoteLink topic="transport" />
    </div>
  );
}

const FAQ_KEYS = [
  'estimate',
  'requestQuote',
  'expiry',
  'change',
  'currency',
  'documents',
  'booking',
] as const;

export function FaqPage() {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      <PageTitle title={t('faq.title')} />
      <div className="space-y-3">
        {FAQ_KEYS.map((key) => (
          <details
            key={key}
            className="group rounded-lg border border-slate-200 bg-white transition-colors open:border-emerald-700"
          >
            <summary
              className={`cursor-pointer list-none rounded-2xl p-5 text-lg font-semibold tracking-tight ${focusRing}`}
            >
              {t(`faq.items.${key}.q`)}
            </summary>
            <p className="px-4 pb-4 text-slate-800">{t(`faq.items.${key}.a`)}</p>
          </details>
        ))}
      </div>
    </div>
  );
}

const POLICIES = ['privacy', 'terms', 'quote-terms'] as const;
type Policy = (typeof POLICIES)[number];
const POLICY_KEY: Record<Policy, string> = {
  privacy: 'privacy',
  terms: 'terms',
  'quote-terms': 'quoteTerms',
};

export function PolicyPage() {
  const { t } = useTranslation();
  const { policy } = useParams();
  if (!POLICIES.includes(policy as Policy)) return <Navigate to="/" replace />;
  const key = POLICY_KEY[policy as Policy];
  return (
    <div className="max-w-3xl space-y-6">
      <PageTitle title={t(`site.policies.${key}`)} />
      <Card>
        <p className="mb-3">
          <ReviewMarker label="[LEGAL REVIEW NEEDED]" />
        </p>
        <p>{t(`policy.${key}`)}</p>
        <p className="mt-3 text-sm text-slate-700">{t('policy.placeholder')}</p>
      </Card>
    </div>
  );
}

function ContactLine({
  label,
  value,
  href,
}: {
  label: string;
  value: string | null;
  href?: string;
}) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="font-semibold">{label}:</dt>
      <dd>
        {value === null ? (
          <ReviewMarker label="[CLIENT TO PROVIDE]" />
        ) : href ? (
          <a className={`underline ${focusRing}`} href={href} dir="ltr">
            {value}
          </a>
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

export function ContactPage() {
  const { t } = useTranslation();
  const config = usePublicConfig();
  return (
    <div className="space-y-6">
      <PageTitle title={t('contact.title')} intro={t('contact.intro')} />
      <Card>
        <dl className="space-y-2">
          <ContactLine
            label={t('contact.phone')}
            value={CONTACT.phone}
            href={CONTACT.phone ? `tel:${CONTACT.phone}` : undefined}
          />
          <ContactLine
            label={t('contact.whatsapp')}
            value={CONTACT.whatsapp}
            href={
              CONTACT.whatsapp ? `https://wa.me/${CONTACT.whatsapp.replace(/\D/g, '')}` : undefined
            }
          />
          <ContactLine
            label={t('contact.email')}
            value={CONTACT.email}
            href={CONTACT.email ? `mailto:${CONTACT.email}` : undefined}
          />
          <ContactLine label={t('contact.address')} value={CONTACT.address} />
          <ContactLine label={t('contact.hours')} value={CONTACT.hours} />
        </dl>
        {config.status === 'ready' && config.data.responseTimeText && (
          <p className="mt-4 text-sm text-slate-700">{config.data.responseTimeText}</p>
        )}
      </Card>
      <div className="flex flex-wrap gap-3">
        <RequestQuoteLink topic="contact" />
        <Link to="/umrah" className={buttonSecondary}>
          {t('home.cta')}
        </Link>
      </div>
    </div>
  );
}
