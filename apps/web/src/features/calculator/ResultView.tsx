/**
 * The estimate screen (docs/01 section 4, output). Every price shows supplier,
 * pack, sheet issue date and currency; missing pieces say "Request a quote"
 * and are not in the totals; partial totals are labelled.
 */
import {
  cityWithCode,
  type CalculationResult,
  type FlightLine,
  type HotelLine,
  type LineItem,
  type VisaLine,
} from '@marafiq/shared';
import { forwardRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useCurrency } from '../../components/CurrencyContext';
import { UsdNote } from '../../components/UsdNote';
import { addDays, formatDay, formatMoment, ltr, money, priceText } from '../../lib/format';
import { PENDING_TRIP_KEY } from '../../lib/site';
import { buttonPrimary, buttonSecondary } from '../../components/public-ui';
import { noteText } from './notes';
import { estimateText } from './shareText';

function Amount({
  sar,
  pkr,
  usdRate,
  strong = false,
}: {
  sar: number;
  pkr: number;
  usdRate: string | undefined;
  strong?: boolean;
}) {
  const { primary } = useCurrency();
  const { first, second } = priceText(primary, { sar, pkr, usdRate });
  return (
    // ms-auto keeps the figures at the end edge when they wrap under their label.
    <span className="ms-auto text-end tabular-nums">
      <span className={strong ? 'block text-3xl font-medium' : 'block font-semibold'}>
        <bdi dir="ltr">{first}</bdi>
      </span>
      <span className="block text-sm text-muted">
        <bdi dir="ltr">{second}</bdi>
      </span>
    </span>
  );
}

/** "low to high" in the reader's language: words keep the order clear in Urdu too. */
function usePriceRange() {
  const { t, i18n } = useTranslation();
  return (lowMinorPKR: number, highMinorPKR: number) =>
    t('calc.priceRange', {
      low: ltr(money('PKR', lowMinorPKR), i18n.language),
      high: ltr(money('PKR', highMinorPKR), i18n.language),
    });
}

function Source({ line }: { line: HotelLine | VisaLine }) {
  const { t, i18n } = useTranslation();
  return (
    <p className="text-xs text-muted">
      {t(line.source.issueDate ? 'calc.source' : 'calc.sourceNoDate', {
        supplier: ltr(line.source.supplierName, i18n.language),
        pack: ltr(line.source.packName, i18n.language),
        packDates: t('calc.dateRange', {
          from: formatDay(line.source.nightFrom, i18n.language),
          to: formatDay(line.source.nightTo, i18n.language),
        }),
        date: line.source.issueDate ? formatDay(line.source.issueDate, i18n.language) : '',
      })}
    </p>
  );
}

function HotelRow({ line }: { line: HotelLine }) {
  const { t, i18n } = useTranslation();
  // The guest leaves the morning after the last night.
  const dates = t('calc.stayDates', {
    checkIn: formatDay(line.firstNight, i18n.language),
    checkOut: formatDay(addDays(line.lastNight, 1), i18n.language),
  });
  const unit = ltr(money('SAR', line.unitMinorSAR), i18n.language);
  const rooms = t('calc.roomCount', { count: line.rooms });
  return (
    <>
      <p className="font-semibold">
        <span lang="en" dir="auto">
          {line.hotelName}
        </span>{' '}
        <span className="font-normal text-ink-2">({t(`calc.city.${line.city}`)})</span>
      </p>
      <p className="text-sm">{t('calc.nightsOn', { count: line.nights, dates })}</p>
      <p className="text-sm">
        {line.basis === 'per_person'
          ? t('calc.perPersonLine', {
              occupancy: t(`calc.occupancy.${line.occupancy}`),
              persons: line.persons,
              rooms,
              unit,
            })
          : t('calc.perRoomLine', { rooms, unit })}
      </p>
      <Source line={line} />
    </>
  );
}

function VisaRow({ line }: { line: VisaLine }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      <p className="font-semibold">{t(`calc.visaLine.${line.visa}`)}</p>
      <p className="text-sm">
        {t('calc.visaUnits', {
          persons: line.persons,
          unit: ltr(money('SAR', line.unitMinorSAR), i18n.language),
        })}
      </p>
      <Source line={line} />
    </>
  );
}

function FlightRow({ line }: { line: FlightLine }) {
  const { t, i18n } = useTranslation();
  const range = usePriceRange();
  return (
    <>
      <p className="font-semibold">
        {t('calc.flightLine', {
          city: ltr(cityWithCode(line.originCity), i18n.language),
          airport: ltr(line.destination, i18n.language),
        })}
      </p>
      <p className="text-sm">
        {t('calc.flightUnits', {
          adults: t('calc.adultCount', { count: line.adults }),
          range: range(line.lowPerAdultMinorPKR, line.highPerAdultMinorPKR),
        })}
      </p>
      <p className="text-xs text-muted">
        {t('calc.flightSource', { date: formatDay(line.validTo, i18n.language) })}
      </p>
    </>
  );
}

function LineRow({ line, usdRate }: { line: LineItem; usdRate: string | undefined }) {
  const range = usePriceRange();
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-rule py-3 last:border-b-0">
      <div className="min-w-0 flex-1 basis-56">
        {line.kind === 'hotel' && <HotelRow line={line} />}
        {line.kind === 'visa' && <VisaRow line={line} />}
        {line.kind === 'flight' && <FlightRow line={line} />}
      </div>
      {line.kind === 'flight' ? (
        <span className="ms-auto text-end font-semibold tabular-nums">
          {range(line.lowMinorPKR, line.highMinorPKR)}
        </span>
      ) : (
        <Amount sar={line.amountMinorSAR} pkr={line.amountMinorPKR} usdRate={usdRate} />
      )}
    </li>
  );
}

/** The trip changed after pricing: say so, and do not let the old figures be sent on. */
function StaleNote({ id }: { id?: string }) {
  const { t } = useTranslation();
  return (
    <p id={id} className="rounded-md bg-note-bg px-3 py-2 font-semibold text-note">
      {t('calc.stale')}
    </p>
  );
}

export const ResultView = forwardRef<
  HTMLHeadingElement,
  { result: CalculationResult; stale?: boolean }
>(function ResultView({ result, stale = false }, headingRef) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const range = usePriceRange();
  const partial = result.missing.length > 0;
  const { totals } = result;
  const held = { disabled: stale, 'aria-describedby': stale ? 'result-stale' : undefined };

  function requestQuote() {
    try {
      window.sessionStorage.setItem(PENDING_TRIP_KEY, JSON.stringify(result));
    } catch {
      // Without storage the form still works; the trip is just not attached.
    }
    void navigate('/request-quote?topic=umrah');
  }

  const shareText = () =>
    estimateText(result, i18n.getFixedT('en'), t('calc.shareTitle', { lng: 'en' }));

  async function copyText() {
    try {
      await navigator.clipboard.writeText(shareText());
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  function openWhatsapp() {
    window.open(`https://wa.me/?text=${encodeURIComponent(shareText())}`, '_blank', 'noopener');
  }

  return (
    <section aria-labelledby="result-title" className="space-y-5">
      <h2
        id="result-title"
        ref={headingRef}
        tabIndex={-1}
        className="scroll-mt-4 text-xl font-bold sm:text-2xl"
      >
        {t('calc.resultTitle')}
      </h2>

      <div role="status">{stale && <StaleNote id="result-stale" />}</div>

      <div className="well rounded-[18px] bg-paper-2 p-5 sm:p-8">
        {partial && (
          <p className="mb-3 rounded-md bg-note-bg px-3 py-2 font-semibold text-note">
            {t('calc.partialLabel')}
          </p>
        )}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="font-semibold">{partial ? t('calc.totalPartial') : t('calc.total')}</p>
          <Amount
            sar={totals.groupMinorSAR}
            pkr={totals.groupMinorPKR}
            usdRate={result.fx.usdRate}
            strong
          />
        </div>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3 border-t border-rule pt-2">
          <p>{t('calc.perPerson', { count: totals.payingPersons })}</p>
          <Amount
            sar={totals.perPersonMinorSAR}
            pkr={totals.perPersonMinorPKR}
            usdRate={result.fx.usdRate}
          />
        </div>
        {totals.range && (
          <div className="mt-2 flex flex-wrap items-start justify-between gap-x-3 gap-y-1 border-t border-rule pt-2">
            <p className="font-semibold">{t('calc.withFlight')}</p>
            <div className="ms-auto text-end tabular-nums">
              <p className="font-semibold">
                {range(totals.range.groupLowMinorPKR, totals.range.groupHighMinorPKR)}
              </p>
              <p className="text-sm text-ink-2">
                {t('calc.withFlightPerPerson', {
                  range: range(
                    totals.range.perPersonLowMinorPKR,
                    totals.range.perPersonHighMinorPKR,
                  ),
                })}
              </p>
            </div>
          </div>
        )}
        <p className="mt-3 text-sm font-semibold">{t('site.ratesNotice')}</p>
        <p className="text-sm">
          {t('calc.expires', { at: formatMoment(result.expiresAt, i18n.language) })}
        </p>
        <p className="text-xs text-muted">
          {t('calc.fxUsed', {
            rate: ltr(`1 SAR = PKR ${result.fx.rate}`, i18n.language),
            at: formatMoment(result.calculatedAt, i18n.language),
          })}
        </p>
        <UsdNote usdRate={result.fx.usdRate} />
      </div>

      {result.lineItems.length > 0 && (
        <div>
          <h3 className="mb-1 text-lg font-semibold">{t('calc.lineItems')}</h3>
          <ul className="surface px-5">
            {result.lineItems.map((line, index) => (
              <LineRow key={index} line={line} usdRate={result.fx.usdRate} />
            ))}
          </ul>
        </div>
      )}

      {partial && (
        <div>
          <h3 className="mb-1 text-lg font-semibold">{t('calc.missingTitle')}</h3>
          <ul className="space-y-2 rounded-[18px] border border-note/50 bg-note-bg p-4">
            {result.missing.map((item, index) => (
              <li key={index} className="flex flex-wrap justify-between gap-x-4">
                <span>{noteText(t, i18n.language, item)}</span>
                <span className="font-semibold">
                  {item.code === 'hotel_on_request'
                    ? t('hotels.priceOnRequest')
                    : t('calc.requestQuote')}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <h3 className="mb-1 text-lg font-semibold">{t('calc.assumptions')}</h3>
          <ul className="list-disc space-y-1 ps-5 text-sm">
            {result.assumptions.map((note, index) => (
              <li key={index}>{noteText(t, i18n.language, note)}</li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="mb-1 text-lg font-semibold">{t('calc.exclusions')}</h3>
          <ul className="list-disc space-y-1 ps-5 text-sm">
            {result.exclusions.map((note, index) => (
              <li key={index}>{noteText(t, i18n.language, note)}</li>
            ))}
          </ul>
        </div>
      </div>

      <div className="space-y-2 print:hidden">
        {stale && <StaleNote />}
        <button type="button" onClick={requestQuote} {...held} className={buttonPrimary}>
          {t('site.requestQuote')}
        </button>
        <p className="text-sm text-ink-2">{t('calc.requestHelp')}</p>
        <div className="flex flex-wrap gap-2 pt-3">
          <button type="button" onClick={openWhatsapp} {...held} className={buttonSecondary}>
            {t('calc.shareWhatsapp')}
          </button>
          <button
            type="button"
            onClick={() => void copyText()}
            {...held}
            className={buttonSecondary}
          >
            {t('calc.shareCopy')}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            {...held}
            className={buttonSecondary}
          >
            {t('calc.sharePrint')}
          </button>
        </div>
        <p
          role="status"
          className={`text-sm ${copyState === 'failed' ? 'text-note' : 'text-accent-text'}`}
        >
          {copyState === 'copied' && t('calc.shareCopied')}
          {copyState === 'failed' && t('calc.shareCopyFailed')}
        </p>
      </div>
    </section>
  );
});
