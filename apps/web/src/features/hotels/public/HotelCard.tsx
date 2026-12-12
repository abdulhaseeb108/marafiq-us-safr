import type { PublicFromPrice } from '@marafiq/shared';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useCurrency } from '../../../components/CurrencyContext';
import { buttonPrimary, focusRing } from '../../../components/public-ui';
import { ltr, priceText } from '../../../lib/format';
import { ROOM_TYPES, amountOf, type HotelView } from './hotel-view';
import { PackRate, RequestPriceLink } from './PackRate';

/**
 * No photo has been supplied for the hotel. A drawing, so it is not taken for the building;
 * what is known about the hotel is written over it.
 */
function HotelPhoto({ badges }: { badges: string[] }) {
  return (
    <div className="relative flex min-h-36 items-center justify-center self-stretch bg-paper-3 text-muted">
      <ul className="absolute start-2 top-2 flex flex-col items-start gap-1">
        {badges.map((badge) => (
          <li key={badge} className="rounded-full bg-paper-2 px-2 py-1 text-xs text-ink">
            {badge}
          </li>
        ))}
      </ul>
      <svg
        aria-hidden="true"
        viewBox="0 0 48 48"
        className="mt-8 size-14"
        fill="none"
        stroke="currentColor"
      >
        <path d="M10 42V12l14-6 14 6v30M4 42h40M20 42v-8h8v8" strokeWidth="2" />
        <path d="M16 18h4M28 18h4M16 26h4M28 26h4" strokeWidth="3" />
      </svg>
    </div>
  );
}

function Headline({ price, unit }: { price: PublicFromPrice; unit: string }) {
  const { t, i18n } = useTranslation();
  const { primary } = useCurrency();
  // One figure, in the currency chosen in the header.
  const { first } = priceText(primary, {
    sar: price.minorSAR,
    pkr: price.minorPKR,
    usdRate: price.usdRate,
  });
  // The sentence is split around the price so the figure can be large in either language.
  const [before, after] = t('hotels.from', { price: '|', unit }).split('|');
  return (
    <p className="text-sm text-muted">
      {before}
      <span className="block text-2xl font-bold text-ink">{ltr(first, i18n.language)}</span>
      {after}
    </p>
  );
}

/** The room prices of the shown pack; blank cells are left to the details below. */
function RoomPrices({ view }: { view: HotelView }) {
  const { t, i18n } = useTranslation();
  const { primary } = useCurrency();
  const { rate } = view;
  if (!rate) return null;
  const usdRate = view.price?.usdRate;
  const boxes = ROOM_TYPES.flatMap((type) => {
    const amount = amountOf(rate, type);
    return amount ? [{ type, amount }] : [];
  });
  if (boxes.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {boxes.map(({ type, amount }) => (
        <li
          key={type}
          className={`rounded-lg border px-3 py-2 ${
            type === view.roomType ? 'border-accent bg-paper-3' : 'border-rule'
          }`}
        >
          <span className="block text-xs text-ink-2">{t(`hotels.short.${type}`)}</span>
          <span className="block text-sm font-semibold">
            {ltr(
              priceText(primary, { sar: amount.minorSAR, pkr: amount.minorPKR, usdRate }).first,
              i18n.language,
            )}
          </span>
          <span className="block text-xs text-muted">
            {t(type === 'room' ? 'hotels.unitRoom' : 'hotels.unitPerson')}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function HotelCard({ view }: { view: HotelView }) {
  const { t, i18n } = useTranslation();
  const { hotel, price } = view;
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <li className="grid overflow-hidden rounded-2xl border border-rule bg-paper-2 sm:grid-cols-[11rem_1fr] lg:grid-cols-[13rem_1fr_13rem]">
      <HotelPhoto
        badges={[
          ...(hotel.distanceMeters !== null
            ? [
                t('hotels.badgeDistance', {
                  meters: ltr(hotel.distanceMeters.toLocaleString('en-US'), i18n.language),
                }),
              ]
            : []),
          ...(hotel.transport !== 'unknown' ? [t(`hotels.badge.${hotel.transport}`)] : []),
        ]}
      />
      <div className="min-w-0 space-y-3 p-4">
        <h3 className="text-xl" lang="en" dir="auto">
          {hotel.name}
        </h3>
        <p className="text-sm text-ink-2">
          {hotel.distanceNote ||
            (hotel.distanceMeters !== null
              ? t('hotels.distance', {
                  meters: ltr(hotel.distanceMeters.toLocaleString('en-US'), i18n.language),
                })
              : t('hotels.distanceUnknown'))}
          {' · '}
          {t(`hotels.transport.${hotel.transport}`)}
        </p>
        {!hotel.onRequestOnly && <RoomPrices view={view} />}
      </div>
      <div className="flex flex-col items-start gap-3 p-4 sm:col-start-2 lg:col-start-3 lg:items-stretch lg:border-s lg:border-rule lg:text-end">
        {hotel.onRequestOnly ? (
          <>
            <p className="font-semibold">{t('hotels.priceOnRequest')}</p>
            {hotel.rates[0] && <RequestPriceLink hotel={hotel} rate={hotel.rates[0]} />}
          </>
        ) : (
          <>
            {price && (
              <Headline
                price={price}
                unit={t(view.perRoom ? 'hotels.perRoomNight' : 'hotels.perPersonNight')}
              />
            )}
            <Link to={`/umrah?${hotel.city}Hotel=${hotel.id}`} className={buttonPrimary}>
              {t('hotels.calculate')}
              <span aria-hidden="true" className="ms-2 rtl:-scale-x-100">
                →
              </span>
            </Link>
          </>
        )}
        {hotel.rates.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen(!open)}
            className={`min-h-11 self-start text-sm font-medium text-accent-text underline underline-offset-4 lg:self-center ${focusRing}`}
          >
            {t('hotels.details')}
          </button>
        )}
      </div>
      {/* An on-request card repeats nothing until asked; the others keep their prices in the page. */}
      {(open || !hotel.onRequestOnly) && hotel.rates.length > 0 && (
        <ul
          id={detailsId}
          hidden={!open}
          className={`gap-2 border-t border-rule p-4 sm:col-span-2 sm:grid-cols-2 lg:col-span-3 ${
            open ? 'grid' : ''
          }`}
        >
          {hotel.rates.map((r) => (
            <PackRate key={r.packageId} hotel={hotel} rate={r} />
          ))}
        </ul>
      )}
    </li>
  );
}
