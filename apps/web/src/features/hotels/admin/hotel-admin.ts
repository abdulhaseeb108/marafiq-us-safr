/** Small facts the admin hotel list works out from a hotel record, and the CSV export. */
import type { City, HotelView, Transport } from '@marafiq/shared';
import { toCsv } from '../../../lib/csv';

export interface HotelFormValues {
  city: City;
  canonicalName: string;
  distanceMeters: string;
  distanceNote: string;
  transport: Transport;
  starRating: string;
}

export const EMPTY_HOTEL: HotelFormValues = {
  city: 'makkah',
  canonicalName: '',
  distanceMeters: '',
  distanceNote: '',
  transport: 'unknown',
  starRating: '',
};

export const formOf = (hotel: HotelView): HotelFormValues => ({
  city: hotel.city,
  canonicalName: hotel.canonicalName,
  distanceMeters: hotel.distanceMeters === null ? '' : String(hotel.distanceMeters),
  distanceNote: hotel.distanceNote,
  transport: hotel.transport,
  starRating: hotel.starRating === null ? '' : String(hotel.starRating),
});

export const bodyOf = (form: HotelFormValues) => ({
  city: form.city,
  canonicalName: form.canonicalName,
  distanceMeters: form.distanceMeters === '' ? null : Number(form.distanceMeters),
  distanceNote: form.distanceNote,
  transport: form.transport,
  starRating: form.starRating === '' ? null : Number(form.starRating),
});

/** The category a sheet prints before the distance: "Economy Plus 1100-M" gives "Economy Plus". */
export const tierOf = (hotel: HotelView): string =>
  hotel.distanceNote.replace(/[\s·-]*\d[\d,]*\s*-?\s*m\b.*$/i, '').trim();

export const isMissingInfo = (hotel: HotelView): boolean =>
  hotel.transport === 'unknown' || hotel.distanceMeters === null;

export function hotelsCsv(hotels: HotelView[]): string {
  const head = [
    'City',
    'Name',
    'Other names',
    'Distance (m)',
    'Distance note',
    'Transport',
    'Star rating',
    'Active',
  ];
  const rows = hotels.map((h) => [
    h.city,
    h.canonicalName,
    h.aliases.join('; '),
    h.distanceMeters,
    h.distanceNote,
    h.transport,
    h.starRating,
    h.active ? 'yes' : 'no',
  ]);
  return toCsv([head, ...rows]);
}
