/**
 * The trip search bar under the home hero: the first page of the calculator in one
 * row. "Get my estimate" opens the calculator with these answers filled in
 * (calculator/form.ts formFromSearch), where every page is still checked and can be
 * changed. Nothing is priced here.
 */
import { MAX_NIGHTS_PER_CITY } from '@marafiq/shared';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { CityCombobox } from '../../components/CityCombobox';
import { DatePicker } from '../../components/DatePicker';
import { OTHER_CITY } from '../calculator/form';
import { todayInPakistan } from '../format';
import { usePublicConfig } from '../usePublic';
import { CalendarDays, Hotel, Plane, Users } from 'lucide-react';

/** Most people a search can place in double rooms (20 rooms); larger groups use the full form. */
export const SEARCH_MAX_ADULTS = 40;

const control =
  'block w-full min-w-0 bg-transparent text-base font-medium text-slate-900 outline-none';

function Cell({
  icon,
  label,
  htmlFor,
  children,
}: {
  icon: ReactNode;
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-16 items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 transition-colors focus-within:border-emerald-700 focus-within:bg-white focus-within:ring-2 focus-within:ring-emerald-700/15">
      <span className="text-emerald-800 [&>svg]:size-5">{icon}</span>
      <div className="min-w-0 flex-1">
        <label htmlFor={htmlFor} className="block truncate text-xs text-slate-600">
          {label}
        </label>
        {children}
      </div>
    </div>
  );
}

export function SearchBar() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const config = usePublicConfig();
  const cities = config.status === 'ready' ? config.data.departureCities : [];
  const today = todayInPakistan();
  const id = useId();
  const [city, setCity] = useState('');
  const [date, setDate] = useState('');
  const [makkah, setMakkah] = useState(5);
  const [madinah, setMadinah] = useState(4);
  const [adults, setAdults] = useState(2);
  const [error, setError] = useState<string | null>(null);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const problem = !date
      ? 'calc.errors.dateRequired'
      : date < today
        ? 'calc.errors.datePast'
        : makkah + madinah < 1
          ? 'calc.errors.nightsNone'
          : !Number.isInteger(adults) || adults < 1
            ? 'calc.errors.adults'
            : adults > SEARCH_MAX_ADULTS
              ? 'home.search.tooMany'
              : null;
    setError(problem);
    if (problem) return;
    const query = new URLSearchParams({
      from: 'search',
      city,
      date,
      mk: String(makkah),
      md: String(madinah),
      adults: String(adults),
    });
    void navigate(`/umrah?${query.toString()}`);
  }

  const nights = (value: number, set: (n: number) => void, key: string, label: string) => (
    <Cell icon={<Hotel aria-hidden="true" />} label={label} htmlFor={`${id}-${key}`}>
      <input
        id={`${id}-${key}`}
        type="number"
        inputMode="numeric"
        min={0}
        max={MAX_NIGHTS_PER_CITY}
        value={Number.isNaN(value) ? '' : value}
        onChange={(e) => set(e.target.valueAsNumber)}
        className={control}
      />
    </Cell>
  );

  return (
    <form
      role="search"
      aria-label={t('home.search.label')}
      noValidate
      onSubmit={submit}
      className="relative z-10 -mt-5 sm:-mt-6"
    >
      <div className="grid gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-[1.3fr_1.2fr_0.8fr_0.8fr_0.7fr_auto]">
        <Cell
          icon={<Plane aria-hidden="true" />}
          label={t('calc.departureCity')}
          htmlFor={`${id}-city`}
        >
          <CityCombobox
            id={`${id}-city`}
            value={city}
            onChange={setCity}
            withEstimate={cities}
            other={{ value: OTHER_CITY, label: t('calc.otherCity') }}
            inputClassName={control}
          />
        </Cell>
        <Cell
          icon={<CalendarDays aria-hidden="true" />}
          label={t('calc.arrivalDate')}
          htmlFor={`${id}-date`}
        >
          <DatePicker
            id={`${id}-date`}
            min={today}
            value={date}
            onChange={setDate}
            invalid={Boolean(error?.startsWith('calc.errors.date'))}
            describedBy={error ? `${id}-error` : undefined}
            inputClassName={control}
          />
        </Cell>
        {nights(makkah, setMakkah, 'mk', t('calc.nightsMakkah'))}
        {nights(madinah, setMadinah, 'md', t('calc.nightsMadinah'))}
        <Cell icon={<Users aria-hidden="true" />} label={t('calc.adults')} htmlFor={`${id}-adults`}>
          <input
            id={`${id}-adults`}
            type="number"
            inputMode="numeric"
            min={1}
            max={SEARCH_MAX_ADULTS}
            value={Number.isNaN(adults) ? '' : adults}
            onChange={(e) => setAdults(e.target.valueAsNumber)}
            className={control}
          />
        </Cell>
        <button
          type="submit"
          className="min-h-16 rounded-lg bg-emerald-800 px-6 text-base font-medium text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-900"
        >
          {t('home.search.submit')}
        </button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-2 text-sm font-semibold text-red-800">
          {t(error)}
        </p>
      )}
    </form>
  );
}
