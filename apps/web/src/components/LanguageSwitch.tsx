import { LANGUAGES, type Language } from '@marafiq/shared';
import { useTranslation } from 'react-i18next';
import { LANGUAGE_NAMES, directionOf } from '../i18n';
import { Dropdown, type DropdownTone } from './Dropdown';
import { LANGUAGE_FLAGS } from './Flags';

const code = (language: Language) => language.toUpperCase();

export function LanguageSwitch({ tone }: { tone?: DropdownTone } = {}) {
  const { t, i18n } = useTranslation();
  const current: Language =
    LANGUAGES.find((language) => language === i18n.resolvedLanguage) ?? LANGUAGES[0];

  const options = LANGUAGES.map((language) => {
    const Flag = LANGUAGE_FLAGS[language];
    return {
      value: language,
      text: LANGUAGE_NAMES[language],
      suffix: `(${code(language)})`,
      icon: <Flag />,
      lang: language,
      dir: directionOf(language),
    };
  });

  const CurrentFlag = LANGUAGE_FLAGS[current];
  return (
    <Dropdown
      tone={tone}
      label={t('language.label')}
      value={current}
      options={options}
      onChange={(language) => void i18n.changeLanguage(language)}
      // e.g. "Language: English (EN)"; contains the visible text at every width.
      buttonText={`${LANGUAGE_NAMES[current]} (${code(current)})`}
      button={
        <>
          <span className="hidden sm:inline-flex">
            <CurrentFlag />
          </span>
          {/* Phones show the code only, so the header fits at 360px. */}
          <span className="sm:hidden" lang="en">
            {code(current)}
          </span>
          <span className="hidden sm:inline">
            <bdi lang={current} dir={directionOf(current)}>
              {LANGUAGE_NAMES[current]}
            </bdi>{' '}
            ({code(current)})
          </span>
        </>
      }
    />
  );
}
