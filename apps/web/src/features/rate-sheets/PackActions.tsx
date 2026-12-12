import { type RatePackageDetailResponse, type RollbackPreview } from '@marafiq/shared';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiRequestError, api } from '../../lib/api';
import { Button } from '../../components/admin-ui';
import { IssueList } from './pack-parts';
import { type Act } from './pack-values';
import { type RatePackState } from './useRatePack';

/** Publishing, checking, rejecting, correcting and going back. */
export function PackActions({
  pack,
  state,
  act,
  lead,
}: {
  /** Shown first on the bar: how far the review has got. */
  lead?: ReactNode;
  pack: RatePackageDetailResponse;
  state: RatePackState;
  act: Act;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { packageId = '' } = useParams();
  const {
    busy,
    setBusy,
    setFailure,
    setNotice,
    accepted,
    setAccepted,
    outOfDate,
    preview,
    setPreview,
    previewAccepted,
    setPreviewAccepted,
    shown,
    refused,
  } = state;
  const base = `/admin/rate-packages/${pack.id}`;
  const editable = pack.status === 'draft' || pack.status === 'needs_review';
  const blocked = busy || outOfDate;
  const expectedRevision = pack.revision;
  const acknowledged = accepted !== null && accepted === pack.warningsFingerprint;
  const { blocking, warnings } = pack.validation;
  // Said beside the greyed Publish button, which otherwise looks broken.
  let publishWhy: string | null = null;
  if (editable && !blocked) {
    if (blocking.length > 0) {
      publishWhy = t('admin.pack.publishBlocked', { count: blocking.length });
    } else if (warnings.length > 0 && !acknowledged) {
      publishWhy = t('admin.pack.publishTickBox');
    }
  }

  /** Shows what going back would do today. Nothing changes until staff confirm it. */
  async function askToRollBack() {
    const from = packageId;
    setBusy(true);
    setFailure(null);
    try {
      const found = await api<RollbackPreview>(`${base}/rollback-preview`);
      if (shown.current !== from) return;
      if (found.revision !== expectedRevision) {
        refused(new ApiRequestError(409, 'pack_changed', 'This pack changed.'));
        return;
      }
      setPreviewAccepted(false);
      setPreview(found);
    } catch (error) {
      if (shown.current === from) refused(error);
    } finally {
      setBusy(false);
    }
  }

  async function correct() {
    const copy = await act(() => api(`${base}/correction`, { method: 'POST' }));
    if (copy) void navigate(`/admin/rate-sheets/${copy.id}`);
  }

  async function rollback(reviewed: RollbackPreview) {
    const restored = await act(() =>
      api(`${base}/rollback`, {
        method: 'POST',
        body: {
          expectedRevision: reviewed.revision,
          previousId: reviewed.previous.id,
          previousRevision: reviewed.previous.revision,
          ...(reviewed.warningsFingerprint && {
            acknowledgedWarnings: reviewed.warningsFingerprint,
          }),
        },
      }),
    );
    if (restored) void navigate(`/admin/rate-sheets/${restored.id}`);
  }

  return (
    <div
      id="pack-actions"
      tabIndex={-1}
      className="flex scroll-mt-4 flex-col items-stretch gap-2 rounded-md border border-slate-200 bg-white p-3 sm:flex-row sm:flex-wrap sm:items-center"
    >
      {lead}
      {editable && (
        <>
          {warnings.length > 0 && (
            <label className="flex min-h-11 basis-full items-start gap-2 py-1 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-5"
                checked={acknowledged}
                disabled={blocked}
                onChange={(e) => setAccepted(e.target.checked ? pack.warningsFingerprint : null)}
              />
              {t('admin.pack.acknowledge', { count: warnings.length })}
            </label>
          )}
          <Button
            aria-describedby={publishWhy ? 'publish-why' : undefined}
            disabled={blocked || blocking.length > 0 || (warnings.length > 0 && !acknowledged)}
            onClick={() =>
              void act(() =>
                api(`${base}/publish`, {
                  method: 'POST',
                  body: {
                    expectedRevision,
                    ...(acknowledged && { acknowledgedWarnings: accepted }),
                  },
                }),
              ).then((done) => done && setNotice(t('admin.success.ratesPublished')))
            }
          >
            {t('admin.pack.publish')}
          </Button>
          <Button
            variant="secondary"
            disabled={blocked}
            onClick={() =>
              void act(
                () => api(`${base}/validate`, { method: 'POST', body: { expectedRevision } }),
                undefined,
                0,
              )
            }
          >
            {t('admin.pack.recheck')}
          </Button>
          <Button
            variant="secondary"
            disabled={blocked}
            onClick={() =>
              void act(() =>
                api(`${base}/reject`, { method: 'POST', body: { expectedRevision } }),
              ).then((done) => done && setNotice(t('admin.success.packRejected')))
            }
          >
            {t('admin.pack.reject')}
          </Button>
          {publishWhy && (
            <p id="publish-why" className="basis-full text-sm text-slate-700">
              {publishWhy}
            </p>
          )}
        </>
      )}
      {pack.status === 'published' && (
        <Button disabled={blocked} onClick={() => void correct()}>
          {t('admin.pack.correct')}
        </Button>
      )}
      {pack.canRollback && (
        <Button variant="secondary" disabled={blocked} onClick={() => void askToRollBack()}>
          {t('admin.pack.rollback')}
        </Button>
      )}
      {preview && (
        <div
          role="group"
          aria-label={t('admin.pack.rollbackReview.title')}
          className="basis-full space-y-2 rounded-md border border-amber-500 bg-amber-50 p-3 text-sm"
        >
          <p className="font-medium">{t('admin.pack.rollbackReview.title')}</p>
          <p>
            {t('admin.pack.rollbackReview.summary', {
              name: preview.previous.packName,
              version: preview.previous.version,
              from: preview.previous.nightFrom ?? '—',
              to: preview.previous.nightTo ?? '—',
              rows: preview.previous.rowCount,
            })}
          </p>
          <IssueList issues={preview.blocking} tone="red" />
          <IssueList issues={preview.warnings} tone="amber" />
          {preview.warningsFingerprint ? (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5 size-5"
                checked={previewAccepted}
                onChange={(e) => setPreviewAccepted(e.target.checked)}
              />
              {t('admin.pack.rollbackReview.accept')}
            </label>
          ) : (
            <p>{t('admin.pack.rollbackReview.clean')}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={blocked || (!!preview.warningsFingerprint && !previewAccepted)}
              onClick={() => void rollback(preview)}
            >
              {t('admin.pack.rollbackReview.confirm')}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setPreview(null)}>
              {t('admin.pack.rollbackReview.cancel')}
            </Button>
          </div>
        </div>
      )}
      {!editable && (
        <p className="text-sm">
          {t(pack.status === 'published' ? 'admin.pack.readOnlyPublished' : 'admin.pack.readOnly')}
        </p>
      )}
    </div>
  );
}
