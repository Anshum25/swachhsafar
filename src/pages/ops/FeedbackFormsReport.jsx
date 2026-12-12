// Reports > Feedback forms (official format): each feedback of the filters on its paper form (pages/ops/feedbackForms.js).
// The form is the railway's own page built in (S4 AC, TS-13 Non-AC, TS-12 Vande Bharat) with the answers ticked and
// the details written on it (utils/formStamp.js); the SMC form (S2) is drawn. A list on screen; each form downloaded on its own as a PDF,
// the PDF of the list has a page per form, the Excel file a row per form.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNotify } from '../../app/Layout.jsx';
import { useResource } from '../../app/session.jsx';
import { DataState, Dialog, Field, Segmented, Table, fmtDate, fmtDateTime } from '../../components/ui.jsx';
import { pdfBytes, safeName, saveFile } from '../../utils/exporters.js';
import { mergePdfs, renderPage, stampForms } from '../../utils/formStamp.js';
import { ExportButtons } from './WorkStatements.jsx';
import { formChoices, formGrid, formItems, formsListGrid, indexText, paperFill } from './feedbackForms.js';

const FORM_KEY = (divisionId) => `swachh.feedbackForm.${divisionId ?? 'all'}`;
export const savedForm = (divisionId) => {
  try {
    return localStorage.getItem(FORM_KEY(divisionId)) || 'auto';
  } catch {
    return 'auto';
  }
};

// The official pages (feedbackForms.js OFFICIAL_PAGES), fetched once each from the app's own files.
const pages = new Map();
function page(paper) {
  if (!pages.has(paper.id)) {
    const bytes = fetch(paper.url).then((r) => { if (!r.ok) throw new Error(`${paper.url}: HTTP ${r.status}`); return r.arrayBuffer(); }).then((b) => new Uint8Array(b));
    pages.set(paper.id, bytes.catch((e) => { pages.delete(paper.id); throw e; }));
  }
  return pages.get(paper.id);
}
const choices = formChoices();
export const pickedForm = (divisionId) => {
  const c = savedForm(divisionId);
  return choices.some((x) => x.value === c) ? c : 'auto';
};

// The PDF of some feedback forms, in order: the official page filled in, or the drawn form.
export async function formsPdf(items, railway) {
  const parts = [];
  let run = []; // official pages next to each other are filled in together
  const flush = async () => {
    if (run.length) parts.push(await stampForms(run));
    run = [];
  };
  for (const it of items) {
    if (it.form.paper) {
      run.push({ form: { bytes: await page(it.form.paper), layout: it.form.paper.layout }, fill: paperFill(it, railway) });
    } else {
      await flush();
      parts.push(await pdfBytes(formGrid(it, railway)));
    }
  }
  await flush();
  return mergePdfs(parts);
}

export const fileName = (it) => safeName(`${it.form.annexure}-${it.leg_train_no ?? it.journey_train ?? ''}-${it.coach_code ?? ''}-${railway(it) ? it.official_name ?? '' : it.passenger_name ?? ''}-${String(it.time ?? '').slice(0, 10)}`);
const railway = (it) => it.railway === true;

export default function FeedbackFormsReport({ q, trainId, journeyId }) {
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
  const items = useMemo(() => formItems(Array.isArray(res.data) ? res.data : [], choices.some((c) => c.value === choice) ? choice : 'auto')
    .map((it) => ({ ...it, railway: isRailway })), [res.data, choice, isRailway]);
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
    { key: 'psi', label: 'PSI / score', render: (it) => indexText(it.form, it.filled) },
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
          <select className="input" value={choices.some((c) => c.value === choice) ? choice : 'auto'} onChange={(e) => pickForm(e.target.value)} aria-label="Form">
            {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </Field>
      </div>
      <p className="mb-3 text-xs text-slate-500">
        Automatic: each feedback printed on the railway&apos;s own page: Vande Bharat trains on TS-12, AC coaches on S4, other
        coaches on TS-13.
      </p>
      <DataState res={{ ...res, stale: false }} isEmpty={() => !items.length} empty={`No ${isRailway ? 'railway' : 'passenger'} feedback for these filters.`}>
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

// One feedback shown on its paper form (Reports > Passenger / Railway feedback, in offices with the Feedback forms
// module): the same page the report downloads, drawn on screen, with a Download button.
export function FormPreview({ item, onClose }) {
  const notify = useNotify();
  const canvas = useRef(null);
  const [state, setState] = useState({ busy: true, error: null });
  const bytes = useMemo(() => formsPdf([item], railway(item)), [item]);
  useEffect(() => {
    let live = true;
    bytes.then((b) => renderPage(b, canvas.current, 2))
      .then(() => live && setState({ busy: false, error: null }))
      .catch((e) => live && setState({ busy: false, error: e.message ?? String(e) }));
    return () => { live = false; };
  }, [bytes]);
  async function download() {
    try {
      notify('success', await saveFile(await bytes, `${fileName(item)}.pdf`, 'application/pdf'));
    } catch (e) {
      notify('error', `Could not create the PDF: ${e.message ?? e}`);
    }
  }
  return (
    <Dialog open wide title={`${item.form.annexure} · ${item.coach_code ?? ''}`} onClose={onClose}
      footer={(
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-slate-500">Marks {item.filled.total} / {item.filled.max} · {indexText(item.form, item.filled)}</p>
          <button type="button" className="btn-secondary h-9 px-4 text-sm" disabled={state.busy || !!state.error} onClick={download}>Download PDF</button>
        </div>
      )}>
      {state.busy && <p className="py-6 text-center text-sm text-slate-500">Preparing the form…</p>}
      {state.error && <p className="py-6 text-center text-sm text-red-600">Could not show the form: {state.error}</p>}
      <canvas ref={canvas} className={`mx-auto h-auto w-full max-w-[612px] bg-white ring-1 ring-slate-200 ${state.busy || state.error ? 'hidden' : ''}`} aria-label={`${item.form.annexure} filled in`} />
    </Dialog>
  );
}
