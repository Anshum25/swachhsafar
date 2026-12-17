// Employee attendance (src/pages/ops/EmployeeAttendance.jsx): a check-in and check-out per work location per day.
import { describe, expect, it } from 'vitest';
import { dayRows, metresBetween, nearestLocation, reportGrid } from '../../src/pages/ops/EmployeeAttendance.jsx';

const HEAD = { id: 'h', name: 'HEAD', latitude: 23.04569, longitude: 72.51182, radius_m: 1000 };
const TEST = { id: 't', name: 'TEST', latitude: 23.04569, longitude: 72.51182, radius_m: 1000 };

describe('employee attendance card', () => {
  it('gives each location its own row, with its visit or open check-in', () => {
    const open = { id: 'r2', location_id: 't', location_name: 'TEST', status: 'checked_in' };
    const done = { id: 'r1', location_id: 'h', location_name: 'HEAD', status: 'done', minutes: 90, day_minutes: 90 };
    const rows = dayRows({ locations: [HEAD, TEST], open, visits: [done, open] });
    expect(rows.map((r) => [r.loc.name, r.open?.id ?? null, r.visit?.id ?? null])).toEqual([['HEAD', null, 'r1'], ['TEST', 'r2', 'r2']]);
  });

  it("keeps the open check-in's row when its location is no longer the employee's", () => {
    const open = { id: 'r9', location_id: 'gone', location_name: 'Old office', status: 'checked_in' };
    const rows = dayRows({ locations: [HEAD], open, visits: [] });
    expect(rows[0]).toMatchObject({ gone: true, loc: { id: 'gone', name: 'Old office' }, open });
    expect(rows).toHaveLength(2);
  });

  it('measures the distance to a location as the server does', () => {
    const north = { latitude: 23.04569 + 0.0045, longitude: 72.51182 };
    expect(Math.round(metresBetween(north, HEAD))).toBeGreaterThan(490);
    expect(nearestLocation(north, [HEAD]).loc.id).toBe('h');
  });
});

describe('employee attendance report', () => {
  it("adds the employee's day total beside each location's hours", () => {
    const row = (loc, minutes) => ({ work_date: '2026-12-10', user_name: 'Test', emp_id: 'E1', location_name: loc, check_in_at: '2026-12-10T04:00:00Z',
      check_in_distance_m: 5, check_out_at: '2026-12-10T05:30:00Z', check_out_distance_m: 6, minutes, day_minutes: 120, status: 'done' });
    const g = reportGrid([row('HEAD', 90), row('TEST', 30)], { divisionName: 'Head Office', from: '2026-12-01', to: '2026-12-10' });
    const at = g.head[0].indexOf('Day total');
    expect(at).toBe(g.head[0].indexOf('Hours') + 1);
    expect(g.body.map((r) => [r[3], r[at - 1], r[at]])).toEqual([['HEAD', '1 h 30 m', '2 h 00 m'], ['TEST', '0 h 30 m', '2 h 00 m']]);
  });
});
