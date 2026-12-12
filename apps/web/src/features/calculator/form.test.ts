import { describe, expect, it } from 'vitest';
import { fitRooms, initialForm, toInput, validate, type FormState } from './form';

const form = (change: Partial<FormState> = {}): FormState => ({ ...initialForm(), ...change });
const sent = (change: Partial<FormState>) => toInput(form(change)).rooms;
const roomError = (change: Partial<FormState>) => validate(form(change)).rooms;

describe('who sleeps in which room is worked out for the traveler', () => {
  it('puts both adults in the one double room', () => {
    expect(sent({})).toEqual([{ occupancy: 'double', persons: 2 }]);
  });

  it('adds rooms of the same type until everyone has a bed', () => {
    expect(sent({ adults: 5 })).toEqual([
      { occupancy: 'double', persons: 2 },
      { occupancy: 'double', persons: 2 },
      { occupancy: 'double', persons: 1 },
    ]);
  });

  it('drops an added room again when it is no longer needed', () => {
    expect(fitRooms(form({ adults: 3 }))).toHaveLength(2);
    expect(fitRooms(form({ adults: 2 }))).toHaveLength(1);
  });

  it('prices one traveler alone as one bed', () => {
    expect(sent({ adults: 1 })).toEqual([{ occupancy: 'double', persons: 1 }]);
  });

  it('shares people out across the rooms the traveler chose', () => {
    const rooms = [
      { key: 1, occupancy: 'quad' as const },
      { key: 2, occupancy: 'double' as const },
    ];
    expect(sent({ adults: 5, rooms })).toEqual([
      { occupancy: 'quad', persons: 3 },
      { occupancy: 'double', persons: 2 },
    ]);
  });

  it('leaves a child without a bed out of the rooms', () => {
    expect(sent({ children: 1, childBeds: [false] })).toEqual([
      { occupancy: 'double', persons: 2 },
    ]);
  });

  it('asks to remove a room that nobody would sleep in', () => {
    const rooms = [
      { key: 1, occupancy: 'double' as const },
      { key: 2, occupancy: 'double' as const },
    ];
    expect(roomError({ adults: 1, rooms })).toBe('calc.errors.emptyRoom');
  });

  it('says so when even the most rooms allowed are not enough', () => {
    expect(roomError({ adults: 49 })).toBe('calc.errors.notEnoughBeds');
  });
});
