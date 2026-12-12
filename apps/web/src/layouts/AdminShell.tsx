import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Navigate, Outlet } from 'react-router-dom';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { ThemeToggle } from '../components/ThemeToggle';
import { useAuth } from '../features/auth/AuthContext';
import { menuFor } from './menu';
import { Icon, type IconName } from '../components/admin-icons';
import { Button } from '../components/admin-ui';

const MENU_ICONS: Record<string, IconName> = {
  '/admin': 'home',
  '/admin/leads': 'people',
  '/admin/rate-sheets': 'sheet',
  '/admin/hotels': 'hotel',
  '/admin/suppliers': 'supplier',
  '/admin/flight-estimates': 'flight',
  '/admin/fx': 'fx',
  '/admin/settings': 'settings',
  '/admin/users': 'people',
};

/** Whether staff closed the side menu; remembered in this browser. */
const MENU_CLOSED_KEY = 'msf.adminMenuClosed';

function storedClosed(): boolean {
  try {
    return window.localStorage.getItem(MENU_CLOSED_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Logged-in frame: side menu (on top on a phone), account controls, page content. */
export function AdminShell() {
  const { t } = useTranslation();
  const { state, logout } = useAuth();
  const [closed, setClosed] = useState(storedClosed);

  function toggleMenu() {
    setClosed(!closed);
    try {
      window.localStorage.setItem(MENU_CLOSED_KEY, String(!closed));
    } catch {
      // the choice just will not persist
    }
  }

  if (state.status === 'loading') {
    return <p className="p-6 text-slate-900">{t('admin.common.loading')}</p>;
  }
  if (state.status === 'anonymous') return <Navigate to="/admin/login" replace />;

  const { user } = state;
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 lg:flex">
      <div
        id="admin-menu"
        hidden={closed}
        className={`bg-(--color-site-deep) text-(--color-site-deep-ink) lg:sticky lg:top-0 lg:h-screen lg:w-60 lg:shrink-0 lg:flex-col lg:overflow-y-auto print:hidden ${
          closed ? '' : 'lg:flex'
        }`}
      >
        <p className="flex items-center gap-3 border-b border-(--color-site-deep-rule) px-4 py-4 font-semibold">
          <svg
            viewBox="0 0 32 32"
            aria-hidden="true"
            className="size-8 shrink-0 text-(--color-butter)"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          >
            <path d="M7 7h18v18H7zM16 3.3 28.7 16 16 28.7 3.3 16z" />
          </svg>
          {t('app.name')} · {t('admin.shell.title')}
        </p>
        <nav
          aria-label={t('admin.shell.menu')}
          className="flex flex-wrap gap-1 p-3 lg:flex-col lg:flex-nowrap"
        >
          {menuFor(user.role).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/admin'}
              className={({ isActive }) =>
                `inline-flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--color-butter) ${
                  isActive
                    ? 'bg-(--color-butter) text-(--color-site-deep)'
                    : 'hover:bg-(--color-site-deep-rule)'
                }`
              }
            >
              <Icon name={MENU_ICONS[item.to] ?? 'sheet'} />
              {t(item.labelKey)}
              <span
                aria-hidden="true"
                className="ms-auto hidden size-2 rounded-full bg-current [[aria-current=page]_&]:lg:block"
              />
            </NavLink>
          ))}
        </nav>
        <div className="flex items-center gap-3 border-t border-(--color-site-deep-rule) px-4 py-3 lg:mt-auto">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-(--color-butter) text-(--color-site-deep)">
            <Icon name="people" />
          </span>
          <p className="min-w-0 text-sm">
            <span className="block truncate font-semibold">{user.name}</span>
            {t(`admin.roles.${user.role}`)}
          </p>
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <header className="flex flex-wrap items-center justify-end gap-3 px-4 pt-4 lg:px-8 print:hidden">
          <span className="me-auto">
            <Button
              variant="secondary"
              aria-expanded={!closed}
              aria-controls="admin-menu"
              onClick={toggleMenu}
            >
              <span className="inline-flex items-center gap-2 whitespace-nowrap">
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M3 6h18M3 12h18M3 18h18" />
                </svg>
                {t(closed ? 'admin.shell.showMenu' : 'admin.shell.hideMenu')}
              </span>
            </Button>
          </span>
          <LanguageSwitch />
          <ThemeToggle asSwitch />
          <Button variant="secondary" onClick={() => void logout()}>
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              <Icon name="signOut" className="size-4 rtl:-scale-x-100" />
              {t('admin.shell.logout')}
            </span>
          </Button>
        </header>
        <main className="mx-auto max-w-[96rem] px-4 py-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
