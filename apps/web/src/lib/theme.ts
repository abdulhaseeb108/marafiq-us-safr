/** The public site's colour theme. The styles are in styles/public-theme.css. */
export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'msf.theme';

export function storedTheme(): Theme {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light'; // storage can be blocked; fall back quietly
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // the choice just will not persist
  }
}
