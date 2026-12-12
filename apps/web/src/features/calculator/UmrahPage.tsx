/**
 * The Umrah calculator (docs/01 section 4): the form, then the estimate below.
 * Prices come only from POST /public/calculate; nothing is priced here.
 */
import {
  EXTRAS,
  MAX_INFANTS,
  MAX_ROOMS,
  PAKISTAN_AIRPORTS,
  ROOM_OCCUPANCIES,
  type CalculationResult,
  type PublicHotel,
  type RoomOccupancy,
} from '@marafiq/shared';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { ApiRequestError, api } from '../../lib/api';
import { fieldErrors, publicFailureKey } from '../../lib/fieldMessages';
import { useCurrency } from '../../components/CurrencyContext';
import { addDays, formatDay, ltr, priceText, todayInPakistan } from '../../lib/format';
import {
  Card,
  PageTitle,
  buttonPrimary,
  buttonSecondary,
  focusRing,
} from '../../components/public-ui';
import { usePublicConfig, usePublicHotels } from '../../hooks/usePublic';
import {
  OTHER_CITY,
  fitRooms,
  needsBed,
  peopleNeedingBed,
  toInput,
  validate,
  type FormErrors,
  type FormState,
} from './form';
import { formFromParams } from './prefill';
import { ResultView } from './ResultView';

const fieldId = (path: string) => `f-${path.replace(/\./g, '-')}`;
const input = `mt-1 block min-h-11 w-full scroll-mb-24 rounded-[10px] border border-field bg-paper-2 px-3 ${focusRing}`;
const stepperButton = `flex size-11 touch-manipulation items-center justify-center border border-field bg-paper-2 text-accent-text first:rounded-l-md last:rounded-r-md active:bg-accent/25 disabled:cursor-not-allowed disabled:bg-paper-3 disabled:text-muted ${focusRing}`;
const stepperInput = `min-h-11 w-14 scroll-mb-24 border-y border-field bg-paper-2 text-center tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${focusRing}`;

/** Marks text already worded for the viewer; other entries are translation keys. */
const SERVER = 'server:';

function ErrorText({ id, error }: { id: string; error?: string }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <p id={`${id}-error`} className="mt-1 text-sm font-semibold text-danger">
      {error.startsWith(SERVER) ? error.slice(SERVER.length) : t(error)}
    </p>
  );
}

function NumberField(props: {
  path: string;
  label: string;
  value: number;
  min: number;
  max: number;
  hint?: string;
  error?: string;
  onChange: (value: number) => void;
}) {
  const id = fieldId(props.path);
  const { t } = useTranslation();
  const empty = Number.isNaN(props.value);
  const step = (by: number) =>
    props.onChange(empty ? props.min : Math.min(props.max, Math.max(props.min, props.value + by)));
  const stepButton = (by: 1 | -1) => (
    // Out of the tab order: arrow keys already step the box for keyboard users.
    <button
      type="button"
      tabIndex={-1}
      aria-controls={id}
      aria-label={t(by > 0 ? 'calc.increase' : 'calc.decrease')}
      aria-describedby={`${id}-label`}
      disabled={!empty && (by > 0 ? props.value >= props.max : props.value <= props.min)}
      onClick={() => step(by)}
      className={stepperButton}
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4">
        <path
          d={by > 0 ? 'M3 8h10M8 3v10' : 'M3 8h10'}
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
  const described = [props.hint ? `${id}-hint` : '', props.error ? `${id}-error` : '']
    .filter(Boolean)
    .join(' ');
  // On a phone the label and the buttons share a row; they wrap when it is too narrow.
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:block">
      <div className="min-w-28 flex-1">
        <label id={`${id}-label`} htmlFor={id} className="font-medium">
          {props.label}
        </label>
        {props.hint && (
          <p id={`${id}-hint`} className="text-sm text-ink-2">
            {props.hint}
          </p>
        )}
      </div>
      <div className="ms-auto sm:mt-1">
        <div className="flex w-fit items-stretch" dir="ltr">
          {stepButton(-1)}
          <input
            id={id}
            type="number"
            inputMode="numeric"
            min={props.min}
            max={props.max}
            step={1}
            value={empty ? '' : props.value}
            onChange={(event) =>
              props.onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))
            }
            aria-invalid={props.error ? true : undefined}
            aria-describedby={described || undefined}
            className={stepperInput}
          />
          {stepButton(1)}
        </div>
      </div>
      <div className="basis-full empty:hidden">
        <ErrorText id={id} error={props.error} />
      </div>
    </div>
  );
}

function Choice<T extends string>(props: {
  name: string;
  legend: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset>
      <legend className="font-medium">{props.legend}</legend>
      <div className="mt-1 grid gap-2 sm:grid-cols-2">
        {props.options.map((option) => (
          <label
            key={option.value}
            className="flex min-h-11 cursor-pointer items-start gap-2 rounded-[10px] border border-rule bg-paper-2 p-2 has-[:checked]:border-accent has-[:checked]:bg-accent/15"
          >
            <input
              type="radio"
              name={props.name}
              value={option.value}
              checked={props.value === option.value}
              onChange={() => props.onChange(option.value)}
              className={`mt-1 size-4 accent-accent ${focusRing}`}
            />
            <span>
              {option.label}
              {option.hint && <span className="block text-sm text-ink-2">{option.hint}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A few choices shown side by side as buttons. They are radio buttons underneath. */
function ButtonChoice<T extends string>(props: {
  id?: string;
  name: string;
  legend: string;
  value: T;
  options: { value: T; label: string; detail?: string }[];
  columns: string;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset id={props.id}>
      <legend className="text-sm font-medium">{props.legend}</legend>
      <div className={`mt-1 grid gap-2 ${props.columns}`}>
        {props.options.map((option) => (
          <label
            key={option.value}
            className="relative flex min-h-11 cursor-pointer flex-col items-center justify-center rounded-[10px] border border-field bg-paper-2 px-2 py-2 text-center has-[:checked]:border-accent has-[:checked]:bg-accent has-[:checked]:text-accent-ink has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus"
          >
            <input
              type="radio"
              name={props.name}
              value={option.value}
              checked={props.value === option.value}
              onChange={() => props.onChange(option.value)}
              className="absolute inset-0 cursor-pointer scroll-mb-24 opacity-0"
            />
            <span className="font-medium">{option.label}</span>
            {option.detail && <span className="text-xs">{option.detail}</span>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <Card>
      <h2 className="mb-5 text-2xl">
        <span className="me-2 text-accent-text">{number}.</span>
        {title}
      </h2>
      <div className="space-y-4">{children}</div>
    </Card>
  );
}

/** Where a hotel's "from" price comes from (CLAUDE.md rule 3). */
function HotelSource({ hotel }: { hotel: PublicHotel }) {
  const { t, i18n } = useTranslation();
  const from = hotel.fromPerPerson ?? hotel.fromPerRoom;
  if (hotel.onRequestOnly || !from) return null;
  return (
    <p className="text-xs text-muted">
      {t(from.issueDate ? 'calc.hotelSource' : 'calc.hotelSourceNoDate', {
        supplier: ltr(from.supplierName, i18n.language),
        pack: ltr(from.packName, i18n.language),
        from: formatDay(hotel.ratesFrom, i18n.language),
        to: formatDay(hotel.ratesTo, i18n.language),
        date: from.issueDate ? formatDay(from.issueDate, i18n.language) : '',
      })}
    </p>
  );
}

function HotelPicker(props: {
  city: 'makkah' | 'madinah';
  value: string;
  hotels: PublicHotel[] | null;
  onChange: (value: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { primary } = useCurrency();
  const id = fieldId(`hotels.${props.city}`);
  const list = (props.hotels ?? []).filter((h) => h.city === props.city);
  const chosen = list.find((h) => h.id === props.value);

  const price = (hotel: PublicHotel) => {
    if (hotel.onRequestOnly) return t('calc.requestQuote');
    const from = hotel.fromPerPerson ?? hotel.fromPerRoom;
    if (!from) return t('calc.requestQuote');
    const { first } = priceText(primary, {
      sar: from.minorSAR,
      pkr: from.minorPKR,
      usdRate: from.usdRate,
    });
    const amount = first.startsWith('USD') ? `≈ ${first}` : first;
    return t(hotel.fromPerPerson ? 'calc.hotelFromPerson' : 'calc.hotelFromRoom', {
      price: ltr(amount, i18n.language),
    });
  };
  // Supplier text (names, distance notes) is English; in Urdu each run is isolated
  // so an option reads name -> distance -> price from the right, and the start of
  // the hotel name, not the price, stays visible in the closed RTL select.
  const distance = (hotel: PublicHotel) =>
    (hotel.distanceNote && ltr(hotel.distanceNote, i18n.language)) ||
    (hotel.distanceMeters !== null
      ? t('hotels.distance', {
          meters: ltr(hotel.distanceMeters.toLocaleString('en-US'), i18n.language),
        })
      : t('hotels.distanceUnknown'));

  return (
    <div>
      <label htmlFor={id} className="font-medium">
        {t('calc.hotelIn', { city: t(`calc.city.${props.city}`) })}
      </label>
      <select
        id={id}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        className={input}
      >
        <option value="cheapest">{t('calc.cheapest')}</option>
        <option value="nearest">{t('calc.nearest')}</option>
        {list.map((hotel) => (
          <option key={hotel.id} value={hotel.id}>
            {`${ltr(hotel.name, i18n.language)} — ${distance(hotel)} — ${price(hotel)}`}
          </option>
        ))}
      </select>
      {chosen ? (
        <div className="mt-1 text-sm text-ink-2">
          {/* A closed select cannot wrap, so the full name is repeated here. */}
          <p>
            <bdi lang="en" className="font-medium break-words">
              {chosen.name}
            </bdi>
          </p>
          <p>{distance(chosen)}</p>
          <p>{t(`hotels.transport.${chosen.transport}`)}</p>
          <p className="font-medium">{price(chosen)}</p>
          <HotelSource hotel={chosen} />
        </div>
      ) : (
        <p className="mt-1 text-sm text-ink-2">{t('calc.pickHint')}</p>
      )}
      {props.hotels !== null && list.length === 0 && (
        <p className="mt-1 text-sm text-ink-2">{t('calc.noHotels')}</p>
      )}
    </div>
  );
}

export function UmrahPage() {
  const { t, i18n } = useTranslation();
  const config = usePublicConfig();
  const hotels = usePublicHotels();
  const [params] = useSearchParams();
  // The home page bar passes trip details in the address; read once, then the form owns them.
  const [form, setForm] = useState<FormState>(() => formFromParams(params));
  const [errors, setErrors] = useState<FormErrors>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<CalculationResult | null>(null);
  /** The trip the shown estimate was priced from. */
  const [priced, setPriced] = useState('');
  /** Bumped each time a submit finds problems, to move focus to the list. */
  const [errorTurn, setErrorTurn] = useState(0);
  const summaryRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const nextKey = useRef(2);
  const choiceId = useId();

  /** Cities staff have a flight estimate for that are not in the airport list. */
  const otherCities = (config.status === 'ready' ? config.data.departureCities : []).filter(
    (city) => !PAKISTAN_AIRPORTS.some((a) => a.city.toLowerCase() === city.trim().toLowerCase()),
  );
  const today = todayInPakistan();
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    if (errorTurn > 0) summaryRef.current?.focus();
  }, [errorTurn]);

  // Show the estimate and move focus to it, for keyboard and screen-reader users.
  useEffect(() => {
    if (!result) return;
    resultRef.current?.focus({ preventScroll: true });
    // Start the estimate at the top of the screen, not wherever focus would leave it.
    resultRef.current?.scrollIntoView?.({ block: 'start' });
  }, [result]);

  /** Choosing a type for an added room makes it, and those before it, the traveler's own. */
  function setRoomType(index: number, occupancy: RoomOccupancy) {
    const own = Math.max(index + 1, rooms.filter((room) => !room.added).length);
    set(
      'rooms',
      rooms.slice(0, own).map((room, i) => ({
        key: room.added ? nextKey.current++ : room.key,
        occupancy: i === index ? occupancy : room.occupancy,
      })),
    );
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setFailure(null);
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setResult(null);
      setErrorTurn((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      const body = toInput(form);
      setResult(
        await api<CalculationResult>('/public/calculate', {
          method: 'POST',
          body,
          retryOn401: false,
        }),
      );
      setPriced(JSON.stringify(body));
    } catch (error) {
      setResult(null);
      if (error instanceof ApiRequestError && error.code === 'validation_error' && error.fields) {
        setErrors(
          Object.fromEntries(
            Object.entries(fieldErrors(error, t, 'calc')).map(([k, v]) => [k, `${SERVER}${v}`]),
          ),
        );
        setErrorTurn((n) => n + 1);
      } else if (error instanceof ApiRequestError && error.code === 'prices_unavailable') {
        setFailure('calc.unavailable');
      } else {
        setFailure(publicFailureKey(error));
      }
    } finally {
      setBusy(false);
    }
  }

  const errorList = Object.entries(errors);
  const needed = peopleNeedingBed(form);
  const rooms = fitRooms(form);
  const childCount = Number.isInteger(form.children) ? Math.min(Math.max(form.children, 0), 48) : 0;

  return (
    <div className="space-y-6 lg:grid lg:grid-cols-[minmax(0,8fr)_minmax(0,4fr)] lg:items-start lg:gap-x-10 lg:space-y-0">
      <div className="lg:col-span-2">
        <PageTitle title={t('calc.title')} intro={t('calc.intro')} />
      </div>

      <form
        noValidate
        onSubmit={(e) => void submit(e)}
        className="min-w-0 space-y-4 print:hidden lg:col-start-1 lg:row-start-2"
        aria-describedby="calc-notice"
      >
        <p id="calc-notice" className="text-sm text-ink-2">
          {t('calc.notice')}
        </p>

        {errorList.length > 0 && (
          <div
            ref={summaryRef}
            tabIndex={-1}
            role="alert"
            className="rounded-[10px] border-2 border-danger bg-danger-bg p-4"
          >
            <p className="font-semibold">{t('calc.errors.summary')}</p>
            <ul className="mt-2 list-disc ps-5">
              {errorList.map(([path, message]) => (
                <li key={path}>
                  <a href={`#${fieldId(path)}`} className={`underline ${focusRing}`}>
                    {message.startsWith(SERVER) ? message.slice(SERVER.length) : t(message)}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        <Step number={1} title={t('calc.stepTrip')}>
          <div>
            <label htmlFor={fieldId('departureCity')} className="font-medium">
              {t('calc.departureCity')}
            </label>
            <select
              id={fieldId('departureCity')}
              value={form.departureCity}
              onChange={(e) => set('departureCity', e.target.value)}
              aria-invalid={errors.departureCity ? true : undefined}
              aria-describedby={
                errors.departureCity ? `${fieldId('departureCity')}-error` : undefined
              }
              className={input}
            >
              <option value="">{t('calc.chooseCity')}</option>
              {PAKISTAN_AIRPORTS.map((airport) => (
                <option key={airport.code} value={airport.city}>
                  {`${i18n.language === 'ur' ? airport.labelUr : (airport.label ?? airport.city)} (${ltr(airport.code, i18n.language)})`}
                </option>
              ))}
              {otherCities.map((city) => (
                <option key={city} value={city}>
                  {city}
                </option>
              ))}
              <option value={OTHER_CITY}>{t('calc.otherCity')}</option>
            </select>
            <ErrorText id={fieldId('departureCity')} error={errors.departureCity} />
            {form.departureCity === OTHER_CITY && (
              <div className="mt-2">
                <label htmlFor={fieldId('otherCity')} className="text-sm font-medium">
                  {t('calc.otherCityName')}
                </label>
                <input
                  id={fieldId('otherCity')}
                  value={form.otherCity}
                  maxLength={80}
                  onChange={(e) => set('otherCity', e.target.value)}
                  className={input}
                  autoComplete="address-level2"
                />
                <p className="mt-1 text-sm text-ink-2">{t('calc.otherCityHint')}</p>
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor={fieldId('arrivalDate')} className="font-medium">
                {t('calc.arrivalDate')}
              </label>
              <input
                id={fieldId('arrivalDate')}
                type="date"
                min={today}
                value={form.arrivalDate}
                onChange={(e) => set('arrivalDate', e.target.value)}
                aria-invalid={errors.arrivalDate ? true : undefined}
                aria-describedby={
                  errors.arrivalDate ? `${fieldId('arrivalDate')}-error` : undefined
                }
                className={input}
                dir="ltr"
              />
              <ErrorText id={fieldId('arrivalDate')} error={errors.arrivalDate} />
            </div>
            <NumberField
              path="flexibilityDays"
              label={t('calc.flexibility')}
              value={form.flexibilityDays}
              min={0}
              max={14}
              onChange={(v) => set('flexibilityDays', v)}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField
              path="nightsMakkah"
              label={t('calc.nightsMakkah')}
              value={form.nightsMakkah}
              min={0}
              max={30}
              error={errors.nightsMakkah}
              onChange={(v) => set('nightsMakkah', v)}
            />
            <NumberField
              path="nightsMadinah"
              label={t('calc.nightsMadinah')}
              value={form.nightsMadinah}
              min={0}
              max={30}
              error={errors.nightsMadinah}
              onChange={(v) => set('nightsMadinah', v)}
            />
          </div>
          <Choice
            name="order"
            legend={t('calc.order')}
            value={form.order}
            options={[
              { value: 'makkah_first', label: t('calc.makkahFirst') },
              { value: 'madinah_first', label: t('calc.madinahFirst') },
            ]}
            onChange={(v) => set('order', v)}
          />
          {form.arrivalDate && form.nightsMakkah + form.nightsMadinah > 0 && (
            <p className="text-sm text-ink-2">
              {t('calc.leaveOn', {
                date: formatDay(
                  addDays(form.arrivalDate, form.nightsMakkah + form.nightsMadinah),
                  i18n.language,
                ),
              })}
            </p>
          )}
        </Step>

        <Step number={2} title={t('calc.stepTravelers')}>
          <div className="grid gap-4 sm:grid-cols-3">
            <NumberField
              path="travelers.adults"
              label={t('calc.adults')}
              value={form.adults}
              min={1}
              max={49}
              error={errors['travelers.adults']}
              onChange={(v) => set('adults', v)}
            />
            <NumberField
              path="travelers.children"
              label={t('calc.children')}
              hint={t('calc.childrenHint')}
              value={form.children}
              min={0}
              max={48}
              error={errors['travelers.children']}
              onChange={(v) => set('children', v)}
            />
            <NumberField
              path="travelers.infants"
              label={t('calc.infants')}
              hint={t('calc.infantsHint')}
              value={form.infants}
              min={0}
              max={MAX_INFANTS}
              error={errors['travelers.infants']}
              onChange={(v) => set('infants', v)}
            />
          </div>
          <ErrorText id={fieldId('travelers')} error={errors.travelers} />

          {childCount > 0 && (
            <div className="space-y-3 rounded-[10px] border border-rule p-3">
              <p className="font-medium">{t('calc.childBedTitle')}</p>
              <p className="text-sm text-ink-2">{t('calc.childBedHint')}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {Array.from({ length: childCount }, (_, child) => (
                  <ButtonChoice
                    key={child}
                    name={`${choiceId}-child-${child}`}
                    legend={t('calc.childN', { n: child + 1 })}
                    value={needsBed(form, child) ? 'bed' : 'none'}
                    columns="grid-cols-2"
                    options={[
                      { value: 'bed', label: t('calc.needsBed') },
                      { value: 'none', label: t('calc.noBed') },
                    ]}
                    onChange={(value) =>
                      setForm((f) => {
                        const childBeds = Array.from({ length: childCount }, (_, i) =>
                          needsBed(f, i),
                        );
                        childBeds[child] = value === 'bed';
                        return { ...f, childBeds };
                      })
                    }
                  />
                ))}
              </div>
            </div>
          )}

          <fieldset>
            <legend id={fieldId('rooms')} tabIndex={-1} className="font-medium">
              {t('calc.rooms')}
            </legend>
            <ErrorText id={fieldId('rooms')} error={errors.rooms} />
            <ol className="mt-2 space-y-3">
              {rooms.map((room, index) => {
                const label = t('calc.roomN', { n: index + 1 });
                return (
                  <li key={room.key} className="rounded-[10px] border border-rule p-3">
                    <p className="mb-2 font-medium">{label}</p>
                    {room.added && <p className="mb-2 text-sm text-ink-2">{t('calc.roomAdded')}</p>}
                    <ButtonChoice
                      id={fieldId(`rooms.${index}.occupancy`)}
                      name={`${choiceId}-room-${room.key}`}
                      legend={t('calc.roomType')}
                      value={room.occupancy}
                      columns="grid-cols-2 sm:grid-cols-5"
                      options={ROOM_OCCUPANCIES.map((o) => ({
                        value: o,
                        label: t(`calc.roomOption.${o}.name`),
                        detail: t(`calc.roomOption.${o}.detail`),
                      }))}
                      onChange={(occupancy) => setRoomType(index, occupancy)}
                    />
                    {!room.added && form.rooms.filter((r) => !r.added).length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          set(
                            'rooms',
                            form.rooms.filter((r) => r.key !== room.key),
                          )
                        }
                        className={`mt-3 ${buttonSecondary}`}
                        aria-label={t('calc.removeRoomN', { n: index + 1 })}
                      >
                        {t('calc.removeRoom')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
            {rooms.length < Math.min(MAX_ROOMS, needed) && (
              <button
                type="button"
                className={`mt-3 ${buttonSecondary}`}
                onClick={() => {
                  set('rooms', [
                    ...rooms.map((r) => ({
                      key: r.added ? nextKey.current++ : r.key,
                      occupancy: r.occupancy,
                    })),
                    { key: nextKey.current++, occupancy: 'double' },
                  ]);
                }}
              >
                {t('calc.addRoom')}
              </button>
            )}
          </fieldset>
        </Step>

        <Step number={3} title={t('calc.stepHotels')}>
          {hotels.status === 'error' && <p role="alert">{t('site.loadError')}</p>}
          {form.nightsMakkah > 0 && (
            <HotelPicker
              city="makkah"
              value={form.makkahHotel}
              hotels={hotels.status === 'ready' ? hotels.data.items : null}
              onChange={(v) => set('makkahHotel', v)}
            />
          )}
          {form.nightsMadinah > 0 && (
            <HotelPicker
              city="madinah"
              value={form.madinahHotel}
              hotels={hotels.status === 'ready' ? hotels.data.items : null}
              onChange={(v) => set('madinahHotel', v)}
            />
          )}
        </Step>

        <Step number={4} title={t('calc.stepVisaFlight')}>
          <Choice
            name="visa"
            legend={t('calc.visa')}
            value={form.visa}
            options={[
              { value: 'direct', label: t('calc.visaDirect') },
              { value: 'indirect', label: t('calc.visaIndirect') },
            ]}
            onChange={(v) => set('visa', v)}
          />
          <Choice
            name="flight"
            legend={t('calc.flight')}
            value={form.flight}
            options={[
              {
                value: 'estimate',
                label: t('calc.flightEstimate'),
                hint: t('calc.flightEstimateHint'),
              },
              { value: 'self', label: t('calc.flightSelf') },
            ]}
            onChange={(v) => set('flight', v)}
          />
          <fieldset>
            <legend className="font-medium">{t('calc.extrasTitle')}</legend>
            <p className="text-sm text-ink-2">{t('calc.extrasHint')}</p>
            <div className="mt-1 grid grid-cols-2 gap-2">
              {EXTRAS.map((extra) => (
                <label
                  key={extra}
                  className="flex min-h-11 items-center gap-2 rounded-[10px] border border-rule bg-paper-2 p-2"
                >
                  <input
                    type="checkbox"
                    checked={form.extras.includes(extra)}
                    onChange={(e) =>
                      set(
                        'extras',
                        e.target.checked
                          ? [...form.extras, extra]
                          : form.extras.filter((x) => x !== extra),
                      )
                    }
                    className={`size-4 accent-accent ${focusRing}`}
                  />
                  {t(`calc.extras.${extra}`)}
                </label>
              ))}
            </div>
          </fieldset>
        </Step>

        <div>
          {failure && (
            <p role="alert" className="mb-3 rounded-[10px] border border-danger bg-danger-bg p-3">
              {t(failure)}
            </p>
          )}
          <button type="submit" disabled={busy} className={`${buttonPrimary} w-full sm:w-auto`}>
            {busy ? t('calc.calculating') : t('calc.calculate')}
          </button>
        </div>
      </form>

      {result && (
        <div className="min-w-0 lg:col-span-2 lg:row-start-3 lg:pt-12">
          <ResultView
            ref={resultRef}
            result={result}
            stale={JSON.stringify(toInput(form)) !== priced}
          />
        </div>
      )}

      <div className="print:hidden lg:sticky lg:top-6 lg:col-start-2 lg:row-start-2">
        <Card title={t('calc.howTitle')}>
          <ul className="list-disc space-y-2 ps-5 text-sm">
            <li>{t('calc.how1')}</li>
            <li>{t('calc.how2')}</li>
            <li>{t('calc.how3')}</li>
            <li>{t('calc.how4')}</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
