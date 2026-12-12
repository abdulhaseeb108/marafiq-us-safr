import type { CalculationResult } from '@marafiq/shared';
import i18n from 'i18next';
import { describe, expect, it } from 'vitest';
import '../../i18n';
import { estimateText } from './shareText';

const result = {
  lineItems: [
    {
      kind: 'hotel',
      hotelName: 'Test Noor Hotel',
      city: 'makkah',
      nights: 5,
      firstNight: '2027-02-08',
      lastNight: '2027-02-12',
      persons: 2,
      rooms: 1,
      unitMinorSAR: 12000,
      amountMinorSAR: 120000,
      amountMinorPKR: 8839000,
      source: {
        packName: 'Feb pack',
        supplierName: 'Test Supplier Ltd',
        issueDate: '2026-11-20',
        nightFrom: '2027-02-01',
        nightTo: '2027-02-28',
      },
    },
    {
      kind: 'visa',
      visa: 'umrah',
      persons: 2,
      unitMinorSAR: 40000,
      amountMinorSAR: 80000,
      amountMinorPKR: 5893000,
      source: {
        packName: 'Visa pack',
        supplierName: 'Visa Agent Co',
        issueDate: null,
        nightFrom: '2027-03-01',
        nightTo: '2027-03-31',
      },
    },
  ],
  missing: [],
  assumptions: [],
  exclusions: [],
  totals: {
    groupMinorSAR: 120000,
    groupMinorPKR: 8839000,
    perPersonMinorSAR: 60000,
    perPersonMinorPKR: 4419500,
    payingPersons: 2,
    range: null,
  },
  fx: { rate: '73.66' },
  expiresAt: '2027-01-01T00:00:00Z',
  calculatedAt: '2026-12-02T00:00:00Z',
} as unknown as CalculationResult;

describe('estimateText', () => {
  it('lists the hotel, totals, expiry and the rates notice in English', () => {
    const text = estimateText(result, i18n.getFixedT('en'), 'Umrah estimate');
    expect(text).toContain('Test Noor Hotel (Makkah): 5 nights');
    expect(text).toContain('TOTAL: PKR 88,390 (SAR 1,200)');
    expect(text).toContain('Rates can change without notice.');
    expect(text).toContain('Valid until');
  });

  it('names the supplier and the rate-sheet issue date for each priced line', () => {
    const text = estimateText(result, i18n.getFixedT('en'), 'Umrah estimate');
    expect(text).toContain('Supplier: Test Supplier Ltd, rate sheet issued');
    expect(text).toContain('20 Nov 2026');
  });

  it('says so when the issue date is not known, and does not substitute one', () => {
    const text = estimateText(result, i18n.getFixedT('en'), 'Umrah estimate');
    expect(text).toContain('Supplier: Visa Agent Co, rate sheet issue date not stated');
    expect(text).not.toMatch(/Visa Agent Co, rate sheet issued/);
  });

  it('names the pack and its dates for each priced line', () => {
    const text = estimateText(result, i18n.getFixedT('en'), 'Umrah estimate');
    expect(text).toContain('pack Feb pack, pack dates 1 Feb 2027 to 28 Feb 2027');
    expect(text).toContain('pack Visa pack, pack dates 1 Mar 2027 to 31 Mar 2027');
  });

  it('marks a flight line as a staff estimate with its end date', () => {
    const flight = {
      kind: 'flight',
      originCity: 'Islamabad',
      destination: 'JED',
      adults: 2,
      lowMinorPKR: 30000000,
      highMinorPKR: 38000000,
      validTo: '2027-01-31',
    } as unknown as CalculationResult['lineItems'][number];
    const text = estimateText(
      { ...result, lineItems: [flight] },
      i18n.getFixedT('en'),
      'Umrah estimate',
    );
    expect(text).toContain('Staff estimate, not a fare quote, valid to 31 Jan 2027');
  });

  it('uses planning-only wording and never says booked or confirmed', () => {
    const text = estimateText(result, i18n.getFixedT('en'), 'Umrah estimate');
    expect(text).toContain('This estimate is for planning purposes only.');
    expect(text).not.toMatch(/booked|booking|confirmed/i);
  });
});
