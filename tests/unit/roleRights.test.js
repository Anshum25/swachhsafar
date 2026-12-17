import { describe, expect, it } from 'vitest';
import { heldAt, reportChanges, resolve } from '../../src/pages/ops/masters/roleRights.js';
import { REPORT_RIGHTS } from '../../src/app/reportRights.js';
import { permissionHint } from '../../src/utils/permissionNames.js';

const JANITOR = 5;
const row = (effect, scope = {}) => ({ id: `${effect}-${JSON.stringify(scope)}`, role_id: JANITOR, permission_code: 'attendance.submit', effect, client_id: null, division_id: null, ...scope });

describe('resolve (role rights)', () => {
  it('uses the global grant when nothing overrides it', () => {
    const s = resolve('attendance.submit', JANITOR, [row('allow')]);
    expect(s).toMatchObject({ allowed: true, base: true, inOffice: true, office: null, division: null });
  });

  it('lets the office override the global grant', () => {
    const s = resolve('attendance.submit', JANITOR, [row('allow'), row('deny', { client_id: 'A' })]);
    expect(s.base).toBe(true);
    expect(s.inOffice).toBe(false);
    expect(s.allowed).toBe(false);
    expect(s.office.effect).toBe('deny');
  });

  it('lets the division override the office', () => {
    const s = resolve('attendance.submit', JANITOR, [row('allow'), row('deny', { client_id: 'A' }), row('allow', { division_id: 'd1' })]);
    expect(s.inOffice).toBe(false);
    expect(s.allowed).toBe(true);
  });

  it('can grant in an office what the default does not', () => {
    const s = resolve('attendance.submit', JANITOR, [row('allow', { client_id: 'A' })]);
    expect(s.base).toBe(false);
    expect(s.allowed).toBe(true);
  });

  it('ignores other roles and permissions', () => {
    const s = resolve('attendance.submit', JANITOR, [{ ...row('allow'), role_id: 3 }, { ...row('allow'), permission_code: 'reports.read' }]);
    expect(s.allowed).toBe(false);
  });
});

describe('resolve with headquarters and stations', () => {
  const grants = [
    row('allow'),
    row('deny', { client_id: 'A', division_kind: 'station' }),
    row('allow', { client_id: 'A', division_kind: 'headquarters' }),
  ];

  it('applies the station rule to a station', () => {
    const s = resolve('attendance.submit', JANITOR, grants, 'station');
    expect(s.inOffice).toBe(true);
    expect(s.inKind).toBe(false);
    expect(s.allowed).toBe(false);
    expect(s.kindRow.division_kind).toBe('station');
  });

  it('applies the headquarters rule, not the station one, to a headquarters', () => {
    const s = resolve('attendance.submit', JANITOR, grants, 'headquarters');
    expect(s.allowed).toBe(true);
    expect(s.kindRow.division_kind).toBe('headquarters');
  });

  it('does not count a kind rule as the office-wide rule', () => {
    const s = resolve('attendance.submit', JANITOR, grants, 'station');
    expect(s.office).toBeNull();
  });

  it('lets the division beat its kind', () => {
    const s = resolve('attendance.submit', JANITOR, [...grants, row('allow', { division_id: 'd1' })], 'station');
    expect(s.inKind).toBe(false);
    expect(s.allowed).toBe(true);
  });

  it('ignores kind rules when the division kind is unknown', () => {
    const s = resolve('attendance.submit', JANITOR, grants, null);
    expect(s.kindRow).toBeNull();
    expect(s.allowed).toBe(true);
  });
});

describe('choosing the reports of a role', () => {
  const MANAGER = 3;
  const g = (role_id, permission_code, effect = 'allow', scope = {}) => ({ role_id, permission_code, effect, client_id: null, division_id: null, ...scope });
  const base = [...[JANITOR, MANAGER].flatMap((r) => REPORT_RIGHTS.map((c) => g(r, c))), g(MANAGER, 'reports.read')];
  const two = new Set(['reports.psi', 'reports.complaints']);
  const apply = (grants, changes, scope) => [
    ...grants.filter((x) => !changes.some((c) => c.role_id === x.role_id && c.permission_code === x.permission_code && Object.keys(scope).every((k) => x[k] === scope[k]))),
    ...changes.filter((c) => c.effect).map((c) => g(c.role_id, c.permission_code, c.effect, scope)),
  ];
  const held = (grants, role, scope) => REPORT_RIGHTS.filter((c) => heldAt(c, role, grants, scope));

  it('gives an office two reports, and nothing is left to save afterwards', () => {
    const changes = reportChanges({ ticked: two, roleIds: [MANAGER], grants: base, scope: 'office', openPage: true });
    expect(changes).toHaveLength(REPORT_RIGHTS.length - 2);
    expect(changes.every((c) => c.effect === 'deny' && c.role_id === MANAGER && !two.has(c.permission_code))).toBe(true);
    const after = apply(base, changes, { client_id: 'A' });
    expect(new Set(held(after, MANAGER, 'office'))).toEqual(two);
    expect(reportChanges({ ticked: two, roleIds: [MANAGER], grants: after, scope: 'office' })).toEqual([]);
    // Ticking everything again clears the office's rules instead of adding new ones.
    const back = reportChanges({ ticked: new Set(REPORT_RIGHTS), roleIds: [MANAGER], grants: after, scope: 'office' });
    expect(back.every((c) => c.effect === null)).toBe(true);
  });

  it('gives a station another choice than its office', () => {
    const office = apply(base, reportChanges({ ticked: two, roleIds: [MANAGER], grants: base, scope: 'office' }), { client_id: 'A' });
    const changes = reportChanges({ ticked: new Set(['reports.psi', 'reports.inventory']), roleIds: [MANAGER], grants: office, scope: 'division' });
    expect(changes).toEqual(expect.arrayContaining([
      { role_id: MANAGER, permission_code: 'reports.complaints', effect: 'deny' }, { role_id: MANAGER, permission_code: 'reports.inventory', effect: 'allow' }]));
    expect(changes).toHaveLength(2);
  });

  it('switches the Reports page on for the one role chosen, not for every role', () => {
    const read = { role_id: JANITOR, permission_code: 'reports.read', effect: 'allow' };
    expect(reportChanges({ ticked: two, roleIds: [JANITOR], grants: base, scope: 'office', openPage: true })).toContainEqual(read);
    expect(reportChanges({ ticked: two, roleIds: [JANITOR, MANAGER], grants: base, scope: 'office' })).not.toContainEqual(read);
    expect(reportChanges({ ticked: new Set(), roleIds: [JANITOR], grants: base, scope: 'office', openPage: true })).not.toContainEqual(read);
  });

  it('names every report right in plain words', () => {
    for (const code of REPORT_RIGHTS) expect(permissionHint(code)).toMatch(/^Report: /);
  });
});
