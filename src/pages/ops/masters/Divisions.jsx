// Divisions: an office's stations. Backend: GET/POST /divisions, PATCH /divisions/{id}.
// Used twice: Master data -> Divisions lists every office's, and an office's own page (Clients & Credits ->
// Manage) lists only its own, with new ones created inside that office.
//
// Every division is a station: there is no headquarters type to pick (new ones are created as stations).
// Only the Super Admin deactivates or reactivates one (services/org.update_division). An inactive station
// keeps its records but gets no new journeys, users or trains.
import { useState } from 'react';
import { useResource, useSession } from '../../../app/session.jsx';
import { Badge, DataState, Dialog, ErrorNote, Field, Panel, Select, SubmitBar, Table } from '../../../components/ui.jsx';
import { PlusIcon } from '../../../components/Icons.jsx';
import { useActiveToggle, useSave } from './common.jsx';

const SUPER_ADMIN = 1;

// `clientId`: show and create only this office's divisions. `onChanged`: told after any change, so a page
// holding its own copy of the list can reload it.
export default function Divisions({ clientId = null, onChanged }) {
  const { api, can, me } = useSession();
  const res = useResource('/divisions');
  // Every division belongs to a client (office): whose wallet its journeys spend and whose module
  // subscription its users see. Only a Super Admin creates divisions, and they can read every client.
  const manage = can('divisions.manage');
  const clients = useResource(manage && !clientId ? '/clients' : null);
  const [creating, setCreating] = useState(false);
  const blank = { code: '', name: '', client_id: clientId ?? '' };
  const [f, setF] = useState(blank);
  const changed = () => { res.reload(); onChanged?.(); };
  const save = useSave(() => { setCreating(false); setF(blank); changed(); });
  const superAdmin = me?.user?.role_id === SUPER_ADMIN;
  const toggle = useActiveToggle({ path: '/divisions', what: 'station', onDone: changed });
  const officeName = (id) => {
    const c = (clients.data ?? []).find((x) => x.id === id);
    return c ? `${c.office_id} — ${c.name}` : '';
  };
  const what = 'station';
  // The full list (Master data -> Divisions) can be narrowed to one office; an office's own page is already.
  const [office, setOffice] = useState('');
  const only = clientId || office;
  const shownRows = (rows) => (only ? rows.filter((d) => d.client_id === only) : rows);

  return (
    <Panel title={clientId ? 'Stations' : 'Divisions'}
      actions={manage && <button type="button" className="btn-secondary" onClick={() => { setF({ ...blank, client_id: clientId ?? office }); setCreating(true); }}><PlusIcon /> Add {what}</button>}>
      {!clientId && (clients.data?.length ?? 0) > 1 && (
        <div className="mb-3 max-w-xs">
          <Select value={office} onChange={setOffice} aria-label="Office"
            options={[{ value: '', label: 'All offices' }, ...clients.data.map((c) => ({ value: c.id, label: `${c.office_id} — ${c.name}` }))]} />
        </div>
      )}
      <DataState res={res} isEmpty={(rows) => !shownRows(rows).length}
        empty={clientId ? 'This office has no stations yet. Add one to give its users somewhere to work.'
          : office ? 'This office has no stations yet.' : 'No stations.'}>
        {(rows) => (
          <Table rows={shownRows(rows)} columns={[
            { key: 'code', label: 'Code', render: (d) => <span className="font-semibold">{d.code}</span> },
            { key: 'name', label: 'Name' },
            ...(!clientId && clients.data?.length ? [{ key: 'client_id', label: 'Office', render: (d) => officeName(d.client_id) }] : []),
            { key: 'is_active', label: 'Status', render: (d) => <Badge tone={d.is_active ? 'green' : 'slate'}>{d.is_active ? 'Active' : 'Inactive'}</Badge> },
            ...(superAdmin ? [{ key: 'actions', label: '', render: (d) => (
              <button type="button" className="btn-secondary h-9 px-3 text-xs" onClick={() => toggle.ask(d)}>
                {d.is_active ? 'Deactivate' : 'Activate'}
              </button>
            ) }] : []),
          ]} />
        )}
      </DataState>
      {toggle.dialog}
      <Dialog open={creating} title={`Add ${what}`} onClose={() => setCreating(false)}>
        <form onSubmit={(e) => { e.preventDefault(); save.run(() => api.post('/divisions', { code: f.code.toUpperCase(), name: f.name, client_id: f.client_id }), 'Station created.'); }} className="space-y-3">
          <ErrorNote error={save.error} />
          <Field label="Code" hint="Uppercase letters, digits, underscore"><input className="input" required pattern="[A-Za-z0-9_]{2,16}" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
          <Field label="Name"><input className="input" required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          {!clientId && (
            <Field label="Client (office)" hint="Whose modules and credits this station uses">
              <Select value={f.client_id} onChange={(v) => setF({ ...f, client_id: v })} placeholder="Select an office"
                options={(clients.data ?? []).map((c) => ({ value: c.id, label: `${c.office_id} — ${c.name}` }))} />
            </Field>
          )}
          <SubmitBar busy={save.busy} disabled={!f.client_id} label="Create" onCancel={() => setCreating(false)} />
        </form>
      </Dialog>
    </Panel>
  );
}
