import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

export const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800';

export const buttonPrimary = `inline-flex min-h-11 items-center justify-center rounded-md bg-emerald-800 px-5 font-medium text-white transition-colors hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;

export const buttonSecondary = `inline-flex min-h-11 items-center justify-center rounded-md border border-slate-300 bg-white px-5 font-medium text-slate-800 transition-colors hover:border-slate-400 hover:bg-slate-50 ${focusRing}`;

export function PageTitle({ title, intro }: { title: string; intro?: ReactNode }) {
  return (
    <header className="mb-8 max-w-3xl">
      <h1 className="text-3xl leading-tight font-semibold tracking-tight text-slate-950 sm:text-4xl rtl:leading-[1.7]">
        {title}
      </h1>
      {intro && (
        <p className="mt-3 max-w-2xl text-base leading-7 text-slate-600 sm:text-lg">{intro}</p>
      )}
    </header>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
      {title && <h2 className="mb-3 text-lg font-semibold text-slate-950 sm:text-xl">{title}</h2>}
      {children}
    </section>
  );
}

/** Opens the quote request form for a topic (umrah, hotels, flights, visa, transport). */
export function RequestQuoteLink({ topic }: { topic: string }) {
  const { t } = useTranslation();
  return (
    <Link to={`/request-quote?topic=${encodeURIComponent(topic)}`} className={buttonPrimary}>
      {t('site.requestQuote')}
    </Link>
  );
}

/** Text the client or a lawyer must supply before launch. Visible on purpose. */
export function ReviewMarker({ label }: { label: string }) {
  return (
    <span
      lang="en"
      dir="ltr"
      className="rounded bg-amber-100 px-1.5 py-0.5 text-sm font-semibold text-amber-900"
    >
      {label}
    </span>
  );
}
