import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router-dom';
import { Card, SplitPage, ReviewMarker } from '../../components/public-ui';

const POLICIES = ['privacy', 'terms', 'quote-terms'] as const;
type Policy = (typeof POLICIES)[number];
const POLICY_KEY: Record<Policy, string> = {
  privacy: 'privacy',
  terms: 'terms',
  'quote-terms': 'quoteTerms',
};

export function PolicyPage() {
  const { t } = useTranslation();
  const { policy } = useParams();
  if (!POLICIES.includes(policy as Policy)) return <Navigate to="/" replace />;
  const key = POLICY_KEY[policy as Policy];
  return (
    <SplitPage title={t(`site.policies.${key}`)}>
      <Card>
        <p className="mb-3">
          <ReviewMarker label="[LEGAL REVIEW NEEDED]" />
        </p>
        <p>{t(`policy.${key}`)}</p>
        <p className="mt-3 text-sm text-ink-2">{t('policy.placeholder')}</p>
      </Card>
    </SplitPage>
  );
}
