// Reports > Feedback forms (official format): each feedback of the filters on its paper form (pages/ops/feedbackForms.js):
// AC (S4), Non-AC (TS-13), Vande Bharat (TS-12) or SMC (S2), worded as the office set them in Masters > Feedback forms
// (GET /clients/{id}/feedback-forms) and drawn by utils/feedbackFormPdf.js. Only the forms assigned there to the
// report's station are offered and used. A list on screen; each form downloaded on
// its own as a PDF, the PDF of the list has a page per form, the Excel file a row per form.
import { useMemo, useState } from 'react';
import { useNotify } from '../../app/Layout.jsx';
import { useResource } from '../../app/session.jsx';
import { DataState, Field, Segmented, Table, fmtDate, fmtDateTime } from '../../components/ui.jsx';
import { safeName, saveFile } from '../../utils/exporters.js';
import { feedbackFormsPdf } from '../../utils/feedbackFormPdf.js';
import { ExportButtons } from './WorkStatements.jsx';
import { FORM_NAMES, formChoices, formItems, formsListGrid, psiText, stationForms } from './feedbackForms.js';

const FORM_KEY = (divisionId) => `swachh.feedbackForm.${divisionId ?? 'all'}`;
export const savedForm = (divisionId) => {
  try {
    return localStorage.getItem(FORM_KEY(divisionId)) || 'auto';
  } catch {
    return 'auto';
  }
};

// The PDF of some feedback forms, a page each, in order.
export const formsPdf = (items, railway) => feedbackFormsPdf(items, railway);

export const fileName = (it) => safeName(`${it.form.annexure}-${it.leg_train_no ?? it.journey_train ?? ''}-${it.coach_code ?? ''}-${railway(it) ? it.official_name ?? '' : it.passenger_name ?? ''}-${String(it.time ?? '').slice(0, 10)}`);
const railway = (it) => it.railway === true;

export default function FeedbackFormsReport({ q, clientId, trainId, journeyId }) {
  const notify = useNotify();
  const [audience, setAudience] = useState('passenger');
  const [choice, setChoice] = useState(() => savedForm(q.division_id));
  const [busy, setBusy] = useState(null);
  const isRailway = audience === 'railway';
  const pickForm = (v) => {
    setChoice(v);
    try { localStorage.setItem(FORM_KEY(q.division_id), v); } catch { /* private mode: not remembered */ }
  };
  const query = { ...q, ...(trainId ? { train_id: trainId } : {}), ...(journeyId ? { journey_id: journeyId } : {}) };
  const res = useResource(isRailway ? '/reports/railway-feedback-sheets' : '/reports/feedback-sheets', query, { fresh: true });
  // The office's wording of the forms and the forms assigned to this station; where they cannot be read, the
  // railway's own wording and AC, Non-AC and Vande Bharat.
  const forms = useResource(clientId ? `/clients/${clientId}/feedback-forms` : null);
  const settings = forms.data ?? null;
  const allowed = useMemo(() => stationForms(settings, q.division_id), [settings, q.division_id]);
  const choices = useMemo(() => formChoices(allowed), [allowed]);
  const picked = choices.some((c) => c.value === choice) ? choice : 'auto';
  const items = useMemo(() => formItems(Array.isArray(res.data) ? res.data : [], picked,
    { settings, allowed }).map((it) => ({ ...it, railway: isRailway })), [res.data, picked, isRailway, settings, allowed]);
  const autoText = !allowed.length ? 'no form is assigned to this station, so none prints.'
    : allowed.includes('smc') ? 'this station is assigned to the SMC form (S2), so every feedback prints on it.'
      : allowed.length === 1 ? `only the ${FORM_NAMES[allowed[0]]} form is assigned to this station, so every feedback prints on it.`
        : `${[allowed.includes('vb') && 'Vande Bharat trains on TS-12', allowed.includes('ac') && 'AC coaches on S4',
          allowed.includes('nac') && 'other coaches on TS-13'].filter(Boolean).join(', ')}${allowed.length < 3 ? ' (the forms assigned to this station)' : ''}.`;
  const name = `swachh-safar-feedback-forms-${audience}-${q.date_from}-to-${q.date_to}`;
  const title = `FEEDBACK FORMS (${isRailway ? 'RAILWAY' : 'PASSENGER'}) — ${fmtDate(q.date_from)} to ${fmtDate(q.date_to)}`;
  async function download(it) {
    setBusy(it.id);
    try {
      notify('success', await saveFile(await formsPdf([it], isRailway), `${fileName(it)}.pdf`, 'application/pdf'));
    } catch (e) {
      notify('error', `Could not create the PDF: ${e.message ?? e}`);
    } finally {
      setBusy(null);
    }
  }
  const columns = [
    { key: 'no', label: '#' },
    { key: 'form', label: 'Form', render: (it) => it.form.annexure },
    { key: 'train', label: 'Train', render: (it) => `${it.journey_train} · ${fmtDate(it.journey_date)}` },
    { key: 'coach', label: 'Coach', render: (it) => it.coach_code ?? '—' },
    { key: 'who', label: isRailway ? 'Official' : 'Passenger', render: (it) => (isRailway ? it.official_name : it.passenger_name) ?? '—' },
    { key: 'marks', label: 'Marks', render: (it) => `${it.filled.total} / ${it.filled.max}` },
    { key: 'psi', label: 'PSI / score', render: (it) => psiText(it.filled) },
    { key: 'time', label: 'Taken', render: (it) => fmtDateTime(it.time) },
    { key: 'actions', label: '', render: (it) => (
      <button type="button" className="btn-secondary h-8 whitespace-nowrap px-3 text-xs" disabled={busy === it.id} onClick={() => download(it)}
        aria-label={`Download the form of ${(isRailway ? it.official_name : it.passenger_name) ?? it.coach_code ?? 'this feedback'}`}>
        {busy === it.id ? 'Preparing…' : 'Download'}
      </button>
    ) },
  ];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Segmented label="Feedback" value={audience} onChange={setAudience} options={[{ value: 'passenger', label: 'Passenger' }, { value: 'railway', label: 'Railway (TS / TTE)' }]} />
        <Field label="Form">
          <select className="input" value={picked} onChange={(e) => pickForm(e.target.value)} aria-label="Form">
            {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </Field>
      </div>
      <p className="mb-3 text-xs text-slate-500">
        Automatic: {autoText} The wording of each form and the stations it is assigned to are set in
        Masters &gt; Feedback forms.
      </p>
      <DataState res={{ ...res, stale: false }} isEmpty={() => !items.length} empty={!allowed.length ? 'No feedback form is assigned to this station. Assign one in Masters > Feedback forms.'
        : `No ${isRailway ? 'railway' : 'passenger'} feedback for these filters.`}>
        {() => (
          <>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-slate-600">{items.length} form{items.length === 1 ? '' : 's'}</p>
              <ExportButtons name={name} disabled={!items.length} grid={() => formsListGrid(items, isRailway, title)}
                pdf={async () => saveFile(await formsPdf(items, isRailway), `${safeName(name)}.pdf`, 'application/pdf')} />
            </div>
            <Table rowKey={(it) => it.id} rows={items.map((it, i) => ({ ...it, no: i + 1 }))} columns={columns} />
          </>
        )}
      </DataState>
    </>
  );
}

