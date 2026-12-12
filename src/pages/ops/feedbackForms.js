// Feedback forms (official format) report: every passenger or railway feedback printed on the railway's paper form,
// one page each. The question banks are not changed: the questions asked are printed as they are, and each answer is
// ticked in the form's column that means the same (answerColumn). The feedback comes from the feedback sheets
// (GET /reports/feedback-sheets, /reports/railway-feedback-sheets), the same data as the Passenger and Railway
// feedback reports.
import { fmtDate, fmtDateTime } from '../../components/ui.jsx';

// The paper forms. `columns`: best first, with their marks. `unanswered`: the column ticked for a question given no
// answer (null: left blank). `index`: 'percent' (marks out of the maximum, as a %) or 'one' (marks scaled to 1).
// `signer`: who signs it, printed at the foot.
export const FORMS = {
  ac: {
    key: 'ac', annexure: 'ANNEXURE-S4', name: 'AC coaches (S4)',
    title: 'PASSENGER FEEDBACK FORM — AC COACHES (OTHER THAN VANDE BHARAT)',
    columns: [['Very Good', 3], ['Satisfactory', 2], ['Poor', 1], ['Not attended', 0]], unanswered: 'Not attended',
    index: 'percent', signer: ['Signature of passenger', "Signature of contractor's representative"],
  },
  nac: {
    key: 'nac', annexure: 'ANNEXURE-TS-13', name: 'Non-AC coaches (TS-13)',
    title: 'FEEDBACK FORM — NON-AC COACHES (TO BE FILLED BY TS / TTE)',
    columns: [['Very Good', 3], ['Satisfactory', 2], ['Poor', 1], ['Not attended', 0]], unanswered: 'Not attended',
    index: 'percent', signer: ['Signature of TS / TTE on duty'],
  },
  vb: {
    key: 'vb', annexure: 'ANNEXURE-TS-12', name: 'Vande Bharat (TS-12)',
    title: 'FEEDBACK FORM — VANDE BHARAT RAKE (TO BE FILLED BY TS / TTE)',
    columns: [['Very Good', 3], ['Satisfactory', 2], ['Poor', 1], ['Not attended', 0]], unanswered: 'Not attended',
    index: 'percent', signer: ['Signature of TS / TTE on duty'],
  },
  smc: {
    key: 'smc', annexure: 'ANNEXURE-S2', name: 'SMC form (S2)',
    title: 'PASSENGER FEEDBACK FORM',
    columns: [['Very Good', 3], ['Good', 2], ['Satisfactory', 1], ['Un-satisfactory', 0]], unanswered: null,
    index: 'one', signer: ['Signature of passenger'],
  },
};

// The railway's own pages for S4, TS-13 and TS-12 (public/forms, as issued in the tender document) with the place of
// everything written on them, measured from those pages (PDF points from the top-left corner, 612 x 792). A feedback
// whose question bank has no form of its own (Masters > Feedback forms) prints on one of these: the page itself,
// unchanged, with the ticks and details written on it. The tender's page number at the foot is blanked out.
const cell = (key, x0, x1, rowMid, size = 10) => ({ key, x: x0 + 2, w: x1 - x0 - 4, y: rowMid - size * 0.45, size, align: 'center' });
// A detail written on its dotted line: `baseline` is the printed label's, the text sits `lift` points above it.
const line = (key, x, baseline, w, size = 10, lift = 2) => ({ key, x, y: baseline - lift - size * 0.8, w, size, align: 'left' });
// Remarks given on items answered Not attended, wrapped over a few lines in the page's empty space.
const remarksBox = (x, y, w, lines) => ({ key: 'item_remarks', x, y, w, size: 8, lines, align: 'left' });
const COLS_S4 = [[348.2, 395.0], [395.0, 465.2], [465.2, 497.8], [497.8, 555.5]];
const COLS_TS = [[366.2, 413.0], [413.0, 483.2], [483.2, 515.8], [515.8, 573.5]];
const columnsAt = (edges) => [['Very Good', 3], ['Satisfactory', 2], ['Poor', 1], ['Not attended', 0]]
  .map(([label, marks], i) => ({ label, marks, x: (edges[i][0] + edges[i][1]) / 2 }));
const totalsAt = (edges, totalMid, psiMid) => [
  ...edges.map(([a, b], i) => cell(`col_total_${i}`, a, b, totalMid)),
  cell('psi', edges[0][0], edges[0][1], psiMid),
];
export const OFFICIAL_PAGES = {
  ac: {
    url: '/forms/ANNEXURE-S4.pdf',
    layout: {
      tick_size: 10, columns: columnsAt(COLS_S4),
      rows: [277.2, 297.8, 325.1, 352.5, 379.9, 406.95].map((y) => ({ y })), // 6 items
      fields: [
        ...totalsAt(COLS_S4, 420.8, 441.5),
        line('passenger_name', 147, 552, 110), line('journey_date', 329, 552, 200),
        line('pnr', 120, 575.5, 120), line('train_no', 302, 575.5, 220),
        line('mobile', 175, 599, 70), line('coach_berth', 366, 599, 180),
        remarksBox(72, 611, 480, 4), // between the details and the signatures
      ],
      blanks: [{ x: 280, y: 738, w: 70, h: 15 }], // "Page 74 of 125"
    },
  },
  nac: {
    url: '/forms/ANNEXURE-TS-13.pdf',
    layout: {
      tick_size: 10, columns: columnsAt(COLS_TS),
      rows: [289.8, 310.35, 324.2, 351.6, 382.0].map((y) => ({ y })), // 5 items
      fields: [
        ...totalsAt(COLS_TS, 399.0, 425.75),
        line('journey_date', 157, 571, 200), line('train_no', 127, 595, 220), line('coach_berth', 191, 618.5, 200),
        line('official_name', 443, 679, 80, 8, 1.5),
        remarksBox(90, 630, 285, 6), // under the details, left of the TS / TTE's signature
      ],
      blanks: [{ x: 271, y: 767, w: 70, h: 15 }], // "Page 84 of 125"
    },
  },
  vb: {
    url: '/forms/ANNEXURE-TS-12.pdf',
    layout: {
      tick_size: 10, columns: columnsAt(COLS_TS),
      rows: [287.7, 308.2, 335.6, 363.0, 390.25, 417.5].map((y) => ({ y })), // 6 items
      fields: [
        ...totalsAt(COLS_TS, 431.5, 452.25),
        line('journey_date', 157, 562, 200), line('train_no', 127, 586, 220), line('coach_berth', 191, 609.5, 200),
        line('official_name', 443, 670, 80, 8, 1.5),
        remarksBox(90, 621, 285, 6), // under the details, left of the TS / TTE's signature
      ],
      blanks: [{ x: 271, y: 767, w: 70, h: 15 }], // "Page 83 of 125"
    },
  },
};
const official = (key) => paperForm({ id: `builtin-${key}`, code: FORMS[key].annexure, name: FORMS[key].name, ...OFFICIAL_PAGES[key] });

// A form kept in Masters > Feedback forms (the railway's own page, filled in by utils/formStamp.js) as the report
// reads it: same shape as FORMS, with `paper` (the stored form). Its answer columns, best first, are the layout's;
// the one worth 0 marks (Not attended) is ticked for a question left unanswered.
export function paperForm(stored) {
  const placed = (stored.layout?.columns ?? []).map((c, i) => ({ label: c.label, marks: Number(c.marks) || 0, i }));
  const best = [...placed].sort((a, b) => b.marks - a.marks); // the report's columns run best first
  const zero = best.find((c) => c.marks === 0);
  return {
    key: stored.id, annexure: stored.code, name: stored.name, title: stored.name, columns: best.map((c) => [c.label, c.marks]),
    onPage: best.map((c) => c.i), // report column -> the column placed on the page
    unanswered: zero ? zero.label : null, index: 'percent', signer: [], paper: stored, rowsOnPage: stored.layout?.rows?.length ?? 0,
  };
}

// The report's Form picker: Automatic picks per feedback (formFor); the others print every feedback on that form.
export function formChoices(stored = []) {
  return [
    { value: 'auto', label: "Automatic (the question bank's forms)" },
    ...stored.map((f) => ({ value: f.id, label: `${f.code} · ${f.name}` })),
    ...Object.values(FORMS).map((f) => ({ value: f.key, label: `${f.name}${OFFICIAL_PAGES[f.key] ? " (railway's page)" : ' (drawn)'}` })),
  ];
}
export const FORM_CHOICES = formChoices();

export const isVandeBharat = (name) => /vande\s*-?\s*bh?arat/i.test(name ?? '');

// The form one feedback goes on. Automatic: the form its question bank has for the coach's class (item.form_id, from
// the server), else the railway's own page built in (OFFICIAL_PAGES) -- a Vande Bharat train's on TS-12, an AC
// coach's on S4, any other on TS-13. The SMC form (S2) has no page here and is drawn.
export function formFor(choice, item, stored = {}) {
  if (choice && choice !== 'auto') {
    if (stored[choice]) return paperForm(stored[choice]);
    if (OFFICIAL_PAGES[choice]) return official(choice);
    if (FORMS[choice]) return FORMS[choice];
  }
  if (item.form_id && stored[item.form_id]) return paperForm(stored[item.form_id]);
  if (isVandeBharat(item.train_name) || isVandeBharat(item.linked_train_name)) return official('vb');
  return official(item.coach_class === 'AC' ? 'ac' : 'nac');
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');

// The form column (index into form.columns) an answer is ticked in. An answer with the same name as a column goes in
// it ("Very Good", "Un-satisfactory" = "Unsatisfactory"). Any other goes by its place on the bank's own scale, worst
// to best, spread over the form's answer columns: with Poor, Average, Good, Very Good, Excellent on S4, Poor is Poor,
// Average and Good are Satisfactory, Very Good and Excellent are Very Good. No answer: the form's `unanswered`
// column, or -1 (none ticked).
export function answerColumn(form, answer) {
  const blank = form.unanswered ? form.columns.findIndex(([l]) => l === form.unanswered) : -1;
  const pick = answer?.picked?.[0];
  if (pick == null || pick < 0) return blank;
  const named = form.columns.findIndex(([l]) => norm(l) === norm(answer.options?.[pick]));
  if (named >= 0) return named;
  const answered = form.columns.map((_, i) => i).filter((i) => i !== blank); // best first
  const n = answer.options?.length ?? 0;
  const place = n > 1 ? Math.min(1, Math.max(0, pick / (n - 1))) : 1; // 0 worst, 1 best
  return answered[answered.length - 1 - Math.round(place * (answered.length - 1))];
}

// One feedback filled in on its form: the rating questions with the column ticked, the marks and the index.
export function fillForm(form, entry) {
  const top = Math.max(...form.columns.map(([, p]) => p));
  const rows = (entry.answers ?? []).filter((a) => a.answer_type === 'rating').map((a, i) => {
    const col = answerColumn(form, a);
    // remark: written with an item answered Not attended (a question set to ask for remarks)
    return { no: i + 1, question: a.question, col, points: col >= 0 ? form.columns[col][1] : 0, remark: a.text || null };
  });
  const itemRemarks = rows.filter((r) => r.remark).map((r) => `Item ${r.no} (${r.col >= 0 ? form.columns[r.col][0] : 'no answer'}): ${r.remark}`);
  const remarks = [...itemRemarks, ...(entry.answers ?? []).filter((a) => a.answer_type !== 'rating')
    .map((a) => `${a.question}: ${a.answer_type === 'text' ? a.text || '—' : a.picked.map((i) => a.options[i]).join(', ') || '—'}`)];
  const total = rows.reduce((n, r) => n + r.points, 0);
  const max = rows.length * top;
  return { rows, remarks, itemRemarks, total, max, index: max ? total / max : null };
}

export const indexText = (form, filled) => {
  if (filled.index == null) return '—';
  return form.index === 'one' ? filled.index.toFixed(2) : `${(filled.index * 100).toFixed(1)}%`;
};

// Every feedback of the sheets, oldest first, with what its form needs from its journey and coach. `stored`: the
// forms of Masters > Feedback forms by id.
export function formItems(sheets, choice = 'auto', stored = {}) {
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
          const form = formFor(choice, item, stored);
          out.push({ ...item, form, filled: fillForm(form, e) });
        }
      }
    }
  }
  return out.sort((a, b) => String(a.time ?? '').localeCompare(String(b.time ?? '')));
}

const trainText = (it) => [
  it.journey_train && `${it.journey_train}${it.train_name ? ` (${it.train_name})` : ''}`,
  it.linked_train_no && `${it.linked_train_no}${it.linked_train_name ? ` (${it.linked_train_name})` : ''}`,
].filter(Boolean).join(' / ');
const berthText = (it) => [it.pnr_berth_no ?? it.seat_no, it.pnr_berth_code].filter((v) => v != null && v !== '').join(' ');

// The lines at the foot of the form: the passenger's details, or the railway official's.
export function detailLines(it, railway) {
  const common = [
    ['Train No. & name', trainText(it) || '—'],
    ['Date of journey', fmtDate(it.journey_date)],
    ['Coach No.', it.coach_code ?? '—'],
  ];
  if (railway) {
    return [...common,
      ['Name of TS / TTE', it.official_name ?? '—'], ['Designation', it.designation || '—'],
      ['Employee ID', it.railway_employee_id ?? '—'], ['HQ', ''],
      ['Feedback taken', [fmtDateTime(it.time), it.location_name].filter(Boolean).join(' · ')]];
  }
  return [...common,
    ['Berth / Seat No.', berthText(it) || '—'],
    ['Name of passenger', it.passenger_name ?? '—'],
    ['PNR No.', it.pnr ?? (it.ticket_no ? `Ticket ${it.ticket_no}` : '—')],
    ['Mobile No.', it.mobile ?? it.mobile_masked ?? '—'],
    ['Feedback taken', [fmtDateTime(it.time), it.location_name].filter(Boolean).join(' · ')]];
}

const TICK = { content: '✓', pdf: { content: '4', font: 'zapfdingbats', fontStyle: 'normal', halign: 'center' } };

// One feedback as a report grid (utils/exporters.js): one PDF page, drawn on screen with GridTable.
export function formGrid(it, railway) {
  const { form, filled } = it;
  const n = 2 + form.columns.length;
  const wide = (content, extra = {}) => ({ content, colSpan: n - 2, ...extra });
  const pair = (label, value, extra = {}) => [{ content: label, colSpan: 2, pdf: { fontStyle: 'bold' } }, wide(value, extra)];
  const marks = form.columns.map(([l, p]) => `${l} ${p}`).join(', ');
  return {
    title: `${form.annexure}\n${form.title}`,
    subtitle: `Please tick one box for each item. Marks: ${marks}.`,
    sheet: form.annexure,
    pdf: { orientation: 'portrait', fontSize: 9, headFontSize: 9, columnWidths: [24, 'fill', ...form.columns.map(() => 64)] },
    head: [['S. No.', 'Item', ...form.columns.map(([l, p]) => `${l} (${p})`)]],
    body: [
      ...(filled.rows.length ? filled.rows.map((r) => [r.no, r.question, ...form.columns.map((_, i) => (i === r.col ? TICK : ''))])
        : [[{ content: 'No rating questions in this feedback', colSpan: n }]]),
      pair('Total marks obtained', `${filled.total} out of ${filled.max}`, { pdf: { fontStyle: 'bold' } }),
      pair(form.index === 'one' ? 'Score (maximum marks 1)' : 'PSI', indexText(form, filled), { pdf: { fontStyle: 'bold' } }),
      ...detailLines(it, railway).map(([l, v]) => pair(l, v)),
      ...(filled.remarks.length || it.comments ? [pair('Remarks', [...filled.remarks, it.comments].filter(Boolean).join('\n'))] : []),
      // Railway feedback is the TS / TTE's own, whatever form it is printed on.
      ...(railway ? [FORMS.nac.signer[0]] : form.signer).map((s) => pair(s, '', { pdf: { minCellHeight: 30 } })),
    ],
  };
}

// Every feedback in one list, for Excel: a row each, with the marks of each item.
export function formsListGrid(items, railway, title) {
  const most = Math.max(0, ...items.map((it) => it.filled.rows.length));
  const items_ = Array.from({ length: most }, (_, i) => `Item ${i + 1}`);
  return {
    title, sheet: 'Feedback forms',
    head: [['#', 'Form', 'Train', 'Date of journey', 'Coach', railway ? 'Official' : 'Passenger', railway ? 'Employee ID' : 'PNR',
      railway ? 'Designation' : 'Mobile', ...items_, 'Total', 'Maximum', 'PSI / score', 'Feedback taken']],
    body: items.map((it, i) => [
      i + 1, it.form.annexure, trainText(it), fmtDate(it.journey_date), it.coach_code ?? '',
      railway ? it.official_name ?? '' : it.passenger_name ?? '', railway ? it.railway_employee_id ?? '' : it.pnr ?? it.ticket_no ?? '',
      railway ? it.designation ?? '' : it.mobile ?? it.mobile_masked ?? '',
      ...items_.map((_, q) => {
        const r = it.filled.rows[q];
        return r ? `${r.col >= 0 ? `${r.points} (${it.form.columns[r.col][0]})` : '—'}${r.remark ? ` — Remarks: ${r.remark}` : ''}` : '';
      }),
      it.filled.total, it.filled.max, indexText(it.form, it.filled), fmtDateTime(it.time),
    ]),
  };
}

// ---- the railway's own page (Masters > Feedback forms) ------------------------------------------------------------

// What can be written on a form page, placed in Masters > Feedback forms. Answer-column totals ("Total Scores" under
// each column) are col_total_0, col_total_1, ... after these.
export const FORM_FIELDS = [
  { key: 'passenger_name', label: 'Passenger name' },
  { key: 'journey_date', label: 'Date of journey' },
  { key: 'pnr', label: 'PNR No.' },
  { key: 'train_no', label: 'Train no.' },
  { key: 'train_no_name', label: 'Train no. & name' },
  { key: 'mobile', label: 'Mobile / telephone no.' },
  { key: 'coach_berth', label: 'Coach / berth / seat no.' },
  { key: 'coach', label: 'Coach no.' },
  { key: 'berth', label: 'Berth / seat no.' },
  { key: 'total_marks', label: 'Total marks' },
  { key: 'max_marks', label: 'Maximum marks' },
  { key: 'psi', label: 'PSI' },
  { key: 'official_name', label: 'TS / TTE name (railway feedback)' },
  { key: 'employee_id', label: 'Employee ID (railway feedback)' },
  { key: 'designation', label: 'Designation (railway feedback)' },
  { key: 'feedback_time', label: 'Feedback taken (date and time)' },
  { key: 'remarks', label: 'Remarks' },
  { key: 'item_remarks', label: 'Remarks on items answered Not attended' },
];

export const columnFields = (columns) => (columns ?? []).map((c, i) => ({ key: `col_total_${i}`, label: `Total of "${c.label || `column ${i + 1}`}"` }));

// What one feedback writes on its stored form: a tick per item row (the bank's rating questions in order, as many as
// the page has rows) and the details by field key.
export function paperFill(it, railway) {
  const { form, filled } = it;
  const rows = filled.rows.slice(0, form.rowsOnPage);
  // column totals by the column placed on the page (col_total_0 is the first one placed)
  const colTotals = form.onPage.map(() => 0);
  rows.forEach((r) => { if (r.col >= 0) colTotals[form.onPage[r.col]] += r.points; });
  const total = rows.reduce((n, r) => n + r.points, 0);
  const max = rows.length * Math.max(0, ...form.columns.map(([, p]) => p));
  const fields = {
    passenger_name: railway ? '' : it.passenger_name ?? '',
    journey_date: fmtDate(it.journey_date),
    pnr: railway ? '' : it.pnr ?? (it.ticket_no ? `Ticket ${it.ticket_no}` : ''),
    train_no: [it.journey_train, it.linked_train_no].filter(Boolean).join(' / '),
    train_no_name: trainText(it),
    mobile: railway ? '' : it.mobile ?? it.mobile_masked ?? '',
    coach_berth: [it.coach_code, berthText(it)].filter(Boolean).join(' / '),
    coach: it.coach_code ?? '',
    berth: berthText(it),
    total_marks: String(total),
    max_marks: String(max),
    psi: max ? `${((total / max) * 100).toFixed(1)}%` : '',
    official_name: railway ? String(it.official_name ?? '').toUpperCase() : '', // "in capital letters" on TS-12 / TS-13
    employee_id: railway ? it.railway_employee_id ?? '' : '',
    designation: railway ? it.designation ?? '' : '',
    feedback_time: fmtDateTime(it.time),
    remarks: [...filled.remarks, it.comments].filter(Boolean).join('; '),
    // only the items printed on this page
    item_remarks: rows.filter((r) => r.remark).length ? `Remarks: ${rows.filter((r) => r.remark)
      .map((r) => `Item ${r.no} (${r.col >= 0 ? form.columns[r.col][0] : 'no answer'}): ${r.remark}`).join('; ')}` : '',
    ...Object.fromEntries(colTotals.map((n, c) => [`col_total_${c}`, String(n)])),
  };
  return { ticks: rows.map((r, row) => ({ row, col: r.col >= 0 ? form.onPage[r.col] : -1 })).filter((t) => t.col >= 0), fields };
}
