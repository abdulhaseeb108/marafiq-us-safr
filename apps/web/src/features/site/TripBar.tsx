import { MAX_TRAVELERS, PAKISTAN_AIRPORTS } from '@marafiq/shared';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { buttonPrimary, focusRing } from '../../components/public-ui';
import { SelectField } from '../../components/ui/SelectField';
import { ltr, todayInPakistan } from '../../lib/format';
import { OTHER_CITY } from '../calculator/form';
import { tripSearch, type Trip } from '../calculator/prefill';

const wrap = 'mx-auto w-full max-w-6xl px-4';
// Borderless inside the bar: the labels and dividers separate the fields.
const control = `placeholder:text-muted block min-h-10 w-full min-w-0 rounded-md bg-transparent text-base text-ink ${focusRing}`;

function Field(props: { label: string; className?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div
      className={`min-w-0 border-field px-3 lg:basis-0 lg:border-e lg:px-5 ${props.className ?? ''}`}
    >
      <label htmlFor={id} className="block text-xs font-semibold text-muted">
        {props.label}
      </label>
      {props.children(id)}
    </div>
  );
}

/** Gap kept under the floating bar, matching lg:bottom-4. */
const DOCK_GAP = 16;

/** True once the page has been scrolled far enough for the bar to reach the bottom edge. */
function useReached() {
  const slot = useRef<HTMLDivElement>(null);
  const [reached, setReached] = useState(false);
  useEffect(() => {
    const check = () => {
      const box = slot.current?.getBoundingClientRect();
      setReached(!!box && box.height > 0 && box.bottom <= window.innerHeight - DOCK_GAP);
    };
    check();
    window.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      window.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, []);
  return { slot, reached };
}

/**
 * A first step into the calculator: it prices nothing and sends nothing, it only
 * opens /umrah with these details filled in.
 */
export function TripBar() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { slot, reached } = useReached();
  const [trip, setTrip] = useState<Trip>(() => ({
    departureCity: '',
    arrivalDate: '',
    returnDate: '',
    adults: '',
  }));
  const set = <K extends keyof Trip>(key: K, value: Trip[K]) =>
    setTrip((current) => ({ ...current, [key]: value }));

  function submit(event: FormEvent) {
    event.preventDefault();
    void navigate(`/umrah?${tripSearch(trip)}`);
  }

  return (
    <>
      {/* Its place under "How it works". On large screens, once scrolled to, the bar
          stays along the bottom of the window; on phones it is hidden. */}
      <div ref={slot} className="trip-float pt-4 max-sm:hidden lg:h-24">
        <div
          className={`pointer-events-none z-20 print:static ${wrap} ${reached ? 'lg:fixed lg:inset-x-0 lg:bottom-4' : ''}`}
        >
          {/* The calculator checks the values and explains problems in both languages. */}
          <form
            noValidate
            onSubmit={submit}
            aria-label={t('home.trip.label')}
            className="hero-card pointer-events-auto grid grid-cols-2 items-center gap-y-3 border border-field p-3 lg:flex lg:rounded-full! lg:p-2"
          >
            <Field label={t('calc.departureCity')} className="col-span-2 lg:flex-1">
              {(id) => (
                <SelectField
                  id={id}
                  value={trip.departureCity}
                  onChange={(value) => set('departureCity', value)}
                  className={control}
                  options={[
                    { value: '', label: t('calc.chooseCity') },
                    ...PAKISTAN_AIRPORTS.map((airport) => ({
                      value: airport.city,
                      label: `${i18n.language === 'ur' ? airport.labelUr : (airport.label ?? airport.city)} (${ltr(airport.code, i18n.language)})`,
                    })),
                    { value: OTHER_CITY, label: t('calc.otherCity') },
                  ]}
                />
              )}
            </Field>
            <Field label={t('home.trip.departureDate')} className="lg:flex-1">
              {(id) => (
                <input
                  id={id}
                  type="date"
                  min={todayInPakistan()}
                  value={trip.arrivalDate}
                  onChange={(event) => set('arrivalDate', event.target.value)}
                  className={control}
                  dir="ltr"
                />
              )}
            </Field>
            <Field label={t('home.trip.returnDate')} className="lg:flex-1">
              {(id) => (
                <input
                  id={id}
                  type="date"
                  min={trip.arrivalDate || todayInPakistan()}
                  value={trip.returnDate}
                  onChange={(event) => set('returnDate', event.target.value)}
                  className={control}
                  dir="ltr"
                />
              )}
            </Field>
            <Field label={t('calc.adults')} className="col-span-2 lg:flex-1">
              {(id) => (
                <input
                  id={id}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_TRAVELERS}
                  value={trip.adults}
                  placeholder={t('home.trip.howMany')}
                  onChange={(event) => set('adults', event.target.value)}
                  className={control}
                  dir="ltr"
                />
              )}
            </Field>
            <button type="submit" className={`${buttonPrimary} col-span-2 lg:ms-3 lg:shrink-0`}>
              {t('home.trip.submit')}
            </button>
          </form>
        </div>
      </div>
      <p className={`mt-3 text-center text-sm text-ink-2 max-sm:hidden ${wrap}`}>
        {t('home.trip.note')}
      </p>
    </>
  );
}
