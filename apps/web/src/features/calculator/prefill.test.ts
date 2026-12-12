import { describe, expect, it } from 'vitest';
import { OTHER_CITY, initialForm } from './form';
import { formFromParams, tripSearch, type Trip } from './prefill';

const trip: Trip = {
  departureCity: 'Multan',
  arrivalDate: '2027-02-10',
  returnDate: '2027-02-19',
  adults: '4',
};

const read = (search: string) => formFromParams(new URLSearchParams(search));

describe('trip details carried from the home page', () => {
  it('arrive in the calculator as typed', () => {
    expect(read(tripSearch(trip))).toEqual({
      ...initialForm(),
      departureCity: 'Multan',
      arrivalDate: '2027-02-10',
      adults: 4,
    });
  });

  it('leaves the calculator defaults for anything left empty', () => {
    const empty: Trip = {
      departureCity: '',
      arrivalDate: '',
      returnDate: '',
      adults: '',
    };
    expect(read(tripSearch(empty))).toEqual(initialForm());
  });

  it.each([
    ['2027-02-19', 5, 4],
    ['2027-02-24', 8, 6],
    ['2027-02-11', 1, 0],
    ['2027-04-11', 30, 30],
  ])('splits the nights up to the return on %s', (returnDate, makkah, madinah) => {
    const form = read(tripSearch({ ...trip, returnDate }));
    expect([form.nightsMakkah, form.nightsMadinah]).toEqual([makkah, madinah]);
  });

  it.each(['2027-02-10', '2027-02-01'])(
    'leaves no nights for a return on %s, so the calculator says so',
    (returnDate) => {
      const form = read(tripSearch({ ...trip, returnDate }));
      expect([form.nightsMakkah, form.nightsMadinah]).toEqual([0, 0]);
    },
  );

  it('passes a stay that is too long on, for the calculator to explain', () => {
    expect(read(tripSearch({ ...trip, returnDate: '2027-06-10' })).nightsMakkah).toBeGreaterThan(
      30,
    );
  });

  it('keeps "Other city" so the calculator can ask for its name', () => {
    expect(read(tripSearch({ ...trip, departureCity: OTHER_CITY })).departureCity).toBe(OTHER_CITY);
  });

  it('ignores values an edited address could carry', () => {
    const form = read('city=%3Cscript%3E&arrival=2027-02-31&adults=lots');
    expect(form).toEqual(initialForm());
  });

  it('passes a past date or too many adults on, for the calculator to explain', () => {
    const form = read('arrival=2001-01-01&adults=80');
    expect(form.arrivalDate).toBe('2001-01-01');
    expect(form.adults).toBe(80);
  });
});
