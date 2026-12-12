import { useTranslation } from 'react-i18next';
import { ltr } from '../lib/format';
import { useCurrency } from './CurrencyContext';

/** Shown only when USD is chosen: which rate was used, or why there is no USD. */
export function UsdNote({ usdRate }: { usdRate?: string | null }) {
  const { t, i18n } = useTranslation();
  const { primary } = useCurrency();
  if (primary !== 'USD') return null;
  return (
    <p className="text-xs text-muted">
      {usdRate
        ? t('site.usdApprox', { rate: ltr(`1 USD = PKR ${usdRate}`, i18n.language) })
        : t('site.usdUnavailable')}
    </p>
  );
}
