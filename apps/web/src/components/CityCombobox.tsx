/**
 * Departure city picker (Headless UI Combobox): type a city or its airport code
 * ("lah", "LHE") and choose from the list. The value is the city name, as stored
 * and matched elsewhere; the list shows "Lahore (LHE)".
 */
import {
  Combobox,
  ComboboxButton,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
} from '@headlessui/react';
import { PAKISTAN_AIRPORTS, findAirport, type PakistanAirport } from '@marafiq/shared';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { directionOf } from '../i18n';
import { ltr } from '../lib/format';
import { usePopupTheme } from './usePopupTheme';

interface CityComboboxProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** Cities with a flight estimate; marked in the list. Unlisted ones are added. */
  withEstimate?: readonly string[];
  /** An extra last choice, e.g. { value: '__other__', label: 'Other city' }. */
  other?: { value: string; label: string };
  /** Staff only: offer the typed text as a new city when nothing matches. */
  allowTyped?: boolean;
  invalid?: boolean;
  describedBy?: string;
  /** Classes for the text box (the forms' own input style). */
  inputClassName: string;
  className?: string;
}

interface Choice {
  name: string;
  airport?: PakistanAirport;
  estimate: boolean;
}

export function CityCombobox(props: CityComboboxProps) {
  const { t, i18n } = useTranslation();
  const theme = usePopupTheme();
  const urdu = i18n.language === 'ur';
  const nameOf = (airport: PakistanAirport) =>
    urdu ? airport.labelUr : (airport.label ?? airport.city);
  const [query, setQuery] = useState('');

  const choices = useMemo<Choice[]>(() => {
    const estimates = new Set((props.withEstimate ?? []).map((c) => c.trim().toLowerCase()));
    const listed: Choice[] = PAKISTAN_AIRPORTS.map((airport) => ({
      name: airport.city,
      airport,
      estimate: estimates.has(airport.city.toLowerCase()),
    }));
    // A city staff entered that is not on the list still appears.
    const extra: Choice[] = (props.withEstimate ?? [])
      .filter((c) => !findAirport(c))
      .map((c) => ({ name: c, estimate: true }));
    return [...listed, ...extra].sort((a, b) => a.name.localeCompare(b.name));
  }, [props.withEstimate]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? choices.filter(
        ({ name, airport }) =>
          name.toLowerCase().includes(q) ||
          airport?.code.toLowerCase().startsWith(q) ||
          airport?.label?.toLowerCase().includes(q) ||
          airport?.labelUr.includes(q),
      )
    : choices;
  const typed = query.trim();
  const offerTyped =
    props.allowTyped &&
    typed.length > 1 &&
    !choices.some((c) => c.name.toLowerCase() === typed.toLowerCase());

  const display = (value: string | null) => {
    if (!value) return '';
    if (value === props.other?.value) return props.other.label;
    const airport = findAirport(value);
    return airport ? `${nameOf(airport)} (${ltr(airport.code, i18n.language)})` : value;
  };

  return (
    <div className={`relative ${props.className ?? ''}`}>
      <Combobox
        value={props.value}
        onChange={(value: string | null) => props.onChange(value ?? '')}
        onClose={() => setQuery('')}
        immediate
      >
        <div className="relative">
          <ComboboxInput
            id={props.id}
            displayValue={display}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('calc.chooseCity')}
            autoComplete="off"
            aria-invalid={props.invalid ? true : undefined}
            aria-describedby={props.describedBy}
            className={`${props.inputClassName} pe-10`}
          />
          <ComboboxButton
            aria-label={t('calc.showCities')}
            className="absolute inset-y-0 end-0 flex w-10 items-center justify-center text-muted"
          >
            <svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5" fill="currentColor">
              <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4z" />
            </svg>
          </ComboboxButton>
        </div>
        <ComboboxOptions
          anchor="bottom start"
          modal={false}
          dir={directionOf(i18n.language)}
          className={`${theme} z-50 max-h-72 w-(--input-width) min-w-64 overflow-auto rounded-[14px] border border-field bg-paper-2 py-1 text-ink shadow-xl [--anchor-gap:4px] empty:invisible`}
        >
          {filtered.map((city) => (
            <ComboboxOption
              key={city.name}
              value={city.name}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-3 px-3 text-sm data-focus:bg-paper-3 data-selected:font-semibold"
            >
              <span>{display(city.name)}</span>
              {city.estimate && (
                <span className="shrink-0 rounded-full bg-accent/15 px-2 py-0.5 text-xs text-accent-text">
                  {t('calc.hasFlightEstimate')}
                </span>
              )}
            </ComboboxOption>
          ))}
          {offerTyped && (
            <ComboboxOption
              value={typed}
              className="cursor-pointer px-3 py-2 text-sm data-focus:bg-paper-3"
            >
              {t('calc.useTypedCity', { city: typed })}
            </ComboboxOption>
          )}
          {props.other && (
            <ComboboxOption
              value={props.other.value}
              className="cursor-pointer border-t border-rule px-3 py-2 text-sm data-focus:bg-paper-3"
            >
              {props.other.label}
            </ComboboxOption>
          )}
        </ComboboxOptions>
      </Combobox>
    </div>
  );
}
