import { describe, expect, it } from 'vitest';
import { passedStages } from '../../src/utils/routeWindow.js';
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
});
