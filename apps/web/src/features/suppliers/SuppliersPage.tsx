import type { SourceDocumentView, SupplierType, SupplierView } from '@marafiq/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/admin-icons';
import { Alert, Button, Success } from '../../components/admin-ui';
import { useResource } from '../../hooks/useResource';
import { api } from '../../lib/api';
import { downloadCsv, toCsv } from '../../lib/csv';
import { EMPTY_SUPPLIER, SUPPLIER_TYPES, SupplierFields } from './SupplierFields';
import { SupplierRow, type SupplierPack } from './SupplierRow';

const PAGE_SIZE = 10;
const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800';
const CONTROL = `min-h-11 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold ${FOCUS}`;

/** Published rate packs of each supplier, newest first. Null when they cannot be read. */
function useActivePacks(): Map<string, SupplierPack[]> | null {
  const [packs, setPacks] = useState<Map<string, SupplierPack[]> | null>(null);
  useEffect(() => {
    let live = true;
    api<{ items: SourceDocumentView[] }>('/admin/source-documents?limit=100').then(
      (data) => {
        if (!live) return;
        const bySupplier = new Map<string, SupplierPack[]>();
        for (const sheet of data.items) {
          for (const pack of sheet.packages.filter((p) => p.status === 'published')) {
            const found = bySupplier.get(sheet.supplierId) ?? [];
            bySupplier.set(sheet.supplierId, [...found, { id: pack.id, name: pack.packName }]);
          }
        }
        setPacks(bySupplier);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return packs;
}

export function SuppliersPage() {
  const { t } = useTranslation();
  const { items, error, loadFailed, notice, formErrors, busy, run } = useResource<SupplierView>(
    '/admin/suppliers',
    'supplier',
  );
  const packs = useActivePacks();
  const [form, setForm] = useState(EMPTY_SUPPLIER);
  const [editing, setEditing] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [type, setType] = useState<SupplierType | ''>('');
  const [status, setStatus] = useState<'' | 'active' | 'inactive'>('');
  const [order, setOrder] = useState<'az' | 'za'>('az');
  const [page, setPage] = useState(1);
  const addForm = useRef<HTMLFormElement>(null);

  async function add(event: FormEvent) {
    event.preventDefault();
    setEditing(null);
    const ok = await run(
      () => api('/admin/suppliers', { method: 'POST', body: form }),
      'admin.success.supplierAdded',
    );
    if (ok) setForm(EMPTY_SUPPLIER);
  }

  const setActive = (id: string, active: boolean) =>
    run(
      () =>
        active
          ? api(`/admin/suppliers/${id}`, { method: 'PATCH', body: { active: true } })
          : api(`/admin/suppliers/${id}/deactivate`, { method: 'POST' }),
      'admin.success.saved',
    );

  const all = items ?? [];
  const active = all.filter((supplier) => supplier.active).length;
  const wanted = query.trim().toLowerCase();
  const found = all
    .filter(
      (s) =>
        (type === '' || s.type === type) &&
        (status === '' || s.active === (status === 'active')) &&
        (wanted === '' ||
          [s.name, s.contactName, s.phone, s.email].some((value) =>
            value?.toLowerCase().includes(wanted),
          )),
    )
    .sort((a, b) => (order === 'az' ? 1 : -1) * a.name.localeCompare(b.name));
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const shown = found.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  function exportCsv() {
    const head = ['Name', 'Type', 'Contact', 'Phone', 'Email', 'Notes', 'Active'];
    const rows = all.map((s) => [
      s.name,
      s.type,
      s.contactName,
      s.phone,
      s.email,
      s.notes,
      s.active ? 'yes' : 'no',
    ]);
    downloadCsv('suppliers.csv', toCsv([head, ...rows]));
  }

  /** Choosing a filter or a search starts again at the first page. */
  const filtered =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setPage(1);
    };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold">{t('admin.suppliers.title')}</h1>
          <p className="text-sm text-slate-700">{t('admin.suppliers.subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {items && (
            <p className="text-sm text-slate-700">
              {t('admin.suppliers.totals', {
                total: all.length,
                active,
                inactive: all.length - active,
              })}
            </p>
          )}
          <button
            type="button"
            onClick={() => addForm.current?.querySelector('input')?.focus()}
            className={`inline-flex min-h-11 items-center gap-2 rounded-md bg-emerald-800 px-4 text-sm font-semibold text-white hover:bg-emerald-900 ${FOCUS}`}
          >
            <Icon name="plus" className="size-4" />
            {t('admin.suppliers.new')}
          </button>
          <button
            type="button"
            disabled={all.length === 0}
            onClick={exportCsv}
            className={`${CONTROL} inline-flex items-center gap-2 disabled:opacity-60`}
          >
            <Icon name="download" className="size-4" />
            {t('admin.suppliers.export')}
          </button>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {notice && <Success>{notice}</Success>}

      <div className="grid items-start gap-5 xl:grid-cols-[21rem_1fr]">
        <form
          ref={addForm}
          onSubmit={add}
          noValidate
          aria-labelledby="s-add-title"
          className="space-y-4 rounded-lg border border-t-4 border-slate-200 border-t-(--color-site-accent) bg-white p-5"
        >
          <div>
            <h2 id="s-add-title" className="text-lg font-semibold">
              {t('admin.suppliers.addTitle')}
            </h2>
            <p className="text-sm text-slate-700">{t('admin.suppliers.addHint')}</p>
          </div>
          <SupplierFields
            prefix="s"
            value={form}
            errors={editing ? {} : formErrors}
            onChange={setForm}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {t('admin.suppliers.add')}
            </Button>
            <Button variant="secondary" onClick={() => setForm(EMPTY_SUPPLIER)}>
              {t('admin.suppliers.reset')}
            </Button>
          </div>
        </form>

        <section
          aria-labelledby="s-list-title"
          className="min-w-0 rounded-lg border border-slate-200 bg-white"
        >
          <div className="space-y-4 p-5">
            <div>
              <h2 id="s-list-title" className="text-lg font-semibold">
                {t('admin.suppliers.listTitle')}
              </h2>
              {items && (
                <p className="text-sm text-slate-700">
                  {t('admin.suppliers.count', { total: all.length })}
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="flex min-w-56 flex-1 items-center gap-2 rounded-md border border-slate-300 bg-white px-3">
                <Icon name="search" className="size-4" />
                <input
                  type="search"
                  aria-label={t('admin.suppliers.search')}
                  placeholder={t('admin.suppliers.search')}
                  value={query}
                  onChange={(e) => filtered(setQuery)(e.target.value)}
                  className={`min-h-11 w-full min-w-0 bg-transparent text-sm ${FOCUS}`}
                />
              </div>
              <select
                aria-label={t('admin.suppliers.allTypes')}
                value={type}
                onChange={(e) => filtered(setType)(e.target.value as SupplierType | '')}
                className={CONTROL}
              >
                <option value="">{t('admin.suppliers.allTypes')}</option>
                {SUPPLIER_TYPES.map((value) => (
                  <option key={value} value={value}>
                    {t(`admin.suppliers.types.${value}`)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('admin.suppliers.statusAll')}
                value={status}
                onChange={(e) => filtered(setStatus)(e.target.value as typeof status)}
                className={CONTROL}
              >
                <option value="">{t('admin.suppliers.statusAll')}</option>
                <option value="active">{t('admin.common.active')}</option>
                <option value="inactive">{t('admin.common.inactive')}</option>
              </select>
              <select
                aria-label={t('admin.suppliers.sortAz')}
                value={order}
                onChange={(e) => filtered(setOrder)(e.target.value as typeof order)}
                className={CONTROL}
              >
                <option value="az">{t('admin.suppliers.sortAz')}</option>
                <option value="za">{t('admin.suppliers.sortZa')}</option>
              </select>
            </div>
          </div>

          {items === null ? (
            !loadFailed && <p className="px-5 pb-5">{t('admin.common.loading')}</p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs uppercase text-slate-700">
                    <tr>
                      {[
                        t('admin.suppliers.name'),
                        t('admin.suppliers.type'),
                        t('admin.suppliers.contact'),
                        t('admin.suppliers.packsHead'),
                        t('admin.common.status'),
                      ].map((header) => (
                        <th key={header} scope="col" className="px-4 py-3 text-start font-semibold">
                          {header}
                        </th>
                      ))}
                      <th scope="col" className="px-4 py-3 text-end font-semibold">
                        {t('admin.common.actions')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((supplier) => (
                      <SupplierRow
                        key={supplier.id}
                        supplier={supplier}
                        packs={packs ? (packs.get(supplier.id) ?? []) : null}
                        busy={busy}
                        errors={formErrors}
                        editing={editing === supplier.id}
                        onEdit={(open) => setEditing(open ? supplier.id : null)}
                        onSave={(body) =>
                          void run(
                            () => api(`/admin/suppliers/${supplier.id}`, { method: 'PATCH', body }),
                            'admin.success.saved',
                          ).then((ok) => {
                            if (ok) setEditing(null);
                          })
                        }
                        onSetActive={(value) => void setActive(supplier.id, value)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 p-4 text-sm">
                <p role="note" className="text-slate-700">
                  {found.length === 0
                    ? t('admin.suppliers.noMatch')
                    : t('admin.suppliers.showing', {
                        from: (current - 1) * PAGE_SIZE + 1,
                        to: (current - 1) * PAGE_SIZE + shown.length,
                        total: found.length,
                      })}
                </p>
                {pages > 1 && (
                  <nav aria-label={t('admin.suppliers.pages')} className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      className={`${CONTROL} disabled:opacity-50`}
                      disabled={current === 1}
                      onClick={() => setPage(current - 1)}
                    >
                      {t('admin.suppliers.previous')}
                    </button>
                    {Array.from({ length: pages }, (_, index) => index + 1).map((number) => (
                      <button
                        key={number}
                        type="button"
                        aria-current={number === current ? 'page' : undefined}
                        className={`min-h-11 min-w-11 rounded-md font-semibold ${FOCUS} ${
                          number === current ? 'bg-slate-100' : ''
                        }`}
                        onClick={() => setPage(number)}
                      >
                        {number}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`${CONTROL} disabled:opacity-50`}
                      disabled={current === pages}
                      onClick={() => setPage(current + 1)}
                    >
                      {t('admin.suppliers.next')}
                    </button>
                  </nav>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
