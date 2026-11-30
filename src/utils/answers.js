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

// Whether an answer in the form state (number, array of option numbers, or text) counts as given.
export function isAnswered(v) {
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'string') return v.trim().length > 0;
  return v !== undefined && v !== null;
}

// Form state { question_id: answer } -> the request's ratings list. Unanswered questions are left out.
export function answersPayload(answers) {
  return Object.entries(answers).filter(([, v]) => isAnswered(v)).map(([question_id, v]) => (
    Array.isArray(v) ? { question_id, choices: [...v].sort((a, b) => a - b) }
      : typeof v === 'string' ? { question_id, text: v.trim() }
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
  if (r.text != null && r.text !== '') return r.text;
  if (Array.isArray(r.choices)) return r.choices.map((c) => q?.options?.[c - 1] ?? `Option ${c}`).join(', ');
  if (r.value == null) return '—';
  if (type === 'choice') return q?.options?.[r.value - 1] ?? `Option ${r.value}`;
  if (!bank) return String(r.value);
  return bank.option_labels?.[r.value - bank.scale_min] ?? `${r.value} / ${bank.scale_max}`;
}
