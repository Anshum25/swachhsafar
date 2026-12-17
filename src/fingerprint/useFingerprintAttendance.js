// Fingerprint attendance straight from the stage's finger icon: no form in between. The scanner's own screen
// opens, a match is saved at once, and anything else is one short message (a toast). Location, security and the
// stage's stretch of route are checked as on every other attendance, in the background.
import { useCallback, useRef, useState } from 'react';
import { useSession } from '../app/session.jsx';
import { savedLocally } from '../components/Capture.jsx';
import { useSecurity } from '../security/SecurityProvider.jsx';
import { getSharedLocationGuard } from '../security/location.js';
import { BLOCKS } from '../security/messages.js';
import { reverseGeocode } from '../services/geocode.js';
import { deviceTimestamp } from '../utils/capture.js';
import { readFinger } from './readFinger.js';
import { scannerStatus } from './scanner.js';
import { DEFAULT_MATCH_SCORE, fingerprintFields, fingerprintMessage, scannerMessage } from './fingerprintMatch.js';

const PLACE_WAIT_MS = 3000; // the place name is a nicety: a slow lookup never holds the attendance up
const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => { setTimeout(() => resolve(null), ms); })]);

const blockText = (code) => {
  const b = BLOCKS[code];
  return b ? `${b.title}. ${b.next}` : 'Attendance cannot be marked on this phone right now.';
};

// `policy`: the division's policy resource. `routeCheck(target, gps, policy)`: { blocked, message } or null.
// `onSaved(target, outcome)`: after the record was handed to the queue, whatever became of it.
// Returns { busy, take }: `busy` is the target being taken, `take(target)` starts one (a second tap is ignored).
export function useFingerprintAttendance({ journey, policy, routeCheck, notify, onSaved }) {
  const { api, store, queue } = useSession();
  const sec = useSecurity();
  const [busy, setBusy] = useState(null);
  const running = useRef(false);
  // The scan takes seconds and the network or policy can change meanwhile: always the latest, never the tap's.
  const latest = useRef(null);
  latest.current = { journey, policy, routeCheck, notify, onSaved, sec };

  const take = useCallback(async (target) => {
    if (running.current) return;
    running.current = true;
    setBusy(target);
    const say = (tone, text) => latest.current.notify(tone, text);
    const guard = getSharedLocationGuard();
    const { employee_id: employeeId, name } = target.staff;

    try {
      const problem = scannerMessage(await scannerStatus());
      if (problem) { say('error', problem); return; }

      const rules = latest.current.policy.data
        ?? await api.get(`/divisions/${latest.current.journey.division_id}/policy`).catch(() => null);
      const look = () => {
        const s = latest.current.sec;
        const decision = s ? s.decide('attendance') : { allowed: true, blockers: [], warnings: [] };
        const fix = guard.getState().fix;
        const gps = fix && { latitude: fix.latitude, longitude: fix.longitude,
          gps_accuracy_m: fix.accuracy != null ? Math.min(fix.accuracy, 10000) : undefined };
        const route = gps ? latest.current.routeCheck(target, gps, rules) : null;
        return { decision, gps, route, ok: !!gps && decision.allowed && !route?.blocked };
      };
      // What the location says now; only when that would refuse the attendance is a fresh fix waited for.
      const here = async () => {
        const now = look();
        if (now.ok) return now;
        await guard.refresh();
        return look();
      };
      const refused = ({ decision, gps, route }) => (!decision.allowed ? blockText(decision.blockers[0])
        : !gps ? blockText('location_unavailable') : route.message);

      // A newer fix is fetched while the finger is read, as the forms do when they open.
      if (Date.now() - (guard.getState().fix?.timestamp ?? 0) > 10_000) guard.refresh().catch(() => {});

      // Before the finger, so nobody is asked to scan for an attendance that cannot be saved.
      const before = await here();
      if (!before.ok) { say('error', refused(before)); return; }
      reverseGeocode(api, before.gps).catch(() => null); // remembered, so usually ready by the time of the match

      const check = await readFinger({ api, store, employeeId, threshold: rules?.fingerprint_match_score ?? DEFAULT_MATCH_SCORE });
      if (check.status !== 'matched') {
        const m = fingerprintMessage(check, name);
        say(m.tone, m.text);
        return;
      }

      // Again after it: the train may have moved on while the finger was read.
      const after = await here();
      if (!after.ok) { say('error', refused(after)); return; }
      const place = await within(reverseGeocode(api, after.gps).catch(() => null), PLACE_WAIT_MS);
      const { journey: j, sec: s } = latest.current;
      const outcome = await queue.submit({
        type: 'attendance.create',
        payload: {
          id: crypto.randomUUID(), journey_id: j.id, employee_id: employeeId, stage: target.stage, method: 'fingerprint',
          ...(target.info?.station_code ? { station_code: target.info.station_code } : {}),
          device_timestamp: deviceTimestamp(), ...after.gps, ...(place ? { location_name: place.slice(0, 300) } : {}),
          ...fingerprintFields(check),
          ...(s ? s.evidence({ liveness: 'not_required', faceModel: null, decision: after.decision }) : {}),
        },
      });
      if (after.route?.message && savedLocally(outcome)) say('warning', after.route.message);
      latest.current.onSaved(target, outcome);
    } catch (e) {
      say('error', e?.message ?? 'The fingerprint attendance could not be taken. Try again.');
    } finally {
      running.current = false;
      setBusy(null);
    }
  }, [api, queue, store]);

  return { busy, take };
}
