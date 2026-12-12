import { useEffect, useId, useState } from 'react';
import {
  CarFront,
  CircleHelp,
  ClipboardCheck,
  Compass,
  Hotel,
  MapPinned,
  Menu as MenuIcon,
  Phone,
  Plane,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { Dropdown } from '../components/Dropdown';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { CurrencyProvider, useCurrency } from './CurrencyContext';
import type { Currency } from './format';

/** The tabs under the site name; the name itself leads home. */
export const NAV = [
  { to: '/umrah', key: 'umrah', Icon: MapPinned },
  { to: '/hotels', key: 'hotels', Icon: Hotel },
  { to: '/flights', key: 'flights', Icon: Plane },
  { to: '/visa', key: 'visa', Icon: ClipboardCheck },
  { to: '/transport', key: 'transport', Icon: CarFront },
  { to: '/faq', key: 'faq', Icon: CircleHelp },
  { to: '/contact', key: 'contact', Icon: Phone },
] as const;

const focus =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800';

const CURRENCIES: readonly Currency[] = ['PKR', 'SAR'];

function CurrencySwitch() {
  const { t } = useTranslation();
  const { primary, setPrimary } = useCurrency();
  return (
    <Dropdown
      tone="light"
      label={t('site.currency')}
      value={primary}
      options={CURRENCIES.map((currency) => ({ value: currency, text: currency, lang: 'en' }))}
      onChange={setPrimary}
      buttonText={primary}
      button={<span lang="en">{primary}</span>}
    />
  );
}

/** Keeps primary links visible on laptops and puts them in a button menu on smaller screens. */
function Header() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();

  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [menuOpen]);

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white text-slate-900">
      <div className="relative mx-auto max-w-7xl px-4">
        <div className="flex min-h-16 items-center justify-between gap-2">
          <Link
            to="/"
            aria-label={t('app.name')}
            className={`inline-flex min-w-0 shrink-0 items-center gap-2 rounded-sm text-base font-semibold tracking-tight sm:text-lg ${focus}`}
          >
            <Compass aria-hidden="true" className="size-6 text-emerald-800" />
            <span className="hidden min-[380px]:inline">{t('app.name')}</span>
          </Link>
          <nav
            id={menuId}
            aria-label={t('site.mainNav')}
            className={`${menuOpen ? 'block' : 'hidden'} absolute inset-x-0 top-full z-30 border-b border-slate-200 bg-white px-4 pb-4 xl:static xl:block xl:flex-1 xl:border-0 xl:bg-transparent xl:px-0 xl:pb-0`}
          >
            <ul
              className={`${menuOpen ? 'grid' : 'hidden'} grid-cols-2 gap-1 xl:flex xl:items-center xl:justify-center`}
            >
              {NAV.map(({ to, key, Icon }) => (
                <li key={to}>
                  <NavLink
                    to={to}
                    onClick={() => setMenuOpen(false)}
                    className={({ isActive }) =>
                      `group flex min-h-11 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors ${focus} ${
                        isActive
                          ? 'bg-emerald-50 text-emerald-900'
                          : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                      }`
                    }
                  >
                    <Icon aria-hidden="true" className="size-4 shrink-0 text-slate-500 xl:hidden" />
                    {t(`site.nav.${key}`)}
                  </NavLink>
                </li>
              ))}
            </ul>
            {menuOpen && (
              <Link
                to="/request-quote"
                onClick={() => setMenuOpen(false)}
                className={`mt-3 flex min-h-11 items-center justify-center rounded-md bg-emerald-800 px-4 text-sm font-medium text-white hover:bg-emerald-900 xl:hidden ${focus}`}
              >
                {t('site.requestQuote')}
              </Link>
            )}
          </nav>
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <CurrencySwitch />
            <LanguageSwitch tone="light" />
            <Link
              to="/request-quote"
              className={`hidden min-h-10 items-center rounded-md bg-emerald-800 px-4 text-sm font-medium text-white transition-colors hover:bg-emerald-900 2xl:inline-flex ${focus}`}
            >
              {t('site.requestQuote')}
            </Link>
            <button
              type="button"
              aria-label={t('site.menu')}
              aria-expanded={menuOpen}
              aria-controls={menuId}
              onClick={() => setMenuOpen((open) => !open)}
              className={`inline-flex size-11 items-center justify-center rounded-md border border-slate-300 text-slate-800 hover:bg-slate-100 xl:hidden ${focus}`}
            >
              {menuOpen ? (
                <X aria-hidden="true" className="size-5" />
              ) : (
                <MenuIcon aria-hidden="true" className="size-5" />
              )}
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}

const FOOTER_COLUMNS = [
  {
    title: 'site.footer.plan',
    links: [
      ['/umrah', 'site.nav.umrah'],
      ['/hotels', 'site.nav.hotels'],
      ['/flights', 'site.nav.flights'],
      ['/visa', 'site.nav.visa'],
      ['/transport', 'site.nav.transport'],
    ],
  },
  {
    title: 'site.footer.help',
    links: [
      ['/faq', 'site.nav.faq'],
      ['/contact', 'site.nav.contact'],
      ['/request-quote', 'site.requestQuote'],
    ],
  },
  {
    title: 'site.footer.policies',
    links: [
      ['/policies/privacy', 'site.policies.privacy'],
      ['/policies/terms', 'site.policies.terms'],
      ['/policies/quote-terms', 'site.policies.quoteTerms'],
    ],
  },
] as const;

function Footer() {
  const { t, i18n } = useTranslation();
  const id = useId();
  // Non-empty only in languages still waiting for an approved translation. Read the
  // raw value: t() treats "" as missing and would print the key itself.
  const pendingValue: unknown = i18n.getResource(
    i18n.resolvedLanguage ?? i18n.language,
    'translation',
    'site.legal.translationPending',
  );
  const translationPending = typeof pendingValue === 'string' ? pendingValue : '';
  const link = `rounded-sm text-slate-300 hover:text-white hover:underline ${focus}`;
  return (
    <footer className="mt-16 border-t border-slate-800 bg-slate-900 text-white">
      <div className="mx-auto max-w-7xl px-4 py-10 text-sm sm:py-12">
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="inline-flex items-center gap-2 text-lg font-semibold text-white">
              <Compass aria-hidden="true" className="size-6 text-emerald-300" />
              {t('app.name')}
            </p>
            <p className="mt-3 max-w-xs text-slate-300">{t('site.ratesNotice')}</p>
          </div>
          {FOOTER_COLUMNS.map((column, index) => (
            <nav key={column.title} aria-labelledby={`${id}-${index}`}>
              <h2 id={`${id}-${index}`} className="font-semibold text-white">
                {t(column.title)}
              </h2>
              <ul className="mt-4 space-y-3">
                {column.links.map(([to, key]) => (
                  <li key={to}>
                    <Link className={link} to={to}>
                      {t(key)}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        {/* docs/05 #1 and #2: display name and licence status from the owner; bracketed
            parts are placeholders, never invented. English until an approved Urdu
            translation exists (never machine-translated). Each line is its own isolate
            so English stays in order inside the RTL footer. */}
        <div className="mt-8 space-y-3 border-t border-slate-700 pt-6 text-slate-300">
          <p className="font-semibold text-white">
            <bdi lang="en">
              {t('site.legal.company')} — {t('site.legal.service')}
            </bdi>
          </p>
          <div className="flex items-start gap-3">
            <Compass aria-hidden="true" className="mt-0.5 size-9 shrink-0 text-emerald-300" />
            <p>
              <bdi lang="en">
                {t('site.legal.licenceStatus')} — {t('site.legal.licenceDetails')}
              </bdi>
              <span className="block">
                <bdi lang="en">{t('site.legal.fulfilment')}</bdi>
              </span>
              {translationPending && (
                // Own line and own isolate: English inside an RTL footer would otherwise
                // mirror the brackets and split around the sentence above.
                <span className="block font-semibold">
                  <bdi lang="en">{translationPending}</bdi>
                </span>
              )}
            </p>
          </div>
          <p>© {t('app.name')}</p>
        </div>
      </div>
    </footer>
  );
}

/** Header, footer and the PKR/SAR choice for every public page. */
export function PublicLayout() {
  const { t } = useTranslation();
  return (
    <CurrencyProvider>
      <div className="flex min-h-screen flex-col overflow-x-clip bg-slate-50 text-slate-900">
        <a
          href="#main"
          className="sr-only rounded-md bg-white px-3 py-2 focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:outline-2 focus:outline-emerald-800"
        >
          {t('site.skip')}
        </a>
        <Header />
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:py-12"
        >
          <Outlet />
        </main>
        <Footer />
      </div>
    </CurrencyProvider>
  );
}
