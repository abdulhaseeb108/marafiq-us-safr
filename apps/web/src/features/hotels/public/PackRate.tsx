import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { PublicAmount, PublicHotel, PublicHotelRate } from '@marafiq/shared';
import { useCurrency } from '../../../components/CurrencyContext';
import { buttonSecondary } from '../../../components/public-ui';
import { formatDay, ltr, priceText } from '../../../lib/format';

/** One price from the sheet, in the currency chosen in the header; blank cells say so. */
function AmountLine({
  label,
  amount,
  usdRate,
}: {
  label: string;
  amount: PublicAmount | null;
  usdRate?: string;
}) {
  const { t, i18n } = useTranslation();
  const { primary } = useCurrency();
  const text = amount
    ? priceText(primary, { sar: amount.minorSAR, pkr: amount.minorPKR, usdRate })
    : null;
  return (
    <div className="flex flex-wrap justify-between gap-x-3">
      <dt>{label}</dt>
      <dd className="font-semibold">
        {text ? (
          ltr(text.first, i18n.language)
        ) : (
          <span className="font-normal text-muted">{t('hotels.notPrinted')}</span>
        )}
      </dd>
    </div>
  );
}

/** Asks for the price of a pack the sheet marks ON BOOKING. */
export function RequestPriceLink({ hotel, rate }: { hotel: PublicHotel; rate: PublicHotelRate }) {
  const { t } = useTranslation();
  const query = new URLSearchParams({
    topic: 'hotels',
    hotel: hotel.id,
    pack: rate.packageId,
    from: rate.nightFrom,
    to: rate.nightTo,
  });
  return (
    <Link
      to={`/request-quote?${query.toString()}`}
      aria-label={t('hotels.requestPriceFor', { hotel: hotel.name })}
      className={buttonSecondary}
    >
      {t('hotels.requestPrice')}
    </Link>
  );
}

/**
 * The prices of one pack exactly as the sheet prints them: four per-person sharing prices and
 * the whole-room price, each in its own line. A pack the sheet marks ON BOOKING shows no amount,
 * only "Price on request" and a way to ask for the price.
 */
export function PackRate({ hotel, rate }: { hotel: PublicHotel; rate: PublicHotelRate }) {
  const { t, i18n } = useTranslation();
  const usdRate = hotel.fromPerPerson?.usdRate ?? hotel.fromPerRoom?.usdRate;
  return (
    <li className="rounded-md border border-rule p-3">
      <p className="text-xs text-muted">
        {t('hotels.packLine', {
          pack: ltr(rate.packName, i18n.language),
          from: formatDay(rate.nightFrom, i18n.language),
          to: formatDay(rate.nightTo, i18n.language),
        })}
        {' · '}
        {t('hotels.source', {
          supplier: ltr(rate.supplierName, i18n.language),
          pack: ltr(rate.packName, i18n.language),
          date: rate.issueDate ? formatDay(rate.issueDate, i18n.language) : '—',
        })}
      </p>
      {rate.status === 'on_request' ? (
        <div className="mt-2 space-y-2">
          <p className="text-base font-semibold">{t('hotels.priceOnRequest')}</p>
          <p className="text-xs text-ink-2">{t('hotels.onRequestNote')}</p>
          <RequestPriceLink hotel={hotel} rate={rate} />
        </div>
      ) : (
        <dl className="mt-2 space-y-1">
          {rate.basis === 'per_person' &&
            (['quint', 'quad', 'triple', 'double'] as const).map((key) => (
              <AmountLine
                key={key}
                label={t(`hotels.sharing.${key}`)}
                amount={rate.perPerson[key]}
                usdRate={usdRate}
              />
            ))}
          <AmountLine
            label={rate.basis === 'per_room' ? t('hotels.roomOnly') : t('hotels.room')}
            amount={rate.room}
            usdRate={usdRate}
          />
        </dl>
      )}
    </li>
  );
}
