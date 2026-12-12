import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { useAuth } from './AuthContext';
import { menuFor } from './menu';
import { Button } from './ui';

const focus =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800';

/** The page the address is on: the longest menu entry that the path starts with. */
function currentItem<T extends { to: string }>(items: T[], pathname: string): T | undefined {
  return items
    .filter((item) =>
      item.to === '/admin'
        ? pathname === '/admin' || pathname === '/admin/'
        : pathname.startsWith(item.to),
    )
    .sort((a, b) => b.to.length - a.to.length)[0];
}

/** Logged-in frame: header, role-aware menu, page content. */
export function AdminShell() {
  const { t } = useTranslation();
  const { state, logout } = useAuth();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const menuId = useId();

  // Close the phone menu after moving to another page.
  useEffect(() => setOpen(false), [pathname]);

  if (state.status === 'loading') {
    return <p className="p-6 text-slate-900">{t('admin.common.loading')}</p>;
  }
  if (state.status === 'anonymous') return <Navigate to="/admin/login" replace />;

  const { user } = state;
  const items = menuFor(user.role);
  const here = currentItem(items, pathname);
  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top_right,_rgba(16,185,129,0.08),_transparent_20rem),#f4f7f5] text-slate-900">
      <header className="border-b border-slate-200/80 bg-white/95 shadow-[0_4px_20px_rgba(15,61,47,0.04)] backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <p className="text-lg font-semibold">
            {t('app.name')} · {t('admin.shell.title')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <LanguageSwitch />
            <Button variant="secondary" onClick={() => void logout()}>
              {t('admin.shell.logout')}
            </Button>
          </div>
        </div>
        <div className="mx-auto max-w-7xl px-4 pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-700">
              {user.name} · {t(`admin.roles.${user.role}`)}
            </p>
            {/* Phones: one button instead of up to eleven, naming the page you are on. */}
            {items.length > 3 && (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={menuId}
                onClick={() => setOpen((value) => !value)}
                className={`inline-flex min-h-11 items-center gap-2 rounded-md border border-slate-400 bg-white px-3 text-sm font-medium md:hidden ${focus}`}
              >
                {t('site.menu')}
                {here && (
                  <span className="rounded bg-emerald-800 px-2 py-0.5 text-xs text-white">
                    {t(here.labelKey)}
                  </span>
                )}
              </button>
            )}
          </div>
          <nav aria-label={t('admin.shell.menu')}>
            <ul
              id={menuId}
              className={`${open || items.length <= 3 ? 'grid' : 'hidden'} mt-2 grid-cols-2 gap-2 sm:grid-cols-3 md:flex md:flex-wrap`}
            >
              {items.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.to === '/admin'}
                    className={({ isActive }) =>
                      `flex min-h-11 items-center rounded-md px-3 text-sm font-medium ${focus} ${
                        isActive ? 'bg-emerald-800 text-white' : 'bg-slate-100 hover:bg-slate-200'
                      }`
                    }
                  >
                    {t(item.labelKey)}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6 sm:py-8">
        <Outlet />
      </main>
    </div>
  );
}
