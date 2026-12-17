// Masters > Feedback forms: the office's four paper feedback forms -- AC (ANNEXURE-S4), Non-AC (TS-13), Vande Bharat
// (TS-12) and SMC (S2) -- and where each is used: AC, Non-AC and SMC in the stations ticked, Vande Bharat on the
// trains ticked (those with their own question bank). Reports > Feedback forms offers a station only its forms. Only the words above and below the
// table are set here (GET / PUT /clients/{id}/feedback-forms); the table is always the question bank's (feedbackForms.js).
// A field left as the railway's wording is saved empty, so it follows the app's copy of the railway's form.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useResource, useSession } from '../../../app/session.jsx';
import { useNetworkStatus } from '../../../hooks/useNetworkStatus.js';
import { canManageMaster } from '../../../services/authorization.js';
import { DataState, ErrorNote, Field, Panel, Segmented } from '../../../components/ui.jsx';
import { feedbackFormsPdf } from '../../../utils/feedbackFormPdf.js';
import { renderPage } from '../../../utils/formStamp.js';
import { ASSIGN_FIELDS, DETAIL_FIELDS, FORM_KEYS, FORM_NAMES, FORM_TEXT, assignedStations, sampleItem, templateOf, vbTrains } from '../feedbackForms.js';
import { useSave } from './common.jsx';

const TEXT = [
  { f: 'annexure', label: 'Annexure (top right)', max: 60 },
  { f: 'title', label: 'Title', max: 400, rows: 2, hint: 'One line per row.' },
  { f: 'subtitle', label: 'Line under the title', max: 400, rows: 2, hint: 'e.g. the contract reference. Optional.' },
  { f: 'intro', label: 'Letter above the table', max: 4000, rows: 7, hint: 'A blank line between paragraphs. {rows}: the number of questions in the table.' },
  { f: 'table_heading', label: 'Heading over the table', max: 200 },
  { f: 'items_heading', label: 'Heading of the questions column', max: 100 },
  { f: 'office_label', label: 'Office-use cell (under the table)', max: 100 },
  { f: 'scores_label', label: 'Scores row', max: 100, hint: 'Printed blank: filled by hand by the railway.' },
  { f: 'psi_label', label: 'PSI row', max: 100, hint: 'Printed blank: filled by hand by the railway.' },
];
const BELOW = [
  { f: 'psi_heading', label: 'PSI heading', max: 200 },
  { f: 'psi_note', label: 'PSI lines', max: 1000, rows: 3, hint: '{max}: the maximum marks; {marks}: each answer with its marks ("Excellent-3, Very Good-2.5, …"), from the question bank.' },
];
const FOOT = [
  { f: 'signature', label: 'Signatures', max: 600, rows: 4, hint: 'Two lines print side by side; more print one under another on the right.' },
  { f: 'footer', label: 'Footer', max: 600, rows: 2, hint: 'Optional, at the foot of the page.' },
];
const ALL_TEXT = [...TEXT, ...BELOW, ...FOOT];
const LOGO_MAX = 400_000;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// What is saved for one form: null wherever it is the railway's wording.
function stored(key, draft) {
  const base = FORM_TEXT[key];
  const out = { logo: draft.logo || null, details: same(draft.details, base.details) ? null : draft.details };
  for (const { f } of ALL_TEXT) out[f] = draft[f] === base[f] ? null : draft[f];
  return out;
}

// Where each form is used, as saved: { ac_division_ids: [...] | null, ..., vb_train_ids: [...] | null }.
const assignOf = (settings) => ({
  ...Object.fromEntries(Object.entries(ASSIGN_FIELDS).map(([k, f]) => [f, assignedStations(settings, k)])),
  vb_train_ids: vbTrains(settings),
});

const draftOf = (settings, key) => {
  const t = templateOf(settings, key);
  return { ...t, details: t.details.map((d) => ({ ...d })) };
};

// A picture shrunk to at most 600 x 200 and written as a PNG data URL (the server takes PNG or JPEG).
function readLogo(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 600 / img.width, 200 / img.height);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * k));
      c.height = Math.max(1, Math.round(img.height * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let data = c.toDataURL('image/png');
      if (data.length > LOGO_MAX) data = c.toDataURL('image/jpeg', 0.85);
      if (data.length > LOGO_MAX) reject(new Error('The picture is too large even when shrunk. Use a smaller logo.'));
      else resolve(data);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a picture.')); };
    img.src = url;
  });
}

function TextField({ spec, value, onChange, disabled }) {
  const { f, label, max, rows, hint } = spec;
  const err = value.length > max ? `At most ${max} characters.` : undefined;
  return (
    <Field label={label} hint={hint} error={err}>
      {rows
        ? <textarea className="input" rows={rows} value={value} disabled={disabled} onChange={(e) => onChange(f, e.target.value)} />
        : <input className="input" value={value} disabled={disabled} onChange={(e) => onChange(f, e.target.value)} />}
    </Field>
  );
}

function Details({ details, onChange, disabled }) {
  const set = (i, patch) => onChange(details.map((d, n) => (n === i ? { ...d, ...patch } : d)));
  const move = (i, by) => {
    const next = [...details];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 text-[13px] font-medium text-slate-600">Details below the table (written on dotted lines)</legend>
      {details.map((d, i) => (
        <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2">
          <input className="input" aria-label={`Detail ${i + 1} label`} value={d.label} maxLength={80} disabled={disabled}
            onChange={(e) => set(i, { label: e.target.value })} />
          <select className="input" aria-label={`Detail ${i + 1} filled with`} value={d.field} disabled={disabled}
            onChange={(e) => set(i, { field: e.target.value })}>
            {DETAIL_FIELDS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <span className="flex gap-1">
            <button type="button" className="btn-secondary h-10 px-2 text-xs" disabled={disabled || i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</button>
            <button type="button" className="btn-secondary h-10 px-2 text-xs" disabled={disabled || i === details.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</button>
            <button type="button" className="btn-secondary h-10 px-2 text-xs" disabled={disabled} onClick={() => onChange(details.filter((_, n) => n !== i))} aria-label="Remove">✕</button>
          </span>
        </div>
      ))}
      {!details.some((d) => !d.label.trim()) || <p className="text-xs font-medium text-red-600">Every detail needs a label.</p>}
      <button type="button" className="btn-secondary h-9 px-3 text-xs" disabled={disabled || details.length >= 12}
        onClick={() => onChange([...details, { label: 'Remarks', field: 'blank' }])}>Add a detail</button>
    </fieldset>
  );
}

// The stations a form is assigned to: every station (null, ones added later too; for AC and Non-AC every station
// not on the SMC form) or those ticked. `smcIds`: the SMC form's stations (null: every one).
function Stations({ formKey, ids, smcIds, stations, onChange, disabled }) {
  const all = ids === null;
  const onSmc = (id) => formKey !== 'smc' && (smcIds === null || smcIds.includes(id));
  const ticked = (id) => (all ? !onSmc(id) : ids.includes(id));
  return (
    <fieldset className="rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
      <legend className="sr-only">Stations assigned to the {FORM_NAMES[formKey]} form</legend>
      <p className="mb-1 text-sm font-bold text-ink">Assigned to</p>
      <label className="flex items-center gap-2 py-1 text-sm font-medium">
        <input type="checkbox" disabled={disabled} checked={all}
          onChange={(e) => onChange(e.target.checked ? null : stations.filter((d) => ticked(d.id)).map((d) => d.id))} />
        {formKey === 'smc' ? 'Every station of the office (and ones added later)' : 'Every station not on the SMC form (and ones added later)'}
      </label>
      {stations.length ? (
        <div className="grid gap-x-4 sm:grid-cols-2">
          {stations.map((d) => (
            <label key={d.id} className="flex items-center gap-2 py-1 text-sm">
              <input type="checkbox" disabled={disabled || all} checked={ticked(d.id)}
                onChange={(e) => onChange(e.target.checked ? [...ids, d.id] : ids.filter((x) => x !== d.id))} />
              {d.name}{d.code ? ` (${d.code})` : ''}
            </label>
          ))}
        </div>
      ) : <p className="text-sm text-slate-500">This office has no stations.</p>}
      {!all && !ids.length && <p className="mt-1 text-xs text-slate-500">No station: this form is not used.</p>}
    </fieldset>
  );
}

// The trains the Vande Bharat form is given: those with their own question bank (Train Master), ticked; or none
// (null), and then any train named Vande Bharat.
function Trains({ ids, trains, stations, onChange, disabled }) {
  const byName = ids === null;
  const stationName = (id) => stations.find((d) => d.id === id)?.name;
  return (
    <fieldset className="rounded-xl bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
      <legend className="sr-only">Trains given the Vande Bharat form</legend>
      <p className="mb-1 text-sm font-bold text-ink">Assigned to trains</p>
      <p className="mb-1 text-xs text-slate-500">
        The trains with their own question bank (Train Master &gt; train &gt; Question bank). Their feedback prints on this form,
        and Reports offers it in their stations.
      </p>
      <label className="flex items-center gap-2 py-1 text-sm font-medium">
        <input type="checkbox" disabled={disabled} checked={byName} onChange={(e) => onChange(e.target.checked ? null : [])} />
        By the train name instead (any train named Vande Bharat, outside the SMC stations)
      </label>
      {trains.length ? (
        <div className="grid gap-x-4 sm:grid-cols-2">
          {trains.map((t) => (
            <label key={t.id} className="flex items-center gap-2 py-1 text-sm">
              <input type="checkbox" disabled={disabled || byName} checked={!byName && ids.includes(t.id)}
                onChange={(e) => onChange(e.target.checked ? [...ids, t.id] : ids.filter((x) => x !== t.id))} />
              <span>
                {t.train_no}{t.name ? ` ${t.name}` : ''}
                <span className="text-xs text-slate-500">
                  {stationName(t.division_id) ? ` · ${stationName(t.division_id)}` : ''}{t.own_bank ? '' : ' · no own bank now'}
                </span>
              </span>
            </label>
          ))}
        </div>
      ) : <p className="text-sm text-slate-500">No train of this office has its own question bank yet.</p>}
      {!byName && !ids.length && <p className="mt-1 text-xs text-slate-500">No train: this form is not used.</p>}
    </fieldset>
  );
}

// The form as it prints, with a made-up feedback (five questions, Excellent 3 … Poor 0).
function Preview({ formKey, draft }) {
  const canvas = useRef(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      try {
        const bytes = await feedbackFormsPdf([sampleItem(formKey, { [formKey]: stored(formKey, draft) })], false);
        if (live && canvas.current) await renderPage(bytes, canvas.current, 1.2);
        if (live) setError(null);
      } catch (e) {
        if (live) setError(e.message ?? String(e));
      }
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [formKey, draft]);
  return (
    <div>
      <p className="mb-2 text-xs text-slate-500">Preview with a sample feedback. The table comes from the question bank of each train.</p>
      {error && <p className="mb-2 text-xs text-red-600" role="alert">Could not draw the preview: {error}</p>}
      <canvas ref={canvas} className="w-full rounded-lg bg-white shadow ring-1 ring-slate-200" data-testid="form-preview" />
    </div>
  );
}

function Editor({ settings, clientId, stations, canEdit, onSaved }) {
  const { api } = useSession();
  const [key, setKey] = useState('ac');
  const [drafts, setDrafts] = useState(() => Object.fromEntries(FORM_KEYS.map((k) => [k, draftOf(settings, k)])));
  const [assign, setAssign] = useState(() => assignOf(settings));
  const [logoError, setLogoError] = useState(null);
  const save = useSave(onSaved);
  const draft = drafts[key];
  const setDraft = (patch) => setDrafts((d) => ({ ...d, [key]: { ...d[key], ...patch } }));
  const payload = useMemo(() => ({ ...Object.fromEntries(FORM_KEYS.map((k) => [k, stored(k, drafts[k])])), ...assign }), [drafts, assign]);
  const saved = useMemo(() => ({ ...Object.fromEntries(FORM_KEYS.map((k) => [k, stored(k, draftOf(settings, k))])), ...assignOf(settings) }), [settings]);
  const changed = !same(payload, saved);
  const invalid = FORM_KEYS.some((k) => ALL_TEXT.some(({ f, max }) => drafts[k][f].length > max) || drafts[k].details.some((d) => !d.label.trim()));
  const submit = (e) => {
    e.preventDefault();
    if (changed && !invalid) save.run(() => api.put(`/clients/${clientId}/feedback-forms`, payload), 'Feedback forms saved.');
  };
  const pickLogo = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setLogoError(null);
      setDraft({ logo: await readLogo(file) });
    } catch (err) {
      setLogoError(err.message);
    }
  };
  const onText = (f, v) => setDraft({ [f]: v });
  const off = !canEdit;
  return (
    <form onSubmit={submit} noValidate>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <Segmented label="Form" value={key} onChange={setKey}
          options={FORM_KEYS.map((k) => ({ value: k, label: `${FORM_NAMES[k]} · ${drafts[k].annexure || FORM_TEXT[k].annexure}` }))} />
        {canEdit && (
          <span className="flex gap-2">
            <button type="button" className="btn-secondary h-10 px-3 text-sm" onClick={() => setDrafts((d) => ({ ...d, [key]: draftOf(null, key) }))}>
              Railway wording
            </button>
            <button type="submit" className="btn-primary h-10 px-4 text-sm" disabled={!changed || invalid || save.busy}>
              {save.busy ? 'Saving…' : changed ? 'Save forms' : 'Saved'}
            </button>
          </span>
        )}
      </div>
      <ErrorNote error={save.error} />
      <p className="mb-4 text-sm text-slate-600">
        {key === 'smc' ? 'Automatic: every feedback taken in the stations assigned below prints on this form.'
          : key === 'vb' ? 'Automatic: feedback on the trains assigned below prints on this form, in their stations.'
            : key === 'ac' ? 'Automatic: feedback in an AC coach of any other train prints on this form in the stations assigned below, outside the SMC stations.'
              : 'Automatic: feedback in a non-AC coach of any other train prints on this form in the stations assigned below, outside the SMC stations.'}
        {' '}Reports &gt; Feedback forms offers each station Automatic and only the forms assigned to it; where a feedback&apos;s
        own form is not assigned to the station, it prints on one that is.
      </p>
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="space-y-4">
          {key === 'vb'
            ? <Trains ids={assign.vb_train_ids} trains={settings.bank_trains ?? []} stations={stations} disabled={off}
              onChange={(ids) => setAssign((a) => ({ ...a, vb_train_ids: ids }))} />
            : <Stations formKey={key} ids={assign[ASSIGN_FIELDS[key]]} smcIds={assign.smc_division_ids} stations={stations} disabled={off}
              onChange={(ids) => setAssign((a) => ({ ...a, [ASSIGN_FIELDS[key]]: ids }))} />}
          <h3 className="text-sm font-bold text-ink">Header</h3>
          <Field label="Logo (top centre)" error={logoError}>
            <span className="flex flex-wrap items-center gap-3">
              {draft.logo && <img src={draft.logo} alt="Logo" className="h-12 rounded bg-white p-1 ring-1 ring-slate-200" />}
              {canEdit && (
                <label className="btn-secondary h-10 cursor-pointer px-3 text-sm">
                  {draft.logo ? 'Change logo' : 'Upload logo'}
                  <input type="file" accept="image/png,image/jpeg" className="sr-only" onChange={pickLogo} />
                </label>
              )}
              {canEdit && draft.logo && <button type="button" className="btn-secondary h-10 px-3 text-sm" onClick={() => setDraft({ logo: null })}>Remove</button>}
              {!draft.logo && !canEdit && <span className="text-sm text-slate-500">None</span>}
            </span>
          </Field>
          {TEXT.map((s) => <TextField key={s.f} spec={s} value={draft[s.f]} onChange={onText} disabled={off} />)}
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 ring-1 ring-slate-200">
            Table: a row per rating question of the train&apos;s question bank, a column per answer, best first. Each answer is
            worth its score × 10 (a score of 0.3 is 3 marks); the maximum is the best answer&apos;s marks × the questions. A remark
            given with an answer prints under its tick. Under the table, the office-use Scores and PSI rows, printed blank to be filled by hand.
          </p>
          <h3 className="text-sm font-bold text-ink">Below the table</h3>
          {BELOW.map((s) => <TextField key={s.f} spec={s} value={draft[s.f]} onChange={onText} disabled={off} />)}
          <Details details={draft.details} onChange={(details) => setDraft({ details })} disabled={off} />
          <h3 className="text-sm font-bold text-ink">Footer</h3>
          {FOOT.map((s) => <TextField key={s.f} spec={s} value={draft[s.f]} onChange={onText} disabled={off} />)}
        </div>
        <Preview formKey={key} draft={draft} />
      </div>
    </form>
  );
}

export default function FeedbackForms({ division }) {
  const { me } = useSession();
  const online = useNetworkStatus();
  const clientId = division.current?.client_id ?? division.clientId;
  const stations = division.clientDivisions.filter((d) => !clientId || !d.client_id || d.client_id === clientId);
  const allowed = stations.some((d) => canManageMaster(me, 'feedbackForms', d.id));
  const res = useResource(clientId ? `/clients/${clientId}/feedback-forms` : null);
  return (
    <Panel title={`Feedback forms${division.client ? ` · ${division.client.name}` : ''}`}>
      {allowed && !online && (
        <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">Offline — saving the forms needs a connection to the server.</p>
      )}
      {!clientId ? <p className="text-sm text-slate-500">Pick an office.</p> : (
        <DataState res={res} isEmpty={() => false}>
          {(settings) => <Editor key={`${clientId}-${JSON.stringify(settings).length}`} settings={settings} clientId={clientId}
            stations={stations} canEdit={allowed && online} onSaved={() => res.reload()} />}
        </DataState>
      )}
    </Panel>
  );
}
