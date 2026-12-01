// Live board of the journeys running today (GET /dashboard/active-journeys): headline figures, overall
// progress, the journeys that need attention, and a journey-wise table of staff, attendance,
// passenger feedback, inspections and PSI. Every bar names its figures in text, never colour alone.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useResource } from '../../app/session.jsx';
import { navigate } from '../../app/router.js';
import { DataState } from '../../components/ui.jsx';
import { ChevronLeftIcon, ChevronRightIcon } from '../../components/Icons.jsx';

const fmt = (n) => (n ?? 0).toLocaleString('en-IN');
const ratio = (done, of) => (of ? Math.min(100, (done / of) * 100) : null);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dm = (d) => {
  if (!d) return '—';
  const [, m, day] = String(d).slice(0, 10).split('-');
  return `${Number(day)} ${MONTHS[Number(m) - 1]}`;
};
const tone = (p) => (p == null ? 'slate' : p >= 80 ? 'green' : p >= 50 ? 'amber' : 'red');
const BAR = { green: 'bg-emerald-500', amber: 'bg-amber-500', red: 'bg-red-500', slate: 'bg-slate-300' };
const TEXT = { green: 'text-emerald-700', amber: 'text-amber-700', red: 'text-red-700', slate: 'text-slate-500' };

function Progress({ done, of, hint }) {
  const p = ratio(done, of);
  const t = tone(p);
  return (
    <div className="min-w-[7.5rem]">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="tabular-nums font-semibold text-ink">{fmt(done)}<span className="font-normal text-muted"> / {of == null ? '—' : fmt(of)}</span></span>
        <span className={`tabular-nums font-semibold ${TEXT[t]}`}>{p == null ? '—' : `${Math.round(p)}%`}</span>
      </div>
      <div className="mt-1 h-1.5 rounded-full bg-slate-100"><div className={`h-1.5 rounded-full ${BAR[t]}`} style={{ width: `${p ?? 0}%` }} /></div>
      {hint && <p className="mt-0.5 text-[10px] text-muted">{hint}</p>}
    </div>
  );
}

// A ring with its percentage in the middle and its figures under it.
function Ring({ label, done, of }) {
  const p = ratio(done, of);
  const t = tone(p);
  const r = 34;
  const c = 2 * Math.PI * r;
  const stroke = { green: '#10b981', amber: '#f59e0b', red: '#ef4444', slate: '#cbd5e1' }[t];
  return (
    <div className="flex flex-col items-center text-center">
      <svg viewBox="0 0 80 80" className="h-24 w-24" role="img" aria-label={`${label}: ${p == null ? 'no target' : `${Math.round(p)}%`}`}>
        <circle cx="40" cy="40" r={r} fill="none" stroke="#eef2f7" strokeWidth="8" />
        <circle cx="40" cy="40" r={r} fill="none" stroke={stroke} strokeWidth="8" strokeLinecap="round"
          strokeDasharray={`${((p ?? 0) / 100) * c} ${c}`} transform="rotate(-90 40 40)" />
        <text x="40" y="45" textAnchor="middle" className="fill-ink text-[15px] font-bold">{p == null ? '—' : `${Math.round(p)}%`}</text>
      </svg>
      <p className="mt-1 text-sm font-semibold text-ink">{label}</p>
      <p className="text-xs text-muted">{fmt(done)} of {of == null ? '—' : fmt(of)}</p>
    </div>
  );
}

function Kpi({ label, value, hint }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <p className="truncate text-xs font-medium text-muted">{label}</p>
      <p className="mt-0.5 text-xl font-bold tabular-nums text-ink">{value}</p>
      {hint && <p className="truncate text-[11px] text-muted">{hint}</p>}
    </div>
  );
}

const sum = (rows, k) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
const sumTarget = (rows) => (rows.some((r) => r.feedback_target != null) ? sum(rows, 'feedback_target') : null);
const avgPsi = (rows) => {
  const v = rows.map((r) => r.psi).filter((x) => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
// How far behind a journey is: the mean shortfall over the three targets it has.
const lag = (j) => {
  const parts = [ratio(j.attendance_done, j.attendance_expected), ratio(j.feedback_done, j.feedback_target), ratio(j.inspections_done, j.inspections_required)]
    .filter((x) => x != null);
  return parts.length ? 100 - parts.reduce((a, b) => a + b, 0) / parts.length : 0;
};

const PsiChip = ({ v }) => (
  <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${v == null ? 'bg-slate-100 text-slate-500' : v >= 80 ? 'bg-emerald-50 text-emerald-700' : v >= 60 ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>
    {v == null ? '—' : v.toFixed(1)}
  </span>
);

// The table is wider than a phone: a fade and an arrow on each edge that has hidden columns tell the user to
// swipe (or tap the arrow) to see the rest; they disappear once that edge is reached.
function BoardTable({ rows }) {
  const th = 'whitespace-nowrap px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted';
  const box = useRef(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = () => {
    const el = box.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setEdges({ left: el.scrollLeft > 4, right: el.scrollLeft < max - 4 });
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [rows.length]);
  const scrollBy = (dir) => {
    const el = box.current;
    if (el) el.scrollBy({ left: dir * Math.max(180, el.clientWidth * 0.7), behavior: 'smooth' });
  };
  const arrow = 'grid h-8 w-8 place-items-center rounded-full bg-brand-700 text-white shadow-[0_3px_10px_rgba(7,89,214,0.35)] active:scale-95';
  return (
    <>
    {edges.right && (
      <p className="mb-2 flex items-center justify-end gap-1 text-xs font-semibold text-brand-700">
        Swipe for coaches, staff, attendance, feedback, inspections &amp; PSI <ChevronRightIcon className="h-3.5 w-3.5" />
      </p>
    )}
    <div className="relative">
    <div ref={box} onScroll={measure} className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
      <table className="min-w-full text-sm">
        <thead className="bg-slate-50">
          <tr>
            <th className={th}>Train</th><th className={th}>Dates · Day</th><th className={th}>Coaches</th>
            <th className={th}>Staff</th><th className={th}>Attendance</th><th className={th}>Feedback</th><th className={th}>Inspections</th><th className={th}>PSI</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r.journey_id} className="cursor-pointer align-top hover:bg-brand-50/50"
              onClick={() => navigate(`/journeys/${r.journey_id}`)}>
              <td className="px-3 py-2.5">
                <p className="whitespace-nowrap font-bold text-brand-900">{r.train}</p>
                <p className="max-w-[14rem] truncate text-xs text-muted">{r.train_name}</p>
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                <p className="font-semibold text-ink">{dm(r.journey_date)} → {dm(r.end_date)}</p><p className="text-muted">Day {r.day} of {r.days}</p>
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                <p className="font-semibold text-ink">{r.coaches}</p><p className="text-muted">AC {r.ac} · NAC {r.nac}</p>
              </td>
              <td className="px-3 py-2.5 text-xs">
                <p className="font-semibold text-ink">{r.staff}</p>
                <p className="max-w-[9rem] truncate text-muted">{r.ehk ? `EHK ${r.ehk}` : 'No EHK'}</p>
                <p className="text-muted">{r.present_today} present today</p>
              </td>
              <td className="px-3 py-2.5"><Progress done={r.attendance_done} of={r.attendance_expected} /></td>
              <td className="px-3 py-2.5"><Progress done={r.feedback_done} of={r.feedback_target} hint={`${r.feedback_today} today`} /></td>
              <td className="px-3 py-2.5"><Progress done={r.inspections_done} of={r.inspections_required} /></td>
              <td className="px-3 py-2.5"><PsiChip v={r.psi} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {edges.left && (
      <div className="pointer-events-none absolute inset-y-0 left-0 w-10 rounded-l-xl bg-gradient-to-r from-white to-transparent">
        <button type="button" aria-label="Scroll table left" onClick={() => scrollBy(-1)}
          className={`pointer-events-auto absolute left-1.5 top-1 ${arrow}`}><ChevronLeftIcon className="h-4 w-4" /></button>
      </div>
    )}
    {edges.right && (
      <div className="pointer-events-none absolute inset-y-0 right-0 w-12 rounded-r-xl bg-gradient-to-l from-white via-white/80 to-transparent">
        <button type="button" aria-label="Scroll table right" onClick={() => scrollBy(1)}
          className={`pointer-events-auto absolute right-1.5 top-1 animate-pulse ${arrow}`}><ChevronRightIcon className="h-4 w-4" /></button>
      </div>
    )}
    </div>
    </>
  );
}

function Board({ data }) {
  const rows = data.journeys;
  const trainCount = useMemo(() => new Set(rows.map((r) => r.train)).size, [rows]);
  const t = {
    staff: sum(rows, 'staff'), present: sum(rows, 'present_today'),
    att: [sum(rows, 'attendance_done'), sum(rows, 'attendance_expected')],
    fb: [sum(rows, 'feedback_done'), sumTarget(rows)], fbToday: sum(rows, 'feedback_today'),
    insp: [sum(rows, 'inspections_done'), sum(rows, 'inspections_required')], psi: avgPsi(rows), coaches: sum(rows, 'coaches'),
  };
  const behind = [...rows].filter((j) => lag(j) > 20).sort((a, b) => lag(b) - lag(a)).slice(0, 5);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 divide-slate-100 rounded-2xl bg-white shadow-card ring-1 ring-slate-200/70 sm:grid-cols-4 lg:grid-cols-7 lg:divide-x">
        <Kpi label="Running journeys" value={fmt(rows.length)} hint={`${trainCount} trains`} />
        <Kpi label="Coaches covered" value={fmt(t.coaches)} />
        <Kpi label="Staff on duty" value={fmt(t.staff)} hint={`${fmt(t.present)} present today`} />
        <Kpi label="Attendance" value={`${fmt(t.att[0])}/${fmt(t.att[1])}`} hint="stages marked" />
        <Kpi label="Feedback" value={fmt(t.fb[0])} hint={`${fmt(t.fbToday)} today · target ${t.fb[1] == null ? '—' : fmt(t.fb[1])}`} />
        <Kpi label="Inspections" value={`${fmt(t.insp[0])}/${fmt(t.insp[1])}`} />
        <Kpi label="Average PSI" value={t.psi == null ? '—' : t.psi.toFixed(1)} hint="passenger satisfaction" />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section className="rounded-2xl bg-white p-4 shadow-card ring-1 ring-slate-200/70 lg:col-span-2">
          <h2 className="text-[15px] font-semibold text-ink">Overall progress of running journeys</h2>
          <p className="text-xs text-muted">Done against what is expected for the whole journeys</p>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Ring label="Attendance" done={t.att[0]} of={t.att[1]} />
            <Ring label="Feedback" done={t.fb[0]} of={t.fb[1]} />
            <Ring label="Inspections" done={t.insp[0]} of={t.insp[1]} />
          </div>
        </section>
        <section className="rounded-2xl bg-white p-4 shadow-card ring-1 ring-slate-200/70">
          <h2 className="text-[15px] font-semibold text-ink">Needs attention</h2>
          <p className="text-xs text-muted">Running journeys furthest behind their targets</p>
          {behind.length ? (
            <ul className="mt-2 divide-y divide-slate-100">
              {behind.map((j) => (
                <li key={j.journey_id}>
                  <button type="button" className="flex w-full items-center justify-between gap-2 py-2 text-left text-sm hover:text-brand-800"
                    onClick={() => navigate(`/journeys/${j.journey_id}`)}>
                    <span className="min-w-0"><span className="block truncate font-semibold">{j.train}</span>
                      <span className="block text-xs text-muted">{dm(j.journey_date)} · Day {j.day}/{j.days}</span></span>
                    <span className="shrink-0 rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">{Math.round(lag(j))}% behind</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="mt-3 text-sm text-emerald-700">Every running journey is on track.</p>}
        </section>
      </div>

      <section className="rounded-2xl bg-white p-4 shadow-card ring-1 ring-slate-200/70">
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold text-ink">Active journeys · journey-wise</h2>
            <p className="text-xs text-muted">As of today · tap a journey to open it</p>
          </div>
        </header>
        <BoardTable rows={rows} />
        {data.truncated && <p className="mt-2 text-xs text-amber-700">Showing the first {rows.length} running journeys; pick a division to see the rest.</p>}
      </section>
    </div>
  );
}

export default function LiveBoard({ divisionId, clientId }) {
  const query = useMemo(() => ({ ...(divisionId ? { division_id: divisionId } : {}), ...(clientId ? { client_id: clientId } : {}) }), [divisionId, clientId]);
  const res = useResource('/dashboard/active-journeys', query);
  return (
    <DataState res={res} isEmpty={(d) => !d.journeys.length} empty="No journeys are running today.">
      {(data) => <Board data={data} />}
    </DataState>
  );
}
