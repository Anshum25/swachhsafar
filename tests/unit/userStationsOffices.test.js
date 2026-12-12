// The Users list's Role filter and the stations a Division Manager can be given across offices.
import { describe, expect, it } from 'vitest';
import { filterRoles } from '../../src/pages/ops/masters/UserDialogs.jsx';
import { spansOffices, stationGroups } from '../../src/pages/ops/masters/UserStations.jsx';
import { numbered } from '../../src/pages/ops/Reports.jsx';

describe('feedback question numbers', () => {
  it('runs 1, 2, 3 whatever the bank numbers are', () => {
    expect(numbered([{ position: 5 }, { position: 6 }, { position: 7 }]).map((r) => r.no)).toEqual([1, 2, 3]);
  });
});

describe('Users Role filter', () => {
  it('offers a Manager only their own role and the roles they manage', () => {
    const labels = filterRoles(3, ['employee_attendance']).map((r) => r.label);
    expect(labels[0]).toBe('Manager');
    expect(labels).not.toContain('Super Admin');
    expect(labels).not.toContain('Admin');
    expect(labels).not.toContain('Division Manager');
    expect(labels).toContain('ACCA');
    expect(labels).toContain('Employee');
  });

  it('leaves Employee out where the office lacks Employee attendance, and gives the Super Admin every role', () => {
    expect(filterRoles(3, ['attendance']).map((r) => r.label)).not.toContain('Employee');
    expect(filterRoles(1).map((r) => r.label)).toContain('Super Admin');
  });
});

describe('stationGroups', () => {
  const division = {
    clients: [{ id: 'k', name: 'OFF-002 — KRYSTAL' }, { id: 'z', name: 'OFF-001 — ZETA' }],
    divisions: [
      { id: 'durg', name: 'Durg', client_id: 'k' }, { id: 'korba', name: 'Korba', client_id: 'k' },
      { id: 'raipur', name: 'Raipur', client_id: 'z' }, { id: 'bilaspur', name: 'Bilaspur', client_id: 'z' },
    ],
  };

  it('offers others only the home office, without the home station', () => {
    const groups = stationGroups(division, 'durg');
    expect(groups.map((g) => g.id)).toEqual(['k']);
    expect(groups[0].stations.map((d) => d.id)).toEqual(['korba']);
  });

  it('offers a Division Manager every office it may manage, the home office first', () => {
    expect(spansOffices(7)).toBe(true);
    expect(spansOffices('3')).toBe(false);
    const groups = stationGroups(division, 'durg', { anyOffice: true, canManage: (id) => id !== 'bilaspur' });
    expect(groups.map((g) => g.name)).toEqual(['OFF-002 — KRYSTAL', 'OFF-001 — ZETA']);
    expect(groups[1].stations.map((d) => d.id)).toEqual(['raipur']);
    // A station they already have stays visible even if not the signed-in user's to change.
    const kept = stationGroups(division, 'durg', { anyOffice: true, value: ['bilaspur'], canManage: (id) => id !== 'bilaspur' });
    expect(kept[1].stations.map((d) => d.id)).toEqual(['raipur', 'bilaspur']);
  });
});
