import { useTranslation } from 'react-i18next';
import { Card, SplitPage, RequestQuoteLink } from '../../components/public-ui';

export function TransportPage() {
  const { t } = useTranslation();
  return (
    <SplitPage title={t('transport.title')} intro={t('transport.intro')}>
      <Card>
        <p>{t('transport.visaBus')}</p>
      </Card>
      <RequestQuoteLink topic="transport" />
    </SplitPage>
  );
}
