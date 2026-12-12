import { Menu, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { CurrencyProvider, useCurrency } from '../components/CurrencyContext';
import { selectControl } from '../components/select-control';
import { ThemeToggle } from '../components/ThemeToggle';
import { CURRENCIES, type Currency } from '../lib/format';

export const NAV = [
  { to: '/', key: 'home', end: true },
  { to: '/umrah', key: 'umrah' },
  { to: '/hotels', key: 'hotels' },
  { to: '/flights', key: 'flights' },
  { to: '/visa', key: 'visa' },
  { to: '/transport', key: 'transport' },
  { to: '/about', key: 'about' },
  { to: '/faq', key: 'faq' },
  { to: '/contact', key: 'contact' },
] as const;

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

function CurrencySelect() {
  const { t } = useTranslation();
  const { primary, setPrimary } = useCurrency();
  return (
    <select
      aria-label={t('site.currency')}
      lang="en"
      value={primary}
      onChange={(event) => setPrimary(event.target.value as Currency)}
      className={selectControl}
    >
      {CURRENCIES.map((currency) => (
        <option key={currency} value={currency}>
          {currency}
        </option>
      ))}
    </select>
  );
}

function Header() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const { pathname } = useLocation();

  useEffect(() => setOpen(false), [pathname]);

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `block rounded-full px-3 py-2 ${focus} ${
      isActive ? 'bg-accent/15 font-semibold text-accent-text' : 'text-ink hover:bg-paper-3'
    }`;

  return (
    <header className="site-header print:hidden border-b border-rule bg-paper">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-2">
        <Link to="/" className={`me-auto rounded-md py-2 text-xl font-medium text-ink ${focus}`}>
          {t('app.name')}
        </Link>
        <LanguageSwitch />
        <CurrencySelect />
        <ThemeToggle />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen((value) => !value)}
          className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-field px-4 text-sm lg:hidden ${focus}`}
        >
          {open ? <X className="size-4.5" /> : <Menu className="size-4.5" />}
          {t('site.menu')}
        </button>
      </div>
      <nav aria-label={t('site.mainNav')} className="mx-auto max-w-6xl px-4">
        <ul
          id={menuId}
          className={`${open ? 'flex' : 'hidden'} flex-col gap-1 pb-3 lg:flex lg:flex-row lg:flex-wrap lg:pb-2`}
        >
          {NAV.map((item) => (
            <li key={item.to}>
              <NavLink to={item.to} end={'end' in item} className={linkClass}>
                {t(`site.nav.${item.key}`)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}

function Footer() {
  const { t, i18n } = useTranslation();
  // Non-empty only in languages still waiting for an approved translation. Read the
  // raw value: t() treats "" as missing and would print the key itself.
  const pendingValue: unknown = i18n.getResource(
    i18n.resolvedLanguage ?? i18n.language,
    'translation',
    'site.legal.translationPending',
  );
  const translationPending = typeof pendingValue === 'string' ? pendingValue : '';
  const link = `rounded-sm underline ${focus}`;
  return (
    <footer className="print:hidden mt-24 border-t border-rule bg-paper">
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-12 text-sm text-muted">
        <p className="text-3xl text-ink sm:text-5xl">{t('app.name')}</p>
        <p>{t('site.ratesNotice')}</p>
        <ul className="flex flex-wrap gap-x-4 gap-y-2">
          <li>
            <Link className={link} to="/policies/privacy">
              {t('site.policies.privacy')}
            </Link>
          </li>
          <li>
            <Link className={link} to="/policies/terms">
              {t('site.policies.terms')}
            </Link>
          </li>
          <li>
            <Link className={link} to="/policies/quote-terms">
              {t('site.policies.quoteTerms')}
            </Link>
          </li>
          <li>
            <Link className={link} to="/contact">
              {t('site.nav.contact')}
            </Link>
          </li>
        </ul>
        {/* docs/05 #1 and #2: display name and licence status from the owner; bracketed
            parts are placeholders, never invented. English until an approved Urdu
            translation exists (never machine-translated). Each line is its own isolate
            so English stays in order inside the RTL footer. */}
        <p>
          <bdi lang="en">
            {t('site.legal.company')} — {t('site.legal.service')}
          </bdi>
          <span className="block">
            <bdi lang="en">
              {t('site.legal.licenceStatus')} — {t('site.legal.licenceDetails')}
            </bdi>
          </span>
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
        <p>© {t('app.name')}</p>
      </div>
    </footer>
  );
}

/** Header, footer and the currency choice for every public page. */
export function PublicLayout() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  return (
    <CurrencyProvider>
      <div className="public-theme flex min-h-screen flex-col overflow-x-clip">
        <a
          href="#main"
          className="sr-only rounded-md bg-paper-2 px-3 py-2 focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-10 focus:outline-2 focus:outline-focus"
        >
          {t('site.skip')}
        </a>
        <Header />
        <main
          id="main"
          tabIndex={-1}
          // The home page runs its photograph edge to edge and sets its own container.
          className={
            pathname === '/' ? 'flex-1' : 'mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:py-14'
          }
        >
          <Outlet />
        </main>
        <Footer />
      </div>
    </CurrencyProvider>
  );
}
