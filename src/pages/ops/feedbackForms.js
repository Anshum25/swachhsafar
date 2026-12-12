// Reports > Feedback forms: every passenger or railway feedback printed on its paper form, one page each.
//
// Four forms (Masters > Feedback forms), each worded by the office above and below the table:
//   AC (ANNEXURE-S4), Non-AC (ANNEXURE-TS-13), Vande Bharat (ANNEXURE-TS-12), SMC (Annexure-S2).
// Which one a feedback goes on (formKeyFor): the SMC form in the stations the office assigned to it; else the
// Vande Bharat form for a Vande Bharat train (by the train's name); else AC for an AC coach; else Non-AC.
//
// The table is the question bank's, never stored with the form: a row per rating question asked, a column per
// face of the bank, best first, each worth its score x 10 (a face scored 0.3 is 3 marks), and the face given ticked.
// The maximum is the best face's marks x the questions; the PSI is the marks given out of that maximum.
// The feedback comes from the feedback sheets (GET /reports/feedback-sheets, /reports/railway-feedback-sheets).
import { fmtDate, fmtDateTime } from '../../components/ui.jsx';

export const FORM_KEYS = ['ac', 'nac', 'vb', 'smc'];
export const FORM_NAMES = { ac: 'AC coaches', nac: 'Non-AC coaches', vb: 'Vande Bharat', smc: 'SMC' };

// What a detail line at the foot of a form can be filled with (backend schemas/clients.py DetailField).
export const DETAIL_FIELDS = [
  { value: 'passenger_name', label: 'Passenger name' },
  { value: 'journey_date', label: 'Date of journey' },
  { value: 'pnr', label: 'PNR No.' },
  { value: 'train_no', label: 'Train no. (the feedback\'s own train)' },
  { value: 'mobile', label: 'Mobile / telephone no.' },
  { value: 'coach_berth', label: 'Coach / berth / seat no.' },
  { value: 'coach', label: 'Coach no.' },
  { value: 'berth', label: 'Berth / seat no.' },
  { value: 'official_name', label: 'TS / TTE name (railway feedback)' },
  { value: 'employee_id', label: 'Employee ID (railway feedback)' },
  { value: 'designation', label: 'Designation (railway feedback)' },
  { value: 'feedback_time', label: 'Feedback taken (date and time)' },
  { value: 'blank', label: 'Left blank (written by hand)' },
];

const PASSENGER_DETAILS = [
  { label: 'Passenger Name', field: 'passenger_name' }, { label: 'Date of Journey', field: 'journey_date' },
  { label: 'P.N.R. No.', field: 'pnr' }, { label: 'Train no.', field: 'train_no' },
  { label: 'Mobile / Telephone No.', field: 'mobile' }, { label: 'Coach / Berth/Seat no.', field: 'coach_berth' },
];
const TS_DETAILS = [
  { label: 'Date of Journey', field: 'journey_date' }, { label: 'Train no', field: 'train_no' },
  { label: 'Coach / Berth/Seat no.', field: 'coach_berth' },
];
const TS_SIGNATURE = 'Signature of On duty TS/TTE\nName: ................................\n(in Capital letter)\nHQ at: ..............................';
const TS_INTRO = (what) => `Dear Passenger,\n\nOur endeavour is to provide you the most hygienic On Board Housekeeping services under Reformed On Board Services Scheme\n\nFeedback: Passengers are requested to give feedback regarding services provided by OBHS staff, in the forms available with OBHS staff, based on your feedback payment to the contractor will be made & it will help us to serve you better, Kindly spare minutes and rate the area as given at Sr 1 to {rows} in table below:${what}`;

// The railway's own wording of each form (the tender's ANNEXURE-S4, TS-13, TS-12, and SMC's Annexure-S2): what
// prints wherever the office left a field empty. {rows}: the questions in the table; {max}: the maximum marks;
// {marks}: each answer's marks ("Very Good-3, Good-2, ...").
export const FORM_TEXT = {
  ac: {
    annexure: 'ANNEXURE-S4',
    title: 'FEED BACK FORM FOR REFORMED ON BOARD SERVICES IN AC COACHES OF TRAINS\nOTHER THAN VANDE-BHARAT',
    subtitle: '',
    intro: 'Dear Passenger,\n\nOur endeavour is to provide you the most hygienic Reformed On Board Services including On Board Housekeeping Services & Linen Distribution\n\nFeedback: Passengers are requested to give feedback regarding services provided by OBHS & Linen Distribution staff, in the forms available with OBHS/ACCA staff, based on your feedback payment to the contractor will be made & it will help us to serve you better, Kindly spare minutes and rate the area as given at Sr 1 to {rows} in table below:',
    table_heading: 'Passenger feedback ( please mark (√) in space',
    items_heading: 'Areas of Cleaning / Services',
    psi_heading: 'Calculation of passengers Satisfaction Index( PSI)',
    psi_note: 'Maximum total score will be -{max}\n{marks}',
    details: PASSENGER_DETAILS,
    signature: "Signature of Passenger ----------------\nSignature of contractor's representative -------------",
    footer: '',
  },
  nac: {
    annexure: 'ANNEXURE-TS-13',
    title: 'FEED BACK FORM FOR REFORMED ON BOARD SERVICES IN NAC COACHES OF TRAINS',
    subtitle: '',
    intro: TS_INTRO(''),
    table_heading: 'Passenger feedback ( please mark (√) in space',
    items_heading: 'Areas of Cleaning / Services',
    psi_heading: 'Calculation of passengers Satisfaction Index( PSI)',
    psi_note: 'Maximum Marks will be -{max}\n{marks}',
    details: TS_DETAILS,
    signature: TS_SIGNATURE,
    footer: '',
  },
  vb: {
    annexure: 'ANNEXURE-TS-12',
    title: 'FEED BACK FORM FOR REFORMED ON BOARD SERVICES IN VANDE BHARAT RAKE',
    subtitle: '',
    intro: TS_INTRO(''),
    table_heading: 'Passenger feedback ( please mark (√) in space',
    items_heading: 'Areas of Cleaning / Services',
    psi_heading: 'Calculation of passengers Satisfaction Index( PSI)',
    psi_note: 'Maximum total score will be -{max}\n{marks}',
    details: TS_DETAILS,
    signature: TS_SIGNATURE,
    footer: '',
  },
  smc: {
    annexure: 'Annexure-S2',
    title: 'FEEDBACK FORM FOR ON BOARD HOUSEKEEPING SERVICES',
    subtitle: '',
    intro: 'Dear Passenger,\n\nOur endeavor is to provide you the most hygienic on-board housekeeping services during 05.00 to 22.00 hr.\n\nFeedback: Passengers are requested to give feedback regarding services provided by OBHS staff, in the forms available with OBHS staff, based on your feedback payment to the contractor will be made & it will help us to serve you better, Kindly spare minutes and rate the area as given at Sr. 1 to {rows} in table below:',
    table_heading: 'Passenger feedback (please mark (√) in space',
    items_heading: 'Areas of Cleaning / Services',
    psi_heading: 'Calculation of Passengers Satisfaction Index (PSI)',
    psi_note: 'Maximum Marks will be {max}\n{marks}',
    details: PASSENGER_DETAILS,
    signature: 'Signature of Passenger',
    footer: '',
  },
};

const TEXT_FIELDS = ['annexure', 'title', 'subtitle', 'intro', 'table_heading', 'items_heading', 'psi_heading', 'psi_note', 'signature', 'footer'];
export const TEMPLATE_FIELDS = [...TEXT_FIELDS, 'details', 'logo'];

// One form as it prints: the office's words (GET /clients/{id}/feedback-forms), the railway's where it left them empty.
export function templateOf(settings, key) {
  const own = settings?.[key] ?? {};
  const base = FORM_TEXT[key];
  const out = { key, logo: own.logo || null, details: own.details?.length ? own.details : base.details };
  for (const f of TEXT_FIELDS) out[f] = own[f] == null || own[f] === '' ? base[f] : own[f];
  return out;
}

export const isVandeBharat = (name) => /vande\s*-?\s*bh?arat/i.test(name ?? '');

// The form a feedback goes on. `choice`: the report's Form picker ('auto' or a form key). `smcStation`: the
// report's station is one the office assigned to the SMC form.
export function formKeyFor(choice, item, smcStation = false) {
  if (FORM_KEYS.includes(choice)) return choice;
  if (smcStation) return 'smc';
  if (isVandeBharat(item.leg_train_name) || isVandeBharat(item.train_name) || isVandeBharat(item.linked_train_name)) return 'vb';
  return item.coach_class === 'AC' ? 'ac' : 'nac';
}

export function formChoices() {
  return [{ value: 'auto', label: 'Automatic' }, ...FORM_KEYS.map((k) => ({ value: k, label: `${FORM_NAMES[k]} (${FORM_TEXT[k].annexure})` }))];
}

const round2 = (n) => Math.round(n * 100) / 100;
export const marksText = (n) => String(round2(n));

// The table's columns, from the bank's faces (the first rating answer's): best first, each with its marks
// (score x 10) and its index among the faces (as `picked` counts them).
export function columnsOf(answers) {
  const first = (answers ?? []).find((a) => a.answer_type === 'rating');
  if (!first) return [];
  const n = first.options.length;
  const scores = first.scores?.length === n ? first.scores : first.options.map((_, i) => (n > 1 ? i / (n - 1) : 1));
  return first.options.map((label, i) => ({ label, marks: round2(Number(scores[i]) * 10), i }))
    .sort((a, b) => b.marks - a.marks || b.i - a.i);
}

// One feedback filled in: the rating questions with the face given, the marks and the PSI.
export function fillForm(entry) {
  const columns = columnsOf(entry.answers);
  const top = columns.length ? columns[0].marks : 0;
  const rows = (entry.answers ?? []).filter((a) => a.answer_type === 'rating').map((a, n) => {
    const pick = a.picked?.[0];
    const col = pick == null ? -1 : columns.findIndex((c) => c.i === pick);
    return { no: n + 1, question: a.question, col, points: col >= 0 ? columns[col].marks : 0, remark: a.text || null };
  });
  const itemRemarks = rows.filter((r) => r.remark).map((r) => `Item ${r.no} (${r.col >= 0 ? columns[r.col].label : 'no answer'}): ${r.remark}`);
  const remarks = [...itemRemarks, ...(entry.answers ?? []).filter((a) => a.answer_type !== 'rating')
    .map((a) => `${a.question}: ${a.answer_type === 'text' ? a.text || '—' : a.picked.map((i) => a.options[i]).join(', ') || '—'}`)];
  const total = round2(rows.reduce((s, r) => s + r.points, 0));
  const max = round2(rows.length * top);
  return { columns, rows, remarks, itemRemarks, total, max, psi: max ? (total / max) * 100 : null };
}

export const psiText = (filled) => (filled.psi == null ? '—' : `${filled.psi.toFixed(1)}%`);

// The words of a form with its placeholders filled for one feedback's table.
export function placeholders(text, filled) {
  const marks = filled.columns.map((c) => `${c.label}-${marksText(c.marks)}`).join(', ');
  return String(text ?? '').replaceAll('{rows}', String(filled.rows.length)).replaceAll('{max}', marksText(filled.max))
    .replaceAll('{marks}', marks);
}

// Every feedback of the sheets, oldest first, with its form and table. `settings`: the office's forms;
// `smcStation`: the report's station prints on the SMC form.
export function formItems(sheets, choice = 'auto', { settings = null, smcStation = false } = {}) {
  const out = [];
  for (const s of sheets ?? []) {
    for (const r of s.rows ?? []) {
      for (const [day, entries] of Object.entries(r.days ?? {})) {
        for (const e of entries) {
          const item = {
            ...e, day: Number(day), coach_code: e.coach_code ?? r.coach_code, coach_class: e.coach_class ?? r.coach_class ?? null,
            journey_train: s.train_no, train_name: s.train_name, linked_train_no: s.linked_train_no,
            linked_train_name: s.linked_train_name, journey_date: s.journey_date,
          };
          const key = formKeyFor(choice, item, smcStation);
          out.push({ ...item, formKey: key, form: templateOf(settings, key), filled: fillForm(e) });
        }
      }
    }
  }
  return out.sort((a, b) => String(a.time ?? '').localeCompare(String(b.time ?? '')));
}

// The train the feedback was taken on (leg_train_no from the sheet: the up or the return train, never both).
// Sheets without it (stored offline before) fall back to both trains of the round trip.
export const trainNo = (it) => (it.leg_train_no ? it.leg_train_no : [it.journey_train, it.linked_train_no].filter(Boolean).join(' / '));
export const trainText = (it) => (it.leg_train_no
  ? `${it.leg_train_no}${it.leg_train_name ? ` (${it.leg_train_name})` : ''}`
  : [
    it.journey_train && `${it.journey_train}${it.train_name ? ` (${it.train_name})` : ''}`,
    it.linked_train_no && `${it.linked_train_no}${it.linked_train_name ? ` (${it.linked_train_name})` : ''}`,
  ].filter(Boolean).join(' / '));
const berthText = (it) => [it.pnr_berth_no ?? it.seat_no, it.pnr_berth_code].filter((v) => v != null && v !== '').join(' ');

// What a detail line is filled with for one feedback. Railway feedback (a TS / TTE's) has no passenger.
export function detailValue(field, it, railway) {
  switch (field) {
    case 'passenger_name': return railway ? '' : it.passenger_name ?? '';
    case 'journey_date': return fmtDate(it.journey_date);
    case 'pnr': return railway ? '' : it.pnr ?? (it.ticket_no ? `Ticket ${it.ticket_no}` : '');
    case 'train_no': return trainNo(it);
    case 'mobile': return railway ? '' : it.mobile ?? it.mobile_masked ?? '';
    case 'coach_berth': return [it.coach_code, berthText(it)].filter(Boolean).join(' / ');
    case 'coach': return it.coach_code ?? '';
    case 'berth': return berthText(it);
    case 'official_name': return railway ? String(it.official_name ?? '').toUpperCase() : '';
    case 'employee_id': return railway ? it.railway_employee_id ?? '' : '';
    case 'designation': return railway ? it.designation ?? '' : '';
    case 'feedback_time': return fmtDateTime(it.time);
    default: return '';
  }
}

// A made-up feedback for the preview in Masters > Feedback forms: five questions on a five-face bank.
export function sampleItem(key, settings = null) {
  const options = ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'];
  const scores = [0, 0.1, 0.2, 0.25, 0.3];
  const questions = ['Cleaning & disinfection of toilets, toilet door, mirror and walls & drying / mopping',
    'Cleaning of wash Basin & Surrounding area', 'General Cleaning of compartment',
    'Behavior and Hygiene of On Board staff / Supervisors including their uniform and attitude towards attending complaints',
    'Linen Distribution services'];
  const picks = [4, 3, 4, 2, 4];
  const entry = {
    id: 'sample', time: new Date().toISOString(), passenger_name: 'Asha Patel', mobile: '9800000000', pnr: '8456358122',
    pnr_berth_no: 10, pnr_berth_code: 'MB', coach_code: key === 'nac' ? 'S4' : 'B2', leg_train_no: '19489',
    leg_train_name: key === 'vb' ? 'Vande Bharat Express' : 'Gorakhpur Express',
    answers: questions.map((q, i) => ({ answer_type: 'rating', question: q, options, scores, picked: [picks[i]], text: null })),
  };
  return { ...entry, journey_date: new Date().toISOString().slice(0, 10), formKey: key, form: templateOf(settings, key), filled: fillForm(entry) };
}

// Every feedback in one list, for Excel: a row each, with the marks of each item.
export function formsListGrid(items, railway, title) {
  const most = Math.max(0, ...items.map((it) => it.filled.rows.length));
  const heads = Array.from({ length: most }, (_, i) => `Item ${i + 1}`);
  return {
    title, sheet: 'Feedback forms',
    head: [['#', 'Form', 'Train', 'Date of journey', 'Coach', railway ? 'Official' : 'Passenger', railway ? 'Employee ID' : 'PNR',
      railway ? 'Designation' : 'Mobile', ...heads, 'Total', 'Maximum', 'PSI', 'Feedback taken']],
    body: items.map((it, i) => [
      i + 1, it.form.annexure, trainText(it), fmtDate(it.journey_date), it.coach_code ?? '',
      railway ? it.official_name ?? '' : it.passenger_name ?? '', railway ? it.railway_employee_id ?? '' : it.pnr ?? it.ticket_no ?? '',
      railway ? it.designation ?? '' : it.mobile ?? it.mobile_masked ?? '',
      ...heads.map((_, q) => {
        const r = it.filled.rows[q];
        return r ? `${r.col >= 0 ? `${marksText(r.points)} (${it.filled.columns[r.col].label})` : '—'}${r.remark ? ` — Remarks: ${r.remark}` : ''}` : '';
      }),
      it.filled.total, it.filled.max, psiText(it.filled), fmtDateTime(it.time),
    ]),
  };
}
