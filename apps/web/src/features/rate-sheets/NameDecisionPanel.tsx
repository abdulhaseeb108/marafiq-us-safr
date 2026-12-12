/**
 * A joined or unclear hotel name on one printed row, kept simple: one line says the problem, the
 * original row is shown, and one click records the answer. The picture check and a fixed reason
 * are attached for the server, which still checks everything and keeps every decision in the
 * history.
 */
import type { HotelRateView, HotelView, NameDecisionView } from '@marafiq/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Button, Note } from '../../components/admin-ui';
import { OriginalRowPicture, type InspectionView } from './OriginalRowPicture';

const STATE_TONE: Record<NameDecisionView['state'], string> = {
  unresolved: 'bg-amber-100 text-amber-900',
  decided: 'bg-emerald-100 text-emerald-900',
  stale: 'bg-red-100 text-red-900',
  reversed: 'bg-slate-200 text-slate-900',
};
const FIELD =
  'min-h-11 w-full rounded-md border border-slate-400 bg-white px-2 text-base sm:text-sm';
/** Stored with the decision; the server needs a reason of at least five letters. */
const AUTO_REASON = 'Admin checked the original row';

export function NameDecisionPanel({
  rate,
  name,
  hotels,
  locked,
  busy,
  onDecide,
}: {
  rate: HotelRateView;
  name: string;
  hotels: HotelView[];
  locked: boolean;
  busy: boolean;
  /** Resolves to null when the server refused it. */
  onDecide: (body: object) => Promise<unknown>;
}) {
  const { t, i18n } = useTranslation();
  const decision = rate.nameDecision;
  const inForce = decision?.state === 'decided' || decision?.state === 'stale';
  /** A row that still needs an answer shows its picture at once; a decided one on request. */
  const [open, setOpen] = useState(decision?.state !== 'decided');
  const [check, setCheck] = useState<InspectionView | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [more, setMore] = useState<string[]>([]);
  const [find, setFind] = useState('');

  const canAct = !!decision?.canDecide && !locked;
  useEffect(() => {
    if (!open || !canAct || check) return;
    let current = true;
    setCheckFailed(false);
    api<InspectionView>(`/admin/hotel-rates/${rate.id}/source-inspection`)
      .then((view) => current && setCheck(view))
      .catch(() => current && setCheckFailed(true));
    return () => {
      current = false;
    };
  }, [open, canAct, check, rate.id]);

  if (!decision) return null;
  const choices = hotels.filter(
    (hotel) => hotel.city === rate.printed.city && hotel.active !== false,
  );
  const named = new Set((decision.names ?? []).map((part) => part.toUpperCase()));
  const matched = choices.filter(
    (h) => named.has(h.canonicalName.toUpperCase()) || h.id === rate.hotelId,
  );
  const missing = (decision.names ?? []).filter(
    (part) => !choices.some((h) => h.canonicalName.toUpperCase() === part.toUpperCase()),
  );
  const needle = find.trim().toUpperCase();
  const shown = choices.filter((h) => !needle || h.canonicalName.toUpperCase().includes(needle));
  const joined = (decision.names?.length ?? 0) > 1;

  async function send(body: object) {
    if (!check) return;
    const done = await onDecide({
      ...body,
      reason: AUTO_REASON,
      inspection: {
        cropSha256: check.inspection.cropSha256,
        documentSha256: check.inspection.documentSha256,
      },
    });
    // The picture belongs to the decision just made; a later change needs a fresh look.
    setCheck(null);
    if (!done) return;
    setMore([]);
    setFind('');
    setOpen(false);
  }

  const one = (hotelId: string) => send({ decision: 'one_hotel', hotelId, confirmOneHotel: true });
  const shared = (hotelIds: string[]) =>
    send({
      decision: 'shared',
      hotelIds,
      confirmShownTogether: true,
      confirmPriceApplies: true,
    });
  const each = (hotelIds: string[]) =>
    send({
      decision: 'each',
      hotelIds,
      confirmShownTogether: true,
      confirmPriceApplies: true,
    });
  const toggle = (id: string) =>
    setMore(more.includes(id) ? more.filter((x) => x !== id) : [...more, id]);
  const off = busy || !check;
  const latest = decision.history[0];

  return (
    <section
      aria-label={t('admin.pack.nameDecision.title', { name })}
      className="mt-3 rounded-md border border-slate-300 bg-slate-50 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-medium">{t('admin.pack.nameDecision.title', { name })}</h4>
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATE_TONE[decision.state]}`}>
          {t(`admin.pack.nameDecision.state.${decision.state}`)}
        </span>
      </div>
      <p className="mt-2">
        {joined ? t('admin.pack.nameDecision.issueJoined') : t('admin.pack.nameDecision.issueOne')}{' '}
        <bdi dir="ltr" className="font-medium">
          {decision.printedText}
        </bdi>
      </p>
      {decision.staleReason && (
        <p role="alert" className="mt-1 text-red-900">
          {t(`admin.pack.nameDecision.stale.${decision.staleReason}`)}
        </p>
      )}
      {!decision.canDecide && <Note>{t('admin.pack.nameDecision.cannot')}</Note>}
      {inForce && latest && !open && (
        <p className="mt-1">
          <span className="font-medium">
            {t(`admin.pack.nameDecision.kind.${latest.decision}`)}
          </span>
          {latest.hotels.length > 0 && (
            <>
              {': '}
              <bdi>{latest.hotels.map((h) => h.name).join(', ')}</bdi>
            </>
          )}
        </p>
      )}

      {canAct && !open && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => setOpen(true)}>
            {t('admin.pack.nameDecision.change')}
          </Button>
        </div>
      )}

      {canAct && open && (
        <div className="mt-3 space-y-3 rounded-md border border-slate-400 bg-white p-3">
          {check ? (
            <OriginalRowPicture view={check} name={name} />
          ) : checkFailed ? (
            <Note>{t('admin.pack.source.check.failed')}</Note>
          ) : (
            <p>{t('admin.pack.source.check.loading')}</p>
          )}

          {missing.length > 0 && (
            <Note>{t('admin.pack.nameDecision.notListed', { names: missing.join(', ') })}</Note>
          )}

          <div className="flex flex-wrap gap-2">
            {matched.map((hotel) => (
              <Button key={hotel.id} disabled={off} onClick={() => void one(hotel.id)}>
                {t('admin.pack.nameDecision.only', { name: hotel.canonicalName })}
              </Button>
            ))}
            {matched.length >= 2 && (
              <Button disabled={off} onClick={() => void each(matched.map((hotel) => hotel.id))}>
                {t('admin.pack.nameDecision.each', { count: matched.length })}
              </Button>
            )}
            {matched.length >= 2 && (
              <Button
                variant="secondary"
                disabled={off}
                onClick={() => void shared(matched.map((hotel) => hotel.id))}
              >
                {matched.length === 2
                  ? t('admin.pack.nameDecision.both')
                  : t('admin.pack.nameDecision.all', { count: matched.length })}
              </Button>
            )}
          </div>

          <details open={matched.length === 0}>
            <summary className="min-h-11 cursor-pointer py-2 font-medium">
              {t('admin.pack.nameDecision.other')}
            </summary>
            <input
              type="search"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder={t('admin.pack.nameDecision.findHotel')}
              aria-label={t('admin.pack.nameDecision.findHotel')}
              className={FIELD}
            />
            <div className="mt-1 max-h-48 overflow-auto">
              {shown.length === 0 ? (
                <p className="py-2">{t('admin.pack.nameDecision.noHotels')}</p>
              ) : (
                shown.map((hotel) => (
                  <label key={hotel.id} className="flex min-h-11 items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-5"
                      checked={more.includes(hotel.id)}
                      onChange={() => toggle(hotel.id)}
                    />
                    <bdi>{hotel.canonicalName}</bdi>
                  </label>
                ))
              )}
            </div>
            <div className="mt-2">
              <Button
                disabled={off || more.length === 0}
                onClick={() => void (more.length === 1 ? one(more[0] ?? '') : each(more))}
              >
                {more.length < 2
                  ? t('admin.pack.nameDecision.saveOne')
                  : t('admin.pack.nameDecision.each', { count: more.length })}
              </Button>
            </div>
          </details>

          <div className="flex flex-wrap gap-2">
            {inForce && (
              <Button
                variant="secondary"
                disabled={off}
                onClick={() => void send({ decision: 'reversed' })}
              >
                {t('admin.pack.nameDecision.undo')}
              </Button>
            )}
            {inForce && (
              <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
                {t('admin.pack.nameDecision.close')}
              </Button>
            )}
          </div>
        </div>
      )}

      {decision.history.length > 0 && (
        <details className="mt-3">
          <summary className="min-h-11 cursor-pointer py-2 font-medium">
            {t('admin.pack.nameDecision.history')}
          </summary>
          <ol className="mt-1 space-y-2">
            {decision.history.map((entry, index) => (
              <li key={entry.id} className="rounded-md border border-slate-300 bg-white p-2">
                <p>
                  <span className="font-medium">
                    {t(`admin.pack.nameDecision.kind.${entry.decision}`)}
                  </span>
                  {' · '}
                  {t(
                    `admin.pack.nameDecision.${
                      index > 0 || !inForce
                        ? 'earlier'
                        : decision.state === 'stale'
                          ? 'lapsed'
                          : 'current'
                    }`,
                  )}
                </p>
                {entry.hotels.length > 0 && (
                  <p>
                    <bdi>{entry.hotels.map((h) => h.name).join(', ')}</bdi>
                  </p>
                )}
                <p className="text-xs text-slate-700">
                  <bdi>{entry.byName ?? '—'}</bdi>
                  {' · '}
                  <bdi dir="ltr">
                    {new Date(entry.at).toLocaleString(i18n.language === 'ur' ? 'ur-PK' : 'en-GB')}
                  </bdi>
                </p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
