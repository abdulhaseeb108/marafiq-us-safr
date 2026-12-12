import {
  RATE_SHEET_MAX_BYTES,
  type Paged,
  type SourceDocumentView,
  type SupplierView,
} from '@marafiq/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { api, ApiRequestError } from '../../lib/api';
import { useResource } from '../../hooks/useResource';
import { Alert, Button, Field, Note, Section, Select, Success } from '../../components/admin-ui';

const POLL_MS = 4000;

/** One "Send to AI" pressed on this screen, followed until the sheet says how it ended. */
type ReadingRequest =
  /** The request is on its way, or accepted and the outcome not seen yet. */
  | {
      phase: 'sending' | 'waiting';
      packsBefore: string[];
      /** The list as it was at the click: it says nothing about this reading. */
      listAtClick: SourceDocumentView[] | null;
    }
  | { phase: 'done'; at: Date; newPacks: { id: string; packName: string }[] };

const without = (all: Record<string, ReadingRequest>, id: string) =>
  Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));

/** Drafts that a successful new reading would replace. */
const hasUnpublishedPacks = (doc: SourceDocumentView) =>
  doc.packages.some((pack) => pack.status === 'draft' || pack.status === 'needs_review');

export function RateSheetsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { state } = useAuth();
  const isAdmin = state.status === 'authenticated' && state.user.role === 'admin';
  const { items, error, loadFailed, notice, formErrors, busy, run, reload, setError } =
    useResource<SourceDocumentView>('/admin/source-documents?limit=50', 'sheet');
  const [suppliers, setSuppliers] = useState<SupplierView[]>([]);
  /** An empty list must not be read as "there are no suppliers" when it never arrived. */
  const [suppliersFailed, setSuppliersFailed] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [manualFor, setManualFor] = useState<{ id: string; packName: string } | null>(null);
  /** Set when an upload was refused because the same file is already here. */
  const [duplicate, setDuplicate] = useState<{
    id: string;
    fileName: string;
    receivedAt: string;
  } | null>(null);
  /** Set when "Enter by hand" was refused because that pack already exists. */
  const [packClash, setPackClash] = useState<{ id: string; packName: string } | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  /** Sending a file can take a while on a phone: say that it is happening. */
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [requests, setRequests] = useState<Record<string, ReadingRequest>>({});
  /** The sheet waiting for staff to agree that its drafts may be replaced. */
  const [confirmRead, setConfirmRead] = useState<string | null>(null);
  /** The sheet waiting for staff to agree that it may be deleted. */
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  /** Stops a second click that lands before the buttons have been redrawn as disabled. */
  const sendingNow = useRef(new Set<string>());

  const dates = new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  // With seconds, so that two readings in the same minute can be told apart.
  const times = new Intl.DateTimeFormat(i18n.resolvedLanguage, { timeStyle: 'medium' });

  useEffect(() => {
    api<Paged<SupplierView>>('/admin/suppliers?limit=100')
      .then((page) => {
        setSuppliers(page.items.filter((supplier) => supplier.active));
      })
      .catch(() => setSuppliersFailed(true));
  }, []);

  // Reading a sheet takes around a minute: refresh while any is in progress.
  // Also while an accepted request has no outcome yet: the refresh after it may have failed.
  const reading =
    (items ?? []).some((doc) => doc.extractionStatus === 'extracting') ||
    Object.values(requests).some((request) => request.phase === 'waiting');
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [reading, reload]);

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file || !supplierId) return;
    if (file.size > RATE_SHEET_MAX_BYTES) {
      setError(t('admin.errors.file_too_large'));
      return;
    }
    const form = new FormData();
    form.set('supplierId', supplierId);
    form.set('file', file);
    setDuplicate(null);
    setPackClash(null);
    let wasDuplicate = false;
    setUploading(true);
    const ok = await run(async () => {
      try {
        await api('/admin/source-documents', { method: 'POST', form });
      } catch (err) {
        const existing = err instanceof ApiRequestError ? err.fields : undefined;
        if (
          err instanceof ApiRequestError &&
          err.code === 'duplicate_document' &&
          existing?.existingId
        ) {
          wasDuplicate = true;
          setDuplicate({
            id: existing.existingId,
            fileName: existing.existingFileName ?? '',
            receivedAt: existing.existingReceivedAt ?? '',
          });
        }
        throw err;
      }
    }, 'admin.success.fileUploaded');
    setUploading(false);
    // Whether stored or refused as a duplicate, this file needs nothing more.
    if (ok || wasDuplicate) {
      // Chosen again for each sheet: a sheet filed under the wrong supplier would be
      // compared with, and could replace, the wrong company's prices.
      setSupplierId('');
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  /** Scroll to the document that already exists and outline it. */
  function showExisting(id: string) {
    setHighlighted(id);
    document.getElementById(`sheet-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // A reading has ended once a list fetched after the request shows it no longer running.
  // One that ended in failure leaves its reason on the sheet, which is shown instead.
  useEffect(() => {
    for (const [id, request] of Object.entries(requests)) {
      if (request.phase !== 'waiting' || items === request.listAtClick) continue;
      const doc = items?.find((item) => item.id === id);
      if (!doc || doc.extractionStatus === 'extracting') continue;
      setRequests((all) =>
        doc.extractionError
          ? without(all, id)
          : {
              ...all,
              [id]: {
                phase: 'done',
                at: new Date(),
                newPacks: doc.packages.filter((pack) => !request.packsBefore.includes(pack.id)),
              },
            },
      );
    }
  }, [items, requests]);

  async function read(doc: SourceDocumentView) {
    const { id } = doc;
    if (sendingNow.current.has(id)) return;
    sendingNow.current.add(id);
    setConfirmRead(null);
    const request = {
      packsBefore: doc.packages.map((pack) => pack.id),
      listAtClick: items,
    };
    setRequests((all) => ({ ...all, [id]: { ...request, phase: 'sending' } }));
    const ok = await run(() => api(`/admin/source-documents/${id}/extract`, { method: 'POST' }));
    setRequests((all) =>
      ok ? { ...all, [id]: { ...request, phase: 'waiting' } } : without(all, id),
    );
    sendingNow.current.delete(id);
    // A refusal can mean the sheet changed, e.g. a scan has since found it infected.
    if (!ok) void reload();
  }

  async function remove(id: string, includePublished: boolean) {
    setConfirmDelete(null);
    setDuplicate(null);
    setPackClash(null);
    const ok = await run(
      () =>
        api(`/admin/source-documents/${id}${includePublished ? '?includePublished=true' : ''}`, {
          method: 'DELETE',
        }),
      'admin.success.sheetDeleted',
    );
    // A refusal can mean the sheet changed since the list was fetched.
    if (!ok) void reload();
  }

  async function startManual() {
    if (!manualFor) return;
    setPackClash(null);
    setDuplicate(null);
    let createdId: string | undefined;
    const ok = await run(async () => {
      try {
        const pack = await api<{ id: string }>(
          `/admin/source-documents/${manualFor.id}/rate-packages`,
          { method: 'POST', body: { packName: manualFor.packName } },
        );
        createdId = pack.id;
      } catch (err) {
        const existing = err instanceof ApiRequestError ? err.fields : undefined;
        if (
          err instanceof ApiRequestError &&
          err.code === 'pack_name_taken' &&
          existing?.existingId
        ) {
          setPackClash({ id: existing.existingId, packName: existing.existingPackName ?? '' });
        }
        throw err;
      }
    });
    if (ok && createdId) void navigate(`/admin/rate-sheets/${createdId}`);
  }

  const existingDoc = duplicate ? (items ?? []).find((doc) => doc.id === duplicate.id) : undefined;

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold">{t('admin.sheets.title')}</h1>
      {error && !duplicate && !packClash && <Alert>{error}</Alert>}
      {notice && <Success>{notice}</Success>}

      {duplicate && (
        <div role="alert" className="rounded-md border border-amber-400 bg-amber-50 p-4">
          <p className="font-medium">{t('admin.sheets.duplicateTitle')}</p>
          <p className="mt-1 text-sm">
            {t('admin.sheets.duplicateBody', {
              name: duplicate.fileName,
              date: duplicate.receivedAt ? dates.format(new Date(duplicate.receivedAt)) : '',
            })}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            {existingDoc && (
              <a
                href={`#sheet-${duplicate.id}`}
                onClick={(event) => {
                  event.preventDefault();
                  showExisting(duplicate.id);
                }}
                className="font-medium text-emerald-900 underline"
              >
                {t('admin.sheets.duplicateShow')}
              </a>
            )}
            {!existingDoc?.infected && (
              <a
                href={`/api/v1/admin/source-documents/${duplicate.id}/file`}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-emerald-900 underline"
              >
                {t('admin.sheets.duplicateOpen')}
              </a>
            )}
            {existingDoc?.packages.map((pack) => (
              <Link
                key={pack.id}
                to={`/admin/rate-sheets/${pack.id}`}
                className="font-medium text-emerald-900 underline"
              >
                {t('admin.sheets.duplicatePack', { name: pack.packName })}
              </Link>
            ))}
          </div>
        </div>
      )}

      {packClash && (
        <div role="alert" className="rounded-md border border-amber-400 bg-amber-50 p-4">
          <p className="font-medium">
            {t('admin.sheets.packExists', { name: packClash.packName })}
          </p>
          <p className="mt-2 text-sm">
            <Link
              to={`/admin/rate-sheets/${packClash.id}`}
              className="font-medium text-emerald-900 underline"
            >
              {t('admin.sheets.packExistsOpen')}
            </Link>
          </p>
        </div>
      )}

      <Section title={t('admin.sheets.uploadTitle')}>
        {suppliersFailed ? (
          <Alert>{t('admin.errors.suppliers_load_failed')}</Alert>
        ) : suppliers.length === 0 ? (
          <Note>{t('admin.sheets.needSupplier')}</Note>
        ) : (
          <form onSubmit={upload} className="mt-3 grid gap-4 sm:grid-cols-2" noValidate>
            <Select
              id="sheet-supplier"
              label={t('admin.sheets.supplier')}
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              <option value="" disabled>
                {t('admin.sheets.chooseSupplier')}
              </option>
              {suppliers.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.name}
                </option>
              ))}
            </Select>
            <div>
              <label htmlFor="sheet-file" className="block text-sm font-medium">
                {t('admin.sheets.file')}
              </label>
              <input
                id="sheet-file"
                ref={fileInput}
                type="file"
                accept="application/pdf,image/png,image/jpeg"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="mt-1 block min-h-11 w-full rounded-md border border-slate-400 bg-white p-2 text-sm"
              />
              {formErrors.file && <p className="mt-1 text-sm text-red-800">{formErrors.file}</p>}
              <Note>{t('admin.sheets.fileHint')}</Note>
            </div>
            <div className="sm:col-span-2">
              <Button
                type="submit"
                className="w-full sm:w-auto"
                disabled={busy || !file || !supplierId}
              >
                {t(uploading ? 'admin.sheets.uploading' : 'admin.sheets.upload')}
              </Button>
              {/* Says why the button cannot be pressed yet. */}
              {(!supplierId || !file) && !uploading && (
                <Note>
                  {t(
                    supplierId
                      ? 'admin.sheets.chooseFileFirst'
                      : 'admin.sheets.selectSupplierFirst',
                  )}
                </Note>
              )}
              {uploading && (
                <p role="status" className="mt-2 text-sm text-slate-700">
                  {t('admin.sheets.keepOpen')}
                </p>
              )}
            </div>
          </form>
        )}
      </Section>

      <Section title={t('admin.sheets.listTitle')}>
        {items === null ? (
          !loadFailed && <p className="mt-3">{t('admin.common.loading')}</p>
        ) : items.length === 0 ? (
          <Note>{t('admin.sheets.none')}</Note>
        ) : (
          <ul className="mt-3 space-y-3">
            {items.map((doc) => {
              const request = requests[doc.id];
              const awaiting = request?.phase === 'sending' || request?.phase === 'waiting';
              const isReading = doc.extractionStatus === 'extracting' || awaiting;
              const canRead =
                !doc.infected &&
                !doc.packages.some(
                  (pack) => pack.status === 'published' || pack.status === 'superseded',
                );
              // An admin may also delete a published sheet; an infected one is always kept.
              const canDelete = canRead || (isAdmin && !doc.infected);
              // The server marks a failed reading "needs_review" too, but with
              // no draft there is nothing to review.
              const readFailed =
                doc.extractionStatus === 'needs_review' &&
                Boolean(doc.extractionError) &&
                doc.packages.length === 0;
              return (
                <li
                  key={doc.id}
                  id={`sheet-${doc.id}`}
                  className={`rounded-lg border bg-white p-4 ${
                    highlighted === doc.id
                      ? 'border-amber-500 ring-2 ring-amber-400'
                      : 'border-slate-200'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p dir="ltr" className="text-start font-medium break-all">
                        {doc.fileName}
                      </p>
                      <p className="text-sm text-slate-700">
                        {doc.supplierName} · {dates.format(new Date(doc.receivedAt))}
                        {doc.uploadedByName && ` · ${doc.uploadedByName}`}
                      </p>
                      {/* "Not read yet" would suggest an infected file is waiting its turn. */}
                      {!(doc.infected && doc.extractionStatus === 'uploaded') &&
                        !(readFailed && awaiting) && (
                          <p className="mt-1 text-sm">
                            {t(
                              `admin.sheets.status.${readFailed ? 'read_failed' : doc.extractionStatus}`,
                            )}
                          </p>
                        )}
                      {doc.infected && (
                        <p
                          role="alert"
                          className="mt-2 rounded-md border-2 border-red-700 bg-red-50 p-3 text-sm font-semibold text-red-900"
                        >
                          {t('admin.sheets.infected')}
                        </p>
                      )}
                      {/* An earlier failure is not shown while a new attempt is under way. */}
                      {doc.extractionError && !awaiting && !doc.infected && (
                        <p
                          role="alert"
                          className={
                            doc.extractionErrorCode === 'scan_infected'
                              ? 'mt-2 rounded-md border-2 border-red-700 bg-red-50 p-3 text-sm font-semibold text-red-900'
                              : 'mt-1 text-sm text-red-800'
                          }
                        >
                          {t(`admin.sheets.failure.${doc.extractionErrorCode ?? 'read_failed'}`)}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {!doc.infected && (
                        <a
                          href={`/api/v1/admin/source-documents/${doc.id}/file`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-11 items-center rounded-md border border-slate-400 bg-white px-4 text-sm font-medium hover:bg-slate-100"
                        >
                          {t('admin.sheets.viewOriginal')}
                        </a>
                      )}
                      {canRead && (
                        <>
                          <Button
                            disabled={busy || isReading || confirmRead === doc.id}
                            onClick={() => {
                              if (hasUnpublishedPacks(doc)) setConfirmRead(doc.id);
                              else void read(doc);
                            }}
                          >
                            {t(
                              doc.packages.length > 0 || doc.extractionError
                                ? 'admin.sheets.readAgain'
                                : 'admin.sheets.read',
                            )}
                          </Button>
                          <Button
                            variant="secondary"
                            disabled={busy || isReading}
                            onClick={() => setManualFor({ id: doc.id, packName: '' })}
                          >
                            {t('admin.sheets.enterByHand')}
                          </Button>
                        </>
                      )}
                      {canDelete && (
                        <Button
                          variant="secondary"
                          disabled={busy || isReading || confirmDelete === doc.id}
                          onClick={() => setConfirmDelete(doc.id)}
                        >
                          {t('admin.sheets.delete')}
                        </Button>
                      )}
                    </div>
                  </div>

                  {confirmDelete === doc.id && canDelete && !isReading && (
                    <div
                      role="group"
                      aria-label={t('admin.sheets.delete')}
                      className="mt-3 rounded-md border border-red-600 bg-red-50 p-3 text-sm"
                    >
                      <p className="font-medium">
                        {t(
                          canRead ? 'admin.sheets.deleteConfirm' : 'admin.sheets.deleteLiveConfirm',
                        )}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Button disabled={busy} onClick={() => void remove(doc.id, !canRead)}>
                          {t('admin.sheets.deleteContinue')}
                        </Button>
                        <Button variant="secondary" onClick={() => setConfirmDelete(null)}>
                          {t('admin.common.cancel')}
                        </Button>
                      </div>
                    </div>
                  )}

                  {awaiting && (
                    <p
                      role="status"
                      className="mt-3 rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-sm font-medium"
                    >
                      {t('admin.sheets.sending')}
                    </p>
                  )}
                  {request?.phase === 'done' && !isReading && (
                    <div className="mt-3">
                      <Success>
                        {t('admin.sheets.readingDone', {
                          time: times.format(request.at),
                        })}{' '}
                        {request.newPacks.map((pack) => (
                          <Link
                            key={pack.id}
                            to={`/admin/rate-sheets/${pack.id}`}
                            className="ms-2 font-medium text-emerald-900 underline"
                          >
                            {t('admin.sheets.openNewDraft', { name: pack.packName })}
                          </Link>
                        ))}
                      </Success>
                    </div>
                  )}
                  {confirmRead === doc.id && canRead && !isReading && (
                    <div
                      role="group"
                      aria-label={t('admin.sheets.replaceDrafts')}
                      className="mt-3 rounded-md border border-amber-500 bg-amber-50 p-3 text-sm"
                    >
                      <p className="font-medium">{t('admin.sheets.replaceDrafts')}</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Button disabled={busy} onClick={() => void read(doc)}>
                          {t('admin.sheets.replaceContinue')}
                        </Button>
                        <Button variant="secondary" onClick={() => setConfirmRead(null)}>
                          {t('admin.common.cancel')}
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Sending is staff's decision, so what the button does is said beside it. */}
                  {canRead && !isReading && <Note>{t('admin.sheets.aiNotice')}</Note>}

                  {manualFor?.id === doc.id && canRead && (
                    <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-slate-200 pt-4">
                      <div className="min-w-56 flex-1">
                        <Field
                          id={`manual-${doc.id}`}
                          label={t('admin.sheets.packName')}
                          value={manualFor.packName}
                          onChange={(e) => setManualFor({ ...manualFor, packName: e.target.value })}
                        />
                      </div>
                      <Button
                        disabled={busy || manualFor.packName.trim() === ''}
                        onClick={() => void startManual()}
                      >
                        {t('admin.sheets.startPack')}
                      </Button>
                      <Button variant="secondary" onClick={() => setManualFor(null)}>
                        {t('admin.common.cancel')}
                      </Button>
                    </div>
                  )}

                  {doc.packages.length > 0 && (
                    <ul className="mt-4 space-y-2 border-t border-slate-200 pt-3">
                      {doc.packages.map((pack) => (
                        <li
                          key={pack.id}
                          className="flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="text-sm">
                            <Link
                              to={`/admin/rate-sheets/${pack.id}`}
                              className="font-medium text-emerald-900 underline"
                            >
                              {pack.packName}
                            </Link>
                            <span dir="ltr" className="ms-2 text-slate-700">
                              {pack.nightFrom ?? '?'} → {pack.nightTo ?? '?'}
                            </span>
                            <span className="ms-2 text-slate-700">
                              · {t(`admin.pack.status.${pack.status}`)} · v{pack.version}
                            </span>
                          </div>
                          <p className="text-sm">
                            {pack.blockingCount > 0 && (
                              <span className="me-2 rounded bg-red-100 px-2 py-0.5 text-red-900">
                                {t('admin.pack.blockingCount', { count: pack.blockingCount })}
                              </span>
                            )}
                            {pack.warningCount > 0 && (
                              <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-900">
                                {t('admin.pack.warningCount', { count: pack.warningCount })}
                              </span>
                            )}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}
