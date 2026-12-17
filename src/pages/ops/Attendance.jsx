import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useResource, useSession } from '../../app/session.jsx';
import { useNotify } from '../../app/Layout.jsx';
import JourneyPicker from '../../components/JourneyPicker.jsx';
import MediaPreview from '../../components/MediaPreview.jsx';
import { GpsCapture, PhotoCapture, outcomeToast, savedLocally } from '../../components/Capture.jsx';
import {
  ConfirmDialog, DataState, DetailList, Dialog, Empty, ErrorNote, Field, FilterBar, Loading, OnlineButton, PageHeader, Pager, Panel, Select, SubmitBar, SyncBadge,
  SyncState, Table, Tabs, fmtDateTime,
} from '../../components/ui.jsx';
import { CameraSolidIcon, CheckBoldIcon, CheckIcon, FingerprintIcon, LockSolidIcon, RefreshIcon, Spinner, TrainSolidIcon, UserSolidIcon, UsersIcon, XIcon } from '../../components/Icons.jsx';
import { deviceTimestamp, stampDataUrl, stampLines } from '../../utils/capture.js';
import { FaceCheckNote, faceFields, useFaceCheck } from '../../face/FaceCheck.jsx';
import { FingerprintButton, FingerprintCheckNote, useFingerprintCheck } from '../../fingerprint/FingerprintCheck.jsx';
import { DEFAULT_MATCH_SCORE, fingerprintFields } from '../../fingerprint/fingerprintMatch.js';
import { useFingerprintAttendance } from '../../fingerprint/useFingerprintAttendance.js';
import LiveFaceCapture from '../../face/LiveFaceCapture.jsx';
import GroupPhotoCapture from '../../face/GroupPhotoCapture.jsx';
import { FACE_MODEL } from '../../face/faceMatch.js';
import { useSecurityGate } from '../../security/SecurityProvider.jsx';
import { getSharedLocationGuard } from '../../security/location.js';
import { currentLeg, methodsOf, nextStageFor, withPassed } from '../../database/attendanceRepository.js';
import { stageCaption, stageInfo, stageLabel, stagesOf } from '../../utils/attendanceStages.js';
import { isOutside, kmToStation, outsideMessage, stageRouteCheck, trainPosition } from '../../utils/routeWindow.js';

// A status cell with its stage's name and station. Cells from a server that predates station-wise
// attendance carry only the stage number, so they take the journey's stage descriptor.
const describe = (stages, cell) => (cell.label ? cell : { ...stageInfo(stages, cell.stage), ...cell, label: stageInfo(stages, cell.stage).label });
// Only sent when the stage has a station, so a journey on the five legacy stages submits what it always did.
const stationField = (st) => (st?.station_code ? { station_code: st.station_code } : {});

// Is the fix on the stretch of route this stage is open for (its station to its valid-until station)? Read
// from the journey's own stage list, which carries the window offline. null: not checked.
function routeCheckFor(journey, stage, gps, policy) {
  if (!gps || !policy) return null;
  const info = stageInfo(stagesOf(journey), stage);
  const check = stageRouteCheck(info, gps, policy);
  return check && { ...check, info, blocked: check.mode === 'block' && isOutside(check) };
}

function RouteNote({ check, name }) {
  if (!isOutside(check)) return null;
  const who = name ? `${name}: ` : '';
  return check.blocked
    ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm font-medium text-red-700" role="alert">{who}{outsideMessage(check.info, check)}</p>
    : <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800" role="status">{who}{outsideMessage(check.info, check)} It will be recorded for review.</p>;
}

const ROUTE_STATUS = { inside: 'On its stretch of route', before: 'Before its station', after: 'Past its valid-until station',
  off_route: 'Away from the route', unknown: 'Not checked (station locations unknown)' };
const routeCheckText = (c) => (c ? `${ROUTE_STATUS[c.status] ?? c.status}${c.status !== 'unknown' && c.status !== 'inside' && c.off_route_km != null ? ` · ${c.off_route_km} km away` : ''}` : null);

// Stage mark (reference: green check = taken, purple camera = capture now, grey lock = not open yet);
// amber = saved on this device, waiting to sync; red cross = missed, the train has left the last station
// this attendance stayed open at, so it can no longer be taken and the stage after it has opened.
const MARK = {
  taken: { label: 'text-success', node: <span className="grid h-8 w-8 place-items-center rounded-full bg-success text-white shadow-[0_3px_8px_rgba(37,180,90,0.35)]"><CheckBoldIcon className="h-4.5 w-4.5" /></span> },
  pending: { label: 'text-amber-700', node: <span className="grid h-8 w-8 place-items-center rounded-full bg-amber-400 text-white"><RefreshIcon className="h-4.5 w-4.5" /></span> },
  next: { label: 'text-camera', node: <span className="grid h-8 w-8 place-items-center rounded-xl bg-camera/12 text-camera"><CameraSolidIcon className="h-6 w-6" /></span> },
  locked: { label: 'text-slate-500', node: <span className="grid h-8 w-8 place-items-center text-locked"><LockSolidIcon className="h-6 w-6" /></span> },
  missed: { label: 'text-red-600', node: <span className="grid h-8 w-8 place-items-center rounded-full bg-red-100 text-red-600"><XIcon className="h-4.5 w-4.5" /></span> },
};
// The fingerprint attendance's "capture now": a finger instead of the camera, in the same place.
const FINGER_NEXT = { label: 'text-brand-700', node: <span className="grid h-8 w-8 place-items-center rounded-xl bg-brand-100 text-brand-700"><FingerprintIcon className="h-6 w-6" /></span> };
const markOf = (state, method) => (state === 'next' && method === 'fingerprint' ? FINGER_NEXT : MARK[state]);
const LegendDot = ({ state, method, children }) => (
  <span className="inline-flex items-center gap-1.5"><span className="inline-block origin-left scale-[0.6]">{markOf(state, method).node}</span><span className="-ml-3">{children}</span></span>
);

// How each record established identity (attendance.identified_by); group records share a submission id.
const METHOD = { group_photo: 'Group photo', face: 'Face', fingerprint: 'Fingerprint' };
const methodOf = (r) => METHOD[r.identified_by] ?? (r.group_submission_id ? 'Group' : 'Individual');
const gpsText = (r) => (r.latitude != null ? `${r.latitude.toFixed(5)}, ${r.longitude.toFixed(5)}${r.gps_accuracy_m != null ? ` ±${Math.round(r.gps_accuracy_m)} m` : ''}` : null);

// What is written across the bottom of a live-camera attendance photo: place name (when known), lat/long
// and the capture time.
const liveStamp = (gps, address) => stampLines({ ...gps, address: address ?? gps?.location_name ?? null });

function CaptureDialog({ target, journey, onClose, onDone }) {
  const { queue } = useSession();
  const notify = useNotify();
  const [gps, setGps] = useState(null);
  const [address, setAddress] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [busy, setBusy] = useState(false);
  const policy = useResource(`/divisions/${journey.division_id}/policy`);
  const faceOn = policy.data?.attendance_face_verification === true;
  // `cameraOn`: the photo is taken by the app from the live camera, never chosen from the gallery, and
  // a blink has to be seen before it is taken -- a photograph of a face, on paper or on another phone,
  // does not blink, and without that anyone could mark anyone else present with a picture of them.
  // Only a blink is asked for: the camera captures the moment the blink is seen (no head turn), also where
  // the division requires liveness -- the blink is the liveness proof.
  const cameraOn = faceOn || policy.data?.face_liveness_required === true;
  const [liveness, setLiveness] = useState(cameraOn ? null : 'not_required');
  const face = useFaceCheck({ photo, employeeId: target.staff.employee_id, enabled: faceOn, threshold: policy.data?.face_match_threshold ?? 0.5 });
  // Fingerprint is its own attendance now (policy attendance_methods; useFingerprintAttendance). Only a face-only
  // division that still has the old switch accepts a fingerprint instead of the face here, as it used to.
  const fingerprintOn = policy.data?.attendance_fingerprint_verification === true && methodsOf(policy.data).join() === 'face';
  const finger = useFingerprintCheck({ employeeId: target.staff.employee_id, enabled: fingerprintOn,
    threshold: policy.data?.fingerprint_match_score ?? DEFAULT_MATCH_SCORE });
  const fingerOk = fingerprintOn && finger.status === 'matched';
  const faceOk = fingerOk || !faceOn || face.status === 'matched';
  // A photo is what the face check compares against; a fingerprint capture does not need one of its own.
  const photoNeeded = (policy.data?.attendance_photo_required !== false || faceOn) && !fingerOk;
  const gate = useSecurityGate('attendance');
  // Liveness is a property of the face photo, so a capture proved by fingerprint is not asked for it --
  // matching the server, which only requires it of a capture verified by face.
  const liveOk = fingerOk || !cameraOn || liveness === 'passed';
  const route = routeCheckFor(journey, target.stage, gps, policy.data);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    const mediaId = photo ? crypto.randomUUID() : null;
    // The live-camera photo is stamped here, after its face check ran on the clean frame (a gallery-style
    // capture was already stamped by PhotoCapture).
    const saved = cameraOn ? await stampDataUrl(photo, liveStamp(gps, address)) : photo;
    const outcome = await queue.submit({
      type: 'attendance.create',
      payload: {
        id: crypto.randomUUID(), journey_id: journey.id, employee_id: target.staff.employee_id, stage: target.stage,
        method: 'face', ...stationField(target.info),
        device_timestamp: deviceTimestamp(), ...gps, photo_media_id: mediaId,
        ...(fingerOk ? fingerprintFields(finger) : faceFields(face)),
        ...gate.evidence({ liveness: cameraOn && !fingerOk ? liveness : 'not_required', faceModel: faceOn && !fingerOk ? FACE_MODEL : null }),
      },
      media: photo ? [{ id: mediaId, division_id: journey.division_id, kind: 'attendance_photo', dataUrl: saved }] : [],
    });
    setBusy(false);
    outcomeToast(notify, outcome, 'Attendance');
    onDone(outcome);
  }

  return (
    <Dialog open title={`${target.staff.name} · ${target.info.label}`} onClose={onClose} onSubmit={submit}
      footer={<SubmitBar busy={busy} disabled={!gps || (photoNeeded && !photo) || policy.loading || !faceOk || !liveOk || !gate.allowed || route?.blocked} label="Mark attendance" onCancel={onClose} flush />}>
      <div className="space-y-3">
        <p className="text-center text-xs font-medium text-muted">{target.staff.emp_id} · Stage {target.stage} of {target.total} · {journey.train_no}</p>
        {cameraOn ? (
          photo ? (
            <div className="relative overflow-hidden rounded-2xl ring-1 ring-line">
              <img src={photo} alt="Live check photo" className="max-h-60 w-full object-cover" />
              <button type="button" className="btn-secondary absolute bottom-2 right-2"
                onClick={() => { setPhoto(null); setLiveness(cameraOn ? null : 'not_required'); }}>
                Retake
              </button>
            </div>
          )
            : <LiveFaceCapture name={target.staff.name} mode="presence"
                onDone={(r) => { setLiveness(r.liveness); setPhoto(r.photo); }} />
        ) : <PhotoCapture value={photo} onChange={setPhoto} required stamp={stampLines({ ...gps, address })} />}
        <GpsCapture value={gps} onChange={setGps} onAddress={setAddress} map />
        <RouteNote check={route} />
        <FingerprintButton check={finger} name={target.staff.name} />
        <FaceCheckNote check={face} name={target.staff.name} />
        <FingerprintCheckNote check={finger} name={target.staff.name} />
        {gate.notice}
      </div>
    </Dialog>
  );
}

// Group attendance: one shared capture (one photo, GPS fix and capture time) for several staff, but stage
// progression is per employee -- each selected person is recorded at THEIR OWN next pending stage, never
// one stage forced on the whole group. As on the server (backend attendance.create_group), it is one
// attendance record per member sharing a group_submission_id, and each member succeeds or fails
// independently. Each record is an ordinary 'attendance.create' operation, so the whole group works
// offline, is delivered exactly once, and is checked for stage order and duplicates locally and again
// by the server.
function MemberFaceCheck({ photo, member, enabled, threshold, onResult }) {
  const check = useFaceCheck({ photo, employeeId: member.employee_id, enabled, threshold });
  useEffect(() => { onResult(member.employee_id, check); }, [check, member.employee_id, onResult]);
  return <FaceCheckNote check={check} name={member.name} />;
}

const StagePill = ({ member }) => (
  <span className="inline-flex max-w-[45%] shrink-0 items-center gap-1 rounded-full bg-camera/10 px-2 py-0.5 text-[11px] font-semibold text-camera">
    <CameraSolidIcon className="h-3 w-3 shrink-0" /> <span className="truncate">{member.stage} · {member.info.label}</span>
  </span>
);

function GroupDialog({ journey, rows, local, onClose, onDone }) {
  const { queue, store, user, canIn } = useSession();
  const notify = useNotify();
  const policy = useResource(`/divisions/${journey.division_id}/policy`);
  // Photo required unless the division policy relaxes it (the strict default while it is loading).
  const photoRequired = policy.data?.attendance_photo_required !== false;
  // Every employee's own next stage. Staff who have finished every stage are not offered.
  const stages = stagesOf(journey);
  const members = rows
    .map((r) => ({ ...r, stage: nextStageFor(r, (st) => local[`${r.employee_id}:${st}:face`]) }))
    .filter((r) => r.stage != null)
    .map((r) => ({ ...r, info: describe(stages, r.stages.find((c) => c.stage === r.stage) ?? { stage: r.stage }) }));
  const byId = new Map(members.map((m) => [m.employee_id, m]));
  const [picked, setPicked] = useState({});
  const [photos, setPhotos] = useState({});
  const [gps, setGps] = useState(null);
  const [address, setAddress] = useState(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [faces, setFaces] = useState({});
  const faceOn = policy.data?.attendance_face_verification === true;
  // The same live camera as one person's attendance (CaptureDialog): with face verification or liveness on,
  // each person's photo is taken by the app from the live camera the moment a blink is seen, never picked
  // from the gallery.
  const cameraOn = faceOn || policy.data?.face_liveness_required === true;
  const [live, setLive] = useState({});
  const gate = useSecurityGate('attendance');
  const threshold = policy.data?.face_match_threshold ?? 0.5;
  // One group photograph for the whole crew, where the division allows it. It is offered only to whoever
  // can be held to the attestation -- the same people the server accepts it from -- so the choice never
  // appears to someone whose submission would then be refused.
  const mayAttest = journey.supervisor_id === user?.id || canIn('attendance.review', journey.division_id);
  const mode = policy.data?.attendance_group_photo === true && mayAttest ? 'photo' : 'each';
  const [group, setGroup] = useState(null);           // what the camera recognised
  const [profiles, setProfiles] = useState([]);
  const onFace = useCallback((id, check) => setFaces((f) => (f[id] === check ? f : { ...f, [id]: check })), []);
  const chosen = members.filter((m) => picked[m.employee_id]);
  // One live camera at a time: the first person ticked without a photo yet; the next opens when it is done.
  const nextLive = chosen.find((m) => !photos[m.employee_id])?.employee_id;
  // Faces are loaded for EVERY allocated staff member, finished or not: someone who has completed every stage
  // stages still turns up in the crew photo, and must be recognised (and shown as completed) rather than
  // left as an unknown face or mistaken for a colleague.
  const memberIds = rows.map((r) => r.employee_id).join(',');
  const candidates = rows.map((r) => ({ ...r, completed: !byId.has(r.employee_id) }));
  useEffect(() => {
    if (mode !== 'photo' || !memberIds) { setProfiles([]); return undefined; }
    let cancelled = false;
    store.masters.faceProfilesFor(memberIds.split(',')).then((r) => !cancelled && setProfiles(r), () => !cancelled && setProfiles([]));
    return () => { cancelled = true; };
  }, [mode, memberIds, store]);

  // Fully automatic with the face camera: once the photo is read and there is a location fix, everyone
  // recognised is marked at THEIR OWN next stage -- nothing to choose, nothing to press. There is no
  // ordinary-photo fallback with staff named by hand: only faces the camera recognises are marked.
  const recognised = new Map((group?.members ?? []).map((r) => [r.employee_id, r]));
  // One fix for everyone, but each person is at their own stage, so each has their own stretch of route.
  const routes = new Map(members.map((m) => [m.employee_id, routeCheckFor(journey, m.stage, gps, policy.data)]));
  const blocked = (m) => !!routes.get(m.employee_id)?.blocked;
  const autoMembers = members.filter((m) => recognised.has(m.employee_id) && !blocked(m));
  const autoReady = mode === 'photo' && gps && group?.ready && autoMembers.length > 0 && !policy.loading && gate.allowed;
  useEffect(() => {
    if (!autoReady || busy || done) return;
    submit(null, autoMembers);
    // `submit` closes over this render's values, which are the ones `autoReady` was computed from.
  }, [autoReady]);   // eslint-disable-line react-hooks/exhaustive-deps

  const ready = mode === 'each' && gps && chosen.length && !policy.loading && gate.allowed && !chosen.some(blocked)
      && (!cameraOn || chosen.every((m) => live[m.employee_id] === 'passed'))
      && (!(photoRequired || cameraOn) || chosen.every((m) => photos[m.employee_id]))
      && (!faceOn || chosen.every((m) => faces[m.employee_id]?.status === 'matched'));

  async function submit(e, list = chosen) {
    e?.preventDefault();
    if (busy || done || !(ready || list !== chosen)) return;
    setBusy(true);
    setDone(true);   // before the first await: a re-render mid-submission cannot start a second round
    const submission = crypto.randomUUID();
    const at = deviceTimestamp();
    const results = [];
    for (const m of list) {
      let extra;
      let media = [];
      if (mode === 'photo') {
        const hit = recognised.get(m.employee_id);
        const mediaId = crypto.randomUUID();
        extra = {
          group_photo: true, photo_media_id: mediaId,
          // How closely the face matched this person's registered face.
          ...(hit && typeof hit.distance === 'number' ? { face_distance: hit.distance, face_model: FACE_MODEL } : {}),
          // Someone in the crew was seen blinking or moving in 3-D in the live preview before the photo
          // was taken (GroupPhotoCapture); with nobody doing either, nobody is in `recognised`.
          ...gate.evidence({ liveness: hit?.liveness ?? 'not_required', faceModel: hit ? FACE_MODEL : null }),
        };
        // Each record keeps this person's own face cut out of the group photo.
        media = [{ id: mediaId, division_id: journey.division_id, kind: 'attendance_photo', dataUrl: await stampDataUrl(hit?.crop ?? group?.photo, liveStamp(gps, address)) }];
      } else {
        const photo = photos[m.employee_id];
        const mediaId = photo ? crypto.randomUUID() : null;
        extra = {
          photo_media_id: mediaId, ...(faceOn ? faceFields(faces[m.employee_id] ?? {}) : {}),
          ...gate.evidence({ liveness: cameraOn ? live[m.employee_id] ?? 'failed' : 'not_required', faceModel: faceOn ? FACE_MODEL : null }),
        };
        media = photo ? [{ id: mediaId, division_id: journey.division_id, kind: 'attendance_photo', dataUrl: cameraOn ? await stampDataUrl(photo, liveStamp(gps, address)) : photo }] : [];
      }
      const outcome = await queue.submit({
        type: 'attendance.create',
        payload: {
          id: crypto.randomUUID(), journey_id: journey.id, employee_id: m.employee_id,
          stage: m.stage, method: 'face',   // this employee's own next stage, not a group-wide one
          ...stationField(m.info),
          device_timestamp: at, ...gps, group_submission_id: submission, ...extra,
        },
        media,
      });
      results.push({ member: m, outcome });
    }
    finish(results);
  }

  // Each member succeeds or fails on their own, as on the server, so the report names whoever was refused
  // rather than calling the whole group a failure.
  function finish(results) {
    setBusy(false);
    const saved = results.filter((r) => savedLocally(r.outcome));
    const synced = saved.filter((r) => r.outcome.status === 'synced').length;
    const refused = results.filter((r) => !savedLocally(r.outcome));
    if (saved.length) notify(synced === saved.length ? 'success' : 'warning', synced === saved.length
      ? `Group attendance saved and synchronized for ${synced} staff.`
      : `Group attendance saved on this device for ${saved.length} staff. It will sync when the server is reachable.`);
    for (const r of refused) notify('error', `${r.member.name} (${r.member.info.label}): ${r.outcome.message}`);
    onDone(saved.filter((r) => r.outcome.status !== 'synced').map((r) => [r.member.employee_id, r.member.stage]));
  }

  const toggle = (id, on) => setPicked((p) => ({ ...p, [id]: on }));
  const selectAll = () => setPicked(Object.fromEntries(members.map((m) => [m.employee_id, true])));

  return (
    <Dialog open title="Group attendance" onClose={onClose} wide>
      {!members.length ? <Empty title="Every allocated staff member has completed all attendance stages." /> : (
        <form onSubmit={submit} className="space-y-3">
          <p className="text-xs text-muted">Each person is recorded at their own next stage.</p>
          <GpsCapture value={gps} onChange={setGps} onAddress={setAddress} map />
          {(mode === 'photo' ? members : chosen).map((m) => <RouteNote key={m.employee_id} check={routes.get(m.employee_id)} name={`${m.name} (${m.info.label})`} />)}
          {mode === 'photo' ? (
            <>
              <GroupPhotoCapture key={profiles.length} candidates={candidates} profiles={profiles}
                threshold={threshold} onChange={setGroup} />
              <p className="text-sm font-medium text-muted" aria-live="polite">
                {busy ? `Marking ${autoMembers.length} present…`
                  : done ? `Done. ${autoMembers.map((m) => `${m.name}: ${m.info.label}`).join(' · ')}`
                    : !gps ? 'Waiting for the location fix…'
                      : !group?.ready ? 'Hold the phone steady; the photo is taken and read automatically.'
                        : 'Nobody due was recognised. See the reason under each face, then retake.'}
              </p>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium uppercase text-slate-500">Staff with a stage due ({chosen.length}/{members.length} selected)</p>
                <button type="button" className="btn-link text-xs" onClick={selectAll}>Select all</button>
              </div>
              <ul className="space-y-2">
                {members.map((m) => (
                  <li key={m.employee_id} className="rounded-2xl p-3 ring-1 ring-slate-200">
                    <label className="flex items-center gap-3 text-sm">
                      <input type="checkbox" className="h-5 w-5" checked={!!picked[m.employee_id]} onChange={(e) => toggle(m.employee_id, e.target.checked)} />
                      <span className="min-w-0 flex-1 truncate"><span className="font-medium">{m.name}</span><span className="text-slate-500"> · {m.emp_id}</span></span>
                      <StagePill member={m} />
                    </label>
                    {picked[m.employee_id] && (
                      <div className="mt-2 space-y-2">
                        {!cameraOn ? (
                          <PhotoCapture value={photos[m.employee_id]} required={photoRequired}
                            stamp={stampLines({ ...gps, address })}
                            onChange={(v) => setPhotos((p) => ({ ...p, [m.employee_id]: v }))} />
                        ) : photos[m.employee_id] ? (
                          <div className="relative overflow-hidden rounded-2xl ring-1 ring-line">
                            <img src={photos[m.employee_id]} alt={`${m.name} live check photo`} className="max-h-60 w-full object-cover" />
                            <button type="button" className="btn-secondary absolute bottom-2 right-2"
                              onClick={() => { setLive((l) => ({ ...l, [m.employee_id]: null })); setPhotos((p) => ({ ...p, [m.employee_id]: null })); }}>
                              Retake
                            </button>
                          </div>
                        ) : m.employee_id !== nextLive ? (
                          <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-muted">The live camera opens here after the person above.</p>
                        ) : (
                          <LiveFaceCapture key={m.employee_id} name={m.name} mode="presence"
                            onDone={(r) => { setLive((l) => ({ ...l, [m.employee_id]: r.liveness })); setPhotos((p) => ({ ...p, [m.employee_id]: r.photo })); }} />
                        )}
                        <MemberFaceCheck photo={photos[m.employee_id]} member={m} enabled={faceOn} threshold={threshold} onResult={onFace} />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {gate.notice}
          {mode === 'photo' ? (
            <div className="flex justify-end border-t border-line pt-3">
              <button type="button" className="btn-secondary" onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>
            </div>
          ) : (
            <SubmitBar busy={busy} disabled={!ready || done}
              label={chosen.length ? `Confirm attendance for ${chosen.length}` : 'Confirm attendance'}
              onCancel={onClose} />
          )}
        </form>
      )}
    </Dialog>
  );
}

// The phone's current position, kept up to date from the shared location watch; null when there is no fix
// from the last five minutes.
function useLiveFix() {
  const [fix, setFix] = useState(null);
  const read = useCallback(() => {
    const f = getSharedLocationGuard().getState().fix;
    setFix(f && Date.now() - f.timestamp < 5 * 60 * 1000 ? f : null);
  }, []);
  useEffect(() => {
    const guard = getSharedLocationGuard();
    read();
    guard.refresh?.({ prompt: false })?.catch?.(() => {});
    const stop = guard.subscribe(read);
    // Every 30 s ask for a fresh fix, not just re-read the old one: the train moves on while the screen is open.
    const tick = setInterval(() => { guard.refresh?.({ prompt: false })?.catch?.(() => {}); read(); }, 30_000);
    return () => { stop(); clearInterval(tick); };
  }, [read]);
  // A fresh fix now (the Refresh button).
  const refresh = useCallback(async () => {
    try { await getSharedLocationGuard().refresh?.({ prompt: true }); } catch { /* state.error says why */ }
    read();
  }, [read]);
  return [fix, refresh];
}

// Each allocated staff member's own stage timeline: Source, the train's attendance stations, End (or the
// five standard stages). Stage order and one record per stage are enforced by the local repository and
// the server.
function StageGrid({ journey: j, status }) {
  const stages = stagesOf(j);
  const { can } = useSession();
  const notify = useNotify();
  const [target, setTarget] = useState(null);
  // Records captured offline aren't in the server's status yet: show them as pending locally.
  // Keyed `${employee}:${stage}:${method}`: face and fingerprint are separate attendances.
  const [local, setLocal] = useState({});
  const [groupOpen, setGroupOpen] = useState(false);
  const submit = can('attendance.submit');
  // The division's methods (policy attendance_methods): the camera, the finger, or both side by side.
  const policy = useResource(j ? `/divisions/${j.division_id}/policy` : null);
  const methodsFor = (row) => row.methods ?? methodsOf(policy.data);
  const anyMethods = policy.data ? methodsOf(policy.data) : (status.data?.[0]?.methods ?? ['face']);
  // Where the train is now: a stage it has passed locks at once and the next opens (routeWindow.passedStages),
  // without waiting for the timetable. Only a recent fix counts.
  const [fix, refreshFix] = useLiveFix();
  const [refreshing, setRefreshing] = useState(false);
  // Refresh: a fresh location and the latest statuses, so the next station opens without leaving the screen.
  async function refreshAll() {
    setRefreshing(true);
    try { await Promise.all([refreshFix(), status.reload?.()]); } finally { setRefreshing(false); }
  }
  // Judged per timeline: each person's own leg (going out, or on the way back) decides which stations count.
  const mark = (cells) => {
    if (!cells?.length) return cells;
    const { passed, ahead } = trainPosition(stages, fix, policy.data, currentLeg(cells, null, j?.journey_date));
    return withPassed(cells, passed, ahead, policy.data);
  };
  const live = (row) => ({ ...row, stages: mark(row.stages), fingerprint_stages: mark(row.fingerprint_stages) });

  function saved(t, outcome) {
    if (savedLocally(outcome) && outcome.status !== 'synced') setLocal((l) => ({ ...l, [`${t.staff.employee_id}:${t.stage}:${t.method ?? 'face'}`]: true }));
    status.reload();
  }
  // The finger icon opens the scanner itself and a match is marked at once; only the camera has a form.
  const finger = useFingerprintAttendance({
    journey: j, policy, notify,
    routeCheck: (t, gps, rules) => {
      const check = routeCheckFor(j, t.stage, gps, rules);
      if (!isOutside(check)) return null;
      const text = outsideMessage(check.info, check);
      return { blocked: check.blocked, message: check.blocked ? text : `${text} It will be recorded for review.` };
    },
    onSaved: (t, outcome) => {
      outcomeToast(notify, outcome, `${t.staff.name} · ${t.info.label} fingerprint attendance`);
      saved(t, outcome);
    },
  });
  const open = (t) => (t.method === 'fingerprint' ? finger.take(t) : setTarget(t));
  const scanning = (s, stage, method) => method === 'fingerprint' && finger.busy?.staff.employee_id === s.employee_id && finger.busy.stage === stage;

  return (
    <>
      <div className="mb-3 flex flex-wrap gap-x-3.5 gap-y-1 text-[11.5px] font-medium text-muted">
        <LegendDot state="taken">Taken</LegendDot>
        {anyMethods.includes('face') && <LegendDot state="next">Face now</LegendDot>}
        {anyMethods.includes('fingerprint') && <LegendDot state="next" method="fingerprint">Fingerprint now</LegendDot>}
        <LegendDot state="pending">Saved on device</LegendDot>
        <LegendDot state="locked">Locked</LegendDot>
        <LegendDot state="missed">Missed</LegendDot>
        <button type="button" className="btn-link ml-auto inline-flex items-center gap-1 text-xs" onClick={refreshAll} disabled={refreshing}
          title="Get a fresh location and update the stages">
          <RefreshIcon className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /> Refresh location
        </button>
      </div>
      <DataState res={status} empty="No staff allocated to this journey.">
        {(rows) => (
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-2">
            {rows.map(live).map((s) => (
              <li key={s.employee_id} className="card px-3.5 pb-3 pt-3">
                <div className="mb-3 flex items-center gap-2.5">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-700 text-white"><UserSolidIcon className="h-4.5 w-4.5" /></span>
                  <p className="min-w-0 flex-1 truncate text-[15px] font-bold text-ink">{s.emp_id} - {s.name}</p>
                  {s.completed && <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-[11px] font-semibold text-success"><CheckIcon className="h-3 w-3" /> Complete</span>}
                </div>
                <div className={`-mx-1 flex overflow-x-auto px-1 pb-1 ${s.stages.length > 5 || methodsFor(s).length > 1 ? 'snap-x' : ''}`} role="list"
                  aria-label={`${s.name}: ${s.stages.length} attendance stages`}>
                  {s.stages.map((raw, i) => {
                    const c = describe(stages, raw);
                    // One mark per method, side by side: the camera (face) and the finger (fingerprint), each
                    // with its own state -- a face opens the next face, a fingerprint the next fingerprint.
                    const marks = methodsFor(s).map((method) => {
                      const cell = method === 'fingerprint' ? (s.fingerprint_stages?.[i] ?? { ...raw, status: 'locked' }) : raw;
                      const pending = local[`${s.employee_id}:${c.stage}:${method}`] || cell.status === 'pending';
                      const state = pending ? 'pending' : MARK[cell.status] ? cell.status : 'locked';
                      return { method, cell, pending, state, clickable: submit && cell.status === 'next' && !pending && j };
                    });
                    const lead = marks.find((m) => m.clickable) ?? marks.find((m) => m.pending) ?? marks[0];
                    const twin = marks.length > 1;
                    const label = (m) => `${s.name} stage ${c.stage} ${c.label}${twin ? ` ${m.method}` : ''} ${m.pending ? 'pending sync' : m.cell.status}`;
                    return (
                      <div key={c.stage} className={`flex snap-start flex-col items-center gap-1.5 px-0.5 py-1 ${twin ? 'min-w-[5.25rem]' : 'min-w-[3.75rem]'} flex-1`} title={c.label}>
                        <div className="flex items-center gap-1">
                          {marks.map((m) => (
                            <button key={m.method} type="button" role="listitem" disabled={!m.clickable || !!finger.busy}
                              aria-busy={scanning(s, c.stage, m.method) || undefined}
                              onClick={() => open({ staff: s, stage: c.stage, info: c, total: s.stages.length, method: m.method })}
                              className="rounded-xl transition duration-150 enabled:hover:bg-camera/5 enabled:active:scale-90"
                              aria-label={label(m)} title={`${c.label}${twin ? ` · ${m.method === 'fingerprint' ? 'Fingerprint' : 'Face'}` : ''}`}>
                              {scanning(s, c.stage, m.method)
                                ? <span className="grid h-8 w-8 place-items-center rounded-xl bg-brand-100 text-brand-700"><Spinner className="h-5 w-5" /></span>
                                : markOf(m.state, m.method).node}
                            </button>
                          ))}
                        </div>
                        <span className={`w-full truncate text-center text-[11px] font-semibold leading-none ${markOf(lead.state, lead.method).label}`}>{stageCaption(c)}</span>
                      </div>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
        )}
      </DataState>
      {submit && j && anyMethods.includes('face') && (status.data ?? []).length > 1 && (
        <button type="button" className="btn-secondary mt-4 h-11 w-full sm:w-auto" onClick={() => setGroupOpen(true)}><UsersIcon /> Group attendance</button>
      )}
      {groupOpen && j && (
        <GroupDialog journey={j} rows={(status.data ?? []).map(live)} local={local} onClose={() => setGroupOpen(false)}
          onDone={(pending) => {
            setLocal((l) => ({ ...l, ...Object.fromEntries(pending.map(([id, stage]) => [`${id}:${stage}:face`, true])) }));
            setGroupOpen(false);
            status.reload();
          }} />
      )}
      {target && j && (
        <CaptureDialog target={target} journey={j} onClose={() => setTarget(null)}
          onDone={(outcome) => { saved(target, outcome); setTarget(null); }} />
      )}
    </>
  );
}

function AttendanceDetail({ record, stages, staffName, onClose, onChanged }) {
  const { canIn, ops } = useSession();
  const notify = useNotify();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(null);
  const name = stageLabel(stages, record.stage, record.stage_label);
  // attendance.delete (Role rights; Super Admin by default): a record on the server can be deleted; its stage
  // opens again to be retaken.
  const deletable = canIn('attendance.delete', record.division_id) && record.sync_status !== 'pending';
  const remove = async () => {
    setDeleting(true);
    setError(null);
    try {
      await ops.attendance.delete(record.id);
      notify('success', 'Attendance deleted. Its stage is open again.');
      setConfirming(false);
      onChanged?.();
    } catch (e) {
      setError(e);
    } finally {
      setDeleting(false);
    }
  };
  return (
    <Dialog open title={`${staffName(record.employee_id)} · ${name}`} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2"><SyncBadge status={record.sync_status} error={record.last_sync_error} /></div>
        {record.origin === 'server' && !record.device_timestamp && (
          <p className="text-xs text-slate-500">Recorded on the server; its details are shown when online.</p>
        )}
        <DetailList items={[
          ['Stage', `${record.stage} · ${name}`],
          ['Station', record.station_code ? stageInfo(stages, record.stage).station_name ?? record.station_code : null],
          ['Captured (device)', record.device_timestamp ? fmtDateTime(record.device_timestamp) : null],
          ['Received (server)', record.server_timestamp ? fmtDateTime(record.server_timestamp) : null],
          ['Place', record.location_name ?? null],
          ['GPS', gpsText(record)],
          ['Route check', routeCheckText(record.route_check)],
          ['Capture method', methodOf(record)],
          ['Group capture', record.group_submission_id ? `${record.group_submission_id.slice(0, 8)} (one photo, several staff)` : null],
          ['Recorded by', record.created_by_id ? staffName(record.created_by_id) : null],
        ]} />
        {record.photo_media_id && <MediaPreview id={record.photo_media_id} label="Attendance photo" />}
        {deletable && (
          <OnlineButton className="btn-secondary w-full text-red-700" onClick={() => setConfirming(true)}>Delete attendance</OnlineButton>
        )}
      </div>
      <ConfirmDialog open={confirming} title="Delete this attendance?" confirmLabel="Delete" danger busy={deleting}
        onClose={() => { setConfirming(false); setError(null); }} onConfirm={remove}>
        <p>{staffName(record.employee_id)} · {record.stage} · {name} is removed and its stage opens again, so the attendance can be taken again. This cannot be undone.</p>
        <ErrorNote error={error} />
      </ConfirmDialog>
    </Dialog>
  );
}

// Journey-wise and staff-wise attendance records (GET /attendance), with evidence. Attendance is not
// verified or rejected: a capture is final once taken, so there is no review here.
function AttendanceRecords({ journey: j }) {
  const [employee, setEmployee] = useState('');
  const [stage, setStage] = useState('');
  const [pageNo, setPageNo] = useState(1);
  const [open, setOpen] = useState(null);
  const res = useResource('/attendance', {
    journey_id: j.id, employee_id: employee, stage, page: pageNo, page_size: 50,
  });
  const people = [...(j.supervisor_id ? [{ user_id: j.supervisor_id, name: j.supervisor_name }] : []), ...j.staff];
  const staffName = (id) => people.find((s) => s.user_id === id)?.name ?? 'Unknown user';
  const filter = (fn) => (v) => { fn(v); setPageNo(1); };
  const stages = stagesOf(j);

  return (
    <Panel title="Attendance records">
      <FilterBar>
        <Field label="Staff"><Select value={employee} onChange={filter(setEmployee)} placeholder="All staff" options={j.staff.filter((s) => !s.removed_at).map((s) => ({ value: s.user_id, label: s.name }))} /></Field>
        <Field label="Stage"><Select value={stage} onChange={filter(setStage)} placeholder="All stages" options={stages.map((st) => ({ value: String(st.stage), label: `${st.stage} · ${st.label}` }))} /></Field>
      </FilterBar>
      <DataState res={res} empty="No attendance records match.">
        {(page) => (
          <>
            <Table rows={page.items} onRowClick={setOpen} columns={[
              { key: 'employee', label: 'Staff', render: (r) => staffName(r.employee_id) },
              { key: 'stage', label: 'Stage', render: (r) => stageLabel(stages, r.stage, r.stage_label) },
              { key: 'when', label: 'Captured', render: (r) => fmtDateTime(r.device_timestamp ?? r.server_timestamp) },
              { key: 'method', label: 'Method', render: (r) => methodOf(r) },
              { key: 'gps', label: 'GPS', render: (r) => (r.latitude != null ? 'Yes' : '—') },
              { key: 'status', label: 'Sync', render: (r) => <SyncState record={r} /> },
            ]} />
            <Pager data={page} onPage={setPageNo} />
          </>
        )}
      </DataState>
      {open && <AttendanceDetail record={open} stages={stages} staffName={staffName} onClose={() => setOpen(null)}
        onChanged={() => { setOpen(null); res.reload(); }} />}
    </Panel>
  );
}

// How near the next attendance station the train has to be for the screen to say so. Far enough ahead that
// the crew can get to a door and be ready, near enough that it is not announced an hour early.
const APPROACH_KM = 10;

// Warns as an attendance station comes up, so it is not missed while the train is standing at it. Reads the
// fix the app is already watching (security/location), so it costs no extra GPS. Once per station: a train
// can sit 9 km out, and a banner that returns every few seconds would be ignored by the second time.
function useApproachWarning(journey, rows) {
  const notify = useNotify();
  const seen = useRef(new Set());
  const next = useMemo(() => {
    if (!journey) return null;
    const open = new Set((rows ?? []).flatMap((r) => {
      const ms = r.methods ?? ['face'];
      return [
        ...(ms.includes('face') ? r.stages ?? [] : []),
        ...(ms.includes('fingerprint') ? r.fingerprint_stages ?? [] : []),
      ].filter((c) => c.status === 'next').map((c) => c.stage);
    }));
    return stagesOf(journey).find((st) => open.has(st.stage) && st.window?.path?.length) ?? null;
  }, [journey, rows]);

  useEffect(() => {
    if (!next) return undefined;
    const guard = getSharedLocationGuard();
    const look = () => {
      const km = kmToStation(next, guard.getState().fix);
      if (km === null || km > APPROACH_KM || seen.current.has(next.stage)) return;
      seen.current.add(next.stage);
      notify('info', `${next.station_name || next.label} is about ${km} km ahead - attendance opens there.`);
    };
    look();
    return guard.subscribe(look);
  }, [next, notify]);
}

function JourneyAttendance({ id }) {
  const { can, ops } = useSession();
  const journey = useResource(`/journeys/${id}`);
  const status = useResource(`/attendance/journeys/${id}/status`);
  const [tab, setTab] = useState('stages');

  // Opening this screen re-reads the train's timetable: a train re-routed or re-timed since the journey was
  // planned would otherwise be checked against stations it no longer calls at. The server throttles the
  // read, so a whole crew opening the same journey is still one read, and answers rather than fails when
  // RailRadar cannot be reached -- nothing here may stop anybody marking attendance.
  useEffect(() => {
    let live = true;
    ops.attendance.refreshRoute(id)
      .then((r) => { if (live && r?.changed) { journey.reload(); status.reload(); } })
      .catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useApproachWarning(journey.data, status.data);

  if (journey.loading && !journey.data) return <Loading />;
  const j = journey.data;
  const tabs = [{ value: 'stages', label: 'Stages' }, ...(can('attendance.read') && j ? [{ value: 'records', label: 'Records' }] : [])];

  return (
    <>
      <PageHeader back={j ? `#/journeys/${j.id}` : '#/attendance'} title="Attendance" />
      {j && (
        <p className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-brand-900">
          <TrainSolidIcon className="h-4.5 w-4.5 text-brand-700" /><span className="truncate">{j.train_name} · {j.train_no}</span>
        </p>
      )}
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'records' && j ? <AttendanceRecords journey={j} /> : <StageGrid journey={j} status={status} />}
    </>
  );
}

export default function Attendance({ parts }) {
  if (parts[0]) return <JourneyAttendance id={parts[0]} key={parts[0]} />;
  return (
    <>
      <PageHeader title="Attendance" subtitle="GPS and photo verified staff attendance" />
      <JourneyPicker base="/attendance" />
    </>
  );
}
