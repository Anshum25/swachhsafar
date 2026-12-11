// Reports > Feedback forms (official format): each feedback of the filters on its paper form (pages/ops/feedbackForms.js).
// The form is its question bank's (Masters > Feedback forms, attached to the bank for AC or Non-AC coaches): the
// railway's own page with the answers ticked and the details written on it (utils/formStamp.js). A bank without one
// prints on the drawn S4 / TS-13 / TS-12 form as before. A list on screen; each form downloaded on its own as a PDF,
// the PDF of the list has a page per form, the Excel file a row per form.
import { useCallback, useMemo, useRef, useState } from 'react';
import { useNotify } from '../../app/Layout.jsx';
import { useResource, useSession } from '../../app/session.jsx';
import { DataState, Field, Segmented, Table, fmtDate, fmtDateTime } from '../../components/ui.jsx';
import { pdfBytes, safeName, saveFile } from '../../utils/exporters.js';
import { base64ToBytes, mergePdfs, stampForms } from '../../utils/formStamp.js';
import { ExportButtons } from './WorkStatements.jsx';
import { formChoices, formGrid, formItems, formsListGrid, indexText, paperFill } from './feedbackForms.js';

const FORM_KEY = (divisionId) => `swachh.feedbackForm.${divisionId ?? 'all'}`;
const savedForm = (divisionId) => {
  try {
    return localStorage.getItem(FORM_KEY(divisionId)) || 'auto';
  } catch {
    return 'auto';
  }
};

// The official pages, fetched once each: a stored form's from the server (GET /feedback/forms/{id}/page), a built-in
// one (feedbackForms.js OFFICIAL_PAGES) from the app's own files.
function usePages() {
  const { api } = useSession();
  const cache = useRef(new Map());
  return useCallback((paper) => {
    if (!cache.current.has(paper.id)) {
      const bytes = paper.url
        ? fetch(paper.url).then((r) => { if (!r.ok) throw new Error(`${paper.url}: HTTP ${r.status}`); return r.arrayBuffer(); }).then((b) => new Uint8Array(b))
        : api.get(`/feedback/forms/${paper.id}/page`).then((r) => base64ToBytes(r.pdf));
      cache.current.set(paper.id, bytes.catch((e) => { cache.current.delete(paper.id); throw e; }));
    }
    return cache.current.get(paper.id);
  }, [api]);
}

// The PDF of some feedback forms, in order: the official page filled in, or the drawn form.
async function formsPdf(items, railway, page) {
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

const fileName = (it) => safeName(`${it.form.annexure}-${it.journey_train ?? ''}-${it.coach_code ?? ''}-${railway(it) ? it.official_name ?? '' : it.passenger_name ?? ''}-${String(it.time ?? '').slice(0, 10)}`);
const railway = (it) => it.railway === true;

export default function FeedbackFormsReport({ q, trainId, journeyId }) {
  const notify = useNotify();
  const page = usePages();
  const [audience, setAudience] = useState('passenger');
  const [choice, setChoice] = useState(() => savedForm(q.division_id));
  const [busy, setBusy] = useState(null);
  const isRailway = audience === 'railway';
  const forms = useResource('/feedback/forms');
  const stored = useMemo(() => Object.fromEntries((forms.data ?? []).map((f) => [f.id, f])), [forms.data]);
  const choices = formChoices(forms.data ?? []);
  const pickForm = (v) => {
    setChoice(v);
    try { localStorage.setItem(FORM_KEY(q.division_id), v); } catch { /* private mode: not remembered */ }
  };
  const query = { ...q, ...(trainId ? { train_id: trainId } : {}), ...(journeyId ? { journey_id: journeyId } : {}) };
  const res = useResource(isRailway ? '/reports/railway-feedback-sheets' : '/reports/feedback-sheets', query, { fresh: true });
  const items = useMemo(() => formItems(Array.isArray(res.data) ? res.data : [], choices.some((c) => c.value === choice) ? choice : 'auto', stored)
    .map((it) => ({ ...it, railway: isRailway })), [res.data, choice, stored, isRailway]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = `swachh-safar-feedback-forms-${audience}-${q.date_from}-to-${q.date_to}`;
  const title = `FEEDBACK FORMS (${isRailway ? 'RAILWAY' : 'PASSENGER'}) — ${fmtDate(q.date_from)} to ${fmtDate(q.date_to)}`;
  async function download(it) {
    setBusy(it.id);
    try {
      notify('success', await saveFile(await formsPdf([it], isRailway, page), `${fileName(it)}.pdf`, 'application/pdf'));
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
        coaches on TS-13. A question bank given a form of its own (Masters &gt; Feedback forms) prints on that one instead.
      </p>
      <DataState res={{ ...res, stale: false }} isEmpty={() => !items.length} empty={`No ${isRailway ? 'railway' : 'passenger'} feedback for these filters.`}>
        {() => (
          <>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-slate-600">{items.length} form{items.length === 1 ? '' : 's'}</p>
              <ExportButtons name={name} disabled={!items.length} grid={() => formsListGrid(items, isRailway, title)}
                pdf={async () => saveFile(await formsPdf(items, isRailway, page), `${safeName(name)}.pdf`, 'application/pdf')} />
            </div>
            <Table rowKey={(it) => it.id} rows={items.map((it, i) => ({ ...it, no: i + 1 }))} columns={columns} />
          </>
        )}
      </DataState>
    </>
  );
}
