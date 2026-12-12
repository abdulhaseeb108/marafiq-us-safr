import { describe, expect, it } from 'vitest';
import { DEPARTURE_CITIES, cityWithCode, findDepartureCity } from './cities.js';

describe('departure cities', () => {
  it('lists each city and code once, with three-letter codes', () => {
    const names = DEPARTURE_CITIES.map((c) => c.name.toLowerCase());
    const codes = DEPARTURE_CITIES.map((c) => c.code);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^[A-Z]{3}$/);
  });

  it('finds a city by name without regard to case and shows its code', () => {
    expect(findDepartureCity('  karachi ')?.code).toBe('KHI');
    expect(cityWithCode('Lahore')).toBe('Lahore (LHE)');
    expect(cityWithCode('islamabad')).toBe('Islamabad (ISB)');
    // A city typed as "Other city" is shown as given.
    expect(cityWithCode('Mandi Bahauddin')).toBe('Mandi Bahauddin');
  });
});
