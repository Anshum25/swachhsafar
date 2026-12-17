// Train Master > inspections: rounds, inspections per round, and whether the rounds are day-wise.
//   Not day-wise: each round is taken on the going journey and again on the return, so the grid has twice the
//   rounds as columns, going first: "Round 1 Down, Round 2 Down, Round 1 Up, Round 2 Up" when Train Master calls
//   the originating train Down (the default), "Round 1 Up ... Round 1 Down ..." otherwise (utils/direction.js)
//   (trains.inspection_columns = rounds x 2). Every column is open while the journey runs.
//   Day-wise: the rounds are taken on each operational day, "Day 1 · R1, Day 1 · R2, Day 2 · R1 ..."
//   (inspection_columns = rounds per day); only today's columns are open, the other days are locked.
//   Inspections are the rows of every column, each with a Before and an After cell (inspection_rounds_per_day).
// An inspection record's `day` is its column. A train saved before rounds-as-columns has no
// inspection_columns and keeps the older grid: a column per operational day when day-wise, otherwise one.
// Server: services/inspections.py (inspection_days, column_day, column_is_open).
import { legHead, legName } from './direction.js';

export const MAX_COLUMNS = 20;
export const MAX_ROUNDS = MAX_COLUMNS / 2;
export const MAX_INSPECTIONS = 100;
export const MAX_GRID_COLUMNS = 30; // an inspection's day (its column) is at most 30

// The form's values: { daywise, rounds, inspections }. An older train opens at one round with its inspections.
export function initialInspection(train) {
  if (!train) return { daywise: false, rounds: 1, inspections: 1 };
  const cols = train.inspection_columns;
  return {
    daywise: !!train.daywise,
    rounds: cols ? (train.daywise ? cols : Math.max(1, Math.ceil(cols / 2))) : 1,
    inspections: train.inspection_rounds_per_day || 1,
  };
}

// trains.inspection_columns for the form's values.
export const columnsOf = ({ daywise, rounds }) => (daywise ? rounds : rounds * 2);
// Columns of the whole grid for the form's values and the train's operational days.
export const formGridColumns = (x, operationalDays) => (x.daywise ? x.rounds * (operationalDays || 1) : x.rounds * 2);

const wholeIn = (v, max) => (Number.isInteger(v) && v >= 1 && v <= max ? null : `Enter a whole number from 1 to ${max}.`);

// An error message per field, null when valid. Day-wise, days x rounds must fit MAX_GRID_COLUMNS.
export function inspectionErrors(x, operationalDays = 1) {
  let rounds = wholeIn(x.rounds, MAX_ROUNDS);
  if (!rounds && x.daywise && formGridColumns(x, operationalDays) > MAX_GRID_COLUMNS) {
    rounds = `Day-wise: ${operationalDays} days × ${x.rounds} rounds is more than ${MAX_GRID_COLUMNS} columns.`;
  }
  return { rounds, inspections: wholeIn(x.inspections, MAX_INSPECTIONS) };
}

// ---- the grid of a journey (or train) -------------------------------------------------------------------

export const roundColumns = (j) => !!j?.inspection_columns;
export const gridColumns = (j) => (roundColumns(j)
  ? j.inspection_columns * (j.daywise ? j.operational_days || 1 : 1)
  : (j.daywise ? j.operational_days : 1));

// Where a column sits: { day, round, leg } -- leg 'up' / 'down' for going / return rounds (not day-wise), whatever
// Train Master calls them (legName).
export function columnInfo(j, c) {
  if (!roundColumns(j)) return { day: c, round: null, leg: null };
  const n = j.inspection_columns;
  if (j.daywise) return { day: Math.floor((c - 1) / n) + 1, round: ((c - 1) % n) + 1, leg: null };
  const half = Math.ceil(n / 2);
  return c <= half ? { day: null, round: c, leg: 'up' } : { day: null, round: c - half, leg: 'down' };
}

// The journey day a column belongs to (day-wise), else null.
export const columnDay = (j, c) => (j.daywise ? columnInfo(j, c).day : null);

export function columnLabel(j, c) {
  const { day, round, leg } = columnInfo(j, c);
  if (!roundColumns(j)) return `Day ${day}`;
  if (j.daywise) return `Day ${day} · R${round}`;
  return `Round ${round} ${legName(j, leg === 'down')}`;
}

// One slot: column + row, in full and short (tables).
export const slotLabel = (j, c, row) => (roundColumns(j) ? `${columnLabel(j, c)} · Inspection ${row}` : `Day ${c} · Round ${row}`);
export function shortSlot(j, c, row) {
  if (!roundColumns(j)) return `D${c} · R${row}`;
  const { day, round, leg } = columnInfo(j, c);
  if (j.daywise) return `D${day} R${round} · I${row}`;
  return `R${round} ${legHead(j, leg === 'down').arrow} · I${row}`;
}

// A line for lists: "2 rounds up + down · 3 inspection(s) each".
export function inspectionSummary(j) {
  if (!roundColumns(j)) return `${j.inspection_rounds_per_day} round(s)${j.daywise ? '/day' : ''}`;
  const rounds = j.daywise ? `${j.inspection_columns} round(s)/day` : `${Math.ceil(j.inspection_columns / 2)} round(s) up + down`;
  return `${rounds} · ${j.inspection_rounds_per_day} inspection(s) each`;
}

// An inspection is Done once the server has it and a Draft while it is only on this device (waiting to be sent, or
// not accepted yet). Nobody verifies or rejects inspections, so an older record's review is not shown.
const NOT_SENT = ['pending', 'rejected', 'conflict'];
export const inspectionStatus = (r) => (NOT_SENT.includes(r.sync_status) ? { label: 'Draft', tone: 'amber' } : { label: 'Done', tone: 'green' });
