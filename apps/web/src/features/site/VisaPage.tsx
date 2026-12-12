import { useTranslation } from 'react-i18next';
import { Card, SplitPage, RequestQuoteLink, ReviewMarker } from '../../components/public-ui';

export function VisaPage() {
  const { t } = useTranslation();
  const items = ['passport', 'photo', 'cnic', 'tickets', 'hotel', 'vaccination'] as const;
  return (
    <SplitPage title={t('visa.title')} intro={t('visa.intro')}>
      <Card title={t('visa.checklistTitle')}>
        <p className="mb-3">
          <ReviewMarker label="[CLIENT TO CONFIRM]" />
        </p>
        <ul className="list-disc space-y-2 ps-5">
          {items.map((item) => (
            <li key={item}>{t(`visa.items.${item}`)}</li>
          ))}
        </ul>
        <p className="mt-4 text-sm text-ink-2">{t('visa.noUpload')}</p>
      </Card>
      <p className="font-semibold">{t('visa.authority')}</p>
      <RequestQuoteLink topic="visa" />
    </SplitPage>
  );
}
