import { Minus, Plus } from 'lucide-react';
import { Accordion } from '@base-ui/react/accordion';
import { useTranslation } from 'react-i18next';
import { SplitPage, focusRing } from '../../components/public-ui';

const FAQ_KEYS = [
  'estimate',
  'requestQuote',
  'expiry',
  'change',
  'currency',
  'documents',
  'booking',
] as const;

export function FaqPage() {
  const { t } = useTranslation();
  return (
    <SplitPage title={t('faq.title')}>
      {/* hiddenUntilFound: the browser's "find in page" still reaches closed answers. */}
      <Accordion.Root
        hiddenUntilFound
        multiple
        className="divide-y divide-rule border-y border-rule"
      >
        {FAQ_KEYS.map((key) => (
          <Accordion.Item key={key} value={key}>
            <Accordion.Header render={<h2 />} className="text-lg">
              <Accordion.Trigger
                className={`group flex min-h-14 w-full cursor-pointer items-center justify-between gap-4 py-4 text-start font-medium ${focusRing}`}
              >
                {t(`faq.items.${key}.q`)}
                <span aria-hidden="true" className="text-accent-text">
                  <Plus className="group-data-panel-open:hidden" />
                  <Minus className="hidden group-data-panel-open:block" />
                </span>
              </Accordion.Trigger>
            </Accordion.Header>
            <Accordion.Panel>
              <p className="max-w-prose pb-5 text-ink-2">{t(`faq.items.${key}.a`)}</p>
            </Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion.Root>
    </SplitPage>
  );
}
