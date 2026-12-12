/**
 * How strongly a printed name points at a hotel. All names are invented. Their shapes matter:
 * combined lines, the fragments a model can cut out of them, and a line number inside a name.
 */
import { describe, expect, it } from 'vitest';
import { nameStrength } from './name-strength.js';

const CEDAR = ['Cedar Test Lodge/Maple Demo Court'];
const WILLOW = ['Willow Sample House /Birch Annex-3/4 Poplar Mock Villa', 'Larch Mockup Corner'];
const GRANITE = ['Granite Pilot Inn/Amber Trial Stay/Cobalt Draft Suites'];

describe('nameStrength', () => {
  it('the same name, ignoring case and spacing, is exact', () => {
    expect(nameStrength('JUNIPER  SPECIMEN', ['Juniper Specimen'])).toBe('exact');
    expect(nameStrength('slate demo tower', ['Slate Demo Tower', 'Quartz Trial-6'])).toBe('exact');
  });

  it('either half of a combined line is part of that hotel (the legitimate fragment mapping)', () => {
    expect(nameStrength('CEDAR TEST LODGE', CEDAR)).toBe('part');
    expect(nameStrength('MAPLE DEMO COURT', CEDAR)).toBe('part');
    expect(nameStrength('GRANITE PILOT INN', GRANITE)).toBe('part');
    expect(nameStrength('AMBER TRIAL STAY', GRANITE)).toBe('part');
    expect(nameStrength('COBALT DRAFT SUITES', GRANITE)).toBe('part');
  });

  it('fragments cut out of a three-name line, even the mangled ones, belong to that hotel', () => {
    expect(nameStrength('WILLOW SAMPLE HOUSE', WILLOW)).toBe('part');
    expect(nameStrength('BIRCH ANNEX-3', WILLOW)).toBe('part');
    expect(nameStrength('4 POPLAR MOCK VILLA', WILLOW)).toBe('part');
  });

  it('a printed name that contains the hotel name is part of it too', () => {
    expect(nameStrength('SLATE DEMO TOWER NORTH ROAD', ['Slate Demo Tower'])).toBe('part');
  });

  it('a typo is similar, as the suggestion rule already treats it', () => {
    expect(nameStrength('JUNIPER SPECMEN', ['Juniper Specimen'])).toBe('similar');
  });

  it('a fragment of one hotel does not look like another hotel', () => {
    expect(nameStrength('BIRCH ANNEX-3', CEDAR)).toBe('weak');
    expect(
      nameStrength('BIRCH ANNEX-3', ['Cedar Test Lodge/Maple Demo Court', 'CEDAR TEST LODGE']),
    ).toBe('weak');
  });

  it('unrelated names are weak', () => {
    expect(nameStrength('SOMEWHERE ELSE', ['Ivory Mockup'])).toBe('weak');
    expect(nameStrength('GRAND NEW TOWER', ['Juniper Specimen', 'Fern Placeholder'])).toBe('weak');
    expect(nameStrength('', ['Juniper Specimen'])).toBe('weak');
  });

  it('one common word is not enough to count as part of a name', () => {
    expect(nameStrength('HOTEL', ['Hotel Coral Example'])).toBe('weak');
    expect(nameStrength('AL', ['Quartz Al Sample'])).toBe('weak');
  });

  it('the best of several names wins', () => {
    expect(
      nameStrength('CEDAR TEST LODGE', ['Something Else', 'Cedar Test Lodge/Maple Demo Court']),
    ).toBe('part');
    expect(
      nameStrength('Cedar Test Lodge', ['Cedar Test Lodge/Maple Demo Court', 'CEDAR TEST LODGE']),
    ).toBe('exact');
  });
});
