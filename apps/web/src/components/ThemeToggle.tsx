import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { applyTheme, storedTheme } from '../lib/theme';

/** Bright (the default) or dark, for the public site. */
export function ThemeToggle({ asSwitch = false }: { asSwitch?: boolean }) {
  const { t } = useTranslation();
  const [theme, setTheme] = useState(storedTheme);
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      aria-pressed={dark}
      onClick={() => {
        const next = dark ? 'light' : 'dark';
        applyTheme(next);
        setTheme(next);
      }}
      className={`min-h-11 min-w-11 rounded-full text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
        asSwitch
          ? 'inline-flex items-center gap-2 px-2'
          : `border px-3 ${dark ? 'border-accent bg-accent text-accent-ink' : 'border-field bg-paper-2 text-ink'}`
      }`}
    >
      {asSwitch && (
        <span
          aria-hidden="true"
          className={`flex h-6 w-11 items-center rounded-full border border-field p-0.5 ${
            dark ? 'justify-end bg-accent' : 'justify-start bg-paper-3'
          }`}
        >
          <span className="size-4 rounded-full bg-paper-2 shadow" />
        </span>
      )}
      {t('site.darkTheme')}
    </button>
  );
}
