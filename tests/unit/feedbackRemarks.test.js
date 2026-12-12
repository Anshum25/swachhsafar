// Remarks on items answered Not attended (backend migration 0069): set per rating question in the question bank;
// the remarks box opens only on Not attended, filling it is optional, and the remark travels with the answer (text)
// to the reports and the railway's printed form.
import { describe, expect, it } from 'vitest';
import { answerText, answersPayload, hasNotAttended, isAnswered, needsRemark, remarkValues, withRemarks } from '../../src/utils/answers.js';
import { fillForm, formFor, paperFill } from '../../src/pages/ops/feedbackForms.js';
import { bankPayload } from '../../src/utils/masterValidation.js';

const FACES = ['Not attended', 'Poor', 'Satisfactory', 'Very Good']; // worst first, values 1..4
const bank = { scale_min: 1, scale_max: 4, option_labels: FACES };
const asks = { id: 'q1', answer_type: 'rating', remarks_on_not_attended: true };
const silent = { id: 'q2', answer_type: 'rating', remarks_on_not_attended: false };

describe('the remarks box', () => {
  it('opens only on Not attended, on a question set to ask for remarks', () => {
    expect(needsRemark(asks, bank, 1)).toBe(true);
    expect(needsRemark(asks, bank, 2)).toBe(false); // Poor
    expect(needsRemark(asks, bank, undefined)).toBe(false); // not answered yet
    expect(needsRemark(silent, bank, 1)).toBe(false);
    expect(needsRemark({ ...asks, answer_type: 'text' }, bank, 1)).toBe(false);
    expect(needsRemark(asks, { scale_min: 1, scale_max: 4, option_labels: ['Poor', 'Average', 'Good', 'Excellent'] }, 1)).toBe(false);
    expect(hasNotAttended(['Very Good', 'Not  attended'])).toBe(true);
    expect(hasNotAttended(['Poor', 'Good'])).toBe(false);
  });

  it('opens on the answers picked in the question bank (e.g. Poor), whatever their names', () => {
    const five = { scale_min: 1, scale_max: 5, option_labels: ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'] };
    const onPoor = { id: 'q3', answer_type: 'rating', remarks_on_values: [1, 2] };
    expect([1, 2, 3, 4, 5].map((v) => needsRemark(onPoor, five, v))).toEqual([true, true, false, false, false]);
    expect(remarkValues({ ...asks, remarks_on_values: [2] }, bank)).toEqual([1, 2]); // Not attended (older setting) and Poor
    expect(needsRemark({ ...onPoor, answer_type: 'choice' }, five, 1)).toBe(false);
    expect(answersPayload(withRemarks({ q3: 1 }, { q3: 'Dirty' }, [onPoor], five))).toEqual([{ question_id: 'q3', value: 1, text: 'Dirty' }]);
  });

  it('sends the remark with its answer; an empty or left-behind remark is not sent', () => {
    const qs = [asks, silent];
    const state = withRemarks({ q1: 1, q2: 1 }, { q1: '  Janitor absent ', q2: 'ignored' }, qs, bank);
    expect(answersPayload(state)).toEqual([
      { question_id: 'q1', value: 1, text: 'Janitor absent' },
      { question_id: 'q2', value: 1 },
    ]);
    expect(answersPayload(withRemarks({ q1: 1 }, { q1: '   ' }, qs, bank))).toEqual([{ question_id: 'q1', value: 1 }]); // optional
    expect(answersPayload(withRemarks({ q1: 3 }, { q1: 'typed, then changed to Satisfactory' }, qs, bank))).toEqual([{ question_id: 'q1', value: 3 }]);
    expect(isAnswered({ value: 1, text: 'x' })).toBe(true);
  });

  it('shows the face and the remark', () => {
    expect(answerText({ value: 1, text: 'Janitor absent' }, bank, asks)).toBe('Not attended — Remarks: Janitor absent');
    expect(answerText({ value: 4, text: null }, bank, asks)).toBe('Very Good');
  });
});

describe('the question bank', () => {
  const form = (labels, q) => ({ name: 'B', audience: 'passenger', option_labels: labels, option_scores: labels.map(() => ''),
    questions: [{ text_en: 'Toilets', text_hi: '', applies_ac: true, applies_non_ac: true, applies_gen: true, required: true, psi_weight: '', options: [], ...q }] });
  it('saves the setting for a rating question when the bank has a Not attended face', () => {
    expect(bankPayload(form(FACES, { answer_type: 'rating', remarks_on_not_attended: true })).questions[0].remarks_on_not_attended).toBe(true);
    expect(bankPayload(form(['Poor', 'Good'], { answer_type: 'rating', remarks_on_not_attended: true })).questions[0].remarks_on_not_attended).toBe(false);
    expect(bankPayload(form(FACES, { answer_type: 'text', remarks_on_not_attended: true })).questions[0].remarks_on_not_attended).toBe(false);
  });
  it('saves the answers picked to ask for remarks, on the bank scale', () => {
    const five = ['Poor', 'Average', 'Good', 'Very Good', 'Excellent'];
    const q = (extra) => bankPayload(form(five, { answer_type: 'rating', ...extra })).questions[0];
    expect(q({ remarks_on_values: [2, 1, 9] })).toMatchObject({ remarks_on_values: [1, 2], remarks_on_not_attended: false });
    expect(q({ remarks_on_values: [] }).remarks_on_values).toBeNull();
    expect(bankPayload(form(FACES, { answer_type: 'rating', remarks_on_values: [1, 2] })).questions[0])
      .toMatchObject({ remarks_on_values: [1, 2], remarks_on_not_attended: true }); // Not attended among them
    expect(bankPayload(form(five, { answer_type: 'text', remarks_on_values: [1] })).questions[0].remarks_on_values).toBeNull();
  });
});

describe('the printed form', () => {
  it('writes the remarks of the items answered Not attended', () => {
    const it_ = { coach_class: 'AC', train_name: 'Express', journey_train: '18237', journey_date: '2026-12-06', coach_code: 'A1' };
    const form = formFor('auto', it_, {});
    const rating = (pick, text) => ({ answer_type: 'rating', question: 'Q', options: ['Very Good', 'Satisfactory', 'Poor', 'Not attended'], picked: [pick], text });
    const filled = fillForm(form, { answers: [rating(0), rating(3, 'Janitor absent'), rating(3)] });
    expect(filled.itemRemarks).toEqual(['Item 2 (Not attended): Janitor absent']);
    expect(filled.remarks).toContain('Item 2 (Not attended): Janitor absent');
    const fill = paperFill({ ...it_, form, filled }, false);
    expect(fill.fields.item_remarks).toBe('Remarks: Item 2 (Not attended): Janitor absent');
    expect(form.paper.layout.fields.some((f) => f.key === 'item_remarks' && f.lines > 1)).toBe(true);
    expect(paperFill({ ...it_, form, filled: fillForm(form, { answers: [rating(0)] }) }, false).fields.item_remarks).toBe('');
  });
});
