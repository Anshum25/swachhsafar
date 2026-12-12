import { describe, expect, it } from 'vitest';
import { FORMS, answerColumn, fillForm, formFor, formGrid, formItems, formsListGrid, indexText, paperFill, paperForm } from '../../src/pages/ops/feedbackForms.js';

const FIVE = ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'];
const rating = (picked, options = FIVE, question = 'Toilets') => ({ answer_type: 'rating', question, options, picked: picked == null ? [] : [picked] });
const col = (form, a) => form.columns[answerColumn(form, a)]?.[0] ?? null;

describe('which official form a feedback goes on', () => {
  it('Vande Bharat trains on TS-12, AC coaches on S4, the rest on TS-13', () => {
    // the railway's own page, built in (public/forms), with its rows: S4 6, TS-13 5, TS-12 6
    const page = (item) => { const f = formFor('auto', item); return [f.annexure, f.paper.url, f.rowsOnPage]; };
    expect(page({ train_name: 'NDLS VANDE BHARAT EXP', coach_class: 'AC' })).toEqual(['ANNEXURE-TS-12', '/forms/ANNEXURE-TS-12.pdf', 6]);
    expect(page({ train_name: 'Rajdhani', linked_train_name: 'Vande-Bharat Exp', coach_class: 'AC' })[0]).toBe('ANNEXURE-TS-12');
    expect(page({ train_name: 'Rajdhani', coach_class: 'AC' })).toEqual(['ANNEXURE-S4', '/forms/ANNEXURE-S4.pdf', 6]);
    expect(page({ train_name: 'Passenger', coach_class: 'NON_AC' })).toEqual(['ANNEXURE-TS-13', '/forms/ANNEXURE-TS-13.pdf', 5]);
    expect(page({ train_name: 'Passenger', coach_class: 'GEN' })[0]).toBe('ANNEXURE-TS-13');
    expect(formFor('nac', { train_name: 'Rajdhani', coach_class: 'AC' }).paper.url).toBe('/forms/ANNEXURE-TS-13.pdf'); // picked in the report
    expect(formFor('smc', { train_name: 'Vande Bharat', coach_class: 'AC' })).toBe(FORMS.smc);
  });
});

describe('ticking an answer in the form column that means the same', () => {
  it('the five default faces on S4: Poor, Satisfactory twice, Very Good twice', () => {
    expect(FIVE.map((_, i) => col(FORMS.ac, rating(i)))).toEqual(['Poor', 'Satisfactory', 'Satisfactory', 'Very Good', 'Very Good']);
  });
  it('the same faces on the SMC form, which has a Good column', () => {
    expect(FIVE.map((_, i) => col(FORMS.smc, rating(i)))).toEqual(['Un-satisfactory', 'Satisfactory', 'Good', 'Very Good', 'Very Good']);
  });
  it("a bank using the form's own answers is ticked one to one", () => {
    const own = ['Not attended', 'Poor', 'Satisfactory', 'Very Good'];
    expect(own.map((_, i) => col(FORMS.ac, rating(i, own)))).toEqual(own);
    expect(col(FORMS.smc, rating(0, ['Unsatisfactory', 'Satisfactory', 'Good', 'Very Good']))).toBe('Un-satisfactory');
  });
  it('no answer: Not attended, or nothing ticked on a form without that column', () => {
    expect(col(FORMS.nac, rating(null))).toBe('Not attended');
    expect(answerColumn(FORMS.smc, rating(null))).toBe(-1);
  });
});

describe('a filled form', () => {
  const entry = {
    id: 'f1', time: '2026-12-01T10:00:00Z', passenger_name: 'Asha', pnr: '1234567890', mobile: '9876543210', pnr_berth_no: 12,
    answers: [rating(4, FIVE, 'Toilets'), rating(0, FIVE, 'Wash basin'), rating(null, FIVE, 'Behaviour'),
      { answer_type: 'text', question: 'Suggestions', options: [], picked: [], text: 'Clean' }],
  };
  it('adds the marks and gives the PSI out of the maximum, or scaled to 1 on the SMC form', () => {
    const ac = fillForm(FORMS.ac, entry);
    expect(ac.rows.map((r) => r.points)).toEqual([3, 1, 0]);
    expect([ac.total, ac.max]).toEqual([4, 9]);
    expect(indexText(FORMS.ac, ac)).toBe('44.4%');
    const smc = fillForm(FORMS.smc, entry);
    expect([smc.total, smc.max, indexText(FORMS.smc, smc)]).toEqual([3, 9, '0.33']);
    expect(ac.remarks).toEqual(['Suggestions: Clean']);
  });
  it('prints the questions with ticks, the marks, the passenger and the signatures', () => {
    const sheets = [{ train_no: '22439', train_name: 'Vande Bharat Exp', journey_date: '2026-12-01',
      rows: [{ coach_code: 'C1', coach_class: 'AC', days: { 1: [entry] } }] }];
    const [it] = formItems(sheets);
    expect(it.form.paper.url).toBe('/forms/ANNEXURE-TS-12.pdf');
    // the drawn TS-12 (still the report's "(drawn)" choice for SMC, and its layout for any form without a page)
    const grid = formGrid({ ...it, form: FORMS.vb, filled: fillForm(FORMS.vb, entry) }, false);
    expect(grid.title).toContain('ANNEXURE-TS-12');
    expect(grid.head[0]).toEqual(['S. No.', 'Item', 'Very Good (3)', 'Satisfactory (2)', 'Poor (1)', 'Not attended (0)']);
    expect(grid.body[0].slice(0, 2)).toEqual([1, 'Toilets']);
    expect(grid.body[0][2].content).toBe('✓');
    expect(grid.body[0][2].pdf.font).toBe('zapfdingbats');
    const text = grid.body.map((r) => r.map((c) => (typeof c === 'object' ? c.content : c)).join('|')).join('\n');
    expect(text).toContain('Total marks obtained|4 out of 9');
    expect(text).toContain('Name of passenger|Asha');
    expect(text).toContain('PNR No.|1234567890');
    expect(text).toContain('Signature of TS / TTE on duty|');
    const list = formsListGrid([it], false, 'T');
    expect(list.body[0]).toContain('3 (Very Good)');
  });
});

// A paper form's layout: columns as placed on the page (here worst first), three item rows.
const S4 = {
  id: 'f-s4', code: 'ANNEXURE-S4', name: 'AC coaches',
  layout: { columns: [{ label: 'Not attended', marks: 0, x: 500 }, { label: 'Poor', marks: 1, x: 440 }, { label: 'Satisfactory', marks: 2, x: 380 }, { label: 'Very Good', marks: 3, x: 320 }],
    rows: [{ y: 300 }, { y: 320 }, { y: 340 }], fields: [], blanks: [], tick_size: 12 },
};
const OWN = ['Not attended', 'Poor', 'Satisfactory', 'Very Good'];

describe('a paper form (the railway page and its layout)', () => {
  it('is always the built-in page: a form named by the server for the bank is not used', () => {
    expect(formFor('auto', { form_id: 'f-s4', coach_class: 'NON_AC' }).paper.url).toBe('/forms/ANNEXURE-TS-13.pdf');
    expect(formFor('auto', { form_id: 'f-s4', coach_class: 'AC' }).paper.url).toBe('/forms/ANNEXURE-S4.pdf');
  });
  it('reads its columns best first, and the 0-mark column takes an unanswered item', () => {
    const form = paperForm(S4);
    expect(form.columns).toEqual([['Very Good', 3], ['Satisfactory', 2], ['Poor', 1], ['Not attended', 0]]);
    expect(form.onPage).toEqual([3, 2, 1, 0]);
    expect(form.unanswered).toBe('Not attended');
  });
  it('ticks each answer in its column on the page, only for the rows the page has, and totals by page column', () => {
    const answers = [rating(3, OWN), rating(1, OWN), rating(null, OWN), rating(2, OWN)]; // a 4th item: the page has 3 rows
    const sheets = [{ train_no: '20847', rows: [{ coach_code: 'C1', coach_class: 'AC', days: { 1: [{ id: 'x', form_id: 'f-s4', answers, time: '2026-12-10T05:00:00Z' }] } }] }];
    const [item] = formItems(sheets);
    const form = paperForm(S4);
    const it = { ...item, form, filled: fillForm(form, sheets[0].rows[0].days[1][0]) };
    const fill = paperFill(it, false);
    // page columns: 0 Not attended, 1 Poor, 2 Satisfactory, 3 Very Good
    expect(fill.ticks).toEqual([{ row: 0, col: 3 }, { row: 1, col: 1 }, { row: 2, col: 0 }]);
    expect([fill.fields.total_marks, fill.fields.max_marks]).toEqual(['4', '9']);
    expect([0, 1, 2, 3].map((c) => fill.fields[`col_total_${c}`])).toEqual(['0', '1', '0', '3']);
    expect(fill.fields.coach).toBe('C1');
  });
});

describe('the train written on the form', () => {
  const sheet = (entry) => [{ train_no: '20847', train_name: 'MCTM Udhampur SF Express', linked_train_no: '20848', linked_train_name: 'Durg SF Express',
    journey_date: '2026-12-02', rows: [{ coach_code: 'B3', coach_class: 'AC', days: { 3: [{ id: 'x', answers: [], time: '2026-12-04T09:20:00Z', ...entry }] } }] }];
  it('is the train the feedback was taken on, not both trains of the round trip', () => {
    const [it] = formItems(sheet({ leg_train_no: '20848', leg_train_name: 'Durg SF Express' }));
    expect(paperFill(it, false).fields.train_no).toBe('20848');
    expect(paperFill(it, false).fields.train_no_name).toBe('20848 (Durg SF Express)');
  });
  it('falls back to both trains for a sheet stored before the server named it', () => {
    const [it] = formItems(sheet({}));
    expect(paperFill(it, false).fields.train_no).toBe('20847 / 20848');
  });
});
