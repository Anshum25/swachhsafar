import { describe, expect, it } from 'vitest';
import { trainPosition } from '../../src/utils/routeWindow.js';
import { attendanceConfigError, closedByLater, stageCaption, stageMissed, waitsFor } from '../../src/utils/attendanceStages.js';
import { attendanceCells, currentLeg, withPassed } from '../../src/database/attendanceRepository.js';

// A round trip on one east-west line: going out A (72.50) -> B (72.52), coming back B -> A.
const stretch = (lon0, lon1) => ({ path: [[23, lon0, 0], [23, lon1, 2]] });
const plan = [
  { stage: 1, station_code: 'A', leg: 1, window: stretch(72.50, 72.51) },
  { stage: 2, station_code: 'B', leg: 1, window: stretch(72.52, 72.53) },
  { stage: 3, station_code: 'B', leg: 2, window: stretch(72.53, 72.52) },
  { stage: 4, station_code: 'A', leg: 2, window: stretch(72.51, 72.50) },
];
const policy = { attendance_route_check: 'block', attendance_route_tolerance_km: 0.3, attendance_lock_by: 'position' };
const at = (lon) => ({ latitude: 23, longitude: lon, accuracy: 10 });
const sets = ({ passed, ahead }) => [[...passed], [...ahead]];

describe('attendance over the whole round trip', () => {
  it('judges a station only on the leg the train is on', () => {
    // At A going out: the way back's A neither opens nor makes stage 1 passed.
    expect(sets(trainPosition(plan, at(72.502), policy, 1))).toEqual([[], [2, 3, 4]]);
    expect(sets(trainPosition(plan, at(72.525), policy, 1))).toEqual([[1], [3, 4]]);
    // On the way back, at A again: the way back's B is passed, its A is where the train is.
    expect(sets(trainPosition(plan, at(72.502), policy, 2))).toEqual([[3], []]);
  });

  it('turns back once the last going stage is taken, saved or missed', () => {
    const cells = (s2) => [{ stage: 1, leg: 1, status: 'taken' }, { stage: 2, leg: 1, status: s2 },
      { stage: 3, leg: 2, status: 'locked' }, { stage: 4, leg: 2, status: 'locked' }];
    expect(currentLeg(cells('next'))).toBe(1);
    expect(currentLeg(cells('taken'))).toBe(2);
    expect(currentLeg(cells('missed'))).toBe(2);
    expect(currentLeg([{ stage: 1, status: 'next' }, { stage: 2, status: 'locked' }])).toBe(1);   // no legs
    // Going out, the way back stays locked even when the going stations ahead are not reached yet.
    const going = withPassed(cells('locked').map((c, i) => (i === 1 ? { ...c, status: 'next' } : c)), new Set(), new Set([2, 3, 4]));
    expect(going.map((c) => c.status)).toEqual(['taken', 'locked', 'locked', 'locked']);
  });

  it('misses a going stage once the return train has left, in either lock mode', () => {
    const stage = { stage: 2, leg: 1, leg_ends_time: '00:01', leg_ends_day: 1 };
    expect(stageMissed('2020-01-01', stage, { attendance_lock_by: 'position' })).toBe(true);
    expect(stageMissed('2999-01-01', stage, { attendance_lock_by: 'position' })).toBe(false);
  });

  it('judges the two legs apart when the return train does not close the way out', () => {
    const apart = { attendance_return_closes_going: false };
    const stage = { stage: 2, leg: 1, leg_ends_time: '00:01', leg_ends_day: 1 };
    expect(stageMissed('2020-01-01', stage, apart)).toBe(false);
    expect(stageMissed('2020-01-01', stage, {})).toBe(true);
    // A return station taken closes the destination only by default.
    expect(closedByLater(plan, 2, [1, 3], {})).toBe(true);
    expect(closedByLater(plan, 2, [1, 3], apart)).toBe(false);
    expect(closedByLater(plan, 1, [2], apart)).toBe(true);
    // The way back does not wait for the destination.
    expect(waitsFor(plan[1], 3, plan, apart)).toBe(false);
    expect(waitsFor(plan[0], 2, plan, apart)).toBe(true);
    expect(waitsFor(plan[1], 3, plan, {})).toBe(true);
    // Each leg has its own next stage.
    const { stages } = attendanceCells(plan, new Map([[1, 'a1'], [3, 'a3']]), new Map(), { policy: apart, missed: new Set() });
    expect(stages.map((c) => c.status)).toEqual(['taken', 'next', 'taken', 'next']);
    expect(withPassed(stages, new Set(), new Set(), apart).map((c) => c.status)).toEqual(['taken', 'next', 'taken', 'next']);
    expect(withPassed(stages, new Set(), new Set(), {}).map((c) => c.status)).toEqual(['taken', 'missed', 'taken', 'next']);
    // A return station taken: the person is on the way back.
    expect(currentLeg(stages)).toBe(2);
  });

  it('counts the going and coming back stations together, and marks the way back', () => {
    const route = [{ code: 'A', name: 'A' }, { code: 'B', name: 'B' }];
    const back = [{ code: 'B', name: 'B' }, { code: 'A', name: 'A' }];
    const config = { enabled: true, count: 4, codes: ['A', 'B'], route, returnCodes: ['B', 'A'], returnRoute: back };
    expect(attendanceConfigError(config)).toBeNull();
    expect(attendanceConfigError({ ...config, count: 3 })).toMatch(/going and coming back together/);
    expect(attendanceConfigError({ ...config, count: 1, returnCodes: [] })).toMatch(/exactly 1 stations \(2 selected\)/);
    expect(attendanceConfigError({ ...config, returnCodes: ['B', 'X'] })).toMatch(/return train/);
    expect(stageCaption({ stage: 3, kind: 'station', leg: 2, station_code: 'B', station_name: 'Bee' })).toBe('↩ Bee');
    expect(stageCaption({ stage: 4, kind: 'source', leg: 2 })).toBe('↩ Source');
    expect(stageCaption({ stage: 6, kind: 'end', leg: 2 })).toBe('END');
  });
});
