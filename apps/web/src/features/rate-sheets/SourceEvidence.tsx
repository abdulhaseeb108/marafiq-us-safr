/**
 * What the supplier sheet printed for a row, kept apart from what was read from it, so staff can
 * check the two and settle any difference. The cells are the model's copy of the printed text;
 * the server reads prices and the pricing mode from them (shared/cells.ts).
 *
 * Settling a difference never changes a price by itself:
 *  - "accept" says the stored figures are what the original prints;
 *  - "keep as price on request" keeps an ON BOOKING row without a price;
 *  - a staff price gives an ON BOOKING row a price, with a reason, and is recorded as the
 *    staff's own, not as read from the sheet.
 */
import {
  parseMajorToMinor,
  type HotelRateView,
  type PriceColumn,
  type PricingMode,
} from '@marafiq/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Button, Note } from '../../components/admin-ui';
import { OriginalRowPicture, type InspectionView } from './OriginalRowPicture';

const COLUMNS: PriceColumn[] = ['quint', 'quad', 'triple', 'double', 'room'];
const BLANK = '—';

function minorFromText(text: string): number | null {
  try {
    const minor = parseMajorToMinor(text.trim());
    return minor > 0 ? minor : null;
  } catch {
    return null;
  }
}

export function SourceEvidence({
  rate,
  name,
  locked,
  busy,
  staffPriceOpen,
  onStaffPriceOpen,
  onSettle,
  flagged,
}: {
  rate: HotelRateView;
  name: string;
  locked: boolean;
  busy: boolean;
  staffPriceOpen: boolean;
  onStaffPriceOpen: (open: boolean) => void;
  onSettle: (body: object) => Promise<unknown>;
  /** A check other than the printed cells asks staff to accept this row. */
  flagged: boolean;
}) {
  const { t } = useTranslation();
  const cells = rate.extracted?.cells ?? null;
  const evidence = rate.sourceEvidence ?? null;
  const [reason, setReason] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [mode, setMode] = useState<PricingMode>('derived_per_person');
  const [room, setRoom] = useState('');
  const [invalid, setInvalid] = useState(false);
  const layout = rate.extracted?.layout ?? null;
  // The row was located on its page image, so its original can be shown and a decision tied to it.
  const located =
    !!layout &&
    layout.page !== undefined &&
    layout.top !== undefined &&
    layout.bottom !== undefined;
  const [check, setCheck] = useState<InspectionView | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);

  // Rows read before the printed cells were recorded have nothing to show here.
  if (!evidence || (!cells && !located)) return null;

  const onRequestSource = evidence.derivedMode === 'on_request';
  const staffPriced = rate.priceOrigin === 'staff_confirmed';
  const unresolved = evidence.findings.length > 0 && !evidence.resolved;
  const canSettle = !locked && !busy;
  // A decision about a located row rests on the row picture the person was shown.
  const inspectionFields =
    located && check
      ? { inspectedOriginal: true, inspection: { cropSha256: check.inspection.cropSha256 } }
      : {};
  // A row located on its page is decided only after its picture has been shown.
  const ready = !located || !!check;
  const canAccept = !onRequestSource && (unresolved || flagged);
  const deciding = canSettle && (unresolved || flagged);

  async function openOriginal() {
    setChecking(true);
    setCheckFailed(false);
    try {
      setCheck(await api<InspectionView>(`/admin/hotel-rates/${rate.id}/source-inspection`));
    } catch {
      setCheckFailed(true);
    } finally {
      setChecking(false);
    }
  }

  // Pressing the button is the statement that the original was compared; the audit keeps it.
  async function decide(resolution: 'accepted_source' | 'keep_on_request') {
    if (!ready) return;
    // Keeping an unlocated ON BOOKING row changes no price, so it claims no comparison.
    const compared = located || resolution === 'accepted_source';
    await onSettle({
      sourceReview: {
        resolution,
        ...(compared && {
          reason:
            resolution === 'accepted_source'
              ? 'Compared with the original: the prices are correct.'
              : 'Compared with the original: the sheet says ON BOOKING.',
          inspectedOriginal: true,
        }),
        ...inspectionFields,
      },
    });
  }

  async function submitStaffPrice() {
    const roomMinor = minorFromText(room);
    if (roomMinor === null || reason.trim().length < 5 || !acknowledged || (located && !check)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    await onSettle({
      pricingMode: mode,
      roomPriceMinor: roomMinor,
      sourceReview: {
        resolution: 'staff_price',
        reason: reason.trim(),
        acknowledged: true,
        ...inspectionFields,
      },
    });
    onStaffPriceOpen(false);
  }

  return (
    <section
      aria-label={t('admin.pack.source.title', { name })}
      className="mt-2 rounded-md border border-slate-300 bg-slate-50 p-3 text-sm"
    >
      {(deciding || (canSettle && onRequestSource && !staffPriced && located)) && (
        <div className="mb-3 space-y-2">
          {located && !check && (
            <Button variant="secondary" disabled={checking} onClick={() => void openOriginal()}>
              {checking ? t('admin.pack.source.check.loading') : t('admin.pack.source.check.open')}
            </Button>
          )}
          {checkFailed && <Note>{t('admin.pack.source.check.failed')}</Note>}
          {check && <OriginalRowPicture view={check} name={name} />}
          {deciding && (
            <div className="flex flex-wrap items-center gap-2">
              {onRequestSource && rate.pricingMode === 'on_request' && (
                <Button disabled={!ready} onClick={() => void decide('keep_on_request')}>
                  {t('admin.pack.source.keepOnRequest')}
                </Button>
              )}
              {canAccept && (
                <Button disabled={!ready} onClick={() => void decide('accepted_source')}>
                  {t('admin.pack.source.accept')}
                </Button>
              )}
              {!ready && <p className="text-slate-700">{t('admin.pack.source.waiting')}</p>}
            </div>
          )}
        </div>
      )}
      <details open={unresolved || onRequestSource}>
        <summary className="min-h-11 cursor-pointer py-2 font-medium">
          {t('admin.pack.source.title', { name })}
        </summary>

        {cells && (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[22rem] text-start">
              <caption className="sr-only">{t('admin.pack.source.cellsFor', { name })}</caption>
              <thead>
                <tr>
                  <th scope="col" className="pe-2 text-start font-medium">
                    {t('admin.pack.source.distance')}
                  </th>
                  {COLUMNS.map((column) => (
                    <th key={column} scope="col" className="pe-2 text-start font-medium">
                      {column === 'room'
                        ? t('admin.pack.room')
                        : t(`admin.pack.occupancy.${column}`)}
                    </th>
                  ))}
                  <th scope="col" className="text-start font-medium">
                    {t('admin.pack.source.label')}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="pe-2" dir="auto">
                    {cells.distance || BLANK}
                  </td>
                  {COLUMNS.map((column) => (
                    <td key={column} className="pe-2" dir="auto">
                      {cells[column] || BLANK}
                    </td>
                  ))}
                  <td dir="auto">{cells.rowLabel || BLANK}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        <p className="mt-2">
          {t('admin.pack.source.reads', {
            mode: evidence.derivedMode
              ? t(`admin.pack.modes.${evidence.derivedMode}`)
              : t('admin.pack.source.noMode'),
          })}
        </p>

        <p className="mt-1 font-medium">
          {t(`admin.pack.source.origin.${rate.priceOrigin ?? 'extracted'}`)}
          {rate.sourceReview && (
            <span className="font-normal">
              {' · '}
              {t(`admin.pack.source.review.${rate.sourceReview.resolution}`, {
                name: rate.sourceReview.byName ?? '—',
              })}
              {rate.sourceReview.reason ? ` “${rate.sourceReview.reason}”` : ''}
              {rate.sourceReview.inspection && (
                <span className="block text-xs font-normal" dir="ltr">
                  {t('admin.pack.source.check.recorded', {
                    page: rate.sourceReview.inspection.page,
                    crop: rate.sourceReview.inspection.cropSha256.slice(0, 16),
                  })}
                </span>
              )}
            </span>
          )}
        </p>

        {evidence.findings.length > 0 && (
          <div className="mt-2">
            <p className="font-medium">
              {unresolved ? t('admin.pack.source.problems') : t('admin.pack.source.settled')}
            </p>
            <ul className="list-disc ps-5">
              {evidence.findings.map((finding, index) => (
                <li key={`${finding.code}-${index}`}>{finding.message}</li>
              ))}
            </ul>
          </div>
        )}

        {canSettle && onRequestSource && !staffPriced && !staffPriceOpen && (
          <div className="mt-2">
            <Button variant="secondary" onClick={() => onStaffPriceOpen(true)}>
              {t('admin.pack.source.givePrice')}
            </Button>
          </div>
        )}

        {canSettle && onRequestSource && staffPriceOpen && (
          <form
            className="mt-3 space-y-2 rounded-md border border-amber-500 bg-amber-50 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submitStaffPrice();
            }}
          >
            <p className="font-medium text-amber-900">{t('admin.pack.source.staffPriceWarning')}</p>
            <label className="block text-xs">
              <span className="block">{t('admin.pack.mode')}</span>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as PricingMode)}
                className="min-h-11 rounded-md border border-slate-400 bg-white px-2 text-base sm:text-sm"
              >
                <option value="derived_per_person">
                  {t('admin.pack.modes.derived_per_person')}
                </option>
                <option value="flat_per_room">{t('admin.pack.modes.flat_per_room')}</option>
              </select>
            </label>
            <label className="block text-xs">
              <span className="block">{t('admin.pack.room')}</span>
              <input
                inputMode="decimal"
                value={room}
                onChange={(e) => setRoom(e.target.value)}
                className="min-h-11 w-32 rounded-md border border-slate-400 bg-white px-2 text-base sm:text-sm"
              />
            </label>
            <p className="text-xs text-slate-700">{t('admin.pack.source.staffPriceHint')}</p>
            <label className="block text-xs">
              <span className="block">{t('admin.pack.source.reason')}</span>
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={300}
                className="min-h-11 w-full rounded-md border border-slate-400 bg-white px-2 text-base sm:text-sm"
              />
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                className="mt-1 size-5"
              />
              <span>{t('admin.pack.source.acknowledge')}</span>
            </label>
            {invalid && <Note>{t('admin.pack.source.staffPriceInvalid')}</Note>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy}>
                {t('admin.pack.source.savePrice')}
              </Button>
              <Button variant="secondary" onClick={() => onStaffPriceOpen(false)}>
                {t('admin.pack.source.cancel')}
              </Button>
            </div>
          </form>
        )}
      </details>
    </section>
  );
}
