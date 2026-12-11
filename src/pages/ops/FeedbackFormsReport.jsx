// Reports > Feedback forms (official format): each feedback of the filters on the railway's paper form
// (pages/ops/feedbackForms.js). A list on screen, each form opened on its own; the PDF has a page per form, the Excel
// file a row per form.
import { useMemo, useState } from 'react';
import { useResource } from '../../app/session.jsx';
import { DataState, Dialog, Field, Segmented, Table, fmtDate, fmtDateTime } from '../../components/ui.jsx';
import { ExportButtons, GridTable } from './WorkStatements.jsx';
import { FORM_CHOICES, formGrid, formItems, formsListGrid, indexText } from './feedbackForms.js';

const FORM_KEY = (divisionId) => `swachh.feedbackForm.${divisionId ?? 'all'}`;
const savedForm = (divisionId) => {
  try {
    const v = localStorage.getItem(FORM_KEY(divisionId));
    return FORM_CHOICES.some((c) => c.value === v) ? v : 'auto';
  } catch {
    return 'auto';
  }
};

function FormDialog({ item, railway, onClose }) {
  const grid = formGrid(item, railway);
  return (
    <Dialog open wide title={`${item.form.annexure} · ${item.coach_code ?? ''}`} onClose={onClose}>
      <div className="space-y-2 text-sm">
        <p className="whitespace-pre-line text-center font-semibold text-ink">{grid.title}</p>
        <p className="text-center text-xs text-slate-600">{grid.subtitle}</p>
        <GridTable grid={grid} />
      </div>
    </Dialog>
  );
}

export default function FeedbackFormsReport({ q, trainId, journeyId }) {
  const [audience, setAudience] = useState('passenger');
  const [choice, setChoice] = useState(() => savedForm(q.division_id));
  const [open, setOpen] = useState(null);
  const railway = audience === 'railway';
  const pickForm = (v) => {
    setChoice(v);
    try { localStorage.setItem(FORM_KEY(q.division_id), v); } catch { /* private mode: not remembered */ }
  };
  const query = { ...q, ...(trainId ? { train_id: trainId } : {}), ...(journeyId ? { journey_id: journeyId } : {}) };
  const res = useResource(railway ? '/reports/railway-feedback-sheets' : '/reports/feedback-sheets', query, { fresh: true });
  const items = useMemo(() => formItems(Array.isArray(res.data) ? res.data : [], choice), [res.data, choice]);
  const name = `swachh-safar-feedback-forms-${audience}-${q.date_from}-to-${q.date_to}`;
  const title = `FEEDBACK FORMS (${railway ? 'RAILWAY' : 'PASSENGER'}) — ${fmtDate(q.date_from)} to ${fmtDate(q.date_to)}`;
  const columns = [
    { key: 'no', label: '#' },
    { key: 'form', label: 'Form', render: (it) => it.form.annexure },
    { key: 'train', label: 'Train', render: (it) => `${it.journey_train} · ${fmtDate(it.journey_date)}` },
    { key: 'coach', label: 'Coach', render: (it) => it.coach_code ?? '—' },
    { key: 'who', label: railway ? 'Official' : 'Passenger', render: (it) => (railway ? it.official_name : it.passenger_name) ?? '—' },
    { key: 'marks', label: 'Marks', render: (it) => `${it.filled.total} / ${it.filled.max}` },
    { key: 'psi', label: 'PSI / score', render: (it) => indexText(it.form, it.filled) },
    { key: 'time', label: 'Taken', render: (it) => fmtDateTime(it.time) },
    { key: 'view', label: '', render: (it) => <button type="button" className="btn-link text-xs" onClick={() => setOpen(it)}>View form</button> },
  ];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Segmented label="Feedback" value={audience} onChange={setAudience} options={[{ value: 'passenger', label: 'Passenger' }, { value: 'railway', label: 'Railway (TS / TTE)' }]} />
        <Field label="Form">
          <select className="input" value={choice} onChange={(e) => pickForm(e.target.value)} aria-label="Form">
            {FORM_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </Field>
      </div>
      <p className="mb-3 text-xs text-slate-500">
        Automatic: Vande Bharat trains on TS-12, AC coaches on S4, other coaches on TS-13. The questions answered are
        printed as asked, each answer ticked in the form&apos;s column that means the same.
      </p>
      <DataState res={{ ...res, stale: false }} isEmpty={() => !items.length} empty={`No ${railway ? 'railway' : 'passenger'} feedback for these filters.`}>
        {() => (
          <>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-slate-600">{items.length} form{items.length === 1 ? '' : 's'}</p>
              <ExportButtons name={name} disabled={!items.length}
                grid={(kind) => (kind === 'pdf' ? items.map((it) => formGrid(it, railway)) : formsListGrid(items, railway, title))} />
            </div>
            <Table rowKey={(it) => it.id} rows={items.map((it, i) => ({ ...it, no: i + 1 }))} columns={columns} />
          </>
        )}
      </DataState>
      {open && <FormDialog item={open} railway={railway} onClose={() => setOpen(null)} />}
    </>
  );
}
