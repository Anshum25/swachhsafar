// A journey's attendance stages (backend services/trains.attendance_plan): the train's configured attendance
// stations in route order, or a configured number of attendances, half going out and half coming back, each with
// the name Train Master gave it. A train with no station-wise configuration -- and every journey
// synced before it existed -- has the original five stages, so old records keep reading as they did.

export const LEGACY_STAGES = Object.freeze([
  { stage: 1, kind: 'source', label: 'Source', station_code: null, station_name: null },
  { stage: 2, kind: 'enroute', label: 'Enroute 1', station_code: null, station_name: null },
  { stage: 3, kind: 'destination', label: 'Destination', station_code: null, station_name: null },
  { stage: 4, kind: 'enroute', label: 'Enroute 2', station_code: null, station_name: null },
  { stage: 5, kind: 'end', label: 'End', station_code: null, station_name: null },
]);

// Short captions under the legacy stage icons (the original reference design).
const LEGACY_SHORT = { source: 'Source', enroute: 'Enroute', destination: 'DEST', end: 'END' };

function parse(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value) {
    try {
      const v = JSON.parse(value);
      return Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  }
  return null;
}

// The stages of a journey (JourneyOut or a local row whose attendance_stages is JSON text).
export function stagesOf(journey) {
  const stages = parse(journey?.attendance_stages);
  return stages?.length ? stages : LEGACY_STAGES;
}

export function stageInfo(stages, stage) {
  return stages.find((s) => s.stage === stage) ?? { stage, kind: null, label: `Stage ${stage}`, station_code: null, station_name: null };
}

// What a record or cell is called: the label it was saved with, else the journey's stage name.
export const stageLabel = (stages, stage, saved) => saved || stageInfo(stages, stage).label;

// A stage's own default name (Source, Enroute 2, Return source, End ...), as opposed to one Train Master gave it.
const DEFAULT_LABEL = /^(?:(?:Return )?(?:source|enroute(?: \d+)?|destination)|end)$/i;

// The caption under a stage icon: a station's name, the name Train Master gave it, or the legacy short caption.
// A stage of the way back is marked with ↩, so Ahmedabad going out and Ahmedabad coming back read apart.
export function stageCaption(s) {
  if (s.kind === 'stage') return String(s.stage);
  const named = !s.station_code && s.label && !DEFAULT_LABEL.test(s.label);
  const back = s.leg === 2 && (s.kind !== 'end' || named) ? '↩ ' : '';
  if (s.station_code) return back + (s.kind === 'source' ? 'Source' : s.kind === 'end' ? 'End' : (s.station_name || s.station_code));
  if (named) return back + s.label;
  return back + (LEGACY_SHORT[s.kind] ?? s.label);
}

// A number of attendances without stations (backend services/trains.leg_split): half going out with the train,
// half coming back with its return train; the extra one of an odd number goes out.
export function legSplit(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  const up = Math.ceil(n / 2);
  return [up, n - up];
}

// The default names of one leg's attendances (backend services/trains._leg_defaults): Source, Enroute 1 ..,
// Destination going out; Return source, Return enroute 1 .., End coming back. One enroute is plain "Enroute".
export function legDefaultNames(n, back) {
  if (!(n > 0)) return [];
  const [first, mid, last] = back ? ['Return source', 'Return enroute', 'End'] : ['Source', 'Enroute', 'Destination'];
  if (n === 1) return [first];
  const middle = n - 2;
  return [first, ...Array.from({ length: middle }, (_, i) => (middle === 1 ? mid : `${mid} ${i + 1}`)), last];
}

// Train Master's names for `count` attendances, as the two legs' lists the form edits: { up, down }, each as
// long as its leg, '' where the default name is kept. `names` is the train's attendance_stage_names.
export function namesByLeg(count, names) {
  const [up, down] = legSplit(count);
  const list = Array.isArray(names) && names.length === up + down ? names : [];
  const at = (i) => list[i] ?? '';
  return { up: Array.from({ length: up }, (_, i) => at(i)), down: Array.from({ length: down }, (_, i) => at(up + i)) };
}

// The legs' lists resized for a new number, keeping what was typed in each leg's places.
export function resizeNames(count, legs) {
  const [up, down] = legSplit(count);
  const fit = (xs, n) => Array.from({ length: n }, (_, i) => xs?.[i] ?? '');
  return { up: fit(legs?.up, up), down: fit(legs?.down, down) };
}

// What is sent as attendance_stage_names: the up names then the down names, blank ones as null; null when
// every attendance keeps its default name.
export function stageNamesPayload(legs) {
  const all = [...(legs?.up ?? []), ...(legs?.down ?? [])].map((n) => String(n ?? '').trim() || null);
  return all.some(Boolean) ? all : null;
}

// A train's selectable attendance stations: every station of its route, first and last included.
export function selectableStations(route) {
  return (parse(route) ?? []).filter((s) => s?.code);
}

// Codes in route order, each once, only those on the route.
export function inRouteOrder(route, codes) {
  const order = new Map(selectableStations(route).map((s, i) => [s.code, i]));
  return [...new Set(codes)].filter((c) => order.has(c)).sort((a, b) => order.get(a) - order.get(b));
}

// How far along the route each attendance stays open (backend services/trains.valid_until_choices): from its
// own station through the next attendance station; the last one, to the end of the route. The next
// attendance station is included so an attendance stays open over the whole leg between the two.
export function validUntilChoices(route, codes, code) {
  const stations = selectableStations(route);
  const start = stations.findIndex((s) => s.code === code);
  if (start < 0) return [];
  const index = (c) => stations.findIndex((s) => s.code === c);
  const later = codes.map(index).filter((i) => i > start);
  return stations.slice(start, later.length ? Math.min(...later) + 1 : stations.length);
}

// Each selected station's window end: the office's choice while it still fits, else the default (the last choice).
export function resolveValidUntil(route, codes, chosen = {}) {
  const out = {};
  for (const code of codes) {
    const choices = validUntilChoices(route, codes, code);
    if (!choices.length) continue;
    out[code] = choices.some((s) => s.code === chosen?.[code]) ? chosen[code] : choices[choices.length - 1].code;
  }
  return out;
}

// The most attendances a train can ask for (backend MAX_ATTENDANCE_STATIONS).
export const MAX_ATTENDANCE = 50;
// The longest name an attendance can be given (backend schemas/trains.MAX_STAGE_NAME).
export const MAX_STAGE_NAME = 60;
// Stages of a train whose attendance is not configured (backend services/trains.STANDARD_STAGES): Source,
// Enroute, Destination going out, then Source, Enroute, End coming back.
export const STANDARD_STAGE_COUNT = 6;

// Train Master attendance validation; null = valid. An empty count means the six standard stages. The count is
// the whole round trip: the stations going out (`codes`, on `route`) and coming back (`returnCodes`, on
// `returnRoute`) together.
export function attendanceConfigError({ enabled, count, codes, route, returnCodes = [], returnRoute = null }) {
  if (count === '' || count == null) return enabled ? 'Enter the number of attendances first.' : null;
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1) return 'The number of attendances must be a positive whole number.';
  if (n > MAX_ATTENDANCE) return `At most ${MAX_ATTENDANCE} attendances.`;
  if (!enabled) return null;
  const available = selectableStations(route).length;
  if (!available) return "Load the train's route to choose stations.";
  const back = returnCodes ?? [];
  if (n - back.length > available) return `The route has only ${available} stations.`;
  if (new Set(codes).size !== codes.length) return 'A station can be selected only once.';
  if (new Set(back).size !== back.length) return 'A station can be selected only once on the way back.';
  if (inRouteOrder(route, codes).length !== codes.length) return "Selected stations must be on this train's route.";
  if (back.length && inRouteOrder(returnRoute, back).length !== back.length) return "Return stations must be on the return train's route.";
  const picked = codes.length + back.length;
  if (picked !== n) {
    return back.length ? `Select exactly ${n} stations going and coming back together (${picked} selected).`
      : `Select exactly ${n} stations (${picked} selected).`;
  }
  return null;
}

// When a stage stops being markable, as epoch ms, or null when it has none. The stage carries a clock and
// a day offset rather than a moment (backend services/trains._closing_times), so it reads against the day
// this journey's train leaves. Dates are India time, as everywhere else in the app.
export function stageClosesAt(journeyDate, stage) {
  const clock = stage?.closes_time;
  const day = stage?.closes_day;
  if (!clock || !day || !journeyDate) return null;
  const [y, m, d] = String(journeyDate).slice(0, 10).split('-').map(Number);
  const [hh, mm] = clock.split(':').map(Number);
  if ([y, m, d, hh, mm].some((n) => !Number.isFinite(n))) return null;
  // IST is UTC+5:30 the year round, so the moment is built directly rather than through a local-time Date,
  // whose answer would depend on the phone's own time zone.
  return Date.UTC(y, m - 1, d + (day - 1), hh - 5, mm - 30);
}

// Does the way back close the way out (policy attendance_return_closes_going, on by default; backend
// services/trains.returns_close_going)? On: once the return train has left, or a return stage is taken, a going
// stage not taken is gone. Off: each leg keeps its own order and times -- for a train whose return now leaves
// before the going one is done.
export const returnClosesGoing = (policy) => policy?.attendance_return_closes_going !== false;

const legOf = (s) => s?.leg || 1;

// Has the return train left, for a going stage of a round trip (leg_ends_*)?
export function legOver(journeyDate, stage, nowMs = Date.now()) {
  const ends = stageClosesAt(journeyDate, { closes_time: stage?.leg_ends_time, closes_day: stage?.leg_ends_day });
  return ends !== null && nowMs > ends;
}

// Has a later stage taken (or saved) closed this one? The train has gone past it. With the legs judged apart,
// only a later stage on the same leg does (backend services/attendance.closed_by_later).
export function closedByLater(plan, stage, done, policy) {
  const legs = new Map(plan.map((s) => [s.stage, legOf(s)]));
  return [...done].some((d) => d > stage && (returnClosesGoing(policy) || (legs.get(d) ?? 1) === (legs.get(stage) ?? 1)));
}

// Does `stage` wait for the earlier `earlier` to be taken (stage order)? Always, unless the legs are judged
// apart: then only a stage on its own leg (backend services/attendance.waits_for).
export function waitsFor(earlier, stage, plan, policy) {
  if (returnClosesGoing(policy)) return true;
  return legOf(earlier) === legOf(plan.find((s) => s.stage === stage));
}

// The stages open now among `open` (in stage order): the first -- or the first of each leg, with the legs
// judged apart.
export function nextStages(open, policy) {
  if (!open.length) return new Set();
  if (returnClosesGoing(policy)) return new Set([open[0].stage]);
  const firsts = new Map();
  for (const s of open) if (!firsts.has(legOf(s))) firsts.set(legOf(s), s.stage);
  return new Set(firsts.values());
}

// Has the train left the last station this stage stays open at, with the division's grace on top? The grace
// keeps a late train from locking its staff out (backend services/trains.stage_missed says the same).
export function stageMissed(journeyDate, stage, policy, nowMs = Date.now()) {
  // A going stage of a round trip is over once the return train has left (backend services/trains.stage_missed),
  // in either lock mode -- otherwise a destination nobody marked would keep the whole way back locked. Unless the
  // division judges the two legs apart (returnClosesGoing).
  if (returnClosesGoing(policy) && legOver(journeyDate, stage, nowMs)) return true;
  // Locked by position: the clock never misses a stage; the train's position does (routeWindow.trainPosition).
  if (policy?.attendance_lock_by === 'position') return false;
  const closes = stageClosesAt(journeyDate, stage);
  if (closes === null) return false;
  const grace = Number.isFinite(policy?.attendance_missed_grace_hours) ? policy.attendance_missed_grace_hours : 6;
  return nowMs > closes + grace * 3600_000;
}
