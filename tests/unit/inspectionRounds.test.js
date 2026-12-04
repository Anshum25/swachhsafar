import { describe, expect, it } from 'vitest';
import { MAX_ROUNDS, initialInspection, inspectionError, switchMode, totalRounds } from '../../src/utils/inspectionRounds.js';

describe('Train Master inspections: rounds each way or a total', () => {
  it('doubles rounds each way for going + return, and keeps a total as typed', () => {
    expect(totalRounds({ mode: 'each_way', value: 2 })).toBe(4);
    expect(totalRounds({ mode: 'total', value: 5 })).toBe(5);
  });

  it('opens a new train at one round each way', () => {
    expect(initialInspection(null)).toEqual({ mode: 'each_way', value: 1 });
  });

  it('opens an even total as rounds each way and an odd one as a total', () => {
    expect(initialInspection({ daywise: false, inspection_rounds_per_day: 4 })).toEqual({ mode: 'each_way', value: 2 });
    expect(initialInspection({ daywise: false, inspection_rounds_per_day: 5 })).toEqual({ mode: 'total', value: 5 });
  });

  it('opens a day-wise train as its whole total, capped at the maximum', () => {
    expect(initialInspection({ daywise: true, operational_days: 3, inspection_rounds_per_day: 2 })).toEqual({ mode: 'total', value: 6 });
    expect(initialInspection({ daywise: true, operational_days: 8, inspection_rounds_per_day: 4 })).toEqual({ mode: 'total', value: MAX_ROUNDS });
  });

  it('allows 1-10 each way and 1-20 in total', () => {
    expect(inspectionError({ mode: 'each_way', value: 10 })).toBeNull();
    expect(inspectionError({ mode: 'each_way', value: 11 })).toMatch(/1 to 10/);
    expect(inspectionError({ mode: 'total', value: 20 })).toBeNull();
    expect(inspectionError({ mode: 'total', value: 21 })).toMatch(/1 to 20/);
    expect(inspectionError({ mode: 'total', value: 0 })).toMatch(/1 to 20/);
    expect(inspectionError({ mode: 'total', value: 2.5 })).not.toBeNull();
  });

  it('keeps the total when switching the way of entering it', () => {
    expect(switchMode({ mode: 'each_way', value: 3 }, 'total')).toEqual({ mode: 'total', value: 6 });
    expect(switchMode({ mode: 'total', value: 6 }, 'each_way')).toEqual({ mode: 'each_way', value: 3 });
    expect(switchMode({ mode: 'total', value: 7 }, 'each_way')).toEqual({ mode: 'each_way', value: 4 });
    expect(switchMode({ mode: 'total', value: 0 }, 'each_way')).toEqual({ mode: 'each_way', value: 1 });
    const same = { mode: 'total', value: 3 };
    expect(switchMode(same, 'total')).toBe(same);
  });
});
