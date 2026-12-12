import { type RatePackageDetailResponse } from '@marafiq/shared';
import { useTranslation } from 'react-i18next';
import { Field, Note, Section } from '../../components/admin-ui';
import { AmountInput } from './AmountInput';
import { KeptNote } from './pack-parts';
import { GROUP_SIZES } from './pack-values';

/** The pack's header and its visa prices. */
export function PackFields({
  pack,
  locked,
  refusals,
  patchPack,
}: {
  pack: RatePackageDetailResponse;
  locked: boolean;
  refusals: number;
  patchPack: (body: object) => unknown;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Section title={t('admin.pack.headerTitle')}>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          {(
            [
              ['packName', 'text'],
              ['seasonLabel', 'text'],
              ['nightFrom', 'date'],
              ['nightTo', 'date'],
              ['issueDate', 'date'],
              ['effectiveFrom', 'date'],
            ] as const
          ).map(([key, type]) => (
            <Field
              key={`${key}-${pack[key] ?? ''}-${refusals}`}
              id={`pack-${key}`}
              type={type}
              dir={type === 'date' ? 'ltr' : undefined}
              label={t(`admin.pack.fields.${key}`)}
              disabled={locked}
              defaultValue={pack[key] ?? ''}
              onBlur={(e) => {
                const value = e.target.value.trim();
                if (value === (pack[key] ?? '')) return;
                if (key === 'packName' && value === '') return;
                void patchPack({ [key]: value === '' ? null : value });
              }}
            />
          ))}
          {(pack.replaceable.length > 0 || pack.supersedesId) && (
            <div className="sm:col-span-2">
              <label htmlFor="pack-replaces" className="block text-sm font-medium">
                {t('admin.pack.replaces')}
              </label>
              <select
                id="pack-replaces"
                disabled={locked}
                value={pack.supersedesId ?? ''}
                onChange={(e) => void patchPack({ supersedesId: e.target.value || null })}
                className="mt-1 block min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 text-base disabled:bg-slate-100"
              >
                <option value="">{t('admin.pack.replacesNone')}</option>
                {pack.replaceable.map((other) => (
                  <option key={other.id} value={other.id}>
                    {other.packName} ({other.nightFrom} → {other.nightTo})
                  </option>
                ))}
              </select>
              <Note>{t('admin.pack.replacesHint')}</Note>
            </div>
          )}
        </div>
      </Section>

      <Section title={t('admin.pack.visaTitle')}>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:gap-4">
          <label className="text-sm">
            <span className="block font-medium">{t('admin.pack.visa.direct')}</span>
            <AmountInput
              refusals={refusals}
              label={t('admin.pack.visa.direct')}
              value={pack.visa.directPerPersonMinor}
              disabled={locked}
              onCommit={(minor) => void patchPack({ visa: { directPerPersonMinor: minor } })}
            />
          </label>
          {GROUP_SIZES.map((size) => (
            <label key={size} className="text-sm">
              <span className="block font-medium">
                {t('admin.pack.visa.indirect', { count: Number(size) })}
              </span>
              <AmountInput
                refusals={refusals}
                label={t('admin.pack.visa.indirect', { count: Number(size) })}
                value={pack.visa.indirectByGroupSizeMinor[size]}
                disabled={locked}
                onCommit={(minor) =>
                  void patchPack({ visa: { indirectByGroupSizeMinor: { [size]: minor } } })
                }
              />
            </label>
          ))}
          <label className="text-sm">
            <span className="block font-medium">{t('admin.pack.visa.infant')}</span>
            <AmountInput
              refusals={refusals}
              label={t('admin.pack.visa.infant')}
              value={pack.visa.infantMinor}
              disabled={locked}
              onCommit={(minor) => void patchPack({ visa: { infantMinor: minor } })}
            />
          </label>
        </div>
        {pack.visa.appliesNote && <Note>{pack.visa.appliesNote}</Note>}
        {pack.visaKeptFrom && <KeptNote kept={pack.visaKeptFrom} />}
      </Section>
    </>
  );
}
