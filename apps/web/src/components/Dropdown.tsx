/**
 * A compact pill button that opens a list of choices (language, currency).
 * Menu-button pattern: arrow keys move between choices, Escape closes and
 * returns focus, a click outside closes. The current choice is aria-checked.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface DropdownOption<T extends string> {
  value: T;
  /** Visible text, in its own language and direction. */
  text: string;
  /** Shown after `text` in the page's direction, e.g. "(UR)". */
  suffix?: string;
  icon?: ReactNode;
  lang?: string;
  dir?: 'ltr' | 'rtl';
}

interface DropdownProps<T extends string> {
  /** What is being chosen, e.g. "Language". */
  label: string;
  value: T;
  options: readonly DropdownOption<T>[];
  onChange: (value: T) => void;
  /** Visible content of the button; its text must appear in `buttonText`. */
  button: ReactNode;
  /** Full text of the current choice, for the button's accessible name. */
  buttonText: string;
  /** Appearance for light or dark backgrounds. */
  tone?: DropdownTone;
}

export type DropdownTone = 'solid' | 'light' | 'onDark';

const TRIGGER: Record<DropdownTone, string> = {
  solid: 'bg-emerald-800 text-white hover:bg-emerald-900',
  light: 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
  onDark: 'border border-white/50 text-white hover:bg-white/10 focus-visible:outline-white',
};

const focus =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800';

export function Dropdown<T extends string>({
  label,
  value,
  options,
  onChange,
  button,
  buttonText,
  tone = 'solid',
}: DropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);

  // Close on a click or tap outside.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  // Opening moves focus to the current choice.
  useEffect(() => {
    if (!open) return;
    const current = Math.max(
      0,
      options.findIndex((option) => option.value === value),
    );
    items.current[current]?.focus();
  }, [open, options, value]);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) trigger.current?.focus();
  };

  const onTriggerKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
    }
  };

  const onMenuKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const list = items.current.filter((item): item is HTMLButtonElement => item !== null);
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number) => {
      event.preventDefault();
      list[(to + list.length) % list.length]?.focus();
    };
    if (event.key === 'ArrowDown') move(index + 1);
    else if (event.key === 'ArrowUp') move(index - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(list.length - 1);
    else if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'Tab') close(false);
  };

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${label}: ${buttonText}`}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={onTriggerKey}
        className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-medium ${focus} ${TRIGGER[tone]}`}
      >
        {button}
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`}
          fill="currentColor"
        >
          <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4z" />
        </svg>
      </button>
      {open && (
        <ul
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          className="absolute end-0 top-full z-30 mt-1 min-w-full overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
        >
          {options.map((option, index) => {
            const checked = option.value === value;
            return (
              <li key={option.value} role="none">
                <button
                  ref={(element) => {
                    items.current[index] = element;
                  }}
                  type="button"
                  role="menuitemradio"
                  aria-checked={checked}
                  onClick={() => {
                    onChange(option.value);
                    close(true);
                  }}
                  className={`flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-start text-sm hover:bg-emerald-50 focus-visible:bg-emerald-50 focus-visible:outline-none ${
                    checked ? 'font-semibold text-emerald-900' : 'text-slate-800'
                  }`}
                >
                  {option.icon}
                  <span>
                    <bdi lang={option.lang} dir={option.dir}>
                      {option.text}
                    </bdi>
                    {option.suffix && ` ${option.suffix}`}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
