// Train Master > inspections: how many rounds and how many inspections in each round.
//   Rounds are the grid's columns, labelled "Round 1, Round 2 ...". Each round is taken going and again on
//   the return, so the grid has twice the rounds as columns (trains.inspection_columns).
//   Inspections are the rows of every round, one under the other, each with a Before and an After cell
//   (trains.inspection_rounds_per_day).
// An inspection record's `day` is then its round column. A train saved before this has no
// inspection_columns and keeps the older grid: a column per operational day when day-wise, otherwise one.
// The server allows 1-20 of each (backend schemas/trains.py), so at most 10 rounds.
export const MAX_COLUMNS = 20;
export const MAX_ROUNDS = MAX_COLUMNS / 2;
export const MAX_INSPECTIONS = 20;

// The numbers the form opens with. An older train opens at one round with its inspections as the rows.
export function initialInspection(train) {
  if (!train) return { rounds: 1, inspections: 1 };
  return {
    rounds: train.inspection_columns ? Math.max(1, Math.ceil(train.inspection_columns / 2)) : 1,
    inspections: train.inspection_rounds_per_day || 1,
  };
}

export const columnsOf = ({ rounds }) => rounds * 2;

const wholeIn = (v, max) => (Number.isInteger(v) && v >= 1 && v <= max ? null : `Enter a whole number from 1 to ${max}.`);

// { rounds, inspections }: an error message per field, null when valid.
export const inspectionErrors = ({ rounds, inspections }) => ({
  rounds: wholeIn(rounds, MAX_ROUNDS),
  inspections: wholeIn(inspections, MAX_INSPECTIONS),
});

// ---- the grid of a journey (or train) -------------------------------------------------------------------

export const roundColumns = (j) => !!j?.inspection_columns;
export const gridColumns = (j) => j.inspection_columns || (j.daywise ? j.operational_days : 1);
export const columnLabel = (j, n) => (roundColumns(j) ? `Round ${n}` : `Day ${n}`);
// One slot: column + row. Short form for tables.
export const slotLabel = (j, day, round) => (roundColumns(j) ? `Round ${day} · Inspection ${round}` : `Day ${day} · Round ${round}`);
export const shortSlot = (j, day, round) => (roundColumns(j) ? `R${day} · I${round}` : `D${day} · R${round}`);
// "2 rounds × 2 (4 columns) · 3 inspections each" style summary for lists.
export function inspectionSummary(j) {
  if (roundColumns(j)) return `${j.inspection_columns} round columns · ${j.inspection_rounds_per_day} inspection(s) each`;
  return `${j.inspection_rounds_per_day} round(s)${j.daywise ? '/day' : ''}`;
}
