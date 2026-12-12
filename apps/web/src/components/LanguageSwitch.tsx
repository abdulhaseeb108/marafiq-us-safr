import { LANGUAGES } from '@marafiq/shared';
import { useTranslation } from 'react-i18next';
import { LANGUAGE_NAMES, directionOf } from '../i18n';
import { selectControl } from './select-control';

export function LanguageSwitch() {
  const { t, i18n } = useTranslation();

  return (
    <select
      aria-label={t('language.label')}
      value={i18n.resolvedLanguage}
      onChange={(event) => void i18n.changeLanguage(event.target.value)}
      className={selectControl}
    >
      {LANGUAGES.map((language) => (
        <option key={language} value={language} lang={language} dir={directionOf(language)}>
          {LANGUAGE_NAMES[language]}
        </option>
      ))}
    </select>
  );
}
