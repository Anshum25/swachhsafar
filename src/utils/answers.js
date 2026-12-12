// Question answer types, as on a Google Form (backend schemas/feedback.py AnswerType, migration 0034).
//   rating   — the bank's emoji scale (Poor … Excellent); the only type that counts towards PSI
//   choice   — one of the question's options (radio); stored as value = the 1-based option
//   checkbox — any of the question's options; stored as choices = the 1-based options ticked
//   text     — a written answer; stored as text
export const ANSWER_TYPES = [
  { value: 'rating', label: 'Rating (emoji faces)' },
  { value: 'choice', label: 'Multiple choice (one answer)' },
  { value: 'checkbox', label: 'Checkboxes (many answers)' },
  { value: 'text', label: 'Text answer' },
];

export const answerTypeOf = (q) => q?.answer_type || 'rating';
export const hasOptions = (q) => ['choice', 'checkbox'].includes(answerTypeOf(q));
export const isRatingQuestion = (q) => answerTypeOf(q) === 'rating';

// "Not attended" among a bank's answer faces (Very Good, Satisfactory, Poor, Not attended on the railway's forms).
export const isNotAttended = (label) => String(label ?? '').toLowerCase().replace(/[^a-z]/g, '') === 'notattended';
export const hasNotAttended = (labels) => (labels ?? []).some(isNotAttended);

// The answers (values on the bank's scale) that open a rating question's remarks box: those picked in the question
// bank (remarks_on_values, migration 0070), and the bank's Not attended face on a question set to ask for remarks on
// it (remarks_on_not_attended, migration 0069).
export function remarkValues(q, bank) {
  if (answerTypeOf(q) !== 'rating' || !bank) return [];
  const vals = new Set((q?.remarks_on_values ?? []).map(Number));
  if (q?.remarks_on_not_attended) {
    (bank.option_labels ?? []).forEach((label, i) => { if (isNotAttended(label)) vals.add(bank.scale_min + i); });
  }
  return [...vals].sort((a, b) => a - b);
}

// Whether a rating question asks for remarks with the answer given.
export function needsRemark(q, bank, value) {
  if (!q || value == null) return false;
  return remarkValues(q, bank).includes(value);
}

// The form state with each remark put on its answer: { question_id: { value, text } } for a rating answered Not
// attended on a question that asks for remarks and given one; every other answer as it was. A remark typed and then
// left behind (the answer changed) is dropped.
export function withRemarks(answers, remarks, questions, bank) {
  const byId = new Map((questions ?? []).map((q) => [q.id, q]));
  return Object.fromEntries(Object.entries(answers).map(([id, v]) => {
    const text = String(remarks?.[id] ?? '').trim();
    return [id, text && needsRemark(byId.get(id), bank, v) ? { value: v, text } : v];
  }));
}

// Whether an answer in the form state (number, array of option numbers, text, or { value, text }: a rating with its
// remark) counts as given.
export function isAnswered(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v.value !== undefined && v.value !== null;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'string') return v.trim().length > 0;
  return v !== undefined && v !== null;
}

// Form state { question_id: answer } -> the request's ratings list. Unanswered questions are left out.
export function answersPayload(answers) {
  return Object.entries(answers).filter(([, v]) => isAnswered(v)).map(([question_id, v]) => (
    Array.isArray(v) ? { question_id, choices: [...v].sort((a, b) => a - b) }
      : typeof v === 'string' ? { question_id, text: v.trim() }
        : v && typeof v === 'object' ? { question_id, value: v.value, text: v.text } // a rating with its remark
          : { question_id, value: v }));
}

// A stored answer row (local SQLite: value, choices JSON, answer_text) as the API returns it.
export function answerOut(r) {
  let choices = r.choices ?? null;
  if (typeof choices === 'string') {
    try { choices = JSON.parse(choices); } catch { choices = null; }
  }
  return { question_id: r.question_id, value: r.value ?? null, choices, text: r.text ?? r.answer_text ?? null };
}

// Why an answer does not fit its question (backend services/feedback._answer_problem), or null.
export function answerProblem(bank, q, r) {
  const n = q.options?.length ?? 0;
  switch (answerTypeOf(q)) {
    case 'choice':
      return Number.isInteger(r.value) && r.value >= 1 && r.value <= n ? null : `Pick one of the ${n} options.`;
    case 'checkbox':
      return Array.isArray(r.choices) && r.choices.length && r.choices.every((c) => Number.isInteger(c) && c >= 1 && c <= n)
        && new Set(r.choices).size === r.choices.length ? null : `Tick at least one of the ${n} options.`;
    case 'text':
      return typeof r.text === 'string' && r.text.trim() && r.text.length <= 1000 ? null : 'Write an answer (up to 1000 characters).';
    default:
      return Number.isInteger(r.value) && r.value >= bank.scale_min && r.value <= bank.scale_max
        ? null : `Ratings must be from ${bank.scale_min} to ${bank.scale_max}.`;
  }
}

// Text shown for a submitted answer.
export function answerText(r, bank, q) {
  const type = answerTypeOf(q);
  // A rating with a remark (answered Not attended): the face, then the remark.
  if (type === 'rating' && r.value != null && r.text) return `${answerText({ ...r, text: null }, bank, q)} — Remarks: ${r.text}`;
  if (r.text != null && r.text !== '') return r.text;
  if (Array.isArray(r.choices)) return r.choices.map((c) => q?.options?.[c - 1] ?? `Option ${c}`).join(', ');
  if (r.value == null) return '—';
  if (type === 'choice') return q?.options?.[r.value - 1] ?? `Option ${r.value}`;
  if (!bank) return String(r.value);
  return bank.option_labels?.[r.value - bank.scale_min] ?? `${r.value} / ${bank.scale_max}`;
}
