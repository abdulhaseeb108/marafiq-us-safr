import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { CONTACT } from '../../lib/site';
import {
  Card,
  SplitPage,
  RequestQuoteLink,
  ReviewMarker,
  buttonSecondary,
  focusRing,
} from '../../components/public-ui';
import { usePublicConfig } from '../../hooks/usePublic';

function ContactLine({
  label,
  value,
  href,
}: {
  label: string;
  value: string | null;
  href?: string;
}) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="font-semibold">{label}:</dt>
      <dd>
        {value === null ? (
          <ReviewMarker label="[CLIENT TO PROVIDE]" />
        ) : href ? (
          <a className={`underline ${focusRing}`} href={href} dir="ltr">
            {value}
          </a>
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

export function ContactPage() {
  const { t } = useTranslation();
  const config = usePublicConfig();
  return (
    <SplitPage title={t('contact.title')} intro={t('contact.intro')}>
      <Card>
        <dl className="space-y-2">
          <ContactLine
            label={t('contact.phone')}
            value={CONTACT.phone}
            href={CONTACT.phone ? `tel:${CONTACT.phone}` : undefined}
          />
          <ContactLine
            label={t('contact.whatsapp')}
            value={CONTACT.whatsapp}
            href={
              CONTACT.whatsapp ? `https://wa.me/${CONTACT.whatsapp.replace(/\D/g, '')}` : undefined
            }
          />
          <ContactLine
            label={t('contact.email')}
            value={CONTACT.email}
            href={CONTACT.email ? `mailto:${CONTACT.email}` : undefined}
          />
          <ContactLine label={t('contact.address')} value={CONTACT.address} />
          <ContactLine label={t('contact.hours')} value={CONTACT.hours} />
        </dl>
        {config.status === 'ready' && config.data.responseTimeText && (
          <p className="mt-4 text-sm text-ink-2">{config.data.responseTimeText}</p>
        )}
      </Card>
      <div className="flex flex-wrap gap-3">
        <RequestQuoteLink topic="contact" />
        <Link to="/umrah" className={buttonSecondary}>
          {t('home.cta')}
        </Link>
      </div>
    </SplitPage>
  );
}
