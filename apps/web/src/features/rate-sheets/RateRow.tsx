import { type HotelRateView, type HotelView, type ValidationIssue } from '@marafiq/shared';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { NameDecisionPanel } from './NameDecisionPanel';
import { RowHistory } from './RowHistory';
import { SourceEvidence } from './SourceEvidence';
import { Button, Note } from '../../components/admin-ui';
import { AmountInput } from './AmountInput';
import { IssueList, KeptNote } from './pack-parts';
import { LOW_CONFIDENCE, MODES, OCCUPANCIES, listedAs, type Act } from './pack-values';
import { type HotelLinking } from './useHotelLinking';

/** Checks that staff clear by comparing the row with the original and accepting it. */
const ACCEPTABLE = ['figure_from_other_page', 'shared_name_on_own_row', 'figure_not_corroborated'];

/** One hotel row of a pack: its name, hotel link, prices and what is wrong with it. */
export function RateRow({
  rate,
  issues,
  hotels,
  expectedRevision,
  editable,
  blocked,
  locked,
  busy,
  refusals,
  act,
  patchRate,
  linking,
}: {
  rate: HotelRateView;
  issues: { blocking: ValidationIssue[]; warnings: ValidationIssue[] } | undefined;
  hotels: HotelView[];
  expectedRevision: number;
  editable: boolean;
  blocked: boolean;
  locked: boolean;
  busy: boolean;
  refusals: number;
  act: Act;
  patchRate: (rate: HotelRateView, body: object) => ReturnType<Act>;
  linking: HotelLinking;
}) {
  const { t } = useTranslation();
  const {
    mapTo,
    setMapTo,
    weakMatch,
    setWeakMatch,
    weakPrompt,
    staffPriceFor,
    setStaffPriceFor,
    addHotels,
    mapHotel,
    cancelWeakMatch,
  } = linking;
  const unsure = rate.confidence < LOW_CONFIDENCE && !rate.edited;
  const cityHotels = hotels.filter((hotel) => hotel.city === rate.printed.city);
  // Adding a name that is already listed is refused, so that hotel is offered.
  const listed = listedAs(cityHotels, rate.printed.name);
  const chosen = mapTo[rate.id] ?? listed?.id ?? rate.suggestedHotelId ?? '';
  // A name joined by "/" cannot be added as one hotel; each part is added alone.
  const names = rate.nameDecision?.names ?? [];
  const joined = names.length > 1;
  const toAdd = names.filter((part) => !listedAs(cityHotels, part));
  const name = rate.hotelName ?? rate.printed.name;
  const blockingCount = issues?.blocking.length ?? 0;
  const warningCount = issues?.warnings.length ?? 0;
  const border = blockingCount
    ? 'border-red-400 bg-red-50'
    : warningCount || unsure
      ? 'border-amber-400'
      : 'border-slate-200';
  const hotel = hotels.find((h) => h.id === rate.hotelId);
  const status = blockingCount
    ? {
        tone: 'bg-red-100 text-red-900',
        text: t('admin.pack.blockingCount', { count: blockingCount }),
      }
    : warningCount || unsure || !rate.hotelId
      ? {
          tone: 'bg-amber-100 text-amber-900',
          text: warningCount
            ? t('admin.pack.warningCount', { count: warningCount })
            : t('admin.pack.rowCheck'),
        }
      : { tone: 'bg-emerald-100 text-emerald-900', text: t('admin.pack.rowOk') };
  return (
    <li
      id={`rate-${rate.id}`}
      tabIndex={-1}
      aria-labelledby={`rate-name-${rate.id}`}
      className={`rounded-lg border bg-white p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 ${border}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p id={`rate-name-${rate.id}`} className="font-semibold">
            {name}
          </p>
          <p className="text-sm text-slate-700">
            {t(`admin.hotels.cities.${rate.printed.city}`)}
            {typeof hotel?.distanceMeters === 'number' && <> · {hotel.distanceMeters}m</>}
            {hotel && hotel.transport !== 'unknown' && (
              <> · {t(`admin.hotels.transports.${hotel.transport}`)}</>
            )}
            {rate.hotelName && rate.hotelName !== rate.printed.name && (
              <span dir="ltr"> · {t('admin.pack.printedAs', { name: rate.printed.name })}</span>
            )}
            {rate.printed.sourceSpelling && (
              <span dir="ltr">
                {' '}
                ·{' '}
                {t('admin.pack.sourceSpelling', {
                  name: rate.printed.sourceSpelling,
                })}
              </span>
            )}
            {rate.printed.sourceText && (
              <span dir="ltr">
                {' '}
                · {t('admin.pack.sourceText', { name: rate.printed.sourceText })}
              </span>
            )}
            {rate.edited && (
              <span className="ms-2 rounded bg-sky-100 px-2 py-0.5 text-xs text-sky-900">
                {t('admin.pack.edited')}
              </span>
            )}
            {unsure && (
              <span className="ms-2 rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900">
                {t('admin.pack.unsure')}
              </span>
            )}
          </p>
        </div>
        <label className="block text-xs">
          <span className="sr-only">{t('admin.pack.mode')}</span>
          <select
            aria-label={t('admin.pack.modeFor', { name })}
            disabled={locked}
            value={rate.pricingMode}
            onChange={(e) => {
              // A row the sheet marks ON BOOKING gets a price only through the
              // staff-price form, which asks for a reason (the server insists).
              if (
                rate.sourceEvidence?.derivedMode === 'on_request' &&
                e.target.value !== 'on_request'
              ) {
                setStaffPriceFor(rate.id);
                return;
              }
              void patchRate(rate, { pricingMode: e.target.value });
            }}
            className="min-h-11 w-full rounded-md border border-slate-400 bg-white px-2 text-base disabled:bg-slate-100 sm:w-auto sm:text-sm"
          >
            {MODES.map((mode) => (
              <option key={mode} value={mode}>
                {t(`admin.pack.modes.${mode}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {issues && (blockingCount > 0 || warningCount > 0) && (
        <div className="mt-2 space-y-1">
          <IssueList issues={issues.blocking} tone="red" hints={editable} />
          <IssueList issues={issues.warnings} tone="amber" hints={editable} />
        </div>
      )}
      {rate.pricingMode !== 'on_request' ? (
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {OCCUPANCIES.map((key) => (
            <label key={key} className="text-sm">
              <span className="block font-medium">{t(`admin.pack.occupancy.${key}`)}</span>
              <AmountInput
                suffix="SAR"
                refusals={refusals}
                label={t('admin.pack.amountFor', {
                  column: t(`admin.pack.occupancy.${key}`),
                  name,
                })}
                value={rate.perPersonMinor[key]}
                printed={rate.extracted?.cells?.[key]}
                disabled={locked}
                flagged={unsure}
                onCommit={(minor) => void patchRate(rate, { perPersonMinor: { [key]: minor } })}
              />
            </label>
          ))}
          <label className="text-sm">
            <span className="block font-medium">{t('admin.pack.room')}</span>
            <AmountInput
              suffix="SAR"
              refusals={refusals}
              label={t('admin.pack.amountFor', {
                column: t('admin.pack.room'),
                name,
              })}
              value={rate.roomPriceMinor}
              disabled={locked}
              flagged={unsure}
              onCommit={(minor) => void patchRate(rate, { roomPriceMinor: minor })}
            />
          </label>
        </div>
      ) : (
        <p className="mt-3 text-sm text-slate-700">{t('admin.pack.modes.on_request')}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${status.tone}`}>
          {status.text}
        </span>
        {editable && (
          <Button
            variant="secondary"
            disabled={blocked}
            aria-label={t('admin.pack.removeRowFor', { name })}
            onClick={() =>
              void act(() =>
                api(`/admin/hotel-rates/${rate.id}?expectedRevision=${expectedRevision}`, {
                  method: 'DELETE',
                }),
              )
            }
          >
            {t('admin.pack.removeRow')}
          </Button>
        )}
      </div>

      {!rate.hotelId && editable && joined && rate.nameDecision?.canDecide && (
        <div className="mt-3 rounded-md bg-red-50 p-2 text-sm">
          {toAdd.length > 0 ? (
            <>
              <p>{t('admin.pack.joined.add', { count: names.length })}</p>
              <Button disabled={blocked} onClick={() => void addHotels(rate.printed.city, toAdd)}>
                {t('admin.pack.joined.button', { names: toAdd.join(', ') })}
              </Button>
            </>
          ) : (
            <p>{t('admin.pack.joined.next')}</p>
          )}
        </div>
      )}
      {!rate.hotelId && editable && !(joined && rate.nameDecision?.canDecide) && (
        <div className="mt-3 flex flex-wrap items-end gap-2 rounded-md bg-red-50 p-2">
          <div className="w-full max-w-full min-w-0 sm:w-auto">
            <label htmlFor={`map-${rate.id}`} className="block text-sm font-medium">
              {t('admin.pack.unknownHotel')}
            </label>
            <select
              id={`map-${rate.id}`}
              value={chosen}
              onChange={(e) => {
                setMapTo({ ...mapTo, [rate.id]: e.target.value });
                // A pending confirmation names one hotel; another choice cancels it.
                if (weakMatch?.rateId === rate.id) setWeakMatch(null);
              }}
              className="mt-1 min-h-11 w-full rounded-md border border-slate-400 bg-white px-2 text-base sm:w-auto sm:max-w-full sm:text-sm"
            >
              <option value="">{t('admin.pack.chooseHotel')}</option>
              {cityHotels.map((hotel) => (
                <option key={hotel.id} value={hotel.id}>
                  {hotel.canonicalName}
                  {hotel.id === rate.suggestedHotelId ? ` (${t('admin.pack.suggested')})` : ''}
                </option>
              ))}
            </select>
          </div>
          <Button
            id={`same-hotel-${rate.id}`}
            disabled={blocked || !chosen}
            onClick={() => void mapHotel(rate, chosen)}
          >
            {t('admin.pack.sameHotel')}
          </Button>
          {listed ? (
            <p className="basis-full text-sm">{t('admin.pack.alreadyListed')}</p>
          ) : joined ? null : (
            <Button
              variant="secondary"
              disabled={blocked}
              onClick={() =>
                void act(() =>
                  api(`/admin/hotel-rates/${rate.id}/confirm-hotel`, {
                    method: 'POST',
                    body: { action: 'create', expectedRevision },
                  }),
                )
              }
            >
              {t('admin.pack.newHotel')}
            </Button>
          )}
          {weakMatch?.rateId === rate.id && (
            <div
              ref={weakPrompt}
              role="alertdialog"
              tabIndex={-1}
              aria-labelledby={`weak-message-${rate.id}`}
              aria-describedby={`weak-row-only-${rate.id}`}
              onKeyDown={(e) => e.key === 'Escape' && cancelWeakMatch(rate.id)}
              className="basis-full rounded-md border border-amber-500 bg-amber-50 p-3 text-sm text-amber-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
            >
              <p id={`weak-message-${rate.id}`}>
                {t('admin.pack.weakMatch.message', {
                  printed: weakMatch.printedName,
                  hotel: weakMatch.hotelName,
                })}
              </p>
              <p id={`weak-row-only-${rate.id}`} className="mt-1 font-medium">
                {t('admin.pack.weakMatch.rowOnly')}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  disabled={blocked}
                  onClick={() => void mapHotel(rate, weakMatch.hotelId, true)}
                >
                  {t('admin.pack.weakMatch.confirm')}
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => cancelWeakMatch(rate.id)}
                >
                  {t('admin.pack.weakMatch.cancel')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {rate.flatNote && <Note>{rate.flatNote}</Note>}
      {rate.keptFrom && <KeptNote kept={rate.keptFrom} />}
      <SourceEvidence
        rate={rate}
        name={name}
        locked={locked}
        busy={busy}
        flagged={
          !!issues &&
          [...issues.blocking, ...issues.warnings].some((issue) => ACCEPTABLE.includes(issue.code))
        }
        staffPriceOpen={staffPriceFor === rate.id}
        onStaffPriceOpen={(open) => setStaffPriceFor(open ? rate.id : null)}
        onSettle={(body) => patchRate(rate, body)}
      />
      <NameDecisionPanel
        rate={rate}
        name={name}
        hotels={hotels}
        locked={locked}
        busy={busy}
        onDecide={(body) =>
          act(() =>
            api(`/admin/hotel-rates/${rate.id}/name-decision`, {
              method: 'POST',
              body: { ...body, expectedRevision },
            }),
          )
        }
      />
      <RowHistory rate={rate} name={name} />
    </li>
  );
}
