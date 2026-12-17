// Master data > Work locations (Employee attendance; backend /employee-attendance/locations). Each location is a point
// and a radius in metres: an Employee checks in and out only within the radius of a location they are given here.
// Online only, like the rest of master data.
import { useState } from 'react';
import { useResource, useSession } from '../../../app/session.jsx';
import LocationMap from '../../../components/LocationMap.jsx';
import { DataState, Dialog, ErrorNote, Field, Panel, SubmitBar, Table } from '../../../components/ui.jsx';
import { PinIcon, PlusIcon, UsersIcon } from '../../../components/Icons.jsx';
import { useNetworkStatus } from '../../../hooks/useNetworkStatus.js';
import { getPosition } from '../../../utils/capture.js';
import { ActiveBadge, useSave } from './common.jsx';

const BASE = '/employee-attendance/locations';
const EMPLOYEE_ROLE = 10;

// Field checks matching backend schemas/employee_attendance.py LocationIn.
export function validateLocation(f) {
  const e = {};
  const lat = Number(f.latitude);
  const lng = Number(f.longitude);
  const radius = Number(f.radius_m);
  if (!f.name.trim()) e.name = 'Enter a name.';
  if (f.latitude === '' || !Number.isFinite(lat) || lat < -90 || lat > 90) e.latitude = 'Latitude is -90 to 90.';
  if (f.longitude === '' || !Number.isFinite(lng) || lng < -180 || lng > 180) e.longitude = 'Longitude is -180 to 180.';
  if (!Number.isInteger(radius) || radius < 10 || radius > 5000) e.radius_m = 'A whole number of metres, 10 to 5000.';
  return e;
}

function LocationForm({ location, divisionId, onClose, onSaved }) {
  const { api } = useSession();
  const [f, setF] = useState({
    name: location?.name ?? '', address: location?.address ?? '', latitude: location?.latitude ?? '', longitude: location?.longitude ?? '',
    radius_m: location?.radius_m ?? 100,
  });
  const [errors, setErrors] = useState({});
  const [locating, setLocating] = useState(null);
  const save = useSave(onSaved);
  const set = (k) => (e) => { setF((x) => ({ ...x, [k]: e.target.value })); setErrors((x) => ({ ...x, [k]: undefined })); };
  const point = Number.isFinite(Number(f.latitude)) && Number.isFinite(Number(f.longitude)) && f.latitude !== '' && f.longitude !== ''
    ? { latitude: Number(f.latitude), longitude: Number(f.longitude) } : null;

  async function here() {
    setLocating('busy');
    try {
      const p = await getPosition();
      setF((x) => ({ ...x, latitude: p.latitude.toFixed(6), longitude: p.longitude.toFixed(6) }));
      setErrors((x) => ({ ...x, latitude: undefined, longitude: undefined }));
      setLocating(`Set to where this device is (±${Math.round(p.gps_accuracy_m)} m).`);
    } catch (err) {
      setLocating(err.message);
    }
  }

  function submit(e) {
    e.preventDefault();
    const found = validateLocation(f);
    setErrors(found);
    if (Object.keys(found).length) return;
    const fields = {
      name: f.name.trim(), address: f.address.trim() || null, latitude: Number(f.latitude), longitude: Number(f.longitude), radius_m: Number(f.radius_m),
    };
    save.run(() => (location ? api.patch(`${BASE}/${location.id}`, fields) : api.post(BASE, { ...fields, division_id: divisionId })),
      location ? 'Work location updated.' : 'Work location added.');
  }

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <ErrorNote error={save.error} />
      <Field label="Name" error={errors.name}><input className="input" value={f.name} maxLength={100} placeholder="e.g. Head office" onChange={set('name')} /></Field>
      <Field label="Address (optional)"><input className="input" value={f.address} maxLength={300} onChange={set('address')} /></Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Latitude" error={errors.latitude}><input className="input" inputMode="decimal" value={f.latitude} onChange={set('latitude')} /></Field>
        <Field label="Longitude" error={errors.longitude}><input className="input" inputMode="decimal" value={f.longitude} onChange={set('longitude')} /></Field>
        <Field label="Radius (metres)" error={errors.radius_m} hint="Check-in works within this distance.">
          <input className="input" inputMode="numeric" value={f.radius_m} onChange={set('radius_m')} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary" onClick={here} disabled={locating === 'busy'}><PinIcon /> {locating === 'busy' ? 'Finding…' : 'Use my current location'}</button>
        {locating && locating !== 'busy' && <span className="text-xs text-muted" role="status">{locating}</span>}
      </div>
      {point && <LocationMap value={point} label="Work location" />}
      <SubmitBar busy={save.busy} label={location ? 'Save' : 'Add location'} onCancel={onClose} />
    </form>
  );
}

// Who may check in at the location: the station's Employees, ticked.
function EmployeesForm({ location, onClose, onSaved }) {
  const { api } = useSession();
  const users = useResource('/users', { division_id: location.division_id, role_id: EMPLOYEE_ROLE, status: 'active', page_size: 200 });
  const [chosen, setChosen] = useState(() => new Set(location.employees.map((e) => e.id)));
  const [q, setQ] = useState('');
  const save = useSave(onSaved);
  const toggle = (id) => setChosen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  function submit(e) {
    e.preventDefault();
    save.run(() => api.put(`${BASE}/${location.id}/employees`, { user_ids: [...chosen] }), 'Employees saved.');
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <ErrorNote error={save.error} />
      <input className="input" placeholder="Search employee" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search employee" />
      <DataState res={users} isEmpty={(d) => !d.items.length} empty="No Employees at this station yet. Add them in Users with the role Employee.">
        {(data) => (
          <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-xl ring-1 ring-line">
            {data.items.filter((u) => !q || `${u.name} ${u.emp_id}`.toLowerCase().includes(q.toLowerCase())).map((u) => (
              <li key={u.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-brand-50">
                  <input type="checkbox" className="h-4 w-4" checked={chosen.has(u.id)} onChange={() => toggle(u.id)} />
                  <span className="text-sm"><b className="font-semibold">{u.name}</b> <span className="text-muted">({u.emp_id})</span></span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </DataState>
      <SubmitBar busy={save.busy} label={`Save (${chosen.size})`} onCancel={onClose} />
    </form>
  );
}

export default function WorkLocations({ divisionId }) {
  const { api, canIn } = useSession();
  const online = useNetworkStatus();
  const canEdit = !!divisionId && canIn('employee_attendance.locations.manage', divisionId) && online;
  const res = useResource(divisionId ? BASE : null, { division_id: divisionId });
  const [edit, setEdit] = useState(null);
  const [people, setPeople] = useState(null);
  const [toggleError, setToggleError] = useState(null);
  const done = () => { setEdit(null); setPeople(null); res.reload(); };
  async function toggle(loc) {
    setToggleError(null);
    try {
      await api.patch(`${BASE}/${loc.id}`, { active: !loc.active });
      res.reload();
    } catch (err) {
      setToggleError(err);
    }
  }
  return (
    <Panel title="Work locations" actions={canEdit && <button type="button" className="btn-secondary" onClick={() => setEdit('new')}><PlusIcon /> Add location</button>}>
      <p className="mb-3 text-sm text-slate-600">Employees check in and out with a selfie, only within the radius of a location they are given here.</p>
      {!online && <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">Offline — changes need a connection to the server.</p>}
      <ErrorNote error={toggleError} />
      <DataState res={res} isEmpty={(d) => !d.length} empty="No work locations at this station yet.">
        {(rows) => (
          <Table rows={rows} onRowClick={canEdit ? setEdit : undefined} columns={[
            { key: 'name', label: 'Location', render: (l) => <span><b className="font-semibold">{l.name}</b>{l.address && <span className="block text-xs text-muted">{l.address}</span>}</span> },
            { key: 'point', label: 'Point', render: (l) => <span className="tabular-nums text-xs">{l.latitude.toFixed(5)}, {l.longitude.toFixed(5)}</span> },
            { key: 'radius', label: 'Radius', render: (l) => `${l.radius_m} m` },
            { key: 'employees', label: 'Employees', render: (l) => (
              <button type="button" className="btn-link inline-flex items-center gap-1" disabled={!canEdit}
                onClick={(e) => { e.stopPropagation(); setPeople(l); }}>
                <UsersIcon className="h-4 w-4" /> {l.employees.length ? l.employees.map((x) => x.name).join(', ') : 'Add employees'}
              </button>
            ) },
            { key: 'active', label: 'Status', render: (l) => <ActiveBadge active={l.active} /> },
            { key: 'actions', label: '', render: (l) => canEdit && (
              <button type="button" className="btn-link" onClick={(e) => { e.stopPropagation(); toggle(l); }}>{l.active ? 'Deactivate' : 'Activate'}</button>
            ) },
          ]} />
        )}
      </DataState>
      <Dialog open={!!edit} title={edit === 'new' ? 'Add work location' : 'Edit work location'} onClose={() => setEdit(null)} wide>
        {edit && <LocationForm location={edit === 'new' ? null : edit} divisionId={divisionId} onClose={() => setEdit(null)} onSaved={done} />}
      </Dialog>
      <Dialog open={!!people} title={people ? `Employees · ${people.name}` : ''} onClose={() => setPeople(null)}>
        {people && <EmployeesForm location={people} onClose={() => setPeople(null)} onSaved={done} />}
      </Dialog>
    </Panel>
  );
}
