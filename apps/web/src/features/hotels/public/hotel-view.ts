/**
 * What one hotel card shows for the chosen filters. Prices are only ever picked from what the
 * published sheets print; nothing is worked out from another price.
 */
import type { PublicAmount, PublicFromPrice, PublicHotel, PublicHotelRate } from '@marafiq/shared';

export const ROOM_TYPES = ['quint', 'quad', 'triple', 'double', 'room'] as const;
export type RoomType = (typeof ROOM_TYPES)[number];
export const MAX_DISTANCES = [500, 1000] as const;

export interface Filters {
  /** Metres from the Haram; null for any. */
  maxDistance: number | null;
  roomType: RoomType | null;
  /** The pack whose dates were chosen; null for any. */
  packageId: string | null;
  sort: 'distance' | 'price';
}

export const NO_FILTERS: Filters = {
  maxDistance: null,
  roomType: null,
  packageId: null,
  sort: 'distance',
};

export interface HotelView {
  hotel: PublicHotel;
  /** The pack whose room prices are shown on the card. */
  rate: PublicHotelRate | null;
  price: PublicFromPrice | null;
  perRoom: boolean;
  /** The room type the headline price belongs to. */
  roomType: RoomType | null;
}

export const amountOf = (rate: PublicHotelRate, type: RoomType): PublicAmount | null =>
  type === 'room' ? rate.room : rate.perPerson[type];

const value = (amount: PublicAmount | null) => amount?.minorSAR ?? amount?.minorPKR ?? null;

/** The cheapest per-person sharing price of a row; the room price when it has none. */
function cheapest(rate: PublicHotelRate): RoomType | null {
  let best: RoomType | null = null;
  for (const type of ['quint', 'quad', 'triple', 'double'] as const) {
    const found = value(rate.perPerson[type]);
    if (found !== null && (best === null || found < (value(amountOf(rate, best)) as number))) {
      best = type;
    }
  }
  return best ?? (rate.room ? 'room' : null);
}

/** Null when the hotel has nothing matching the filters. */
export function viewOf(hotel: PublicHotel, filters: Filters): HotelView | null {
  const { maxDistance, roomType, packageId } = filters;
  if (
    maxDistance !== null &&
    !(hotel.distanceMeters !== null && hotel.distanceMeters <= maxDistance)
  )
    return null;

  const headline = hotel.fromPerPerson ?? hotel.fromPerRoom;
  const plain = roomType === null && packageId === null;
  const inDates = hotel.rates.filter((r) => packageId === null || r.packageId === packageId);
  if (packageId !== null && inDates.length === 0) return null;
  const matching = roomType
    ? inDates.filter((r) => value(amountOf(r, roomType)) !== null)
    : inDates;
  if (roomType !== null && matching.length === 0) return null;

  const priced = matching
    .map((rate) => ({ rate, type: roomType ?? cheapest(rate) }))
    .filter((p): p is { rate: PublicHotelRate; type: RoomType } => p.type !== null)
    .sort(
      (a, b) =>
        Number(a.type === 'room') - Number(b.type === 'room') ||
        (value(amountOf(a.rate, a.type)) as number) - (value(amountOf(b.rate, b.type)) as number),
    );
  // With no filter the card keeps the server's "from" price and the pack it came from.
  const chosen =
    (plain && priced.find((p) => p.rate.packName === headline?.packName)) || priced[0] || null;
  const rate = chosen?.rate ?? matching[0] ?? null;
  if (plain) {
    return {
      hotel,
      rate,
      price: headline,
      perRoom: !hotel.fromPerPerson && Boolean(hotel.fromPerRoom),
      roomType: chosen?.type ?? null,
    };
  }
  const amount = chosen ? amountOf(chosen.rate, chosen.type) : null;
  return {
    hotel,
    rate,
    price:
      chosen && amount
        ? {
            ...amount,
            ...(headline?.usdRate ? { usdRate: headline.usdRate } : {}),
            supplierName: chosen.rate.supplierName,
            packName: chosen.rate.packName,
            issueDate: chosen.rate.issueDate,
          }
        : null,
    perRoom: chosen?.type === 'room',
    roomType: chosen?.type ?? null,
  };
}

export function viewsFor(hotels: PublicHotel[], filters: Filters): HotelView[] {
  const views = hotels.flatMap((hotel) => viewOf(hotel, filters) ?? []);
  if (filters.sort !== 'price') return views;
  const key = (view: HotelView) =>
    view.price?.minorSAR ?? view.price?.minorPKR ?? Number.MAX_SAFE_INTEGER;
  return views.sort((a, b) => key(a) - key(b));
}
