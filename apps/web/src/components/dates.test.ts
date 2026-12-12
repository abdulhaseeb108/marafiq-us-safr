import { describe, expect, it } from 'vitest';
import { dateToIso, dmyToIso, isoToDate, isoToDmy } from './dates';

describe('typed dates', () => {
  it('reads day/month/year as written in Pakistan, with any common separator', () => {
    expect(dmyToIso('15/03/2027')).toBe('2027-03-15');
    expect(dmyToIso('5-3-2027')).toBe('2027-03-05');
    expect(dmyToIso(' 15.03.2027 ')).toBe('2027-03-15');
    expect(dmyToIso('15 03 2027')).toBe('2027-03-15');
  });

  it('gives nothing for an incomplete or impossible date, so the form asks again', () => {
    expect(dmyToIso('15/03/20')).toBe('');
    expect(dmyToIso('31/02/2027')).toBe('');
    expect(dmyToIso('29/02/2027')).toBe('');
    expect(dmyToIso('29/02/2028')).toBe('2028-02-29');
    expect(dmyToIso('2027-03-15')).toBe('');
  });

  it('shows stored dates the same way and round-trips through the calendar', () => {
    expect(isoToDmy('2027-03-15')).toBe('15/03/2027');
    expect(isoToDmy('')).toBe('');
    expect(dateToIso(isoToDate('2027-12-31') as Date)).toBe('2027-12-31');
  });
});
