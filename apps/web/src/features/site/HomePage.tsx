import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import photoSmall from '../../assets/photos/kaaba-960.jpg';
import photoLarge from '../../assets/photos/kaaba-1600.jpg';
import { RequestQuoteLink, buttonPrimary, focusRing } from '../../components/public-ui';
import { TripBar } from './TripBar';

const SERVICES = [
  { key: 'umrah', hue: 'bg-tile-a' },
  { key: 'hotels', hue: 'bg-tile-b' },
  { key: 'flights', hue: 'bg-tile-c' },
  { key: 'visa', hue: 'bg-tile-b' },
  { key: 'transport', hue: 'bg-tile-a' },
] as const;
const STEPS = [1, 2, 3] as const;
const HONEST = ['honest1', 'honest2', 'honest3'] as const;
const container = 'mx-auto w-full max-w-6xl px-4';
const urduLines = '[html[lang=ur]_&]:leading-[2.2]';

/** A full-width photograph with the headline beside the Kaaba, never on it. */
function Hero() {
  const { t } = useTranslation();
  return (
    <section className="relative isolate overflow-hidden lg:flex lg:min-h-[min(46rem,calc(100svh-7rem))] lg:items-center">
      <div className={container}>
        <div className="pt-12 pb-8 text-ink lg:max-w-[26rem] lg:py-16">
          <h1 className="text-5xl leading-[1.05] sm:text-6xl [html[lang=ur]_&]:text-4xl">
            {t('home.title')}
          </h1>
          <p className={`mt-6 max-w-prose text-lg ${urduLines}`}>{t('home.intro')}</p>
        </div>
      </div>
      {/* Beside the text on large screens, below it on phones. The edge nearest the
          text fades into the page, well short of the Kaaba in the middle. */}
      <div className="relative lg:absolute lg:inset-y-0 lg:end-0 lg:-z-10 lg:w-[68%]">
        <img
          src={photoLarge}
          srcSet={`${photoSmall} 960w, ${photoLarge} 1600w`}
          sizes="(min-width: 64rem) 68vw, 100vw"
          width={1600}
          height={1200}
          alt=""
          fetchPriority="high"
          className="h-auto w-full lg:h-full lg:object-cover"
        />
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-16 bg-linear-to-b from-paper to-transparent lg:from-25% lg:inset-y-0 lg:end-auto lg:start-0 lg:h-auto lg:w-2/5 lg:bg-linear-to-r lg:rtl:bg-linear-to-l"
        />
      </div>
    </section>
  );
}

/** One calm invitation between the photograph and the steps. */
function Invitation() {
  const { t } = useTranslation();
  return (
    <section
      aria-labelledby="invitation"
      className="bg-linear-to-b from-tile-c to-paper px-4 py-20 text-center text-ink sm:py-32"
    >
      <h2 id="invitation" className="mx-auto max-w-3xl text-4xl leading-tight sm:text-6xl">
        {t('home.ctaTitle')}
      </h2>
      <div className="mt-8">
        <RequestQuoteLink topic="umrah" />
      </div>
    </section>
  );
}

/** The three steps, each with a large number beside it. */
function HowItWorks() {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="how" className={`${container} pt-8 sm:pt-12`}>
      <h2 id="how" className="text-4xl sm:text-5xl">
        {t('home.howTitle')}
      </h2>
      <ol className="mt-10">
        {STEPS.map((n) => (
          <li
            key={n}
            className="grid gap-x-8 gap-y-2 border-t border-rule py-10 sm:py-14 lg:grid-cols-[minmax(0,3fr)_minmax(0,9fr)]"
          >
            <span
              aria-hidden="true"
              className="text-7xl leading-none font-semibold text-accent-text tabular-nums sm:text-8xl"
              dir="ltr"
            >
              {`0${n}`}
            </span>
            <div>
              <h3 className="text-3xl leading-tight sm:text-4xl">{t(`home.stepName${n}`)}</h3>
              <p className={`mt-4 max-w-prose text-ink-2 ${urduLines}`}>{t(`home.step${n}`)}</p>
              {n === 1 && (
                <Link to="/umrah" className={`mt-6 ${buttonPrimary}`}>
                  {t('home.cta')}
                </Link>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Services() {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="services" className={`${container} pt-20 sm:pt-28`}>
      <h2 id="services" className="text-4xl sm:text-5xl">
        {t('home.servicesTitle')}
      </h2>
      <ul className="mt-10 space-y-3">
        {SERVICES.map(({ key, hue }) => (
          <li key={key}>
            <Link
              to={`/${key}`}
              className={`grid min-h-20 items-center gap-x-8 gap-y-1 rounded-[18px] p-5 hover:shadow-lg active:brightness-95 sm:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] sm:px-8 ${hue} ${focusRing}`}
            >
              <span className="text-2xl font-medium text-ink">{t(`site.nav.${key}`)}</span>
              <span className="text-ink">{t(`home.service.${key}`)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What an estimate does and does not promise, set on a butter-yellow card. */
function Honest() {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="honest" className={`${container} pt-20 sm:pt-28`}>
      <div className="well grid gap-8 rounded-[18px] bg-paper-2 p-6 sm:p-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <h2 id="honest" className="text-4xl sm:text-5xl">
          {t('home.honestTitle')}
        </h2>
        <ul className="divide-y divide-rule">
          {HONEST.map((key) => (
            <li key={key} className="py-4 text-lg first:pt-0 last:pb-0">
              {t(`home.${key}`)}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function HomePage() {
  return (
    <>
      <Hero />
      <Invitation />
      <HowItWorks />
      <TripBar />
      <Services />
      <Honest />
    </>
  );
}
