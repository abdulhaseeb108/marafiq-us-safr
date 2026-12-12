/**
 * Trip details carried from the home page into the calculator, in the address.
 * Anyone can edit an address, so only well-formed values are read; the
 * calculator's own checks then explain anything out of range. No personal data.
 */
import { MAX_NIGHTS_PER_CITY, PAKISTAN_AIRPORTS } from '@marafiq/shared';
import { OTHER_CITY, initialForm, type FormState } from './form';

/** What the home page bar collects, as typed. */
export interface Trip {
  departureCity: string;
  arrivalDate: string;
  /** Only used to work out how many nights the trip has. */
  returnDate: string;
  adults: string;
}

const PARAMS = {
  departureCity: 'city',
  arrivalDate: 'arrival',
  returnDate: 'return',
  adults: 'adults',
} as const satisfies Record<keyof Trip, string>;

export function tripSearch(trip: Trip): string {
  const params = new URLSearchParams();
  for (const key of Object.keys(PARAMS) as (keyof Trip)[]) {
    if (trip[key] !== '') params.set(PARAMS[key], trip[key]);
  }
  return params.toString();
}

const isDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  // 31 February rolls over to March, so it does not come back unchanged.
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value);
};

/**
 * Shares the nights between the cities in the calculator's usual proportion,
 * which the traveler can change there. Neither city goes over its limit while
 * the other has room; a stay too long for both is left for the checks to explain.
 */
function splitNights(total: number, usual: FormState): [makkah: number, madinah: number] {
  const share = usual.nightsMakkah / (usual.nightsMakkah + usual.nightsMadinah);
  let makkah = Math.ceil(total * share);
  if (total <= 2 * MAX_NIGHTS_PER_CITY) makkah = Math.min(makkah, MAX_NIGHTS_PER_CITY);
  return [makkah, total - makkah];
}

const nightsBetween = (from: string, to: string) =>
  Math.max(0, (Date.parse(to) - Date.parse(from)) / 86_400_000);

export function formFromParams(params: URLSearchParams): FormState {
  const form = initialForm();
  const text = (key: keyof Trip) => params.get(PARAMS[key]) ?? '';

  const city = text('departureCity');
  if (city === OTHER_CITY || PAKISTAN_AIRPORTS.some((airport) => airport.city === city)) {
    form.departureCity = city;
  }
  if (isDate(text('arrivalDate'))) form.arrivalDate = text('arrivalDate');
  if (form.arrivalDate && isDate(text('returnDate'))) {
    const total = nightsBetween(form.arrivalDate, text('returnDate'));
    [form.nightsMakkah, form.nightsMadinah] = splitNights(total, form);
  }
  // A hotel chosen on the hotels page.
  for (const place of ['makkah', 'madinah'] as const) {
    const hotelId = params.get(`${place}Hotel`) ?? '';
    if (/^[a-f0-9]{24}$/.test(hotelId)) form[`${place}Hotel`] = hotelId;
  }
  if (/^\d{1,3}$/.test(text('adults'))) form.adults = Number(text('adults'));
  return form;
}
