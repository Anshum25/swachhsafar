// Train Master > inspections: two ways to say how many inspection rounds a journey has. Both store the same
// thing -- trains.inspection_rounds_per_day as the journey's total, not day-wise -- and the Inspection screen
// lists that many rounds one under the other (one row per round, one column):
//   'each_way': rounds on the going leg, the same again on the return -> total = rounds x 2;
//   'total':    the total as typed.
// The server allows 1-20 rounds (backend schemas/trains.py), so each way takes at most 10.
export const MAX_ROUNDS = 20;
export const INSPECTION_MODES = [
  { value: 'each_way', label: 'Rounds each way', hint: 'Going + return: the total is double' },
  { value: 'total', label: 'Total inspections', hint: 'Exactly this many, listed one under the other' },
];

// The mode and number the form opens with. Nothing is stored about which way was used: an even total opens as
// rounds each way, an odd one as a total. A day-wise train (no longer offered) opens as its whole total --
// days x per day, capped at the maximum -- so saving it keeps the number of inspections.
export function initialInspection(train) {
  if (!train) return { mode: 'each_way', value: 1 };
  const total = train.daywise
    ? Math.min(MAX_ROUNDS, (train.operational_days || 1) * (train.inspection_rounds_per_day || 1))
    : train.inspection_rounds_per_day || 1;
  return !train.daywise && total % 2 === 0 ? { mode: 'each_way', value: total / 2 } : { mode: 'total', value: total };
}

export const totalRounds = ({ mode, value }) => (mode === 'each_way' ? value * 2 : value);

// null = valid.
export function inspectionError({ mode, value }) {
  const max = mode === 'each_way' ? MAX_ROUNDS / 2 : MAX_ROUNDS;
  if (!Number.isInteger(value) || value < 1 || value > max) return `Enter a whole number from 1 to ${max}.`;
  return null;
}

// Switching the way of entering keeps the total where it can: 3 each way becomes a total of 6, a total of 6
// becomes 3 each way (an odd total rounds up, and an invalid number falls back to 1).
export function switchMode(current, mode) {
  if (current.mode === mode) return current;
  const total = inspectionError(current) ? 1 : totalRounds(current);
  return mode === 'each_way'
    ? { mode, value: Math.min(MAX_ROUNDS / 2, Math.max(1, Math.ceil(total / 2))) }
    : { mode, value: total };
}
