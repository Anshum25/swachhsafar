import { useEffect, useState } from 'react';
import { useResource, useSession } from '../../app/session.jsx';
import { DivisionPicker, divisionLabel, useDivision } from '../../app/division.jsx';
import { useSave } from './masters/common.jsx';
import { coachText, parseCoaches } from '../../utils/coaches.js';
import CoachBreakdown from '../../components/CoachBreakdown.jsx';
import { MAX_INSPECTIONS, MAX_ROUNDS, columnsOf, formGridColumns, initialInspection, inspectionErrors, inspectionSummary } from '../../utils/inspectionRounds.js';
import {
  MAX_ATTENDANCE, MAX_STAGE_NAME, STANDARD_STAGE_COUNT, attendanceConfigError, inRouteOrder, legDefaultNames, legSplit, namesByLeg,
  resizeNames, resolveValidUntil, selectableStations, stageNamesPayload, validUntilChoices,
} from '../../utils/attendanceStages.js';
import QuestionBanks from './masters/QuestionBanks.jsx';
import TrainQuestionBanks from './masters/TrainQuestionBanks.jsx';
import { Categories, Departments } from './masters/ComplaintMasters.jsx';
import InventoryItems from './masters/InventoryItems.jsx';
import WorkLocations from './masters/WorkLocations.jsx';
import DivisionPolicy from './masters/DivisionPolicy.jsx';
import ReportHeader from './masters/ReportHeader.jsx';
import FeedbackForms from './masters/FeedbackForms.jsx';
import Users, { RowMenu } from './masters/Users.jsx';
import { useNotify } from '../../app/Layout.jsx';
import Clients from './masters/Clients.jsx';
import Divisions from './masters/Divisions.jsx';
import OfficeSetupSection from './masters/OfficeSetup.jsx';
import RolePermissions from './masters/RolePermissions.jsx';
import UserProfile from './masters/UserProfile.jsx';
import StationActivities, { showsStationActivities } from './masters/StationActivities.jsx';
import { MastersMobileNav } from './masters/MastersNav.jsx';
import { usesDivisionFilter, visibleSections } from './masters/sections.js';
import { Badge, ConfirmDialog, DataState, Dialog, ErrorNote, Field, PageHeader, Panel, Segmented, SubmitBar, Table } from '../../components/ui.jsx';
import {
  BulkRefreshButton, FEEDBACK_DEFAULTS, FeedbackSettings, ScheduleBadge, TrainTimetable, feedbackFields, feedbackTargetText, routeText,
} from './masters/TrainTimetable.jsx';
import { PlusIcon } from '../../components/Icons.jsx';

// Train Master > Attendance Configuration: how many attendances, and optionally which stations -- for the whole
// round trip: going out on the train's route (RailRadar schedule, first and last included) and coming back on its
// return train's route. Journeys get exactly those stations in route order, the way back after the way out, or
// that many attendances, half going out and half coming back (the extra one of an odd number going out), each
// named here or keeping its default name; a train left unconfigured has the six standard stages (Source, Enroute,
// Destination, and Source, Enroute, End coming back). Set once on the train, it covers every journey of the round
// trip with its return train. Journeys where attendance has started keep the stages they had (backend
// services/trains.refresh_journey_plans).
function AttendanceConfig({ train, value, onChange, route, onRoute }) {
  const { api } = useSession();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const stations = selectableStations(route);
  const backStations = selectableStations(value.returnRoute);
  const count = Number(value.count);
  const countOk = value.count !== '' && Number.isInteger(count) && count > 0;
  const full = countOk && value.codes.length + value.returnCodes.length >= count;
  const problem = attendanceConfigError({ ...value, route });
  const [up, down] = legSplit(countOk ? count : 0);
  const trainNo = train?.train_no ? ` (${train.train_no})` : '';
  const returnNo = value.returnTrainNo ? ` (${value.returnTrainNo})` : '';
  const setCount = (raw) => {
    const n = raw === '' ? '' : Number(raw);
    onChange({ ...value, count: n, names: resizeNames(Number.isInteger(n) && n > 0 && n <= MAX_ATTENDANCE ? n : 0, value.names) });
  };

  async function loadRoute() {
    setLoading(true);
    setError(null);
    try {
      const t = await api.post(`/trains/${train.id}/route`, {});
      onRoute(t.route_stations ?? []);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }
  const toggle = (code, on) => onChange({ ...value, codes: on ? inRouteOrder(route, [...value.codes, code]) : value.codes.filter((c) => c !== code) });
  const toggleBack = (code, on) => onChange({
    ...value, returnCodes: on ? inRouteOrder(value.returnRoute, [...value.returnCodes, code]) : value.returnCodes.filter((c) => c !== code),
  });

  return (
    <fieldset className="space-y-3 rounded-2xl p-3 ring-1 ring-line">
      <legend className="px-1 text-sm font-semibold text-ink">Attendance Configuration</legend>
      <Field label="Number of attendances"
        hint={value.enabled ? 'For the whole trip: the stations going out and coming back together, each in route order.'
          : value.count === '' ? 'Leave empty for the six standard stages: Source, Enroute, Destination, then Source, Enroute, End on the way back.'
            : countOk ? `Staff mark attendance ${count} times over the round trip: ${up} going out${trainNo}${down ? ` and ${down} coming back${returnNo}` : ''}.`
              : null}>
        <input type="number" min={1} max={MAX_ATTENDANCE} step={1} inputMode="numeric" className="input sm:max-w-40" placeholder="6 (standard)"
          value={value.count} onChange={(e) => setCount(e.target.value)} />
      </Field>
      {countOk && count <= MAX_ATTENDANCE && !value.enabled && value.namesKnown && (
        <StageNames names={value.names} onChange={(names) => onChange({ ...value, names })}
          upTitle={`Going out${trainNo}`} downTitle={`Coming back${returnNo}`} />
      )}
      <label className={`flex items-center gap-2 text-sm ${countOk && train ? '' : 'opacity-50'}`}>
        <input type="checkbox" checked={value.enabled} disabled={!train || (!countOk && !value.enabled)}
          onChange={(e) => onChange({ ...value, enabled: e.target.checked })} />
        Configure station-wise attendance
      </label>
      {!train && <p className="text-xs text-muted">Create the train first; its route is then read so stations can be chosen.</p>}
      {value.enabled && (
        <>
          <ErrorNote error={error} />
          {!stations.length ? (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="text-muted">This train's route has not been read yet.</span>
              <button type="button" className="btn-secondary" disabled={loading} onClick={loadRoute}>{loading ? 'Loading route…' : 'Load route'}</button>
            </div>
          ) : (
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-600" aria-live="polite">
                  Going out{train?.train_no ? ` (${train.train_no})` : ''} · {value.codes.length + value.returnCodes.length} of {Number.isInteger(count) && count > 0 ? count : '?'} stations selected
                </p>
                <button type="button" className="btn-link text-xs" disabled={loading} onClick={loadRoute}>{loading ? 'Loading…' : 'Reload route'}</button>
              </div>
              <ul className="grid max-h-64 gap-1 overflow-y-auto rounded-xl p-1 ring-1 ring-slate-200 sm:grid-cols-2" aria-label="Route stations">
                {stations.map((st, i) => {
                  const on = value.codes.includes(st.code);
                  return (
                    <li key={st.code}>
                      <label className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${!on && full ? 'opacity-50' : ''}`}>
                        <input type="checkbox" className="h-4.5 w-4.5" checked={on} disabled={!on && full}
                          onChange={(e) => toggle(st.code, e.target.checked)} />
                        <span className="w-6 shrink-0 text-right text-xs text-slate-400">{i + 1}</span>
                        <span className="min-w-0 flex-1 truncate">{st.name}</span>
                        <span className="shrink-0 text-xs text-slate-500">{st.code}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {value.returnKnown && (backStations.length ? (
                <div className="mt-3">
                  <p className="mb-1.5 text-xs font-medium text-slate-600">
                    Coming back{value.returnTrainNo ? ` (${value.returnTrainNo})` : ''} · {value.returnCodes.length} selected
                  </p>
                  <ul className="grid max-h-64 gap-1 overflow-y-auto rounded-xl p-1 ring-1 ring-slate-200 sm:grid-cols-2" aria-label="Return route stations">
                    {backStations.map((st, i) => {
                      const on = value.returnCodes.includes(st.code);
                      return (
                        <li key={st.code}>
                          <label className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${!on && full ? 'opacity-50' : ''}`}>
                            <input type="checkbox" className="h-4.5 w-4.5" checked={on} disabled={!on && full}
                              onChange={(e) => toggleBack(st.code, e.target.checked)} />
                            <span className="w-6 shrink-0 text-right text-xs text-slate-400">{i + 1}</span>
                            <span className="min-w-0 flex-1 truncate">↩ {st.name}</span>
                            <span className="shrink-0 text-xs text-slate-500">{st.code}</span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted">No return train with a known route: attendance ends with this train. Its return train is linked when the timetable is read.</p>
              ))}
            </div>
          )}
        </>
      )}
      {value.enabled && value.windows && stations.length > 0 && (
        <AttendanceWindows route={route} codes={value.codes} until={value.until} onChange={(until) => onChange({ ...value, until })}
          title={value.returnKnown && value.returnCodes.length ? `Attendance window · going out${trainNo}` : 'Attendance window'} />
      )}
      {value.enabled && value.returnWindows && value.returnKnown && backStations.length > 0 && value.returnCodes.length > 0 && (
        <AttendanceWindows route={value.returnRoute} codes={value.returnCodes} until={value.returnUntil} back
          first={inRouteOrder(route, value.codes).length + 1} title={`Attendance window · coming back${returnNo}`}
          onChange={(returnUntil) => onChange({ ...value, returnUntil })} />
      )}
      {problem && <p className="text-xs font-medium text-amber-700" role="status">{problem}</p>}
    </fieldset>
  );
}

// Train Master > Attendance Configuration > names: one box per attendance, the up ones and the down ones side by
// side, each showing its default name until one is typed. Saved once on the train for the whole round trip.
function StageNames({ names, onChange, upTitle, downTitle }) {
  const legs = [['up', upTitle, false], ['down', downTitle, true]].filter(([k]) => names[k].length);
  let n = 0;
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium text-slate-600">Attendance names</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {legs.map(([k, title, back]) => {
          const defaults = legDefaultNames(names[k].length, back);
          return (
            <div key={k} className="rounded-xl p-2 ring-1 ring-slate-200">
              <p className="mb-1.5 text-xs font-semibold text-ink">{back ? '↩ ' : ''}{title}</p>
              <ol className="space-y-1.5" aria-label={title}>
                {names[k].map((name, i) => {
                  n += 1;
                  return (
                    <li key={i} className="flex items-center gap-2">
                      <span className="w-6 shrink-0 text-right text-xs text-slate-400">{n}</span>
                      <input className="input h-9 min-w-0 flex-1" maxLength={MAX_STAGE_NAME} placeholder={defaults[i]}
                        aria-label={`Attendance ${n} name`} value={name}
                        onChange={(e) => onChange({ ...names, [k]: names[k].map((x, j) => (j === i ? e.target.value : x)) })} />
                    </li>
                  );
                })}
              </ol>
            </div>
          );
        })}
      </div>
      <p className="mt-1 text-xs text-muted">Leave a box empty to keep the name shown in it. Staff see these names when they mark attendance.</p>
    </div>
  );
}

// Train Master > Attendance Configuration > Attendance window: for each selected station, the station it opens
// at (the one selected) and how far along the route it stays open. Only the opening station is shown to staff.
// With `back`, the same for the way back on the return train's route, numbered on from `first`.
function AttendanceWindows({ route, codes, until, onChange, title = 'Attendance window', back = false, first = 1 }) {
  const ordered = inRouteOrder(route, codes);
  const resolved = resolveValidUntil(route, ordered, until);
  const stations = selectableStations(route);
  const nameOf = (code) => stations.find((s) => s.code === code)?.name ?? code;
  // The window's two ends whose location the server does not know (route_stations[].located === false).
  const unlocated = (code, end) => [...new Set([code, end])].filter((c) => stations.find((s) => s.code === c)?.located === false);
  if (!ordered.length) return null;
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium text-slate-600">{title}</p>
      <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted">
            <tr><th className="px-2 py-1.5 font-medium">Attendance</th><th className="px-2 py-1.5 font-medium">Opens at</th><th className="px-2 py-1.5 font-medium">Valid until</th></tr>
          </thead>
          <tbody>
            {ordered.map((code, i) => (
              <tr key={code} className="border-t border-slate-100">
                <td className="whitespace-nowrap px-2 py-1.5">Attd {first + i}</td>
                <td className="px-2 py-1.5">{back ? '↩ ' : ''}{nameOf(code)} <span className="text-xs text-slate-500">{code}</span>
                  {unlocated(code, resolved[code]).length > 0 && (
                    <span className="block text-xs text-amber-700">Location not known for {unlocated(code, resolved[code]).join(', ')}: checked from the nearest known station.</span>
                  )}
                </td>
                <td className="px-2 py-1.5">
                  <select className="input min-w-40" aria-label={`Attd ${first + i} valid until`} value={resolved[code] ?? ''}
                    onChange={(e) => onChange({ ...until, [code]: e.target.value })}>
                    {validUntilChoices(route, ordered, code).map((st) => <option key={st.code} value={st.code}>{st.name} ({st.code})</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-xs text-muted">Each attendance can be taken from its station until the station chosen here, never past the next attendance station.</p>
    </div>
  );
}

// Optional train times; journeys copy them (and follow later edits unless given their own).
const TIMES = [['start_time', 'Start time'], ['end_time', 'End time'], ['return_start_time', 'Return start time'], ['return_end_time', 'Return end time']];

function TrainForm({ train, divisionId, onClose, onSaved }) {
  const { api } = useSession();
  const save = useSave(onSaved);
  const [fb, setFb] = useState(() => FEEDBACK_DEFAULTS(train));
  const [f, setF] = useState({
    train_no: train?.train_no ?? '', name: train?.name ?? '', operational_days: train?.operational_days ?? 2,
    inspection_rounds_per_day: train?.inspection_rounds_per_day ?? 1, before_inspection_enabled: train?.before_inspection_enabled ?? false,
    after_inspection_enabled: train?.after_inspection_enabled ?? true, daywise: train?.daywise ?? false, coaches: train ? coachText(train.coaches) : '',
    // What the originating train is called (utils/direction.js): Down unless Train Master says Up.
    outbound_down: train?.outbound_down ?? true,
    ...Object.fromEntries(TIMES.map(([k]) => [k, train?.[k]?.slice(0, 5) ?? ''])),
  });
  // Inspections: rounds are the grid's columns -- up and down (going + return), or day-wise on each
  // operational day -- and inspections the rows of each (utils/inspectionRounds.js).
  const [insp, setInsp] = useState(() => initialInspection(train));
  const inspErrors = inspectionErrors(insp, f.operational_days);
  const inspError = inspErrors.rounds || inspErrors.inspections;
  const setInspField = (k) => (e) => setInsp((x) => ({ ...x, [k]: Number(e.target.value) }));
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'number' ? Number(e.target.value) : e.target.value }));
  const configured = !!train?.attendance_station_count;
  const directionKnown = !train || 'outbound_down' in train;
  const [route, setRoute] = useState(train?.route_stations ?? []);
  const [att, setAtt] = useState({
    enabled: !!train?.attendance_station_codes?.length, count: train?.attendance_station_count ?? '',
    codes: train?.attendance_station_codes ?? [],
    // The way back: offered only when this train came from a server that knows it (not an older cached copy).
    returnKnown: !!train && 'attendance_return_station_codes' in train,
    returnCodes: train?.attendance_return_station_codes ?? [],
    returnRoute: train?.return_route_stations ?? [],
    returnTrainNo: train?.return_train_no ?? null,
    // Windows are offered only when this train came from a server that keeps them (not an older cached copy).
    windows: !!train && 'attendance_valid_until' in train, until: train?.attendance_valid_until ?? {},
    // The way back's windows, likewise only from a server that keeps them.
    returnWindows: !!train && 'attendance_return_valid_until' in train, returnUntil: train?.attendance_return_valid_until ?? {},
    // Names are offered only when this train came from a server that keeps them (not an older cached copy).
    namesKnown: !train || 'attendance_stage_names' in train,
    names: namesByLeg(train?.attendance_station_count ?? 0, train?.attendance_stage_names),
  });
  const attError = attendanceConfigError({ ...att, route });

  function submit(e) {
    e.preventDefault();
    if (attError || inspError) return;
    const { train_no, coaches, outbound_down, ...rest } = f;
    // Sent only when this device knows it (a train cached by an older version lacks it).
    if (directionKnown) rest.outbound_down = outbound_down;
    rest.daywise = insp.daywise;
    rest.inspection_columns = columnsOf(insp);
    rest.inspection_rounds_per_day = insp.inspections;
    // Feedback settings are sent only when this device knows them (a train listed offline may lack them).
    const known = !train || 'feedback_enabled' in train;
    const fields = { ...rest, ...Object.fromEntries(TIMES.map(([k]) => [k, rest[k] || null])), ...(known ? feedbackFields(fb) : {}) };
    // Sent only when station-wise attendance is on, or was on and is being turned off.
    // A count with stations: Source, those stations, End. A count alone: that many numbered stages. Neither:
    // the six standard stages (sent only to clear a count the train had).
    const attendance = att.count === ''
      ? (configured ? { attendance_station_count: null, attendance_station_codes: null } : {})
      : { attendance_station_count: Number(att.count), attendance_station_codes: att.enabled ? inRouteOrder(route, att.codes) : null };
    if (att.windows && att.count !== '' && att.enabled) {
      attendance.attendance_valid_until = resolveValidUntil(route, inRouteOrder(route, att.codes), att.until);
    }
    if (att.namesKnown && att.count !== '' && !att.enabled) attendance.attendance_stage_names = stageNamesPayload(att.names);
    if (att.returnKnown && att.count !== '') {
      attendance.attendance_return_station_codes = att.enabled && att.returnCodes.length
        ? inRouteOrder(att.returnRoute, att.returnCodes) : null;
      if (att.returnWindows) {
        const back = attendance.attendance_return_station_codes;
        attendance.attendance_return_valid_until = back ? resolveValidUntil(att.returnRoute, back, att.returnUntil) : null;
      }
    }
    save.run(async () => {
      if (train) {
        await api.patch(`/trains/${train.id}`, { ...fields, ...attendance });
        if (coaches !== coachText(train.coaches)) await api.put(`/trains/${train.id}/coaches`, { coaches: parseCoaches(coaches) });
      } else {
        const created = await api.post('/trains', { ...fields, division_id: divisionId, train_no: train_no.toUpperCase(), coaches: parseCoaches(coaches) });
        // A new train takes its attendance number (and names) once it exists; stations need its route first.
        if (att.count !== '' && created?.id) await api.patch(`/trains/${created.id}`, attendance);
      }
    }, train ? 'Train updated.' : 'Train created.');
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <ErrorNote error={save.error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Train no." hint="e.g. 12951 or 12951 / 12952"><input className="input" required disabled={!!train} value={f.train_no} onChange={set('train_no')} /></Field>
        <Field label="Name"><input className="input" required minLength={2} value={f.name} onChange={set('name')} /></Field>
        <Field label="Operational days" hint="Journey days, going and return together (feedback runs on these)"><input type="number" min={1} max={30} required className="input" value={f.operational_days} onChange={set('operational_days')} /></Field>
        {TIMES.map(([k, label]) => (
          <Field key={k} label={label}><input type="time" className="input" value={f[k]} onChange={set(k)} /></Field>
        ))}
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.before_inspection_enabled} onChange={set('before_inspection_enabled')} /> Before inspection</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.after_inspection_enabled} onChange={set('after_inspection_enabled')} /> After inspection</label>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-3 flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="radio" name="inspection_layout" checked={!insp.daywise} onChange={() => setInsp((x) => ({ ...x, daywise: false }))} /> Up and down (going + return)</label>
          <label className="flex items-center gap-2"><input type="radio" name="inspection_layout" checked={insp.daywise} onChange={() => setInsp((x) => ({ ...x, daywise: true }))} /> Day-wise (only today's rounds open)</label>
        </div>
        {directionKnown && (
          <div className="sm:col-span-3 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.outbound_down} onChange={set('outbound_down')} /> Originating train is Down</label>
            <p className="mt-0.5 text-xs text-muted">
              {f.outbound_down ? 'The originating train is shown as Down and its return train as Up' : 'The originating train is shown as Up and its return train as Down'} on inspections and feedback.
            </p>
          </div>
        )}
        <Field label={insp.daywise ? 'Rounds per day' : 'Rounds'} error={inspErrors.rounds}
          hint={insp.daywise ? 'Columns for each operational day; the other days stay locked.' : `Each round is taken going (${f.outbound_down ? 'Down' : 'Up'}) and again on the return (${f.outbound_down ? 'Up' : 'Down'}), so twice as many columns.`}>
          <input type="number" min={1} max={MAX_ROUNDS} required className="input" value={insp.rounds} onChange={setInspField('rounds')} />
        </Field>
        <Field label="Inspections per round" error={inspErrors.inspections} hint="Rows in every round, one under the other, each with Before / After.">
          <input type="number" min={1} max={MAX_INSPECTIONS} required className="input" value={insp.inspections} onChange={setInspField('inspections')} />
        </Field>
        <Field label="Grid per coach" hint={insp.daywise ? `${f.operational_days || 1} days × rounds per day, × inspection rows` : `${f.outbound_down ? 'Down + up' : 'Up + down'} round columns × inspection rows`}>
          <input className="input" disabled value={inspError ? '' : `${formGridColumns(insp, f.operational_days)} columns × ${insp.inspections} rows`} />
        </Field>
      </div>
      <Field label="Coaches" hint="Comma separated, e.g. B1, B2, S1, GEN. The class comes from the code (H, A, B, M, G, C, E, J, K, EV … = AC; S, D, F, DV … = Non-AC; GEN, GS, UR, UNR, SLR … = General); write AC, NON-AC or GEN after a code to set it yourself.">
        <textarea className="input h-20 py-3" required value={f.coaches} onChange={set('coaches')} />
      </Field>
      <CoachBreakdown coaches={parseCoaches(f.coaches)} />
      <AttendanceConfig train={train} value={att} onChange={setAtt} route={route} onRoute={setRoute} />
      {(!train || 'feedback_enabled' in train) && <FeedbackSettings f={fb} setF={setFb} />}
      <SubmitBar busy={save.busy} disabled={!!attError || !!inspError} label={train ? 'Save Train' : 'Create train'} onCancel={onClose} />
    </form>
  );
}

// The edit dialog: settings, or the timetable read from RailRadar for both directions.
function TrainDialog({ train, divisionId, manage, onClose, onSaved }) {
  const session = useSession();
  const [view, setView] = useState('settings');
  if (!train) return <TrainForm train={null} divisionId={divisionId} onClose={onClose} onSaved={onSaved} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <span className="font-semibold text-ink">{routeText(train)}</span>
        {train.return_train_no && <span>· returns as {train.return_train_no}</span>}
        {train.arrival_days != null && <span>· {train.arrival_days + 1}-day run</span>}
        <ScheduleBadge train={train} />
      </div>
      <Segmented label="Train view" value={view} onChange={setView}
        options={[{ value: 'settings', label: 'Settings' }, { value: 'timetable', label: 'Timetable (both directions)' },
          ...(showsStationActivities(session, train) ? [{ value: 'activities', label: 'Station activities' }] : [])]} />
      {view === 'settings'
        ? (manage ? <TrainForm train={train} divisionId={divisionId} onClose={onClose} onSaved={onSaved} /> : <p className="text-sm text-muted">You can view this train but not change it.</p>)
        : view === 'activities' ? <StationActivities train={train} /> : <TrainTimetable train={train} canManage={manage} />}
    </div>
  );
}

// Deactivate / activate or delete a train from the Train Master (PATCH is_active, DELETE /trains/{id}). Either way the
// journeys planned to start after today are cancelled and their credits returned; running and past ones stay.
function TrainActionDialog({ action, train, onClose, onDone }) {
  const { api } = useSession();
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [typed, setTyped] = useState('');
  const kind = action === 'delete' ? 'delete' : train.is_active ? 'deactivate' : 'activate';
  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      if (kind === 'delete') {
        const { journeys_cancelled: n } = await api.del(`/trains/${train.id}`);
        notify('success', `Train ${train.train_no} deleted.${n ? ` ${n} coming journey${n > 1 ? 's' : ''} cancelled.` : ''}`);
      } else {
        await api.patch(`/trains/${train.id}`, { is_active: kind === 'activate' });
        notify('success', `Train ${train.train_no} ${kind === 'activate' ? 'is active again' : 'deactivated'}.`);
      }
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const title = { delete: `Delete train ${train.train_no}?`, deactivate: `Deactivate train ${train.train_no}?`, activate: `Activate train ${train.train_no}?` }[kind];
  return (
    <ConfirmDialog open title={title} danger={kind !== 'activate'} busy={busy} onClose={busy ? () => {} : onClose} onConfirm={confirm}
      confirmLabel={{ delete: 'Delete train', deactivate: 'Deactivate', activate: 'Activate' }[kind]}
      disabled={kind === 'delete' && typed.trim().toUpperCase() !== String(train.train_no).toUpperCase()}>
      <ErrorNote error={error} />
      {kind === 'activate' ? (
        <p>{train.train_no} {train.name} can be given journeys again{train.auto_journeys ? ', and they are planned every day as before' : ''}.</p>
      ) : (
        <>
          <p>
            {kind === 'delete'
              ? <>{train.train_no} {train.name} leaves the Train Master and every list. Its past journeys, attendance and reports stay as they are, and the train can be added again later.</>
              : <>{train.train_no} {train.name} gets no new journeys until you activate it again. It stays in this list as Inactive.</>}
          </p>
          <p className="rounded-xl bg-amber-50 p-2.5 text-xs text-amber-900 ring-1 ring-amber-200">
            Journeys planned to start after today are cancelled and their credits returned. Journeys already running or finished stay.
          </p>
          {kind === 'delete' && (
            <Field label={`Type ${train.train_no} to confirm`}>
              <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" aria-label="Train number to confirm" />
            </Field>
          )}
        </>
      )}
    </ConfirmDialog>
  );
}

function Trains({ divisionId }) {
  const { canIn } = useSession();
  const manage = canIn('trains.manage', divisionId);
  const res = useResource('/trains', { division_id: divisionId, page_size: 200 });
  const [edit, setEdit] = useState(null);
  const [acting, setActing] = useState(null); // { action: 'status'|'delete', train }
  const [banks, setBanks] = useState(null); // the train whose own question banks are open
  const [q, setQ] = useState('');
  const done = () => { setEdit(null); res.reload(); };
  const needle = q.trim().toLowerCase();
  const match = (t) => !needle || t.train_no?.toLowerCase().includes(needle) || t.name?.toLowerCase().includes(needle);
  return (
    <Panel title="Trains & coaches" actions={
      <div className="flex flex-wrap items-center gap-2">
        <input type="search" className="input h-10 w-full sm:w-56" placeholder="Search train no. / name" aria-label="Search trains"
          value={q} onChange={(e) => setQ(e.target.value)} />
        {manage && <BulkRefreshButton divisionId={divisionId} onDone={res.reload} />}
        {manage && <button type="button" className="btn-secondary" onClick={() => setEdit('new')}><PlusIcon /> Add train</button>}
      </div>
    }>
      <DataState res={res} empty="No trains configured for this division.">
        {(page) => {
          const rows = page.items.filter(match);
          return !rows.length ? <p className="text-sm text-muted">No train matches “{q.trim()}”.</p> : (
          <Table rows={rows} onRowClick={setEdit} columns={[
            { key: 'train_no', label: 'Train', render: (t) => <><span className="font-semibold">{t.train_no}</span><span className="block text-xs text-slate-500">{t.name}</span></> },
            { key: 'route', label: 'Route', render: (t) => <span className="text-xs">{routeText(t)}{t.return_train_no ? <span className="block text-slate-500">↩ {t.return_train_no}</span> : null}</span> },
            { key: 'coaches', label: 'Coaches', render: (t) => <span className="text-xs">{coachText(t.coaches)}</span> },
            { key: 'rounds', label: 'Inspections', render: (t) => inspectionSummary(t) },
            { key: 'attendance', label: 'Attendance', render: (t) => (!t.attendance_station_count ? `${STANDARD_STAGE_COUNT} stages`
              : t.attendance_station_codes?.length ? `${t.attendance_station_count} stations` : (
                <>{t.attendance_station_count} stages<span className="block text-xs text-slate-500">{legSplit(t.attendance_station_count).join(' up + ')} down</span></>
              )) },
            { key: 'feedback', label: 'Feedback', render: (t) => ('feedback_enabled' in t ? (
              <>
                {!t.feedback_enabled ? <Badge tone="slate">Off</Badge> : t.feedback_round_target ? feedbackTargetText(t.feedback_round_target) : '—'}
                {t.railway_feedback_target ? <span className="block text-xs text-slate-500">Railway: {feedbackTargetText(t.railway_feedback_target)}</span> : null}
              </>
            ) : '—') },
            { key: 'timetable', label: 'Timetable', render: (t) => ('schedule_status' in t ? <ScheduleBadge train={t} /> : '—') },
            { key: 'is_active', label: 'Status', render: (t) => <Badge tone={t.is_active ? 'green' : 'slate'}>{t.is_active ? 'Active' : 'Inactive'}</Badge> },
            ...(manage ? [{ key: 'actions', label: '', render: (t) => (
              // eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events
              <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
                <RowMenu user={{ name: `train ${t.train_no}` }} items={[
                  { label: 'Edit train', onClick: () => setEdit(t) },
                  { label: 'Question bank', onClick: () => setBanks(t) },
                  { label: t.is_active ? 'Deactivate' : 'Activate', danger: t.is_active, onClick: () => setActing({ action: 'status', train: t }) },
                  { label: 'Delete train', danger: true, onClick: () => setActing({ action: 'delete', train: t }) },
                ]} />
              </div>
            ) }] : []),
          ]} />
          );
        }}
      </DataState>
      <Dialog open={!!edit} title={edit === 'new' ? 'Add train' : `Train ${edit?.train_no ?? ''}`} onClose={() => setEdit(null)} wide>
        {edit && <TrainDialog train={edit === 'new' ? null : edit} divisionId={divisionId} manage={manage} onClose={() => setEdit(null)} onSaved={done} />}
      </Dialog>
      {acting && <TrainActionDialog {...acting} onClose={() => setActing(null)} onDone={() => { setActing(null); res.reload(); }} />}
      <Dialog open={!!banks} title={`Train ${banks?.train_no ?? ''}: question bank`} onClose={() => setBanks(null)} wide>
        {banks && <TrainQuestionBanks train={banks} />}
      </Dialog>
    </Panel>
  );
}

export default function Masters({ parts = [] }) {
  const { can, me, modules } = useSession();
  const division = useDivision();
  const sections = visibleSections(can, me?.user?.role_id, modules);
  const [section, userId] = parts;
  const known = sections.some((s) => s.key === section);
  // #/masters (or a section this user cannot open) lands on the first section, replacing the history
  // entry so Back does not bounce through the bare route.
  const first = sections[0]?.key;
  useEffect(() => {
    if (!known && first) location.replace(`#/masters/${first}`);
  }, [known, first]);
  if (!known) return null;
  const title = sections.find((s) => s.key === section)?.label;
  const filtered = usesDivisionFilter(section, userId);
  return (
    <>
      <PageHeader title="Master data"
        subtitle={<><span className="hidden lg:inline">{title}{filtered ? ' · ' : ''}</span>{filtered && <span className="text-slate-500">{division.current && divisionLabel(division, division.current)}</span>}</>}
        actions={filtered ? <DivisionPicker division={division} /> : null} />
      <MastersMobileNav path={`/masters/${parts.join('/')}`} />
      {section === 'trains' && <Trains divisionId={division.divisionId} />}
      {section === 'users' && (userId ? <UserProfile key={userId} userId={userId} division={division} /> : <Users division={division} />)}
      {section === 'divisions' && <Divisions />}
      {section === 'clients' && <Clients />}
      {section === 'setup' && <OfficeSetupSection />}
      {section === 'roles' && <RolePermissions divisionId={division.divisionId} divisionName={division.current?.name}
        clientId={division.current?.client_id} clientName={division.client?.name} />}
      {section === 'questions' && <QuestionBanks division={division} />}
      {section === 'categories' && <Categories divisionId={division.divisionId} />}
      {section === 'departments' && <Departments divisionId={division.divisionId} />}
      {section === 'items' && <InventoryItems divisionId={division.divisionId} />}
      {section === 'work-locations' && <WorkLocations divisionId={division.divisionId} />}
      {section === 'policy' && <DivisionPolicy divisionId={division.divisionId} divisionName={division.current?.name} />}
      {section === 'feedback-forms' && <FeedbackForms division={division} />}
      {section === 'report-header' && <ReportHeader divisionId={division.divisionId} divisionName={division.current?.name} />}
    </>
  );
}
