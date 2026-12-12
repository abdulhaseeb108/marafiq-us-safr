import { useLocation } from 'react-router-dom';

/** Pop-ups are drawn outside the page, so the page's theme classes are set on them again. */
export function usePopupTheme(): string {
  return useLocation().pathname.startsWith('/admin') ? 'public-theme admin-theme' : 'public-theme';
}
