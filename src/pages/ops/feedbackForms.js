// Reports > Feedback forms: every passenger or railway feedback printed on its paper form, one page each.
//
// Four forms (Masters > Feedback forms), each worded by the office above and below the table:
//   AC (ANNEXURE-S4), Non-AC (ANNEXURE-TS-13), Vande Bharat (ANNEXURE-TS-12), SMC (Annexure-S2).
// Which one a feedback goes on (formKeyFor), among those assigned to the station: the Vande Bharat form for a train
// the office gave it; else the SMC form; else Vande Bharat for a train named so (no trains given); else AC for an
// AC coach; else Non-AC.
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
    office_label: 'For office use only',
    scores_label: 'Total Scores',
    psi_label: 'Passenger Satisfaction Index ( PSI)',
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
    office_label: 'For office use only',
    scores_label: 'Scores',
    psi_label: 'Passenger Satisfaction Index ( PSI)',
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
    office_label: 'For office use only',
    scores_label: 'Total Scores',
    psi_label: 'Passenger Satisfaction Index ( PSI)',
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
    office_label: 'For office use only',
    scores_label: 'Scores',
    psi_label: 'Passenger Satisfaction Index (PSI)',
    psi_heading: 'Calculation of Passengers Satisfaction Index (PSI)',
    psi_note: 'Maximum Marks will be {max}\n{marks}',
    details: PASSENGER_DETAILS,
    signature: 'Signature of Passenger',
    footer: '',
  },
};

const TEXT_FIELDS = ['annexure', 'title', 'subtitle', 'intro', 'table_heading', 'items_heading', 'office_label', 'scores_label', 'psi_label',
  'psi_heading', 'psi_note', 'signature', 'footer'];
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

// Where each form is used (Masters > Feedback forms), as GET /clients/{id}/feedback-forms gives it. AC, Non-AC and
// SMC are assigned to stations: a list of station ids, or null for every station of the office (for AC and Non-AC,
// every station not on the SMC form). Until an office assigns them, AC and Non-AC are in every station and SMC in
// none. Vande Bharat is assigned to trains with their own question bank (vb_train_ids; `bank_trains` lists them):
// it is used in their stations, for their feedback. Null (the start): any train named Vande Bharat, in every
// station not on the SMC form.
export const ASSIGN_FIELDS = { ac: 'ac_division_ids', nac: 'nac_division_ids', smc: 'smc_division_ids' };
const ASSIGN_DEFAULT = { ac: null, nac: null, smc: [] };
export function assignedStations(settings, key) {
  const ids = settings?.[ASSIGN_FIELDS[key]];
  return ids === undefined ? ASSIGN_DEFAULT[key] : ids;
}
export const vbTrains = (settings) => settings?.vb_train_ids ?? null;
const onSmc = (settings, divisionId) => {
  const smc = assignedStations(settings, 'smc');
  return smc === null || smc.includes(divisionId);
};
// Whether a form is assigned to a station. "Every station" (null) of AC, Non-AC and Vande Bharat leaves out the
// stations on the SMC form, so an SMC station offers only Automatic and Annexure-S2 unless ticked on another form.
export function isAssigned(settings, key, divisionId) {
  if (key === 'vb') {
    const ids = vbTrains(settings);
    return ids === null ? !onSmc(settings, divisionId)
      : (settings?.bank_trains ?? []).some((t) => t.division_id === divisionId && ids.includes(t.id));
  }
  const ids = assignedStations(settings, key);
  if (ids !== null) return ids.includes(divisionId);
  return key === 'smc' || !onSmc(settings, divisionId);
}
// The forms assigned to a station, in FORM_KEYS order.
export const stationForms = (settings, divisionId) => FORM_KEYS.filter((k) => isAssigned(settings, k, divisionId));
const DEFAULT_FORMS = ['ac', 'nac', 'vb'];

// Whether a feedback was taken on a Vande Bharat train: one given the form (`trains`, ids), or with no trains given,
// one named Vande Bharat.
export function onVandeBharat(item, trains = null) {
  if (trains) return trains.includes(item.train_id) || trains.includes(item.linked_train_id);
  return isVandeBharat(item.leg_train_name) || isVandeBharat(item.train_name) || isVandeBharat(item.linked_train_name);
}

// The form a feedback goes on. `choice`: the report's Form picker ('auto' or a form key). `allowed`: the forms
// assigned to the report's station; `trains`: the trains given the Vande Bharat form (null: by the name).
// Automatic: a train given the Vande Bharat form prints on it; else SMC where it is assigned; else Vande Bharat by
// the train name, else AC or Non-AC by the coach -- and where that form is not assigned, the next one that is.
// Null when none is.
export function formKeyFor(choice, item, allowed = DEFAULT_FORMS, trains = null) {
  if (FORM_KEYS.includes(choice)) return choice;
  const vb = onVandeBharat(item, trains);
  if (trains && vb && allowed.includes('vb')) return 'vb';
  if (allowed.includes('smc')) return 'smc';
  const [coach, other] = item.coach_class === 'AC' ? ['ac', 'nac'] : ['nac', 'ac'];
  return (vb ? ['vb', coach, other] : [coach, other, 'vb']).find((k) => allowed.includes(k)) ?? null;
}

// The report's Form picker: Automatic and the forms assigned to the station.
export function formChoices(allowed = FORM_KEYS) {
  return [{ value: 'auto', label: 'Automatic' },
    ...FORM_KEYS.filter((k) => allowed.includes(k)).map((k) => ({ value: k, label: `${FORM_NAMES[k]} (${FORM_TEXT[k].annexure})` }))];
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
// `allowed`: the forms assigned to the report's station (a feedback no assigned form takes is left out).
export function formItems(sheets, choice = 'auto', { settings = null, allowed = DEFAULT_FORMS } = {}) {
  const trains = vbTrains(settings);
  const out = [];
  for (const s of sheets ?? []) {
    for (const r of s.rows ?? []) {
      for (const [day, entries] of Object.entries(r.days ?? {})) {
        for (const e of entries) {
          const item = {
            ...e, day: Number(day), coach_code: e.coach_code ?? r.coach_code, coach_class: e.coach_class ?? r.coach_class ?? null,
            train_id: s.train_id, linked_train_id: s.linked_train_id,
            journey_train: s.train_no, train_name: s.train_name, linked_train_no: s.linked_train_no,
            linked_train_name: s.linked_train_name, journey_date: s.journey_date,
          };
          const key = formKeyFor(choice, item, allowed, trains);
          if (key) out.push({ ...item, formKey: key, form: templateOf(settings, key), filled: fillForm(e) });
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
  const picks = [4, 3, 4, 0, 4];
  const remarks = [null, null, null, 'Staff not in uniform', null]; // printed under the tick
  const entry = {
    id: 'sample', time: new Date().toISOString(), passenger_name: 'Asha Patel', mobile: '9800000000', pnr: '8456358122',
    pnr_berth_no: 10, pnr_berth_code: 'MB', coach_code: key === 'nac' ? 'S4' : 'B2', leg_train_no: '19489',
    leg_train_name: key === 'vb' ? 'Vande Bharat Express' : 'Gorakhpur Express',
    answers: questions.map((q, i) => ({ answer_type: 'rating', question: q, options, scores, picked: [picks[i]], text: remarks[i] })),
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
