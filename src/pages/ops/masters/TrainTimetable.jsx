// Train Master: the passenger feedback settings of a train, and its timetable in both directions as read
// from RailRadar (GET /trains/{id}/timetable, POST /trains/{id}/timetable/refresh). Each direction is its
// own train's timetable; the return is never the outbound reversed.
import { useState } from 'react';
import { useResource, useSession } from '../../../app/session.jsx';
import { useNotify } from '../../../app/Layout.jsx';
import { Badge, DataState, ErrorNote, Field, fmtDateTime, label } from '../../../components/ui.jsx';
import { Spinner } from '../../../components/Icons.jsx';
import { useNetworkStatus } from '../../../hooks/useNetworkStatus.js';

export const SCHEDULE_TONE = { ok: 'green', manual: 'brand', failed: 'red', rejected: 'amber' };
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export function ScheduleBadge({ train }) {
  const s = train.schedule_status;
  if (!s) return <Badge tone="slate">Timetable not read</Badge>;
  // "manual": route and timetable entered by hand (backend services/manual_route), never read from RailRadar.
  return <Badge tone={SCHEDULE_TONE[s] ?? 'slate'}>{s === 'ok' ? 'Timetable OK' : s === 'manual' ? 'Timetable entered by hand' : `Timetable ${label(s).toLowerCase()}`}</Badge>;
}

export const routeText = (t) => (t.origin_code ? `${t.origin_code} → ${t.destination_code ?? '?'}` : '—');

const duration = (m) => (m == null ? null : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`);

// The feedback part of the train form. Train Master asks for one number: how many feedbacks each coach needs
// in each direction (Total feedbacks, kept in feedback_round_target). The Feedback screen asks for that many
// on the up train and as many again on the down train (e.g. 2 up + 2 down = 4 per coach). Railway official
// feedback has its own number (railway_feedback_target), counted the same way but for the whole train.
export const FEEDBACK_DEFAULTS = (t) => ({
  feedback_enabled: t?.feedback_enabled ?? true,
  feedback_round_target: t?.feedback_round_target ?? '',
  railway_feedback_target: t?.railway_feedback_target ?? '',
});

// Empty number fields mean "no value" (null), never 0. Rounds are no longer asked: saving clears any rounds
// count an older version set, so a hidden number never counts. The older day window (not shown either) is
// opened to every day: a hidden window must never block collection.
export function feedbackFields(f) {
  const n = (v) => (v === '' || v == null ? null : Number(v));
  return {
    feedback_enabled: !!f.feedback_enabled, feedback_round_target: n(f.feedback_round_target), feedback_rounds: null,
    railway_feedback_target: n(f.railway_feedback_target),
    feedback_from_day: 1, feedback_to_day: null, feedback_days: 'all',
  };
}

// "2 up + 2 down": a train's Total feedbacks as the Feedback screen asks for them.
export const feedbackTargetText = (target) => `${target} up + ${target} down`;

export function FeedbackSettings({ f, setF }) {
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const target = Number(f.feedback_round_target) || 0;
  const railway = Number(f.railway_feedback_target) || 0;
  return (
    <>
    <fieldset className="space-y-3 rounded-2xl border border-line p-3">
      <legend className="px-1 text-sm font-semibold text-ink">Passenger feedback</legend>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.feedback_enabled} onChange={set('feedback_enabled')} /> Collect passenger feedback</label>
      <Field label="Total feedbacks" hint="Needed in each coach, on the up train and again on the down train. Empty: no target.">
        <input type="number" min={1} max={100} className="input" value={f.feedback_round_target} onChange={set('feedback_round_target')} disabled={!f.feedback_enabled} />
      </Field>
      {f.feedback_enabled && target > 0 && (
        <p className="text-xs text-muted" data-testid="feedback-target-preview">
          {feedbackTargetText(target)} = {target * 2} per coach in a journey ({target} when the train has no return). Feedback already collected is never changed.
        </p>
      )}
    </fieldset>
    <fieldset className="space-y-3 rounded-2xl border border-line p-3">
      <legend className="px-1 text-sm font-semibold text-ink">Railway official feedback</legend>
      <Field label="Total railway feedbacks" hint="Needed from railway officials on the up train and again on the down train, whole train together. Empty: 1 up + 1 down.">
        <input type="number" min={1} max={100} className="input" value={f.railway_feedback_target} onChange={set('railway_feedback_target')} />
      </Field>
      {railway > 0 && (
        <p className="text-xs text-muted" data-testid="railway-target-preview">
          {feedbackTargetText(railway)} = {railway * 2} in a journey ({railway} when the train has no return). Feedback already collected is never changed.
        </p>
      )}
    </fieldset>
    </>
  );
}

function Direction({ d, title }) {
  if (!d) return <p className="text-sm text-muted">{title}: no return train is known for this train.</p>;
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-ink">{title} · {d.train_no} {d.train_name}</h3>
        <Badge tone={SCHEDULE_TONE[d.schedule_status] ?? 'slate'}>{d.schedule_status ? label(d.schedule_status) : 'Not read'}</Badge>
      </div>
      <p className="text-xs text-muted">
        {d.origin_name ?? d.origin_code ?? '?'} → {d.destination_name ?? d.destination_code ?? '?'}
        {d.departure ? ` · leaves ${d.departure}` : ''}{d.arrival ? `, arrives ${d.arrival}` : ''}
        {d.journey_days != null ? ` (day ${d.journey_days})` : ''}
        {duration(d.duration_minutes) ? ` · ${duration(d.duration_minutes)}` : ''}{d.distance_km != null ? ` · ${d.distance_km} km` : ''}
      </p>
      <p className="text-xs text-muted">Runs: {d.run_days ? DAYS.filter((x) => d.run_days.includes(x)).map(label).join(', ') : 'not known (every day assumed)'}
        {d.schedule_synced_at ? ` · read ${fmtDateTime(d.schedule_synced_at)}` : ''}</p>
      {d.schedule_error && <p className="text-xs text-red-700">Last read: {d.schedule_error}</p>}
      {d.stops.length ? (
        <div className="max-h-72 overflow-auto rounded-xl ring-1 ring-line">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-canvas text-slate-500"><tr><th className="px-2 py-1.5">#</th><th className="px-2">Station</th><th className="px-2">Arr.</th><th className="px-2">Dep.</th><th className="px-2">Day</th><th className="px-2">Halt</th><th className="px-2">km</th></tr></thead>
            <tbody className="divide-y divide-line/70">
              {d.stops.map((s, i) => (
                <tr key={s.seq}>
                  <td className="px-2 py-1 tabular-nums text-slate-500">{i + 1}</td>
                  <td className="px-2"><b>{s.code}</b> <span className="text-slate-500">{s.name}</span></td>
                  <td className="px-2 tabular-nums">{s.arrival ?? '—'}</td><td className="px-2 tabular-nums">{s.departure ?? '—'}</td>
                  <td className="px-2 tabular-nums">{s.day}</td><td className="px-2 tabular-nums">{s.halt_minutes != null ? `${s.halt_minutes}′` : ''}</td>
                  <td className="px-2 tabular-nums">{s.distance_km ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-xs text-muted">No stops stored yet.</p>}
    </section>
  );
}

export function TrainTimetable({ train, canManage, onChanged }) {
  const { api } = useSession();
  const notify = useNotify();
  const online = useNetworkStatus();
  const res = useResource(`/trains/${train.id}/timetable`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      const out = await api.post(`/trains/${train.id}/timetable/refresh`);
      const text = { updated: 'Timetable updated.', unchanged: 'Timetable checked: no change.', failed: 'RailRadar could not be read; the stored timetable is kept.', rejected: 'The timetable read was incomplete; the stored timetable is kept.' }[out.outcome];
      notify(out.outcome === 'updated' || out.outcome === 'unchanged' ? 'success' : 'error', `${text}${out.message ? ` ${out.message}` : ''}`);
      res.reload();
      onChanged?.();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <ErrorNote error={error} />
      {canManage && train.schedule_status === 'manual' && (
        <p className="text-xs text-muted">This route and timetable were entered by hand, so they are not read from RailRadar.</p>
      )}
      {canManage && train.schedule_status !== 'manual' && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn-secondary" disabled={busy || !online} onClick={refresh}>{busy && <Spinner />} Refresh from RailRadar</button>
          <p className="text-xs text-muted">Reads this train and its return train, each from its own RailRadar page.{online ? '' : ' Needs a connection.'}</p>
        </div>
      )}
      <DataState res={res}>
        {(t) => (
          <>
            <Direction d={t.outbound} title="Direction 1 (outbound)" />
            <Direction d={t.inbound} title="Direction 2 (return)" />
            {t.runs.length > 0 && (
              <section>
                <h3 className="mb-1 text-sm font-bold text-ink">Recent reads</h3>
                <ul className="divide-y divide-line/70 text-xs">
                  {t.runs.map((r) => (
                    <li key={r.id} className="flex flex-wrap gap-x-2 py-1.5">
                      <span className="tabular-nums text-slate-500">{fmtDateTime(r.started_at)}</span>
                      <b>{r.train_no}</b>
                      <Badge tone={{ updated: 'green', unchanged: 'slate', failed: 'red', rejected: 'amber' }[r.outcome]}>{label(r.outcome)}</Badge>
                      <span className="text-slate-500">{label(r.trigger)}</span>
                      {r.message && <span className="text-red-700">{r.message}</span>}
                      {r.changes && Object.keys(r.changes).length > 0 && <span className="text-slate-600">{Object.entries(r.changes).map(([k, v]) => `${label(k)}: ${Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? `${v.from ?? '—'} → ${v.to ?? '—'}` : v}`).join(' · ')}</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </DataState>
    </div>
  );
}

export function BulkRefreshButton({ divisionId, onDone }) {
  const { api } = useSession();
  const notify = useNotify();
  const online = useNetworkStatus();
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const out = await api.post('/trains/timetable/refresh', { division_id: divisionId || null });
      notify(out.accepted ? 'info' : 'success', out.message);
      onDone?.();
    } catch (e) {
      notify('error', e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className="btn-secondary" disabled={busy || !online} onClick={run} title={online ? 'Read every train’s timetable from RailRadar' : 'Needs a connection'}>
      {busy && <Spinner />} Refresh timetables
    </button>
  );
}
