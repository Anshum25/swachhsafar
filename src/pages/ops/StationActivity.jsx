// Garbage collection and carriage watering at a journey's stations: one screen for both, by activity type.
//
// List: the journey's stations in route order, outbound then return, each Pending or Done, with an "x/y done"
// counter and every record's sync state. Done is worked out from the records (anyone's on the crew), never
// stored. Tapping a station opens the live camera at once; the review that follows holds 1-5 photos, the
// remarks and the location found at the shutter. Nothing is written until Save, and then everything in one
// SQLite transaction (operationsQueue.submit), so closing or killing the app mid-capture leaves no part record.
//
// Emergency station: when the work has to be done somewhere Train Master did not list (the water ran out before
// the next watering station), the crew picks any station of the journey's route. The camera opens at once and
// the station is added to the list with its first record (the record carries `emergency_station`).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useResource, useSession } from '../../app/session.jsx';
import { useNotify } from '../../app/Layout.jsx';
import LiveCamera from '../../components/LiveCamera.jsx';
import StationAlertsNotice from '../../components/StationAlertsNotice.jsx';
import MediaPreview from '../../components/MediaPreview.jsx';
import { outcomeToast, savedLocally } from '../../components/Capture.jsx';
import { Badge, Empty, ErrorNote, Field, Loading, PageHeader, Segmented, StaleNote, SyncState, fmtDateTime } from '../../components/ui.jsx';
import { AlertIcon, CameraIcon, CheckBoldIcon, PinIcon, PlusIcon, SearchIcon, Spinner, XIcon } from '../../components/Icons.jsx';
import { stationActivityAccess } from '../../services/authorization.js';
import { ACTIVITY_LABELS, MAX_PHOTOS, PHOTO_KIND, REMARKS_MAX, groupByDirection } from '../../database/stationActivityRepository.js';
import { captureFix, deviceTimestamp, stampLines } from '../../utils/capture.js';
import { reverseGeocode } from '../../services/geocode.js';
import { useSecurity } from '../../security/SecurityProvider.jsx';

const DIRECTION = { 1: 'Outbound', 2: 'Return' };
const LOCATION_NOTE = {
  denied: 'Location permission is off. The record will be saved without a location and flagged for review.',
  unavailable: 'No location fix could be had. The record will be saved without a location and flagged for review.',
};

// Better of two fixes taken at shutters: any fix beats none, and the first fix found is kept.
const better = (a, b) => (a?.location_status === 'ok' ? a : b?.location_status === 'ok' ? b : a ?? b);

function Review({ journey, activity, task, remarksRequired, onDone, onCancel }) {
  const { queue, api } = useSession();
  const notify = useNotify();
  const sec = useSecurity();
  const [photos, setPhotos] = useState([]); // [{ id, dataUrl }]
  const [camera, setCamera] = useState(true);
  const [replace, setReplace] = useState(null); // index being retaken
  const [remarks, setRemarks] = useState('');
  const [fix, setFix] = useState(null);
  const [place, setPlace] = useState(null); // the place name of the fix, when it can be looked up (online)
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const firstShot = useRef(null);
  const fixes = useRef([]);

  // GPS at the moment of the shutter, from the app's background location (nothing to tap). The photo does
  // not wait for it; Save does (a few seconds at most).
  function locate() {
    setLocating(true);
    const p = captureFix(sec?.guards.location).then((f) => {
      setFix((cur) => better(cur, f));
      return f;
    });
    fixes.current.push(p);
    Promise.allSettled(fixes.current).then(() => setLocating(false));
  }
  // The location is already being found while the camera opens, so even the first photo is stamped with it.
  useEffect(() => { locate(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Its place name, as attendance and inspections do: shown, stamped on the photo and saved with the record.
  useEffect(() => {
    if (fix?.location_status !== 'ok') return undefined;
    let cancelled = false;
    reverseGeocode(api, fix).then((found) => { if (!cancelled && found) setPlace(found.slice(0, 300)); });
    return () => { cancelled = true; };
  }, [api, fix?.latitude, fix?.longitude]); // eslint-disable-line react-hooks/exhaustive-deps

  function onShot({ dataUrl, takenAt }) {
    firstShot.current ??= takenAt;
    locate();
    const shot = { id: crypto.randomUUID(), dataUrl };
    setPhotos((cur) => {
      if (replace != null) return cur.map((p, i) => (i === replace ? shot : p));
      return cur.length < MAX_PHOTOS ? [...cur, shot] : cur;
    });
    setReplace(null);
    setCamera(false);
  }

  function closeCamera() {
    setCamera(false);
    setReplace(null);
    if (!photos.length) onCancel();
  }

  const trimmed = remarks.trim();
  const valid = photos.length >= 1 && photos.length <= MAX_PHOTOS && trimmed.length <= REMARKS_MAX && (!remarksRequired || trimmed.length > 0);

  async function save() {
    if (!valid || saving.current) return; // double taps: one record only
    saving.current = true;
    setBusy(true);
    try {
      const all = await Promise.all(fixes.current);
      const location = all.reduce(better, null) ?? { location_status: 'unavailable' };
      const outcome = await queue.submit({
        type: 'station_activity.create',
        payload: {
          id: crypto.randomUUID(), journey_id: journey.id, task_id: task.id, activity_type: activity, remarks: trimmed || null,
          device_timestamp: deviceTimestamp(firstShot.current ?? new Date()),
          latitude: location.latitude ?? null, longitude: location.longitude ?? null, gps_accuracy_m: location.gps_accuracy_m ?? null,
          gps_timestamp: location.gps_timestamp ?? null, location_status: location.location_status,
          location_name: location.location_status === 'ok' ? place : null,
          photo_media_ids: photos.map((p) => p.id),
          // An added station: the server creates it with this record, or uses it when it already has it.
          ...(task.is_emergency ? { emergency_station: { station_code: task.station_code, direction: task.direction } } : {}),
        },
        media: photos.map((p) => ({ id: p.id, division_id: journey.division_id, kind: PHOTO_KIND[activity], dataUrl: p.dataUrl })),
      });
      outcomeToast(notify, outcome, ACTIVITY_LABELS[activity]);
      if (savedLocally(outcome)) onDone(outcome);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (camera) {
    const stamp = fix?.location_status === 'ok' ? stampLines({ ...fix, address: place, at: new Date() }) : [`${task.station_code} · ${new Date().toLocaleString('en-IN')}`];
    return <LiveCamera title={`${task.station_name ?? task.station_code}`} onShot={onShot} onClose={closeCamera} stamp={stamp}
      count={photos.length} max={MAX_PHOTOS} compact />;
  }
  return (
    <div className="space-y-4" data-testid="station-review">
      <PageHeader back={null} title={task.station_name ?? task.station_code}
        barAction={<button type="button" className="icon-btn" aria-label="Discard" onClick={onCancel}><XIcon className="h-6 w-6" /></button>} />
      <p className="text-center text-sm text-muted">{ACTIVITY_LABELS[activity]} · {DIRECTION[task.direction]} · {task.train_no}</p>
      {task.is_emergency && (
        <p className="flex items-center justify-center gap-1.5 text-sm font-semibold text-amber-800"><AlertIcon className="h-4 w-4" /> Emergency station</p>
      )}
      <ul className="grid grid-cols-2 gap-3" aria-label="Photos">
        {photos.map((p, i) => (
          <li key={p.id} className="overflow-hidden rounded-2xl ring-1 ring-line">
            <img src={p.dataUrl} alt={`Photo ${i + 1}`} className="aspect-[4/3] w-full object-cover" />
            <div className="flex">
              <button type="button" className="tap flex-1 py-2.5 text-sm font-semibold text-brand-700" onClick={() => { setReplace(i); setCamera(true); }}>Retake</button>
              <button type="button" className="tap flex-1 py-2.5 text-sm font-semibold text-red-700" aria-label={`Delete photo ${i + 1}`}
                onClick={() => setPhotos((cur) => cur.filter((_, k) => k !== i))}>Delete</button>
            </div>
          </li>
        ))}
        {photos.length < MAX_PHOTOS && (
          <li>
            <button type="button" className="tap flex aspect-[4/3] w-full flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-brand-400 bg-brand-100/70 text-brand-700"
              onClick={() => setCamera(true)}>
              <CameraIcon className="h-8 w-8" />
              <span className="text-sm font-bold">{photos.length ? 'Add another photo' : 'Take photo'}</span>
              <span className="text-xs text-muted">{photos.length}/{MAX_PHOTOS}</span>
            </button>
          </li>
        )}
      </ul>
      <Field label={`Remarks${remarksRequired ? ' (required)' : ' (optional)'}`} hint={`${trimmed.length}/${REMARKS_MAX}`}>
        <textarea className="input" rows={3} maxLength={REMARKS_MAX} value={remarks} onChange={(e) => setRemarks(e.target.value)}
          aria-label="Remarks" placeholder={task.is_emergency ? 'Why it was needed here, e.g. water ran out in B3' : 'What was done at this station'} />
      </Field>
      <p className="flex items-center gap-2 text-sm text-slate-700" data-testid="station-location">
        <PinIcon className="h-4 w-4 shrink-0 text-brand-700" />
        {locating && fix?.location_status !== 'ok' ? <><Spinner /> Getting location…</>
          : fix?.location_status === 'ok' ? `${place ? `${place} · ` : ''}${fix.latitude.toFixed(5)}, ${fix.longitude.toFixed(5)} ±${Math.round(fix.gps_accuracy_m ?? 0)} m`
            : 'No location'}
      </p>
      {!locating && fix && fix.location_status !== 'ok' && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200" role="status">{LOCATION_NOTE[fix.location_status]}</p>
      )}
      <button type="button" className="btn-primary min-h-12 w-full text-base" disabled={!valid || busy} onClick={save}>
        {busy ? <Spinner /> : <CheckBoldIcon />} Save
      </button>
    </div>
  );
}

function StationRow({ task, canCapture, blockedBy, onCapture }) {
  const [open, setOpen] = useState(false);
  const done = task.status === 'done';
  const name = task.station_name ?? task.station_code;
  return (
    <li className="rounded-2xl bg-white shadow-card ring-1 ring-line">
      <div className="flex items-center gap-3 px-4 py-3">
        {task.is_emergency
          ? <span className="w-6 text-center text-amber-700" title="Emergency station"><AlertIcon className="mx-auto h-5 w-5" /></span>
          : <span className="w-6 text-center text-sm font-bold text-muted">{task.seq}</span>}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-bold text-ink">{name} <span className="font-medium text-muted">({task.station_code})</span></span>
          <span className="block text-xs text-slate-600">
            {task.planned_arrival || task.planned_departure ? `${task.planned_arrival?.slice(0, 5) ?? '—'} – ${task.planned_departure?.slice(0, 5) ?? '—'}` : 'No timetable'}
            {task.is_emergency && ' · added by the crew'}
            {!task.is_active && ' · no longer on the list'}
            {!done && task.prev_station_code && ` · alert ${task.prev_is_task ? 'leaving' : 'near'} ${task.prev_station_name ?? task.prev_station_code}`}
          </span>
        </span>
        {task.is_emergency && <Badge tone="amber">Emergency</Badge>}
        <Badge tone={done ? 'green' : 'slate'}>{done ? 'Done' : 'Pending'}</Badge>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line/70 px-4 py-2">
        {task.records.length > 0 && (
          <button type="button" className="btn-link text-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {task.records.length} record{task.records.length > 1 ? 's' : ''}
          </button>
        )}
        <span className="flex-1" />
        {canCapture && blockedBy && (
          <span className="text-xs font-semibold text-slate-500" data-testid="station-locked">Do {blockedBy.station_name ?? blockedBy.station_code} first</span>
        )}
        {canCapture && !blockedBy && (
          <button type="button" className="btn-primary min-h-11" aria-label={`Capture ${name} ${done ? 'done' : 'pending'}`} onClick={onCapture}>
            <CameraIcon className="h-5 w-5" /> {done ? 'Add record' : 'Capture'}
          </button>
        )}
      </div>
      {open && (
        <ul className="space-y-3 border-t border-line/70 px-4 py-3">
          {task.records.map((r) => (
            <li key={r.id} className="space-y-2 text-sm" data-testid="station-record">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{r.created_by_name ?? 'Crew'}</span>
                <span className="text-muted">{fmtDateTime(r.device_timestamp)}</span>
                <SyncState record={r} />
                {r.location_status !== 'ok' && <Badge tone="amber">No location</Badge>}
                {(r.risk_flags ?? []).includes('far_from_station') && <Badge tone="amber">Far from station</Badge>}
              </div>
              {r.location_name && <p className="flex items-center gap-1 text-xs text-slate-600"><PinIcon className="h-3.5 w-3.5 shrink-0" /> {r.location_name}</p>}
              {r.remarks && <p className="text-slate-700">{r.remarks}</p>}
              {r.photo_media_ids.map((id, i) => <MediaPreview key={id} id={id} label={`Photo ${i + 1}`} />)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

// Any station of the journey's route, outbound or return. One already on the list opens its own capture.
function EmergencyPicker({ journey, activity, data, onPick, onCancel }) {
  const route = data.route ?? {};
  const directions = [1, 2].filter((d) => route[d]?.length);
  const [direction, setDirection] = useState(directions[0] ?? 1);
  const [q, setQ] = useState('');
  const listed = useMemo(() => new Map(data.tasks.map((t) => [`${t.direction}:${t.station_code}`, t])), [data.tasks]);
  const trainNo = direction === 1 ? journey.train_no : (journey.linked_train_no ?? data.tasks.find((t) => t.direction === 2)?.train_no ?? '');
  const needle = q.trim().toLowerCase();
  const halts = (route[direction] ?? []).filter((h) => !needle || h.code.toLowerCase().includes(needle) || (h.name ?? '').toLowerCase().includes(needle));

  function pick(h) {
    const existing = listed.get(`${direction}:${h.code}`);
    if (existing) return onPick(existing);
    return onPick({
      id: crypto.randomUUID(), journey_id: journey.id, activity_type: activity, direction, train_no: trainNo,
      station_code: h.code, station_name: h.name, seq: 0, is_active: true, is_emergency: true, records: [], status: 'pending',
    });
  }

  return (
    <div className="space-y-4" data-testid="emergency-picker">
      <PageHeader back={null} title="Add emergency station"
        barAction={<button type="button" className="icon-btn" aria-label="Cancel" onClick={onCancel}><XIcon className="h-6 w-6" /></button>} />
      <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
        {activity === 'watering'
          ? 'Water ran out before the next watering station? Choose the station where the coaches are being watered.'
          : 'Bins full before the next garbage station? Choose the station where the garbage is being collected.'}
        {' '}The camera opens next; the station is added to the list when you save.
      </p>
      {directions.length > 1 && (
        <Segmented label="Direction" value={direction} onChange={setDirection}
          options={directions.map((d) => ({ value: d, label: DIRECTION[d] }))} />
      )}
      <label className="relative block">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <input className="input pl-9" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search station name or code" aria-label="Search station" />
      </label>
      {!directions.length ? <Empty title="Route not known">This journey's route is not on this device yet. Go online and open this screen again.</Empty>
        : !halts.length ? <Empty title="No station found">Try another name or code.</Empty> : (
          <ul className="divide-y divide-line/70 overflow-hidden rounded-2xl bg-white shadow-card ring-1 ring-line" aria-label={`${DIRECTION[direction]} stations`}>
            {halts.map((h) => {
              const onList = listed.get(`${direction}:${h.code}`);
              return (
                <li key={h.code}>
                  <button type="button" className="tap flex w-full items-center gap-3 px-4 py-3 text-left" onClick={() => pick(h)}>
                    <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">{h.name ?? h.code} <span className="font-medium text-muted">({h.code})</span></span>
                    {onList ? <Badge tone={onList.status === 'done' ? 'green' : 'slate'}>On list</Badge> : <CameraIcon className="h-5 w-5 text-brand-700" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
    </div>
  );
}

// Stations are done in route order (outbound, then return): a pending station opens only once every listed
// station before it is done, so the crew cannot skip one. Emergency stations neither wait nor block, and a
// station already done can always take another record. Returns task id -> the station it waits for.
export function blockingStations(tasks) {
  const out = new Map();
  let open = null;
  for (const g of groupByDirection(tasks)) {
    for (const t of g.tasks) {
      if (t.is_emergency || !t.is_active) continue;
      if (t.status === 'done') continue;
      if (open) out.set(t.id, open);
      else open = t;
    }
  }
  return out;
}

export default function StationActivity({ journeyId, activity }) {
  const { me } = useSession();
  const journey = useResource(`/journeys/${journeyId}`);
  const res = useResource(ACTIVITY_LABELS[activity] ? `/journeys/${journeyId}/activities/${activity}` : null);
  const [target, setTarget] = useState(null);
  const [picking, setPicking] = useState(false);
  const back = `#/journeys/${journeyId}`;

  if (!ACTIVITY_LABELS[activity]) return <ErrorNote error={{ message: 'This page does not exist.' }} />;
  if ((journey.loading && !journey.data) || (res.loading && !res.data)) return <Loading />;
  if (!journey.data) return <ErrorNote error={journey.error} onRetry={journey.reload} />;
  const j = journey.data;
  const access = stationActivityAccess(me, activity, j);
  if (!access.view) return <><PageHeader back={back} title={ACTIVITY_LABELS[activity]} /><ErrorNote error={{ message: 'This screen is not available for your role.' }} /></>;
  if (!res.data) return <><PageHeader back={back} title={ACTIVITY_LABELS[activity]} /><ErrorNote error={res.error} onRetry={res.reload} /></>;
  const data = res.data;
  const canCapture = access.capture && j.state === 'active';
  const blockers = blockingStations(data.tasks);

  if (picking && !target) {
    return <EmergencyPicker journey={j} activity={activity} data={data} onCancel={() => setPicking(false)}
      onPick={(t) => { setPicking(false); setTarget(t); }} />;
  }
  if (target) {
    return (
      <Review journey={j} activity={activity} task={target} remarksRequired={!!data.remarks_required?.[target.direction]}
        onCancel={() => setTarget(null)} onDone={() => { setTarget(null); res.reload(); }} />
    );
  }
  return (
    <>
      <PageHeader back={back} title={ACTIVITY_LABELS[activity]} subtitle={`${j.train_no} · ${j.train_name ?? ''}`}
        actions={<span className="rounded-full bg-brand-100 px-3 py-1 text-sm font-bold text-brand-800" data-testid="station-counter">{data.done}/{data.total} done</span>} />
      <StaleNote stale={res.stale} cachedAt={res.cachedAt} />
      {!canCapture && access.capture && <p className="mb-3 text-sm text-slate-600">Stations can be recorded while the journey is under way.</p>}
      {access.capture && (j.state === 'active' || j.state === 'scheduled') && data.total > 0 && <StationAlertsNotice />}
      {data.total === 0 ? <Empty title="No stations">Train Master lists no stations for this activity on this journey.</Empty> : (
        groupByDirection(data.tasks).map((g) => (
          <section key={g.direction} className="mb-5" aria-label={`${DIRECTION[g.direction]} ${g.train_no}`}>
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-muted">{DIRECTION[g.direction]} · {g.train_no}</h2>
            <ul className="space-y-3">
              {g.tasks.map((t) => <StationRow key={t.id} task={t} canCapture={canCapture} blockedBy={blockers.get(t.id)} onCapture={() => setTarget(t)} />)}
            </ul>
          </section>
        ))
      )}
      {canCapture && (
        <button type="button" className="tap mb-5 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-amber-400 bg-amber-50 px-4 py-3 text-[15px] font-bold text-amber-900"
          onClick={() => setPicking(true)}>
          <PlusIcon className="h-5 w-5" /> Add emergency station
        </button>
      )}
    </>
  );
}
