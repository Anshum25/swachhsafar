import { describe, expect, it } from 'vitest';
import { MASTER_SECTIONS, sectionOf, visibleSections } from '../../src/pages/ops/masters/sections.js';
import { guessMapping } from '../../src/pages/ops/masters/UserImport.jsx';
import { staffByRole } from '../../src/pages/ops/Journeys.jsx';
import { rolesWithRights } from '../../src/pages/ops/masters/RolePermissions.jsx';
import { rolesText, usersText, withRows } from '../../src/pages/ops/masters/MoveUsers.jsx';
import { canManageRole, serverFieldErrors, userChanges, validateUserFields } from '../../src/pages/ops/masters/UserDialogs.jsx';

describe('roles on the rights page', () => {
  it('leaves out the Super Admin and the staff who do not sign in (Janitor, ACCA)', () => {
    const roles = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => ({ id }));
    expect(rolesWithRights(roles).map((r) => r.id)).toEqual([2, 3, 4, 9, 6, 7, 10]);
  });
});

describe('staff of a journey by role', () => {
  it('puts supervisors first, then janitors and ACCAs, then anyone else', () => {
    const staff = [[5, 'a'], [8, 'b'], [3, 'c'], [4, 'd'], [5, 'e'], [9, 'f'], [null, 'g']].map(([role_id, id]) => ({ id, role_id }));
    expect(staffByRole(staff).map((g) => [g.role, g.people.map((x) => x.id).join('')])).toEqual([
      ['Supervisor/EHK', 'd'], ['ACCA-CUM-Supervisor', 'f'], ['Janitor', 'ae'], ['ACCA', 'b'], ['Manager', 'c'], ['Other staff', 'g']]);
    expect(staffByRole([])).toEqual([]);
  });
});

describe('choosing several users to move', () => {
  const [a, b, c] = [{ id: 'a', role_id: 5 }, { id: 'b', role_id: 2 }, { id: 'c', role_id: 5 }];
  it('adds and removes rows, keeping those of other pages', () => {
    const page1 = withRows({}, [a, b], true);
    const both = withRows(page1, [c], true);
    expect(Object.keys(both)).toEqual(['a', 'b', 'c']);
    expect(Object.keys(withRows(both, [a, b], false))).toEqual(['c']);
    expect(Object.keys(page1)).toEqual(['a', 'b']); // the old choice is not changed in place
  });
  it('says how many of which role', () => {
    expect(rolesText([a, b, c])).toBe('2 Janitor, 1 Admin');
    expect([usersText(1), usersText(2)]).toEqual(['1 user', '2 users']);
  });
});

describe('master data sections', () => {
  it('lists all fourteen subsections for a full administrator, gated ones hidden otherwise', () => {
    expect(MASTER_SECTIONS.map((s) => s.key)).toEqual(
      ['trains', 'users', 'divisions', 'clients', 'setup', 'roles', 'questions', 'categories', 'departments', 'feedback-forms', 'items', 'work-locations', 'policy', 'report-header'],
    );
    expect(visibleSections(() => true, 1)).toHaveLength(14);
    // Role rights are the Super Admin's alone: an office Admin holding every right still does not see them.
    expect(visibleSections(() => true, 2).map((s) => s.key)).not.toContain('roles');
    expect(visibleSections(() => true).map((s) => s.key)).not.toContain('roles');
    const keys = visibleSections(() => false).map((s) => s.key);
    expect(keys).not.toContain('users');
    expect(keys).not.toContain('trains');
    // Clients and credits are the Super Admin's screens, and so are role rights.
    expect(keys).not.toContain('clients');
    expect(keys).not.toContain('setup'); // an office's stations and trains: setup.manage (Role rights)
    expect(visibleSections((perm) => perm === 'setup.manage').map((s) => s.key)).toContain('setup');
    expect(visibleSections((perm) => perm === 'clients.read').map((s) => s.key)).not.toContain('setup');
    expect(keys).not.toContain('roles');
    // Each master list is shown to the roles given its right in Role rights > Master data.
    for (const key of ['questions', 'feedback-forms', 'categories', 'departments', 'items', 'work-locations', 'policy', 'report-header']) expect(keys).not.toContain(key);
    const headerOnly = visibleSections((perm) => perm === 'report_header.manage').map((s) => s.key);
    expect(headerOnly).toContain('report-header');
    expect(headerOnly).not.toContain('policy');
    expect(headerOnly).not.toContain('feedback-forms');
    // The Feedback forms report alone does not open the forms page: that is feedback_forms.manage.
    expect(visibleSections((perm) => perm === 'reports.feedback_forms').map((s) => s.key)).not.toContain('feedback-forms');
    expect(visibleSections((perm) => perm === 'feedback_forms.manage').map((s) => s.key)).toContain('feedback-forms');
  });

  it("hides a module's master lists from an office that has not subscribed to it", () => {
    const keys = visibleSections(() => true, 2, ['attendance', 'inspections', 'feedback', 'reports']).map((s) => s.key);
    expect(keys).toContain('questions');
    expect(keys).not.toContain('categories');
    expect(keys).not.toContain('departments');
    expect(keys).not.toContain('items');
    expect(keys).not.toContain('work-locations');
    expect(keys).not.toContain('feedback-forms'); // its own module
    // null = do not gate (Super Admin, demo mode)
    expect(visibleSections(() => true, 1, null)).toHaveLength(14);
  });

  it('reads the section from the hash path', () => {
    expect(sectionOf('/masters/users/abc')).toBe('users');
    expect(sectionOf('/masters')).toBeNull();
    expect(sectionOf('/journeys')).toBeNull();
  });
});

describe('user form helpers', () => {
  const user = { id: 'u1', emp_id: 'E1', username: '9876500001', name: 'Asha', name_hindi: null, email: 'asha@example.com', mobile: null, gender: null,
    designation: null, lang: 'en', role_id: 5, division_id: 'd1' };
  const form = { emp_id: 'E1', username: '9876500001', name: 'Asha', name_hindi: '', email: 'asha@example.com', mobile: '', gender: '', designation: '', lang: 'en', role_id: '5', division_id: 'd1' };

  it('sends only what changed', () => {
    expect(userChanges(user, form)).toEqual({});
    expect(userChanges(user, { ...form, designation: ' Lead ', role_id: '4' })).toEqual({ designation: 'Lead', role_id: 4 });
    expect(userChanges(user, { ...form, email: '' })).toEqual({ email: null });
    expect(userChanges(user, { ...form, email: 'ASHA@example.com' })).toEqual({});
    expect(userChanges(user, { ...form, username: ' Asha.K ' })).toEqual({ username: 'asha.k' });
    expect(userChanges(user, { ...form, emp_id: ' E1-B ' })).toEqual({ emp_id: 'E1-B' });
    expect(validateUserFields({ ...form, emp_id: '  ' }).emp_id).toBe('Employee ID is required.');
    expect(userChanges({ ...user, username: null }, { ...form, username: '' })).toEqual({});
  });

  it('validates fields like the backend schema', () => {
    expect(validateUserFields(form)).toEqual({});
    const e = validateUserFields({ ...form, name: 'A', email: 'nope', mobile: '12345' });
    expect(Object.keys(e).sort()).toEqual(['email', 'mobile', 'name']);
    for (const username of ['ab', 'two words', 'a@b.com']) expect(validateUserFields({ ...form, username })).toHaveProperty('username');
  });

  it('reads the username column of an import file', () => {
    expect(guessMapping(['Employee ID', 'Name', 'Role', 'Username'], [])).toEqual({ emp_id: '0', name: '1', role: '2', username: '3' });
    // Old exports have no Employee ID: the username is that too.
    expect(guessMapping(['username', 'name', 'role_id'], [])).toEqual({ emp_id: '0', name: '1', role: '2', username: '0' });
  });

  it('maps server validation errors to fields', () => {
    const err = { detail: { details: [{ loc: ['body', 'email'], msg: 'bad email' }] } };
    expect(serverFieldErrors(err)).toEqual({ email: 'bad email' });
    expect(serverFieldErrors(new Error('x'))).toEqual({});
  });

  it('mirrors the backend role hierarchy', () => {
    expect(canManageRole(3, 5)).toBe(true);
    expect([8, 9].map((role) => [1, 2, 7, 3, 4, 9].map((actor) => canManageRole(actor, role)))).toEqual(Array(2).fill([true, true, true, true, false, false])); // ACCA roles
    expect(canManageRole(3, 2)).toBe(false);
    expect(canManageRole(3, 6)).toBe(false);
    expect(canManageRole(4, 5)).toBe(false);
  });
});

describe('master data: where the office / division pickers apply', () => {
  it('shows them on the division-scoped sections only', async () => {
    const { usesDivisionFilter } = await import('../../src/pages/ops/masters/sections.js');
    for (const key of ['trains', 'users', 'roles', 'categories', 'departments', 'items', 'policy']) {
      expect(usesDivisionFilter(key)).toBe(true);
    }
    // These list or pick offices themselves: the header pickers would change nothing there.
    for (const key of ['clients', 'divisions', 'setup']) expect(usesDivisionFilter(key)).toBe(false);
    // Question Banks lists every bank with the station it is used at.
    expect(usesDivisionFilter('questions')).toBe(false);
    // A user's profile is one person.
    expect(usesDivisionFilter('users', 'some-user-id')).toBe(false);
  });
});
