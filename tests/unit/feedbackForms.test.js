import { describe, expect, it } from 'vitest';
import {
  FORM_TEXT, columnsOf, detailValue, fillForm, formChoices, formKeyFor, formItems, formsListGrid, placeholders, psiText, sampleItem,
  stationForms, templateOf,
} from '../../src/pages/ops/feedbackForms.js';

const FACES = ['Poor', 'Average', 'Good', 'Very Good', 'Excellent']; // worst first, as the bank stores them
const SCORES = [0, 0.1, 0.2, 0.25, 0.3];
const rating = (pick, extra = {}) => ({ answer_type: 'rating', question: 'Q', options: FACES, scores: SCORES, picked: pick == null ? [] : [pick], text: null, ...extra });

describe('which form a feedback goes on', () => {
  it('SMC in an SMC station; else Vande Bharat by the train name; else AC or Non-AC by the coach', () => {
    expect(formKeyFor('auto', { coach_class: 'AC', train_name: 'Express' }, ['ac', 'smc'])).toBe('smc');
    expect(formKeyFor('auto', { coach_class: 'AC', leg_train_name: 'Vande Bharat Express' })).toBe('vb');
    expect(formKeyFor('auto', { coach_class: 'SL', train_name: 'MAS-MYS VANDEBHARAT' })).toBe('vb');
    expect(formKeyFor('auto', { coach_class: 'AC', train_name: 'Rajdhani' })).toBe('ac');
    expect(formKeyFor('auto', { coach_class: 'SL', train_name: 'Rajdhani' })).toBe('nac');
    expect(formKeyFor('auto', { coach_class: null })).toBe('nac');
  });
  it('the report\'s Form picker overrides it', () => {
    expect(formKeyFor('smc', { coach_class: 'AC' }, ['ac'])).toBe('smc');
    expect(formKeyFor('nac', { coach_class: 'AC' }, ['smc'])).toBe('nac');
  });
  it('takes the next assigned form where its own is not assigned to the station, and none where none is', () => {
    expect(formKeyFor('auto', { coach_class: 'AC', train_name: 'Rajdhani' }, ['nac', 'vb'])).toBe('nac');
    expect(formKeyFor('auto', { coach_class: 'SL', train_name: 'Rajdhani' }, ['vb'])).toBe('vb');
    expect(formKeyFor('auto', { coach_class: 'AC', train_name: 'Vande Bharat' }, ['ac', 'nac'])).toBe('ac');
    expect(formKeyFor('auto', { coach_class: 'AC' }, [])).toBe(null);
  });
  it('a train given the Vande Bharat form prints on it, even in an SMC station; other trains do not, whatever the name', () => {
    expect(formKeyFor('auto', { coach_class: 'AC', train_id: 't1' }, ['vb', 'smc'], ['t1'])).toBe('vb');
    expect(formKeyFor('auto', { coach_class: 'AC', linked_train_id: 't1' }, ['ac', 'vb'], ['t1'])).toBe('vb');
    expect(formKeyFor('auto', { coach_class: 'AC', train_id: 't2' }, ['vb', 'smc'], ['t1'])).toBe('smc');
    expect(formKeyFor('auto', { coach_class: 'AC', train_id: 't2', train_name: 'Vande Bharat' }, ['ac', 'nac', 'vb'], ['t1'])).toBe('ac');
  });
});

describe('the forms assigned to a station', () => {
  it('AC, Non-AC and Vande Bharat everywhere and SMC nowhere until the office assigns them', () => {
    expect(stationForms(null, 'a')).toEqual(['ac', 'nac', 'vb']);
    expect(stationForms({ smc_division_ids: [] }, 'a')).toEqual(['ac', 'nac', 'vb']);
  });
  it('a list names the stations, null is every station', () => {
    const settings = { ac_division_ids: ['a'], nac_division_ids: null, vb_train_ids: [], smc_division_ids: ['b'] };
    expect(stationForms(settings, 'a')).toEqual(['ac', 'nac']);
    expect(stationForms(settings, 'b')).toEqual(['smc']); // Non-AC's every station leaves out the SMC stations
  });
  it('an SMC station offers only Automatic and the SMC form unless ticked on another', () => {
    expect(stationForms({ smc_division_ids: ['s'] }, 's')).toEqual(['smc']);
    expect(stationForms({ smc_division_ids: ['s'] }, 'x')).toEqual(['ac', 'nac', 'vb']);
    expect(stationForms({ smc_division_ids: ['s'], ac_division_ids: ['s'] }, 's')).toEqual(['ac', 'smc']);
    expect(stationForms({ smc_division_ids: null }, 'x')).toEqual(['smc']);
  });
  it('Vande Bharat is offered in the stations of the trains given it', () => {
    const settings = { smc_division_ids: ['s'], vb_train_ids: ['t1'],
      bank_trains: [{ id: 't1', division_id: 's' }, { id: 't2', division_id: 'x' }] };
    expect(stationForms(settings, 's')).toEqual(['vb', 'smc']);
    expect(stationForms(settings, 'x')).toEqual(['ac', 'nac']);
  });
  it('the report offers Automatic and the assigned forms only', () => {
    expect(formChoices(['nac', 'smc']).map((c) => c.value)).toEqual(['auto', 'nac', 'smc']);
  });
});

describe('the table, from the question bank', () => {
  it('a column per face, best first, each worth its score x 10', () => {
    expect(columnsOf([rating(0)]).map((c) => [c.label, c.marks])).toEqual(
      [['Excellent', 3], ['Very Good', 2.5], ['Good', 2], ['Average', 1], ['Poor', 0]],
    );
  });
  it('a remark stays with its row, under the tick', () => {
    const f = fillForm({ answers: [rating(4), rating(0, { text: 'Not cleaned' })] });
    expect(f.rows[1]).toMatchObject({ col: 4, remark: 'Not cleaned' });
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
    expect(formItems(sheet({}), 'auto', { allowed: ['ac', 'smc'] })[0].formKey).toBe('smc');
    expect(formItems(sheet({}), 'auto', { allowed: [] })).toEqual([]);
    const vbSheet = sheet({}).map((x) => ({ ...x, train_id: 't1' }));
    expect(formItems(vbSheet, 'auto', { settings: { vb_train_ids: ['t1'] }, allowed: ['ac', 'vb'] })[0].formKey).toBe('vb');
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
