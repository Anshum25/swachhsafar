// Feedback question banks: one list of every bank (GET /feedback/question-banks?all=true) -- the default ones,
// used at all stations without their own, and each station's own -- with Edit (PUT, in place), Assign
// (to stations, or all stations), Activate / Deactivate and Delete (a bank nobody answered).
import { useState } from 'react';
import { useResource, useSession } from '../../../app/session.jsx';
import { canManageMaster } from '../../../services/authorization.js';
import { AnswerInput, Badge, DataState, Dialog, ErrorNote, Field, Panel, RatingScale, Select, SubmitBar, Table, label } from '../../../components/ui.jsx';
import { PlusIcon } from '../../../components/Icons.jsx';
import { ANSWER_TYPES, answerTypeOf, hasOptions, isRatingQuestion, remarkValues } from '../../../utils/answers.js';
import { bankPayload, validateBank } from '../../../utils/masterValidation.js';
import { ActiveBadge, ConfirmDialog, FilterBar, OfflineWriteNote, matches, useMasterAccess, useSave } from './common.jsx';

const AUDIENCES = [{ value: 'passenger', label: 'Passenger' }, { value: 'railway', label: 'Railway official' }];
const blankQuestion = () => ({
  text_en: '', text_hi: '', applies_ac: true, applies_non_ac: true, applies_gen: true, required: true, psi_weight: '', answer_type: 'rating', options: [],
  remarks_on_not_attended: false, remarks_on_values: [],
});
const TYPE_LABEL = Object.fromEntries(ANSWER_TYPES.map((t) => [t.value, t.label]));

export const DEFAULT_OPTIONS = ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'];
// What each standard face is worth in reports (0-1).
export const DEFAULT_SCORES = ['0.2', '0.4', '0.6', '0.8', '1'];
// Emojis for the standard five faces, worst first (Poor … Excellent).
export const STANDARD_EMOJIS = ['😞', '😕', '😐', '🙂', '😄'];
// Picked from in the bank form; any emoji can also be typed or pasted.
const EMOJI_PALETTE = ['😡', '😠', '😞', '☹️', '😕', '😐', '🙂', '😊', '😃', '😄', '😍', '🤩', '👎', '👍', '👌', '⭐', '❌', '✅', '🚫', '🧹'];

// Answer labels of an existing bank; a numbered 1–5 bank gets the standard labels, other numbered ones their numbers.
function optionsOf(bank) {
  if (bank.option_labels?.length) return [...bank.option_labels];
  if (bank.scale_min === 1 && bank.scale_max === 5) return [...DEFAULT_OPTIONS];
  return Array.from({ length: bank.scale_max - bank.scale_min + 1 }, (_, i) => String(bank.scale_min + i));
}

function fromBank(bank) {
  if (!bank) {
    return { name: '', audience: 'passenger', option_labels: [...DEFAULT_OPTIONS], option_scores: [...DEFAULT_SCORES], option_emojis: DEFAULT_OPTIONS.map(() => ''),
      questions: [blankQuestion()], form_ac_id: '', form_non_ac_id: '' };
  }
  const labels = optionsOf(bank);
  return {
    name: bank.name, audience: bank.audience, option_labels: labels, form_ac_id: bank.form_ac_id, form_non_ac_id: bank.form_non_ac_id, // undefined from a copy without them: left as they are
    option_scores: labels.map((_, i) => (bank.option_scores?.[i] != null ? String(bank.option_scores[i]) : '')),
    option_emojis: labels.map((_, i) => bank.option_emojis?.[i] ?? ''), // '' = the drawn face
    questions: bank.questions.map((q) => ({
      ...q, text_hi: q.text_hi ?? '', psi_weight: q.psi_weight ?? '', answer_type: answerTypeOf(q), options: [...(q.options ?? [])],
      // The faces that open the remarks box, as places on the scale (1 = worst), Not attended included when set.
      remarks_on_not_attended: false, remarks_on_values: remarkValues(q, bank).map((v) => v - bank.scale_min + 1),
    })),
  };
}

// Options of a multiple-choice / checkbox question, in the order they are shown.
function ChoiceOptionsEditor({ q, i, error, onChange }) {
  const options = q.options ?? [];
  const set = (k, v) => onChange(options.map((o, j) => (j === k ? v : o)));
  const marker = answerTypeOf(q) === 'checkbox' ? 'rounded-[4px]' : 'rounded-full';
  return (
    <div className="mt-2 space-y-2">
      <ol className="space-y-2">
        {options.map((o, k) => (
          <li key={k} className="flex items-center gap-2">
            <span className={`h-4 w-4 shrink-0 border-2 border-slate-400 ${marker}`} aria-hidden="true" />
            <input className="input h-10" value={o} maxLength={100} placeholder={`Option ${k + 1}`} aria-label={`Question ${i + 1} option ${k + 1}`}
              onChange={(e) => set(k, e.target.value)} />
            <button type="button" className="btn-link text-red-600" disabled={options.length <= 2} onClick={() => onChange(options.filter((_, j) => j !== k))}
              aria-label={`Remove question ${i + 1} option ${k + 1}`}>Remove</button>
          </li>
        ))}
      </ol>
      <button type="button" className="btn-link text-sm" disabled={options.length >= 10} onClick={() => onChange([...options, ''])}>
        <PlusIcon className="inline h-4 w-4" /> Add option
      </button>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

// The answers that open a remarks box under a rating question (e.g. Poor): ticked per face, shown best first like
// the faces themselves. Stored as places on the scale, 1 = worst; filling the remarks stays optional.
function RemarksOn({ q, i, bankOptions, onChange }) {
  const picked = new Set(q.remarks_on_values ?? []);
  const toggle = (v) => {
    const next = new Set(picked);
    if (next.has(v)) next.delete(v); else next.add(v);
    onChange({ ...q, remarks_on_values: [...next].sort((a, b) => a - b) });
  };
  const faces = bankOptions.map((o, k) => ({ v: k + 1, text: o.trim() || `Option ${k + 1}` })).reverse();
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" role="group" aria-label={`Question ${i + 1}: ask for remarks when answered`}>
      <span className="text-slate-600">Ask for remarks when answered:</span>
      {faces.map(({ v, text }) => (
        <label key={v} className="flex items-center gap-2">
          <input type="checkbox" checked={picked.has(v)} onChange={() => toggle(v)} aria-label={`Question ${i + 1}: remarks when ${text}`} /> {text}
        </label>
      ))}
    </div>
  );
}

function QuestionEditor({ q, i, count, errors, bankOptions, bankEmojis, onChange, onMove, onRemove }) {
  const set = (k) => (e) => onChange({ ...q, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const err = (k) => errors[`q${i}.${k}`];
  const type = answerTypeOf(q);
  const [preview, setPreview] = useState(undefined);
  const setType = (answer_type) => {
    setPreview(undefined);
    onChange({
      ...q, answer_type,
      // A question switched to choice/checkbox starts with two empty options (or keeps the ones it had).
      options: ['choice', 'checkbox'].includes(answer_type) ? (q.options?.length >= 2 ? q.options : ['', '']) : q.options,
      psi_weight: answer_type === 'rating' ? q.psi_weight : '',
    });
  };
  const previewBank = { scale_min: 1, scale_max: bankOptions.length, option_labels: bankOptions.map((o, k) => o.trim() || `Option ${k + 1}`), option_emojis: bankEmojis };
  return (
    <li className="rounded-2xl p-3 ring-1 ring-slate-200" data-testid="question-row">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold">Question {i + 1}</span>
        <span className="flex gap-1 text-xs">
          <button type="button" className="btn-link" disabled={i === 0} onClick={() => onMove(i, -1)} aria-label={`Move question ${i + 1} up`}>Up</button>
          <button type="button" className="btn-link" disabled={i === count - 1} onClick={() => onMove(i, 1)} aria-label={`Move question ${i + 1} down`}>Down</button>
          <button type="button" className="btn-link text-red-600" disabled={count === 1} onClick={() => onRemove(i)} aria-label={`Remove question ${i + 1}`}>Remove</button>
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label={`Question ${i + 1} (English)`} error={err('text_en')}><input className="input" value={q.text_en} onChange={set('text_en')} /></Field>
        <Field label={`Question ${i + 1} (Hindi, optional)`} error={err('text_hi')}><input className="input" value={q.text_hi} onChange={set('text_hi')} /></Field>
      </div>
      <div className="mt-2 sm:w-72">
        <Field label="Answer type"><Select value={type} onChange={setType} options={ANSWER_TYPES} aria-label={`Question ${i + 1} answer type`} /></Field>
      </div>
      {hasOptions(q) && <ChoiceOptionsEditor q={q} i={i} error={err('options')} onChange={(options) => onChange({ ...q, options })} />}
      {(type === 'rating' || type === 'text') && (
        <div className="mt-2">
          <p className="mb-1 text-xs text-slate-500">{type === 'rating' ? 'Answered with the rating faces (set below the questions):' : 'Answered by typing:'}</p>
          <AnswerInput question={q} bank={previewBank} value={preview} onChange={setPreview} label={`Question ${i + 1} preview`}
            remark="" onRemark={() => {}} />
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={q.applies_ac} onChange={set('applies_ac')} /> AC coaches</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={q.applies_non_ac} onChange={set('applies_non_ac')} /> Non-AC coaches</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={q.applies_gen ?? q.applies_non_ac} onChange={set('applies_gen')} /> General coaches</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={q.required} onChange={set('required')} /> Mandatory</label>
        {type === 'rating' && (
          <label className="flex items-center gap-2">PSI weight
            <input className="input h-9 w-24" inputMode="decimal" aria-label={`Question ${i + 1} PSI weight`} value={q.psi_weight} onChange={set('psi_weight')} />
          </label>
        )}
      </div>
      {type === 'rating' && <RemarksOn q={q} i={i} bankOptions={bankOptions} onChange={onChange} />}
      {(err('applies') || err('psi_weight')) && <p className="mt-1 text-xs text-red-600">{err('applies') ?? err('psi_weight')}</p>}
    </li>
  );
}

// Rating faces, worst first, shared by every rating question of the bank. Each gets a face (frown → smile), or the
// emoji set for it, and is shown grey until the passenger picks it. Its score (0-1) is what the face is worth in reports.
// onChange(options, scores, emojis): the three lists stay one entry per face.
function OptionsEditor({ options, scores, emojis, errors, onChange }) {
  const [preview, setPreview] = useState(undefined);
  const [active, setActive] = useState(0); // the face the emoji palette fills
  const emo = options.map((_, k) => emojis[k] ?? '');
  const set = (i, v) => onChange(options.map((o, k) => (k === i ? v : o)), scores, emo);
  const setScore = (i, v) => onChange(options, options.map((_, k) => (k === i ? v : (scores[k] ?? ''))), emo);
  const setEmoji = (i, v) => onChange(options, scores, emo.map((x, k) => (k === i ? v : x)));
  const standard = options.length === STANDARD_EMOJIS.length;
  return (
    <section className="rounded-2xl p-3 ring-1 ring-slate-200">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold">Rating faces <span className="font-normal text-slate-500">(for rating questions, worst first)</span></span>
        <span className="flex flex-wrap gap-3 text-xs">
          <button type="button" className="btn-link" onClick={() => onChange([...DEFAULT_OPTIONS], [...DEFAULT_SCORES], DEFAULT_OPTIONS.map((_, k) => emo[k] ?? ''))}>Use standard 5</button>
          <button type="button" className="btn-link" disabled={!standard} title={standard ? undefined : 'For a bank with 5 faces'}
            onClick={() => onChange(options, scores, [...STANDARD_EMOJIS])}>Use standard emojis</button>
          <button type="button" className="btn-link" disabled={!emo.some(Boolean)} onClick={() => onChange(options, scores, options.map(() => ''))}>Use drawn faces</button>
          <button type="button" className="btn-link" disabled={options.length >= 10} onClick={() => onChange([...options, ''], [...scores, ''], [...emo, ''])}>Add option</button>
        </span>
      </div>
      <ol className="space-y-2">
        {options.map((o, i) => (
          <li key={i} className="flex items-center gap-2">
            <span className="w-5 shrink-0 text-right text-sm text-slate-500">{i + 1}.</span>
            <input className={`input h-10 w-16 shrink-0 text-center text-xl ${active === i ? 'ring-2 ring-brand-500' : ''}`} value={emo[i]} maxLength={16} placeholder="🙂"
              aria-label={`Answer option ${i + 1} emoji`} title="Emoji shown for this face (blank = drawn face). Pick below, or type / paste one (Windows: Win + .)"
              onFocus={() => setActive(i)} onChange={(e) => setEmoji(i, e.target.value)} />
            <input className="input h-10" value={o} maxLength={30} aria-label={`Answer option ${i + 1}`} onFocus={() => setActive(i)} onChange={(e) => set(i, e.target.value)} />
            <input className="input h-10 w-24 shrink-0 text-center" inputMode="decimal" placeholder="0–1" value={scores[i] ?? ''}
              aria-label={`Answer option ${i + 1} score`} title="Score in reports, 0 to 1" onChange={(e) => setScore(i, e.target.value)} />
            <button type="button" className="btn-link text-red-600" disabled={options.length <= 2}
              onClick={() => { onChange(options.filter((_, k) => k !== i), scores.filter((_, k) => k !== i), emo.filter((_, k) => k !== i)); setActive(0); }}
              aria-label={`Remove answer option ${i + 1}`}>Remove</button>
          </li>
        ))}
      </ol>
      <div className="mt-2">
        <p className="mb-1 text-xs text-slate-500">Emoji for face {active + 1} ({options[active]?.trim() || `Option ${active + 1}`}) — tap one, or leave blank for the drawn face:</p>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Emoji palette">
          {EMOJI_PALETTE.map((e) => (
            <button key={e} type="button" className={`h-9 w-9 rounded-lg text-xl ring-1 transition ${emo[active] === e ? 'bg-brand-50 ring-brand-500' : 'ring-slate-200 hover:bg-slate-50'}`}
              aria-label={`Use ${e} for face ${active + 1}`} onClick={() => setEmoji(active, e)}>{e}</button>
          ))}
          <button type="button" className="h-9 rounded-lg px-2 text-xs ring-1 ring-slate-200 hover:bg-slate-50" onClick={() => setEmoji(active, '')}>Clear</button>
        </div>
      </div>
      <p className="mt-1 text-xs text-slate-500">Score (0–1): what the face is worth in reports and PSI, e.g. Poor 0.2 … Excellent 1. Leave all blank for evenly spaced scores.</p>
      {errors.option_labels && <p className="mt-1 text-xs text-red-600">{errors.option_labels}</p>}
      {errors.option_scores && <p className="mt-1 text-xs text-red-600">{errors.option_scores}</p>}
      {errors.option_emojis && <p className="mt-1 text-xs text-red-600">{errors.option_emojis}</p>}
      <p className="mb-1 mt-3 text-xs text-slate-500">Preview — tap a face to see it selected:</p>
      <RatingScale min={1} max={options.length} options={options.map((o, i) => o.trim() || `Option ${i + 1}`)} emojis={emo} value={preview} onChange={setPreview} label="Preview" />
    </section>
  );
}

// A new bank's form filled from `bank`'s questions and faces, as new questions (no ids): a copy, not an edit.
function copyOf(bank) {
  const f = fromBank(bank);
  return { ...f, questions: f.questions.map(({ id: _id, position: _p, ...q }) => q) };
}

// The railway's paper forms this bank's feedback is printed on (Masters > Feedback forms), for AC coaches and for the
// others. Reports > Feedback forms ticks each answer in the form's column of the same name.
function PaperForms({ f, setF }) {
  const forms = useResource('/feedback/forms');
  const options = [{ value: '', label: 'None (the drawn form)' }, ...(forms.data ?? []).map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))];
  const picked = (forms.data ?? []).filter((x) => [f.form_ac_id, f.form_non_ac_id].includes(x.id));
  const rated = f.questions.filter(isRatingQuestion).length;
  return (
    <section className="rounded-2xl p-3 ring-1 ring-slate-200">
      <p className="mb-2 text-sm font-semibold">Paper forms <span className="font-normal text-slate-500">(Reports &gt; Feedback forms)</span></p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="AC coaches"><Select value={f.form_ac_id ?? ''} onChange={(v) => setF((x) => ({ ...x, form_ac_id: v }))} options={options} aria-label="Paper form for AC coaches" /></Field>
        <Field label="Non-AC and general coaches"><Select value={f.form_non_ac_id ?? ''} onChange={(v) => setF((x) => ({ ...x, form_non_ac_id: v }))} options={options} aria-label="Paper form for non-AC coaches" /></Field>
      </div>
      {picked.map((x) => {
        const rows = x.layout?.rows?.length ?? 0;
        const cols = (x.layout?.columns ?? []).map((c) => c.label.trim().toLowerCase());
        const faces = f.option_labels.map((o) => o.trim().toLowerCase());
        const notes = [
          rows !== rated && `${x.code} has ${rows} item${rows === 1 ? '' : 's'}; this bank has ${rated} rating question${rated === 1 ? '' : 's'}.`,
          faces.some((o) => !cols.includes(o)) && `Its columns are ${x.layout.columns.map((c) => c.label).join(', ')}: answers with other names are ticked by their place on the scale.`,
        ].filter(Boolean);
        return notes.length ? <p key={x.id} className="mt-2 rounded-xl bg-amber-50 p-2 text-xs text-amber-900 ring-1 ring-amber-200">{notes.join(' ')}</p> : null;
      })}
    </section>
  );
}

// New bank (source null) or edit of `source` in place: its questions keep their ids, so answers stay with them.
// Train Master passes `submit` (where the bank is saved), a fixed `audience`, and `start` (a bank to copy from).
export function BankForm({ source, divisionId, onClose, onSaved, submit, audience, start, savedMessage }) {
  const { api } = useSession();
  const [f, setF] = useState(() => (source ? fromBank(source) : start ? { ...copyOf(start), audience: audience ?? start.audience }
    : { ...fromBank(null), ...(audience ? { audience } : {}) }));
  const [errors, setErrors] = useState({});
  const save = useSave(onSaved);
  const setQ = (i, q) => setF((x) => ({ ...x, questions: x.questions.map((old, k) => (k === i ? q : old)) }));
  const move = (i, d) => setF((x) => {
    const qs = [...x.questions];
    [qs[i], qs[i + d]] = [qs[i + d], qs[i]];
    return { ...x, questions: qs };
  });

  // not named `submit`: that is the prop, and shadowing it made the save call this handler with the payload
  function handleSubmit(e) {
    e.preventDefault();
    const found = validateBank(f);
    setErrors(found);
    if (Object.keys(found).length) return;
    if (submit) {
      save.run(() => submit(bankPayload(f, divisionId)), savedMessage ?? 'Question bank saved.');
      return;
    }
    save.run(() => (source
      ? api.put(`/feedback/question-banks/${source.id}`, bankPayload(f, source.division_id))
      : api.post('/feedback/question-banks', bankPayload(f, divisionId))),
    source ? 'Question bank saved.' : 'Question bank created. Activate it, or Assign it to stations, to start using it.');
  }

  const general = errors.questions;
  return (
    <form onSubmit={handleSubmit} className="space-y-3" noValidate>
      <ErrorNote error={save.error} />
      {Object.keys(errors).length > 0 && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700" role="alert">Please fix the highlighted fields.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Bank name" error={errors.name}><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Audience" error={errors.audience} hint={f.audience === 'railway' ? 'Only for different questions: without a railway bank, officials are asked the passenger questions.' : undefined}><Select value={f.audience} onChange={(v) => setF({ ...f, audience: v })} options={AUDIENCES} disabled={!!source || !!audience} /></Field>
      </div>
      <PaperForms f={f} setF={setF} />
      <p className="text-xs text-slate-500">Like a Google Form, each question has its own answer type: rating faces, multiple choice (one answer), checkboxes (many answers) or a text answer. Only rating questions count towards PSI. Questions are shown in this order.</p>
      {general && <p className="text-xs text-red-600">{general}</p>}
      <ol className="space-y-2">
        {f.questions.map((q, i) => (
          <QuestionEditor key={i} q={q} i={i} count={f.questions.length} errors={errors} bankOptions={f.option_labels} bankEmojis={f.option_emojis} onChange={(nq) => setQ(i, nq)} onMove={move}
            onRemove={(k) => setF((x) => ({ ...x, questions: x.questions.filter((_, j) => j !== k) }))} />
        ))}
      </ol>
      <button type="button" className="btn-secondary" disabled={f.questions.length >= 20} onClick={() => setF((x) => ({ ...x, questions: [...x.questions, blankQuestion()] }))}>
        <PlusIcon /> Add question
      </button>
      {f.questions.some(isRatingQuestion) && (
        <OptionsEditor options={f.option_labels} scores={f.option_scores ?? []} emojis={f.option_emojis ?? []} errors={errors}
          onChange={(option_labels, option_scores, option_emojis) => setF((x) => ({ ...x, option_labels, option_scores, option_emojis }))} />
      )}
      <SubmitBar busy={save.busy} label={source ? 'Save changes' : 'Create bank'} onCancel={onClose} />
    </form>
  );
}

export function BankQuestions({ bank }) {
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <ActiveBadge active={bank.is_active} />
        <Badge>{label(bank.audience)}</Badge>
        <Badge>{bank.option_labels?.length ? bank.option_labels.map((o, i) => `${bank.option_emojis?.[i] ? `${bank.option_emojis[i]} ` : ''}${bank.option_scores ? `${o} (${bank.option_scores[i]})` : o}`).join(' · ') : `Rating ${bank.scale_min}–${bank.scale_max}`}</Badge>
        <Badge>{bank.train_id ? "Train's own bank" : bank.division_id ? 'Division bank' : 'Default bank (all divisions)'}</Badge>
      </div>
      <Table rows={bank.questions} columns={[
        { key: 'position', label: '#' },
        { key: 'text', label: 'Question', render: (q) => <>{q.text_en}{q.text_hi && <span className="block text-xs text-slate-500">{q.text_hi}</span>}</> },
        { key: 'answer_type', label: 'Answer', render: (q) => <>{TYPE_LABEL[answerTypeOf(q)]}{hasOptions(q) && <span className="block text-xs text-slate-500">{q.options.join(' · ')}</span>}</> },
        { key: 'applies', label: 'Coaches', render: (q) => [q.applies_ac && 'AC', q.applies_non_ac && 'Non-AC', (q.applies_gen ?? q.applies_non_ac) && 'General'].filter(Boolean).join(', ') },
        { key: 'required', label: 'Mandatory', render: (q) => (q.required ? 'Yes' : 'No') },
        { key: 'psi_weight', label: 'PSI weight', render: (q) => (isRatingQuestion(q) ? q.psi_weight ?? '—' : 'Not in PSI') },
      ]} />
    </>
  );
}

// Assign: all stations (Super Admin: the default bank, stations' own banks switched off) or the stations ticked
// (each gets its own copy, made active there). Assigning is optional: Activate alone uses the bank where it is.
function AssignForm({ bank, division, me, onClose, onSaved }) {
  const { api } = useSession();
  const stations = division.divisions.filter((d) => canManageMaster(me, 'questionBanks', d.id));
  const superAdmin = canManageMaster(me, 'questionBanks', null);
  const [everywhere, setEverywhere] = useState(false);
  const [picked, setPicked] = useState(() => new Set(bank.division_id ? [bank.division_id] : []));
  const [q, setQ] = useState('');
  const save = useSave(onSaved);
  const toggle = (id) => setPicked((s0) => { const s1 = new Set(s0); if (s1.has(id)) s1.delete(id); else s1.add(id); return s1; });
  const shown = stations.filter((d) => `${d.code ?? ''} ${d.name}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      save.run(() => api.post(`/feedback/question-banks/${bank.id}/assign`, everywhere ? { all_stations: true } : { division_ids: [...picked] }),
        everywhere ? `${bank.name} is now used at every station.` : `${bank.name} is now used at ${picked.size} station${picked.size === 1 ? '' : 's'}.`);
    }}>
      <ErrorNote error={save.error} />
      <p className="text-sm text-slate-600">Where should <b>{bank.name}</b> be used for {label(bank.audience).toLowerCase()} feedback? It replaces the {bank.audience} bank in use there; feedback already given is kept.</p>
      {superAdmin && (
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="radio" name="assign_scope" checked={everywhere} onChange={() => setEverywhere(true)} /> All stations</label>
          <label className="flex items-center gap-2"><input type="radio" name="assign_scope" checked={!everywhere} onChange={() => setEverywhere(false)} /> Only the stations I tick</label>
        </div>
      )}
      {!everywhere && <>
      <div className="flex gap-2">
        <input className="input" placeholder="Search station" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search station" />
        <button type="button" className="btn-link shrink-0" onClick={() => setPicked(new Set(stations.map((d) => d.id)))}>Select all</button>
        <button type="button" className="btn-link shrink-0" onClick={() => setPicked(new Set())}>Clear</button>
      </div>
      <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-2xl ring-1 ring-slate-200">
        {shown.map((d) => (
          <li key={d.id}><label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm">
            <input type="checkbox" checked={picked.has(d.id)} onChange={() => toggle(d.id)} />
            {d.code ? `${d.code} — ${d.name}` : d.name}
          </label></li>
        ))}
        {!shown.length && <li className="px-3 py-4 text-center text-sm text-slate-500">No stations.</li>}
      </ul>
      </>}
      <SubmitBar busy={save.busy} disabled={!everywhere && !picked.size}
        label={everywhere ? 'Use at all stations' : `Assign to ${picked.size} station${picked.size === 1 ? '' : 's'}`} onCancel={onClose} />
    </form>
  );
}

// Where a bank is used: its station, or every station without a bank of its own (a default bank).
const usedAt = (b, names) => (b.division_id ? names[b.division_id] ?? 'A station' : 'All stations (default)');

export default function QuestionBanks({ division }) {
  const { api, me } = useSession();
  // A new bank: a default one for Super Admin, otherwise one for the user's own station.
  const newBankDivision = canManageMaster(me, 'questionBanks', null) ? null : division.divisionId;
  const access = useMasterAccess('questionBanks', newBankDivision);
  const res = useResource('/feedback/question-banks', { all: true });
  const names = Object.fromEntries(division.divisions.map((d) => [d.id, d.code ? `${d.code} — ${d.name}` : d.name]));
  const canEdit = (b) => access.online && canManageMaster(me, 'questionBanks', b.division_id);
  const [filter, setFilter] = useState({ q: '', status: '', audience: '' });
  const [view, setView] = useState(null);
  const [form, setForm] = useState(null); // { source } — null source = new bank
  const [confirm, setConfirm] = useState(null); // { kind: 'activate' | 'deactivate' | 'delete', bank }
  const [assigning, setAssigning] = useState(null);
  const act = useSave(() => { setConfirm(null); res.reload(); });
  const CONFIRM = {
    activate: (b) => ({ title: 'Activate question bank', label: 'Activate',
      message: `"${b.name}" becomes the ${b.audience} bank used ${b.division_id ? `at ${usedAt(b, names)}` : 'at every station without a bank of its own'}. The ${b.audience} bank used there now is switched off; feedback already given keeps its answers.`,
      run: () => api.post(`/feedback/question-banks/${b.id}/activate`), done: `${b.name} is now active.` }),
    deactivate: (b) => ({ title: 'Deactivate question bank', label: 'Deactivate',
      message: b.division_id ? `"${b.name}" stops being used. ${usedAt(b, names)} then uses the default ${b.audience} bank${b.audience === 'railway' ? ', or the passenger questions' : ', if one is active'}.`
        : `"${b.name}" stops being used. Stations without a ${b.audience} bank of their own ${b.audience === 'railway' ? 'then ask officials the passenger questions' : 'will have none until another is activated'}.`,
      run: () => api.post(`/feedback/question-banks/${b.id}/deactivate`), done: `${b.name} is now inactive.` }),
    delete: (b) => ({ title: 'Delete question bank', label: 'Delete',
      message: `Delete "${b.name}" and its ${b.questions.length} question${b.questions.length === 1 ? '' : 's'}? This cannot be undone. A bank that already has feedback cannot be deleted; leave it inactive instead.`,
      run: () => api.del(`/feedback/question-banks/${b.id}`), done: `${b.name} was deleted.` }),
  };
  const pending = confirm && CONFIRM[confirm.kind](confirm.bank);

  return (
    <Panel title="Feedback question banks" actions={access.canEdit && (
      <button type="button" className="btn-secondary" onClick={() => setForm({ source: null })}><PlusIcon /> New bank</button>
    )}>
      <OfflineWriteNote access={access} />
      <FilterBar filter={filter} setFilter={setFilter} placeholder="Search bank name or question text">
        <div className="w-44"><Select value={filter.audience} onChange={(v) => setFilter((f) => ({ ...f, audience: v }))} aria-label="Audience filter"
          options={[{ value: '', label: 'All audiences' }, ...AUDIENCES]} /></div>
      </FilterBar>
      <DataState res={res} empty="No question banks yet. Use New bank to make one.">
        {(rows) => {
          const shown = rows.filter((b) => (!filter.audience || b.audience === filter.audience)
            && matches(b, filter, [(x) => x.name, (x) => usedAt(x, names), (x) => x.questions.map((q) => `${q.text_en} ${q.text_hi ?? ''}`).join(' ')]));
          if (!shown.length) return <p className="py-6 text-center text-sm text-slate-500">No question banks match the filters.</p>;
          return (
            <Table rows={shown} onRowClick={setView} columns={[
              { key: 'name', label: 'Bank', render: (b) => <span className="font-medium">{b.name}</span> },
              { key: 'audience', label: 'Audience', render: (b) => label(b.audience) },
              { key: 'used_at', label: 'Used at', render: (b) => usedAt(b, names) },
              { key: 'scale', label: 'Answers', render: (b) => (b.option_labels?.length ? `${b.option_labels.length} options` : `${b.scale_min}–${b.scale_max}`) },
              { key: 'questions', label: 'Questions', render: (b) => b.questions.length },
              { key: 'is_active', label: 'Status', render: (b) => <ActiveBadge active={b.is_active} /> },
              { key: 'actions', label: '', render: (b) => canEdit(b) && (
                <span className="flex flex-wrap gap-3" onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="btn-link" onClick={() => setForm({ source: b })}>Edit</button>
                  <button type="button" className="btn-link" onClick={() => setAssigning(b)}>Assign</button>
                  <button type="button" className="btn-link" onClick={() => setConfirm({ kind: b.is_active ? 'deactivate' : 'activate', bank: b })}>{b.is_active ? 'Deactivate' : 'Activate'}</button>
                  {!b.is_active && <button type="button" className="btn-link text-red-600" onClick={() => setConfirm({ kind: 'delete', bank: b })}>Delete</button>}
                </span>
              ) },
            ]} />
          );
        }}
      </DataState>
      <Dialog open={!!view} title={view?.name ?? ''} onClose={() => setView(null)} wide>{view && <BankQuestions bank={view} />}</Dialog>
      <Dialog open={!!form} title={form?.source ? 'Edit question bank' : 'New question bank'} onClose={() => setForm(null)} wide>
        {form && <BankForm source={form.source} divisionId={newBankDivision} onClose={() => setForm(null)} onSaved={() => { setForm(null); res.reload(); }} />}
      </Dialog>
      <Dialog open={!!assigning} title="Assign question bank" onClose={() => setAssigning(null)}>
        {assigning && <AssignForm bank={assigning} division={division} me={me} onClose={() => setAssigning(null)} onSaved={() => { setAssigning(null); res.reload(); }} />}
      </Dialog>
      <ConfirmDialog open={!!confirm} onClose={() => { setConfirm(null); act.setError(null); }} busy={act.busy} error={act.error}
        title={pending?.title ?? ''} confirmLabel={pending?.label ?? ''} message={pending?.message ?? ''}
        onConfirm={() => act.run(pending.run, pending.done)} />
    </Panel>
  );
}
