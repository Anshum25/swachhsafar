// The railway's work-statement reports: Inspection list, PSI work statement, Attendance summary and Journey
// report, each for a period and (optionally) one train. Every report is built once as a grid
// (src/utils/exporters.js) that is shown on screen and downloaded as Excel (.xlsx) or PDF, unchanged.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useResource, useSession } from '../../app/session.jsx';
import { useNotify } from '../../app/Layout.jsx';
import MediaPreview from '../../components/MediaPreview.jsx';
import { Badge, DataState, Dialog, Field, Segmented, Select, fmtDate, fmtDateTime, label } from '../../components/ui.jsx';
import { cellOf, cellPhotos, exportGrid, exportGrids, place } from '../../utils/exporters.js';
import { gridPhotoIds, loadGridPhotos } from '../../utils/reportPhotos.js';
import { loadReportMedia } from '../../utils/mediaQueue.js';
import { isStaleChunkError, recoverFromStaleChunk } from '../../pwa/staleChunk.js';
import { legacyBand } from '../../utils/capture.js';
import { inspectionStatus } from '../../utils/inspectionRounds.js';
import { FingerprintIcon } from '../../components/Icons.jsx';

// ---- formatting ------------------------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const parts = (d) => (d ? String(d).slice(0, 10).split('-') : null);
export const dmy = (d) => {
  const p = parts(d);
  return p ? `${p[2]}-${p[1]}-${p[0]}` : '—';
};
export const dMonY = (d) => {
  const p = parts(d);
  return p ? `${p[2]}-${MONTHS[Number(p[1]) - 1]}-${p[0]}` : '—';
};
const two = (n) => String(n).padStart(2, '0');
export const stamp = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${two(d.getDate())}-${two(d.getMonth() + 1)}-${d.getFullYear()} : ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};
// Geo tag of a photo: where and when it was taken, printed with the photo.
const coord = (v) => (v == null ? null : Number(v).toFixed(6));
export const geoText = (lat, lng, at, place) => [place || null, lat != null && lng != null ? `${coord(lat)}, ${coord(lng)}` : null, at ? stamp(at) : null]
  .filter(Boolean).join('\n');
const mapUrl = (lat, lng) => `https://www.google.com/maps?q=${lat},${lng}`;
const fixed = (v) => (v == null ? '—' : Number(v).toFixed(2));
const pair = (a, b) => `${a} | ${b ?? '—'}`;
const trainTitle = (data, fallback = 'ALL TRAINS') => (data.train ? `${data.train.train_no} (${data.train.name})` : fallback);
const period = (q) => `${dmy(q.date_from)} to ${dmy(q.date_to)}`;

// ---- shared pieces ---------------------------------------------------------------------------------------

// The division's custom report header (Master Data > Report header), printed above every exported report.
export const ReportHeaderContext = createContext(null);

// `pdf`: a PDF of its own instead of the grid's (async, returns the message shown), e.g. the official forms filled in.
export function ExportButtons({ grid, name, disabled, pdf }) {
  const notify = useNotify();
  const header = useContext(ReportHeaderContext);
  const session = useSession();
  const [busy, setBusy] = useState(null);
  const run = async (kind) => {
    setBusy(kind);
    try {
      if (kind === 'pdf' && pdf) {
        notify('success', await pdf());
        return;
      }
      const made = grid(kind);
      // The PDF carries the photos themselves; Excel keeps the text.
      const withPhotos = async (g) => ({ ...g, header, photos: kind === 'pdf' && gridPhotoIds(g).length ? await loadGridPhotos(g, session) : undefined });
      // Several grids (one per journey) go into one file: a sheet each in Excel, a page each in the PDF.
      notify('success', Array.isArray(made)
        ? await exportGrids(await Promise.all(made.map(withPhotos)), kind, name)
        : await exportGrid(await withPhotos(made), kind, name));
    } catch (e) {
      // The app was updated while this page was open, and the export tool is a file of the old version:
      // load the new version instead of failing. Tapping the button again after it reloads works.
      if (isStaleChunkError(e) && recoverFromStaleChunk()) {
        notify('warning', 'Swachh Safar was just updated. Reloading to the new version; tap the download again afterwards.');
        return;
      }
      notify('error', `Could not create the ${kind === 'pdf' ? 'PDF' : 'Excel file'}: ${e.message ?? e}`);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={disabled || !!busy} onClick={() => run('xlsx')}>
        {busy === 'xlsx' ? 'Preparing…' : 'Excel'}
      </button>
      <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={disabled || !!busy} onClick={() => run('pdf')}>
        {busy === 'pdf' ? 'Preparing…' : 'PDF'}
      </button>
    </div>
  );
}

const TONE_CLASS = { bad: 'text-red-600 bg-red-50', mark: 'bg-yellow-100' };

// Draws a grid as an HTML table, spans included. A cell with `below` (a geo-tagged photo) shows its Map link, then
// its `render` (if any) and photo, then `below` under the photo; its `content` is then the Excel's text only.
export function GridTable({ grid }) {
  const row = (cells, head) => cells.map((raw, i) => {
    const c = cellOf(raw);
    const Tag = head ? 'th' : 'td';
    const photos = cellPhotos(c).length > 0 && <div className="flex flex-wrap justify-center gap-1">{cellPhotos(c).map((id) => <ReportThumb key={id} id={id} />)}</div>;
    return (
      <Tag key={i} rowSpan={c.rowSpan} colSpan={c.colSpan}
        className={`whitespace-pre-line border border-slate-300 px-2 py-1 align-middle ${head ? 'bg-slate-100 text-center font-semibold' : grid.center ? 'text-center' : ''} ${TONE_CLASS[c.tone] ?? ''}`}>
        {c.below != null ? (
          <div className="text-center">
            {c.geo && <MapLink {...c.geo} />}
            {c.render}
            {photos}
            {c.below && <p className="mt-0.5 leading-tight">{c.below}</p>}
          </div>
        ) : (
          <>
            {c.render ?? c.content ?? ''}
            {photos}
            {c.geo && <MapLink {...c.geo} />}
          </>
        )}
      </Tag>
    );
  });
  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
      <table className="min-w-full border-collapse text-xs text-slate-800">
        <thead>{grid.head.map((r, i) => <tr key={i}>{row(r, true)}</tr>)}</thead>
        <tbody>{grid.body.map((r, i) => <tr key={i}>{row(r, false)}</tr>)}</tbody>
      </table>
    </div>
  );
}

// A small photo in a report row. It is fetched only once it scrolls into view, so a long report does not
// download every photo up front, and through the report queue (utils/mediaQueue.js): a few at a time, tried
// again when the server asks to slow down, and kept once fetched. A click opens it full size. `large`: the whole
// photo, uncropped, at `large` width.
export function ReportThumb({ id, onOpen, large }) {
  const { store, api, me } = useSession();
  const ref = useRef(null);
  const [seen, setSeen] = useState(false);
  const [media, setMedia] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Which divisions' photos may come from this device. Read when fetching, not a reason to fetch again: the
  // signed-in details are refreshed when the tab comes back, and that used to reload every photo at once.
  const permissions = useRef(me?.divisions);
  permissions.current = me?.divisions;
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return undefined;
    }
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    if (!seen || !id) return undefined;
    let off = false;
    setFailed(false);
    loadReportMedia(id, { store, api, permissions: permissions.current })
      .then((m) => !off && setMedia(m), () => !off && setFailed(true));
    return () => { off = true; };
  }, [seen, id, store, api, attempt]);
  const [big, setBig] = useState(false);
  const box = `mx-auto mt-1 block rounded-md ring-1 ring-slate-200 ${large ?? 'h-12 w-12 object-cover'}`;
  if (failed && !media) {
    return (
      <button type="button" className={`${box} grid place-items-center bg-slate-50 text-[10px] font-semibold text-slate-500 ${large ? 'aspect-[3/4]' : ''}`}
        onClick={() => setAttempt((n) => n + 1)} title="The photo did not load. Tap to try again.">Retry</button>
    );
  }
  if (!media) return <span ref={ref} className={`${box} animate-pulse bg-slate-100 ${large ? 'aspect-[3/4]' : ''}`} aria-label="Loading photo" />;
  return (
    <>
      <button type="button" className="block" onClick={() => (onOpen ? onOpen() : setBig(true))} title="Open photo">
        <img src={media.url} alt="Photo" className={box} />
      </button>
      {!onOpen && (
        <Dialog open={big} title="Photo" onClose={() => setBig(false)}>
          <img src={media.url} alt="Photo" className="max-h-[70vh] w-full rounded-2xl object-contain" />
        </Dialog>
      )}
    </>
  );
}

function MapLink({ lat, lng }) {
  if (lat == null || lng == null) return null;
  return <a className="btn-link mt-0.5 block text-[10px]" target="_blank" rel="noreferrer" href={mapUrl(lat, lng)}>Map</a>;
}

// Narrows the reports to one journey (of the chosen train, when one is chosen) in the period.
export function JourneyPicker({ divisionId, trainId, from, to, value, onChange }) {
  const res = useResource('/journeys', { ...(divisionId ? { division_id: divisionId } : {}), date_from: from, date_to: to, page_size: 200 });
  const items = (res.data?.items ?? []).filter((j) => !trainId || j.train_id === trainId || j.linked_train_id === trainId);
  // A journey outside the new dates (or of another train) is let go. Otherwise the list would show "All
  // journeys" while the old journey still narrowed the report -- and a journey report ignores the dates,
  // so the report stayed on the old dates whatever was picked.
  const loaded = res.current && !!res.data;
  useEffect(() => {
    if (loaded && value && !items.some((j) => j.id === value)) onChange('');
  });
  return (
    <Field label="Journey">
      <Select value={value} onChange={onChange} placeholder={res.loading ? 'Loading journeys…' : 'All journeys'}
        options={items.map((j) => ({ value: j.id, label: `${j.train_no}${j.linked_train_no ? ` - ${j.linked_train_no}` : ''} · ${fmtDate(j.journey_date)}` }))} />
    </Field>
  );
}

export function TrainPicker({ divisionId, value, onChange }) {
  const res = useResource('/trains', { ...(divisionId ? { division_id: divisionId } : {}), page_size: 200 });
  const trains = res.data?.items ?? [];
  return (
    <Field label="Train">
      <Select value={value} onChange={onChange} placeholder={res.loading ? 'Loading trains…' : 'All trains'}
        options={[...trains].sort((a, b) => a.train_no.localeCompare(b.train_no)).map((t) => ({ value: t.id, label: `${t.train_no} - ${t.name}` }))} />
    </Field>
  );
}

function Header({ title, children }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm font-semibold text-slate-800">{title}</p>
      {children}
    </div>
  );
}

// ---- grids -----------------------------------------------------------------------------------------------

// `photos` false: text only (the full journey report prints the photos once, in the photo sheet).
export function inspectionGrid(data, q, { photos = true } = {}) {
  return {
    title: `INSPECTIONS LIST FOR ${trainTitle(data)} — ${period(q)}`,
    sheet: 'Inspections',
    pdf: photos ? { fontSize: 8, photoPt: 150, photoPx: 560 } : undefined,
    head: [['Sr', 'Time', 'Train No', 'Coach', 'B_A', 'Day / Round', 'Comments', 'Inspector', 'Status', 'Image / Video']],
    body: !data.items.length ? [[{ content: 'No inspections', colSpan: 10 }]] : data.items.map((r, i) => [
      i + 1, stamp(r.at), r.train_no, r.coach_code, r.phase, `D${r.day} / R${r.round}`, r.comments ?? '', r.inspector ?? '',
      inspectionStatus(r).label,
      { content: [[r.photo_media_id && 'Photo', r.video_media_id && 'Video'].filter(Boolean).join(' + ') || '—', geoText(r.latitude, r.longitude, null, r.location_name)]
        .filter(Boolean).join('\n'), photo: (photos && r.photo_media_id) || undefined, geo: { lat: r.latitude, lng: r.longitude } },
    ]),
  };
}

export function psiGrid(data, q) {
  const days = data.days ?? data.directions; // one per feedback asked for; a server not updated yet sends directions
  const head = [
    [{ content: 'Date', rowSpan: 2 }, { content: 'Train No', rowSpan: 2 }, 'AC', 'NAC',
      { content: 'Target Janitor deploy for each trip (Except EHK)', rowSpan: 2 }, { content: 'No of Coaches', rowSpan: 2 },
      { content: 'Coach No', rowSpan: 2 }, { content: 'PSI %', colSpan: days.length }, { content: 'Avg of PSI', rowSpan: 2 }],
    [{ content: 'Total No of Coaches', colSpan: 2 }, ...(data.days ? days.map((d) => `D${d}`) : days)],
  ];
  const body = [];
  for (const j of data.journeys) {
    const n = Math.max(1, j.coaches.length);
    const lead = [{ content: dMonY(j.journey_date), rowSpan: n }, { content: j.train, rowSpan: n }, { content: j.ac, rowSpan: n },
      { content: j.nac, rowSpan: n }, { content: j.target_janitors, rowSpan: n }];
    if (!j.coaches.length) {
      body.push([...lead, { content: 'No coaches on this journey', colSpan: 3 + days.length }]);
      continue;
    }
    // A blank column: this journey has fewer than the longest one on the statement.
    j.coaches.forEach((c, i) => body.push([...(i ? [] : lead), c.sr, c.coach_code, ...days.map((d) => (d in c.psi ? fixed(c.psi[d]) : '')),
      c.average == null ? '—' : Number(c.average.toFixed(2))]));
  }
  const names = data.journeys[0] ? `${data.journeys[0].train} (${data.journeys[0].train_name})` : trainTitle(data);
  return { title: `WORK STATEMENT FOR THE PERIOD ${dMonY(q.date_from)} to ${dMonY(q.date_to)} FOR TRAIN NO- ${data.train ? names : 'ALL TRAINS'}`,
    sheet: 'PSI', head, body };
}

// A marked stage: the Map link, then the photo (face attendance) or a fingerprint mark (fingerprint attendance,
// which has no photo), then the date and time under it. No "Yes", no address and no coordinates on screen or in
// the PDF: the photo is geo-tagged with them already and the Map link opens the spot. The Excel, which has neither
// photos nor links, keeps the coordinates and time as text (`content`).
const stageCell = (p) => {
  if (!p) return 'Yes';
  const at = p.at ? stamp(p.at) : '';
  const finger = p.method === 'fingerprint' && !p.media_id;
  return {
    content: [geoText(p.latitude, p.longitude, p.at), finger ? 'Fingerprint' : null].filter(Boolean).join('\n'),
    below: at,
    ...(finger ? {
      render: (
        <span className="mt-1 flex justify-center" title="Attendance by fingerprint">
          <FingerprintIcon className="h-9 w-9 text-brand-700" aria-label="Fingerprint" />
        </span>
      ),
      pdf: { content: [at, 'Fingerprint'].filter(Boolean).join('\n') },
    } : {}),
    photo: p.media_id ?? undefined, geo: { lat: p.latitude, lng: p.longitude },
  };
};

export function attendanceGrid(data, q) {
  const lists = data.journeys.map((j) => j.stages.map((s) => s.label));
  const same = lists.every((l) => l.join('|') === lists[0]?.join('|'));
  const width = Math.max(0, ...lists.map((l) => l.length));
  const stageHead = same && lists[0] ? lists[0] : Array.from({ length: width }, (_, i) => `Stage ${i + 1}`);
  const head = [['Date', 'Train No', 'Days', 'Target Janitor deploy for each trip (With EHK)', 'Present (all stages)', 'Role', 'Name', ...stageHead]];
  const body = [];
  for (const j of data.journeys) {
    const n = Math.max(1, j.staff.length);
    const lead = [{ content: dMonY(j.journey_date), rowSpan: n }, { content: j.train, rowSpan: n }, { content: j.days, rowSpan: n },
      { content: j.target, rowSpan: n }, { content: j.present, rowSpan: n }];
    if (!j.staff.length) {
      body.push([...lead, { content: 'No staff allocated', colSpan: 2 + width }]);
      continue;
    }
    j.staff.forEach((s, i) => {
      const marks = Array.from({ length: width }, (_, k) => (k < s.stages.length
        ? (s.stages[k] ? stageCell(s.photos?.[k]) : { content: 'No', tone: 'bad' }) : '—'));
      // The role on the journey: EHK or ACCA-CUM-Supervisor (its supervisor, not highlighted), Janitor or ACCA.
      // `slot` (EHK, G1, ...) is what a server without `role` sends.
      const tone = s.slot === 'EHK' ? undefined : 'mark';
      // The employee's profile photo under their name (screen and PDF), when one has been added.
      body.push([...(i ? [] : lead), { content: s.role ?? s.slot, tone },
        { content: `${s.name} (${s.emp_id})`, tone, photo: s.photo_media_id ?? undefined }, ...marks]);
    });
  }
  return { title: `ATTENDANCE SUMMARY FOR THE PERIOD ${dMonY(q.date_from)} to ${dMonY(q.date_to)} FOR TRAIN NO- ${trainTitle(data)}`,
    subtitle: same ? undefined : 'Journeys in this period have different attendance stations: columns are stage numbers in route order.',
    sheet: 'Attendance', head, body,
    // A4 portrait, printable: the fixed columns are kept narrow (their headings wrap) and the stage columns,
    // with the photos, share the rest of the page.
    pdf: { orientation: 'portrait', fontSize: 6.5, headFontSize: 6.5, photoPt: 50,
      columnWidths: [44, 36, 20, 30, 28, 34, 50, ...Array(width).fill('fill')] } };
}

export function journeyGrid(data, q, onOpen, canOpen = () => true) {
  // On screen each figure is a link to the detailed report for that journey's train and dates, if the user has it.
  const full = !!onOpen && canOpen('journey-full');
  const link = (j, kind, text) => (onOpen && j.train_id && canOpen(kind) ? {
    content: text,
    render: <button type="button" className="font-semibold text-brand-700 underline-offset-2 hover:underline"
      onClick={() => onOpen(kind, { trainId: j.train_id, journeyId: j.journey_id, from: j.journey_date, to: j.end_date })}>{text}</button>,
  } : text);
  return {
    title: `JOURNEY SUMMARY FOR ${trainTitle(data)} — ${period(q)}`,
    subtitle: 'Each pair is done | expected (feedback: counted | Train Master target).',
    sheet: 'Journey summary',
    head: [['Sr.no', 'Train', 'AC/Non AC', 'Date', 'Staff', 'Attendance', 'Feedback', 'Inspections', ...(full ? ['Combined report'] : [])]],
    body: data.journeys.map((j) => [j.sr, j.train, pair(j.ac, j.nac), `${dmy(j.journey_date)} to ${dmy(j.end_date)}`, j.staff,
      link(j, 'attendance-summary', pair(j.attendance_done, j.attendance_expected)),
      link(j, 'psi-statement', pair(j.feedback_done, j.feedback_target)),
      link(j, 'inspection-list', pair(j.inspections_done, j.inspections_required)),
      ...(full ? [{ content: '', render: (
        <div className="flex items-center justify-center gap-2">
          {link(j, 'journey-full', 'Open').render}
          <CombinedExport journey={j} />
        </div>
      ) }] : [])]),
  };
}

// One passenger feedback as the old Passenger Feedback Report printed it: its own PSI (from its questions), time,
// PNR check, ticket, location and passenger.
export const sheetLines = (e) => [
  `PSI-${e.psi ?? '—'}`,
  `Time-${fmtDateTime(e.time)}`,
  e.pnr ? `PNR- ${e.pnr}-${label(e.pnr_status)}${e.pnr_berth_no != null ? `/${e.pnr_berth_no}` : ''}${e.pnr_coach ? `/${e.pnr_coach}` : ''}` : e.ticket_no ? `Ticket- ${e.ticket_no} (general coach)${e.seat_no ? ` / Seat ${e.seat_no}` : ''}` : 'PNR- none (general coach)',
  e.pnr_booking_status || e.train_no ? `Details - ${[e.train_name, e.train_no].filter(Boolean).join(' - ')}${e.pnr_booking_status ? ` / ${e.pnr_booking_status}` : ''}` : null,
  `Location - ${e.location_name ? `${e.location_name} (${e.latitude}, ${e.longitude})` : `${e.latitude}, ${e.longitude}`}`,
  `${e.passenger_name} M. ${e.mobile ?? e.mobile_masked}`,
].filter(Boolean);

// The railway official as recorded on the feedback form: name, employee ID and designation.
export const railwayOfficial = (e) => `${e.official_name} (${e.railway_employee_id})${e.designation ? ` ${e.designation}` : ''}`;

// One railway feedback: PSI, time, the railway official who gave it, comments, location. No verification status.
// The last line is the location (the screen puts the map pin beside it).
export const railwaySheetLines = (e) => [
  `PSI-${e.psi == null ? '—' : Math.round(e.psi)}`,
  `Time-${fmtDateTime(e.time)}`,
  `Railway official - ${railwayOfficial(e)}`,
  e.comments ? `Comments - ${e.comments}` : null,
  `Location - ${e.location_name ? `${e.location_name} (${e.latitude}, ${e.longitude})` : `${e.latitude}, ${e.longitude}`}`,
].filter(Boolean);

// Railway feedback of one journey, coach by feedback: D1 up, D2 down (GET /reports/railway-feedback-sheets).
export function railwaySheetGrid(data, days) {
  return { ...coachDayGrid(data, railwaySheetLines, ['Total', 'PSI'], (r) => [dayAverage(r, data.days) ?? '—', r.psi == null ? '—' : Number(r.psi.toFixed(2))], days),
    subtitle: `PSI ${data.psi == null ? '—' : Number(data.psi).toFixed(2)} · ${data.responses} feedback · total ${sheetAverage(data) ?? '—'}`,
    title: `RAILWAY FEEDBACK REPORT — ${data.train_no} (${data.train_name})${data.linked_train_no ? ` - ${data.linked_train_no} (${data.linked_train_name})` : ''} (${fmtDate(data.journey_date)} to ${fmtDate(data.end_date)})`,
    sheet: 'Railway feedback' };
}

// A coach's Total on the feedback sheets: the PSI of its feedback added up and divided by the sheet's columns, the
// feedbacks asked for (one feedback at 100 of 4: 25), or by the feedbacks when there are more of them, so it never
// passes 100. `days` is the number of columns D1, D2, ... (backend feedback_plan.report_columns). Same rule as the PSI statement (backend psi_statement). The sheet's Total is the average of
// its coaches' totals.
const round2 = (v) => Math.round(v * 100) / 100;
const scoredOf = (r) => Object.values(r.days).flat().filter((e) => e.psi != null);
const slotsOf = (r, days) => Math.max(days, scoredOf(r).length);
export const dayAverage = (r, days) => {
  const scored = scoredOf(r);
  return scored.length ? round2(scored.reduce((n, e) => n + e.psi, 0) / slotsOf(r, days)) : null;
};
export const sheetAverage = (data) => {
  const totals = data.rows.map((r) => dayAverage(r, data.days)).filter((v) => v != null);
  return totals.length ? round2(totals.reduce((n, v) => n + v, 0) / totals.length) : null;
};

// The passenger sheet: each feedback keeps its own PSI; only the Total column (a coach's `psi`) and the sheet's PSI
// are averages, over the feedbacks asked for.
export const passengerSheet = (data) => ({
  ...data,
  psi: sheetAverage(data),
  rows: data.rows.map((r) => ({ ...r, psi: dayAverage(r, data.days) })),
});

const allDays = (data) => Array.from({ length: data.days }, (_, i) => i + 1);

// Coach by feedback (D1, D2, ...), each cell the lines of its feedback, then the `totals` columns. `days`: only these
// columns, and the coaches with feedback in them.
function coachDayGrid(data, lines, totals, totalsOf, days = allDays(data)) {
  const rows = data.rows.filter((r) => r.responses && (days.length === data.days || days.some((d) => r.days[d]?.length)));
  return {
    head: [['Coach', ...days.map((d) => `D${d}`), ...totals]],
    body: rows.length ? rows.map((r) => [r.coach_code,
      ...days.map((d) => (r.days[d] ?? []).map((e) => lines(e).join('\n')).join('\n\n')), ...totalsOf(r)])
      : [[{ content: 'No feedback on this journey', colSpan: days.length + 1 + totals.length }]],
  };
}

// Passenger feedback of one journey, coach by feedback (GET /reports/feedback-sheet).
export function feedbackSheetGrid(raw, days) {
  const data = passengerSheet(raw);
  const linked = data.linked_train_no ? ` - ${data.linked_train_no} (${data.linked_train_name})` : '';
  return {
    title: `PASSENGER FEEDBACK REPORT — ${data.train_no} (${data.train_name})${linked} (${fmtDate(data.journey_date)} to ${fmtDate(data.end_date)})`,
    subtitle: `PSI ${data.psi == null ? '—' : `${data.psi}%`} · ${data.responses} feedback`,
    sheet: 'Passenger feedback',
    ...coachDayGrid(data, sheetLines, ['Total PSI %'], (r) => [r.psi ?? '—'], days),
  };
}

// One journey, for the report endpoints. The journey is picked by its id, whatever the dates.
export const journeyQuery = (j) => ({
  date_from: j.journey_date, date_to: j.end_date ?? j.journey_date, journey_id: j.journey_id, ...(j.train_id ? { train_id: j.train_id } : {}),
});

// A feedback sheet on A4 portrait pages: at most FEEDBACK_COLUMNS feedbacks side by side so their text stays
// readable, the others in further parts. A part without any feedback is left out.
const FEEDBACK_COLUMNS = 4;
// A section's first part starts on a new page; its further parts follow on below it.
function feedbackParts(data, make, totalWidths) {
  const days = allDays(data);
  const parts = [];
  for (let i = 0; i < days.length; i += FEEDBACK_COLUMNS) {
    const part = days.slice(i, i + FEEDBACK_COLUMNS);
    if (data.rows.some((r) => part.some((d) => r.days[d]?.length))) parts.push(part);
  }
  return (parts.length ? parts : [days.slice(0, FEEDBACK_COLUMNS)]).map((part, i) => {
    const grid = make(data, part);
    return { ...grid, title: parts.length > 1 ? `${grid.title} — part ${i + 1} of ${parts.length}` : grid.title,
      pdf: { orientation: 'portrait', fontSize: 7, follow: i > 0, columnWidths: [34, ...part.map(() => 'fill'), ...totalWidths] } };
  });
}

// The full journey report as a PDF: every page A4 portrait, each section (attendance, inspection photos, passenger
// feedback, railway feedback) starting on a new page. No summary page: each part has its own figures. The inspections
// are their photo sheet only (the list is in Excel), and there is no PSI statement.
function journeyBookPages({ att, insp, sheet, railway }, q) {
  const noInspections = { ...inspectionGrid(insp, q, { photos: false }), pdf: { orientation: 'portrait' } };
  return [
    attendanceGrid(att, q),
    ...(insp.items.length ? inspectionSheetGrids(insp, 'pdf') : [noInspections]),
    ...feedbackParts(sheet, feedbackSheetGrid, [38]),
    ...(railway.length ? feedbackParts(railway[0], railwaySheetGrid, [32, 34]) : [{ ...NO_RAILWAY, pdf: { orientation: 'portrait' } }]),
  ];
}
const NO_RAILWAY = { title: 'RAILWAY FEEDBACK REPORT', sheet: 'Railway feedback', head: [['Railway feedback']], body: [['No railway feedback on this journey']] };

// The full journey report as grids, in reading order. `book`: the answers of the endpoints in CombinedExport.
export function journeyBookGrids(book, q, kind) {
  if (kind === 'pdf') return journeyBookPages(book, q);
  const { summary, att, insp, sheet, railway } = book;
  return [
    journeyGrid(summary, q), attendanceGrid(att, q), ...inspectionSheetGrids(insp), inspectionGrid(insp, q, { photos: false }),
    feedbackSheetGrid(sheet),
    railway.length ? railwaySheetGrid(railway[0]) : NO_RAILWAY,
  ];
}

// Everything about one journey in one file: summary, attendance, inspections, passenger and railway feedback
// (question-wise) — one sheet each in Excel, one section per page in the PDF (which has no summary).
function CombinedExport({ journey, large = false }) {
  const session = useSession();
  const notify = useNotify();
  const header = useContext(ReportHeaderContext);
  const [busy, setBusy] = useState(null);
  const run = async (kind) => {
    setBusy(kind);
    try {
      const q = journeyQuery(journey);
      const get = (path, extra = q) => session.api.get(path, extra);
      const [summary, sheet, railway, insp, att] = await Promise.all([
        kind === 'pdf' ? null : get('/reports/journey-report'), get('/reports/feedback-sheet', { journey_id: journey.journey_id }), get('/reports/railway-feedback-sheets'),
        get('/reports/inspection-list'), get('/reports/attendance-summary'),
      ]);
      const grids = journeyBookGrids({ summary, att, insp, sheet, railway }, q, kind).map((g) => ({ ...g, header }));
      if (kind === 'pdf') {
        for (const g of grids) if (gridPhotoIds(g).length) g.photos = await loadGridPhotos(g, session);
      }
      notify('success', await exportGrids(grids, kind, `swachh-safar-journey-${journey.train}-${journey.journey_date}`));
    } catch (e) {
      if (isStaleChunkError(e) && recoverFromStaleChunk()) {
        notify('warning', 'Swachh Safar was just updated. Reloading to the new version; tap the download again afterwards.');
        return;
      }
      notify('error', `Could not create the combined report: ${e.message ?? e}`);
    } finally {
      setBusy(null);
    }
  };
  const cls = large ? 'btn-secondary !px-3 !py-1.5 text-xs' : 'btn-secondary !px-2 !py-1 text-[11px]';
  const wait = large ? 'Preparing…' : '…';
  return (
    <div className="flex justify-center gap-1">
      <button type="button" className={cls} disabled={!!busy} onClick={() => run('xlsx')}>{busy === 'xlsx' ? wait : 'Excel'}</button>
      <button type="button" className={cls} disabled={!!busy} onClick={() => run('pdf')}>{busy === 'pdf' ? wait : 'PDF'}</button>
    </div>
  );
}

// A plain list report (the existing summary tabs) as a grid.
export function listGrid(title, columns, rows) {
  return {
    title, sheet: 'Report',
    head: [columns.map((c) => c.label)],
    body: rows.map((r) => columns.map((c) => {
      const v = c.value ? c.value(r) : r[c.key];
      return v == null ? '' : typeof v === 'object' ? String(v) : v;
    })),
  };
}

// ---- bedroll issue / return statement ----------------------------------------------------------------------

const qty = (v) => {
  const n = Number(v) || 0;
  return Number.isInteger(n) ? n : Number(n.toFixed(2));
};
// "FOR THE MONTH - Dec-2026" when the period is one whole calendar month, else the period itself.
const monthOrPeriod = (q) => {
  const [y, m, d] = (q.date_from ?? '').split('-').map(Number);
  const last = y ? new Date(y, m, 0).getDate() : 0;
  const whole = y && d === 1 && q.date_to === `${y}-${two(m)}-${two(last)}`;
  return whole ? `FOR THE MONTH - ${MONTHS[m - 1]}-${y}` : `FOR THE PERIOD ${dMonY(q.date_from)} to ${dMonY(q.date_to)}`;
};

// Per journey (date, train, days) and coach: each item issued, returned and missing (issued - returned, never
// below 0), with the staff who took or handed back the stock; a TOTAL row at the foot.
export function inventoryGrid(data, q) {
  const items = data.items;
  const n = items.length;
  const head = [
    [{ content: 'Date', rowSpan: 2 }, { content: 'Train No', rowSpan: 2 }, { content: 'Days', rowSpan: 2 },
      { content: 'Coach No', rowSpan: 2 }, { content: 'ACCA STAFF', rowSpan: 2 },
      ...(n ? [{ content: 'Bedroll Items Issue', colSpan: n }, { content: 'Bedroll Items Return', colSpan: n },
        { content: 'Bedroll Items Missing', colSpan: n }] : [])],
    [...items, ...items, ...items].map((i) => i.name),
  ];
  const total = { issued: {}, returned: {}, missing: {} };
  const body = [];
  for (const j of data.journeys) {
    const rows = j.coaches.length ? j.coaches : [null];
    const lead = [{ content: dMonY(j.journey_date), rowSpan: rows.length }, { content: j.train, rowSpan: rows.length },
      { content: j.days, rowSpan: rows.length }];
    rows.forEach((c, k) => {
      if (!c) {
        body.push([...lead, { content: 'No coaches on this journey', colSpan: 2 + 3 * n }]);
        return;
      }
      const issued = items.map((i) => Number(c.issued[i.item_id] ?? 0));
      const returned = items.map((i) => Number(c.returned[i.item_id] ?? 0));
      const missing = issued.map((v, x) => Math.max(v - returned[x], 0));
      items.forEach((i, x) => {
        total.issued[i.item_id] = (total.issued[i.item_id] ?? 0) + issued[x];
        total.returned[i.item_id] = (total.returned[i.item_id] ?? 0) + returned[x];
        total.missing[i.item_id] = (total.missing[i.item_id] ?? 0) + missing[x];
      });
      body.push([...(k ? [] : lead), c.coach_code ?? '—', c.staff.join('\n'),
        ...issued.map(qty), ...returned.map(qty), ...missing.map(qty)]);
    });
  }
  if (data.journeys.length) {
    const bold = { pdf: { fontStyle: 'bold' } };
    body.push([{ content: 'TOTAL', colSpan: 5, ...bold },
      ...['issued', 'returned', 'missing'].flatMap((side) => items.map((i) => ({ content: qty(total[side][i.item_id]), ...bold })))]);
  }
  const first = data.journeys[0];
  const train = data.train && first ? `${first.train.replace(/ - /g, '/')} - ${first.train_name}` : trainTitle(data);
  return {
    title: `BEDROLL ITEM ISSUE / RETURN REPORT ${monthOrPeriod(q)} FOR TRAIN NO - ${train}`,
    sheet: 'Inventory', head, body, center: true,
    pdf: { fontSize: n > 6 ? 5.5 : 6.5, headFontSize: n > 6 ? 5.5 : 6.5, halign: 'center' },
  };
}

// ---- inspection photo sheet: coach x journey day x before / after ------------------------------------------

const PHASE_ORDER = ['B', 'A'];
const PHASE_NAME = { B: 'Before', A: 'After' };
// The device's own day and time of a moment, as stamp() shows them.
const dayOf = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const clock = (iso) => {
  const d = new Date(iso);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};

// The inspections of the report grouped by journey, each with its coaches in rake order and its days, as the
// old Inspections Report laid them out. `data.journeys` comes from the server; without it (an older server)
// the journeys are pieced together from the inspections themselves.
export function inspectionSheets(data) {
  const meta = new Map((data.journeys ?? []).map((j) => [j.id, j]));
  const groups = new Map();
  for (const r of data.items) {
    const key = r.journey_id ?? `${r.train_no}|${r.journey_date}`;
    if (!groups.has(key)) {
      const j = meta.get(key);
      groups.set(key, {
        key, train_no: j?.train_no ?? r.train_no, train_name: j?.train_name ?? r.train_name, linked_train_no: j?.linked_train_no ?? null,
        linked_train_name: j?.linked_train_name ?? null, journey_date: j?.journey_date ?? r.journey_date, end_date: j?.end_date ?? null,
        days: j?.days ?? 1, rounds: !!j?.inspection_columns,
        phases: [j?.before_inspection_enabled && 'B', j?.after_inspection_enabled && 'A'], coaches: [...(j?.coaches ?? [])], items: [],
      });
    }
    groups.get(key).items.push(r);
  }
  return [...groups.values()]
    .sort((a, b) => String(a.journey_date).localeCompare(String(b.journey_date)) || a.train_no.localeCompare(b.train_no))
    .map((g) => {
      const coaches = [...g.coaches];
      for (const r of g.items) if (!coaches.includes(r.coach_code)) coaches.push(r.coach_code);
      const days = Math.max(g.days, ...g.items.map((r) => r.day ?? 1));
      const cell = new Map();
      for (const r of g.items) {
        const k = `${r.coach_code}|${r.day ?? 1}|${r.phase}`;
        cell.set(k, [...(cell.get(k) ?? []), r]);
      }
      for (const list of cell.values()) list.sort((a, b) => a.round - b.round || String(a.at).localeCompare(String(b.at)));
      // Every round (or day), each with Before and / or After as ticked in Train Master, photos or not. A phase not
      // ticked has no column, unless something was recorded in it.
      const phases = PHASE_ORDER.filter((ph) => g.phases.includes(ph) || g.items.some((r) => r.phase === ph));
      const columns = Array.from({ length: days }, (_, i) => i + 1).flatMap((day) => phases.map((phase) => ({ day, phase })));
      const linked = g.linked_train_no ? ` - ${g.linked_train_no}${g.linked_train_name ? ` (${g.linked_train_name})` : ''}` : '';
      return {
        ...g, coaches, columns,
        // Only coaches with at least one inspection: an empty row says nothing a reviewer can check.
        rows: coaches.filter((c) => g.items.some((r) => r.coach_code === c)),
        at: (coach, day, phase) => cell.get(`${coach}|${day}|${phase}`) ?? [],
        title: `${g.train_no} (${g.train_name})${linked} (${dmy(g.journey_date)} To ${dmy(g.end_date ?? g.journey_date)})`,
        // A train with round columns (Train Master > inspections): a record's `day` is its round column and its
        // `round` the inspection within it. An older train: a column per journey day, rounds within the day.
        col: (n) => (g.rounds ? `Round ${n}` : `D${n}`),
        slot: (r) => (g.rounds ? `I${r.round}` : `R${r.round}`),
      };
    });
}

// The sheet's heading over `columns`: [{ day, span }].
const dayHeads = (columns) => {
  const heads = [];
  for (const { day } of columns) {
    if (heads.at(-1)?.day === day) heads.at(-1).span += 1;
    else heads.push({ day, span: 1 });
  }
  return heads;
};

const A4_WIDTH = 555; // pt between the margins of an A4 portrait page
const PHOTO_RATIO = 3 / 4; // a phone photo, upright
const PDF_COLUMNS = 12; // a journey with more of them goes on in a further part

// Column widths and photo height for the PDF. `rows`: per coach, its photos in each column. A round can hold up to 25
// photos, so they are small (zoom in to read the place and time stamped in each), wrapping onto further lines, with
// a coach on one page; smaller still when many rounds have photos. A column without photos is kept narrow.
const PHOTO_MAX = 60; // pt high (45 wide): 25 photos of one round are five lines of five
const PAGE_ROOM = 680; // pt for coaches on a page that also has the report's heading
export function photoLayout(rows, narrow) {
  const counts = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i])));
  const coach = 30;
  const filled = counts.filter(Boolean).length;
  const room = A4_WIDTH - coach - narrow * (counts.length - filled);
  if (!filled) return { columnWidths: [coach, ...counts.map(() => (A4_WIDTH - coach) / counts.length)], photoPt: 12 };
  let best = null;
  for (let h = PHOTO_MAX; h >= 12; h -= 1) {
    const w = h * PHOTO_RATIO + 2;
    // Photos side by side per column: one each, then one more for the column with the most lines while there is room.
    const across = counts.map((c) => (c ? 1 : 0));
    const lines = (i) => (counts[i] ? Math.ceil(counts[i] / across[i]) : 0);
    let left = room - filled * (w + 5);
    const most = () => Math.max(...counts.map((_, i) => lines(i)));
    while (left >= w && most() > 1) {
      across[counts.findIndex((_, i) => lines(i) === most())] += 1;
      left -= w;
    }
    if (left < 0) continue;
    let pages = 1;
    let used = 0;
    const heights = rows.map((r) => Math.max(...r.map((n, i) => (n ? Math.ceil(n / across[i]) : 0))) * (h + 9) + 4);
    for (const height of heights) {
      if (used + height > PAGE_ROOM) { pages += 1; used = 0; }
      used += height;
    }
    const score = h / Math.sqrt(pages + 4); // a few pages more or less do not matter
    if (Math.max(...heights) <= PAGE_ROOM && (!best || score > best.score)) {
      best = { score, photoPt: h, columnWidths: [coach, ...across.map((n) => (n ? n * w + 5 + left / filled : narrow))] };
    }
  }
  return { columnWidths: best?.columnWidths ?? [coach, ...counts.map((c) => (c ? room / filled : narrow))], photoPt: best?.photoPt ?? 12 };
}

// Pixels kept of a photo: enough to read its stamp when zoomed in, fewer in a large report so the file can be shared.
const photoPixels = (n) => (n <= 200 ? 800 : n <= 400 ? 640 : n <= 1000 ? 480 : 240);

// Grids per journey, as the railway's Inspections Report: Coach | Round 1 (B, A) | Round 2 (B, A) ..., one row per
// coach with all photos of a round together in its cell. Excel has a line per photo (number, time, place); the PDF
// has the photos, each with its number and time below it and the place stamped in it.
export function inspectionSheetGrids(data, kind) {
  const pdf = kind === 'pdf';
  return inspectionSheets(data).flatMap((sh) => {
    const perDay = sh.columns.filter((c) => c.day === 1).length;
    const size = pdf ? Math.floor(PDF_COLUMNS / perDay) * perDay : sh.columns.length;
    const parts = [];
    for (let i = 0; i < sh.columns.length; i += size) parts.push(sh.columns.slice(i, i + size));
    return parts.map((columns, part) => {
      const photosOf = (coach, c) => sh.at(coach, c.day, c.phase).filter((r) => r.photo_media_id);
      const layout = photoLayout(sh.rows.map((coach) => columns.map((c) => photosOf(coach, c).length)), perDay > 1 ? 20 : 28);
      // A photo from before photos were stamped gets its place and time drawn into it, as on screen.
      const bands = Object.fromEntries(sh.items.filter((r) => r.photo_media_id).map((r) => [r.photo_media_id, legacyBand(r)]).filter(([, lines]) => lines));
      const caption = (r) => `${sh.slot(r)} ${layout.photoPt >= 46 ? `${dmy(dayOf(r.at)).slice(0, 5)} ` : ''}${clock(r.at)}`;
      return {
        title: `INSPECTIONS REPORT — ${sh.title}${parts.length > 1 ? ` — part ${part + 1} of ${parts.length}` : ''}`,
        subtitle: 'B = before, A = after. Each photo carries where and when it was taken.',
        sheet: `${sh.train_no} ${dmy(sh.journey_date)}`,
        pdf: { orientation: 'portrait', fontSize: 6, headFontSize: 7, photoRatio: PHOTO_RATIO, photoPx: photoPixels(sh.items.length), bands, ...layout },
        head: [
          [{ content: 'Coach', rowSpan: 2 }, ...dayHeads(columns).map((h) => ({ content: sh.col(h.day), colSpan: h.span }))],
          columns.map((c) => c.phase),
        ],
        body: sh.rows.map((coach) => [
          { content: coach },
          ...columns.map((c) => {
            const list = sh.at(coach, c.day, c.phase);
            const photos = photosOf(coach, c);
            return {
              content: (pdf ? list.filter((r) => !r.photo_media_id).map((r) => `${caption(r)} ${r.video_media_id ? 'video' : 'no photo'}`)
                : list.map((r) => [`${sh.slot(r)} ${stamp(r.at)}`, r.location_name, r.latitude != null ? `${coord(r.latitude)}, ${coord(r.longitude)}` : null].filter(Boolean).join(' · '))).join('\n'),
              photos: photos.map((r) => r.photo_media_id),
              captions: Object.fromEntries(photos.map((r) => [r.photo_media_id, caption(r)])),
            };
          }),
        ]),
      };
    });
  });
}

function InspectionSheet({ data, onOpen }) {
  const sheets = inspectionSheets(data);
  return (
    <div className="space-y-5">
      {sheets.map((sh) => (
        <section key={sh.key}>
          <p className="mb-2 text-sm font-semibold text-slate-800">{sh.title}</p>
          <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
            <table className="min-w-full border-collapse text-xs text-slate-800" data-testid="inspection-sheet">
              <thead className="bg-slate-50 text-slate-700">
                <tr>
                  <th rowSpan={2} className="sticky left-0 z-10 border border-slate-200 bg-slate-50 px-3 py-2 font-semibold">Coach</th>
                  {dayHeads(sh.columns).map((h) => <th key={h.day} colSpan={h.span} className="border border-slate-200 px-3 py-2 text-center font-semibold">{sh.col(h.day)}</th>)}
                </tr>
                <tr>
                  {sh.columns.map((c) => <th key={`${c.day}${c.phase}`} className="border border-slate-200 px-3 py-1.5 text-center font-semibold" title={PHASE_NAME[c.phase]}>{c.phase}</th>)}
                </tr>
              </thead>
              <tbody>
                {sh.rows.map((coach) => (
                  <tr key={coach}>
                    <td className="sticky left-0 z-10 border border-slate-200 bg-white px-3 py-2 text-center text-sm font-semibold">{coach}</td>
                    {sh.columns.map((c) => {
                      const list = sh.at(coach, c.day, c.phase);
                      return (
                        <td key={`${c.day}${c.phase}`} className="border border-slate-200 px-2 py-1.5 align-top">
                          {/* All photos of the coach's round together, up to 6 side by side. */}
                          <div className="mx-auto flex flex-wrap gap-2" style={{ width: list.length ? `${Math.min(6, list.length) * 5.5 - 0.5}rem` : undefined }}>
                            {list.map((r) => (
                              <div key={r.id} className="w-20 shrink-0 text-center" title={`${sh.slot(r)} · ${stamp(r.at)}${r.location_name ? ` · ${r.location_name}` : ''}`}>
                                {r.photo_media_id
                                  ? <ReportThumb id={r.photo_media_id} large="h-[6.5rem] w-20 object-cover" onOpen={() => onOpen(r)} />
                                  : <button type="button" className="mt-1 grid h-[6.5rem] w-20 place-items-center rounded-md bg-slate-100 text-[11px] text-slate-500" onClick={() => onOpen(r)}>{r.video_media_id ? 'Video' : 'No photo'}</button>}
                                <p className="mt-0.5 text-[10.5px] leading-tight text-slate-600">{sh.slot(r)} · {clock(r.at)}</p>
                              </div>
                            ))}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}

// ---- inspection list (with the photo / video viewer) -------------------------------------------------------

function InspectionList({ data, q, name }) {
  const [open, setOpen] = useState(null);
  // Photo sheet: coach x day x before/after with the photos, as the railway's Inspections Report; List: one row each.
  const [view, setView] = useState('sheet');
  const grid = (kind) => (view === 'sheet' ? inspectionSheetGrids(data, kind) : inspectionGrid(data, q));
  return (
    <>
      <Header title={`${data.items.length} inspection(s) — ${trainTitle(data)}`}>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented label="View" value={view} onChange={setView} options={[{ value: 'sheet', label: 'Photo sheet' }, { value: 'list', label: 'List' }]} />
          <ExportButtons grid={grid} name={view === 'sheet' ? `${name}-photo-sheet` : name} />
        </div>
      </Header>
      {data.truncated && <p className="mb-2 text-xs text-amber-700">Showing the newest {data.items.length}; choose a train or a shorter period to see all.</p>}
      {view === 'sheet' ? <InspectionSheet data={data} onOpen={setOpen} /> : (
      <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
        <table className="min-w-full text-left text-xs text-slate-800">
          <thead className="bg-slate-50 text-slate-600">
            <tr>{['Sr', 'Time', 'Train No', 'Coach', 'B_A', 'Day / Round', 'Comments', 'Inspector', 'Status', 'Image / Video']
              .map((h) => <th key={h} className="whitespace-nowrap px-3 py-2 font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.items.map((r, i) => (
              <tr key={r.id}>
                <td className="px-3 py-2">{i + 1}</td>
                <td className="whitespace-nowrap px-3 py-2">{stamp(r.at)}</td>
                <td className="px-3 py-2">{r.train_no}</td>
                <td className="px-3 py-2">{r.coach_code}</td>
                <td className="px-3 py-2">{r.phase}</td>
                <td className="whitespace-nowrap px-3 py-2">D{r.day} / R{r.round}</td>
                <td className="max-w-xs px-3 py-2">{r.comments ?? ''}</td>
                <td className="px-3 py-2">{r.inspector}</td>
                <td className="px-3 py-2"><Badge tone={inspectionStatus(r).tone}>{inspectionStatus(r).label}</Badge></td>
                <td className="whitespace-nowrap px-3 py-2">
                  {r.photo_media_id && <ReportThumb id={r.photo_media_id} large="w-40" onOpen={() => setOpen(r)} />}
                  {r.location_name && <p className="mt-0.5 max-w-[14rem] whitespace-normal text-xs font-medium leading-snug text-slate-700">{r.location_name}</p>}
                  {r.latitude != null && <p className="mt-0.5 text-[11px] leading-tight text-slate-500">{coord(r.latitude)}, {coord(r.longitude)}</p>}
                  <MapLink lat={r.latitude} lng={r.longitude} />
                  {r.photo_media_id || r.video_media_id
                    ? <button type="button" className="btn-link text-xs" onClick={() => setOpen(r)}>View {r.video_media_id ? (r.photo_media_id ? 'photo + video' : 'video') : 'photo'}</button>
                    : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
      <Dialog open={!!open} title={open ? `Coach ${open.coach_code} · D${open.day} / R${open.round} · ${open.phase === 'B' ? 'Before' : 'After'} · ${stamp(open.at)}` : ''} onClose={() => setOpen(null)} wide>
        {open && (
          <div className="space-y-3">
            <p className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span>{open.train_no}</span>{open.inspector && <span>· {open.inspector}</span>}
              <Badge tone={inspectionStatus(open).tone}>{inspectionStatus(open).label}</Badge>
            </p>
            {open.photo_media_id && <MediaPreview id={open.photo_media_id} label="Inspection photo" band={legacyBand(open)} large />}
            {open.video_media_id && <MediaPreview id={open.video_media_id} kind="video" label="Inspection video" />}
            {open.latitude != null && (
              <p className="text-sm text-slate-700">
                Taken at {open.location_name ? `${open.location_name} (` : ''}{coord(open.latitude)}, {coord(open.longitude)}{open.location_name ? ')' : ''} · {stamp(open.at)}{' '}
                <a className="btn-link" target="_blank" rel="noreferrer" href={mapUrl(open.latitude, open.longitude)}>Open map</a>
              </p>
            )}
            {open.comments && <p className="text-sm text-slate-700">{open.comments}</p>}
          </div>
        )}
      </Dialog>
    </>
  );
}

// ---- full journey report: everything recorded on a journey, on one page ------------------------------------

function BookSection({ title, path, query, isEmpty, empty, children }) {
  const res = useResource(path, query, { fresh: true });
  return (
    <section>
      <h3 className="mb-2 border-b border-line pb-1 text-[15px] font-bold text-ink">{title}</h3>
      {res.cachedAt && <p className="mb-2 text-xs text-amber-700">Offline — as last loaded on this device.</p>}
      <DataState res={{ ...res, stale: false }} isEmpty={isEmpty} empty={empty}>{children}</DataState>
    </section>
  );
}

// `Sheet`: the feedback sheet of the Passenger / Railway feedback reports (Reports.jsx), with its answers pop-up.
function JourneyBook({ journey: j, Sheet }) {
  const q = journeyQuery(j);
  const name = (what) => `swachh-safar-${what}-${j.train}-${j.journey_date}`.replace(/[^\w.-]+/g, '-');
  return (
    <div className="space-y-7 border-t border-line px-3 py-4 sm:px-4">
      <BookSection title="Attendance" path="/reports/attendance-summary" query={q} isEmpty={(d) => !d.journeys.length} empty="No attendance on this journey.">
        {(d) => <GridTable grid={attendanceGrid(d, q)} />}
      </BookSection>
      <BookSection title="Coach inspections" path="/reports/inspection-list" query={q} isEmpty={(d) => !d.items.length} empty="No inspections on this journey.">
        {(d) => <InspectionList data={d} q={q} name={name('inspections')} />}
      </BookSection>
      <BookSection title="Passenger feedback" path="/reports/feedback-sheets" query={q} isEmpty={(d) => !d.length} empty="No completed passenger feedback on this journey.">
        {(d) => <Sheet data={d[0]} name={name('passenger-feedback')} />}
      </BookSection>
      <BookSection title="Railway feedback" path="/reports/railway-feedback-sheets" query={q} isEmpty={(d) => !d.length} empty="No railway feedback on this journey.">
        {(d) => <Sheet data={d[0]} name={name('railway-feedback')} railway />}
      </BookSection>
    </div>
  );
}

// The journeys of the filters, newest first, each opening to its full report. Only an open journey is loaded;
// a single one (picked in the Journey filter, or the only one) opens by itself.
function JourneyBooks({ data, Sheet }) {
  const only = data.journeys.length === 1 ? data.journeys[0].journey_id : null;
  const [picked, setPicked] = useState(undefined);
  const open = picked === undefined ? only : picked;
  return (
    <>
      <Header title={`FULL JOURNEY REPORT — ${data.journeys.length} journey(s)`} />
      <p className="mb-3 text-xs text-slate-500">Open a journey to see its attendance, inspections and feedback. Excel and PDF download all of it in one file. Figures are done | expected.</p>
      <ul className="space-y-3">
        {data.journeys.map((j) => {
          const isOpen = open === j.journey_id;
          return (
            <li key={j.journey_id} className="rounded-2xl ring-1 ring-slate-200" data-testid="journey-book">
              <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 sm:px-4">
                <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={isOpen} onClick={() => setPicked(isOpen ? null : j.journey_id)}>
                  <span className="block text-sm font-semibold text-ink"><span className="mr-1.5 inline-block w-3 text-brand-700" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>{j.train} ({j.train_name})</span>
                  <span className="mt-0.5 block pl-5 text-xs text-slate-600">{dMonY(j.journey_date)} to {dMonY(j.end_date)} · AC {j.ac} · Non-AC {j.nac} · Staff {j.staff}</span>
                  <span className="mt-1.5 flex flex-wrap gap-1.5 pl-5">
                    <Badge>Attendance {pair(j.attendance_done, j.attendance_expected)}</Badge>
                    <Badge>Inspections {pair(j.inspections_done, j.inspections_required)}</Badge>
                    <Badge>Passenger feedback {pair(j.feedback_done, j.feedback_target)}</Badge>
                  </span>
                </button>
                <CombinedExport journey={j} large />
              </div>
              {isOpen && <JourneyBook journey={j} Sheet={Sheet} />}
            </li>
          );
        })}
      </ul>
    </>
  );
}

// ---- the reports -----------------------------------------------------------------------------------------

const STATEMENTS = {
  'inspection-list': { path: '/reports/inspection-list', empty: 'No inspections for these filters.', isEmpty: (d) => !d.items.length, grid: inspectionGrid },
  'psi-statement': { path: '/reports/psi-statement', empty: 'No journeys for these filters.', isEmpty: (d) => !d.journeys.length, grid: psiGrid },
  'attendance-summary': { path: '/reports/attendance-summary', empty: 'No journeys for these filters.', isEmpty: (d) => !d.journeys.length, grid: attendanceGrid },
  'journey-report': { path: '/reports/journey-report', empty: 'No journeys for these filters.', isEmpty: (d) => !d.journeys.length, grid: journeyGrid },
  'journey-full': { path: '/reports/journey-report', empty: 'No journeys for these filters.', isEmpty: (d) => !d.journeys.length },
};
export const STATEMENT_TABS = Object.keys(STATEMENTS);

export function WorkStatement({ kind, q, onOpen, canOpen, Sheet }) {
  const trainId = q.train_id;
  const spec = STATEMENTS[kind];
  const query = { date_from: q.date_from, date_to: q.date_to, ...(q.division_id ? { division_id: q.division_id } : {}), ...(trainId ? { train_id: trainId } : {}),
    ...(q.journey_id ? { journey_id: q.journey_id } : {}) };
  const res = useResource(spec.path, query, { fresh: true });
  const name = (data) => `swachh-safar-${kind}-${data.train?.train_no ?? 'all-trains'}-${q.date_from}-to-${q.date_to}`;
  return (
    <>
      <DataState res={{ ...res, stale: false }} isEmpty={spec.isEmpty} empty={spec.empty}>
        {(data) => {
          if (kind === 'inspection-list') return <InspectionList data={data} q={q} name={name(data)} />;
          if (kind === 'journey-full') return <JourneyBooks key={JSON.stringify(query)} data={data} Sheet={Sheet} />;
          const grid = spec.grid(data, q, onOpen, canOpen);
          return (
            <>
              <Header title={grid.title}><ExportButtons grid={() => grid} name={name(data)} /></Header>
              {res.cachedAt && <p className="mb-2 text-xs text-amber-700">Offline — report as last loaded on this device.</p>}
              {grid.subtitle && <p className="mb-2 text-xs text-slate-500">{grid.subtitle}</p>}
              <GridTable grid={grid} />
            </>
          );
        }}
      </DataState>
    </>
  );
}

// Used by tests: the column positions a grid resolves to.
export const _place = place;
