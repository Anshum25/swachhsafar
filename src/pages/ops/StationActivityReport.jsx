// Reports > Station activities: the photos of garbage collection or carriage watering, station-wise per journey
// (backend GET /reports/station-activities; offline, the same report from this device, localReports.js).
// One table per journey, as the inspection photo sheet: a row per station with the photos taken there. A photo
// loads once it scrolls into view and opens full size on a click.
import { useState } from 'react';
import { useQueueState, useResource, useSession } from '../../app/session.jsx';
import MediaPreview from '../../components/MediaPreview.jsx';
import { DataState, Dialog, Field, Pager, Segmented, Select, fmtDate, fmtDateTime } from '../../components/ui.jsx';
import { ACTIVITY_LABELS } from '../../database/stationActivityRepository.js';
import { ReportThumb } from './WorkStatements.jsx';

export const canSeeStationReport = (session) => ['garbage', 'watering'].some((a) => session.moduleEnabled(a) && session.can(`${a}.read`));

// The page's rows grouped by journey, in the order the report gives them (newest journey first, route order).
function byJourney(items) {
  const groups = new Map();
  for (const r of items) {
    if (!groups.has(r.journey_id)) groups.set(r.journey_id, { id: r.journey_id, date: r.journey_date, trains: [], rows: [] });
    const g = groups.get(r.journey_id);
    if (!g.trains.includes(r.train_no)) g.trains.push(r.train_no);
    g.rows.push(r);
  }
  return [...groups.values()];
}

const stationName = (r) => `${r.station_name ?? r.station_code} (${r.station_code})${r.is_emergency ? ' · Emergency' : ''}`;

export default function StationActivityReport({ q }) {
  const session = useSession();
  const { lastPullAt } = useQueueState();
  const activities = ['garbage', 'watering'].filter((a) => session.moduleEnabled(a) && session.can(`${a}.read`));
  const [activity, setActivity] = useState(activities[0]);
  const [trainId, setTrainId] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const trains = useResource('/trains', { division_id: q.division_id, page_size: 200 });
  // Only stations with something captured: a record always carries at least one photo.
  const query = { ...q, activity_type: activity, status: 'done', page, page_size: 50, ...(trainId ? { train_id: trainId } : {}) };
  const res = useResource(activity ? '/reports/station-activities' : null, query, { fresh: true });
  const reset = (fn) => (v) => { setPage(1); fn(v); };

  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        {activities.length > 1 && <Segmented label="Activity" value={activity} onChange={reset(setActivity)}
          options={activities.map((a) => ({ value: a, label: ACTIVITY_LABELS[a] }))} />}
        <div className="min-w-[9rem] max-w-xs flex-1"><Field label="Train"><Select value={trainId} onChange={reset(setTrainId)} placeholder="All trains"
          options={(trains.data?.items ?? []).map((t) => ({ value: t.id, label: `${t.train_no} ${t.name ?? ''}` }))} /></Field></div>
      </div>
      {res.source === 'local' && (
        <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200" data-testid="report-source">
          Offline — calculated on this device from the records stored here{lastPullAt ? ` (last synchronized ${fmtDateTime(lastPullAt)})` : ''}.
          Records of other crew members are included only after they reach this device.
        </p>
      )}
      <DataState res={{ ...res, stale: false }} isEmpty={(d) => !d.items.length} empty="No photos taken at any station in this period.">
        {(data) => (
          <div className="space-y-5">
            {byJourney(data.items).map((g) => (
              <section key={g.id}>
                <p className="mb-2 text-sm font-semibold text-slate-800">{g.trains.join(' - ')} · {fmtDate(g.date)}</p>
                <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
                  <table className="min-w-full border-collapse text-xs text-slate-800" data-testid="station-activity-sheet">
                    <thead className="bg-slate-50 text-slate-700">
                      <tr>
                        <th className="w-56 border border-slate-200 px-3 py-2 text-left font-semibold">Station</th>
                        <th className="border border-slate-200 px-3 py-2 text-left font-semibold">Photos</th>
                      </tr>
                    </thead>
                    <tbody>
                      {g.rows.map((r) => (
                        <tr key={r.task_id}>
                          <td className="border border-slate-200 px-3 py-2 align-middle text-sm font-semibold">{stationName(r)}</td>
                          <td className="border border-slate-200 px-2 py-1.5 align-top">
                            {r.photos?.length ? (
                              <div className="flex flex-wrap gap-2">
                                {r.photos.map((ph) => (
                                  <div key={ph.media_id} className="w-20 shrink-0 text-center" title={fmtDateTime(ph.at)}>
                                    <ReportThumb id={ph.media_id} large="h-[6.5rem] w-20 object-cover" onOpen={() => setOpen({ ...ph, row: r })} />
                                    <p className="mt-0.5 text-[10.5px] leading-tight text-slate-600">{fmtDateTime(ph.at)}</p>
                                  </div>
                                ))}
                              </div>
                            ) : <span className="px-1 text-slate-400">—</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
            <Pager data={data} onPage={setPage} />
          </div>
        )}
      </DataState>
      <Dialog open={!!open} title={open ? `${stationName(open.row)} · ${fmtDateTime(open.at)}` : ''} onClose={() => setOpen(null)} wide>
        {open && <MediaPreview id={open.media_id} label={`${ACTIVITY_LABELS[activity]} photo`} large />}
      </Dialog>
    </>
  );
}
