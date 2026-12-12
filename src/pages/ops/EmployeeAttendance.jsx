// Employee attendance (backend /employee-attendance, app/services/employee_attendance.py): office staff check in and
// out at a work location, apart from journeys. A module of its own (`employee_attendance`), sold separately.
//
//   Check in    the employee's card: today's date, their location, Check in -> selfie -> Check out. Each works only
//               within the location's radius; the server measures the distance and refuses beyond it.
//   My records  the employee's own days.
//   Report      everyone's days for the manager (employee_attendance.read), with Excel and PDF.
//
// Online only: a check-in is decided by the server, so nothing is queued on the device. Work locations and who
// checks in where are set up in Master data > Work locations (masters/WorkLocations.jsx).
import { useEffect, useMemo, useState } from 'react';
import { useResource, useSession } from '../../app/session.jsx';
import { useNotify } from '../../app/Layout.jsx';
import { DivisionPicker, useDivision } from '../../app/division.jsx';
import { GpsCapture, PhotoCapture } from '../../components/Capture.jsx';
import MediaPreview from '../../components/MediaPreview.jsx';
import {
  Badge, DataState, Dialog, Empty, ErrorNote, Field, Loading, PageHeader, Pager, Select, SubmitBar, Table, Tabs, fmtDate,
} from '../../components/ui.jsx';
import { CheckBoldIcon, ClockIcon, PinIcon } from '../../components/Icons.jsx';
import { useNetworkStatus } from '../../hooks/useNetworkStatus.js';
import { useSecurity, useSecurityGate } from '../../security/SecurityProvider.jsx';
import { dataUrlToBytes, sha256Hex } from '../../database/mediaStore.js';
import { deviceTimestamp, stampLines } from '../../utils/capture.js';
import { exportGrid } from '../../utils/exporters.js';

const BASE = '/employee-attendance';
export const EMPLOYEE_ROLE = 10;

// Metres between two points (great circle), as the server measures it.
export function metresBetween(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

// The location the device is best placed for: the one it is most within (or least outside) of, as the server picks.
export function nearestLocation(fix, locations) {
  if (!fix || !locations?.length) return null;
  return locations
    .map((loc) => ({ loc, distance: metresBetween(fix, loc) }))
    .sort((x, y) => (x.distance - x.loc.radius_m) - (y.distance - y.loc.radius_m))[0];
}

export const timeOf = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—');
export const hoursOf = (minutes) => (minutes == null ? '—' : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} m`);
const longDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

const STATUS = {
  checked_in: { label: 'Checked in', tone: 'brand' },
  done: { label: 'Done', tone: 'green' },
  missed_check_out: { label: 'No check-out', tone: 'amber' },
};
const StatusBadge = ({ status }) => <Badge tone={STATUS[status]?.tone ?? 'slate'}>{STATUS[status]?.label ?? status}</Badge>;

async function uploadSelfie(api, dataUrl, divisionId) {
  const { bytes, contentType } = dataUrlToBytes(dataUrl);
  const id = crypto.randomUUID();
  await api.post('/media', {
    id, division_id: divisionId, kind: 'employee_photo', content_type: contentType, size_bytes: bytes.byteLength, sha256: await sha256Hex(bytes),
  });
  await api.putRaw(`/media/${id}/content`, bytes, contentType);
  return id;
}

// ---- check-in / check-out -----------------------------------------------------------------------------------

// Check in at `location`, or check out of `record` (at its location). `location` may be null: the record's location
// is no longer one of the employee's, and the server alone measures the distance.
function CheckDialog({ kind, record, location, divisionId, onClose, onDone }) {
  const { api } = useSession();
  const notify = useNotify();
  const gate = useSecurityGate('attendance');
  const [gps, setGps] = useState(null);
  const [address, setAddress] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const near = location ? nearestLocation(gps, [location]) : null;
  const inside = !location || (!!near && near.distance <= near.loc.radius_m);
  const place = address ?? gps?.location_name ?? null;
  const stamp = useMemo(() => stampLines({ ...gps, address: place }), [gps?.latitude, gps?.longitude, gps?.gps_accuracy_m, place]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = location?.name ?? record?.location_name;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const mediaId = await uploadSelfie(api, photo, kind === 'out' ? record.division_id : divisionId);
      const body = {
        id: kind === 'out' ? record.id : crypto.randomUUID(), ...(kind === 'in' ? { location_id: location.id } : {}),
        device_timestamp: deviceTimestamp(), ...gps, photo_media_id: mediaId, ...gate.evidence(),
      };
      const saved = await api.post(`${BASE}/${kind === 'out' ? 'check-out' : 'check-in'}`, body);
      notify('success', kind === 'out' ? `Checked out of ${saved.location_name} at ${timeOf(saved.check_out_at)}.`
        : `Checked in at ${saved.location_name} at ${timeOf(saved.check_in_at)}.`);
      onDone(saved);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open title={`${kind === 'out' ? 'Check out' : 'Check in'} · ${name}`} onClose={onClose} onSubmit={submit}
      footer={<SubmitBar busy={busy} disabled={!gps || !photo || !inside || !gate.allowed} label={kind === 'out' ? 'Check out' : 'Check in'}
        icon={<CheckBoldIcon />} onCancel={onClose} flush />}>
      <div className="space-y-4">
        <p className="-mt-1 text-center text-xs font-medium text-muted">Take a selfie. It is saved with the time and place.</p>
        <PhotoCapture value={photo} onChange={setPhoto} required stamp={stamp} facing="user" />
        <GpsCapture value={gps} onChange={setGps} onAddress={setAddress} />
        {location && <AreaNote near={near} waiting={!gps} />}
        {gate.notice}
        <ErrorNote error={error} />
      </div>
    </Dialog>
  );
}

// Where the device is against the location's radius: the reason Check in is (or is not) open.
function AreaNote({ near, waiting }) {
  if (waiting) return <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-600 ring-1 ring-line" data-testid="area-note">Finding your location…</p>;
  if (!near) return null;
  const inside = near.distance <= near.loc.radius_m;
  return (
    <p data-testid="area-note" data-inside={inside}
      className={`flex items-start gap-2 rounded-xl px-3 py-2 text-sm ring-1 ${inside ? 'bg-emerald-50 text-emerald-900 ring-emerald-200' : 'bg-amber-50 text-amber-900 ring-amber-200'}`}>
      <PinIcon className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        {inside ? <>You are at <b>{near.loc.name}</b> ({Math.round(near.distance)} m from its point).</>
          : <>You are <b>{Math.round(near.distance)} m</b> from <b>{near.loc.name}</b>. Check-in and check-out work within {near.loc.radius_m} m of it.</>}
      </span>
    </p>
  );
}

// The rows of the card: each of the employee's locations with today's visit there, and the open check-in's
// location too if it is no longer one of theirs (or is yesterday's night shift at one).
export function dayRows(day) {
  const rows = day.locations.map((loc) => ({
    loc,
    open: day.open?.location_id === loc.id ? day.open : null,
    visit: (day.visits ?? []).find((v) => v.location_id === loc.id) ?? null,
  }));
  if (day.open && !rows.some((r) => r.open)) {
    rows.unshift({ loc: { id: day.open.location_id, name: day.open.location_name, radius_m: null }, open: day.open, visit: null, gone: true });
  }
  return rows;
}

// The employee's card: today's date, and a check-in and check-out at each of their work locations, one open at
// a time. Also shown on the Employee's dashboard.
export function EmployeeDayCard() {
  const { me } = useSession();
  const online = useNetworkStatus();
  const sec = useSecurity();
  const res = useResource(`${BASE}/me`, null, { fresh: true });
  const [dialog, setDialog] = useState(null); // { kind, row }
  const day = res.data;
  const fix = sec?.location?.fix ?? null;
  if (res.loading && !day) return <Loading />;
  if (res.error && !day) return <ErrorNote error={res.error} onRetry={res.reload} />;
  if (!day) return null;
  const rows = dayRows(day);
  const total = (day.visits ?? []).find((v) => v.day_minutes != null)?.day_minutes ?? null;
  const visited = (day.visits ?? []).length;

  return (
    <section className="card space-y-4" data-testid="employee-day">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Today</p>
          <h2 className="text-lg font-bold text-ink" data-testid="employee-day-date">{longDate(day.today)}</h2>
        </div>
        {day.open && <StatusBadge status="checked_in" />}
      </div>

      {!rows.length && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          No work location is set for you yet. Ask your manager to add you to one in Master data &gt; Work locations.
        </p>
      )}
      {!online && rows.length > 0 && <p className="text-sm text-amber-800">Check-in and check-out need an internet connection.</p>}

      <ul className="space-y-3">
        {rows.map((row) => (
          <LocationRow key={row.loc.id} row={row} fix={fix} online={online} openElsewhere={!!day.open && !row.open ? day.open : null}
            onCheck={(kind) => setDialog({ kind, row })} />
        ))}
      </ul>

      {total != null && (
        <p className="text-center text-sm text-slate-600" data-testid="day-total">
          Worked today: <b>{hoursOf(total)}</b>{visited > 1 ? ` at ${visited} locations` : ''}.
        </p>
      )}
      {dialog && (
        <CheckDialog kind={dialog.kind} record={dialog.row.open} location={dialog.row.gone ? null : dialog.row.loc}
          divisionId={me.user.division_id} onClose={() => setDialog(null)} onDone={() => { setDialog(null); res.reload(); }} />
      )}
    </section>
  );
}

// One location on the card: its times today, and its own Check in or Check out.
function LocationRow({ row, fix, online, openElsewhere, onCheck }) {
  const { loc, open, visit } = row;
  const shown = open ?? visit;
  const done = !open && visit?.status === 'done';
  const near = !row.gone && fix ? nearestLocation({ latitude: fix.latitude, longitude: fix.longitude }, [loc]) : null;
  return (
    <li className="space-y-3 rounded-2xl p-3 ring-1 ring-line" data-testid={`location-${loc.name}`}>
      <div className="flex items-start justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
          <PinIcon className="h-4 w-4 text-brand-700" /> {loc.name}
          {loc.radius_m != null && <span className="font-normal text-muted">(within {loc.radius_m} m)</span>}
        </p>
        {open && <StatusBadge status="checked_in" />}
        {done && <StatusBadge status="done" />}
        {!open && visit && !done && <StatusBadge status={visit.status} />}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <TimeBox label="Check in" value={shown?.check_in_at} />
        <TimeBox label="Check out" value={shown?.check_out_at} />
      </div>
      {done && <p className="text-center text-xs text-slate-600">Worked <b>{hoursOf(visit.minutes)}</b> here.</p>}
      {(open || !visit) && near && <AreaNote near={near} />}
      {open && (
        <button type="button" className="btn-primary h-12 w-full text-base" disabled={!online} onClick={() => onCheck('out')} data-testid="check-out">
          <ClockIcon /> Check out
        </button>
      )}
      {!open && !visit && (
        <>
          <button type="button" className="btn-primary h-12 w-full text-base" disabled={!online || !!openElsewhere} onClick={() => onCheck('in')} data-testid="check-in">
            <ClockIcon /> Check in
          </button>
          <p className="text-center text-xs text-muted">
            {openElsewhere ? `Check out of ${openElsewhere.location_name} first.` : 'Check out opens after you check in.'}
          </p>
        </>
      )}
    </li>
  );
}
function TimeBox({ label, value }) {
  return (
    <div className="rounded-xl bg-canvas px-3 py-2.5 text-center ring-1 ring-line/70">
      <p className="text-xs font-semibold text-muted">{label}</p>
      <p className="text-lg font-bold tabular-nums text-ink">{timeOf(value)}</p>
    </div>
  );
}

// ---- records ------------------------------------------------------------------------------------------------

function PhotosDialog({ record, onClose }) {
  return (
    <Dialog open title={`${record.user_name} · ${fmtDate(record.work_date)}`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-700">{record.location_name} · <StatusBadge status={record.status} /></p>
        <div className="space-y-1">
          <p className="text-sm font-semibold">Check in {timeOf(record.check_in_at)} · {Math.round(record.check_in_distance_m)} m from the point</p>
          {record.check_in_location_name && <p className="text-xs text-muted">{record.check_in_location_name}</p>}
          <MediaPreview id={record.check_in_photo_media_id} label="Check-in selfie" />
        </div>
        {record.check_out_photo_media_id && (
          <div className="space-y-1">
            <p className="text-sm font-semibold">Check out {timeOf(record.check_out_at)} · {Math.round(record.check_out_distance_m)} m from the point</p>
            {record.check_out_location_name && <p className="text-xs text-muted">{record.check_out_location_name}</p>}
            <MediaPreview id={record.check_out_photo_media_id} label="Check-out selfie" />
          </div>
        )}
      </div>
    </Dialog>
  );
}

const flagsOf = (r) => [...(r.check_in_flags ?? []), ...(r.check_out_flags ?? [])];

function RecordsTable({ rows, withEmployee, onOpen }) {
  return (
    <Table rows={rows} onRowClick={onOpen} columns={[
      { key: 'date', label: 'Date', render: (r) => fmtDate(r.work_date) },
      ...(withEmployee ? [{ key: 'employee', label: 'Employee', render: (r) => <span><b className="font-semibold">{r.user_name}</b> <span className="text-muted">({r.emp_id})</span></span> }] : []),
      { key: 'location', label: 'Location', render: (r) => r.location_name },
      { key: 'in', label: 'Check in', render: (r) => <span className="tabular-nums">{timeOf(r.check_in_at)}</span> },
      { key: 'out', label: 'Check out', render: (r) => <span className="tabular-nums">{timeOf(r.check_out_at)}</span> },
      { key: 'hours', label: 'Hours', render: (r) => <span className="tabular-nums">{hoursOf(r.minutes)}</span> },
      // The employee's whole day, at every location (two locations, two rows, one total).
      { key: 'day', label: 'Day total', render: (r) => <span className="tabular-nums font-semibold">{hoursOf(r.day_minutes)}</span> },
      { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
      ...(withEmployee ? [{ key: 'flags', label: 'Flags', render: (r) => (flagsOf(r).length ? <Badge tone="amber">{flagsOf(r).length}</Badge> : '—') }] : []),
    ]} />
  );
}

function MyRecords() {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const res = useResource(`${BASE}/records`, { mine: true, page, page_size: 31 }, { fresh: true });
  return (
    <>
      <DataState res={res} isEmpty={(d) => !d.items.length} empty="No check-ins yet.">
        {(data) => <><RecordsTable rows={data.items} onOpen={setOpen} /><Pager data={data} onPage={setPage} /></>}
      </DataState>
      {open && <PhotosDialog record={open} onClose={() => setOpen(null)} />}
    </>
  );
}

// ---- report -------------------------------------------------------------------------------------------------

const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function fetchAll(api, query) {
  const items = [];
  for (let page = 1; page <= 50; page += 1) {
    const r = await api.get(`${BASE}/records`, { ...query, page, page_size: 200 });
    items.push(...r.items);
    if (items.length >= r.total || !r.items.length) break;
  }
  return items;
}

// The report as a grid for Excel and PDF (utils/exporters.js).
export function reportGrid(rows, { divisionName, from, to }) {
  return {
    title: `Employee attendance — ${divisionName}`,
    subtitle: `${fmtDate(from)} to ${fmtDate(to)} · ${rows.length} day${rows.length === 1 ? '' : 's'}`,
    landscape: true,
    head: [['Date', 'Employee', 'Emp ID', 'Location', 'Check in', 'Check-in distance (m)', 'Check out', 'Check-out distance (m)', 'Hours', 'Day total', 'Status', 'Flags']],
    body: rows.map((r) => [
      fmtDate(r.work_date), r.user_name, r.emp_id, r.location_name, timeOf(r.check_in_at), Math.round(r.check_in_distance_m),
      timeOf(r.check_out_at), r.check_out_distance_m == null ? '—' : Math.round(r.check_out_distance_m), hoursOf(r.minutes), hoursOf(r.day_minutes),
      STATUS[r.status]?.label ?? r.status, flagsOf(r).join(', ') || '—',
    ]),
  };
}

function Report() {
  const { api } = useSession();
  const division = useDivision();
  const divisionId = division.divisionId;
  const today = new Date();
  const [from, setFrom] = useState(isoDay(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(isoDay(today));
  const [userId, setUserId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const [download, setDownload] = useState({ busy: null, note: null, error: null });
  useEffect(() => setPage(1), [divisionId, from, to, userId, locationId]);
  const employees = useResource(divisionId ? '/users' : null, { division_id: divisionId, role_id: EMPLOYEE_ROLE, page_size: 200 });
  const locations = useResource(divisionId ? `${BASE}/locations` : null, { division_id: divisionId });
  const query = {
    division_id: divisionId, date_from: from, date_to: to, ...(userId ? { user_id: userId } : {}), ...(locationId ? { location_id: locationId } : {}),
  };
  const res = useResource(divisionId ? `${BASE}/records` : null, { ...query, page, page_size: 50 }, { fresh: true });

  async function save(kind) {
    setDownload({ busy: kind, note: null, error: null });
    try {
      const rows = await fetchAll(api, query);
      const name = division.current?.name ?? 'station';
      const note = await exportGrid(reportGrid(rows, { divisionName: name, from, to }), kind, `employee-attendance-${name}-${from}-${to}`);
      setDownload({ busy: null, note, error: null });
    } catch (error) {
      setDownload({ busy: null, note: null, error });
    }
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-3 [&>*]:min-w-[9rem] [&>*]:flex-1">
        {division.divisions.length > 1 && <div><DivisionPicker division={division} /></div>}
        <Field label="From"><input type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" className="input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Employee"><Select value={userId} onChange={setUserId} placeholder="All employees"
          options={(employees.data?.items ?? []).map((u) => ({ value: u.id, label: `${u.name} (${u.emp_id})` }))} /></Field>
        <Field label="Location"><Select value={locationId} onChange={setLocationId} placeholder="All locations"
          options={(locations.data ?? []).map((l) => ({ value: l.id, label: l.name }))} /></Field>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary" disabled={!!download.busy || !res.data?.total} onClick={() => save('xlsx')}>{download.busy === 'xlsx' ? 'Preparing…' : 'Excel'}</button>
        <button type="button" className="btn-secondary" disabled={!!download.busy || !res.data?.total} onClick={() => save('pdf')}>{download.busy === 'pdf' ? 'Preparing…' : 'PDF'}</button>
        {download.note && <span className="text-xs text-muted" role="status">{download.note}</span>}
      </div>
      <ErrorNote error={download.error} />
      <DataState res={res} isEmpty={(d) => !d.items.length} empty="No check-ins in this period.">
        {(data) => <><RecordsTable rows={data.items} withEmployee onOpen={setOpen} /><Pager data={data} onPage={setPage} /></>}
      </DataState>
      {open && <PhotosDialog record={open} onClose={() => setOpen(null)} />}
    </>
  );
}

// ---- page ---------------------------------------------------------------------------------------------------

export default function EmployeeAttendance() {
  const { can, user } = useSession();
  const submits = can('employee_attendance.submit');
  const reads = can('employee_attendance.read');
  // Anyone with the right may check in once given a location; the Employee role is who it is for.
  const mine = useResource(submits && user.role_id !== EMPLOYEE_ROLE ? `${BASE}/me` : null);
  const checksIn = submits && (user.role_id === EMPLOYEE_ROLE || !!mine.data?.locations?.length);
  const tabs = [
    ...(checksIn ? [{ value: 'today', label: 'Check in' }, { value: 'records', label: 'My records' }] : []),
    ...(reads ? [{ value: 'report', label: 'Report' }] : []),
  ];
  const [tab, setTab] = useState(null);
  const current = tabs.some((t) => t.value === tab) ? tab : tabs[0]?.value;
  return (
    <>
      <PageHeader title="Employee attendance" subtitle={reads ? 'Check-in and check-out at work locations' : 'Check in and out at your work location'} />
      {tabs.length > 1 && <div className="mb-4"><Tabs tabs={tabs} value={current} onChange={setTab} /></div>}
      {!current && <Empty title="Nothing to show yet.">Ask your manager to add you to a work location.</Empty>}
      {current === 'today' && <div className="mx-auto max-w-md"><EmployeeDayCard /></div>}
      {current === 'records' && <MyRecords />}
      {current === 'report' && <Report />}
    </>
  );
}
