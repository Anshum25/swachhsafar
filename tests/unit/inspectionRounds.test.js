import { describe, expect, it } from 'vitest';
import {
  columnLabel, columnsOf, gridColumns, initialInspection, inspectionErrors, inspectionSummary, shortSlot, slotLabel,
} from '../../src/utils/inspectionRounds.js';
import { columnIsOpen, inspectionDays } from '../../src/database/inspectionRepository.js';

describe('Train Master inspections: rounds as columns, inspections as rows', () => {
  it('doubles the rounds into columns for going + return', () => {
    expect(columnsOf({ rounds: 3, inspections: 2 })).toBe(6);
  });

  it('opens a new train at one round of one inspection, and a saved one as saved', () => {
    expect(initialInspection(null)).toEqual({ rounds: 1, inspections: 1 });
    expect(initialInspection({ inspection_columns: 4, inspection_rounds_per_day: 3 })).toEqual({ rounds: 2, inspections: 3 });
  });

  it('opens an older train at one round with its inspections as the rows', () => {
    expect(initialInspection({ inspection_columns: null, daywise: false, inspection_rounds_per_day: 5 })).toEqual({ rounds: 1, inspections: 5 });
  });

  it('allows 1-10 rounds and 1-20 inspections', () => {
    expect(inspectionErrors({ rounds: 10, inspections: 20 })).toEqual({ rounds: null, inspections: null });
    expect(inspectionErrors({ rounds: 11, inspections: 0 })).toEqual({
      rounds: expect.stringMatching(/1 to 10/), inspections: expect.stringMatching(/1 to 20/),
    });
    expect(inspectionErrors({ rounds: 1.5, inspections: 1 }).rounds).not.toBeNull();
  });
});

describe('the inspection grid of a journey', () => {
  const rounds = { inspection_columns: 4, inspection_rounds_per_day: 3, daywise: false, operational_days: 2 };
  const daywise = { inspection_columns: null, inspection_rounds_per_day: 2, daywise: true, operational_days: 3 };
  const single = { inspection_columns: null, inspection_rounds_per_day: 2, daywise: false, operational_days: 3 };

  it('has a Round column per round, or the older day columns', () => {
    expect(gridColumns(rounds)).toBe(4);
    expect(inspectionDays(rounds)).toBe(4);
    expect(gridColumns(daywise)).toBe(3);
    expect(gridColumns(single)).toBe(1);
    expect(columnLabel(rounds, 2)).toBe('Round 2');
    expect(columnLabel(daywise, 2)).toBe('Day 2');
  });

  it('names a slot by round and inspection', () => {
    expect(slotLabel(rounds, 3, 2)).toBe('Round 3 · Inspection 2');
    expect(shortSlot(rounds, 3, 2)).toBe('R3 · I2');
    expect(slotLabel(daywise, 1, 2)).toBe('Day 1 · Round 2');
    expect(inspectionSummary(rounds)).toBe('4 round columns · 3 inspection(s) each');
  });

  it('opens every round column while the journey runs', () => {
    const j = { ...rounds, status: 'planned', journey_date: '2026-12-01', end_date: '2026-12-03' };
    expect(columnIsOpen(j, 4, '2026-12-01')).toBe(true);
    expect(columnIsOpen(j, 1, '2026-12-04')).toBe(false);
    expect(columnIsOpen({ ...j, status: 'cancelled' }, 1, '2026-12-02')).toBe(false);
    // A day-wise journey still opens only today's column.
    const d = { ...daywise, status: 'planned', journey_date: '2026-12-01', end_date: '2026-12-03' };
    expect(columnIsOpen(d, 1, '2026-12-02')).toBe(false);
    expect(columnIsOpen(d, 2, '2026-12-02')).toBe(true);
  });
});
