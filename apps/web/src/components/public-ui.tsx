import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

export const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

export const buttonPrimary = `inline-flex min-h-12 items-center justify-center rounded-full bg-accent px-6 text-center font-semibold text-accent-ink hover:bg-accent-hi active:bg-accent-hi disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;

export const buttonSecondary = `inline-flex min-h-12 items-center justify-center rounded-full border border-field bg-transparent px-6 text-center font-semibold text-accent-text hover:bg-paper-3 active:bg-accent/25 disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;

/** Every public page opens with the same deep green band (the About page's style). */
export function PageTitle({ title, intro }: { title: string; intro?: ReactNode }) {
  return (
    <div className="page-band mb-8 rounded-[18px] px-5 py-10 sm:mb-12 sm:px-12 sm:py-16">
      <h1 className="max-w-3xl text-4xl leading-[1.08] sm:text-6xl [html[lang=ur]_&]:text-4xl">
        {title}
      </h1>
      {intro && (
        <p className="mt-5 max-w-prose text-lg text-ink-2 [html[lang=ur]_&]:leading-[2.2]">
          {intro}
        </p>
      )}
    </div>
  );
}

/** A reading page: the band, then its content in one comfortable column. */
export function SplitPage({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <PageTitle title={title} intro={intro} />
      <div className="mx-auto min-w-0 max-w-3xl space-y-6">{children}</div>
    </>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="surface p-5 sm:p-8">
      {title && <h2 className="mb-4 text-xl">{title}</h2>}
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
      className="rounded bg-note-bg px-1.5 py-0.5 text-sm font-semibold text-note"
    >
      {label}
    </span>
  );
}
