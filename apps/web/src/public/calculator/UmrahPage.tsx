/**
 * The Umrah calculator (docs/01 section 4): four short pages (trip, travelers and
 * rooms, hotels, visa and flight), then the estimate below the last one.
 * Prices come only from POST /public/calculate; nothing is priced here.
 *
 * The page number is in the address (?step=2) so the browser's Back button moves
 * between pages. The answers live in this component, so a reload starts again at
 * page 1 rather than showing a later page with empty answers.
 */
import {
  EXTRAS,
  ROOM_OCCUPANCIES,
  type CalculationResult,
  type PublicHotel,
  type RoomOccupancy,
} from '@marafiq/shared';
import {
  Field,
  Label,
  Listbox,
  ListboxButton,
  ListboxOption,
  ListboxOptions,
} from '@headlessui/react';
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { CityCombobox } from '../../components/CityCombobox';
import { DatePicker } from '../../components/DatePicker';
import { ApiRequestError, api } from '../../lib/api';
import { useCurrency } from '../CurrencyContext';
import { addDays, formatDay, ltr, money, todayInPakistan } from '../format';
import { Card, PageTitle, buttonPrimary, buttonSecondary, focusRing } from '../ui';
import { usePublicConfig, usePublicHotels } from '../usePublic';
import {
  OTHER_CITY,
  STEP_COUNT,
  bedsIn,
  errorsOnStep,
  firstStepWithError,
  formFromSearch,
  initialForm,
  peopleInRooms,
  toInput,
  validate,
  type FormErrors,
  type FormState,
  type StepNumber,
} from './form';
import { ResultView } from './ResultView';

const fieldId = (path: string) => `f-${path.replace(/\./g, '-')}`;
const input = `mt-1 block min-h-11 w-full rounded-md border border-slate-500 bg-white px-3 ${focusRing}`;
/** The same box without the top margin, for fields that wrap their own input. */
const inputBox = `block min-h-11 w-full rounded-md border border-slate-500 bg-white px-3 ${focusRing}`;

/** Server messages are English; ours are translation keys. */
const SERVER = 'server:';

function ErrorText({ id, error }: { id: string; error?: string }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <p id={`${id}-error`} className="mt-1 text-sm font-semibold text-red-800">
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
  const described = [props.hint ? `${id}-hint` : '', props.error ? `${id}-error` : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div>
      <label htmlFor={id} className="font-medium">
        {props.label}
      </label>
      {props.hint && (
        <p id={`${id}-hint`} className="text-sm text-slate-700">
          {props.hint}
        </p>
      )}
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={props.min}
        max={props.max}
        step={1}
        value={Number.isNaN(props.value) ? '' : props.value}
        onChange={(event) =>
          props.onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))
        }
        aria-invalid={props.error ? true : undefined}
        aria-describedby={described || undefined}
        className={input}
        dir="ltr"
      />
      <ErrorText id={id} error={props.error} />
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
            className="flex min-h-11 cursor-pointer items-start gap-2 rounded-md border border-slate-300 bg-white p-2 has-[:checked]:border-emerald-800 has-[:checked]:bg-emerald-50"
          >
            <input
              type="radio"
              name={props.name}
              value={option.value}
              checked={props.value === option.value}
              onChange={() => props.onChange(option.value)}
              className={`mt-1 size-4 ${focusRing}`}
            />
            <span>
              {option.label}
              {option.hint && <span className="block text-sm text-slate-700">{option.hint}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const STEP_TITLES = [
  'calc.stepTrip',
  'calc.stepTravelers',
  'calc.stepHotels',
  'calc.stepVisaFlight',
];

function Step({
  number,
  title,
  headingRef,
  children,
}: {
  number: number;
  title: string;
  headingRef: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  return (
    <Card>
      {/* Focused when the page changes, so screen readers announce the new page. */}
      <h2 ref={headingRef} tabIndex={-1} className={`mb-4 text-lg font-semibold ${focusRing}`}>
        <span className="me-2 text-emerald-800">{number}.</span>
        {title}
      </h2>
      <div className="space-y-4">{children}</div>
    </Card>
  );
}

/** "Step 2 of 4" with a bar per page; pages already visited can be reopened. */
function Progress(props: {
  step: StepNumber;
  reached: StepNumber;
  onGo: (step: StepNumber) => void;
}) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('calc.progress')}>
      <p className="text-sm font-medium text-slate-700">
        {t('calc.stepOf', { n: props.step, total: STEP_COUNT })}
      </p>
      <ol className="mt-2 grid grid-cols-4 gap-2">
        {STEP_TITLES.map((key, index) => {
          const n = (index + 1) as StepNumber;
          const current = n === props.step;
          const bar = (
            <span
              aria-hidden="true"
              className={`block h-1.5 rounded-full ${n <= props.step ? 'bg-emerald-700' : 'bg-slate-200'}`}
            />
          );
          const label = (
            <span
              className={`mt-1.5 hidden text-xs sm:block ${current ? 'font-semibold text-emerald-900' : 'text-slate-600'}`}
            >
              {n}. {t(key)}
            </span>
          );
          return (
            <li key={key} aria-current={current ? 'step' : undefined}>
              {!current && n <= props.reached ? (
                <button
                  type="button"
                  onClick={() => props.onGo(n)}
                  className={`block w-full rounded-sm text-start hover:underline ${focusRing}`}
                >
                  {bar}
                  {label}
                  <span className="sr-only sm:hidden">
                    {n}. {t(key)}
                  </span>
                </button>
              ) : (
                <>
                  {bar}
                  {label}
                  <span className="sr-only sm:hidden">
                    {n}. {t(key)}
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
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
    const amount =
      primary === 'SAR' && from.minorSAR !== null
        ? money('SAR', from.minorSAR)
        : from.minorPKR !== null
          ? money('PKR', from.minorPKR)
          : from.minorSAR !== null
            ? money('SAR', from.minorSAR)
            : '';
    return t(hotel.fromPerPerson ? 'calc.hotelFromPerson' : 'calc.hotelFromRoom', {
      price: ltr(amount, i18n.language),
    });
  };
  // Supplier text (distance notes) is English; in Urdu it is isolated so it keeps
  // its own order inside the right-to-left line.
  const distance = (hotel: PublicHotel) =>
    (hotel.distanceNote && ltr(hotel.distanceNote, i18n.language)) ||
    (hotel.distanceMeters !== null
      ? t('hotels.distance', {
          meters: ltr(hotel.distanceMeters.toLocaleString('en-US'), i18n.language),
        })
      : t('hotels.distanceUnknown'));

  const label = (value: string) =>
    value === 'cheapest'
      ? t('calc.cheapest')
      : value === 'nearest'
        ? t('calc.nearest')
        : (list.find((h) => h.id === value)?.name ?? t('calc.cheapest'));
  const option = 'cursor-pointer px-3 py-2 data-focus:bg-emerald-50 data-selected:bg-emerald-50';

  // Headless UI Listbox: each hotel shows its name, distance and price on their own
  // lines (a native select squeezes them into one line that cannot wrap). Supplier
  // text is English; in Urdu each run is isolated so it reads in order.
  return (
    <Field>
      <Label className="font-medium">
        {t('calc.hotelIn', { city: t(`calc.city.${props.city}`) })}
      </Label>
      <Listbox value={props.value} onChange={props.onChange}>
        <ListboxButton
          id={id}
          className={`${input} flex items-center justify-between gap-2 py-2 text-start`}
        >
          {chosen ? (
            <bdi lang="en" className="font-medium break-words">
              {chosen.name}
            </bdi>
          ) : (
            <span>{label(props.value)}</span>
          )}
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className="h-5 w-5 shrink-0 text-slate-600"
            fill="currentColor"
          >
            <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4z" />
          </svg>
        </ListboxButton>
        <ListboxOptions
          anchor="bottom start"
          className="z-50 max-h-80 w-(--button-width) overflow-auto rounded-lg border border-slate-200 bg-white py-1 text-slate-900 shadow-lg [--anchor-gap:4px]"
        >
          <ListboxOption value="cheapest" className={option}>
            {t('calc.cheapest')}
          </ListboxOption>
          <ListboxOption value="nearest" className={`${option} border-b border-slate-100`}>
            {t('calc.nearest')}
          </ListboxOption>
          {list.map((hotel) => (
            <ListboxOption key={hotel.id} value={hotel.id} className={option}>
              <bdi lang="en" className="block font-medium">
                {hotel.name}
              </bdi>
              <span className="block text-xs text-slate-600">
                {distance(hotel)} · {t(`hotels.transport.${hotel.transport}`)}
              </span>
              <span className="block text-sm font-semibold text-emerald-900">{price(hotel)}</span>
            </ListboxOption>
          ))}
        </ListboxOptions>
      </Listbox>
      {chosen ? (
        <p className="mt-1 text-sm text-slate-700">
          {distance(chosen)} · {t(`hotels.transport.${chosen.transport}`)} · {price(chosen)}
        </p>
      ) : (
        <p className="mt-1 text-sm text-slate-700">{t('calc.pickHint')}</p>
      )}
      {props.hotels !== null && list.length === 0 && (
        <p className="mt-1 text-sm text-slate-700">{t('calc.noHotels')}</p>
      )}
    </Field>
  );
}

export function UmrahPage() {
  const { t, i18n } = useTranslation();
  const config = usePublicConfig();
  const hotels = usePublicHotels();
  const [searchParams, setSearchParams] = useSearchParams();
  // Answers from the home search bar, read once when the calculator opens.
  const [fromSearch] = useState(() => formFromSearch(searchParams));
  const [form, setForm] = useState<FormState>(() => fromSearch ?? initialForm());
  const [errors, setErrors] = useState<FormErrors>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<CalculationResult | null>(null);
  /** Bumped each time a submit finds problems, to move focus to the list. */
  const [errorTurn, setErrorTurn] = useState(0);
  const summaryRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const nextKey = useRef(form.rooms.length + 1);
  const roomsHint = useId();

  // The page comes from the address, but never past the furthest page reached with
  // valid answers (a reload or a pasted link starts at page 1). A search with a
  // complete first page opens on page 2; otherwise page 1 shows what is missing.
  const [searchFilledTrip] = useState(
    () => fromSearch !== null && Object.keys(errorsOnStep(validate(fromSearch), 1)).length === 0,
  );
  const [reached, setReached] = useState<StepNumber>(searchFilledTrip ? 2 : 1);
  const searchHandled = useRef(false);
  useEffect(() => {
    if (searchHandled.current || fromSearch === null) return;
    searchHandled.current = true;
    // Swap the search answers in the address for the page number, so Back and a
    // reload behave like any other visit.
    setSearchParams(searchFilledTrip ? { step: '2' } : {}, { replace: true });
  }, [fromSearch, searchFilledTrip, setSearchParams]);
  const asked = Number(searchParams.get('step'));
  const step = (Number.isInteger(asked) && asked >= 1 ? Math.min(asked, reached) : 1) as StepNumber;
  const goTo = (next: StepNumber) => {
    setSearchParams(next === 1 ? {} : { step: String(next) });
  };

  // A new page: drop an estimate made from answers that may now change, and move
  // focus to the new page's heading.
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    if (step !== STEP_COUNT) setResult(null);
    stepHeadingRef.current?.focus();
  }, [step]);

  const cities = config.status === 'ready' ? config.data.departureCities : [];
  const today = todayInPakistan();
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    if (errorTurn > 0) summaryRef.current?.focus();
  }, [errorTurn]);

  // Show the estimate and move focus to it, for keyboard and screen-reader users.
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);

  function setRoom(index: number, change: Partial<{ occupancy: RoomOccupancy; persons: number }>) {
    setForm((f) => ({
      ...f,
      rooms: f.rooms.map((room, i) => {
        if (i !== index) return room;
        const next = { ...room, ...change };
        // Fewer beds than people after changing the type: fit the room.
        if (change.occupancy && next.persons > bedsIn(next.occupancy))
          next.persons = bedsIn(next.occupancy);
        return next;
      }),
    }));
  }

  /** Show these problems on the first page that has one, with focus on the list. */
  function showErrors(found: FormErrors) {
    setErrors(found);
    setResult(null);
    const first = firstStepWithError(found);
    if (first !== null && first !== step) goTo(first);
    setErrorTurn((n) => n + 1);
  }

  // "Next" (and Enter in a field) checks only this page's answers.
  function next() {
    const found = errorsOnStep(validate(form), step);
    if (Object.keys(found).length > 0) {
      showErrors(found);
      return;
    }
    setErrors({});
    const following = (step + 1) as StepNumber;
    if (following > reached) setReached(following);
    goTo(following);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setFailure(null);
    if (step < STEP_COUNT) {
      next();
      return;
    }
    const found = validate(form);
    if (Object.keys(found).length > 0) {
      showErrors(found);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      setResult(
        await api<CalculationResult>('/public/calculate', {
          method: 'POST',
          body: toInput(form),
          retryOn401: false,
        }),
      );
    } catch (error) {
      setResult(null);
      if (error instanceof ApiRequestError && error.code === 'validation_error' && error.fields) {
        showErrors(
          Object.fromEntries(Object.entries(error.fields).map(([k, v]) => [k, `${SERVER}${v}`])),
        );
      } else if (error instanceof ApiRequestError && error.code === 'prices_unavailable') {
        setFailure('calc.unavailable');
      } else {
        setFailure('site.loadError');
      }
    } finally {
      setBusy(false);
    }
  }

  // Only this page's problems: the links in the list must reach a field on screen.
  const errorList = Object.entries(errorsOnStep(errors, step));
  const placed = peopleInRooms(form);
  const needed = (form.adults || 0) + (form.children || 0);

  return (
    <div className="space-y-6">
      <PageTitle title={t('calc.title')} intro={t('calc.intro')} />

      <form
        noValidate
        onSubmit={(e) => void submit(e)}
        className="space-y-4"
        aria-describedby="calc-notice"
      >
        <p id="calc-notice" className="text-sm text-slate-700">
          {t('calc.notice')}
        </p>

        <Progress step={step} reached={reached} onGo={goTo} />

        {errorList.length > 0 && (
          <div
            ref={summaryRef}
            tabIndex={-1}
            role="alert"
            className="rounded-md border-2 border-red-700 bg-red-50 p-4"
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

        {step === 1 && (
          <Step number={1} title={t('calc.stepTrip')} headingRef={stepHeadingRef}>
            <div>
              <label htmlFor={fieldId('departureCity')} className="font-medium">
                {t('calc.departureCity')}
              </label>
              <CityCombobox
                id={fieldId('departureCity')}
                value={form.departureCity}
                onChange={(value) => set('departureCity', value)}
                withEstimate={cities}
                other={{ value: OTHER_CITY, label: t('calc.otherCity') }}
                inputClassName={inputBox}
                className="mt-1"
              />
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
                  <p className="mt-1 text-sm text-slate-700">{t('calc.otherCityHint')}</p>
                </div>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor={fieldId('arrivalDate')} className="font-medium">
                  {t('calc.arrivalDate')}
                </label>
                <DatePicker
                  id={fieldId('arrivalDate')}
                  min={today}
                  value={form.arrivalDate}
                  onChange={(value) => set('arrivalDate', value)}
                  invalid={Boolean(errors.arrivalDate)}
                  describedBy={errors.arrivalDate ? `${fieldId('arrivalDate')}-error` : undefined}
                  inputClassName={inputBox}
                  className="mt-1"
                />
                <ErrorText id={fieldId('arrivalDate')} error={errors.arrivalDate} />
              </div>
              <NumberField
                path="flexibilityDays"
                label={t('calc.flexibility')}
                hint={t('calc.flexibilityHint')}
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
              <p className="text-sm text-slate-700">
                {t('calc.leaveOn', {
                  date: formatDay(
                    addDays(form.arrivalDate, form.nightsMakkah + form.nightsMadinah),
                    i18n.language,
                  ),
                })}
              </p>
            )}
          </Step>
        )}

        {step === 2 && (
          <Step number={2} title={t('calc.stepTravelers')} headingRef={stepHeadingRef}>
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
                max={48}
                error={errors['travelers.infants']}
                onChange={(v) => set('infants', v)}
              />
            </div>
            <ErrorText id={fieldId('travelers')} error={errors.travelers} />

            <fieldset aria-describedby={roomsHint}>
              <legend id={fieldId('rooms')} tabIndex={-1} className="font-medium">
                {t('calc.rooms')}
              </legend>
              <p
                id={roomsHint}
                aria-live="polite"
                className={`text-sm ${placed === needed ? 'text-slate-700' : 'font-semibold text-red-800'}`}
              >
                {t('calc.placed', { placed, needed })}
              </p>
              <ErrorText id={fieldId('rooms')} error={errors.rooms} />
              <ol className="mt-2 space-y-3">
                {form.rooms.map((room, index) => {
                  const label = t('calc.roomN', { n: index + 1 });
                  return (
                    <li key={room.key} className="rounded-md border border-slate-300 p-3">
                      <p className="mb-2 font-medium">{label}</p>
                      <div className="grid gap-3 sm:grid-cols-[2fr_1fr_auto] sm:items-end">
                        <div>
                          <label htmlFor={fieldId(`rooms.${index}.occupancy`)} className="text-sm">
                            {t('calc.roomType')}
                          </label>
                          <select
                            id={fieldId(`rooms.${index}.occupancy`)}
                            value={room.occupancy}
                            onChange={(e) =>
                              setRoom(index, { occupancy: e.target.value as RoomOccupancy })
                            }
                            className={input}
                          >
                            {ROOM_OCCUPANCIES.map((o) => (
                              <option key={o} value={o}>
                                {t(`calc.occupancyOption.${o}`)}
                              </option>
                            ))}
                          </select>
                        </div>
                        <NumberField
                          path={`rooms.${index}.persons`}
                          label={t('calc.inRoom')}
                          value={room.persons}
                          min={1}
                          max={bedsIn(room.occupancy)}
                          error={errors[`rooms.${index}.persons`]}
                          onChange={(v) => setRoom(index, { persons: v })}
                        />
                        {form.rooms.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              set(
                                'rooms',
                                form.rooms.filter((_, i) => i !== index),
                              )
                            }
                            className={buttonSecondary}
                            aria-label={t('calc.removeRoomN', { n: index + 1 })}
                          >
                            {t('calc.removeRoom')}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
              {form.rooms.length < 20 && (
                <button
                  type="button"
                  className={`mt-3 ${buttonSecondary}`}
                  onClick={() =>
                    set('rooms', [
                      ...form.rooms,
                      { key: nextKey.current++, occupancy: 'double', persons: 2 },
                    ])
                  }
                >
                  {t('calc.addRoom')}
                </button>
              )}
            </fieldset>
          </Step>
        )}

        {step === 3 && (
          <Step number={3} title={t('calc.stepHotels')} headingRef={stepHeadingRef}>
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
        )}

        {step === 4 && (
          <Step number={4} title={t('calc.stepVisaFlight')} headingRef={stepHeadingRef}>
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
              <p className="text-sm text-slate-700">{t('calc.extrasHint')}</p>
              <div className="mt-1 grid gap-2 sm:grid-cols-2">
                {EXTRAS.map((extra) => (
                  <label
                    key={extra}
                    className="flex min-h-11 items-center gap-2 rounded-md border border-slate-300 bg-white p-2"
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
                      className={`size-4 ${focusRing}`}
                    />
                    {t(`calc.extras.${extra}`)}
                  </label>
                ))}
              </div>
            </fieldset>
          </Step>
        )}

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center">
          {step > 1 && (
            <button
              type="button"
              onClick={() => goTo((step - 1) as StepNumber)}
              className={`${buttonSecondary} w-full sm:w-auto`}
            >
              {t('calc.back')}
            </button>
          )}
          <button
            type="submit"
            disabled={busy}
            className={`${buttonPrimary} w-full sm:ms-auto sm:w-auto`}
          >
            {step < STEP_COUNT
              ? t('calc.next')
              : busy
                ? t('calc.calculating')
                : t('calc.calculate')}
          </button>
        </div>
        {failure && (
          <p role="alert" className="rounded-md border border-red-700 bg-red-50 p-3">
            {t(failure)}
          </p>
        )}
      </form>

      {result && step === STEP_COUNT && <ResultView ref={resultRef} result={result} />}

      <Card title={t('calc.howTitle')}>
        <ul className="list-disc space-y-2 ps-5 text-sm">
          <li>{t('calc.how1')}</li>
          <li>{t('calc.how2')}</li>
          <li>{t('calc.how3')}</li>
          <li>{t('calc.how4')}</li>
        </ul>
      </Card>
    </div>
  );
}
