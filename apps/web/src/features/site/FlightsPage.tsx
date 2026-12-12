import { useTranslation } from 'react-i18next';
import { Card, SplitPage, RequestQuoteLink } from '../../components/public-ui';
import { usePublicConfig } from '../../hooks/usePublic';

export function FlightsPage() {
  const { t } = useTranslation();
  const config = usePublicConfig();
  const cities = config.status === 'ready' ? config.data.departureCities : [];
  return (
    <SplitPage title={t('flights.title')} intro={t('flights.intro')}>
      <Card>
        <p>{t('flights.estimates')}</p>
        {cities.length > 0 ? (
          <p className="mt-2 font-semibold">{cities.join(' · ')}</p>
        ) : (
          config.status === 'ready' && <p className="mt-2">{t('flights.noEstimates')}</p>
        )}
        <p className="mt-3 text-sm text-ink-2">{t('flights.notAFare')}</p>
      </Card>
      <RequestQuoteLink topic="flights" />
    </SplitPage>
  );
}
