/**
 * Dates as the forms keep them (ISO "2027-03-15") and as people type them in
 * Pakistan ("15/03/2027"). Calendar dates only: no time zone is involved.
 */
const pad = (n: number) => String(n).padStart(2, '0');

/** "2027-03-15" -> "15/03/2027"; "" for anything else. */
export function isoToDmy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/**
 * "15/03/2027" (also 15-3-2027, 15.03.2027, 15 03 2027) -> "2027-03-15";
 * "" when incomplete or not a real date (31/02/2027).
 */
export function dmyToIso(text: string): string {
  const m = /^\s*(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4})\s*$/.exec(text);
  if (!m) return '';
  const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return '';
  }
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** The calendar works in local Date objects at midnight. */
export function isoToDate(iso: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined;
}

export function dateToIso(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
