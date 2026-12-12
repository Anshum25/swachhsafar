import { describe, expect, it } from 'vitest';
import {
  FORM_TEXT, columnsOf, detailValue, fillForm, formKeyFor, formItems, formsListGrid, placeholders, psiText, sampleItem, templateOf,
} from '../../src/pages/ops/feedbackForms.js';

const FACES = ['Poor', 'Average', 'Good', 'Very Good', 'Excellent']; // worst first, as the bank stores them
const SCORES = [0, 0.1, 0.2, 0.25, 0.3];
const rating = (pick, extra = {}) => ({ answer_type: 'rating', question: 'Q', options: FACES, scores: SCORES, picked: pick == null ? [] : [pick], text: null, ...extra });

describe('which form a feedback goes on', () => {
  it('SMC in an SMC station; else Vande Bharat by the train name; else AC or Non-AC by the coach', () => {
    expect(formKeyFor('auto', { coach_class: 'AC', train_name: 'Express' }, true)).toBe('smc');
    expect(formKeyFor('auto', { coach_class: 'AC', leg_train_name: 'Vande Bharat Express' })).toBe('vb');
    expect(formKeyFor('auto', { coach_class: 'SL', train_name: 'MAS-MYS VANDEBHARAT' })).toBe('vb');
    expect(formKeyFor('auto', { coach_class: 'AC', train_name: 'Rajdhani' })).toBe('ac');
    expect(formKeyFor('auto', { coach_class: 'SL', train_name: 'Rajdhani' })).toBe('nac');
    expect(formKeyFor('auto', { coach_class: null })).toBe('nac');
  });
  it('the report\'s Form picker overrides it', () => {
    expect(formKeyFor('smc', { coach_class: 'AC' }, false)).toBe('smc');
    expect(formKeyFor('nac', { coach_class: 'AC' }, true)).toBe('nac');
  });
});

describe('the table, from the question bank', () => {
  it('a column per face, best first, each worth its score x 10', () => {
    expect(columnsOf([rating(0)]).map((c) => [c.label, c.marks])).toEqual(
      [['Excellent', 3], ['Very Good', 2.5], ['Good', 2], ['Average', 1], ['Poor', 0]],
    );
  });
  it('a bank without scores is spread evenly from 0 to 10', () => {
    const cols = columnsOf([{ ...rating(0), scores: undefined, options: ['Poor', 'Good', 'Excellent'] }]);
    expect(cols.map((c) => [c.label, c.marks])).toEqual([['Excellent', 10], ['Good', 5], ['Poor', 0]]);
  });
  it('maximum = best marks x questions; PSI = marks out of it (best 0.3, five questions: 15)', () => {
    const f = fillForm({ answers: [rating(4), rating(3), rating(4), rating(2), rating(4)] });
    expect(f.max).toBe(15);
    expect(f.total).toBe(13.5);
    expect(psiText(f)).toBe('90.0%');
    expect(f.rows.map((r) => f.columns[r.col].label)).toEqual(['Excellent', 'Very Good', 'Excellent', 'Good', 'Excellent']);
  });
  it('an unanswered item ticks nothing and scores 0; no rating questions, no PSI', () => {
    const f = fillForm({ answers: [rating(4), rating(null)] });
    expect(f.rows[1].col).toBe(-1);
    expect(f.total).toBe(3);
    expect(f.max).toBe(6);
    expect(psiText(fillForm({ answers: [] }))).toBe('—');
  });
  it('remarks: of the items, then the other questions', () => {
    const f = fillForm({ answers: [rating(0, { text: 'Dirty' }), { answer_type: 'text', question: 'Suggestions', options: [], picked: [], text: 'More water' }] });
    expect(f.itemRemarks).toEqual(['Item 1 (Poor): Dirty']);
    expect(f.remarks).toEqual(['Item 1 (Poor): Dirty', 'Suggestions: More water']);
  });
});

describe("the office's wording", () => {
  it("prints the railway's wording wherever the office left a field empty", () => {
    const t = templateOf({ ac: { title: 'OUR TITLE', intro: '', details: null } }, 'ac');
    expect(t.title).toBe('OUR TITLE');
    expect(t.intro).toBe(FORM_TEXT.ac.intro);
    expect(t.annexure).toBe('ANNEXURE-S4');
    expect(t.details).toEqual(FORM_TEXT.ac.details);
    expect(templateOf(null, 'smc').annexure).toBe('Annexure-S2');
  });
  it('fills {rows}, {max} and {marks} from the table', () => {
    const f = fillForm({ answers: [rating(4), rating(4), rating(4), rating(4), rating(4)] });
    expect(placeholders('Sr 1 to {rows}; max {max}; {marks}', f))
      .toBe('Sr 1 to 5; max 15; Excellent-3, Very Good-2.5, Good-2, Average-1, Poor-0');
  });
});

describe('the feedback on its form', () => {
  const sheet = (entry, rowClass = 'AC') => [{ train_no: '20847', train_name: 'MCTM Udhampur SF Express', linked_train_no: '20848', linked_train_name: 'Durg SF Express',
    journey_date: '2026-12-02', rows: [{ coach_code: 'B3', coach_class: rowClass, days: { 3: [{ id: 'x', answers: [rating(4)], time: '2026-12-04T09:20:00Z', ...entry }] } }] }];
  it('carries its form, the office wording and the table', () => {
    const [it] = formItems(sheet({}), 'auto', { settings: { ac: { title: 'X' } } });
    expect(it.formKey).toBe('ac');
    expect(it.form.title).toBe('X');
    expect(it.filled.max).toBe(3);
    expect(formItems(sheet({}), 'auto', { smcStation: true })[0].formKey).toBe('smc');
    expect(formItems(sheet({}, 'SL'))[0].formKey).toBe('nac');
  });
  it('writes the train the feedback was taken on, not both trains of the round trip', () => {
    const [it] = formItems(sheet({ leg_train_no: '20848', leg_train_name: 'Durg SF Express' }));
    expect(detailValue('train_no', it, false)).toBe('20848');
  });
  it('falls back to both trains for a sheet stored before the server named it', () => {
    const [it] = formItems(sheet({}));
    expect(detailValue('train_no', it, false)).toBe('20847 / 20848');
  });
  it('leaves the passenger out of railway feedback, and writes the official in capitals', () => {
    const [it] = formItems(sheet({ passenger_name: 'Asha', official_name: 'Ravi Kumar', pnr_berth_no: 12, pnr_berth_code: 'LB' }));
    expect(detailValue('passenger_name', it, true)).toBe('');
    expect(detailValue('passenger_name', it, false)).toBe('Asha');
    expect(detailValue('official_name', it, true)).toBe('RAVI KUMAR');
    expect(detailValue('coach_berth', it, false)).toBe('B3 / 12 LB');
    expect(detailValue('blank', it, false)).toBe('');
  });
  it('lists every form in Excel with the marks of each item, the total, the maximum and the PSI', () => {
    const items = formItems(sheet({ passenger_name: 'Asha', answers: [rating(4), rating(2, { text: 'Late' })] }));
    const grid = formsListGrid(items, false, 'T');
    const head = grid.head[0];
    const row = grid.body[0];
    expect(row[head.indexOf('Item 1')]).toBe('3 (Excellent)');
    expect(row[head.indexOf('Item 2')]).toBe('2 (Good) — Remarks: Late');
    expect(row[head.indexOf('Total')]).toBe(5);
    expect(row[head.indexOf('Maximum')]).toBe(6);
    expect(row[head.indexOf('Form')]).toBe('ANNEXURE-S4');
  });
  it('the Masters preview: a sample feedback on each form', () => {
    const s = sampleItem('vb');
    expect(s.form.annexure).toBe('ANNEXURE-TS-12');
    expect(s.filled.max).toBe(15);
  });
});
