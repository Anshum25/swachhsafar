// Train Master > Station activities: switch garbage collection and carriage watering on for a train, say whether
// remarks are required, and choose the stations of the train's route (read from RailRadar) where each applies.
// The server keeps the stations in route order (it sets seq), keeps a dropped station inactive, and lets every
// journey with no record of that activity yet follow the change (backend services/station_activities.py).
// Edits need `<activity>.config.manage` in the train's division and a connection, like every master edit.
import { useEffect, useState } from 'react';
import { useResource, useSession } from '../../../app/session.jsx';
import { useNetworkStatus } from '../../../hooks/useNetworkStatus.js';
import { Badge, ErrorNote, Loading, StaleNote } from '../../../components/ui.jsx';
import { ACTIVITY_LABELS } from '../../../database/stationActivityRepository.js';
import { useSave } from './common.jsx';

const OFFLINE = 'Train Master changes are checked and stored by the server, so they need a connection.';

function ActivityEditor({ train, config, onSaved }) {
  const { api, canIn } = useSession();
  const online = useNetworkStatus();
  const activity = config.activity_type;
  const manage = canIn(`${activity}.config.manage`, train.division_id);
  const stations = useResource(`/trains/${train.id}/activities/${activity}/stations`);
  const [enabled, setEnabled] = useState(config.enabled);
  const [remarks, setRemarks] = useState(config.remarks_required);
  const [chosen, setChosen] = useState(() => new Set(config.stations.map((s) => s.station_code)));
  const save = useSave(onSaved);
  useEffect(() => {
    if (stations.data) setChosen(new Set(stations.data.stations.map((s) => s.station_code)));
  }, [stations.data]);

  // Online the server's full route list is shown; offline the stations already chosen are all that is known.
  const route = stations.data?.route ?? config.stations.map((s) => ({ code: s.station_code, name: s.station_name, selected: true }));
  const toggle = (code) => setChosen((cur) => {
    const next = new Set(cur);
    if (next.has(code)) next.delete(code); else next.add(code);
    return next;
  });
  const dirty = enabled !== config.enabled || remarks !== config.remarks_required
    || [...chosen].sort().join() !== config.stations.map((s) => s.station_code).sort().join();

  function submit(e) {
    e.preventDefault();
    save.run(async () => {
      await api.put(`/trains/${train.id}/activities`, { activities: [{ activity_type: activity, enabled, remarks_required: remarks }] });
      return api.put(`/trains/${train.id}/activities/${activity}/stations`, { station_codes: route.map((r) => r.code).filter((c) => chosen.has(c)) });
    }, `${ACTIVITY_LABELS[activity]} saved for ${train.train_no}.`);
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-2xl p-4 ring-1 ring-line" aria-label={ACTIVITY_LABELS[activity]}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[15px] font-bold text-ink">{ACTIVITY_LABELS[activity]}</h3>
        <Badge tone={config.enabled ? 'green' : 'slate'}>{config.enabled ? `On · ${config.stations.length} stations` : 'Off'}</Badge>
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" className="h-5 w-5" checked={enabled} disabled={!manage} onChange={(e) => setEnabled(e.target.checked)} />
        Switched on for this train
      </label>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" className="h-5 w-5" checked={remarks} disabled={!manage} onChange={(e) => setRemarks(e.target.checked)} />
        Remarks required on every record
      </label>
      <fieldset>
        <legend className="mb-2 text-[13px] font-medium text-slate-600">Stations ({chosen.size} chosen)</legend>
        {stations.loading && !stations.data ? <Loading /> : !route.length ? (
          <p className="text-sm text-muted">This train's route is not known yet. Load its route (Settings) before choosing stations.</p>
        ) : (
          <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {route.map((r, i) => (
              <li key={r.code}>
                <label className="flex min-h-11 items-center gap-3 rounded-xl px-2 text-sm hover:bg-brand-50">
                  <input type="checkbox" className="h-5 w-5" checked={chosen.has(r.code)} disabled={!manage} onChange={() => toggle(r.code)}
                    aria-label={`${r.name ?? r.code} (${r.code})`} />
                  <span className="w-6 text-right text-xs text-muted">{i + 1}</span>
                  <span className="min-w-0 truncate">{r.name ?? r.code} <span className="text-muted">({r.code})</span></span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      <ErrorNote error={save.error} />
      {manage ? (
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="btn-primary min-h-11" disabled={!online || !dirty || save.busy}>{save.busy ? 'Saving…' : 'Save'}</button>
          {!online && <span className="text-xs text-amber-800">{OFFLINE}</span>}
        </div>
      ) : <p className="text-xs text-muted">You can view this setting but not change it.</p>}
    </form>
  );
}

export default function StationActivities({ train }) {
  const res = useResource(`/trains/${train.id}/activities`);
  if (res.loading && !res.data) return <Loading />;
  if (!res.data) return <ErrorNote error={res.error} onRetry={res.reload} />;
  return (
    <div className="space-y-4">
      <StaleNote stale={res.stale} cachedAt={res.cachedAt} />
      <p className="text-xs text-muted">
        Journeys take these stations from both of their trains (outbound and return). A journey keeps following changes here until
        its first record for the activity; after that its list stays as it was.
      </p>
      {res.data.map((c) => <ActivityEditor key={c.activity_type} train={train} config={c} onSaved={res.reload} />)}
    </div>
  );
}

// Whether the Station activities view is offered: the office has one of the modules and the user may see it.
export function showsStationActivities(session, train) {
  return ['garbage', 'watering'].some((a) => session.moduleEnabled(a)
    && ['read', 'config.manage'].some((v) => session.canIn(`${a}.${v}`, train.division_id)));
}
