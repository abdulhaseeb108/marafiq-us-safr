/** Linking rows to hotels, including the confirmation a doubtful name needs. */
import { type HotelRateView, type HotelView, type Paged } from '@marafiq/shared';
import { useEffect, useRef, useState } from 'react';
import { ApiRequestError, api } from '../../lib/api';
import { type Act } from './pack-values';
import { type RatePackState } from './useRatePack';

export function useHotelLinking(packageId: string, state: RatePackState) {
  const {
    pack,
    hotels,
    setHotels,
    setHotelsFailed,
    setBusy,
    setFailure,
    refused,
    act: send,
  } = state;
  const [mapTo, setMapTo] = useState<Record<string, string>>({});
  /** A link the server refused as doubtful, waiting for staff to confirm that exact pair. */
  const [weakMatch, setWeakMatch] = useState<{
    rateId: string;
    hotelId: string;
    printedName: string;
    hotelName: string;
  } | null>(null);
  const weakPrompt = useRef<HTMLDivElement>(null);
  /** The row to give keyboard focus back to once a link request has finished. */
  const [focusRow, setFocusRow] = useState<string | null>(null);
  /** The row whose staff-price form is open (a price for a row the sheet marks ON BOOKING). */
  const [staffPriceFor, setStaffPriceFor] = useState<string | null>(null);

  // The question needs an answer, so the keyboard goes to it.
  useEffect(() => {
    if (weakMatch) weakPrompt.current?.focus();
  }, [weakMatch]);

  // The button that was pressed is disabled, then often removed, which drops focus
  // to the page. Put it on the row, unless the user has already moved elsewhere.
  useEffect(() => {
    if (focusRow === null) return;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost) document.getElementById(`rate-${focusRow}`)?.focus();
    setFocusRow(null);
  }, [focusRow]);

  /** Every change drops a pending question about a link. */
  const act: Act = (...args) => {
    setWeakMatch(null);
    return send(...args);
  };

  // Another pack, or a reload, drops a question that was about the old one.
  const loading = pack === null;
  useEffect(() => setWeakMatch(null), [packageId, loading]);

  const expectedRevision = pack?.revision;

  /** Adds each hotel named on a shared row; linking the row stays a separate staff decision. */
  async function addHotels(city: string, names: string[]) {
    setBusy(true);
    setFailure(null);
    try {
      for (const canonicalName of names) {
        await api('/admin/hotels', { method: 'POST', body: { city, canonicalName } });
      }
    } catch (error) {
      refused(error);
    }
    try {
      setHotels((await api<Paged<HotelView>>('/admin/hotels?limit=200')).items);
    } catch {
      setHotelsFailed(true);
    }
    setBusy(false);
  }

  async function mapHotel(rate: HotelRateView, hotelId: string, confirmWeakMatch = false) {
    let asked = false;
    await act(
      () =>
        api(`/admin/hotel-rates/${rate.id}/confirm-hotel`, {
          method: 'POST',
          body: {
            action: 'map',
            hotelId,
            ...(confirmWeakMatch && { confirmWeakMatch: true }),
            expectedRevision,
          },
        }),
      (err) => {
        if (!(err instanceof ApiRequestError) || err.code !== 'weak_name_match') return false;
        setWeakMatch({
          rateId: rate.id,
          hotelId,
          printedName: err.fields?.printedName ?? rate.printed.name,
          hotelName:
            err.fields?.hotelName ??
            hotels.find((hotel) => hotel.id === hotelId)?.canonicalName ??
            '',
        });
        asked = true;
        return true;
      },
    );
    if (!asked) setFocusRow(rate.id);
  }

  function cancelWeakMatch(rateId: string) {
    setWeakMatch(null);
    document.getElementById(`same-hotel-${rateId}`)?.focus();
  }

  return {
    mapTo,
    setMapTo,
    weakMatch,
    setWeakMatch,
    weakPrompt,
    staffPriceFor,
    setStaffPriceFor,
    addHotels,
    mapHotel,
    cancelWeakMatch,
    act,
  };
}

export type HotelLinking = ReturnType<typeof useHotelLinking>;
