// Reports > Station activities: the photos of garbage collection or carriage watering, station-wise per journey
// (backend GET /reports/station-activities; offline, the same report from this device, localReports.js).
// One table per journey, as the inspection photo sheet: a row per station of the journey, taken or not -- a station
// with nothing captured says so -- with the photos taken there. A photo loads once it scrolls into view and opens
// full size on a click. The train and the journey are the Reports page's Train and Journey filters; a journey
// picked is shown whole, whatever the dates.
// PDF: the same sheet, every page of the report, with the photos in it.
import { useContext, useState } from 'react';
import { useQueueState, useResource, useSession } from '../../app/session.jsx';
import { useNotify } from '../../app/Layout.jsx';
import MediaPreview from '../../components/MediaPreview.jsx';
import { DataState, Dialog, Pager, Segmented, fmtDate, fmtDateTime } from '../../components/ui.jsx';
import { ACTIVITY_LABELS } from '../../database/stationActivityRepository.js';
import { exportGrids } from '../../utils/exporters.js';
import { gridPhotoIds, loadGridPhotos } from '../../utils/reportPhotos.js';
import { isStaleChunkError, recoverFromStaleChunk } from '../../pwa/staleChunk.js';
import { ReportHeaderContext, ReportThumb, dmy, stamp } from './WorkStatements.jsx';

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
const NOT_TAKEN = 'Not taken';
const taken = (r) => r.status === 'done';
const countOf = (rows) => `${rows.filter(taken).length}/${rows.length} stations done`;

// The PDF: a grid per journey, A4 portrait, Station | Photos, each photo with its time below it.
const STATION_PT = 130;
const PHOTOS_PT = 555 - STATION_PT; // A4 portrait between the margins
function sheetGrids(items, activity, q) {
  return byJourney(items).map((g, i) => ({
    title: `${ACTIVITY_LABELS[activity].toUpperCase()} — ${g.trains.join(' - ')} — ${dmy(g.date)} — ${countOf(g.rows)}`,
    subtitle: i ? undefined : `Period ${dmy(q.date_from)} to ${dmy(q.date_to)}`,
    sheet: `${g.trains.join('-')} ${dmy(g.date)}`,
    pdf: { orientation: 'portrait', fontSize: 8, headFontSize: 8, photoRatio: 3 / 4, photoPt: 100, photoPx: 640,
      columnWidths: [STATION_PT, PHOTOS_PT], follow: i > 0 },
    head: [['Station', 'Photos']],
    body: g.rows.map((r) => [
      { content: stationName(r), pdf: { fontStyle: 'bold' } },
      { content: r.photos?.length ? '' : taken(r) ? '—' : NOT_TAKEN, photos: (r.photos ?? []).map((ph) => ph.media_id),
        captions: Object.fromEntries((r.photos ?? []).map((ph) => [ph.media_id, stamp(ph.at)])) },
    ]),
  }));
}

// Every page of the report (the server gives at most 200 rows a page).
async function allRows(api, query) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const d = await api.get('/reports/station-activities', { ...query, page, page_size: 200 });
    items.push(...(d?.items ?? []));
    if (!d?.items?.length || items.length >= (d.total ?? 0)) return items;
  }
}

function PdfButton({ query, activity, q, disabled }) {
  const session = useSession();
  const notify = useNotify();
  const header = useContext(ReportHeaderContext);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const items = await allRows(session.api, query);
      if (!items.length) {
        notify('warning', 'No station for these filters.');
        return;
      }
      const grids = sheetGrids(items, activity, q).map((g) => ({ ...g, header }));
      for (const g of grids) if (gridPhotoIds(g).length) g.photos = await loadGridPhotos(g, session);
      notify('success', await exportGrids(grids, 'pdf', `swachh-safar-${activity}-${q.date_from}-to-${q.date_to}`));
    } catch (e) {
      if (isStaleChunkError(e) && recoverFromStaleChunk()) {
        notify('warning', 'Swachh Safar was just updated. Reloading to the new version; tap the download again afterwards.');
        return;
      }
      notify('error', `Could not create the PDF: ${e.message ?? e}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={disabled || busy} onClick={run}>
      {busy ? 'Preparing…' : 'PDF'}
    </button>
  );
}

export default function StationActivityReport({ q, trainId = '', journeyId = '' }) {
  const session = useSession();
  const { lastPullAt } = useQueueState();
  const activities = ['garbage', 'watering'].filter((a) => session.moduleEnabled(a) && session.can(`${a}.read`));
  const [activity, setActivity] = useState(activities[0]);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  // Every station of the journeys, taken or not. A journey picked: that journey whole, whatever the dates.
  const filters = journeyId
    ? { division_id: q.division_id, activity_type: activity, journey_id: journeyId }
    : { ...q, activity_type: activity, ...(trainId ? { train_id: trainId } : {}) };
  const res = useResource(activity ? '/reports/station-activities' : null, { ...filters, page, page_size: 50 }, { fresh: true });
  // A new train or dates start again on the first page.
  const key = JSON.stringify(filters);
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setPage(1);
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        {activities.length > 1 ? <Segmented label="Activity" value={activity} onChange={setActivity}
          options={activities.map((a) => ({ value: a, label: ACTIVITY_LABELS[a] }))} /> : <span />}
        {activity && <PdfButton query={filters} activity={activity} q={q} disabled={!res.data?.items?.length} />}
      </div>
      {res.source === 'local' && (
        <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200" data-testid="report-source">
          Offline — calculated on this device from the records stored here{lastPullAt ? ` (last synchronized ${fmtDateTime(lastPullAt)})` : ''}.
          Records of other crew members are included only after they reach this device.
        </p>
      )}
      <DataState res={{ ...res, stale: false }} isEmpty={(d) => !d.items.length} empty="No station for these filters.">
        {(data) => (
          <div className="space-y-5">
            {byJourney(data.items).map((g) => (
              <section key={g.id}>
                <p className="mb-2 text-sm font-semibold text-slate-800">
                  {g.trains.join(' - ')} · {fmtDate(g.date)}
                  <span className="ml-2 font-normal text-slate-500">{countOf(g.rows)}</span>
                </p>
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
                        <tr key={r.task_id} className={taken(r) ? undefined : 'bg-red-50/40'}>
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
                            ) : taken(r) ? <span className="px-1 text-slate-400">—</span>
                              : <span className="inline-flex rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-semibold text-red-700">{NOT_TAKEN}</span>}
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
