import type { HotelView } from '@marafiq/shared';
import {
  ChevronDown,
  Hotel,
  Pencil,
  Tag,
  Trash2,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Note, Textarea } from '../../../components/admin-ui';
import { ltr } from '../../../lib/format';
import { HotelFields } from './HotelFields';
import { bodyOf, formOf, tierOf, type HotelFormValues } from './hotel-admin';

const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800';
const ACTION = `inline-flex min-h-11 items-center gap-2 rounded-md border border-slate-300 bg-white px-4 text-sm font-semibold hover:bg-slate-100 disabled:opacity-60 ${FOCUS}`;
const CHIP = 'inline-flex items-center gap-1 rounded-md border px-3 py-1 text-xs font-medium';

type Panel = 'details' | 'aliases' | 'merge' | 'delete';

function Toggle({
  icon: ToggleIcon,
  open,
  onClick,
  label,
  children,
}: {
  icon?: LucideIcon;
  open: boolean;
  onClick: () => void;
  label?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={ACTION}
      aria-expanded={open}
      aria-label={label}
      onClick={onClick}
    >
      {ToggleIcon && <ToggleIcon className="size-4.5" />}
      {children}
    </button>
  );
}

export function AdminHotelCard({
  hotel,
  packs,
  others,
  canEdit,
  isAdmin,
  busy,
  errors,
  onSave,
  onMerge,
  onDelete,
}: {
  hotel: HotelView;
  /** Published rate packs that price this hotel now. */
  packs: number;
  /** Hotels of the same city this one could be merged into. */
  others: HotelView[];
  canEdit: boolean;
  isAdmin: boolean;
  busy: boolean;
  errors: Record<string, string>;
  /** Resolves true when the change was saved. */
  onSave: (body: object) => Promise<boolean>;
  onMerge: (targetId: string) => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [form, setForm] = useState<HotelFormValues>(() => formOf(hotel));
  const [aliases, setAliases] = useState('');
  const [target, setTarget] = useState('');
  const merged = hotel.mergedIntoId !== null;
  /** Any one of the other names can be the refused one: "aliases.0", "aliases.1", ... */
  const aliasError = Object.entries(errors).find(([key]) => key.startsWith('aliases'))?.[1];

  function toggle(next: Panel) {
    if (next === 'details') setForm(formOf(hotel));
    if (next === 'aliases') setAliases(hotel.aliases.join('\n'));
    setPanel(panel === next ? null : next);
  }

  async function save(event: FormEvent, body: object) {
    event.preventDefault();
    if (await onSave(body)) setPanel(null);
  }

  const place = [
    tierOf(hotel),
    hotel.distanceMeters !== null &&
      t('hotels.badgeDistance', {
        meters: ltr(hotel.distanceMeters.toLocaleString('en-US'), i18n.language),
      }),
  ].filter(Boolean);
  const updated = new Intl.DateTimeFormat(i18n.language === 'ur' ? 'ur-PK' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Karachi',
    numberingSystem: 'latn',
  });
  const changedAt = hotel.updatedAt ?? hotel.createdAt;
  const saveRow = (
    <div className="flex gap-2">
      <Button type="submit" disabled={busy}>
        {t('admin.common.save')}
      </Button>
      <Button variant="secondary" onClick={() => setPanel(null)}>
        {t('admin.common.cancel')}
      </Button>
    </div>
  );

  return (
    <li
      className={`rounded-lg border border-slate-200 bg-white p-4 shadow-sm ${merged ? 'opacity-60' : ''}`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        {/* No photo has been supplied: a drawing, so it is not taken for the building. */}
        <span className="flex size-24 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-700">
          <Hotel className="size-10 [stroke-width:1.25]" />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <h3 className="text-lg font-semibold" lang="en" dir="auto">
            {hotel.canonicalName}
          </h3>
          <p className="flex flex-wrap gap-2">
            <span className={`${CHIP} border-emerald-300 bg-emerald-50`}>
              {place.length > 0 ? place.join(' · ') : t('hotels.distanceUnknown')}
            </span>
            <span
              className={`${CHIP} ${
                hotel.transport === 'unknown'
                  ? 'border-amber-100 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-slate-50'
              }`}
            >
              {hotel.transport === 'unknown' && <TriangleAlert className="size-4.5" />}
              {t('admin.hotels.transportIs', {
                transport: t(`admin.hotels.transports.${hotel.transport}`),
              })}
            </span>
            {hotel.starRating !== null && (
              <span className={`${CHIP} border-slate-200`}>
                {t('admin.hotels.stars', { count: hotel.starRating })}
              </span>
            )}
            {hotel.aliases.length > 0 && (
              <span className={`${CHIP} border-slate-200`}>
                {t('admin.hotels.aka', { names: hotel.aliases.join(' · ') })}
              </span>
            )}
            <span className={`${CHIP} border-slate-200 bg-slate-50`}>
              {packs > 0 ? t('admin.hotels.packs', { count: packs }) : t('admin.hotels.noPacks')}
            </span>
          </p>
          {changedAt && (
            <p className="text-sm text-slate-700">
              {t('admin.hotels.updated', { at: updated.format(new Date(changedAt)) })}
            </p>
          )}
          {merged && <Note>{t('admin.hotels.mergedAway')}</Note>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit && !merged && (
            <>
              <Toggle
                icon={Pencil}
                open={panel === 'details'}
                label={t('admin.hotels.editDetailsFor', { name: hotel.canonicalName })}
                onClick={() => toggle('details')}
              >
                {t('admin.hotels.editDetails')}
              </Toggle>
              <Toggle icon={Tag} open={panel === 'aliases'} onClick={() => toggle('aliases')}>
                {t('admin.hotels.aliasCount', { count: hotel.aliases.length })}
              </Toggle>
              <Toggle open={panel === 'merge'} onClick={() => toggle('merge')}>
                {t('admin.hotels.merge')}
                <ChevronDown className="size-4.5" />
              </Toggle>
            </>
          )}
          {isAdmin && (
            <button
              type="button"
              disabled={busy}
              aria-expanded={panel === 'delete'}
              aria-label={t('admin.hotels.deleteFor', { name: hotel.canonicalName })}
              title={t('admin.hotels.delete')}
              onClick={() => toggle('delete')}
              className={`inline-flex size-11 items-center justify-center rounded-md text-red-800 hover:bg-red-50 ${FOCUS}`}
            >
              <Trash2 />
            </button>
          )}
        </div>
      </div>

      {panel === 'details' && (
        <form
          noValidate
          onSubmit={(e) => void save(e, bodyOf(form))}
          className="mt-4 grid gap-4 border-t border-slate-200 pt-4 sm:grid-cols-2"
        >
          <HotelFields prefix={hotel.id} value={form} errors={errors} onChange={setForm} />
          <div className="sm:col-span-2">{saveRow}</div>
        </form>
      )}

      {panel === 'aliases' && (
        <form
          noValidate
          onSubmit={(e) =>
            void save(e, {
              aliases: aliases
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean),
            })
          }
          className="mt-4 space-y-3 border-t border-slate-200 pt-4"
        >
          <Textarea
            id={`aliases-${hotel.id}`}
            label={t('admin.hotels.aliases')}
            rows={4}
            value={aliases}
            error={aliasError}
            onChange={(e) => setAliases(e.target.value)}
          />
          {saveRow}
        </form>
      )}

      {panel === 'merge' && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-4">
          <select
            aria-label={t('admin.hotels.mergeInto')}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="min-h-11 max-w-full rounded-md border border-slate-400 bg-white px-2 text-sm"
          >
            <option value="">{t('admin.hotels.mergeInto')}</option>
            {others.map((other) => (
              <option key={other.id} value={other.id}>
                {other.canonicalName}
              </option>
            ))}
          </select>
          <Button variant="secondary" disabled={busy || !target} onClick={() => onMerge(target)}>
            {t('admin.hotels.mergeConfirm')}
          </Button>
        </div>
      )}

      {panel === 'delete' && (
        <div className="mt-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm">
          <p className="font-medium">
            {t('admin.hotels.deleteConfirm', { name: hotel.canonicalName })}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={() => {
                setPanel(null);
                onDelete();
              }}
            >
              {t('admin.hotels.deleteContinue')}
            </Button>
            <Button variant="secondary" onClick={() => setPanel(null)}>
              {t('admin.common.cancel')}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
