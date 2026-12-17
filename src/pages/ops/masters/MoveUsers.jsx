// Users > tick several > Move: puts them all in the same stations of one client (office), replacing the stations
// they have now (POST /users/move). All are moved or none; the server names those it cannot move.
import { useState } from 'react';
import { ROLE_NAMES, useSession } from '../../../app/session.jsx';
import { useNotify } from '../../../app/Layout.jsx';
import { Dialog, ErrorNote, Field, Select, SubmitBar } from '../../../components/ui.jsx';
import { StationPicker } from './UserStations.jsx';

export const usersText = (n) => `${n} user${n === 1 ? '' : 's'}`;

// "44 Janitor, 1 Admin": the roles among the chosen users, most first.
export function rolesText(users) {
  const count = new Map();
  users.forEach((u) => count.set(u.role_id, (count.get(u.role_id) ?? 0) + 1));
  return [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([role, n]) => `${n} ${ROLE_NAMES[role]}`).join(', ');
}

// The chosen users ({ [id]: user }) after ticking or unticking `rows`.
export function withRows(chosen, rows, on) {
  const next = { ...chosen };
  rows.forEach((u) => { if (on) next[u.id] = u; else delete next[u.id]; });
  return next;
}

// `users`: the chosen ones; `onLeaveOut(ids)` unticks some of them without closing the dialog.
export default function MoveUsersDialog({ users, division, onClose, onLeaveOut, onMoved }) {
  const { api, canIn } = useSession();
  const notify = useNotify();
  const targets = division.divisions.filter((d) => d.is_active !== false && canIn('users.manage', d.id));
  const offices = division.clients.filter((c) => targets.some((d) => d.client_id === c.id));
  const [clientId, setClientId] = useState(offices.some((c) => c.id === division.clientId) ? division.clientId : offices[0]?.id ?? '');
  const [stations, setStations] = useState([]);
  const [homeChoice, setHome] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const shown = targets.filter((d) => !offices.length || d.client_id === clientId);
  const home = stations.includes(homeChoice) ? homeChoice : stations[0] ?? '';
  const nameOf = (id) => shown.find((d) => String(d.id) === id)?.name ?? '';
  const elsewhere = users.filter((u) => String(u.division_id) !== String(division.divisionId)).length;
  const problems = error?.code === 'users_not_moved' ? error.detail?.details?.problems ?? [] : [];
  const onlyOpenWork = problems.length > 0 && problems.every((x) => x.code === 'open_work');
  const change = (set) => (v) => { set(v); setError(null); };

  async function move(allowOpenWork) {
    if (busy || !home || !users.length) return;
    setBusy(true);
    setError(null);
    try {
      const { moved } = await api.post('/users/move', {
        user_ids: users.map((u) => u.id), home_division_id: home, division_ids: stations, allow_open_work: allowOpenWork,
      });
      notify('success', moved ? `${usersText(moved)} moved to ${stations.length > 1 ? `${nameOf(home)} and ${stations.length - 1} more` : nameOf(home)}.`
        : 'They were already there. Nothing changed.');
      onMoved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open wide title={`Move ${usersText(users.length)}`} onClose={busy ? () => {} : onClose}
      onSubmit={(e) => { e.preventDefault(); move(false); }}
      footer={<SubmitBar flush busy={busy} disabled={!home || !users.length || problems.length > 0} label={`Move ${usersText(users.length)}`} onCancel={onClose} />}>
      <div className="space-y-4" data-testid="move-users">
        {problems.length > 0 ? (
          <div className="space-y-2 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200" role="alert">
            <p className="font-semibold">Nobody has been moved yet. {usersText(problems.length)} cannot be moved as they are:</p>
            <ul className="max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5">
              {problems.map((x) => <li key={x.user_id}><b>{x.name}</b>: {x.message}</li>)}
            </ul>
            {onlyOpenWork && <p>If you move them anyway, they can no longer open those journeys.</p>}
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" className="btn-secondary" disabled={busy}
                onClick={() => { onLeaveOut(problems.map((x) => x.user_id)); setError(null); }}>Leave them out</button>
              {onlyOpenWork && <button type="button" className="btn-secondary" disabled={busy} onClick={() => move(true)}>Move them anyway</button>}
            </div>
          </div>
        ) : <ErrorNote error={error} />}
        <p className="text-sm text-slate-700">
          {users.length ? rolesText(users) : 'No users are left to move.'}
          {elsewhere > 0 && <>. For {elsewhere} of them the home station is another one, not {division.current?.name}</>}
        </p>
        {offices.length > 1 && (
          <Field label="Client (office)">
            <Select value={clientId} onChange={change((v) => { setClientId(v); setStations([]); })} options={offices.map((c) => ({ value: c.id, label: c.name }))} />
          </Field>
        )}
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-slate-700">Stations: tick one or more</p>
          <StationPicker division={{ ...division, divisions: shown }} homeId={null} value={stations} onChange={change(setStations)} />
        </div>
        {stations.length > 1 && (
          <Field label="Home station" hint="Where they are managed from">
            <Select value={home} onChange={change(setHome)} options={stations.map((id) => ({ value: id, label: nameOf(id) }))} />
          </Field>
        )}
        <p className="text-xs text-muted">
          This replaces the client and all stations they have now. Their role, sign-in, face and fingerprints stay, and past records stay at
          the station where they were made.
        </p>
      </div>
    </Dialog>
  );
}
