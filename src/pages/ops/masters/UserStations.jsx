// The stations an employee works in: their home station (users.division_id) and further ones
// (PUT /users/{id}/divisions, backend user_divisions). Offered for Admin, Division Manager and Manager; the
// server accepts it for any role. Only stations of the home station's office, and only ones the signed-in
// user may manage users in, can be ticked -- except for a Division Manager, who may be given stations of
// several offices. The server enforces the same and stays authoritative (services/org._set_divisions).
import { useState } from 'react';
import { useSession } from '../../../app/session.jsx';
import { useNotify } from '../../../app/Layout.jsx';
import { Badge, Dialog, ErrorNote, SubmitBar } from '../../../components/ui.jsx';

export const MULTI_STATION_ROLES = [2, 7, 3];
export const DIVISION_MANAGER = 7; // the one role whose stations may span offices
export const spansOffices = (roleId) => Number(roleId) === DIVISION_MANAGER;
export const MAX_STATIONS = 20; // besides the home one: backend catalog.MAX_USER_DIVISIONS

const nameOf = (division, id) => division.divisions.find((d) => String(d.id) === String(id))?.name ?? 'Other station';

// "Durg +2" for a table row; with `here` (the station being listed) set, says when it is not their home.
export function stationsText(division, u) {
  const ids = u.division_ids?.length ? u.division_ids : [u.division_id];
  const home = nameOf(division, u.division_id);
  return ids.length > 1 ? `${home} +${ids.length - 1}` : home;
}

export function StationChips({ division, user }) {
  const ids = user.division_ids?.length ? user.division_ids : [user.division_id];
  return (
    <div className="flex flex-wrap gap-1.5">
      {ids.map((id) => (
        <Badge key={id} tone={String(id) === String(user.division_id) ? 'brand' : 'slate'}>
          {nameOf(division, id)}{String(id) === String(user.division_id) ? ' · home' : ''}
        </Badge>
      ))}
    </div>
  );
}

// The stations a picker offers, by office: [{ id, name, stations }], the home office first. Without `anyOffice`
// only the home station's office; with it every office too, but there only stations the signed-in user may manage
// (`canManage(id)`) or the employee already has (`value`). The home station itself is never offered.
export function stationGroups(division, homeId, { anyOffice = false, value = [], canManage = () => true } = {}) {
  const home = division.divisions.find((d) => String(d.id) === String(homeId));
  const homeOffice = home?.client_id;
  const offered = division.divisions.filter((d) => String(d.id) !== String(homeId) && (!home || d.client_id === homeOffice
    || (anyOffice && (canManage(d.id) || value.includes(String(d.id))))));
  const groups = new Map();
  for (const d of offered) {
    if (!groups.has(d.client_id)) {
      const office = division.clients?.find((c) => c.id === d.client_id);
      groups.set(d.client_id, { id: d.client_id, name: office?.name ?? (d.client_id === homeOffice ? 'Their office' : 'Another office'), stations: [] });
    }
    groups.get(d.client_id).stations.push(d);
  }
  return [...groups.values()].sort((a, b) => (b.id === homeOffice) - (a.id === homeOffice) || a.name.localeCompare(b.name));
}

// Checkbox list of further stations. `value`: extra station ids (home excluded). `anyOffice`: a Division Manager,
// offered the stations of every office, each office with a box that ticks all of its stations.
export function StationPicker({ division, homeId, value, onChange, keep = [], anyOffice = false }) {
  const { canIn } = useSession();
  const canManage = (id) => canIn('users.manage', id);
  const groups = stationGroups(division, homeId, { anyOffice, value, canManage });
  const toggle = (id) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  if (!groups.length) return <p className="text-sm text-muted">{anyOffice ? 'There is no other station you manage.' : 'This office has no other station.'}</p>;
  const lockedOf = (d) => !canManage(d.id) || keep.includes(String(d.id));
  const headed = anyOffice && (groups.length > 1 || groups[0].id !== division.divisions.find((d) => String(d.id) === String(homeId))?.client_id);
  const toggleOffice = (g) => {
    const free = g.stations.filter((d) => !lockedOf(d)).map((d) => String(d.id));
    const all = free.every((id) => value.includes(id));
    onChange(all ? value.filter((id) => !free.includes(id)) : [...value, ...free.filter((id) => !value.includes(id))].slice(0, MAX_STATIONS));
  };
  return (
    <div className="max-h-72 divide-y divide-line overflow-y-auto rounded-2xl ring-1 ring-line">
      {groups.map((g) => {
        const free = g.stations.filter((d) => !lockedOf(d));
        const ticked = free.filter((d) => value.includes(String(d.id))).length;
        return (
          <div key={g.id} className="divide-y divide-line">
            {headed && (
              <label className={`flex items-center gap-3 bg-slate-50 px-3 py-2 ${free.length ? 'cursor-pointer' : 'opacity-60'}`}>
                <input type="checkbox" className="h-4 w-4" aria-label={`Every station of ${g.name}`} disabled={!free.length}
                  checked={free.length > 0 && ticked === free.length} ref={(el) => { if (el) el.indeterminate = ticked > 0 && ticked < free.length; }}
                  onChange={() => toggleOffice(g)} />
                <span className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wide text-slate-600">{g.name}</span>
                <span className="text-[11px] text-muted">{ticked} of {g.stations.length}</span>
              </label>
            )}
            {g.stations.map((d) => {
              const id = String(d.id);
              const locked = lockedOf(d);
              const on = value.includes(id);
              return (
                <label key={id} className={`flex items-center gap-3 px-3 py-2.5 ${headed ? 'pl-8' : ''} ${locked ? 'opacity-60' : 'cursor-pointer hover:bg-brand-50/50'}`}>
                  <input type="checkbox" className="h-4 w-4" checked={on} disabled={locked || (!on && value.length >= MAX_STATIONS)} onChange={() => toggle(id)} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{d.name}</span>
                  {d.kind === 'headquarters' && <Badge tone="slate">HQ</Badge>}
                  {locked && <span className="text-[11px] text-muted">not yours to change</span>}
                </label>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export function StationsDialog({ user, division, onClose, onSaved }) {
  const { api, canIn } = useSession();
  const notify = useNotify();
  const initial = (user.division_ids ?? []).map(String).filter((id) => id !== String(user.division_id));
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const keep = initial.filter((id) => !canIn('users.manage', id));
  const dirty = value.length !== initial.length || value.some((id) => !initial.includes(id));
  const removed = initial.filter((id) => !value.includes(id));

  async function submit(e) {
    e.preventDefault();
    if (busy || !dirty) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await api.put(`/users/${user.id}/divisions`, { division_ids: [String(user.division_id), ...value] });
      notify('success', 'Stations updated.');
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open title={`Stations · ${user.name}`} onClose={busy ? () => {} : onClose} onSubmit={submit}
      footer={<SubmitBar flush busy={busy} label="Save stations" onCancel={onClose} disabled={!dirty} />}>
      <div className="space-y-3">
        <ErrorNote error={error} />
        <p className="text-sm text-slate-600">
          Home station: <b>{nameOf(division, user.division_id)}</b> (change it with “Move to another station”). Tick every other
          station {user.name} works in{spansOffices(user.role_id) ? ', in any office' : ''}. They can switch between them in the app, also offline.
        </p>
        <StationPicker division={division} homeId={user.division_id} value={value} onChange={setValue} keep={keep} anyOffice={spansOffices(user.role_id)} />
        <p className="text-xs text-muted">{value.length} of at most {MAX_STATIONS} further stations.</p>
        {removed.length > 0 && (
          <p className="rounded-xl bg-amber-50 p-2.5 text-xs text-amber-900 ring-1 ring-amber-200">
            Removing {removed.map((id) => nameOf(division, id)).join(', ')}: their past records there stay. If they still have open
            journeys there, saving is refused until those are finished or reassigned.
          </p>
        )}
      </div>
    </Dialog>
  );
}
