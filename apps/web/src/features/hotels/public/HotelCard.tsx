import type { PublicFromPrice } from '@marafiq/shared';
import { ArrowRight } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useCurrency } from '../../../components/CurrencyContext';
import { buttonPrimary, focusRing } from '../../../components/public-ui';
import { ltr, priceText } from '../../../lib/format';
import { photoFor, type HotelPhotoSource } from './hotel-photos';
import { ROOM_TYPES, amountOf, type HotelView } from './hotel-view';
import { PackRate, RequestPriceLink } from './PackRate';

/**
 * A photo of the city, not of this hotel: the page says so and credits it once, below the
 * list. What is known about the hotel is written over it.
 */
function HotelPhoto({ photo, badges }: { photo: HotelPhotoSource; badges: string[] }) {
  return (
    <div className="relative min-h-44 self-stretch bg-paper-3">
      <img
        src={photo.src}
        alt=""
        loading="lazy"
        decoding="async"
        className="absolute inset-0 size-full object-cover"
      />
      <ul className="absolute start-2 top-2 flex flex-col items-start gap-1">
        {badges.map((badge) => (
          <li key={badge} className="rounded-full bg-paper-2 px-2 py-1 text-xs text-ink">
            {badge}
          </li>
        ))}
      </ul>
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

export function HotelCard({ view, position }: { view: HotelView; position: number }) {
  const { t, i18n } = useTranslation();
  const { hotel, price } = view;
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <li className="grid overflow-hidden rounded-2xl border border-rule bg-paper-2 sm:grid-cols-[11rem_1fr] lg:grid-cols-[13rem_1fr_13rem]">
      <HotelPhoto
        photo={photoFor(hotel.city, position)}
        badges={[
          ...(hotel.distanceMeters !== null
            ? [
                t('hotels.badgeDistance', {
                  meters: ltr(hotel.distanceMeters.toLocaleString('en-US'), i18n.language),
                }),
              ]
            : // With no figure, the supplier's own wording is the only distance there is.
              hotel.distanceNote
              ? [hotel.distanceNote]
              : []),
          ...(hotel.transport !== 'unknown' ? [t(`hotels.badge.${hotel.transport}`)] : []),
        ]}
      />
      <div className="min-w-0 space-y-3 p-4">
        <h3 className="text-xl" lang="en" dir="auto">
          {hotel.name}
        </h3>
        <p className="text-sm text-ink-2">{t(`hotels.transport.${hotel.transport}`)}</p>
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
            <Link
              to={`/umrah?${hotel.city}Hotel=${hotel.id}`}
              className={`${buttonPrimary} whitespace-nowrap`}
            >
              {t('hotels.calculate')}
              <ArrowRight className="ms-2 size-4.5 rtl:-scale-x-100" />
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
