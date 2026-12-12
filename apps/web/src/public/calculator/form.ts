/**
 * Calculator form state and the checks we can make before asking the server
 * (docs/01 section 4). The server checks everything again; these only give
 * quick, translated messages.
 */
import {
  MAX_NIGHTS_PER_CITY,
  MAX_ROOMS,
  MAX_TRAVELERS,
  OCCUPANCY_BEDS,
  WHOLE_ROOM_MAX_PERSONS,
  type CalculateInputBody,
  type Extra,
  type RoomOccupancy,
} from '@marafiq/shared';
import { todayInPakistan } from '../format';

export const OTHER_CITY = '__other__';

export interface RoomState {
  key: number;
  occupancy: RoomOccupancy;
  persons: number;
}

export interface FormState {
  /** A city from config, OTHER_CITY, or '' for none chosen. */
  departureCity: string;
  otherCity: string;
  arrivalDate: string;
  flexibilityDays: number;
  nightsMakkah: number;
  nightsMadinah: number;
  order: 'makkah_first' | 'madinah_first';
  adults: number;
  children: number;
  infants: number;
  rooms: RoomState[];
  makkahHotel: string;
  madinahHotel: string;
  visa: 'direct' | 'indirect';
  flight: 'estimate' | 'self';
  extras: Extra[];
}

export const initialForm = (): FormState => ({
  departureCity: '',
  otherCity: '',
  arrivalDate: '',
  flexibilityDays: 0,
  nightsMakkah: 5,
  nightsMadinah: 4,
  order: 'makkah_first',
  adults: 2,
  children: 0,
  infants: 0,
  rooms: [{ key: 1, occupancy: 'double', persons: 2 }],
  makkahHotel: 'cheapest',
  madinahHotel: 'cheapest',
  visa: 'direct',
  flight: 'estimate',
  extras: [],
});

export const bedsIn = (occupancy: RoomOccupancy) =>
  occupancy === 'whole_room' ? WHOLE_ROOM_MAX_PERSONS : OCCUPANCY_BEDS[occupancy];

export const peopleInRooms = (form: FormState) =>
  form.rooms.reduce((sum, room) => sum + room.persons, 0);

/** Field id -> translation key. Ids match the server's field paths where they exist. */
export type FormErrors = Record<string, string>;

export function validate(form: FormState, now: Date = new Date()): FormErrors {
  const errors: FormErrors = {};
  if (!form.arrivalDate) errors.arrivalDate = 'calc.errors.dateRequired';
  else if (form.arrivalDate < todayInPakistan(now)) errors.arrivalDate = 'calc.errors.datePast';

  const nights = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_NIGHTS_PER_CITY;
  if (!nights(form.nightsMakkah)) errors.nightsMakkah = 'calc.errors.nightsRange';
  if (!nights(form.nightsMadinah)) errors.nightsMadinah = 'calc.errors.nightsRange';
  if (!errors.nightsMakkah && !errors.nightsMadinah && form.nightsMakkah + form.nightsMadinah < 1) {
    errors.nightsMakkah = 'calc.errors.nightsNone';
  }

  if (!Number.isInteger(form.adults) || form.adults < 1)
    errors['travelers.adults'] = 'calc.errors.adults';
  for (const field of ['children', 'infants'] as const) {
    if (!Number.isInteger(form[field]) || form[field] < 0)
      errors[`travelers.${field}`] = 'calc.errors.count';
  }
  if (form.adults + form.children + form.infants > MAX_TRAVELERS)
    errors.travelers = 'calc.errors.tooMany';

  form.rooms.forEach((room, index) => {
    if (
      !Number.isInteger(room.persons) ||
      room.persons < 1 ||
      room.persons > bedsIn(room.occupancy)
    ) {
      errors[`rooms.${index}.persons`] = 'calc.errors.roomBeds';
    }
  });
  if (form.rooms.length > MAX_ROOMS) errors.rooms = 'calc.errors.tooManyRooms';
  else if (peopleInRooms(form) !== form.adults + form.children)
    errors.rooms = 'calc.errors.roomsMatch';
  return errors;
}

/**
 * Answers from the home search bar (?from=search&city=&date=&mk=&md=&adults=), or null
 * when the address did not come from it. Adults start in double rooms (the last one
 * half full for an odd number); page 2 shows the rooms so the traveler can change them.
 * Anything malformed falls back to the usual starting value and is checked as normal.
 */
export function formFromSearch(params: URLSearchParams): FormState | null {
  if (params.get('from') !== 'search') return null;
  const base = initialForm();
  const whole = (key: string, fallback: number, max: number) => {
    const raw = params.get(key);
    const value = raw === null || raw === '' ? NaN : Number(raw);
    return Number.isInteger(value) && value >= 0 ? Math.min(value, max) : fallback;
  };
  const adults = Math.max(1, whole('adults', base.adults, MAX_ROOMS * 2));
  const rooms: RoomState[] = [];
  for (let left = adults; left > 0; left -= 2) {
    rooms.push({ key: rooms.length + 1, occupancy: 'double', persons: Math.min(2, left) });
  }
  const date = params.get('date') ?? '';
  return {
    ...base,
    departureCity: (params.get('city') ?? '').slice(0, 80),
    arrivalDate: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
    nightsMakkah: whole('mk', base.nightsMakkah, MAX_NIGHTS_PER_CITY),
    nightsMadinah: whole('md', base.nightsMadinah, MAX_NIGHTS_PER_CITY),
    adults,
    rooms,
  };
}

/** The calculator's pages, in order: trip, travelers and rooms, hotels, visa and flight. */
export const STEP_COUNT = 4;
export type StepNumber = 1 | 2 | 3 | 4;

/** Which page a field (or server field path) is on. */
export function stepOf(path: string): StepNumber {
  if (path.startsWith('travelers') || path.startsWith('rooms')) return 2;
  if (path.startsWith('hotels')) return 3;
  if (path.startsWith('visa') || path.startsWith('flight') || path.startsWith('extras')) return 4;
  return 1;
}

/** The problems on one page only, so "Next" never blocks on a later page. */
export function errorsOnStep(errors: FormErrors, step: StepNumber): FormErrors {
  return Object.fromEntries(Object.entries(errors).filter(([path]) => stepOf(path) === step));
}

/** The first page with a problem, or null when there are none. */
export function firstStepWithError(errors: FormErrors): StepNumber | null {
  const steps = Object.keys(errors).map(stepOf);
  return steps.length === 0 ? null : (Math.min(...steps) as StepNumber);
}

export function toInput(form: FormState): CalculateInputBody {
  const city = form.departureCity === OTHER_CITY ? form.otherCity.trim() : form.departureCity;
  return {
    departureCity: city,
    arrivalDate: form.arrivalDate,
    flexibilityDays: form.flexibilityDays,
    nightsMakkah: form.nightsMakkah,
    nightsMadinah: form.nightsMadinah,
    order: form.order,
    travelers: { adults: form.adults, children: form.children, infants: form.infants },
    rooms: form.rooms.map(({ occupancy, persons }) => ({ occupancy, persons })),
    hotels: {
      ...(form.nightsMakkah > 0 ? { makkah: form.makkahHotel } : {}),
      ...(form.nightsMadinah > 0 ? { madinah: form.madinahHotel } : {}),
    },
    visa: form.visa,
    // "Other city" has no estimate: the result then says "Request a quote".
    flight: form.flight,
    extras: form.extras,
  };
}
