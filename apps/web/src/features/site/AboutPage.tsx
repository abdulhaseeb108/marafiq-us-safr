import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import photoSmall from '../../assets/photos/kaaba-960.jpg';
import photoLarge from '../../assets/photos/kaaba-1600.jpg';
import { ReviewMarker, buttonPrimary, buttonSecondary } from '../../components/public-ui';

const VALUES = ['clarity', 'trust', 'respect'] as const;
const container = 'mx-auto w-full max-w-6xl px-4';
const urduLines = '[html[lang=ur]_&]:leading-[2.2]';

function Actions({ className }: { className: string }) {
  const { t } = useTranslation();
  return (
    <div className={`flex flex-wrap gap-3 ${className}`}>
      <Link to="/contact" className={buttonPrimary}>
        {t('about.contact')}
      </Link>
      <Link to="/umrah" className={buttonSecondary}>
        {t('about.calculator')}
      </Link>
    </div>
  );
}

/** A deep green sky: the words above, the photograph rising from below them. */
function Hero() {
  const { t } = useTranslation();
  return (
    <section className="about-sky lg:flex lg:h-[min(52rem,calc(100svh-7rem))] lg:min-h-[34rem] lg:flex-col">
      <div className={`${container} pt-14 sm:pt-20`}>
        <div className="mx-auto max-w-2xl">
          <h1 className="text-4xl leading-[1.08] sm:text-6xl [html[lang=ur]_&]:text-4xl">
            {t('about.title')}
          </h1>
          <p className={`mt-5 text-lg text-ink-2 ${urduLines}`}>{t('about.intro')}</p>
          <Actions className="mt-7" />
        </div>
      </div>
      <div className="about-photo mx-auto mt-6 w-full max-w-6xl sm:mt-10 lg:min-h-0 lg:flex-1">
        <img
          src={photoLarge}
          srcSet={`${photoSmall} 960w, ${photoLarge} 1600w`}
          sizes="(min-width: 72rem) 72rem, 100vw"
          width={1600}
          height={1200}
          alt=""
          fetchPriority="high"
          className="h-auto w-full lg:h-full lg:object-cover lg:object-[center_45%]"
        />
      </div>
    </section>
  );
}

export function AboutPage() {
  const { t } = useTranslation();
  return (
    <>
      <Hero />

      <section aria-labelledby="values" className={`${container} pt-24 sm:pt-32`}>
        <h2 id="values" className="text-4xl sm:text-5xl">
          {t('about.valuesTitle')}
        </h2>
        <ul className="mt-12 grid gap-x-10 md:grid-cols-3">
          {VALUES.map((value) => (
            <li key={value} className="border-t border-rule py-6">
              <h3 className="text-2xl">{t(`about.values.${value}.name`)}</h3>
              <p className={`mt-3 text-ink-2 ${urduLines}`}>{t(`about.values.${value}.text`)}</p>
            </li>
          ))}
        </ul>
      </section>

      <section
        aria-labelledby="story"
        className={`${container} grid gap-6 pt-24 sm:pt-32 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16`}
      >
        <h2 id="story" className="text-4xl sm:text-5xl">
          {t('about.storyTitle')}
        </h2>
        <div className="space-y-4">
          {/* The owner has not supplied a history yet (CLAUDE.md rule 8). */}
          <p>
            <ReviewMarker label="[DEMO STORY: CLIENT TO REPLACE]" />
          </p>
          <p className={`max-w-prose text-lg ${urduLines}`}>{t('about.story')}</p>
          <p className="flex flex-wrap gap-2">
            <ReviewMarker label="[FOUNDING YEAR]" />
            <ReviewMarker label="[FOUNDER AND TEAM DETAILS]" />
          </p>
        </div>
      </section>

      <section className={`${container} pt-24 sm:pt-32`}>
        <div className="well grid gap-8 rounded-[18px] bg-paper-2 p-6 sm:p-12 lg:grid-cols-2">
          <div>
            <h2 className="text-3xl sm:text-4xl">{t('about.whoTitle')}</h2>
            <p className={`mt-4 max-w-prose ${urduLines}`}>{t('about.who')}</p>
          </div>
          <div>
            <h2 className="text-3xl sm:text-4xl">{t('about.closingTitle')}</h2>
            <p className={`mt-4 max-w-prose ${urduLines}`}>{t('about.closing')}</p>
            <Actions className="mt-6" />
          </div>
        </div>
      </section>
    </>
  );
}
