// Report header: free text printed at the top of every downloaded report (PDF and Excel) of this division,
// above the report's own title. Stored as `report_header` in the division policy (GET/PUT
// /divisions/{id}/policy), but with a right of its own: report_header.manage (Role rights > Master data).
import { useEffect, useState } from 'react';
import { useResource, useSession } from '../../../app/session.jsx';
import { DataState, ErrorNote, Field, Panel, SubmitBar } from '../../../components/ui.jsx';
import { policyPayload } from '../../../utils/masterValidation.js';
import { OfflineWriteNote, useMasterAccess, useSave } from './common.jsx';

const MAX = 1000;

function HeaderForm({ policy, divisionId, onSaved, onCancel }) {
  const { api } = useSession();
  const [text, setText] = useState(policy.report_header ?? '');
  const save = useSave(onSaved);
  const changed = text.trim() !== (policy.report_header ?? '');
  const submit = (e) => {
    e.preventDefault();
    if (changed && text.length <= MAX) {
      save.run(() => api.put(`/divisions/${divisionId}/policy`, policyPayload({ ...policy, report_header: text })), 'Report header saved.');
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <ErrorNote error={save.error} />
      <Field label="Header text" hint={`One line per row of the header · ${text.length}/${MAX}`} error={text.length > MAX ? `At most ${MAX} characters.` : undefined}>
        <textarea className="input min-h-[8rem]" value={text} onChange={(e) => setText(e.target.value)}
          placeholder={'e.g.\nABC Facility Services Pvt. Ltd.\nOBHS Contract No. 123/2026 · Mumbai Division'} />
      </Field>
      <SubmitBar label={save.busy ? 'Saving…' : changed ? 'Save header' : 'No changes'} disabled={!changed || save.busy || text.length > MAX} onCancel={onCancel} />
    </form>
  );
}

export default function ReportHeader({ divisionId, divisionName }) {
  const access = useMasterAccess('reportHeader', divisionId);
  const res = useResource(divisionId ? `/divisions/${divisionId}/policy` : null);
  const [editing, setEditing] = useState(false);
  useEffect(() => setEditing(false), [divisionId]);
  return (
    <Panel title={`Report header${divisionName ? ` · ${divisionName}` : ''}`}
      actions={access.canEdit && !editing && res.data && <button type="button" className="btn-secondary" onClick={() => setEditing(true)}>Edit header</button>}>
      <OfflineWriteNote access={access} />
      <p className="mb-3 text-sm text-slate-600">Printed at the top of every PDF and Excel report downloaded for this division, above the report title.</p>
      <DataState res={res} isEmpty={() => false}>
        {(policy) => (editing && access.canEdit
          ? <HeaderForm key={divisionId} policy={policy} divisionId={divisionId} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); res.reload(); }} />
          : policy.report_header
            ? <pre className="whitespace-pre-wrap rounded-2xl bg-slate-50 p-3 text-center font-sans text-sm font-semibold ring-1 ring-slate-200" data-testid="report-header">{policy.report_header}</pre>
            : <p className="text-sm text-slate-500">No header set — reports start with their title.</p>)}
      </DataState>
    </Panel>
  );
}
