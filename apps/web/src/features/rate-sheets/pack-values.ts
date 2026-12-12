/** Constants and small helpers of the pack review screen. */
import { type HotelView, type PricingMode, type RatePackageDetailResponse } from '@marafiq/shared';

export const MODES: PricingMode[] = ['derived_per_person', 'flat_per_room', 'on_request'];
export const OCCUPANCIES = ['quint', 'quad', 'triple', 'double'] as const;
export const GROUP_SIZES = ['1', '2', '3', '4'] as const;
export const LOW_CONFIDENCE = 0.9;
/**
 * Refusals that mean the screen no longer shows what is stored. Nothing is reloaded by
 * itself: changes stop until staff choose to reload and read the pack again.
 */
export const OUT_OF_DATE = new Set([
  'pack_changed',
  'warnings_changed',
  'warnings_not_acknowledged',
  'blocking_errors',
  'not_editable',
  'not_publishable',
  'not_rejectable',
  'nothing_to_roll_back',
  'replacement_target_changed',
]);

/** Spacing, case and punctuation aside, so "Shaza Al-Wasam 2" is the same name. */
export const plainName = (name: string) =>
  name
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The hotel in the list that already has exactly this printed name, if any. */
export const listedAs = (hotels: HotelView[], printed: string) =>
  hotels.find((hotel) =>
    [hotel.canonicalName, ...hotel.aliases].some((name) => plainName(name) === plainName(printed)),
  );

/** Which rows the list shows. `{ row }` is the one row somebody asked to see. */
export type RowFilter = 'all' | 'attention' | 'blocking' | 'warnings' | 'clear' | { row: string };

/** Runs a change and shows the pack the server sends back; null when it was refused. */
export type Act = (
  request: () => Promise<RatePackageDetailResponse>,
  /** Return true when the caller has dealt with the error itself. */
  handled?: (err: unknown) => boolean,
  /** How far this change alone raises the revision; more means someone else changed it too. */
  raises?: number,
) => Promise<RatePackageDetailResponse | null>;

/** One table row on a wide screen: hotel, distance, four sharing prices, whole room, status. */
export const ROW_GRID =
  'lg:grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_repeat(5,minmax(0,1fr))_minmax(0,1.3fr)]';
