// Reports > Station activities: station-wise status of garbage collection or carriage watering per journey
// (backend GET /reports/station-activities; offline, the same report from this device, localReports.js).
// One row per journey station: Done or Pending, how many records and photos, who captured them and when, and
// whether any record lacked a location fix or was taken far from the station. Photos load on demand.
import { useState } from 'react';
import { useQueueState, useResource, useSession } from '../../app/session.jsx';
import MediaPreview from '../../components/MediaPreview.jsx';
import { Badge, DataState, Dialog, Field, Pager, Segmented, Select, Table, fmtDate, fmtDateTime } from '../../components/ui.jsx';
import { ACTIVITY_LABELS } from '../../database/stationActivityRepository.js';

const DIRECTION = { 1: 'Out', 2: 'Return' };

export const canSeeStationReport = (session) => ['garbage', 'watering'].some((a) => session.moduleEnabled(a) && session.can(`${a}.read`));

function Photos({ row, activity, onClose }) {
  const res = useResource(`/journeys/${row.journey_id}/activities/${activity}`);
  const task = res.data?.tasks?.find((t) => t.id === row.task_id);
  return (
    <Dialog open title={`${row.station_name ?? row.station_code} · ${fmtDate(row.journey_date)}`} onClose={onClose}>
      <DataState res={res} isEmpty={() => !task?.records?.length} empty="No records for this station.">
        {() => (
          <ul className="space-y-4">
            {task.records.map((r) => (
              <li key={r.id} className="space-y-2">
                <p className="text-sm"><span className="font-semibold">{r.created_by_name ?? 'Crew'}</span> · {fmtDateTime(r.device_timestamp)}</p>
                {r.remarks && <p className="text-sm text-slate-700">{r.remarks}</p>}
                {r.photo_media_ids.map((id, i) => <MediaPreview key={id} id={id} label={`Photo ${i + 1}`} />)}
              </li>
            ))}
          </ul>
        )}
      </DataState>
    </Dialog>
  );
}

export default function StationActivityReport({ q }) {
  const session = useSession();
  const { lastPullAt } = useQueueState();
  const activities = ['garbage', 'watering'].filter((a) => session.moduleEnabled(a) && session.can(`${a}.read`));
  const [activity, setActivity] = useState(activities[0]);
  const [status, setStatus] = useState('');
  const [flag, setFlag] = useState('');
  const [trainId, setTrainId] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const trains = useResource('/trains', { division_id: q.division_id, page_size: 200 });
  const query = {
    ...q, activity_type: activity, page, page_size: 50, ...(status ? { status } : {}), ...(flag ? { location_flagged: flag } : {}),
    ...(trainId ? { train_id: trainId } : {}),
  };
  const res = useResource(activity ? '/reports/station-activities' : null, query, { fresh: true });
  const reset = (fn) => (v) => { setPage(1); fn(v); };

  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        {activities.length > 1 && <Segmented label="Activity" value={activity} onChange={reset(setActivity)}
          options={activities.map((a) => ({ value: a, label: ACTIVITY_LABELS[a] }))} />}
        <div className="min-w-[9rem] flex-1"><Field label="Status"><Select value={status} onChange={reset(setStatus)} placeholder="Done and pending"
          options={[{ value: 'done', label: 'Done' }, { value: 'pending', label: 'Pending' }]} /></Field></div>
        <div className="min-w-[9rem] flex-1"><Field label="Location"><Select value={flag} onChange={reset(setFlag)} placeholder="All records"
          options={[{ value: 'true', label: 'Flagged (no fix / far)' }, { value: 'false', label: 'Not flagged' }]} /></Field></div>
        <div className="min-w-[9rem] flex-1"><Field label="Train"><Select value={trainId} onChange={reset(setTrainId)} placeholder="All trains"
          options={(trains.data?.items ?? []).map((t) => ({ value: t.id, label: `${t.train_no} ${t.name ?? ''}` }))} /></Field></div>
      </div>
      {res.source === 'local' && (
        <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200" data-testid="report-source">
          Offline — calculated on this device from the records stored here{lastPullAt ? ` (last synchronized ${fmtDateTime(lastPullAt)})` : ''}.
          Records of other crew members are included only after they reach this device.
        </p>
      )}
      <DataState res={{ ...res, stale: false }} isEmpty={(d) => !d.items.length} empty="No journey stations in this period.">
        {(data) => (
          <>
            <Table rows={data.items} rowKey={(r) => r.task_id} onRowClick={(r) => r.record_count && setOpen(r)} columns={[
              { key: 'station', label: 'Station', render: (r) => `${r.station_name ?? r.station_code} (${r.station_code})${r.is_emergency ? ' · Emergency' : ''}` },
              { key: 'journey', label: 'Journey', render: (r) => `${r.train_no} · ${fmtDate(r.journey_date)} · ${DIRECTION[r.direction]}` },
              { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'done' ? 'green' : 'slate'}>{r.status === 'done' ? 'Done' : 'Pending'}</Badge> },
              { key: 'records', label: 'Records', render: (r) => r.record_count },
              { key: 'photos', label: 'Photos', render: (r) => r.photo_count },
              { key: 'by', label: 'Captured by', render: (r) => r.captured_by.join(', ') || '—' },
              { key: 'first', label: 'First capture', render: (r) => fmtDateTime(r.first_captured_at) || '—' },
              { key: 'last', label: 'Last capture', render: (r) => fmtDateTime(r.last_captured_at) || '—' },
              { key: 'received', label: 'Received', render: (r) => fmtDateTime(r.last_received_at) || (r.record_count ? 'Not synced' : '—') },
              { key: 'flags', label: 'Location', render: (r) => (
                <span className="flex flex-wrap gap-1">
                  {r.location_flagged && <Badge tone="amber">{r.location_statuses.filter((s) => s !== 'ok').join(', ') || 'Flagged'}</Badge>}
                  {r.far_from_station && <Badge tone="amber">Far from station</Badge>}
                  {!r.location_flagged && !r.far_from_station && (r.record_count ? 'OK' : '—')}
                </span>
              ) },
            ]} />
            <Pager data={data} onPage={setPage} />
          </>
        )}
      </DataState>
      {open && <Photos row={open} activity={activity} onClose={() => setOpen(null)} />}
    </>
  );
}
