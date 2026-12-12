/**
 * A date field: type the date (DD/MM/YYYY) or pick it from a calendar
 * (react-day-picker in a Headless UI Popover). The value stays an ISO date string,
 * "" while incomplete, so forms validate it exactly as before.
 *
 * Typing is kept on purpose: it is the quickest way for keyboard and
 * screen-reader users, and the calendar is one button away for everyone else.
 * The calendar floats above the page (it is anchored, not nested), so a table or
 * card that clips its content cannot cut it off. Escape and a click outside close
 * it and focus returns to the button.
 */
import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react';
import { useEffect, useState, type CSSProperties } from 'react';
import { DayPicker } from 'react-day-picker';
import 'react-day-picker/style.css';
import { useTranslation } from 'react-i18next';
import { dateToIso, dmyToIso, isoToDate, isoToDmy } from './dates';
import { usePopupTheme } from './usePopupTheme';

interface DatePickerProps {
  id: string;
  value: string;
  onChange: (iso: string) => void;
  /** Earliest date that can be picked, ISO. */
  min?: string;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  /** Accessible name when there is no visible label (e.g. inside a table). */
  ariaLabel?: string;
  /** Classes for the text box (the forms' own input style). */
  inputClassName: string;
  /** Classes for the wrapper, e.g. "mt-1". */
  className?: string;
}

const CALENDAR_STYLE = {
  '--rdp-accent-color': 'var(--color-accent)',
  '--rdp-accent-background-color': 'var(--color-paper-3)',
  '--rdp-day-height': '2.375rem',
  '--rdp-day-width': '2.375rem',
  '--rdp-day_button-height': '2.25rem',
  '--rdp-day_button-width': '2.25rem',
} as CSSProperties;

export function DatePicker(props: DatePickerProps) {
  const { t, i18n } = useTranslation();
  const theme = usePopupTheme();
  const [text, setText] = useState(() => isoToDmy(props.value));
  const language = i18n.resolvedLanguage ?? i18n.language;
  const urdu = language === 'ur';

  // A value set from outside (the calendar, a search, a reset) replaces the text,
  // unless the text already says that date.
  useEffect(() => {
    if (dmyToIso(text) !== props.value) setText(isoToDmy(props.value));
    // Only a new value should rewrite what the person is typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.value]);

  const selected = isoToDate(props.value);
  const minDate = props.min ? isoToDate(props.min) : undefined;
  // Urdu month and weekday names come from the browser (no date-fns Urdu locale).
  const urduMonth = new Intl.DateTimeFormat('ur-PK', { month: 'long', year: 'numeric' });
  const urduDay = new Intl.DateTimeFormat('ur-PK', { weekday: 'short' });

  return (
    <Popover className={`relative ${props.className ?? ''}`}>
      {({ close }) => (
        <>
          {/* Dates read left to right in both languages, so the box and its calendar
              button do too (in Urdu the button would otherwise cover the digits). */}
          <div className="relative" dir="ltr">
            <input
              id={props.id}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder={t('site.datePlaceholder')}
              value={text}
              disabled={props.disabled}
              onChange={(e) => {
                setText(e.target.value);
                props.onChange(dmyToIso(e.target.value));
              }}
              aria-label={props.ariaLabel}
              aria-invalid={props.invalid ? true : undefined}
              aria-describedby={props.describedBy}
              className={`${props.inputClassName} pe-11`}
              dir="ltr"
            />
            <PopoverButton
              aria-label={t('site.openCalendar')}
              disabled={props.disabled}
              className="absolute inset-y-0 end-0 flex w-11 items-center justify-center rounded-e-[10px] text-accent-text hover:bg-paper-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus disabled:opacity-50"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              >
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
            </PopoverButton>
          </div>
          <PopoverPanel
            anchor="bottom start"
            style={{ '--anchor-gap': '4px' } as CSSProperties}
            className={`${theme} z-50 rounded-[14px] border border-field bg-paper-2 p-2 text-ink shadow-xl`}
          >
            <DayPicker
              // The library sets its colours on its own root, so they are overridden there.
              style={CALENDAR_STYLE}
              mode="single"
              autoFocus
              selected={selected}
              defaultMonth={selected ?? minDate}
              startMonth={minDate}
              disabled={minDate ? { before: minDate } : undefined}
              weekStartsOn={1}
              dir={urdu ? 'rtl' : 'ltr'}
              lang={language}
              formatters={
                urdu
                  ? {
                      formatCaption: (month) => urduMonth.format(month),
                      formatWeekdayName: (day) => urduDay.format(day),
                    }
                  : undefined
              }
              onSelect={(date) => {
                if (!date) return;
                const iso = dateToIso(date);
                setText(isoToDmy(iso));
                props.onChange(iso);
                close();
              }}
            />
          </PopoverPanel>
        </>
      )}
    </Popover>
  );
}
