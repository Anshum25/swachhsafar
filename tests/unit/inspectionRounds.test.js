import { describe, expect, it } from 'vitest';
import {
  columnDay, columnInfo, columnLabel, columnsOf, formGridColumns, gridColumns, initialInspection, inspectionErrors,
  inspectionSummary, shortSlot, slotLabel,
} from '../../src/utils/inspectionRounds.js';
import { columnIsOpen, inspectionDays } from '../../src/database/inspectionRepository.js';

describe('Train Master inspections: rounds, inspections per round, day-wise', () => {
  it('doubles the rounds up + down, or keeps them per day', () => {
    expect(columnsOf({ daywise: false, rounds: 3 })).toBe(6);
    expect(columnsOf({ daywise: true, rounds: 3 })).toBe(3);
    expect(formGridColumns({ daywise: true, rounds: 3 }, 4)).toBe(12);
  });

  it('opens a train as it was saved', () => {
    expect(initialInspection(null)).toEqual({ daywise: false, rounds: 1, inspections: 1 });
    expect(initialInspection({ inspection_columns: 4, inspection_rounds_per_day: 3 })).toEqual({ daywise: false, rounds: 2, inspections: 3 });
    expect(initialInspection({ inspection_columns: 2, daywise: true, inspection_rounds_per_day: 5 })).toEqual({ daywise: true, rounds: 2, inspections: 5 });
    expect(initialInspection({ inspection_columns: null, daywise: false, inspection_rounds_per_day: 5 })).toEqual({ daywise: false, rounds: 1, inspections: 5 });
  });

  it('allows 1-10 rounds, 1-100 inspections, and at most 30 day-wise columns', () => {
    expect(inspectionErrors({ daywise: false, rounds: 10, inspections: 100 })).toEqual({ rounds: null, inspections: null });
    expect(inspectionErrors({ daywise: false, rounds: 11, inspections: 0 })).toEqual({
      rounds: expect.stringMatching(/1 to 10/), inspections: expect.stringMatching(/1 to 100/),
    });
    expect(inspectionErrors({ daywise: true, rounds: 8, inspections: 1 }, 4).rounds).toMatch(/30 columns/);
    expect(inspectionErrors({ daywise: true, rounds: 5, inspections: 1 }, 4).rounds).toBeNull();
  });
});

describe('the inspection grid of a journey', () => {
  const upDown = { inspection_columns: 4, inspection_rounds_per_day: 3, daywise: false, operational_days: 2 };
  const dayRounds = { inspection_columns: 2, inspection_rounds_per_day: 1, daywise: true, operational_days: 3 };
  const oldDaywise = { inspection_columns: null, inspection_rounds_per_day: 2, daywise: true, operational_days: 3 };

  it('has the going rounds, then the return rounds: Down then Up by default', () => {
    expect(gridColumns(upDown)).toBe(4);
    expect(inspectionDays(upDown)).toBe(4);
    expect([1, 2, 3, 4].map((c) => columnLabel(upDown, c))).toEqual(['Round 1 Down', 'Round 2 Down', 'Round 1 Up', 'Round 2 Up']);
    expect(columnInfo(upDown, 3)).toEqual({ day: null, round: 1, leg: 'down' });
    expect(slotLabel(upDown, 3, 2)).toBe('Round 1 Up · Inspection 2');
    expect(shortSlot(upDown, 2, 1)).toBe('R2 ↓ · I1');
    expect(inspectionSummary(upDown)).toBe('2 round(s) up + down · 3 inspection(s) each');
    expect(columnLabel({ ...upDown, outbound_down: true }, 1)).toBe('Round 1 Down');
  });

  it('calls the going rounds Up when Train Master says the originating train is Up', () => {
    const upFirst = { ...upDown, outbound_down: false };
    expect([1, 2, 3, 4].map((c) => columnLabel(upFirst, c))).toEqual(['Round 1 Up', 'Round 2 Up', 'Round 1 Down', 'Round 2 Down']);
    expect(slotLabel(upFirst, 3, 2)).toBe('Round 1 Down · Inspection 2');
    expect(shortSlot(upFirst, 2, 1)).toBe('R2 ↑ · I1');
  });

  it('has each day\'s rounds day-wise, and older trains a column per day', () => {
    expect(gridColumns(dayRounds)).toBe(6);
    expect([1, 2, 3, 4].map((c) => columnLabel(dayRounds, c))).toEqual(['Day 1 · R1', 'Day 1 · R2', 'Day 2 · R1', 'Day 2 · R2']);
    expect(columnDay(dayRounds, 5)).toBe(3);
    expect(shortSlot(dayRounds, 4, 1)).toBe('D2 R2 · I1');
    expect(gridColumns(oldDaywise)).toBe(3);
    expect(columnLabel(oldDaywise, 2)).toBe('Day 2');
  });

  it('opens up/down columns all journey, day-wise ones only on their day', () => {
    const run = { status: 'planned', journey_date: '2026-12-01', end_date: '2026-12-03' };
    expect(columnIsOpen({ ...upDown, ...run }, 4, '2026-12-01')).toBe(true);
    expect(columnIsOpen({ ...upDown, ...run }, 1, '2026-12-04')).toBe(false);
    expect(columnIsOpen({ ...upDown, ...run, status: 'cancelled' }, 1, '2026-12-02')).toBe(false);
    const d = { ...dayRounds, ...run };
    expect([1, 2, 3, 4, 5, 6].map((c) => columnIsOpen(d, c, '2026-12-02'))).toEqual([false, false, true, true, false, false]);
    expect(columnIsOpen({ ...oldDaywise, ...run }, 2, '2026-12-02')).toBe(true);
  });
});
