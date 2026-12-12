/** The pack on screen: loading it, and applying or refusing changes to it. */
import {
  type HotelView,
  type Paged,
  type RatePackageDetailResponse,
  type RollbackPreview,
  type SourceDocumentView,
} from '@marafiq/shared';
import { useEffect, useRef, useState } from 'react';
import { ApiRequestError, api } from '../../lib/api';
import { OUT_OF_DATE, type RowFilter } from './pack-values';

export function useRatePack(packageId: string) {
  const [pack, setPack] = useState<RatePackageDetailResponse | null>(null);
  const [doc, setDoc] = useState<SourceDocumentView | null>(null);
  const [hotels, setHotels] = useState<HotelView[]>([]);
  const [hotelsFailed, setHotelsFailed] = useState(false);
  /** What the last change achieved; set only after the server accepted it. */
  const [notice, setNotice] = useState<string | null>(null);
  /** Kept as the error itself, so changing language translates it without a reload. */
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const [busy, setBusy] = useState(false);
  /** The warnings staff ticked, by fingerprint: it accepts no other warnings. */
  const [accepted, setAccepted] = useState<string | null>(null);
  const [outOfDate, setOutOfDate] = useState(false);
  const [alsoChanged, setAlsoChanged] = useState(false);
  const [refusals, setRefusals] = useState(0);
  const [reloads, setReloads] = useState(0);
  const [preview, setPreview] = useState<RollbackPreview | null>(null);
  const [previewAccepted, setPreviewAccepted] = useState(false);
  /** The pack on screen: an answer that arrives after leaving it is ignored. */
  const shown = useRef(packageId);
  const [filter, setFilter] = useState<RowFilter>('all');

  // The message is at the top and the button pressed is often far down: without this a
  // refusal looks like a button that does nothing.
  useEffect(() => {
    if (refusals > 0) {
      document.getElementById('pack-failure')?.scrollIntoView?.({ block: 'center' });
    }
  }, [refusals]);

  // Loads only for another pack or when staff ask. Nothing else here may reload it: a
  // silent reload would put a pack nobody has read in front of the publish button.
  useEffect(() => {
    let current = true;
    shown.current = packageId;
    setPack(null);
    setDoc(null);
    setFailure(null);
    setNotice(null);
    setHotelsFailed(false);
    setBusy(false);
    setAccepted(null);
    setOutOfDate(false);
    setAlsoChanged(false);
    setPreview(null);
    setFilter('all');
    api<RatePackageDetailResponse>(`/admin/rate-packages/${packageId}`)
      .then(async (loaded) => {
        if (!current) return;
        setPack(loaded);
        const source = await api<SourceDocumentView>(
          `/admin/source-documents/${loaded.sourceDocumentId}`,
        );
        if (current) setDoc(source);
      })
      .catch((error: unknown) => {
        if (current) setFailure({ error });
      });
    api<Paged<HotelView>>('/admin/hotels?limit=200')
      .then((page) => {
        if (current) setHotels(page.items);
      })
      .catch(() => {
        if (current) setHotelsFailed(true);
      });
    return () => {
      current = false;
    };
  }, [packageId, reloads]);

  /** A change was refused: show why, put saved figures back, and stop if out of date. */
  function refused(error: unknown) {
    setNotice(null);
    setFailure({ error });
    setRefusals((count) => count + 1);
    setPreview(null);
    if (error instanceof ApiRequestError && OUT_OF_DATE.has(error.code)) {
      setOutOfDate(true);
      setAccepted(null);
    }
  }

  /** Every change returns the whole pack again, re-validated by the server. */
  async function act(
    request: () => Promise<RatePackageDetailResponse>,
    /** Return true when the caller has dealt with the error itself. */
    handled?: (err: unknown) => boolean,
    /** How far this change alone raises the revision; more means someone else changed it too. */
    raises = 1,
  ): Promise<RatePackageDetailResponse | null> {
    const from = pack;
    setBusy(true);
    setFailure(null);
    setNotice(null);
    try {
      const updated = await request();
      if (!from || shown.current !== from.id) return null;
      setPack(updated);
      setAccepted(null);
      setPreview(null);
      setAlsoChanged(updated.id === from.id && updated.revision > from.revision + raises);
      return updated;
    } catch (error) {
      if (shown.current === from?.id && !handled?.(error)) refused(error);
      return null;
    } finally {
      setBusy(false);
    }
  }

  return {
    pack,
    doc,
    hotels,
    setHotels,
    hotelsFailed,
    setHotelsFailed,
    notice,
    setNotice,
    failure,
    setFailure,
    busy,
    setBusy,
    accepted,
    setAccepted,
    outOfDate,
    alsoChanged,
    refusals,
    setReloads,
    preview,
    setPreview,
    previewAccepted,
    setPreviewAccepted,
    shown,
    filter,
    setFilter,
    refused,
    act,
  };
}

export type RatePackState = ReturnType<typeof useRatePack>;
