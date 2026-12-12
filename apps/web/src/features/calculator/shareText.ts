/**
 * Plain-text version of an estimate, for pasting into WhatsApp or email.
 * Always English: staff send it to clients and read it back before sending.
 * Amounts come from the API result as integer minor units; nothing is recomputed.
 */
import type { CalculationResult, LineItem, PriceSource } from '@marafiq/shared';
import type { TFunction } from 'i18next';
import { addDays, formatDay, formatMoment, money } from '../../lib/format';
import { noteText } from './notes';

const LANG = 'en';

/** Supplier, sheet issue date and pack exactly as the API gave them; a missing date is said so, never replaced. */
function sourceText(source: PriceSource): string {
  const issued = source.issueDate
    ? `rate sheet issued ${formatDay(source.issueDate, LANG)}`
    : 'rate sheet issue date not stated';
  const packDates = `${formatDay(source.nightFrom, LANG)} to ${formatDay(source.nightTo, LANG)}`;
  return `   Supplier: ${source.supplierName}, ${issued}, pack ${source.packName}, pack dates ${packDates}`;
}

function lineText(t: TFunction, line: LineItem): string {
  if (line.kind === 'hotel') {
    const stay = `${formatDay(line.firstNight, LANG)} to ${formatDay(addDays(line.lastNight, 1), LANG)}`;
    return [
      `${line.hotelName} (${t(`calc.city.${line.city}`)}): ${line.nights} nights, ${stay}`,
      `   ${line.rooms} room(s), ${line.persons} person(s), ${money('SAR', line.unitMinorSAR)} each`,
      `   ${money('PKR', line.amountMinorPKR)} (${money('SAR', line.amountMinorSAR)})`,
      sourceText(line.source),
    ].join('\n');
  }
  if (line.kind === 'visa') {
    return [
      `${t(`calc.visaLine.${line.visa}`)}: ${line.persons} person(s), ${money('SAR', line.unitMinorSAR)} each`,
      `   ${money('PKR', line.amountMinorPKR)} (${money('SAR', line.amountMinorSAR)})`,
      sourceText(line.source),
    ].join('\n');
  }
  return [
    `Flight estimate ${line.originCity} to ${line.destination}: ${line.adults} adult(s)`,
    `   ${money('PKR', line.lowMinorPKR)} to ${money('PKR', line.highMinorPKR)}`,
    `   Staff estimate, not a fare quote, valid to ${formatDay(line.validTo, LANG)}`,
  ].join('\n');
}

export function estimateText(result: CalculationResult, t: TFunction, title: string): string {
  const { totals } = result;
  const partial = result.missing.length > 0;
  const out: string[] = [title, ''];
  result.lineItems.forEach((line) => out.push(lineText(t, line), ''));
  if (partial) {
    out.push('Not priced (request a quote):');
    result.missing.forEach((m) => out.push(`- ${noteText(t, LANG, m)}`));
    out.push('');
  }
  out.push(
    `${partial ? 'TOTAL for priced items' : 'TOTAL'}: ${money('PKR', totals.groupMinorPKR)} (${money('SAR', totals.groupMinorSAR)})`,
    `Per person (${totals.payingPersons} paying): ${money('PKR', totals.perPersonMinorPKR)} (${money('SAR', totals.perPersonMinorSAR)})`,
  );
  if (totals.range) {
    out.push(
      `With flight estimate: ${money('PKR', totals.range.groupLowMinorPKR)} to ${money('PKR', totals.range.groupHighMinorPKR)}`,
    );
  }
  out.push('', 'Not included / notes:');
  result.exclusions.forEach((n) => out.push(`- ${noteText(t, LANG, n)}`));
  out.push(
    '',
    'Rates can change without notice.',
    `Valid until ${formatMoment(result.expiresAt, LANG)} (Pakistan time).`,
    `Exchange rate 1 SAR = PKR ${result.fx.rate}.`,
    'This estimate is for planning purposes only.',
  );
  return out.join('\n');
}
