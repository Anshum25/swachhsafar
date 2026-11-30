// Station activity alerts: tell the crew one halt before a garbage-collection or carriage-watering station.
//
// Each station task carries the halt before it on the leg (backend 0033, device v25). The alert fires when the
// phone's GPS puts the train within ALERT_RADIUS_M of that halt, or, for a halt that is itself a station of the
// activity (prev_is_task), when the train leaves it again. The halt's planned time is a fallback, used only when
// GPS cannot decide: the halt has no known coordinates, or no usable fix for GPS_STALE_MS. While GPS works it
// is trusted, so a late train never gets an early alert.
//
// Pure functions: the Android app runs the same rules natively (SwachhStationAlertsService.kt) so alerts arrive
// with the app closed; a browser runs them through stationAlertsRuntime.js while the app is open. Keep the two
// in step.
import { stationActivityAccess } from './authorization.js';
import { ACTIVITY_LABELS } from '../database/stationActivityRepository.js';

export const ALERT_RADIUS_M = 2000;
export const MAX_FIX_ACCURACY_M = 1500;              // a worse fix decides nothing
export const GPS_STALE_MS = 10 * 60_000;             // no usable fix this long: the timetable takes over
export const WATCH_BEFORE_MS = 3 * 3_600_000;        // watch GPS from 3 h before the halt's planned time...
export const WATCH_AFTER_MS = 12 * 3_600_000;        // ...until 12 h after it (late trains); then the alert lapses
const IST_END_OF_DAY = 'T23:59:59+05:30';

// Planned IST wall time to epoch ms; null when either part is missing.
export function istEpoch(ymd, hhmm) {
  if (!ymd || !hhmm) return null;
  const ms = Date.parse(`${ymd}T${String(hhmm).slice(0, 5)}:00+05:30`);
  return Number.isNaN(ms) ? null : ms;
}

export function metres(a, b) {
  const rad = Math.PI / 180;
  const dp = (b.latitude - a.latitude) * rad, dl = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dl / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const OPEN = new Set(['scheduled', 'active']);
const joinLabels = (labels) => (labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels[0]);

// The alerts this user should get: one per journey, direction and station, for the active, not yet done tasks
// (alertTasks) of open journeys they are crew on and may capture for. `journeys` are hydrated journeys
// (journeyRepository), `tasks` taskOut rows with the prev_* fields. Alerts whose time has lapsed are left out.
export function planAlerts({ me, journeys, tasks, now }) {
  const byId = new Map(journeys.map((j) => [j.id, j]));
  const groups = new Map();
  for (const t of tasks) {
    const j = byId.get(t.journey_id);
    if (!j || !OPEN.has(j.state) || !t.is_active || !t.prev_station_code) continue;
    if (!stationActivityAccess(me, t.activity_type, j).capture) continue;
    const key = `${t.journey_id}:${t.direction}:${t.station_code}`;
    if (!groups.has(key)) groups.set(key, { journey: j, tasks: [] });
    groups.get(key).tasks.push(t);
  }
  const out = [];
  for (const [id, { journey, tasks: group }] of groups) {
    const t = group[0];
    const trigger = group.some((x) => x.prev_is_task) ? 'depart' : 'arrive';
    const time = trigger === 'depart' ? (t.prev_planned_departure ?? t.prev_planned_arrival) : (t.prev_planned_arrival ?? t.prev_planned_departure);
    const fallbackAt = istEpoch(t.prev_planned_date, time);
    const hasPlace = t.prev_latitude != null && t.prev_longitude != null;
    if (fallbackAt == null && !hasPlace) continue; // nothing to go on
    const watchUntil = fallbackAt != null ? fallbackAt + WATCH_AFTER_MS : Date.parse(`${journey.end_date}${IST_END_OF_DAY}`);
    if (now > watchUntil) continue;
    const activities = [...new Set(group.map((x) => x.activity_type))].sort();
    const what = joinLabels(activities.map((a) => ACTIVITY_LABELS[a] ?? a));
    const station = t.station_name || t.station_code;
    const prev = t.prev_station_name || t.prev_station_code;
    out.push({
      id,
      journeyId: journey.id,
      activities,
      taskIds: group.map((x) => x.id),
      stationCode: t.station_code,
      stationName: station,
      prevCode: t.prev_station_code,
      prevName: prev,
      latitude: hasPlace ? t.prev_latitude : null,
      longitude: hasPlace ? t.prev_longitude : null,
      radiusM: ALERT_RADIUS_M,
      trigger,
      fallbackAt,
      watchFrom: fallbackAt != null ? fallbackAt - WATCH_BEFORE_MS : now,
      watchUntil,
      title: `${station} is next: ${what}`,
      body: trigger === 'depart'
        ? `Train ${t.train_no} is leaving ${prev}. Get ready for ${what.toLowerCase()} at ${station}.`
        : `Train ${t.train_no} is reaching ${prev}. Get ready for ${what.toLowerCase()} at ${station}.`,
      url: `#/journeys/${journey.id}/activity/${activities[0]}`,
    });
  }
  return out.sort((a, b) => (a.fallbackAt ?? a.watchUntil) - (b.fallbackAt ?? b.watchUntil));
}

// Whether GPS should be watched for this alert now.
export const watching = (alert, now) => alert.latitude != null && now >= alert.watchFrom && now <= alert.watchUntil;

// A GPS fix: { latitude, longitude, accuracy }. `mem` is this alert's memory ({ seenInside }). Returns whether
// the alert fires now and the memory to keep.
export function onFix(alert, mem, fix) {
  if (alert.latitude == null || !fix || !(fix.accuracy == null || fix.accuracy <= MAX_FIX_ACCURACY_M)) return { fire: false, mem };
  const inside = metres(alert, fix) <= alert.radiusM;
  if (alert.trigger === 'arrive') return { fire: inside, mem: { ...mem, seenInside: mem.seenInside || inside } };
  if (inside) return { fire: false, mem: { ...mem, seenInside: true } };
  return { fire: !!mem.seenInside, mem };
}

// Whether the timetable fallback fires now. `lastFixAt`: when the last usable fix arrived (ms), or null.
export function fallbackDue(alert, lastFixAt, now) {
  if (alert.fallbackAt == null || now < alert.fallbackAt || now > alert.watchUntil) return false;
  if (alert.latitude == null) return true;                     // GPS cannot decide for this halt
  return lastFixAt == null || now - lastFixAt > GPS_STALE_MS;  // GPS has gone quiet
}

// The ids of alerts still worth keeping (not fired, not lapsed): what a runner prunes its memory to.
export const live = (alerts, fired, now) => alerts.filter((a) => !fired.has(a.id) && now <= a.watchUntil);
