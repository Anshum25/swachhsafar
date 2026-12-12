// CP-11 Reports. Online, every figure comes from the FastAPI report endpoints. Offline (or when the
// server is unreachable) the same reports are calculated from the records stored on this device
// (src/services/localReports.js, same formulas) and labelled as such; the last server report loaded on
// this device can be shown instead, with its timestamp. Nothing here is estimated or invented.
import { useEffect, useMemo, useState } from 'react';
import { useQueueState, useResource, useSession } from '../../app/session.jsx';
import { divisionLabel, useDivision } from '../../app/division.jsx';
import { responseCacheKey } from '../../services/localFirstApi.js';
import {
  Badge, DataState, Dialog, Field, PageHeader, Panel, STATE_TONE, Segmented, Stat, Table, Tabs, fmtDate, fmtDateTime, label,
} from '../../components/ui.jsx';
import { daysAgo, today } from '../../utils/capture.js';
import { CheckIcon, PinIcon } from '../../components/Icons.jsx';
import { classLabel } from '../../utils/coaches.js';
import {
  ExportButtons, JourneyPicker, ReportHeaderContext, STATEMENT_TABS, TrainPicker, WorkStatement, feedbackSheetGrid, listGrid, railwaySheetGrid, dayAverage, passengerSheet, sheetAverage,
  railwaySheetLines, sheetLines,
} from './WorkStatements.jsx';
import StationActivityReport, { canSeeStationReport } from './StationActivityReport.jsx';
import FeedbackFormsReport, { FormPreview, pickedForm } from './FeedbackFormsReport.jsx';
import { formItems } from './feedbackForms.js';
import { REPORTS } from '../../app/reportRights.js';

const pct = (v) => (v == null ? '—' : `${Number(v).toFixed(1)}%`);
const num = (v) => (v == null ? '—' : Number.isInteger(v) ? v : Number(v).toFixed(2));

// CSV of the rows shown (client-side export; the server has no export endpoint).
function downloadCsv(name, columns, rows) {
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = [columns.map((c) => cell(c.label)).join(','), ...rows.map((r) => columns.map((c) => cell(c.value ? c.value(r) : r[c.key])).join(','))].join('\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `${name}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ReportTable({ name, rows, columns, rowKey }) {
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
        <ExportButtons name={name} disabled={!rows.length} grid={() => listGrid(name.replace(/^swachh-safar-/, '').replace(/-/g, ' ').toUpperCase(), columns, rows)} />
        <button type="button" className="btn-link text-xs" onClick={() => downloadCsv(name, columns, rows)} disabled={!rows.length}>CSV</button>
      </div>
      <Table rowKey={rowKey} rows={rows} columns={columns.map((c) => ({ key: c.key, label: c.label, render: c.render ?? (c.value ? (r) => c.value(r) : undefined) }))} />
    </>
  );
}

// Where the figures came from, stated plainly.
function SourceNote({ res, lastPullAt }) {
  if (res.source === 'local') {
    return (
      <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200" data-testid="report-source">
        Offline — calculated on this device from the records stored here
        {lastPullAt ? ` (last synchronized ${fmtDateTime(lastPullAt)})` : ' (never synchronized)'}. Records captured on other devices
        are included only after they reach this device, so these figures may be incomplete.
      </p>
    );
  }
  if (res.source === 'snapshot') {
    return (
      <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200" data-testid="report-source">
        Offline — server report as last loaded on this device{res.cachedAt ? ` at ${fmtDateTime(res.cachedAt)}` : ''}. It does not include anything recorded since.
      </p>
    );
  }
  return null;
}

// The last server response for this report (sync_meta), offered offline next to the device calculation.
function useSnapshot(path, query, enabled) {
  const { outbox, user } = useSession();
  const key = enabled ? responseCacheKey(user?.id, path, query) : null;
  const [snap, setSnap] = useState(null);
  useEffect(() => {
    let off = false;
    setSnap(null);
    if (key) outbox.getMetaEntry(key).then((e) => !off && e && setSnap({ data: JSON.parse(e.value), cachedAt: e.updated_at }), () => {});
    return () => {
      off = true;
    };
  }, [key, outbox]);
  return snap;
}

const COLUMNS = {
  attendanceEmployee: [
    { key: 'label', label: 'Employee' }, { key: 'journeys', label: 'Journeys' }, { key: 'records', label: 'Records' },
    ...[1, 2, 3, 4, 5, 6].map((s) => ({ key: `s${s}`, label: `S${s}`, value: (r) => r.stages?.[s] ?? 0 })),
    { key: 'verified', label: 'Verified' }, { key: 'rejected', label: 'Rejected' },
  ],
  inspections: (coachWise) => [
    { key: 'train_no', label: 'Train' }, { key: 'journey_date', label: 'Date', value: (r) => r.journey_date, render: (r) => fmtDate(r.journey_date) },
    ...(coachWise ? [{ key: 'coach_code', label: 'Coach' }] : []),
    { key: 'progress', label: 'Done', value: (r) => `${r.done}/${r.required}` }, { key: 'completion_pct', label: 'Completion', value: (r) => pct(r.completion_pct) },
  ],
  journeys: [
    { key: 'train_no', label: 'Train', value: (j) => `${j.train_no} ${j.train_name ?? ''}`.trim() },
    { key: 'journey_date', label: 'Start', render: (j) => fmtDate(j.journey_date), value: (j) => j.journey_date },
    { key: 'end_date', label: 'End', render: (j) => fmtDate(j.end_date), value: (j) => j.end_date },
    { key: 'state', label: 'State', value: (j) => j.state, render: (j) => <Badge tone={STATE_TONE[j.state]}>{label(j.state)}</Badge> },
    { key: 'supervisor', label: 'Supervisor', value: (j) => j.supervisor_name ?? '—' },
    { key: 'staff', label: 'Staff', value: (j) => j.staff?.length ?? 0 }, { key: 'coaches', label: 'Coaches', value: (j) => j.coaches?.length ?? 0 },
  ],
  psi: [
    { key: 'train_no', label: 'Train' }, { key: 'journey_date', label: 'Date', render: (r) => fmtDate(r.journey_date), value: (r) => r.journey_date },
    { key: 'responses', label: 'Responses' }, { key: 'psi', label: 'PSI', value: (r) => pct(r.psi) },
  ],
  inventory: [
    { key: 'item_name', label: 'Item' }, { key: 'unit', label: 'Unit' }, { key: 'issued', label: 'Issued', value: (r) => num(r.issued) },
    { key: 'returned', label: 'Returned', value: (r) => num(r.returned) }, { key: 'consumed', label: 'Consumed', value: (r) => num(r.consumed) },
    { key: 'journeys', label: 'Journeys' },
  ],
};

const DIRECTION = { 1: 'Outbound', 2: 'Return', 3: 'Out + return' };
const dirLabel = (d) => (d == null ? 'Layover' : DIRECTION[d] ?? d);
const PROGRESS = [
  { key: 'required', label: 'Target' }, { key: 'submitted', label: 'Submitted' }, { key: 'verified', label: 'Verified' },
  { key: 'pending', label: 'Pending' }, { key: 'rejected', label: 'Rejected' }, { key: 'in_progress', label: 'In progress' },
  { key: 'completion', label: 'Completion', value: (r) => pct(r.completion) },
];
const TARGET_COLUMNS = {
  train: [{ key: 'train_no', label: 'Train', value: (r) => `${r.train_no} ${r.name ?? ''}`.trim() },
    { key: 'direction', label: 'Direction', value: (r) => dirLabel(r.direction) }, { key: 'journeys', label: 'Journeys' }, { key: 'days', label: 'Days' }, ...PROGRESS],
  direction: [{ key: 'direction', label: 'Direction', value: (r) => dirLabel(r.direction) }, { key: 'journeys', label: 'Journeys' }, { key: 'days', label: 'Days' }, ...PROGRESS],
  date: [{ key: 'day_date', label: 'Date', value: (r) => r.day_date, render: (r) => fmtDate(r.day_date) }, { key: 'journeys', label: 'Journeys' }, ...PROGRESS],
  day: [{ key: 'train_no', label: 'Train' }, { key: 'journey_date', label: 'Journey', value: (r) => r.journey_date, render: (r) => fmtDate(r.journey_date) },
    { key: 'journey_day', label: 'Day', value: (r) => `Day ${r.journey_day}` }, { key: 'day_date', label: 'Date', value: (r) => r.day_date, render: (r) => fmtDate(r.day_date) },
    { key: 'direction', label: 'Direction', value: (r) => dirLabel(r.direction) }, ...PROGRESS],
  coach: [{ key: 'train_no', label: 'Train' }, { key: 'coach_code', label: 'Coach' }, { key: 'required', label: 'Coach target' },
    { key: 'submitted', label: 'Submitted' }, { key: 'verified', label: 'Verified' }, { key: 'pending', label: 'Pending' },
    { key: 'completion', label: 'Completion', value: (r) => pct(r.completion) }],
};

function TargetsBody({ data, name }) {
  const t = data.totals;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Target" value={t.required} /><Stat label="Submitted" value={t.submitted} /><Stat label="Verified" value={t.verified} tone="slate" />
        <Stat label="Pending" value={t.pending} tone="red" /><Stat label="Completion" value={pct(t.completion)} tone="slate" />
      </div>
      {data.journeys_without_targets > 0 && (
        <p className="text-xs text-slate-500">{data.journeys_without_targets} journey(s) in this period have no Train Master targets (planned before targets existed, or their train has none) and are not counted.</p>
      )}
      <ReportTable name={name} rowKey={(r) => [r.journey_id, r.train_no, r.name, r.coach_code, r.direction, r.day_date, r.journey_day].join('|')}
        rows={data.rows} columns={TARGET_COLUMNS[data.group_by]} />
    </div>
  );
}

function VerificationBody({ data, name }) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="PNR valid" value={data.pnr.valid} /><Stat label="PNR rejected" value={data.pnr.invalid} tone="red" />
        <Stat label="PNR service down" value={data.pnr.provider_unavailable} tone="slate" /><Stat label="PNR pending" value={data.pnr.pending} tone="slate" />
        <Stat label="OTP verified" value={data.otp.verified} /><Stat label="OTP locked" value={data.otp.locked} tone="red" />
        <Stat label="Wrong OTP entries" value={data.otp.wrong_codes} tone="slate" /><Stat label="SMS service down" value={data.otp.sms_unavailable} tone="slate" />
      </div>
      <div className="flex flex-wrap gap-2">
        <Badge>Coach as picked: {data.coach.as_selected}</Badge><Badge tone="brand">Coach taken from ticket: {data.coach.moved_to_ticket}</Badge>
        <Badge tone="amber">Coach not confirmed by ticket: {data.coach.not_confirmed_by_ticket}</Badge>
      </div>
      <ReportTable name={name} rowKey={(r) => r.reason ?? 'none'} rows={data.void_reasons} columns={[
        { key: 'reason', label: 'Why feedback was rejected', value: (r) => r.reason ?? '—' }, { key: 'count', label: 'Count' },
      ]} />
    </div>
  );
}

function TimetablesBody({ data, name }) {
  const tone = { ok: 'green', failed: 'red', rejected: 'amber', never: 'slate' };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">{Object.entries(data.counts).map(([k, v]) => <Badge key={k} tone={tone[k]}>{label(k)}: {v}</Badge>)}</div>
      <ReportTable name={name} rowKey={(r) => r.train_id} rows={data.trains} columns={[
        { key: 'train_no', label: 'Train', value: (r) => `${r.train_no} ${r.name ?? ''}`.trim() },
        { key: 'route', label: 'Route', value: (r) => (r.origin_code ? `${r.origin_code} → ${r.destination_code ?? '?'}` : '—') },
        { key: 'return_train_no', label: 'Return', value: (r) => r.return_train_no ?? '—' }, { key: 'stops', label: 'Stops' },
        { key: 'schedule_status', label: 'Timetable', value: (r) => r.schedule_status ?? 'never', render: (r) => <Badge tone={tone[r.schedule_status ?? 'never']}>{label(r.schedule_status ?? 'never')}</Badge> },
        { key: 'schedule_synced_at', label: 'Last read', value: (r) => (r.schedule_synced_at ? fmtDateTime(r.schedule_synced_at) : '—') },
        { key: 'schedule_error', label: 'Last problem', value: (r) => r.schedule_error ?? '' },
        { key: 'feedback_daily_target', label: 'Feedback / day', value: (r) => (r.feedback_enabled ? r.feedback_daily_target ?? '—' : 'Off') },
      ]} />
    </div>
  );
}

// PSI of the period question by question. The contributions add up to the PSI; the questions losing the
// most points come first, so the weakest service areas are at the top.
function PsiQuestionsBody({ data, name }) {
  const rows = numbered([...data.questions].sort((a, b) => (b.points_lost ?? -1) - (a.points_lost ?? -1) || a.position - b.position));
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat label="PSI" value={pct(data.psi)} />
        <Stat label="Responses" value={data.responses} tone="slate" />
        <Stat label="Weights" value={data.weighting === 'configured' ? 'Set' : 'Equal'} tone="slate"
          hint={data.weighting === 'configured' ? 'From Question Banks' : 'Not every question has a PSI weight'} />
      </div>
      <ReportTable name={name} rowKey={(r) => r.question_id} rows={rows} columns={[
        { key: 'no', label: '#' }, { key: 'text_en', label: 'Question' }, { key: 'responses', label: 'Responses' },
        { key: 'average', label: `Average (${data.scale_min}–${data.scale_max})`, value: (r) => r.average?.toFixed(2) ?? '—' },
        { key: 'score', label: 'Score', value: (r) => pct(r.score) },
        { key: 'weight', label: 'Weight', value: (r) => `${num(r.weight)}${r.weight_share != null ? ` (${r.weight_share.toFixed(1)}%)` : ''}` },
        { key: 'contribution', label: 'Adds to PSI', value: (r) => (r.contribution == null ? '—' : r.contribution.toFixed(2)) },
        { key: 'points_lost', label: 'Points lost', value: (r) => (r.points_lost == null ? '—' : r.points_lost.toFixed(2)) },
      ]} />
    </div>
  );
}

// One feedback as the Passenger Feedback Report prints it: the PSI line in bold, then time, PNR, ticket,
// location and the passenger, with a map pin for where it was given.
// The answers of one feedback (entry.answers): rating questions as a grid of the bank's faces with a green tick
// on the one given and the rest greyed out; choice / checkbox / text questions below it with what was picked.
function AnswersDialog({ e, who, psi, onClose }) {
  const ratings = e.answers.filter((a) => a.answer_type === 'rating');
  const faces = ratings[0]?.options ?? [];
  const same = ratings.every((a) => a.options.join('|') === faces.join('|'));
  const grid = same ? ratings : [];
  const others = e.answers.filter((a) => !grid.includes(a));
  const Tick = () => <CheckIcon className="mx-auto h-5 w-5 text-emerald-600" aria-label="Given" />;
  return (
    <Dialog open wide title={`Feedback · ${e.coach_code ?? ''}`} onClose={onClose}>
      <div className="space-y-4 text-[13px]">
        <p className="text-slate-600">{who} · {fmtDateTime(e.time)} · {psi}</p>
        {!!grid.length && (
          <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
            <table className="w-full border-collapse">
              <thead className="bg-slate-50 text-slate-800">
                <tr>
                  <th className="border border-slate-200 px-2 py-2 text-left font-semibold">#</th>
                  <th className="border border-slate-200 px-2 py-2 text-left font-semibold">Question</th>
                  {faces.map((f) => <th key={f} className="border border-slate-200 px-2 py-2 text-center font-semibold">{f}</th>)}
                </tr>
              </thead>
              <tbody>
                {grid.map((a, i) => (
                  <tr key={a.position} className="align-top">
                    <td className="border border-slate-200 px-2 py-2 text-slate-500">{i + 1}</td>
                    <td className="border border-slate-200 px-2 py-2 text-slate-800">{a.question}</td>
                    {faces.map((f, i) => (
                      <td key={f} className={`border border-slate-200 px-2 py-2 text-center ${a.picked.includes(i) ? 'bg-emerald-50' : 'bg-slate-50/60 text-slate-300'}`}>
                        {a.picked.includes(i) ? <Tick /> : '–'}
                        {a.picked.includes(i) && a.text && <p className="mt-1 whitespace-pre-wrap break-words text-left text-xs font-normal text-slate-700">Remarks: {a.text}</p>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {others.map((a, i) => (
          <div key={a.position} className="rounded-xl p-3 ring-1 ring-slate-200">
            <p className="font-medium text-slate-800">{grid.length + i + 1}. {a.question}</p>
            {a.answer_type === 'text' ? <p className="mt-1 text-slate-600">{a.text || '—'}</p> : (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {a.options.map((o, i) => (
                  <span key={o} className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs ring-1 ${a.picked.includes(i) ? 'bg-emerald-50 font-semibold text-emerald-700 ring-emerald-300' : 'text-slate-400 ring-slate-200'}`}>
                    {a.picked.includes(i) && <CheckIcon className="h-3.5 w-3.5" />}{o}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </Dialog>
  );
}

// `form`: this feedback on its paper form (offices with the Feedback forms module), shown instead of the answers.
function SheetEntry({ e, lines: toLines = sheetLines, form = null }) {
  const lines = toLines(e);
  const [head, ...rest] = lines;
  const who = rest.pop();
  const hasFix = e.latitude != null && e.longitude != null;
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-slate-200 py-2.5 first:pt-0 last:border-0 last:pb-0">
      {e.answers?.length || form ? (
        <button type="button" onClick={() => setOpen(true)} title={form ? `See the feedback on its form (${form.form.annexure})` : 'See the questions and answers'}
          className="text-left font-semibold text-brand-700 underline decoration-dotted underline-offset-2 hover:text-brand-900">{head}</button>
      ) : <p className="font-semibold text-ink">{head}</p>}
      {open && form && <FormPreview item={form} onClose={() => setOpen(false)} />}
      {open && !form && <AnswersDialog e={e} who={who} psi={head.replace('-', ' ')} onClose={() => setOpen(false)} />}
      {rest.map((line) => <p key={line} className="text-slate-600">{line}</p>)}
      <p className="flex items-center gap-1.5 text-slate-600">
        <span>{who}</span>
        {hasFix && (
          <a target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${e.latitude},${e.longitude}`}
            className="inline-grid h-6 w-6 place-items-center rounded-full bg-white text-red-600 ring-1 ring-slate-200 hover:bg-red-50" title="Open in Google Maps" aria-label="Open location in Google Maps">
            <PinIcon className="h-4 w-4" />
          </a>
        )}
      </p>
      {e.coach_source === 'pnr' && <Badge tone="brand">Coach taken from ticket</Badge>}
    </div>
  );
}

const passengerLines = sheetLines;

// Question rows numbered 1, 2, 3 as listed. The bank's own numbers skip (a coach class is asked only some questions,
// and the PSI table is sorted by points lost), which reads as missing questions.
export const numbered = (rows) => rows.map((r, i) => ({ ...r, no: i + 1 }));

const RAILWAY_CSV = [
  { key: 'coach', label: 'Coach' }, { key: 'day', label: 'Day' }, { key: 'psi', label: 'PSI' },
  { key: 'scores', label: 'Scores', value: (e) => e.scores.map((q, i) => `q${i + 1}:${q.score ?? ''}`).join(' / ') },
  { key: 'total', label: 'Total' }, { key: 'time', label: 'Time', value: (e) => fmtDateTime(e.time) },
  { key: 'verification_status', label: 'Status' }, { key: 'comments', label: 'Comments', value: (e) => e.comments ?? '' },
  { key: 'location_name', label: 'Place', value: (e) => e.location_name ?? '' },
  { key: 'location', label: 'Location', value: (e) => `${e.latitude}, ${e.longitude}` },
  { key: 'official_name', label: 'Official' }, { key: 'railway_employee_id', label: 'Employee ID' }, { key: 'designation', label: 'Designation', value: (e) => e.designation ?? '' },
];

// Coach x feedback (D1, D2, ...: one column per feedback asked for) grid of completed passenger feedback (GET /reports/feedback-sheet), or of railway
// feedback (`railway`, GET /reports/railway-feedback-sheets): same layout, the railway official's lines.
// Each feedback shows its own PSI; the Total column is the coach's average (passengerSheet).
function SheetBody({ data: raw, name, railway = false }) {
  const data = railway ? raw : passengerSheet(raw);
  // Offices given the Feedback forms module (Masters > Clients & Credits) see each feedback on its paper form, the
  // form picked in Reports > Feedback forms (Automatic by default); others see the questions and answers.
  const session = useSession();
  const { divisionId } = useDivision();
  const formsOn = divisionId ? session.canIn('reports.feedback_forms', divisionId) : session.can('reports.feedback_forms');
  const forms = useMemo(() => (formsOn
    ? new Map(formItems([raw], pickedForm(divisionId)).map((it) => [it.id, { ...it, railway }]))
    : null), [formsOn, raw, divisionId, railway]);
  const sheetLines = railway ? railwaySheetLines : passengerLines;
  const days = Array.from({ length: data.days }, (_, i) => i + 1);
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  // Search: a coach, or any text of a feedback (passenger, mobile, PNR, place).
  const rows = data.rows.filter((r) => r.responses && (!needle || r.coach_code.toLowerCase().includes(needle)
    || days.some((d) => (r.days[d] ?? []).some((e) => sheetLines(e).join(' ').toLowerCase().includes(needle)))));
  const exportRows = rows.flatMap((r) => days.flatMap((d) => (r.days[d] ?? []).map((e) => ({ ...e, coach: r.coach_code, day: `D${d}` }))));
  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold text-ink">
        {data.train_no} ({data.train_name}){data.linked_train_no ? ` - ${data.linked_train_no} (${data.linked_train_name})` : ''} ({fmtDate(data.journey_date)} to {fmtDate(data.end_date)})
      </p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat label="PSI" value={pct(data.psi)} /><Stat label="Feedback" value={data.responses} tone="slate" />
        {railway && <Stat label="Total" value={sheetAverage(data) ?? '—'} tone="slate" />}
      </div>
      {data.weighting.includes('equal') && <p className="text-xs text-slate-500">Not every question has a PSI weight, so all questions count equally.</p>}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ExportButtons name={name} disabled={!exportRows.length} grid={() => (railway ? railwaySheetGrid(raw) : feedbackSheetGrid(raw))} />
          {railway && <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => downloadCsv(name, RAILWAY_CSV, exportRows)} disabled={!exportRows.length}>CSV</button>}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">Search:
          <input type="search" className="input !h-9 w-52" value={search} onChange={(ev) => setSearch(ev.target.value)} placeholder={railway ? 'Coach, official, comments…' : 'Coach, name, PNR…'} />
        </label>
      </div>
      <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
        <table className="w-full min-w-[720px] border-collapse text-[13px]">
          <thead className="bg-slate-50">
            <tr className="text-left text-slate-800">
              <th className="w-20 border border-slate-200 px-3 py-2.5 font-semibold">Coach</th>
              {days.map((d) => <th key={d} className="border border-slate-200 px-3 py-2.5 font-semibold">D{d}</th>)}
              <th className="w-24 border border-slate-200 px-3 py-2.5 font-semibold">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.coach_code} className="align-top">
                <td className="border border-slate-200 px-3 py-2.5 text-slate-700">{r.coach_code}</td>
                {days.map((d) => (
                  <td key={d} className="border border-slate-200 px-3 py-2.5">
                    {(r.days[d] ?? []).length ? (r.days[d] ?? []).map((e) => <SheetEntry key={e.id} e={e} lines={sheetLines} form={forms?.get(e.id) ?? null} />) : <span className="text-slate-400">—</span>}
                  </td>
                ))}
                <td className="border border-slate-200 px-3 py-2.5 text-slate-800">{railway ? <>{dayAverage(r, data.days) ?? '—'}<p className="text-xs text-muted">PSI {pct(r.psi)}</p></> : pct(r.psi)}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={days.length + 2} className="border border-slate-200 px-3 py-4 text-center text-slate-500">No feedback matches “{search}”.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Body({ tab, data, opts, name }) {
  if (tab === 'targets') return <TargetsBody data={data} name={name} />;
  // One sheet per journey the filters pick out (GET /reports/feedback-sheets), each with its own exports.
  if (tab === 'sheet' || tab === 'railway-sheet') {
    return (
      <div className="space-y-8">
        {data.map((sheet) => <SheetBody key={sheet.journey_id} data={sheet} railway={tab === 'railway-sheet'} name={`${name}-${sheet.train_no}-${sheet.journey_date}`.replace(/[^\w.-]+/g, '-')} />)}
      </div>
    );
  }
  if (tab === 'psi' && opts.psiBy === 'question') return <PsiQuestionsBody data={data} name={name} />;
  if (tab === 'verification') return <VerificationBody data={data} name={name} />;
  if (tab === 'timetables') return <TimetablesBody data={data} name={name} />;
  if (tab === 'attendance') {
    const cols = opts.groupBy === 'journey' ? [{ key: 'label', label: 'Journey' }, ...COLUMNS.attendanceEmployee.slice(1)] : COLUMNS.attendanceEmployee;
    return <ReportTable name={name} rowKey={(r) => r.key_id} rows={data} columns={cols} />;
  }
  if (tab === 'inspections') return <ReportTable name={name} rowKey={(r) => `${r.journey_id}${r.coach_code ?? ''}`} rows={data} columns={COLUMNS.inspections(opts.coachWise)} />;
  if (tab === 'journeys') {
    const by = data.items.reduce((m, j) => ({ ...m, [j.state]: (m[j.state] ?? 0) + 1 }), {});
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2"><Badge tone="brand">Total {data.total}</Badge>{Object.entries(by).map(([k, v]) => <Badge key={k} tone={STATE_TONE[k]}>{label(k)}: {v}</Badge>)}</div>
        {data.total > data.items.length && <p className="text-xs text-slate-500">Showing the first {data.items.length} of {data.total} journeys.</p>}
        <ReportTable name={name} rowKey={(j) => j.id} rows={data.items} columns={COLUMNS.journeys} />
      </div>
    );
  }
  if (tab === 'feedback') {
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2"><Badge tone="brand">Total {data.total}</Badge>{Object.entries(data.by_status).map(([k, v]) => <Badge key={k}>{label(k)}: {v}</Badge>)}
          {Object.entries(data.by_coach_class ?? {}).map(([k, v]) => <Badge key={k} tone="slate">{classLabel(k)}: {v}</Badge>)}</div>
        <ReportTable name={name} rowKey={(r) => r.question_id} rows={numbered(data.questions)} columns={[
          { key: 'no', label: '#' }, { key: 'text_en', label: 'Question' }, { key: 'responses', label: 'Responses' },
          { key: 'average', label: `Average (${data.scale_min ?? '—'}–${data.scale_max ?? '—'})`, value: (r) => r.average?.toFixed(2) ?? '—' },
        ]} />
      </div>
    );
  }
  if (tab === 'psi') return <ReportTable name={name} rowKey={(r) => r.journey_id} rows={data} columns={COLUMNS.psi} />;
  if (tab === 'complaints') {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Total" value={data.total} /><Stat label="Overdue" value={data.overdue} tone="red" />
          <Stat label="Avg resolution" value={data.avg_resolution_hours != null ? `${data.avg_resolution_hours.toFixed(1)} h` : '—'} tone="slate" />
        </div>
        <div className="flex flex-wrap gap-2">{Object.entries(data.by_status).map(([k, v]) => <Badge key={k} tone={STATE_TONE[k]}>{label(k)}: {v}</Badge>)}</div>
        <ReportTable name={name} rowKey={(r) => r.category_id ?? r.category} rows={data.by_category} columns={[
          { key: 'category', label: 'Category' }, { key: 'total', label: 'Total' }, { key: 'open', label: 'Open' },
        ]} />
      </div>
    );
  }
  return <ReportTable name={name} rowKey={(r) => r.item_id} rows={data} columns={COLUMNS.inventory} />;
}

// Shown when the filters above (division, train, journey, dates) match nothing.
const EMPTY = {
  attendance: 'No attendance for these filters.', journeys: 'No journeys for these filters.', inspections: 'No inspections for these filters.',
  feedback: 'No feedback for these filters.', sheet: 'No completed passenger feedback for these filters.', 'railway-sheet': 'No railway feedback for these filters.', psi: 'No PSI data for these filters.', complaints: 'No complaints for these filters.', inventory: 'No inventory movement for these filters.',
  targets: 'No journey day for these filters has a Train Master feedback target.', verification: 'No passenger feedback for these filters.',
  timetables: 'No trains in Train Master.',
};

function Report({ tab, q, trainId, journeyId }) {
  const { lastPullAt } = useQueueState();
  const [audience, setAudience] = useState('passenger');
  const [groupBy, setGroupBy] = useState('employee');
  const [coachWise, setCoachWise] = useState(false);
  const [view, setView] = useState('device');
  const [targetsBy, setTargetsBy] = useState('train');
  const [psiBy, setPsiBy] = useState('journey');
  const path = {
    attendance: '/reports/attendance', journeys: '/journeys', inspections: '/reports/inspections', feedback: `/reports/feedback/${audience}`,
    psi: psiBy === 'question' ? '/reports/psi/questions' : '/reports/psi', sheet: '/reports/feedback-sheets', 'railway-sheet': '/reports/railway-feedback-sheets', complaints: '/reports/complaints', inventory: '/reports/inventory',
    targets: '/reports/feedback-targets', verification: '/reports/feedback-verification', timetables: '/reports/timetable-sync',
  }[tab];
  const query = tab === 'sheet' || tab === 'railway-sheet' ? { ...q, ...(trainId ? { train_id: trainId } : {}), ...(journeyId ? { journey_id: journeyId } : {}) }
    : tab === 'attendance' ? { ...q, group_by: groupBy }
    : tab === 'inspections' ? { ...q, coach_wise: coachWise }
      : tab === 'targets' ? { ...q, group_by: targetsBy, ...(trainId ? { train_id: trainId } : {}) }
        : tab === 'timetables' ? { division_id: q.division_id }
          : tab === 'journeys' ? { division_id: q.division_id, date_from: q.date_from, date_to: q.date_to, page_size: 200 } : q;
  const res = useResource(path, query, { fresh: true });
  const snapshot = useSnapshot(path, query, res.source === 'local' && !!path?.startsWith('/reports/'));
  const shown = view === 'server' && snapshot ? { ...res, data: snapshot.data, source: 'snapshot', cachedAt: snapshot.cachedAt } : res;
  const isEmpty = (d) => (d == null || Array.isArray(d) ? !d.length : d.rows ? !d.rows.length : d.trains ? !d.trains.length
    : d.pnr ? !Object.values(d.pnr).some((v) => typeof v === 'number' && v > 0) : d.items ? !d.items.length
      : d.questions && 'weighting' in d ? !d.responses : d.rows && 'days' in d ? !d.responses : !d.total);
  const name = `swachh-safar-${tab}${tab === 'feedback' ? `-${audience}` : ''}${tab === 'psi' && psiBy === 'question' ? '-questions' : ''}-${q.date_from}-to-${q.date_to}${shown.source === 'local' ? '-device-only' : ''}`;

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {tab === 'attendance' && <Segmented label="Group by" value={groupBy} onChange={setGroupBy} options={[{ value: 'employee', label: 'Staff-wise' }, { value: 'journey', label: 'Journey-wise' }]} />}
        {tab === 'inspections' && <Segmented label="Detail" value={coachWise} onChange={setCoachWise} options={[{ value: false, label: 'Journey-wise' }, { value: true, label: 'Coach-wise' }]} />}
        {tab === 'feedback' && <Segmented label="Audience" value={audience} onChange={setAudience} options={[{ value: 'passenger', label: 'Passenger' }, { value: 'railway', label: 'Railway' }]} />}
        {tab === 'targets' && <Segmented label="Group by" value={targetsBy} onChange={setTargetsBy} options={[
          { value: 'train', label: 'Train-wise' }, { value: 'day', label: 'Journey day' }, { value: 'coach', label: 'Coach-wise' },
          { value: 'direction', label: 'Direction' }, { value: 'date', label: 'Date-wise' }]} />}
        {tab === 'psi' && <Segmented label="Group by" value={psiBy} onChange={setPsiBy} options={[
          { value: 'journey', label: 'Journey-wise' }, { value: 'question', label: 'Question-wise' }]} />}
        {snapshot && (
          <Segmented label="Figures" value={view} onChange={setView}
            options={[{ value: 'device', label: 'This device' }, { value: 'server', label: `Last server report (${fmtDateTime(snapshot.cachedAt)})` }]} />
        )}
      </div>
      <SourceNote res={shown} lastPullAt={lastPullAt} />
      {tab === 'feedback' && audience === 'railway' && shown.source === 'local' && (
        <p className="mb-3 text-xs text-slate-500">Verification states are those last received from the server. “Status unknown” records were synchronized but their status has not been received on this device; “Not synced” records are not on the server yet.</p>
      )}
      {path && <DataState res={{ ...shown, stale: false }} isEmpty={isEmpty} empty={EMPTY[tab]}>
        {(data) => <Body tab={tab} data={data} opts={{ groupBy, coachWise, psiBy }} name={name} />}
      </DataState>}
    </>
  );
}

// Reports the server can narrow to one train (train_id); the others cover every train of the division.
const TRAIN_FILTERED = new Set([...STATEMENT_TABS, 'targets', 'sheet', 'railway-sheet', 'feedback-forms']);

export default function Reports() {
  const division = useDivision();
  const session = useSession();
  // The reports this role is given in the chosen division (Role rights > Reports). Station activities (garbage,
  // watering) also only for those who may read one of them in an office that has it.
  const tabs = REPORTS.filter((r) => (division.divisionId ? session.canIn(r.right, division.divisionId) : session.can(r.right))
    && (r.value !== 'station-activities' || canSeeStationReport(session)));
  const canOpen = (kind) => tabs.some((t) => t.value === kind);
  const [picked, setTab] = useState(null); // none picked: the first one
  const tab = canOpen(picked) ? picked : tabs[0]?.value;
  const [trainId, setTrainId] = useState('');
  // A figure in the journey report opens the matching report for that journey's train and dates.
  const [journeyId, setJourneyId] = useState('');
  const open = (kind, { trainId: t, journeyId: jid, from: f, to: e }) => {
    setFrom(f);
    setTo(e);
    setTrainId(t ?? '');
    setJourneyId(jid ?? '');
    setTab(kind);
  };
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(today());
  // A train belongs to one division: changing the division clears the train filter.
  useEffect(() => {
    setTrainId('');
    setJourneyId('');
  }, [division.divisionId]);
  const pickTrain = (t) => {
    setTrainId(t);
    setJourneyId('');
  };
  const journeyApplies = STATEMENT_TABS.includes(tab) || tab === 'sheet' || tab === 'railway-sheet' || tab === 'feedback-forms';
  const trainApplies = TRAIN_FILTERED.has(tab);
  const q = { date_from: from, date_to: to, division_id: division.divisionId };
  const policy = useResource(division.divisionId ? `/divisions/${division.divisionId}/policy` : null);
  return (
    <ReportHeaderContext.Provider value={policy.data?.report_header ?? null}>
      <PageHeader title="Reports" subtitle={division.current && divisionLabel(division, division.current)} />
      <Panel className="mb-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="report-filters">
          {division.clients.length > 1 && (
            <Field label="Office">
              <select className="input" value={division.clientId ?? ''} onChange={(e) => division.setClientId(e.target.value)}>
                {division.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
          )}
          <Field label="Division">
            <select className="input" value={division.divisionId ?? ''} onChange={(e) => division.setDivisionId(e.target.value)}
              disabled={division.clientDivisions.length < 2}>
              {division.clientDivisions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          {trainApplies
            ? <TrainPicker divisionId={division.divisionId} value={trainId} onChange={pickTrain} />
            : (
              <Field label="Train" hint="This report covers every train">
                <select className="input" disabled value=""><option value="">All trains</option></select>
              </Field>
            )}
          {journeyApplies && (
            <JourneyPicker divisionId={division.divisionId} trainId={trainId} from={from} to={to} value={journeyId} onChange={setJourneyId} />
          )}
          <Field label="From"><input type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input type="date" className="input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
      </Panel>
      {tabs.length > 0 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      <Panel>{!tab ? <p className="text-sm text-muted">No report is switched on for you at this station. Ask your administrator.</p>
        : tab === 'station-activities' ? <StationActivityReport q={q} key={tab} />
        : tab === 'feedback-forms' ? <FeedbackFormsReport q={q} trainId={trainId} journeyId={journeyId} key={`${tab}-${division.divisionId}`} />
        : STATEMENT_TABS.includes(tab)
          ? <WorkStatement kind={tab} q={{ ...q, train_id: trainId || undefined, journey_id: journeyId || undefined }} key={tab} onOpen={open} canOpen={canOpen} Sheet={SheetBody} />
          : <Report tab={tab} q={q} trainId={trainApplies ? trainId : ''} journeyId={journeyId} key={`${tab}-${journeyId}`} />}</Panel>
    </ReportHeaderContext.Provider>
  );
}
