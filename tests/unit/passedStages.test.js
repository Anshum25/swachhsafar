import { describe, expect, it } from 'vitest';
import { passedStages, trainPosition } from '../../src/utils/routeWindow.js';
import { stageMissed } from '../../src/utils/attendanceStages.js';
import { withPassed } from '../../src/database/attendanceRepository.js';

// Three attendance stations along a straight east-west line, each stretch 1 km long, 1 km apart.
const stage = (n, lon0) => ({ stage: n, station_code: `S${n}`, window: { path: [[23, lon0, 0], [23, lon0 + 0.0098, 1]] } });
const plan = [stage(1, 72.50), stage(2, 72.52), stage(3, 72.54)];
const policy = { attendance_route_check: 'block', attendance_route_tolerance_km: 0.3 };
const at = (lon) => ({ latitude: 23, longitude: lon, accuracy: 10 });

describe('a station locks once the train has passed it', () => {
  it('reads the train position against each stretch', () => {
    expect([...passedStages(plan, at(72.503), policy)]).toEqual([]);          // on stage 1's stretch
    expect([...passedStages(plan, at(72.525), policy)]).toEqual([1]);         // on stage 2's: stage 1 passed
    expect([...passedStages(plan, at(72.545), policy)]).toEqual([1, 2]);      // on the last stretch
    expect(passedStages(plan, { latitude: 28.6, longitude: 77.2, accuracy: 10 }, policy).size).toBe(0); // off the route
    expect(passedStages(plan, null, policy).size).toBe(0);                    // no fix: nothing judged
    expect(passedStages(plan, at(72.545), { ...policy, attendance_route_check: 'off' }).size).toBe(0);
    expect(passedStages(plan, at(72.545), { ...policy, attendance_route_check: 'flag' }).size).toBe(0);
  });

  it('shows a passed stage as missed and opens the next one', () => {
    const cells = [{ stage: 1, status: 'next' }, { stage: 2, status: 'locked' }, { stage: 3, status: 'locked' }];
    expect(withPassed(cells, new Set([1])).map((c) => c.status)).toEqual(['missed', 'next', 'locked']);
    const taken = [{ stage: 1, status: 'taken' }, { stage: 2, status: 'next' }, { stage: 3, status: 'locked' }];
    expect(withPassed(taken, new Set([1, 2])).map((c) => c.status)).toEqual(['taken', 'missed', 'next']);
  });

  it('locked by position: stations ahead stay locked until the train reaches them, and the clock never misses one', () => {
    const byPos = { ...policy, attendance_route_check: 'flag', attendance_lock_by: 'position' };
    const pos = (lon) => { const r = trainPosition(plan, at(lon), byPos); return [[...r.passed], [...r.ahead]]; };
    expect(pos(72.503)).toEqual([[], [2, 3]]);        // at the first station: the rest are ahead
    expect(pos(72.525)).toEqual([[1], [3]]);
    expect(pos(72.545)).toEqual([[1, 2], []]);
    expect(trainPosition(plan, at(72.525), policy).ahead.size).toBe(0);   // by timetable: ahead opens in turn
    const cells = [{ stage: 1, status: 'next' }, { stage: 2, status: 'locked' }, { stage: 3, status: 'locked' }];
    expect(withPassed(cells, new Set(), new Set([2, 3])).map((c) => c.status)).toEqual(['next', 'locked', 'locked']);
    expect(withPassed(cells, new Set([1]), new Set([3])).map((c) => c.status)).toEqual(['missed', 'next', 'locked']);
    const long = { closes_time: '00:01', closes_day: 1 };
    expect(stageMissed('2020-01-01', long, { attendance_missed_grace_hours: 0 })).toBe(true);
    expect(stageMissed('2020-01-01', long, { attendance_missed_grace_hours: 0, attendance_lock_by: 'position' })).toBe(false);
  });
});
