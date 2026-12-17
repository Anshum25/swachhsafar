// Journey summary counts (GET /journeys/{id}/summary) as the journey and feedback cards show them.

// A journey summary count as done/required, the way Inspections reads (130/7296): attendance is every stage for
// everyone allotted, feedback Train Master's number. Just the count when there is no required number (feedback
// without a target) or the summary comes from a server or device that does not give one.
export function doneOf(s, done, required, plain) {
  if (!s) return '—';
  if (Number.isFinite(s[done]) && Number.isFinite(s[required])) return `${s[done]}/${s[required]}`;
  return String(s[done] ?? s[plain] ?? 0);
}
