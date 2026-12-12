import type { SupplierType, SupplierView } from '@marafiq/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/admin-icons';
import { Button } from '../../components/admin-ui';
import { SupplierFields, formOf, type SupplierForm } from './SupplierFields';

const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800';
const ACTION = `inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold hover:bg-slate-100 disabled:opacity-60 ${FOCUS}`;
const PILL =
  'inline-flex items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-medium';
const TYPE_COLOURS: Record<SupplierType, string> = {
  hotel_operator: 'border-emerald-300 bg-emerald-100',
  transport: 'border-sky-300 bg-sky-50 text-sky-900',
  flight_partner: 'border-amber-100 bg-amber-50 text-amber-900',
  other: 'border-slate-300 bg-slate-50',
};

export interface SupplierPack {
  id: string;
  name: string;
}

export function SupplierRow({
  supplier,
  packs,
  busy,
  errors,
  editing,
  onEdit,
  onSave,
  onSetActive,
}: {
  supplier: SupplierView;
  /** Published rate packs, newest first; null when they could not be read. */
  packs: SupplierPack[] | null;
  busy: boolean;
  errors: Record<string, string>;
  editing: boolean;
  onEdit: (open: boolean) => void;
  onSave: (body: SupplierForm) => void;
  onSetActive: (active: boolean) => void;
}) {
  const { t } = useTranslation();
  const [more, setMore] = useState(false);
  const [form, setForm] = useState<SupplierForm>(() => formOf(supplier));

  function toggleEdit() {
    if (!editing) setForm(formOf(supplier));
    onEdit(!editing);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    onSave(form);
  }

  return (
    <>
      <tr className="border-t border-slate-200 align-middle">
        <td className="px-4 py-4 font-semibold">{supplier.name}</td>
        <td className="px-4 py-4">
          <span className={`${PILL} ${TYPE_COLOURS[supplier.type]}`}>
            {t(`admin.suppliers.types.${supplier.type}`)}
          </span>
        </td>
        <td className="px-4 py-4">
          <p className="font-semibold">{supplier.contactName ?? '—'}</p>
          {supplier.phone && (
            <p className="flex items-center gap-1 whitespace-nowrap text-slate-700">
              <Icon name="phone" className="size-4" />
              <span dir="ltr">{supplier.phone}</span>
            </p>
          )}
          {supplier.email && (
            <p className="flex items-center gap-1 text-slate-700">
              <Icon name="mail" className="size-4" />
              <span dir="ltr">{supplier.email}</span>
            </p>
          )}
        </td>
        <td className="px-4 py-4">
          <p className="font-semibold">
            {packs === null ? '—' : t('admin.suppliers.packs', { count: packs.length })}
          </p>
          {packs && packs[0] && (
            <Link
              to={`/admin/rate-sheets/${packs[0].id}`}
              className="inline-flex min-h-11 items-center text-slate-700 underline"
            >
              {packs.length > 1
                ? t('admin.suppliers.morePacks', { pack: packs[0].name, count: packs.length - 1 })
                : packs[0].name}
            </Link>
          )}
        </td>
        <td className="px-4 py-4">
          <span
            className={`${PILL} ${supplier.active ? 'border-emerald-300 bg-emerald-50' : 'border-slate-300 bg-slate-50 text-slate-700'}`}
          >
            <span aria-hidden="true">{supplier.active ? '●' : '○'}</span>
            {t(supplier.active ? 'admin.common.active' : 'admin.common.inactive')}
          </span>
        </td>
        <td className="px-4 py-4">
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={ACTION}
              aria-expanded={editing}
              aria-label={t('admin.suppliers.editFor', { name: supplier.name })}
              onClick={toggleEdit}
            >
              {t('admin.suppliers.edit')}
            </button>
            {supplier.active ? (
              <>
                <Link to="/admin/rate-sheets" className={ACTION}>
                  {t('admin.suppliers.sheets')}
                </Link>
                <div className="relative">
                  <button
                    type="button"
                    className={ACTION}
                    aria-expanded={more}
                    aria-label={t('admin.suppliers.moreFor', { name: supplier.name })}
                    onClick={() => setMore(!more)}
                  >
                    {t('admin.suppliers.more')}
                    <Icon name="chevron" className="size-4" />
                  </button>
                  {more && (
                    <div className="absolute end-0 top-full z-10 mt-1 rounded-md border border-slate-300 bg-white p-1 shadow-sm">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setMore(false);
                          onSetActive(false);
                        }}
                        className={`min-h-11 whitespace-nowrap rounded-md px-3 text-sm font-semibold text-red-800 hover:bg-red-50 ${FOCUS}`}
                      >
                        {t('admin.common.deactivate')}
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <button
                type="button"
                className={ACTION}
                disabled={busy}
                onClick={() => onSetActive(true)}
              >
                {t('admin.common.reactivate')}
              </button>
            )}
          </div>
        </td>
      </tr>
      {editing && (
        <tr className="bg-slate-50">
          <td colSpan={6} className="px-4 py-4">
            <form noValidate onSubmit={save} className="grid max-w-3xl gap-4 sm:grid-cols-2">
              <SupplierFields
                prefix={supplier.id}
                value={form}
                errors={errors}
                onChange={setForm}
              />
              <div className="flex gap-2 sm:col-span-2">
                <Button type="submit" disabled={busy}>
                  {t('admin.common.save')}
                </Button>
                <Button variant="secondary" onClick={() => onEdit(false)}>
                  {t('admin.common.cancel')}
                </Button>
              </div>
            </form>
          </td>
        </tr>
      )}
    </>
  );
}
