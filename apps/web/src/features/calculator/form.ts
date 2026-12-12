/**
 * Calculator form state and the checks we can make before asking the server
 * (docs/01 section 4). The server checks everything again; these only give
 * quick, translated messages.
 */
import {
  MAX_INFANTS,
  MAX_NIGHTS_PER_CITY,
  MAX_ROOMS,
  MAX_TRAVELERS,
  OCCUPANCY_BEDS,
  WHOLE_ROOM_MAX_PERSONS,
  type CalculateInputBody,
  type Extra,
  type RoomOccupancy,
} from '@marafiq/shared';
import { todayInPakistan } from '../../lib/format';

export const OTHER_CITY = '__other__';

export interface RoomState {
  key: number;
  occupancy: RoomOccupancy;
  /** Added by fitRooms so that everyone has a bed; not chosen by the traveler. */
  added?: boolean;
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
  /** One entry per child, false when they need no bed. A missing entry needs one. */
  childBeds: boolean[];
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
  childBeds: [],
  rooms: [{ key: 1, occupancy: 'double' }],
  makkahHotel: 'cheapest',
  madinahHotel: 'cheapest',
  visa: 'direct',
  flight: 'estimate',
  extras: [],
});

export const bedsIn = (occupancy: RoomOccupancy) =>
  occupancy === 'whole_room' ? WHOLE_ROOM_MAX_PERSONS : OCCUPANCY_BEDS[occupancy];

export const needsBed = (form: FormState, child: number) => form.childBeds[child] !== false;

export function childrenWithoutBed(form: FormState): number {
  let count = 0;
  for (let child = 0; child < form.children; child += 1) if (!needsBed(form, child)) count += 1;
  return count;
}

export const peopleNeedingBed = (form: FormState) =>
  (form.adults || 0) + (form.children || 0) - childrenWithoutBed(form);

const totalBeds = (rooms: RoomState[]) =>
  rooms.reduce((sum, room) => sum + bedsIn(room.occupancy), 0);

/**
 * The rooms as shown and priced: those the traveler chose, plus more of the last
 * type while there are people without a bed.
 */
export function fitRooms(form: FormState): RoomState[] {
  const rooms = form.rooms.filter((room) => !room.added);
  const people = peopleNeedingBed(form);
  const last = rooms.at(-1);
  if (!last || !Number.isInteger(people) || people > MAX_TRAVELERS) return rooms;
  while (totalBeds(rooms) < people && rooms.length < MAX_ROOMS) {
    // Negative keys never meet the ones given to chosen rooms.
    rooms.push({ key: -rooms.length, occupancy: last.occupancy, added: true });
  }
  return rooms;
}

/** One person in each room first, then the rest in turn while rooms have a free bed. */
function allocate(rooms: RoomState[], people: number) {
  const placed = rooms.map((room) => ({ occupancy: room.occupancy, persons: 0 }));
  let left = people;
  let moved = true;
  while (left > 0 && moved) {
    moved = false;
    for (const room of placed) {
      if (left > 0 && room.persons < bedsIn(room.occupancy)) {
        room.persons += 1;
        left -= 1;
        moved = true;
      }
    }
  }
  return placed;
}

/** Field id -> translation key. Ids match the server's field paths where they exist. */
export type FormErrors = Record<string, string>;

export function validate(form: FormState, now: Date = new Date()): FormErrors {
  const errors: FormErrors = {};
  // A flight can only be estimated from a named city.
  const city = form.departureCity === OTHER_CITY ? form.otherCity : form.departureCity;
  if (form.flight === 'estimate' && !city.trim()) errors.departureCity = 'calc.errors.flightCity';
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
  if (form.infants > MAX_INFANTS) errors['travelers.infants'] = 'calc.errors.infantsMax';
  if (form.adults + form.children + form.infants > MAX_TRAVELERS)
    errors.travelers = 'calc.errors.tooMany';

  const rooms = fitRooms(form);
  const people = peopleNeedingBed(form);
  if (rooms.length > people) errors.rooms = 'calc.errors.emptyRoom';
  else if (totalBeds(rooms) < people) errors.rooms = 'calc.errors.notEnoughBeds';
  return errors;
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
    travelers: {
      adults: form.adults,
      children: form.children,
      infants: form.infants,
      ...(childrenWithoutBed(form) > 0 ? { childrenWithoutBed: childrenWithoutBed(form) } : {}),
    },
    rooms: allocate(fitRooms(form), peopleNeedingBed(form)),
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
