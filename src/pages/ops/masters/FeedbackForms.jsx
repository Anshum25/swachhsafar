// Masters > Feedback forms (Super Admin): the railway's own paper feedback forms. A form is the official page itself
// (one page of a PDF, kept as it is) and where things go on it, placed here on the page:
//   - answer columns (Very Good 3 … Not attended 0) and item rows: a tick is written where a row and a column meet;
//   - fields: passenger name, PNR, date of journey, train no., coach / berth, total, PSI ...;
//   - blank-outs: white boxes over print not wanted on the copy (a tender document's page number, say).
// A question bank then names its form for AC coaches and for Non-AC coaches (Question Banks, Train Master), and
// Reports > Feedback forms prints every feedback on its bank's form (utils/formStamp.js).
//   GET/POST /feedback/forms   GET/PUT/DELETE /feedback/forms/{id}   GET /feedback/forms/{id}/page
import { useEffect, useRef, useState } from 'react';
import { useResource, useSession } from '../../../app/session.jsx';
import { Badge, DataState, Dialog, ErrorNote, Field, Panel, Select, SubmitBar, Table } from '../../../components/ui.jsx';
import { PlusIcon } from '../../../components/Icons.jsx';
import { base64ToBytes, bytesToBase64, renderPage, singlePage, stampForms } from '../../../utils/formStamp.js';
import { FORM_FIELDS, columnFields } from '../feedbackForms.js';
import { ConfirmDialog, useSave } from './common.jsx';

const STANDARD_COLUMNS = [['Very Good', 3], ['Satisfactory', 2], ['Poor', 1], ['Not attended', 0]];
const VIEW_WIDTH = 820; // the page is shown this many pixels wide
const TOOLS = [
  { value: 'move', label: 'Move', hint: 'Drag anything placed on the page. Drag a field or blank-out by its corner to resize it.' },
  { value: 'column', label: 'Answer column', hint: 'Click the middle of a tick box, in the first item row, once for each answer column.' },
  { value: 'row', label: 'Item row', hint: 'Click the middle of the tick boxes of each item, top to bottom.' },
  { value: 'field', label: 'Field', hint: 'Pick the field, then click where its text starts (on the dotted line).' },
  { value: 'blank', label: 'Blank-out', hint: 'Drag a box over print that should not appear on the copy.' },
];

const emptyLayout = () => ({ columns: [], rows: [], fields: [], blanks: [], tick_size: 12 });
const round = (v) => Math.round(v * 10) / 10;

function useFormPage(form) {
  const { api } = useSession();
  const [bytes, setBytes] = useState(null);
  useEffect(() => {
    let live = true;
    if (form?.id) api.get(`/feedback/forms/${form.id}/page`).then((r) => live && setBytes(base64ToBytes(r.pdf))).catch(() => {});
    return () => { live = false; };
  }, [api, form?.id]);
  return [bytes, setBytes];
}

// The page with everything placed on it. `onPlace(kind, point)` for clicks with a placing tool; `onMove(kind, i, patch)`.
function PageCanvas({ bytes, size, layout, tool, fieldKey, selected, onSelect, onPlace, onMove }) {
  const canvas = useRef(null);
  const overlay = useRef(null);
  const drag = useRef(null);
  const [draft, setDraft] = useState(null); // a blank-out being drawn
  const scale = VIEW_WIDTH / (size?.width || 595);
  useEffect(() => { if (bytes && canvas.current) renderPage(bytes, canvas.current, scale * (window.devicePixelRatio || 1)); }, [bytes, scale]);
  const pt = (e) => {
    const r = overlay.current.getBoundingClientRect();
    return { x: round((e.clientX - r.left) / scale), y: round((e.clientY - r.top) / scale) };
  };
  const down = (e) => {
    if (e.target !== overlay.current) return;
    const p = pt(e);
    if (tool === 'blank') { setDraft({ x: p.x, y: p.y, w: 0, h: 0, from: p }); overlay.current.setPointerCapture(e.pointerId); return; }
    if (tool !== 'move') onPlace(tool, p, fieldKey);
  };
  const startDrag = (e, kind, i, mode = 'move') => {
    e.stopPropagation();
    onSelect({ kind, i });
    drag.current = { kind, i, mode, from: pt(e), item: (kind === 'column' ? layout.columns : kind === 'row' ? layout.rows : kind === 'field' ? layout.fields : layout.blanks)[i] };
    overlay.current.setPointerCapture(e.pointerId);
  };
  const move = (e) => {
    const p = pt(e);
    if (draft) { setDraft((d) => ({ ...d, x: Math.min(d.from.x, p.x), y: Math.min(d.from.y, p.y), w: Math.abs(p.x - d.from.x), h: Math.abs(p.y - d.from.y) })); return; }
    const d = drag.current;
    if (!d) return;
    const dx = round(p.x - d.from.x);
    const dy = round(p.y - d.from.y);
    if (d.mode === 'resize') onMove(d.kind, d.i, d.kind === 'field' ? { w: Math.max(20, round(d.item.w + dx)) } : { w: Math.max(4, round(d.item.w + dx)), h: Math.max(4, round(d.item.h + dy)) });
    else if (d.kind === 'column') onMove('column', d.i, { x: round(d.item.x + dx) });
    else if (d.kind === 'row') onMove('row', d.i, { y: round(d.item.y + dy) });
    else onMove(d.kind, d.i, { x: round(d.item.x + dx), y: round(d.item.y + dy) });
  };
  const up = () => {
    if (draft && draft.w > 3 && draft.h > 3) onPlace('blank', { x: draft.x, y: draft.y, w: draft.w, h: draft.h });
    setDraft(null);
    drag.current = null;
  };
  const px = (v) => `${v * scale}px`;
  const top = layout.rows.length ? Math.min(...layout.rows.map((r) => r.y)) - 14 : 0;
  const bottom = layout.rows.length ? Math.max(...layout.rows.map((r) => r.y)) + 14 : size?.height ?? 842;
  const isSel = (kind, i) => selected?.kind === kind && selected?.i === i;
  return (
    <div className="relative mx-auto select-none bg-white shadow ring-1 ring-slate-300" style={{ width: px(size?.width ?? 595), height: px(size?.height ?? 842) }}>
      <canvas ref={canvas} className="absolute inset-0" style={{ width: '100%', height: '100%' }} />
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div ref={overlay} className={`absolute inset-0 ${tool === 'move' ? 'cursor-default' : 'cursor-crosshair'}`}
        onPointerDown={down} onPointerMove={move} onPointerUp={up}>
        {layout.blanks.map((b, i) => (
          <div key={`b${i}`} className={`absolute bg-white/80 ring-1 ${isSel('blank', i) ? 'ring-red-600' : 'ring-red-400'} ring-dashed`}
            style={{ left: px(b.x), top: px(b.y), width: px(b.w), height: px(b.h) }} onPointerDown={(e) => startDrag(e, 'blank', i)}>
            <span className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-se-resize rounded-sm bg-red-600" onPointerDown={(e) => startDrag(e, 'blank', i, 'resize')} />
          </div>
        ))}
        {layout.columns.map((c, i) => (
          <div key={`c${i}`} title={`${c.label} (${c.marks})`} className={`absolute w-1 -translate-x-1/2 cursor-ew-resize ${isSel('column', i) ? 'bg-blue-600' : 'bg-blue-400/70'}`}
            style={{ left: px(c.x), top: px(top), height: px(bottom - top) }} onPointerDown={(e) => startDrag(e, 'column', i)}>
            <span className="absolute -top-5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-blue-600 px-1 text-[10px] text-white">{c.label || i + 1}</span>
          </div>
        ))}
        {layout.rows.map((r, i) => (
          <div key={`r${i}`} title={`Item ${i + 1}`} className={`absolute left-0 right-0 h-1 -translate-y-1/2 cursor-ns-resize ${isSel('row', i) ? 'bg-green-600' : 'bg-green-500/60'}`}
            style={{ top: px(r.y) }} onPointerDown={(e) => startDrag(e, 'row', i)}>
            <span className="absolute -left-6 top-1/2 -translate-y-1/2 rounded bg-green-600 px-1 text-[10px] text-white">{i + 1}</span>
          </div>
        ))}
        {layout.rows.flatMap((r, ri) => layout.columns.map((c, ci) => (
          <span key={`t${ri}-${ci}`} className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 font-bold text-slate-400"
            style={{ left: px(c.x), top: px(r.y), fontSize: px(layout.tick_size) }}>✓</span>
        )))}
        {layout.fields.map((f, i) => (
          <div key={`f${i}`} className={`absolute flex items-end overflow-hidden rounded-sm border ${isSel('field', i) ? 'border-orange-600 bg-orange-100/70' : 'border-orange-400 bg-orange-50/60'}`}
            style={{ left: px(f.x), top: px(f.y), width: px(f.w), height: px((f.size ?? 10) * 1.2) }} onPointerDown={(e) => startDrag(e, 'field', i)}>
            <span className="truncate px-0.5 text-orange-900" style={{ fontSize: px((f.size ?? 10) * 0.8) }}>{f.label ?? f.key}</span>
            <span className="absolute -right-1 bottom-0 top-0 w-2 cursor-e-resize bg-orange-500" onPointerDown={(e) => startDrag(e, 'field', i, 'resize')} />
          </div>
        ))}
        {draft && <div className="absolute bg-red-200/50 ring-1 ring-red-500" style={{ left: px(draft.x), top: px(draft.y), width: px(draft.w), height: px(draft.h) }} />}
      </div>
    </div>
  );
}

// The side panel: what is placed, with the settings of each.
function LayoutPanel({ layout, setLayout, selected, onSelect, fieldOptions }) {
  const patch = (kind, i, p) => setLayout((l) => ({ ...l, [kind]: l[kind].map((x, k) => (k === i ? { ...x, ...p } : x)) }));
  const drop = (kind, i) => { setLayout((l) => ({ ...l, [kind]: l[kind].filter((_, k) => k !== i) })); onSelect(null); };
  const sel = (kind, i) => (selected?.kind === kind && selected?.i === i ? 'bg-slate-100' : '');
  return (
    <div className="space-y-4 text-sm">
      <section>
        <p className="mb-1 font-semibold">Answer columns <span className="font-normal text-slate-500">({layout.columns.length})</span></p>
        {!layout.columns.length && (
          <button type="button" className="btn-link text-xs" onClick={() => setLayout((l) => ({ ...l, columns: STANDARD_COLUMNS.map(([label, marks], i) => ({ label, marks, x: 330 + i * 60 })) }))}>
            Add the standard four (Very Good 3 · Satisfactory 2 · Poor 1 · Not attended 0), then drag them into place
          </button>
        )}
        <ul className="space-y-1">
          {layout.columns.map((c, i) => (
            <li key={i} className={`flex items-center gap-1 rounded-lg p-1 ${sel('column', i)}`}>
              <input className="input h-8 flex-1" value={c.label} aria-label={`Column ${i + 1} name`} onChange={(e) => patch('columns', i, { label: e.target.value })} onFocus={() => onSelect({ kind: 'column', i })} />
              <input className="input h-8 w-14 text-center" inputMode="numeric" value={c.marks} aria-label={`Column ${i + 1} marks`} onChange={(e) => patch('columns', i, { marks: e.target.value === '' ? '' : Number(e.target.value) })} />
              <button type="button" className="btn-link text-red-600" onClick={() => drop('columns', i)} aria-label={`Remove column ${i + 1}`}>✕</button>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-slate-500">Name each column as the bank&apos;s answer faces are named, so each answer is ticked in its own column. The column worth 0 marks is ticked for a question not answered.</p>
      </section>
      <section>
        <p className="mb-1 font-semibold">Item rows <span className="font-normal text-slate-500">({layout.rows.length})</span></p>
        <p className="text-xs text-slate-500">Row 1 gets the bank&apos;s first rating question, row 2 the second, and so on.</p>
        <ul className="mt-1 flex flex-wrap gap-1">
          {layout.rows.map((r, i) => (
            <li key={i} className={`flex items-center gap-1 rounded-lg px-2 py-0.5 ring-1 ring-slate-200 ${sel('row', i)}`}>
              {i + 1} <button type="button" className="btn-link text-red-600" onClick={() => drop('rows', i)} aria-label={`Remove row ${i + 1}`}>✕</button>
            </li>
          ))}
        </ul>
        <label className="mt-2 flex items-center gap-2 text-xs">Tick size
          <input className="input h-8 w-16" inputMode="numeric" value={layout.tick_size} onChange={(e) => setLayout((l) => ({ ...l, tick_size: Number(e.target.value) || 12 }))} /> pt
        </label>
      </section>
      <section>
        <p className="mb-1 font-semibold">Fields <span className="font-normal text-slate-500">({layout.fields.length})</span></p>
        <ul className="space-y-1">
          {layout.fields.map((f, i) => (
            <li key={i} className={`flex flex-wrap items-center gap-1 rounded-lg p-1 ${sel('field', i)}`}>
              <select className="input h-8 min-w-0 flex-1" value={f.key} aria-label={`Field ${i + 1}`} onFocus={() => onSelect({ kind: 'field', i })}
                onChange={(e) => patch('fields', i, { key: e.target.value, label: fieldOptions.find((o) => o.value === e.target.value)?.label })}>
                {fieldOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <input className="input h-8 w-14 text-center" inputMode="numeric" value={f.size} aria-label={`Field ${i + 1} text size`} title="Text size (pt)"
                onChange={(e) => patch('fields', i, { size: Number(e.target.value) || 10 })} />
              <select className="input h-8 w-20" value={f.align ?? 'left'} aria-label={`Field ${i + 1} alignment`} onChange={(e) => patch('fields', i, { align: e.target.value })}>
                <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
              </select>
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={!!f.bold} onChange={(e) => patch('fields', i, { bold: e.target.checked })} /> Bold</label>
              <button type="button" className="btn-link text-red-600" onClick={() => drop('fields', i)} aria-label={`Remove field ${i + 1}`}>✕</button>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <p className="mb-1 font-semibold">Blank-outs <span className="font-normal text-slate-500">({layout.blanks.length})</span></p>
        <ul className="flex flex-wrap gap-1">
          {layout.blanks.map((b, i) => (
            <li key={i} className={`flex items-center gap-1 rounded-lg px-2 py-0.5 ring-1 ring-slate-200 ${sel('blank', i)}`}>
              {i + 1} <button type="button" className="btn-link text-red-600" onClick={() => drop('blanks', i)} aria-label={`Remove blank-out ${i + 1}`}>✕</button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// Sample answers for the preview: the columns in turn, and every field with an example.
const SAMPLE = {
  passenger_name: 'RAMESH KUMAR', journey_date: '10 Dec 2026', pnr: '6112777318', train_no: '22962', train_no_name: '22962 (Vande Bharat Express)',
  mobile: '9876543210', coach_berth: 'C5 / 42', coach: 'C5', berth: '42', total_marks: '15', max_marks: '18', psi: '83.3%',
  official_name: 'S. SHARMA', employee_id: 'TTE1234', designation: 'TTE', feedback_time: '10 Dec 2026, 10:30 am', remarks: 'Clean coach',
};

function FormEditor({ form, onClose, onSaved }) {
  const { api } = useSession();
  const [stored] = useFormPage(form);
  const [bytes, setBytes] = useState(null);
  const [size, setSize] = useState(form ? { width: form.width, height: form.height } : null);
  const [code, setCode] = useState(form?.code ?? '');
  const [name, setName] = useState(form?.name ?? '');
  const [layout, setLayout] = useState(() => ({ ...emptyLayout(), ...(form?.layout ?? {}) }));
  const [tool, setTool] = useState('move');
  const [fieldKey, setFieldKey] = useState('passenger_name');
  const [selected, setSelected] = useState(null);
  const [pageNo, setPageNo] = useState(1);
  const [file, setFile] = useState(null);
  const [problem, setProblem] = useState(null);
  const save = useSave(onSaved);
  const page = bytes ?? stored;
  const fieldOptions = [...FORM_FIELDS, ...columnFields(layout.columns)].map((f) => ({ value: f.key, label: f.label }));

  async function load(f, n) {
    setProblem(null);
    try {
      const one = await singlePage(new Uint8Array(await f.arrayBuffer()), n);
      setBytes(one.bytes);
      setSize({ width: one.width, height: one.height });
    } catch (e) {
      setProblem(e.message || 'This file could not be read as a PDF.');
    }
  }
  const place = (kind, p, key) => {
    if (kind === 'column') setLayout((l) => ({ ...l, columns: [...l.columns, { label: STANDARD_COLUMNS[l.columns.length]?.[0] ?? '', marks: STANDARD_COLUMNS[l.columns.length]?.[1] ?? 0, x: p.x }] }));
    if (kind === 'row') setLayout((l) => ({ ...l, rows: [...l.rows, { y: p.y }].sort((a, b) => a.y - b.y) }));
    if (kind === 'field') setLayout((l) => ({ ...l, fields: [...l.fields, { key, label: fieldOptions.find((o) => o.value === key)?.label, x: p.x, y: round(p.y - 9), w: 150, size: 10, align: 'left' }] }));
    if (kind === 'blank') setLayout((l) => ({ ...l, blanks: [...l.blanks, p] }));
  };
  const moveItem = (kind, i, p) => {
    const key = { column: 'columns', row: 'rows', field: 'fields', blank: 'blanks' }[kind];
    setLayout((l) => ({ ...l, [key]: l[key].map((x, k) => (k === i ? { ...x, ...p } : x)) }));
  };
  async function preview() {
    const fields = { ...SAMPLE, ...Object.fromEntries(layout.columns.map((_, c) => [`col_total_${c}`, String(layout.columns[c].marks)])) };
    const pdf = await stampForms([{ form: { bytes: page, layout }, fill: { ticks: layout.rows.map((_, row) => ({ row, col: row % Math.max(1, layout.columns.length) })), fields } }]);
    window.open(URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' })), '_blank', 'noopener');
  }
  function submit(e) {
    e.preventDefault();
    if (!page) { setProblem('Upload the form page first.'); return; }
    if (!code.trim() || !name.trim()) { setProblem('Give the form its annexure number and a name.'); return; }
    if (layout.columns.length < 2 || !layout.rows.length) { setProblem('Place at least two answer columns and one item row.'); return; }
    if (layout.columns.some((c) => !String(c.label).trim() || c.marks === '' || Number.isNaN(Number(c.marks)))) { setProblem('Give every answer column a name and marks.'); return; }
    setProblem(null);
    const body = { code: code.trim(), name: name.trim(), layout: { ...layout, rows: [...layout.rows].sort((a, b) => a.y - b.y) }, width: size.width, height: size.height,
      ...(bytes ? { pdf: bytesToBase64(bytes) } : {}) };
    save.run(() => (form ? api.put(`/feedback/forms/${form.id}`, body) : api.post('/feedback/forms', body)), form ? 'Form saved.' : 'Form created. Attach it to a question bank to use it.');
  }
  const hint = TOOLS.find((t) => t.value === tool)?.hint;
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <ErrorNote error={save.error} />
      {problem && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700" role="alert">{problem}</p>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Annexure no."><input className="input" value={code} placeholder="ANNEXURE-TS-12" onChange={(e) => setCode(e.target.value)} /></Field>
        <Field label="Name"><input className="input" value={name} placeholder="Vande Bharat rake" onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={form ? 'Replace the page (PDF)' : 'Form page (PDF)'} hint="The official form, as received. Only the page chosen is kept.">
          <div className="flex gap-2">
            <input type="file" accept="application/pdf" className="input" onChange={(e) => { const f = e.target.files?.[0]; setFile(f ?? null); if (f) load(f, pageNo); }} />
            <input className="input w-16" inputMode="numeric" value={pageNo} aria-label="Page number" title="Page of the PDF"
              onChange={(e) => { const n = Number(e.target.value) || 1; setPageNo(n); if (file) load(file, n); }} />
          </div>
        </Field>
      </div>
      {page && (
        <>
          <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-xl bg-white/95 p-2 ring-1 ring-slate-200">
            {TOOLS.map((t) => (
              <button key={t.value} type="button" className={tool === t.value ? 'btn-primary h-9 px-3 text-sm' : 'btn-secondary h-9 px-3 text-sm'} onClick={() => setTool(t.value)}>{t.label}</button>
            ))}
            {tool === 'field' && <div className="w-64"><Select value={fieldKey} onChange={setFieldKey} options={fieldOptions} aria-label="Field to place" /></div>}
            <button type="button" className="btn-secondary ml-auto h-9 px-3 text-sm" onClick={preview}>Preview with sample answers</button>
          </div>
          <p className="text-xs text-slate-500">{hint}</p>
          <div className="grid gap-4 lg:grid-cols-[auto_minmax(16rem,1fr)]">
            <div className="overflow-auto pl-7 pt-6">
              <PageCanvas bytes={page} size={size} layout={layout} tool={tool} fieldKey={fieldKey} selected={selected}
                onSelect={setSelected} onPlace={place} onMove={moveItem} />
            </div>
            <LayoutPanel layout={layout} setLayout={setLayout} selected={selected} onSelect={setSelected} fieldOptions={fieldOptions} />
          </div>
        </>
      )}
      <SubmitBar busy={save.busy} label={form ? 'Save form' : 'Create form'} onCancel={onClose} />
    </form>
  );
}

export default function FeedbackForms() {
  const { api } = useSession();
  const res = useResource('/feedback/forms');
  const [edit, setEdit] = useState(null); // 'new' | form
  const [removing, setRemoving] = useState(null);
  const remove = useSave(() => { setRemoving(null); res.reload(); });
  return (
    <Panel title="Feedback forms" actions={<button type="button" className="btn-secondary" onClick={() => setEdit('new')}><PlusIcon /> New form</button>}>
      <p className="mb-3 text-sm text-slate-600">
        The railway&apos;s own paper forms. Upload the official page, place the answer columns, item rows and details on it,
        then attach the form to a question bank (Question Banks, or a train&apos;s own bank in Train Master) for its AC or
        Non-AC coaches. Reports &gt; Feedback forms then prints each feedback on that page, exactly as it is.
      </p>
      <DataState res={res} empty="No forms yet. Use New form to upload one.">
        {(rows) => (
          <Table rows={rows} onRowClick={setEdit} columns={[
            { key: 'code', label: 'Annexure', render: (f) => <span className="font-medium">{f.code}</span> },
            { key: 'name', label: 'Name' },
            { key: 'items', label: 'Items', render: (f) => f.layout?.rows?.length ?? 0 },
            { key: 'columns', label: 'Answer columns', render: (f) => (f.layout?.columns ?? []).map((c) => `${c.label} ${c.marks}`).join(' · ') },
            { key: 'banks', label: 'Used by', render: (f) => (f.bank_count ? <Badge tone="green">{f.bank_count} bank{f.bank_count === 1 ? '' : 's'}</Badge> : <Badge tone="slate">No bank</Badge>) },
            { key: 'actions', label: '', render: (f) => (
              <span className="flex gap-3" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="btn-link" onClick={() => setEdit(f)}>Edit</button>
                {!f.bank_count && <button type="button" className="btn-link text-red-600" onClick={() => setRemoving(f)}>Delete</button>}
              </span>
            ) },
          ]} />
        )}
      </DataState>
      <Dialog open={!!edit} title={edit === 'new' ? 'New feedback form' : `Form ${edit?.code ?? ''}`} onClose={() => setEdit(null)} wide="full">
        {edit && <FormEditor form={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); res.reload(); }} />}
      </Dialog>
      <ConfirmDialog open={!!removing} busy={remove.busy} error={remove.error} onClose={() => { setRemoving(null); remove.setError(null); }}
        title="Delete feedback form" confirmLabel="Delete"
        message={removing ? `Delete ${removing.code} (${removing.name})? No question bank uses it.` : ''}
        onConfirm={() => remove.run(() => api.del(`/feedback/forms/${removing.id}`), `${removing.code} was deleted.`)} />
    </Panel>
  );
}
