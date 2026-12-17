// Role rights > Reports > Choose reports: tick the reports a role (or every role) gets in an office or a station and
// save them in one go (PUT /permissions/grants/bulk), instead of one right at a time in the table.
import { useState } from 'react';
import { useSession } from '../../../app/session.jsx';
import { REPORTS } from '../../../app/reportRights.js';
import { Dialog, ErrorNote, Segmented, SubmitBar } from '../../../components/ui.jsx';
import { useSave } from './common.jsx';
import { heldAt, reportChanges } from './roleRights.js';

// `scope`: 'office' | 'division', `place`: its name; `target`: { client_id } or { division_id } as the server takes it.
export default function ChooseReports({ roles, roleId, grants, scope, place, target, onClose, onSaved }) {
  const { api } = useSession();
  const [ticked, setTicked] = useState(() => new Set(REPORTS.map((r) => r.right).filter((code) => heldAt(code, roleId, grants, scope))));
  const [everyRole, setEveryRole] = useState(false);
  const save = useSave(() => { onSaved(); onClose(); });
  const role = roles.find((r) => r.id === roleId);
  const roleIds = everyRole ? roles.map((r) => r.id) : [roleId];
  const changes = reportChanges({ ticked, roleIds, grants, scope, openPage: !everyRole });
  const pageOff = !heldAt('reports.read', roleId, grants, scope);
  const flip = (code) => setTicked((old) => {
    const next = new Set(old);
    if (!next.delete(code)) next.add(code);
    return next;
  });
  function submit(e) {
    e.preventDefault();
    if (save.busy || !changes.length) return;
    save.run(() => api.put('/permissions/grants/bulk', { ...target, changes }), `Reports updated for ${place}.`);
  }
  return (
    <Dialog open wide title={`Reports for ${place}`} onClose={onClose} onSubmit={submit}
      footer={<SubmitBar flush busy={save.busy} disabled={!changes.length} label={changes.length ? 'Save' : 'No changes'} onCancel={onClose} />}>
      <div className="space-y-4" data-testid="choose-reports">
        <ErrorNote error={save.error} />
        <Segmented label="Give these reports to" value={everyRole} onChange={setEveryRole}
          options={[{ value: false, label: `${role?.name ?? 'This role'} only` }, { value: true, label: 'Every role' }]} />
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="font-semibold text-ink">{ticked.size} of {REPORTS.length} reports</span>
          <span className="flex gap-4">
            <button type="button" className="btn-link text-sm" onClick={() => setTicked(new Set(REPORTS.map((r) => r.right)))}>Tick all</button>
            <button type="button" className="btn-link text-sm" onClick={() => setTicked(new Set())}>Untick all</button>
          </span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {REPORTS.map((r) => (
            <label key={r.right} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-sm ring-1 ${ticked.has(r.right) ? 'bg-brand-50 font-semibold text-ink ring-brand-200' : 'text-slate-600 ring-slate-200'}`}>
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={ticked.has(r.right)} onChange={() => flip(r.right)} />
              {r.label}
            </label>
          ))}
        </div>
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
          {everyRole
            ? <li>Roles that cannot open the Reports page (“See reports” is off) still cannot.</li>
            : pageOff && ticked.size > 0 && <li>{role?.name} cannot open the Reports page here now. Saving switches it on.</li>}
          {ticked.has('reports.journey_full') && <li>The Full journey report contains attendance, inspections, feedback and PSI, also when those reports are not ticked.</li>}
          {scope === 'office' && <li>A station with its own choice keeps it.</li>}
        </ul>
      </div>
    </Dialog>
  );
}
