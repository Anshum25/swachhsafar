import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { useResource, useSession } from '../../app/session.jsx';
import { useNotify } from '../../app/Layout.jsx';
import JourneyPicker from '../../components/JourneyPicker.jsx';
import MediaPreview from '../../components/MediaPreview.jsx';
import { GpsCapture, PhotoCapture, VideoCapture, mediaItem, outcomeToast, savedLocally } from '../../components/Capture.jsx';
import {
  Badge, ConfirmDialog, DataState, DetailList, Dialog, Empty, ErrorNote, Field, FilterBar, Loading, OnlineButton, PageHeader, Pager, Panel, Segmented, Select,
  StaleNote, SubmitBar, SyncBadge, SyncState, Table, Tabs, fmtDateTime,
} from '../../components/ui.jsx';
import { CheckBoldIcon, MessageIcon, TrainSolidIcon } from '../../components/Icons.jsx';
import { deviceTimestamp, legacyBand, stampLines } from '../../utils/capture.js';
import { COACH_CLASSES, classLabel } from '../../utils/coaches.js';
import { columnDay, columnInfo, columnLabel, gridColumns, inspectionStatus, roundColumns, shortSlot, slotLabel } from '../../utils/inspectionRounds.js';
import { legHead } from '../../utils/direction.js';
import { useSecurityGate } from '../../security/SecurityProvider.jsx';

const PHASES = { B: 'Before', A: 'After' };
const CLASSES = [{ value: '', label: 'All coaches' }, ...COACH_CLASSES];

function StatusBadge({ record }) {
  const s = inspectionStatus(record);
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

function InspectDialog({ target, journey, onClose, onDone }) {
  const { queue } = useSession();
  const notify = useNotify();
  const [gps, setGps] = useState(null);
  // The street address of the fix, stamped on the photo with the coordinates and time (as attendance photos are).
  const [address, setAddress] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [video, setVideo] = useState(null);
  const [comments, setComments] = useState('');
  const [busy, setBusy] = useState(false);
  const gate = useSecurityGate('location');
  // Re-made only when the place changes, so the time on the photo does not move on while the form is open.
  const place = address ?? gps?.location_name ?? null;
  const stamp = useMemo(() => stampLines({ ...gps, address: place }), [gps?.latitude, gps?.longitude, gps?.gps_accuracy_m, place]); // eslint-disable-line react-hooks/exhaustive-deps


  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    const mediaId = crypto.randomUUID();
    const videoId = video ? crypto.randomUUID() : null;
    // Saved on the device, then delivered behind the screen: the photo (and video) upload does not hold the
    // form open on a slow network. The tile shows amber until the server has it, then green.
    const outcome = await queue.submit({
      background: true,
      type: 'inspection.create',
      payload: {
        id: crypto.randomUUID(), journey_id: journey.id, coach_code: target.coach, day: target.day, round: target.round,
        phase: target.phase, comments: comments.trim() || null, device_timestamp: deviceTimestamp(), ...gps, photo_media_id: mediaId, video_media_id: videoId,
        ...gate.evidence(),
      },
      media: [
        { id: mediaId, division_id: journey.division_id, kind: 'inspection_photo', dataUrl: photo },
        ...(video ? [await mediaItem(video, { id: videoId, kind: 'inspection_video', divisionId: journey.division_id })] : []),
      ],
    });
    setBusy(false);
    if (outcome.background && outcome.status === 'queued') notify('success', 'Inspection saved. The photo is uploading in the background.');
    else outcomeToast(notify, outcome, 'Inspection');
    onDone(outcome);
  }

  return (
    <Dialog open title={`${target.coach} (${PHASES[target.phase]} Journey)`} onClose={onClose} onSubmit={submit}
      footer={<SubmitBar busy={busy} disabled={!gps || !photo || !gate.allowed} label="Save Now" icon={<CheckBoldIcon />} onCancel={onClose} flush />}>
      <div className="space-y-4">
        <p className="-mt-1 text-center text-xs font-medium text-muted">{slotLabel(journey, target.day, target.round)} · {journey.train_no}</p>
        <PhotoCapture value={photo} onChange={setPhoto} required stamp={stamp} compact />
        <Field label={<span className="inline-flex items-center gap-1.5 font-semibold text-ink"><MessageIcon className="h-4 w-4 text-ink" />Summary</span>}>
          <textarea className="input" rows={3} maxLength={2000} placeholder="Summary of the inspection: cleanliness, issues found, work done…" value={comments} onChange={(e) => setComments(e.target.value)} />
        </Field>
        <GpsCapture value={gps} onChange={setGps} onAddress={setAddress} />
        {gate.notice}
        <VideoCapture value={video} onChange={setVideo} />
      </div>
    </Dialog>
  );
}

// Coach × column × row × phase grid: one card per coach. Columns are the train's rounds (going + return,
// "Round 1, Round 2 ..."; an older train: a column per day), rows its inspections in each, with a B (before)
// and A (after) cell per row (utils/inspectionRounds.js). Every cell of an open day can be inspected, in any order (photo + summary); each cell once,
// enforced by the local repository and by the server.
// Reference matrix: a plain letter for a slot that is done (green) or was missed (red), a solid blue tile for
// the slot that can be inspected now, amber for one saved on this device, grey for one not open yet.
const CELL_STYLE = {
  taken: 'text-success bg-success/10',
  pending: 'bg-amber-400 text-white',
  open: 'bg-brand-700 text-white shadow-[0_2px_6px_rgba(7,89,214,0.35)] hover:bg-brand-800 active:scale-90',
  missed: 'text-red-500',
  locked: 'text-slate-400',
};
const LEGEND = [['taken', 'Done'], ['open', 'Inspect now'], ['pending', 'Draft'], ['missed', 'Missed'], ['locked', 'Not open']];

// A column's heading: "Round 1 ↓ Down" / "Round 1 ↑ Up" for the going / return rounds (named as Train Master
// says: utils/direction.js), "Day 2 · R1" day-wise.
function ColumnHead({ journey: j, column }) {
  const { round, leg } = columnInfo(j, column);
  if (!leg) return columnLabel(j, column);
  const head = legHead(j, leg === 'down');
  return (
    <>
      Round {round}
      <span className={`ml-1 text-[11px] ${head.tone}`}>{head.arrow} {head.name}</span>
    </>
  );
}

// The coach last open on this journey's grid, kept on the device so coming back (or the app being restarted by
// Android while the phone's camera app was in front) lands on the same coach.
const coachKey = (journeyId) => `swachh.inspect.coach.${journeyId}`;
const savedCoach = (journeyId) => { try { return localStorage.getItem(coachKey(journeyId)); } catch { return null; } };
const saveCoach = (journeyId, code) => { try { localStorage.setItem(coachKey(journeyId), code); } catch { /* private mode */ } };

// One coach's card: a column per round, a row per inspection, a B/A cell per row. Only the chosen coach is drawn
// (a long train is 19 coaches x 64 inspections x 5 rounds, about 6,000 cells, too many for a phone at once),
// and each cell finds its status in an index made once instead of searching the coach's list.
const CoachCard = memo(function CoachCard({ journey: j, coach, days, phases, rounds, local, canSubmit, openDay, finished, coachClass, onPick }) {
  const index = useMemo(() => new Map(days.flatMap((d) => d.cells.map((x) => [`${d.day}:${x.round}:${x.phase}`, x]))), [days]);
  const missed = (day) => finished || (openDay != null && day < openDay);
  const numbered = rounds.length > 1; // each row carries its number, so nobody has to count down to inspection 17
  return (
    <section className="card px-3 pb-3 pt-2.5" aria-label={`Coach ${coach}`}>
      <div className="relative mb-2 text-center">
        <h3 className="text-[17px] font-extrabold text-brand-900">{coach}</h3>
        <span className="absolute right-0 top-1/2 -translate-y-1/2 rounded-full bg-canvas px-2 py-0.5 text-[11px] font-semibold text-muted">
          {classLabel(coachClass)} · {days.reduce((n, d) => n + d.done, 0)}/{days.reduce((n, d) => n + d.required, 0)}
        </span>
      </div>
      <div className="overflow-x-auto">
        <div className="grid min-w-full gap-x-1 gap-y-1.5" style={{ gridTemplateColumns: `${numbered ? '1.75rem ' : ''}repeat(${days.length}, minmax(3.6rem, 1fr))` }}>
          {numbered && <p className="sticky left-0 z-10 bg-white text-center text-[12.5px] font-semibold text-muted">#</p>}
          {days.map((d) => (
            <p key={d.day} className={`text-center text-[12.5px] font-semibold ${d.day_open ? 'text-brand-700' : 'text-ink'}`}><ColumnHead journey={j} column={d.day} />{d.day_open && j.daywise && <span className="ml-0.5 inline-block h-1.5 w-1.5 -translate-y-0.5 rounded-full bg-brand-600" />}</p>
          ))}
          {rounds.map((r) => [
            numbered && <span key={`n${r}`} className="sticky left-0 z-10 grid h-[26px] place-items-center bg-white text-[12px] font-bold tabular-nums text-muted" aria-hidden="true">{r}</span>,
            ...days.map((d) => (
              <div key={`${r}:${d.day}`} className="flex justify-center gap-1.5">
                {phases.map((ph) => {
                  const cell = index.get(`${d.day}:${r}:${ph}`);
                  const key = `${coach}:${d.day}:${r}:${ph}`;
                  // Saved here and not on the server yet: amber, until the server lists it as taken.
                  const status = cell?.status === 'taken' ? 'taken' : local[key] ? 'pending' : cell?.status ?? 'locked';
                  const look = status === 'locked' && missed(d.day) ? 'missed' : status;
                  const clickable = canSubmit && status === 'open';
                  return (
                    <button key={ph} type="button" disabled={!clickable}
                      onClick={() => onPick({ coach, day: d.day, round: r, phase: ph, key })}
                      className={`grid h-[26px] w-[26px] place-items-center rounded-[5px] text-[13px] font-extrabold transition duration-150 ${CELL_STYLE[look]}`}
                      aria-label={`Coach ${coach} ${slotLabel(j, d.day, r)} ${PHASES[ph]} ${status}`}
                      title={`${slotLabel(j, d.day, r)} · ${PHASES[ph]} · ${status === 'pending' ? 'draft, saved on device' : look}`}>
                      {ph}
                    </button>
                  );
                })}
              </div>
            ))])}
        </div>
      </div>
      {numbered && <p className="mt-2 text-center text-[11px] text-slate-400">One row per {roundColumns(j) ? 'inspection' : 'round'} (1–{rounds.length}) · B = before, A = after</p>}
    </section>
  );
});

function InspectionGrid({ journey: j, grid }) {
  const { can } = useSession();
  const [cls, setCls] = useState('');
  const [target, setTarget] = useState(null);
  const [local, setLocal] = useState({});
  const [picked, setPicked] = useState(() => savedCoach(j.id));
  // While the photo window is open the grid behind it is taken down (its height kept, so the page does not
  // jump): the memory it holds is free before the phone's camera app opens, so Android is less likely to
  // close the app in the background and lose the photo.
  const holder = useRef(null);
  const [hold, setHold] = useState(0);
  const onPick = useCallback((t) => { setHold(holder.current?.offsetHeight ?? 0); setTarget(t); }, []);

  const phases = useMemo(() => [j.before_inspection_enabled && 'B', j.after_inspection_enabled && 'A'].filter(Boolean), [j.before_inspection_enabled, j.after_inspection_enabled]);
  const rounds = useMemo(() => Array.from({ length: j.inspection_rounds_per_day }, (_, i) => i + 1), [j.inspection_rounds_per_day]);
  const classOf = (code) => j.coaches.find((c) => c.code === code)?.classification;
  const rows = useMemo(() => (grid.data ?? []).filter((c) => !cls || j.coaches.find((x) => x.code === c.coach_code)?.classification === cls), [grid.data, cls, j.coaches]);
  const byCoach = useMemo(() => {
    const m = new Map();
    for (const c of rows) m.set(c.coach_code, [...(m.get(c.coach_code) ?? []), c]);
    return [...m.entries()].map(([coach, days]) => [coach, days.sort((a, b) => a.day - b.day)]);
  }, [rows]);
  const coaches = useMemo(() => byCoach.map(([coach, days]) => ({
    coach, days,
    done: days.reduce((n, d) => n + d.done, 0),
    required: days.reduce((n, d) => n + d.required, 0),
    open: days.some((d) => d.cells.some((x) => x.status === 'open')),
  })), [byCoach]);
  // The coach chosen before, else the first with a cell to inspect now, else the first.
  const current = coaches.find((c) => c.coach === picked) ?? coaches.find((c) => c.open) ?? coaches[0];
  const choose = (code) => { setPicked(code); saveCoach(j.id, code); };
  const done = rows.reduce((n, c) => n + c.done, 0);
  const required = rows.reduce((n, c) => n + c.required, 0);
  const openDay = (grid.data ?? []).find((c) => c.day_open)?.day;
  // A locked slot of a day that has passed (or of a finished journey) was missed, not merely not open yet.
  const finished = j.state === 'history' || j.state === 'cancelled';
  const classes = [...new Set(j.coaches.map((c) => c.classification))].length > 1;

  return (
    <>
      <StaleNote stale={grid.stale} />
      <div className="card mb-4 space-y-3 py-3.5">
        <div>
          <div className="flex justify-between text-[13px]"><span className="font-semibold text-ink">Completion{openDay && j.daywise ? ` · today is Day ${roundColumns(j) ? columnDay(j, openDay) : openDay}` : ''}</span><span className="font-semibold tabular-nums text-brand-700">{done}/{required}</span></div>
          <div className="mt-1.5 h-2 rounded-full bg-brand-100"><div className="h-2 rounded-full bg-brand-600 transition-[width] duration-500" style={{ width: `${required ? (done / required) * 100 : 0}%` }} /></div>
        </div>
        {classes && <Segmented label="Coach class" value={cls} onChange={setCls} options={CLASSES} />}
        {coaches.length > 0 && (
          <div>
            <p className="mb-1.5 text-[12px] font-semibold text-muted">Coach</p>
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Coach">
              {coaches.map((c) => {
                const on = c.coach === current?.coach;
                return (
                  <button key={c.coach} type="button" role="tab" aria-selected={on} onClick={() => choose(c.coach)}
                    className={`relative min-w-[3.4rem] rounded-xl px-2.5 py-1 text-center ring-1 transition duration-150 ${on ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-ink ring-line hover:bg-brand-50'}`}>
                    <span className="block text-[14px] font-extrabold leading-tight">{c.coach}</span>
                    <span className={`block text-[10.5px] font-semibold tabular-nums leading-tight ${on ? 'text-white/80' : 'text-muted'}`}>{c.done}/{c.required}</span>
                    {c.open && !on && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-brand-600 ring-2 ring-white" title="Inspections open now" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-[11.5px] font-medium text-muted">
          {LEGEND.map(([k, t]) => (
            <span key={k} className="inline-flex items-center gap-1.5"><span className={`grid h-4.5 w-4.5 place-items-center rounded text-[10px] font-bold ${CELL_STYLE[k]}`}>A</span>{t}</span>
          ))}
        </div>
      </div>
      {!current ? <Empty title="No coaches to inspect." /> : (
        <div ref={holder}>
          {target ? <div style={{ height: hold }} aria-hidden="true" /> : (
            <CoachCard journey={j} coach={current.coach} days={current.days} phases={phases} rounds={rounds} local={local}
              canSubmit={can('inspections.submit')} openDay={openDay} finished={finished} coachClass={classOf(current.coach)} onPick={onPick} />
          )}
        </div>
      )}
      {target && (
        <InspectDialog target={target} journey={j} onClose={() => setTarget(null)}
          onDone={(outcome) => {
            if (savedLocally(outcome) && outcome.status !== 'synced') setLocal((l) => ({ ...l, [target.key]: true }));
            setTarget(null);
            grid.reload();
          }} />
      )}
    </>
  );
}

function InspectionDetail({ record, journey, onClose, onChanged }) {
  const { canIn, ops } = useSession();
  const notify = useNotify();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(null);
  // inspections.delete (Role rights): a record on the server can be deleted; its slot opens again to be retaken.
  const deletable = canIn('inspections.delete', record.division_id) && record.sync_status !== 'pending';
  const remove = async () => {
    setDeleting(true);
    setError(null);
    try {
      await ops.inspections.delete(record.id);
      notify('success', 'Inspection deleted. Its slot is open again.');
      setConfirming(false);
      onChanged?.();
    } catch (e) {
      setError(e);
    } finally {
      setDeleting(false);
    }
  };
  const inspector = [...(journey.supervisor_id ? [{ user_id: journey.supervisor_id, name: journey.supervisor_name }] : []), ...journey.staff].find((s) => s.user_id === record.created_by_id)?.name;
  return (
    <Dialog open title={`Coach ${record.coach_code} · ${shortSlot(journey, record.day, record.round)} · ${PHASES[record.phase]}`} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2"><StatusBadge record={record} /><SyncBadge status={record.sync_status} error={record.last_sync_error} />
          {record.coach_class && <Badge>{classLabel(record.coach_class)}</Badge>}</div>
        {record.origin === 'server' && !record.device_timestamp && <p className="text-xs text-slate-500">Recorded on the server; its details are shown when online.</p>}
        <DetailList items={[
          ['Captured (device)', record.device_timestamp ? fmtDateTime(record.device_timestamp) : null],
          ['Received (server)', record.server_timestamp ? fmtDateTime(record.server_timestamp) : null],
          ['Place', record.location_name ?? null],
          ['GPS', record.latitude != null ? `${record.latitude.toFixed(5)}, ${record.longitude.toFixed(5)}${record.gps_accuracy_m != null ? ` ±${Math.round(record.gps_accuracy_m)} m` : ''}` : null],
          ['Inspector', inspector ?? (record.created_by_id ? 'Other user' : null)],
          ['Summary', record.comments],
        ]} />
        <div className="grid gap-3 sm:grid-cols-2">
          {record.photo_media_id && <MediaPreview id={record.photo_media_id} label="Inspection photo" band={legacyBand({ ...record, at: record.device_timestamp ?? record.server_timestamp })} />}
          {record.video_media_id && <MediaPreview id={record.video_media_id} kind="video" label="Inspection video" />}
        </div>
        {deletable && (
          <OnlineButton className="btn-secondary w-full text-red-700" onClick={() => setConfirming(true)}>Delete inspection</OnlineButton>
        )}
      </div>
      <ConfirmDialog open={confirming} title="Delete this inspection?" confirmLabel="Delete" danger busy={deleting}
        onClose={() => { setConfirming(false); setError(null); }} onConfirm={remove}>
        <p>Coach {record.coach_code} · {shortSlot(journey, record.day, record.round)} · {PHASES[record.phase]} is removed and its slot opens again, so the inspection can be taken again. This cannot be undone.</p>
        <ErrorNote error={error} />
      </ConfirmDialog>
    </Dialog>
  );
}

// Journey-wise and coach-wise inspection records (GET /inspections).
function InspectionRecords({ journey: j }) {
  const [coach, setCoach] = useState('');
  const [day, setDay] = useState('');
  const [phase, setPhase] = useState('');
  const [pageNo, setPageNo] = useState(1);
  const [open, setOpen] = useState(null);
  const res = useResource('/inspections', {
    journey_id: j.id, coach_code: coach, day, phase, page: pageNo, page_size: 50,
  });
  const filter = (fn) => (v) => { fn(v); setPageNo(1); };
  return (
    <Panel title="Inspection records">
      <FilterBar>
        <Field label="Coach"><Select value={coach} onChange={filter(setCoach)} placeholder="All coaches" options={j.coaches.map((c) => ({ value: c.code, label: c.code }))} /></Field>
        <Field label={roundColumns(j) ? 'Round' : 'Day'}><Select value={day} onChange={filter(setDay)} placeholder={roundColumns(j) ? 'All rounds' : 'All days'} options={Array.from({ length: gridColumns(j) }, (_, i) => ({ value: String(i + 1), label: columnLabel(j, i + 1) }))} /></Field>
        <Field label="Phase"><Select value={phase} onChange={filter(setPhase)} placeholder="Both" options={Object.entries(PHASES).map(([value, l]) => ({ value, label: l }))} /></Field>
      </FilterBar>
      <DataState res={res} empty="No inspections match.">
        {(page) => (
          <>
            <Table rows={page.items} onRowClick={setOpen} columns={[
              { key: 'coach', label: 'Coach', render: (r) => <span className="font-semibold">{r.coach_code}</span> },
              { key: 'slot', label: roundColumns(j) ? 'Round · inspection · phase' : 'Day · round · phase', render: (r) => `${shortSlot(j, r.day, r.round)} · ${PHASES[r.phase]}` },
              { key: 'when', label: 'Captured', render: (r) => fmtDateTime(r.device_timestamp ?? r.server_timestamp) },
              { key: 'sync', label: 'Sync', render: (r) => <SyncState record={r} /> },
              { key: 'status', label: 'Status', render: (r) => <StatusBadge record={r} /> },
            ]} />
            <Pager data={page} onPage={setPageNo} />
          </>
        )}
      </DataState>
      {open && <InspectionDetail record={open} journey={j} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); res.reload(); }} />}
    </Panel>
  );
}

function JourneyInspection({ id }) {
  const { can } = useSession();
  const journey = useResource(`/journeys/${id}`);
  const grid = useResource(`/inspections/journeys/${id}/status`);
  const [tab, setTab] = useState('grid');
  const j = journey.data;

  if ((journey.loading && !j) || (grid.loading && !grid.data)) return <Loading />;
  if (!j || !grid.data) return <ErrorNote error={journey.error ?? grid.error} onRetry={() => { journey.reload(); grid.reload(); }} />;
  const tabs = [{ value: 'grid', label: 'Inspect' }, ...(can('inspections.read') ? [{ value: 'records', label: 'Records' }] : [])];

  return (
    <>
      <PageHeader back={`#/journeys/${j.id}`} title="Inspection" />
      <p className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-brand-900">
        <TrainSolidIcon className="h-4.5 w-4.5 text-brand-700" /><span className="truncate">{j.train_name} · {j.train_no}</span>
      </p>
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'records' ? <InspectionRecords journey={j} /> : <InspectionGrid journey={j} grid={grid} />}
    </>
  );
}

export default function Inspections({ parts }) {
  if (parts[0]) return <JourneyInspection id={parts[0]} key={parts[0]} />;
  return (
    <>
      <PageHeader title="Inspection" subtitle="Photo inspections: any round, before or after, in any order" />
      <JourneyPicker base="/inspections" />
    </>
  );
}
