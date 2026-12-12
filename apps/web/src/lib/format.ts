/**
 * Display helpers for the public site. Amounts arrive as integer minor units
 * from the API; this only formats them, it never does price arithmetic.
 */
import { convertPkrToUsdMinor, formatMinor, parseFxRate } from '@marafiq/shared';

export const CURRENCIES = ['PKR', 'SAR', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** "PKR 242,400" / "SAR 442.80": decimals only when there are halalas. */
export function money(currency: Currency, minor: number): string {
  return `${currency} ${formatMinor(minor, { decimals: minor % 100 !== 0 })}`;
}

export interface Price {
  sar: number | null;
  pkr: number | null;
  /** PKR per 1 USD from the same snapshot as the price; USD needs it. */
  usdRate?: string | null;
}

/**
 * Which figure leads and what stands beside it. USD is an approximate view of
 * the PKR amount, so PKR and SAR stay beside it. Without a USD rate, PKR leads.
 */
export function priceText(primary: Currency, { sar, pkr, usdRate }: Price) {
  const inSar = sar === null ? null : money('SAR', sar);
  const inPkr = pkr === null ? null : money('PKR', pkr);
  if (primary === 'USD' && pkr !== null && usdRate) {
    return {
      first: money('USD', convertPkrToUsdMinor(pkr, parseFxRate(usdRate))),
      second: [inPkr, inSar].filter(Boolean).join(' · '),
    };
  }
  const ordered = primary === 'SAR' ? [inSar, inPkr] : [inPkr, inSar];
  const [first = '', second = ''] = ordered.filter((text): text is string => text !== null);
  return { first, second };
}

const locale = (language: string) => (language === 'ur' ? 'ur-PK' : 'en-GB');

/** A calendar date ("2027-02-08") shown as written, with no time-zone shift. */
export function formatDay(date: string, language: string): string {
  return new Intl.DateTimeFormat(locale(language), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
    numberingSystem: 'latn',
  }).format(new Date(`${date}T00:00:00Z`));
}

/** A moment shown in Pakistan time, where customers are. */
export function formatMoment(at: string | Date, language: string): string {
  return new Intl.DateTimeFormat(locale(language), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Karachi',
    numberingSystem: 'latn',
  }).format(new Date(at));
}

/** Today in Pakistan, as the API checks the arrival date the same way. */
export function todayInPakistan(at: Date = new Date()): string {
  return new Date(at.getTime() + 5 * 3_600_000).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/**
 * Keep a left-to-right run (an amount, "1 SAR = PKR 75.00", a supplier name)
 * in its own order inside an Urdu sentence. Unicode isolates; English is untouched.
 */
export function ltr(text: string, language: string): string {
  return language === 'ur' ? `⁦${text}⁩` : text;
}
