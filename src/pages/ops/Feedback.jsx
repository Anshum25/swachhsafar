import { useEffect, useRef, useState } from 'react';
import { DivisionPicker, useDivision } from '../../app/division.jsx';
import { useResource, useSession } from '../../app/session.jsx';
import { useNotify } from '../../app/Layout.jsx';
import { navigate } from '../../app/router.js';
import MediaPreview from '../../components/MediaPreview.jsx';
import PnrCheckNow from '../../components/PnrCheckNow.jsx';
import ReviewPanel from '../../components/ReviewPanel.jsx';
import { GpsCapture, VoiceRecorder, outcomeToast, savedLocally } from '../../components/Capture.jsx';
import {
  ActionMenu, Badge, ConfirmDialog, DataState, DetailList, Dialog, Empty, ErrorNote, Field, FilterBar, Loading, OfflineActionsNote, OnlineButton, PageHeader, Pager, Panel, AnswerInput, STATE_TONE, Segmented, Select, Stepper, SubmitBar, SyncBadge, SyncState, Table, Tabs, fmtDate, fmtDateTime, label,
} from '../../components/ui.jsx';
import {
  ArrowLeftIcon, CalendarIcon, CheckBoldIcon, ChevronRightIcon, LockSolidIcon, PhoneIcon, ScanIcon, SeatIcon, Spinner, ThumbUpSolidIcon, TicketIcon, TrainSolidIcon, UserIcon,
} from '../../components/Icons.jsx';
import { useNetworkStatus } from '../../hooks/useNetworkStatus.js';
import { useAction } from '../../hooks/useAction.js';
import { canAct } from '../../services/authorization.js';
import { ONLINE_ONLY } from '../../services/operations.js';
import { answerText, answersPayload, isAnswered, isRatingQuestion, withRemarks } from '../../utils/answers.js';
import { deviceTimestamp } from '../../utils/capture.js';
import { doneOf } from '../../utils/journeyCounts.js';
import { COACH_CLASSES, classLabel } from '../../utils/coaches.js';
import { directionName, legHead } from '../../utils/direction.js';
import { useSecurityGate } from '../../security/SecurityProvider.jsx';

const journeyDay = (j) => Math.max(1, Math.floor((Date.now() - new Date(`${j.journey_date}T00:00:00`)) / 86_400_000) + 1);
const PASSENGER_STATUS = ['completed', 'void'].map((s) => ({ value: s, label: label(s) }));

function useActiveJourneys(divisionId, enabled = true) {
  const { can } = useSession();
  return useResource(enabled ? '/journeys' : null, { state: 'active', mine: !can('journeys.read_all'), page_size: 100, division_id: divisionId });
}

// Question banks visible for a division: its own, its trains' own (Train Master) and the global defaults.
function useBanks(divisionId) {
  const own = useResource(divisionId ? '/feedback/question-banks' : null, { division_id: divisionId, trains: true });
  const defaults = useResource(divisionId ? '/feedback/question-banks' : null);
  return [...(own.data ?? []), ...(defaults.data ?? [])];
}

// Submitted answers with their question text (from the bank the record was answered on).
function RatingsView({ ratings, bank }) {
  if (!ratings?.length) return <p className="text-sm text-slate-500">No answers recorded.</p>;
  const question = (id) => bank?.questions.find((q) => q.id === id);
  return (
    <ul className="divide-y divide-slate-100 text-sm">
      {ratings.map((r, i) => (
        <li key={r.question_id} className="flex justify-between gap-3 py-1.5">
          {/* Numbered 1, 2, 3 as shown: a coach is asked only the questions of its class, so the bank's own numbers skip. */}
          <span>{question(r.question_id) ? `${i + 1}. ${question(r.question_id).text_en}` : 'Question not on this device'}</span>
          <span className="max-w-[55%] whitespace-pre-wrap break-words text-right font-semibold">{answerText(r, bank, question(r.question_id))}</span>
        </li>
      ))}
    </ul>
  );
}

// Reference wizard steps. PNR and OTP ("verification code") verification belong to step 1; ratings are
// step 2; comments, voice and submission step 3 (ratings and comments are submitted together).
const PASSENGER_STEPS = ['Personal Details', 'Passenger Feedback', 'Comments'];

const journeyDays = (j) => Math.max(1, j?.operational_days ?? j?.duration_days ?? 1);

const DAY_TONE = { complete: 'green', in_progress: 'brand', upcoming: 'slate', incomplete: 'amber', short: 'red', no_target: 'slate' };
const journeyLabel = (x) => `${x.train_no} · ${x.train_name} · ${fmtDate(x.journey_date)}${x.end_date && x.end_date !== x.journey_date ? ` – ${fmtDate(x.end_date)}` : ''}`;

// The journey's directions, each with its own train: "Out 12951 MMCT→NDLS · Return 12952 NDLS→MMCT".
export function LegsLine({ legs }) {
  if (!legs?.length) return null;
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted" data-testid="journey-legs">
      {legs.map((l) => (
        <span key={l.direction}>{l.direction === 1 ? 'Out' : 'Return'} <b className="text-ink">{l.train_no}</b> {l.origin_code ?? '?'}→{l.destination_code ?? '?'} · Day {l.first_day}{l.last_day !== l.first_day ? `–${l.last_day}` : ''}</span>
      ))}
    </p>
  );
}

// Train Master targets per journey day (GET /journeys/{id}/feedback-plan), shown inside the journey card:
// completed / target, direction, status. Only for a train that still has a daily target.
function DayTargets({ journey, plan }) {
  if (!plan?.targets_active || !plan?.days?.length) return null;
  const t = plan.totals;
  return (
    <div className="border-t border-line/70 px-4 py-3" aria-label="Feedback targets by journey day">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <p className="font-semibold text-ink">Target {plan.daily_target} a day</p>
        {t.required > 0 && <p className="text-muted">Completed <b className="text-ink">{t.submitted}</b> of {t.required} · {t.completion ?? 0}%</p>}
      </div>
      {/* A strip that scrolls sideways on a phone (today is scrolled into view) and fills the width when it fits. */}
      <div className="relative -mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]" ref={(el) => {
        const today = el?.querySelector('[data-today]');
        if (today && el.scrollWidth > el.clientWidth) el.scrollLeft = today.offsetLeft - (el.clientWidth - today.clientWidth) / 2;
      }}>
        {plan.days.map((d) => (
          <div key={d.journey_day} data-today={d.is_today ? '' : undefined}
            className={`flex min-w-[6.5rem] flex-1 shrink-0 snap-start flex-col items-center rounded-xl px-2 py-2 text-center ring-1 ${d.is_today ? 'bg-feedback/5 ring-feedback/50' : 'bg-white ring-line'}`}>
            <p className="text-[12px] font-semibold text-ink">Day {d.journey_day}</p>
            <p className="whitespace-nowrap text-[10px] text-muted">{fmtDate(d.day_date)}</p>
            <p className="text-[10px] font-medium text-muted">{d.direction == null ? 'Layover' : directionName(journey, d.direction)}</p>
            <p className="my-1 text-[15px] font-bold tabular-nums text-ink">{d.required ? `${d.submitted}/${d.required}` : d.submitted}</p>
            {d.required > 0 && <span className="whitespace-nowrap"><Badge tone={DAY_TONE[d.status]}>{label(d.status)}</Badge></span>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function usePlan(journeyId) {
  return useResource(journeyId ? `/journeys/${journeyId}/feedback-plan` : null);
}

// ---- the journey the Passenger and Railway official tabs work on -------------------------------------------

const UP = 1;
const DOWN = 2;

// The journey shown on the Feedback tabs: the one in the route, else the one picked, else the first active one.
function useFeedbackJourney(journeyId, divisionId, picked) {
  const journeys = useActiveJourneys(divisionId, !journeyId);
  const list = journeys.data?.items ?? [];
  const id = journeyId || (list.some((x) => x.id === picked) ? picked : '') || list[0]?.id || '';
  const fromList = list.find((x) => x.id === id);
  const one = useResource(id && !fromList ? `/journeys/${id}` : null);
  const summary = useResource(id ? `/journeys/${id}/summary` : null);
  const plan = usePlan(id).data;
  return { journeys, list, id, journey: fromList ?? one.data, one, summary: summary.data, reloadSummary: summary.reload, plan };
}

// Loading / empty / error states before a journey is known; null once it is.
function journeyGate(ctx, journeyId) {
  const { journeys, id, journey, one } = ctx;
  if (journeys.loading && !journeys.data && !journeyId) return <Loading />;
  if (!id) return journeys.error ? <ErrorNote error={journeys.error} onRetry={journeys.reload} /> : <Empty title="No active journeys are assigned to you." />;
  if (!journey) return one.error ? <ErrorNote error={one.error} onRetry={one.reload} /> : <Loading />;
  return null;
}

// What both tabs need to know about the journey's days: its directions (UP = the outbound train, DOWN = the
// return train; whether each is called Up or Down is Train Master's choice, utils/direction.js), the direction
// each day runs, today's journey day, and the day a new feedback in a direction goes on.
function journeyView(journey, plan) {
  const legs = plan?.legs ?? journey.legs ?? [];
  const days = journeyDays(journey);
  const today = Math.min(days, journeyDay(journey));
  const dirs = [...new Set(legs.map((l) => l.direction).filter((d) => d === UP || d === DOWN))].sort();
  if (!dirs.length) dirs.push(UP);
  // 1 up, 2 down, 3 both (the train turns round that day), null a layover.
  const dirOf = (day) => {
    const p = plan?.days?.find((d) => d.journey_day === day);
    if (p) return p.direction;
    if (!legs.length) return UP;
    const on = legs.filter((l) => day >= l.first_day && day <= l.last_day).map((l) => l.direction);
    if (on.includes(UP) && on.includes(DOWN)) return 3;
    return on[0] ?? null;
  };
  const windowed = (d) => !plan || (d >= plan.feedback_from_day && d <= (plan.feedback_to_day ?? 30));
  // Today when the direction runs today, else its latest day already run; null when it has not started yet.
  const dayFor = (dir) => {
    for (let d = today; d >= 1; d -= 1) {
      const x = dirOf(d);
      if (windowed(d) && (x === dir || x === 3)) return d;
    }
    return null;
  };
  return { legs, days, today, dirs, dirOf, dayFor, leg: (dir) => legs.find((l) => l.direction === dir),
    name: (dir) => directionName(journey, dir), head: (dir) => legHead(journey, dir === DOWN) };
}

// A completed feedback whose PNR is not confirmed: saved while PNR fetching was off and waiting for the check
// (repnr_check 0), or checked too late to find the ticket (a PNR found wrong voids the feedback instead).
export const pnrUnchecked = (f) => f.status === 'completed' && (f.repnr_check === 0 || (f.repnr_check === 1 && f.pnr_status === 'invalid'));

// Records split by key and direction: done (its records in `taken`) and waiting (not completed, or its PNR not checked yet), with the
// waiting records themselves in `pending`, the completed ones first, so their slots can open them. In the order
// taken; a record on a day both trains run goes by its ticket's train when that was checked, else it fills Up
// first (up to `cap`), then Down. The reports' D1, D2, ... follow the same rule (backend feedback_plan.report_columns).
export function tally(items, dirOf, cap, keyOf, isDone) {
  const out = new Map();
  const when = (f) => Date.parse(f.device_timestamp) || 0;
  for (const f of [...items].sort((a, b) => a.journey_day - b.journey_day || when(a) - when(b))) {
    const k = keyOf(f);
    if (!out.has(k)) out.set(k, emptyTally());
    const t = out.get(k);
    let dir = f.direction === UP || f.direction === DOWN ? f.direction : dirOf(f.journey_day);
    if (dir === 3) dir = cap && t[UP].done + t[UP].waiting >= cap ? DOWN : UP;
    if (dir !== UP && dir !== DOWN) dir = UP;
    if (isDone(f)) {
      t[dir].done += 1;
      t[dir].taken.push(f);
    } else {
      t[dir].waiting += 1;
      t[dir].pending.push(f);
    }
  }
  for (const t of out.values()) for (const d of [UP, DOWN]) t[d].pending.sort((a, b) => pnrUnchecked(b) - pnrUnchecked(a));
  return out;
}
const emptyTally = () => ({ [UP]: { done: 0, waiting: 0, taken: [], pending: [] }, [DOWN]: { done: 0, waiting: 0, taken: [], pending: [] } });

const SLOT_STYLE = {
  done: 'bg-gradient-to-br from-emerald-400 to-success text-white shadow-[0_3px_8px_rgba(16,185,129,0.3)]',
  open: 'bg-gradient-to-br from-[#ff6b9d] to-feedback text-white shadow-[0_3px_8px_rgba(243,67,131,0.3)]',
  unchecked: 'bg-gradient-to-br from-yellow-300 to-amber-400 text-white shadow-[0_3px_8px_rgba(245,158,11,0.3)]',
  waiting: 'bg-amber-50 text-amber-600 ring-1 ring-amber-300',
  locked: 'bg-slate-100 text-slate-400 ring-1 ring-line',
};
const SLOT_TEXT = { done: 'completed', open: 'open', unchecked: 'saved, PNR not confirmed', waiting: 'waiting for verification', locked: 'not open yet' };

// One feedback: a pink thumb to take it, green tick when done, yellow tick while its PNR waits for the check, a
// lock until it opens. (A passenger feedback is kept only once submitted: there are no drafts to show.)
// `opens`: a done one can be tapped too, to see its record.
function Slot({ state, onClick, aria, big = false, opens = false }) {
  const icon = big ? 'h-6 w-6' : 'h-4 w-4';
  return (
    <button type="button" onClick={onClick} disabled={!['open', 'waiting', 'unchecked'].includes(state) && !(opens && state === 'done')} aria-label={aria} title={aria}
      className={`grid shrink-0 place-items-center rounded-full transition duration-150 enabled:hover:scale-105 enabled:active:scale-90 ${big ? 'h-14 w-14' : 'h-8 w-8'} ${SLOT_STYLE[state]}`}>
      {state === 'done' || state === 'unchecked' ? <CheckBoldIcon className={icon} /> : state === 'locked' ? <LockSolidIcon className={icon} /> : <ThumbUpSolidIcon className={icon} />}
    </button>
  );
}

// Slot states for one direction: done first, then PNR not checked, then any other not yet done (railway), then open (or locked when it cannot be taken now).
export function slotStates(t, perDir, canOpen) {
  const n = perDir > 0 ? Math.max(perDir, t.done + t.waiting) : t.done + t.waiting + 1;
  return Array.from({ length: n }, (_, i) => (i < t.done ? 'done'
    : i < t.done + t.waiting ? (pnrUnchecked(t.pending[i - t.done]) ? 'unchecked' : 'waiting') : canOpen ? 'open' : 'locked'));
}

function Stat({ name, value }) {
  return (
    <div className="min-w-[4.75rem] rounded-xl bg-white px-3 py-1.5 text-center ring-1 ring-line">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{name}</p>
      <p className="text-[15px] font-bold tabular-nums text-ink">{value ?? '—'}</p>
    </div>
  );
}

// The journey card: train, dates, its Up and Down trains, the feedback counts, and what the tab adds below.
function JourneyCard({ ctx, journeyId, setPicked, children }) {
  const { journey, plan, summary, list, id } = ctx;
  const v = journeyView(journey, plan);
  return (
    <>
      {!journeyId && list.length > 1 && (
        <div className="mb-3">
          <Field label="Journey"><Select value={id} onChange={setPicked}
            options={list.map((x) => ({ value: x.id, label: journeyLabel(x) }))} /></Field>
        </div>
      )}
      <section className="card mb-3 overflow-hidden p-0" aria-label="Journey details">
        <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-700 ring-1 ring-brand-100">
              <TrainSolidIcon className="h-6 w-6" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="break-words text-[15px] font-bold leading-snug text-brand-900">
                {journey.train_name} <span className="whitespace-nowrap text-brand-700">· {journey.train_no}</span>
              </p>
              <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
                <CalendarIcon className="h-3.5 w-3.5 shrink-0" />
                <span className="whitespace-nowrap">{fmtDate(journey.journey_date)}</span>
                {journey.end_date && journey.end_date !== journey.journey_date && <span className="whitespace-nowrap">– {fmtDate(journey.end_date)}</span>}
                <span aria-hidden="true">·</span>
                <span className="whitespace-nowrap">{v.days} journey day{v.days === 1 ? '' : 's'}</span>
              </p>
            </div>
          </div>
          {summary && (
            <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
              <Stat name="Passenger" value={doneOf(summary, 'passenger_feedback_done', 'passenger_feedback_required', 'passenger_feedback_completed')} />
              <Stat name="Railway" value={doneOf(summary, 'railway_feedback_done', 'railway_feedback_required', 'railway_feedback')} />
            </div>
          )}
        </div>
        {v.legs.length > 0 && (
          <div className="grid gap-2 border-t border-line/70 bg-brand-50/40 px-4 py-3 sm:grid-cols-2" data-testid="journey-legs">
            {v.legs.map((l) => (
              <div key={l.direction} className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-xl bg-white px-3 py-2 ring-1 ring-line">
                <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${v.name(l.direction) === 'Up' ? 'bg-brand-50 text-brand-700' : 'bg-feedback/10 text-feedback'}`}>
                  {v.name(l.direction) ?? '—'}
                </span>
                <p className="min-w-0 flex-1 text-[13px] text-ink">
                  <b>{l.train_no}</b> <span className="whitespace-nowrap text-muted">{l.origin_code ?? '?'} → {l.destination_code ?? '?'}</span>
                </p>
                <span className="shrink-0 text-[11px] font-medium text-muted">Day {l.first_day}{l.last_day !== l.first_day ? `–${l.last_day}` : ''}</span>
              </div>
            ))}
          </div>
        )}
        {children}
      </section>
    </>
  );
}

// A coach, laid out like the Inspection grid: the coach code in the middle, its class and count on the right,
// then one column per direction side by side on one line -- the outbound train and the return train, called Down
// and Up (or Up and Down) as Train Master says -- each with one icon per feedback Train Master asks for, so 5
// feedbacks are 5 up + 5 down = 10 icons.

function CoachCard({ coach, view, t, perDir, closed, onOpen, onRecord }) {
  const complete = perDir > 0 && view.dirs.every((d) => t[d].done >= perDir);
  const done = view.dirs.reduce((s, d) => s + (perDir ? Math.min(t[d].done, perDir) : t[d].done), 0);
  return (
    <section className={`card px-3 pb-3 pt-2.5 ${complete ? 'ring-1 ring-success/40' : ''}`} aria-label={`Coach ${coach.code}`}>
      <div className="mb-2 flex items-center gap-2">
        <span className="min-w-0 flex-1" />
        <h3 className="shrink-0 text-[17px] font-extrabold text-brand-900">{coach.code}</h3>
        <span className="flex min-w-0 flex-1 justify-end">
          {complete ? (
            <span className="flex items-center gap-1 text-xs font-semibold text-success" role="img" aria-label={`Coach ${coach.code}: all feedback completed`}>
              <span className="grid h-5 w-5 place-items-center rounded-full bg-success text-white"><CheckBoldIcon className="h-3 w-3" /></span>Done
            </span>
          ) : (
            <span className="truncate rounded-full bg-canvas px-2 py-0.5 text-[11px] font-semibold text-muted">
              {coach.classification ? `${classLabel(coach.classification)}` : ''}{perDir > 0 && <>{coach.classification ? ' · ' : ''}<span className="tabular-nums">{done}/{perDir * view.dirs.length}</span></>}
            </span>
          )}
        </span>
      </div>
      <div className="grid divide-x divide-line/70" style={{ gridTemplateColumns: `repeat(${view.dirs.length}, minmax(0, 1fr))` }}>
        {view.dirs.map((d) => {
          const can = !closed && view.dayFor(d) != null;
          const head = view.head(d);
          return (
            <div key={d} className="flex min-w-0 flex-col items-center px-1.5">
              <p className="text-center text-[12.5px] font-semibold leading-tight">
                <span className={head.tone}>{head.arrow} {head.name}</span>
                {view.leg(d) && <span className="block text-[11px] font-medium text-muted">{view.leg(d).train_no}</span>}
              </p>
              <div className="mt-2 flex flex-wrap justify-center gap-1.5">
                {slotStates(t[d], perDir, can).map((s, i) => {
                  // A waiting or unchecked slot is one record (done slots come first): it opens that record.
                  const rec = s === 'waiting' || s === 'unchecked' ? t[d].pending[i - t[d].done] : null;
                  return (
                    <Slot key={i} state={s} onClick={() => (rec ? onRecord(rec) : onOpen(d))}
                      aria={`Coach ${coach.code} ${head.name} feedback ${i + 1}, ${SLOT_TEXT[s]}${rec ? `: ${rec.passenger_name}, ${s === 'waiting' ? 'open to continue or discard' : 'open to see it'}` : ''}`} />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// What the coach icons mean, as on the Inspection screen.
const SLOT_LEGEND = [['open', 'Take feedback'], ['done', 'Completed'], ['unchecked', 'PNR not confirmed'], ['locked', 'Not open yet']];
const FEEDBACK_CLASSES = [{ value: '', label: 'All coaches' }, ...COACH_CLASSES];

function SlotLegend() {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-[11.5px] font-medium text-muted">
      {SLOT_LEGEND.map(([k, t]) => (
        <span key={k} className="inline-flex items-center gap-1.5">
          <span className={`grid h-4.5 w-4.5 place-items-center rounded-full ${SLOT_STYLE[k]}`}>
            {k === 'done' || k === 'unchecked' ? <CheckBoldIcon className="h-2.5 w-2.5" /> : k === 'locked' ? <LockSolidIcon className="h-2.5 w-2.5" /> : <ThumbUpSolidIcon className="h-2.5 w-2.5" />}
          </span>{t}
        </span>
      ))}
    </div>
  );
}

// Passenger tab: the journey card, then a card per coach with a feedback icon per Up and Down feedback. An open
// icon opens the passenger form for that coach on today's journey day (or the latest day that direction ran).
function FeedbackOverview({ journeyId, divisionId, picked, setPicked }) {
  const ctx = useFeedbackJourney(journeyId, divisionId, picked);
  const res = useResource(ctx.id ? '/feedback/passenger' : null, { journey_id: ctx.id, page_size: 200 });
  const [cls, setCls] = useState('');
  const { canIn } = useSession();
  const gate = journeyGate(ctx, journeyId);
  if (gate) return gate;

  const { journey, plan } = ctx;
  const view = journeyView(journey, plan);
  const perDir = plan?.round_target || plan?.coach_daily_target || 0;
  const disabled = plan ? !plan.feedback_enabled : journey.feedback_enabled === false;
  // Only submitted feedback counts and is shown: one left part way is voided (services/feedback.py
  // _void_unfinished), so it never holds a slot.
  const items = (res.data?.items ?? []).filter((f) => f.status === 'completed');
  const byCoach = tally(items, view.dirOf, perDir, (f) => f.coach_code, (f) => f.status === 'completed' && !pnrUnchecked(f));
  const open = (coach, dir) => {
    const day = view.dayFor(dir);
    if (!disabled && day) navigate(`/feedback/new/${journey.id}/${encodeURIComponent(coach)}/${day}`);
  };
  const required = perDir * view.dirs.length * journey.coaches.length;
  const completed = journey.coaches.reduce((s, c) => {
    const t = byCoach.get(c.code) ?? emptyTally();
    return s + view.dirs.reduce((x, d) => x + Math.min(t[d].done, perDir), 0);
  }, 0);
  const unchecked = items.filter(pnrUnchecked);
  const classes = [...new Set(journey.coaches.map((c) => c.classification))];
  const shown = cls ? journey.coaches.filter((c) => c.classification === cls) : journey.coaches;

  return (
    <>
      <JourneyCard ctx={ctx} journeyId={journeyId} setPicked={setPicked}>
        {perDir > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line/70 px-4 py-2.5 text-[13px]" data-testid="feedback-target">
            <p className="text-ink">
              Feedback per coach: {view.dirs.map((d) => <span key={d}><b>{perDir}</b> {view.name(d).toLowerCase()}</span>).reduce((a, b) => [a, ' + ', b])}
              {view.dirs.length > 1 && <> = <b>{perDir * view.dirs.length}</b></>}
            </p>
            {required > 0 && completed >= required ? (
              <p className="flex items-center gap-1.5 font-semibold text-success" role="status">
                <span className="grid h-5 w-5 place-items-center rounded-full bg-success text-white"><CheckBoldIcon className="h-3 w-3" /></span>
                All feedback completed
              </p>
            ) : <p className="text-xs text-muted">Completed <b className="text-ink">{completed}</b> of {required}</p>}
          </div>
        )}
        <DayTargets journey={journey} plan={plan} />
      </JourneyCard>
      {disabled && <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200" role="status">Passenger feedback is turned off for this train in Train Master.</p>}
      <div className="card mb-3 space-y-3 py-3">
        {classes.length > 1 && <Segmented label="Coach class" value={cls} onChange={setCls}
          options={FEEDBACK_CLASSES.filter((o) => !o.value || classes.includes(o.value))} />}
        <SlotLegend />
        {unchecked.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-950 ring-1 ring-amber-200" data-testid="pnr-unchecked">
            <p className="min-w-0 flex-1">
              <b className="font-semibold">{unchecked.length} PNR{unchecked.length === 1 ? '' : 's'} not confirmed.</b>{' '}
              <span className="text-amber-900/80">A valid one turns green; an invalid one frees its place for another passenger.</span>
            </p>
            {(canIn('feedback.collect', journey.division_id) || canIn('feedback.review', journey.division_id)) && <PnrCheckNow journeyId={journey.id} onDone={() => { res.reload(); ctx.reloadSummary(); }} />}
          </div>
        )}
      </div>
      {shown.length === 0 && <Empty title="No coaches of this class." />}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-2">
        {shown.map((c) => (
          <CoachCard key={c.code} coach={c} view={view} t={byCoach.get(c.code) ?? emptyTally()} perDir={perDir}
            closed={disabled} onOpen={(d) => open(c.code, d)} onRecord={(f) => navigate(`/feedback/passenger/${f.id}`)} />
        ))}
      </div>
    </>
  );
}

// A general (unreserved) coach has no PNR: its ticket number and seat number are asked, both required and
// neither checked. A reserved coach asks the PNR; its seat may be left empty (the berth is then taken from the ticket).
const DETAILS_RULES = {
  ticket_no: (v, general) => (!general ? null : !v.trim() ? 'Enter the passenger’s ticket number.' : v.trim().length > 20 ? 'Ticket number is at most 20 characters.' : null),
  seat_no: (v, general) => (general && !v.trim() ? 'Enter the passenger’s seat number.' : v.length > 10 ? 'Seat number is at most 10 characters.' : null),
  pnr: (v, general) => (!general && v && !/^\d{10}$/.test(v) ? 'PNR is 10 digits.' : null),
  mobile: (v) => (!/^[6-9]\d{9}$/.test(v) ? 'Enter a 10-digit Indian mobile number (starts with 6–9).' : null),
  passenger_name: (v) => (v.trim().length < 2 ? 'Enter the passenger’s name.' : null),
};
const EMPTY_DETAILS = { passenger_name: '', mobile: '', pnr: '', seat_no: '', ticket_no: '' };

// The mobile typed on step 1, so the resend dialog can show it in full (the server only ever returns it
// masked): kept for this tab (session storage, also updated by a resend) and in this device's own record.
const mobileKey = (id) => `swachh.feedback.mobile:${id}`;
const rememberMobile = (id, mobile) => { try { sessionStorage.setItem(mobileKey(id), mobile); } catch { /* storage unavailable */ } };
// Whether a full number fits a masked one (same first two and last two digits; both mask formats).
const fitsMask = (m, masked) => !!m && !!masked && m.slice(0, 2) === masked.slice(0, 2) && m.slice(-2) === masked.slice(-2);
async function knownMobile(id, masked, store) {
  let m = '';
  try { m = sessionStorage.getItem(mobileKey(id)) ?? ''; } catch { /* storage unavailable */ }
  if (!fitsMask(m, masked)) {
    try { m = (await store?.feedback?.passengerMobile(id)) ?? ''; } catch { m = ''; }
  }
  return fitsMask(m, masked) ? m : ''; // only while it is still the record's number
}

// Step 1 (reference: Feedback (H1) · Personal Details) for a coach and day (and Train Master round) picked on
// the overview. What is typed is kept for this coach/day while the user goes back and forth (session storage,
// this tab only).
//
// Online, the blue button first checks the PNR against the coach picked (train, date, stations, coach): a
// ticket for another coach is refused here, before anything is saved and before any OTP is sent. Then the
// details are saved, the PNR is confirmed on the record and the OTP is sent, and the questions open at once;
// the passenger's code is entered after the questions (PassengerFlow). Offline nothing is saved: a feedback
// is either verified or not started, so the collector is told the network is low and stays on this page.
function PassengerStart({ journeyId, coach, day, round }) {
  const { queue, ops, api } = useSession();
  const notify = useNotify();
  const online = useNetworkStatus();
  const journey = useResource(`/journeys/${journeyId}`);
  const draftKey = `swachh.feedback.draft:${journeyId}:${coach}:${day}${round ? `:r${round}` : ''}`;
  const [form, setForm] = useState(() => {
    try { return { ...EMPTY_DETAILS, ...JSON.parse(sessionStorage.getItem(draftKey) ?? '{}') }; } catch { return EMPTY_DETAILS; }
  });
  const [errors, setErrors] = useState({});
  const [gps, setGps] = useState(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState(null); // what the blue button is doing: 'pnr' | 'save' | 'otp'
  const [savedOffline, setSavedOffline] = useState(false);
  // Feedback is only ever verified or not started: offline, nothing is saved (no device draft) and the
  // collector stays here, with what was typed, until the network is back.
  const [lowNetwork, setLowNetwork] = useState(false);
  const gate = useSecurityGate('location');
  useEffect(() => {
    try { sessionStorage.setItem(draftKey, JSON.stringify(form)); } catch { /* storage unavailable */ }
  }, [draftKey, form]);
  const set = (k) => (e) => { const v = e.target.value; setForm((f) => ({ ...f, [k]: v })); setErrors((x) => ({ ...x, [k]: null })); };
  const j = journey.data;
  const known = j?.coaches.find((c) => c.code === coach);
  const plan = usePlan(journeyId).data;
  const dayPlan = plan?.days.find((d) => d.journey_day === day);
  const coachDay = plan?.coaches.find((c) => c.code === coach)?.days.find((d) => d.journey_day === day);
  const coachRound = round ? plan?.round_coaches?.find((c) => c.code === coach)?.rounds.find((r) => r.round_no === round) : null;
  const general = known?.classification === 'GEN';

  async function submit(e) {
    e.preventDefault();
    const found = Object.fromEntries(Object.entries(DETAILS_RULES).map(([k, rule]) => [k, rule(form[k] ?? '', general)]).filter(([, v]) => v));
    setErrors(found);
    if (Object.keys(found).length || busy) return;
    if (!online) { setLowNetwork(true); return; }
    setBusy(true);
    try {
      const pnr = general ? null : form.pnr || null;
      // 1. The PNR must be for this coach (and train, date and route) before anything is saved or sent.
      if (pnr && online) {
        setStage('pnr');
        let check;
        try {
          check = await ops.passengerFeedback.checkPnr({ journeyId, coachCode: coach, journeyDay: day, pnr });
        } catch (err) {
          if (err?.code === 'offline_action') { setLowNetwork(true); return; }
          setErrors({ pnr: err?.message ?? 'The PNR could not be checked. Try again.' });
          return;
        }
        if (check && !check.ok) {
          setErrors({ pnr: check.reason ?? 'PNR does not match this coach.' });
          return;
        }
      }
      // 2. Save the details (queued: saved on the device when offline).
      setStage('save');
      const id = crypto.randomUUID();
      const outcome = await queue.submit({
        type: 'feedback.passenger.start',
        payload: {
          id, journey_id: journeyId, coach_code: coach, journey_day: day, ...(round ? { round_no: round } : {}),
          passenger_name: form.passenger_name.trim(), mobile: form.mobile,
          pnr, seat_no: form.seat_no.trim() || null, ...(general ? { ticket_no: form.ticket_no.trim() } : {}), device_timestamp: deviceTimestamp(), ...gps,
        },
      });
      if (outcome.status !== 'synced') outcomeToast(notify, outcome, 'Passenger details');
      if (!savedLocally(outcome)) return;
      rememberMobile(id, form.mobile);
      try { sessionStorage.removeItem(draftKey); } catch { /* storage unavailable */ }
      if (outcome.status !== 'synced') { setForm(EMPTY_DETAILS); setSavedOffline(true); return; }
      // 3. Confirm the PNR on the record (the provider's answer is already stored) and send the OTP. The
      // questions open next; the record page offers these steps again if one of them could not be done now.
      setStage('otp');
      try {
        let fb = await api.get(`/feedback/passenger/${id}`);
        if (fb.status === 'draft' && fb.pnr_status === 'pending') fb = await ops.passengerFeedback.verifyPnr(id);
        if (fb.status === 'draft' && fb.otp_status === 'not_sent') {
          const sent = await ops.passengerFeedback.sendOtp(id);
          notify('info', sent.sms_disabled ? 'SMS is switched off: fill in the feedback, then type any 4–8 digit code.' : sent.otp_status === 'sent' ? `OTP sent to ${sent.mobile_masked}. Fill in the feedback, then enter the code.` : 'No OTP is needed for this feedback.');
        } else if (fb.status === 'void') {
          notify('error', fb.void_reason ?? 'This feedback cannot be counted.');
        }
      } catch (err) {
        notify('warning', err?.message ?? 'Verification could not be completed. Continue on the next screen.');
      }
      navigate(`/feedback/passenger/${id}`);
    } finally {
      setBusy(false);
      setStage(null);
    }
  }

  return (
    <>
      <PageHeader back={`#/feedback/journey/${journeyId}`} title={`Feedback (${coach})`} />
      <div className="card mx-auto max-w-xl px-4 pb-5 pt-4">
        <Stepper steps={PASSENGER_STEPS} current={0} />
        {journey.error && !j && <ErrorNote error={journey.error} onRetry={journey.reload} />}
        {j && (
          <p className="-mt-1 mb-4 rounded-xl bg-canvas px-3 py-2 text-center text-xs font-medium text-muted">
            {j.train_no} · {j.train_name} · Coach <b className="text-ink">{coach}</b>{known ? ` (${classLabel(known.classification)})` : ''} · {round ? <>Round <b className="text-ink">{round}</b></> : <>Day <b className="text-ink">{day}</b></>}
          </p>
        )}
        {coachRound && (
          <p className="-mt-2 mb-4 text-center text-xs text-muted" data-testid="round-target">
            Coach {coach}, round {round}: <b className="text-ink">{coachRound.submitted}</b> of {coachRound.required} completed
          </p>
        )}
        {!round && dayPlan && dayPlan.required > 0 && (
          <p className="-mt-2 mb-4 text-center text-xs text-muted" data-testid="day-target">
            Day {day} ({dayPlan.direction == null ? 'layover' : directionName(j, dayPlan.direction).toLowerCase()}): <b className="text-ink">{dayPlan.submitted}</b> of {dayPlan.required} completed, {dayPlan.pending} to go
            {coachDay?.required ? ` · coach ${coach}: ${coachDay.submitted} of ${coachDay.required}` : ''}
          </p>
        )}
        {j && !known && <ErrorNote error={{ message: `Coach ${coach} is not on this journey.` }} />}
        {savedOffline && (
          <p className="mb-4 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200" role="status">
            Details saved on this device. Verification starts once they reach the server: continue from the Feedback overview.
          </p>
        )}
        <form onSubmit={submit} noValidate className="space-y-4">
          {general && (
            <Field icon={TicketIcon} label="Ticket No." hint="General coach: the passenger’s ticket number. No PNR is asked." error={errors.ticket_no}>
              <input className="input tracking-wide" maxLength={20} autoComplete="off" required value={form.ticket_no} onChange={set('ticket_no')} />
            </Field>
          )}
          <Field icon={SeatIcon} label="Seat No." hint={general ? 'Required in a general coach.' : 'Optional: taken from the ticket when left empty.'} error={errors.seat_no}>
            <input className="input" maxLength={10} required={general} value={form.seat_no} onChange={set('seat_no')} />
          </Field>
          {!general && (
            <Field icon={TicketIcon} label="PNR" hint={`10 digits. Checked against the ticket before the code is sent: it must be for coach ${coach} of this train.`} error={errors.pnr}><input className="input tracking-wide" inputMode="numeric" maxLength={10} value={form.pnr} onChange={set('pnr')} /></Field>
          )}
          <Field icon={PhoneIcon} label="Mobile" hint="Verification code is sent here" error={errors.mobile}><input className="input tracking-wide" type="tel" inputMode="numeric" autoComplete="off" maxLength={10} required value={form.mobile} onChange={set('mobile')} /></Field>
          <Field icon={UserIcon} label="Name" error={errors.passenger_name}><input className="input" autoComplete="off" required value={form.passenger_name} onChange={set('passenger_name')} /></Field>
          <GpsCapture value={gps} onChange={setGps} />
          {gate.notice}
          <button type="submit" className="btn-primary w-full" disabled={busy || !gps || (j && !known) || !gate.allowed}>
            {busy ? <Spinner /> : <ScanIcon className="h-5 w-5" />} Save &amp; Generate Verification Code
          </button>
          {busy && stage && (
            <p className="text-center text-xs text-muted" role="status">
              {stage === 'pnr' ? `Checking the PNR for coach ${coach}…` : stage === 'save' ? 'Saving the details…' : 'Sending the verification code…'}
            </p>
          )}
          {!gps && <p className="text-center text-xs text-muted">Waiting for the location fix… (taken automatically)</p>}
        </form>
      </div>
      <Dialog open={lowNetwork} title="Low network issue" onClose={() => setLowNetwork(false)}>
        <p className="text-sm text-slate-700" data-testid="low-network">
          The network is too weak to start this feedback. Nothing has been saved. Stay on this page and try again once the network is back.
        </p>
        <button type="button" className="btn-primary mt-5 w-full" onClick={() => setLowNetwork(false)}>OK</button>
      </Dialog>
    </>
  );
}

const CHECK_TONE = { ok: 'green', moved: 'brand', unknown: 'slate', mismatch: 'red' };
const CHECK_TEXT = { ok: 'matches', moved: 'taken from ticket (older record)', unknown: 'not given by the PNR service', mismatch: 'does not match' };

// What the PNR service returned, as kept on the record (no passenger names are returned or stored).
function PnrDetails({ fb }) {
  const d = fb.pnr_details;
  const route = [d.boarding ?? d.from, d.upto ?? d.to].filter(Boolean).join(' → ');
  return (
    <Panel title="Ticket (PNR)">
      <DetailList items={[
        ['Train', d.train_number ? `${d.train_number}${d.train_name ? ` · ${d.train_name}` : ''}` : null],
        ['Journey date', d.journey_date ? fmtDate(d.journey_date) : null],
        ['Boarding → up to', route || null],
        ['Class', d.class],
        ['Chart', d.chart_status],
        ['Coach', fb.pnr_status === 'valid' ? <>{fb.coach_code} {fb.coach_source === 'pnr' && <Badge tone="brand">Identified from ticket</Badge>}{!fb.coach_verified && <Badge tone="amber">Not confirmed by ticket</Badge>}</> : (d.coach_ids?.join(', ') || null)],
        ['Berth', d.berth],
        ['Passengers', d.passengers?.length ? d.passengers.map((x) => `${x.serial}: ${x.status ?? '?'}${x.coach ? ` ${x.coach}` : ''}${x.berth ? `/${x.berth}` : ''}`).join(' · ') : null],
      ]} />
      {d.checks && Object.keys(d.checks).length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">{Object.entries(d.checks).map(([k, v]) => <Badge key={k} tone={CHECK_TONE[v]}>{label(k)}: {CHECK_TEXT[v] ?? v}</Badge>)}</div>
      )}
    </Panel>
  );
}

// Void a record: it is kept as void, not counted, and its coach slot opens for another passenger.
function VoidDialog({ open, onClose, onVoid, busy, title = 'Void passenger feedback', children }) {
  const [reason, setReason] = useState('');
  return (
    <ConfirmDialog open={open} title={title} confirmLabel="Void feedback"
      danger busy={busy} disabled={reason.trim().length < 3} onClose={onClose} onConfirm={() => onVoid(reason)}>
      <p>A voided record is kept but not counted in reports. This cannot be undone.</p>
      {children}
      <Field label="Reason" hint="3 to 200 characters"><textarea className="input h-20 py-3" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <OfflineActionsNote reason={ONLINE_ONLY.feedback} />
    </ConfirmDialog>
  );
}

// Resend OTP: the passenger's mobile is confirmed first, in one field pre-filled with the number entered on
// step 1 (empty when this device no longer has it). A corrected number replaces the record's and the new
// code goes to it; the server checks it like one given at the start.
function ConfirmMobileDialog({ masked, initial, busy, error, onClose, onConfirm }) {
  const online = useNetworkStatus();
  const [mobile, setMobile] = useState(initial);
  const [invalid, setInvalid] = useState(null);
  const valid = !DETAILS_RULES.mobile(mobile);
  const changed = valid && (initial ? mobile !== initial : !fitsMask(mobile, masked));
  const submit = (e) => {
    e.preventDefault();
    const bad = DETAILS_RULES.mobile(mobile);
    setInvalid(bad);
    if (!bad && !busy && online) onConfirm(mobile);
  };
  const hint = changed ? `The feedback's mobile changes from ${masked} to this number.`
    : initial ? 'Check the number with the passenger. Correct it if it is wrong.'
      : `On record: ${masked}. Type the passenger's mobile to confirm it; a different number replaces it.`;
  return (
    <Dialog open title="Confirm mobile number" onClose={onClose} onSubmit={submit} footer={(
      <div className="grid grid-cols-2 gap-3">
        <button type="button" className="btn-secondary h-12" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn-primary px-3" disabled={!!busy || !online}>
          {busy ? <Spinner /> : <ScanIcon className="h-5 w-5" />} Resend OTP
        </button>
      </div>
    )}>
      <div className="space-y-3">
        <p className="text-sm text-muted">A new verification code is sent by SMS to this number.</p>
        <Field icon={PhoneIcon} label="Mobile" hint={hint} error={invalid}>
          <input className="input tracking-wide" type="tel" inputMode="numeric" autoComplete="off" maxLength={10} required autoFocus
            value={mobile} onChange={(e) => { setMobile(e.target.value.replace(/\D/g, '')); setInvalid(null); }} data-testid="confirm-mobile" />
        </Field>
        <ErrorNote error={error} />
        <OfflineActionsNote reason={ONLINE_ONLY.pnr} />
      </div>
    </Dialog>
  );
}

// A passenger record. The PNR is checked first (normally already on step 1), then the OTP is sent and the
// questions open straight away: the passenger answers while the SMS arrives, and the code is entered with the
// comments and checked by the server when the feedback is submitted (POST .../complete with `otp`).
function PassengerFlow({ id }) {
  const { ops, me, store } = useSession();
  const notify = useNotify();
  const online = useNetworkStatus();
  const res = useResource(`/feedback/passenger/${id}`);
  const fb = res.data;
  // A PNR re-checked later (repnr_check 1) either voided the feedback or lets it carry on.
  const pnrOk = fb && (['valid', 'not_required'].includes(fb.pnr_status) || fb.repnr_check === 1);
  // "Agree without OTP" (division policy): the staff member may tick that the passenger agrees without the SMS
  // code and type any code instead (kept as temp_otp, not checked). Then the questions open even before a code
  // has gone out, so an SMS that cannot be sent does not hold the feedback up.
  const agreeAllowed = !!fb?.otp_agree_allowed;
  const otpPending = !!fb && fb.status === 'draft' && pnrOk && (fb.otp_status === 'sent' || (agreeAllowed && fb.otp_status === 'not_sent'));
  // Questions open once the PNR fits and the OTP is on its way (or verified, or not asked).
  const answering = !!fb && (fb.status === 'verified' || otpPending);
  const journey = useResource(fb ? `/journeys/${fb.journey_id}` : null);
  const questions = useResource(answering ? '/feedback/questions' : null, { journey_id: fb?.journey_id, coach_code: fb?.coach_code });
  const banks = useBanks(fb?.division_id);
  const [otp, setOtp] = useState('');
  const [otpInfo, setOtpInfo] = useState(null);
  const [agree, setAgree] = useState(false);
  const [ratings, setRatings] = useState({});
  const [remarks, setRemarks] = useState({}); // remarks on answers given Not attended (questions set to ask for them)
  const [comments, setComments] = useState('');
  const [voice, setVoice] = useState(null);
  const [voiceId, setVoiceId] = useState(null); // uploaded once, reused if the code has to be typed again
  const [voiding, setVoiding] = useState(false); // the ⋯ menu's Void dialog is open
  const [resendMobile, setResendMobile] = useState(null); // the resend dialog: null closed, else its pre-filled number
  const [stage, setStage] = useState('ratings'); // while answering: 'ratings' (step 2) or 'comments' (step 3)
  const { busy, error, run, clearError } = useAction();
  // A feedback is either submitted or not kept: leaving this screen before submitting (back, the bottom bar,
  // the phone's back button) voids the collector's unfinished record, so its slot opens again.
  const unfinished = useRef(false);
  unfinished.current = !!fb && fb.status !== 'completed' && fb.status !== 'void' && fb.sync_status !== 'pending' && canAct(me, 'feedback.passenger.collect', fb);
  useEffect(() => {
    const here = `#/feedback/passenger/${id}`;
    const onLeave = () => {
      if (window.location.hash === here || !unfinished.current) return;
      unfinished.current = false;
      ops.passengerFeedback.void(id, 'Not finished: left before the feedback was submitted')
        .then(() => notify('info', 'Feedback not submitted: nothing was saved.'))
        .catch(() => { /* offline: the server voids it when the next feedback is started */ });
    };
    window.addEventListener('hashchange', onLeave);
    return () => window.removeEventListener('hashchange', onLeave);
  }, [id, ops, notify]);

  if (res.loading && !fb) return <Loading />;
  if (!fb) return <ErrorNote error={res.error} onRetry={res.reload} />;
  const bank = banks.find((b) => b.id === fb.bank_id);
  const collector = canAct(me, 'feedback.passenger.collect', fb);
  const onServer = fb.sync_status !== 'pending';
  const step = async (name, fn, ok) => {
    const out = await run(name, fn, ok);
    if (out) res.reload();
    return out;
  };
  const sendOtp = async (mobile = null) => {
    const out = await step('send', () => ops.passengerFeedback.sendOtp(id, mobile));
    if (out) { setOtpInfo(out); notify('info', out.sms_disabled ? 'SMS is switched off: type any 4–8 digit code at the end.' : out.otp_status === 'sent' ? `OTP sent to ${out.mobile_masked}.` : 'No OTP is needed.'); }
    return out;
  };
  const openResend = async () => {
    clearError();
    setResendMobile(await knownMobile(id, fb.mobile_masked, store));
  };
  const closeResend = () => { clearError(); setResendMobile(null); };
  // From the confirm-mobile dialog: the code goes to the confirmed (or corrected) number.
  const resendOtp = async (mobile) => {
    if (!(await sendOtp(mobile))) return; // the error shows in the dialog, which stays open
    rememberMobile(id, mobile);
    setOtp('');
    setResendMobile(null);
  };
  const current = fb.status === 'completed' ? PASSENGER_STEPS.length : answering ? (stage === 'comments' ? 2 : 1) : 0;
  const missing = (questions.data ?? []).filter((q) => q.required && !isAnswered(ratings[q.id])).length;
  const otpSent = fb.otp_status === 'sent';
  // SMS switched off app-wide: no code was sent, so any 4–8 digits are accepted (kept as temp_otp), as with agree.
  const smsOff = otpSent && !!fb.sms_disabled;
  const anyCode = agree || smsOff;
  const otpReady = !otpPending || (anyCode ? /^\d{4,8}$/.test(otp) : otpSent && /^\d{6}$/.test(otp));
  const j = journey.data;

  return (
    <>
      <PageHeader back={`#/feedback/journey/${fb.journey_id}`} title={`Feedback (${fb.coach_code})`}
        barAction={canAct(me, 'feedback.passenger.void', fb) && onServer && fb.status !== 'void' && (
          <ActionMenu items={[{ label: 'Void feedback', danger: true, onClick: () => setVoiding('void'), disabled: !online, hint: online ? undefined : ONLINE_ONLY.feedback }]} />
        )} />
      <div className="mx-auto max-w-xl space-y-4">
        <div className="card px-4 pb-4 pt-4">
          {fb.status !== 'void' && <Stepper steps={PASSENGER_STEPS} current={current} />}
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-700"><UserIcon className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-bold text-ink">{fb.passenger_name}</p>
              <p className="truncate text-xs text-muted">{fb.coach_class === 'GEN' && fb.ticket_no ? `Ticket ${fb.ticket_no} · ` : ''}Seat {fb.seat_no ?? '—'}{fb.coach_class === 'GEN' ? '' : ` · PNR ${fb.pnr ?? '—'}`} · {fb.mobile_masked}</p>
            </div>
          </div>
          <p className="mt-3 rounded-xl bg-canvas px-3 py-2 text-xs font-medium text-muted">
            {fb.train_no ?? j?.train_no ? `${fb.train_no ?? j.train_no} · ` : ''}{j ? `${fmtDate(j.journey_date)} · ` : ''}Coach <b className="text-ink">{fb.coach_code}</b> ({classLabel(fb.coach_class)}) · {fb.round_no ? <>Round <b className="text-ink">{fb.round_no}</b> · </> : ''}Day <b className="text-ink">{fb.journey_day}</b>
            {fb.direction ? ` · ${directionName(j, fb.direction)}` : ''}
          </p>
          {!answering && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Badge tone={STATE_TONE[fb.status]}>{label(fb.status)}</Badge>
              <Badge>PNR: {label(fb.pnr_status)}</Badge>
              {fb.repnr_check === 0 && <Badge tone="amber">PNR re-check pending</Badge>}
              {fb.repnr_check === 1 && (
                <Badge tone={fb.pnr_status === 'invalid' ? 'red' : 'green'}>
                  PNR re-checked: {fb.pnr_status === 'invalid' ? `invalid${fb.pnr_details?.reason ? ` (${fb.pnr_details.reason})` : ''}` : label(fb.pnr_status)}
                </Badge>
              )}
              <SyncBadge status={fb.sync_status} error={fb.last_sync_error} />
            </div>
          )}
          {fb.void_reason && <p className="mt-2 text-sm text-red-700">Voided: {fb.void_reason}</p>}
        </div>
        {!(answering && stage === 'comments') && <ErrorNote error={error} />}
        {!onServer && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
            Saved on this device, waiting to sync. PNR and OTP verification start once the server has this record.
          </p>
        )}
        {onServer && fb.status !== 'completed' && fb.status !== 'void' && collector && !answering && <OfflineActionsNote reason={ONLINE_ONLY.pnr} />}
        {!collector && fb.status !== 'completed' && fb.status !== 'void' && (
          <p className="text-sm text-muted">Only the staff member who collected this feedback can verify and complete it.</p>
        )}
        {collector && onServer && fb.status === 'draft' && fb.pnr_status === 'pending' && (
          <Panel title="1 · Verify PNR">
            <p className="mb-3 text-sm text-muted">PNR {fb.pnr ?? '—'} is checked with the railway PNR service: its train, date and stations must fit this journey and its coach must be <b className="text-ink">{fb.coach_code}</b>. A ticket for another coach is not accepted here.</p>
            <OnlineButton className="btn-primary w-full" disabled={!!busy} onClick={() => step('pnr', () => ops.passengerFeedback.verifyPnr(id))}>{busy === 'pnr' && <Spinner />} Verify PNR</OnlineButton>
          </Panel>
        )}
        {collector && onServer && fb.status === 'draft' && pnrOk && fb.otp_status === 'not_sent' && !answering && (
          <Panel title="2 · Send verification code">
            <p className="mb-3 text-sm text-muted">A one-time code is sent by SMS to {fb.mobile_masked}. The questions open next; the passenger enters the code once the feedback is filled in.</p>
            <OnlineButton className="btn-primary w-full" disabled={!!busy} onClick={() => sendOtp()}>
              {busy === 'send' ? <Spinner /> : <ScanIcon className="h-5 w-5" />} Send OTP
            </OnlineButton>
          </Panel>
        )}
        {fb.status === 'draft' && ((fb.pnr_status === 'invalid' && fb.repnr_check !== 1) || fb.otp_status === 'locked') && (
          <ErrorNote error={{ message: fb.pnr_status === 'invalid' ? 'PNR is not valid for this journey. This feedback cannot be counted.' : 'Too many wrong OTP attempts. OTP verification is locked.' }} />
        )}
        {collector && answering && (questions.error ? <ErrorNote error={questions.error} onRetry={questions.reload} /> : questions.loading || !questions.data || !bank ? <Loading label="Loading questions…" /> : (
          <form className="space-y-4" onSubmit={(e) => {
            e.preventDefault();
            if (stage !== 'comments') { setStage('comments'); return; }
            // Completion is a server step: the voice file is uploaded (and acknowledged) first, then claimed. The
            // OTP goes with the answers; a wrong code keeps everything typed here so it can be entered again.
            step('complete', async () => {
              let vid = voiceId;
              if (voice && !vid) {
                vid = await ops.media.upload({ value: voice, kind: 'feedback_voice', divisionId: fb.division_id, journeyId: fb.journey_id });
                setVoiceId(vid);
              }
              return ops.passengerFeedback.complete(id, withRemarks(ratings, remarks, questions.data, bank), comments, vid, otpPending ? otp : null, otpPending && agree);
            }, 'Feedback completed.');
          }}>
            {stage !== 'comments' ? (
              <div className="animate-rise-in space-y-3">
                {otpPending && otpSent && (
                  <p className="rounded-xl bg-brand-50 px-3 py-2 text-xs text-brand-900 ring-1 ring-brand-100" role="status">
                    {smsOff ? 'SMS is switched off: no code is sent. Fill in the feedback; type any 4–8 digit code at the end.'
                      : `Verification code sent to ${fb.mobile_masked}. Fill in the feedback; the code is asked at the end.`}
                  </p>
                )}
                <h2 className="text-[15px] font-bold text-ink">Passenger Feedback{!bank.option_labels?.length && questions.data.some(isRatingQuestion) && <span className="font-medium text-muted"> · rate {bank.scale_min}–{bank.scale_max}</span>}</h2>
                {questions.data.map((q, i) => (
                  <div key={q.id} className="card py-3.5">
                    {q.text_hi && <p className="mb-1 text-[15px] text-ink">{i + 1}) {q.text_hi}</p>}
                    <p className="mb-3 text-[15px] text-ink">{i + 1}) {q.text_en}{q.required && <span className="text-red-600"> *</span>}</p>
                    <AnswerInput question={q} bank={bank} value={ratings[q.id]} label={`Answer for question ${i + 1}`}
                      onChange={(v) => setRatings((r) => ({ ...r, [q.id]: v }))}
                      remark={remarks[q.id]} onRemark={(t) => setRemarks((r) => ({ ...r, [q.id]: t }))} />
                  </div>
                ))}
                <button type="submit" className="btn-primary w-full" disabled={missing > 0}>
                  {missing ? `${missing} required question${missing > 1 ? 's' : ''} left` : 'Next: Comments'} {!missing && <ChevronRightIcon className="h-5 w-5" />}
                </button>
              </div>
            ) : (
              <div className="card animate-rise-in space-y-4">
                <h2 className="text-[15px] font-bold text-ink">Comments</h2>
                <Field label="Comments"><textarea className="input" rows={4} maxLength={2000} placeholder="What did the passenger say?" value={comments} onChange={(e) => setComments(e.target.value)} /></Field>
                <Field label="Voice comment"><VoiceRecorder value={voice} onChange={(v) => { setVoice(v); setVoiceId(null); }} /></Field>
                {otpPending && agreeAllowed && (
                  <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-950 ring-1 ring-amber-200">
                    <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-brand-700" checked={agree}
                      onChange={(e) => { setAgree(e.target.checked); setOtp(''); }} data-testid="agree-without-otp" />
                    <span>
                      <b className="font-semibold">Agree without OTP</b>
                      <span className="block text-xs text-amber-900/80">The passenger agrees without the SMS code. Type any 4–8 digit code: it is kept with the feedback as a temporary OTP and not checked.</span>
                    </span>
                  </label>
                )}
                {otpPending && (agree || otpSent) && (
                  <Field label={anyCode ? 'Temporary OTP' : 'Verification code (OTP)'} hint={agree ? 'Any 4–8 digits' : smsOff ? 'SMS is switched off: any 4–8 digits, kept with the feedback' : `The 6-digit code sent to ${fb.mobile_masked}`}>
                    <div className="flex gap-2">
                      <input className="input min-w-0 flex-1 text-center text-lg font-semibold tracking-[0.4em]" inputMode="numeric" autoComplete={anyCode ? 'off' : 'one-time-code'}
                        pattern={anyCode ? '[0-9]{4,8}' : '[0-9]{6}'} maxLength={anyCode ? 8 : 6} placeholder="••••••" aria-label={anyCode ? 'Temporary OTP' : 'OTP code'} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} />
                      {!anyCode && <OnlineButton className="btn-secondary h-12 px-3 text-sm" disabled={!!busy} onClick={openResend}>Resend</OnlineButton>}
                    </div>
                  </Field>
                )}
                {otpPending && !agree && !otpSent && (
                  <OnlineButton className="btn-secondary w-full" disabled={!!busy} onClick={() => sendOtp()}>
                    {busy === 'send' ? <Spinner /> : <ScanIcon className="h-5 w-5" />} Send OTP to {fb.mobile_masked}
                  </OnlineButton>
                )}
                {otpInfo && otpPending && !agree && otpSent && otpInfo.expires_at && <p className="-mt-2 text-xs text-muted">{otpInfo.sends_remaining} resends left · expires {fmtDateTime(otpInfo.expires_at)}</p>}
                {resendMobile === null && <ErrorNote error={error} />}
                <div className="grid grid-cols-2 gap-3">
                  <button type="button" className="btn-secondary h-12" onClick={() => setStage('ratings')}><ArrowLeftIcon /> Back</button>
                  <button type="submit" className="btn-primary px-3" disabled={!!busy || missing > 0 || !otpReady}>
                    {busy === 'complete' ? <Spinner /> : <CheckBoldIcon />} {otpPending && !agree ? 'Verify & Submit' : 'Submit feedback'}
                  </button>
                </div>
              </div>
            )}
          </form>
        ))}
        {fb.status === 'completed' && (
          <Panel title="Feedback completed">
            <p className="mb-3 flex items-center gap-2 text-sm text-muted"><span className="grid h-6 w-6 place-items-center rounded-full bg-success text-white"><CheckBoldIcon className="h-3.5 w-3.5" /></span>Submitted {fmtDateTime(fb.completed_at)} with {fb.ratings.length} answer(s).</p>
            <RatingsView ratings={fb.ratings} bank={bank} />
            {fb.comments && <p className="mt-3 whitespace-pre-wrap text-sm text-slate-700">{fb.comments}</p>}
            {fb.voice_media_id && <div className="mt-3"><MediaPreview id={fb.voice_media_id} kind="audio" label="Voice comment" /></div>}
          </Panel>
        )}
        {fb.status === 'completed' && fb.pnr_details?.found && (
          <details className="card group py-3">
            <summary className="cursor-pointer text-sm font-semibold text-ink">Ticket details (PNR {fb.pnr})</summary>
            <div className="mt-3"><PnrDetails fb={fb} /></div>
          </details>
        )}
      </div>
      {resendMobile !== null && (
        <ConfirmMobileDialog masked={fb.mobile_masked} initial={resendMobile} busy={busy === 'send'}
          error={error} onClose={closeResend} onConfirm={resendOtp} />
      )}
      {voiding && (
        <VoidDialog open busy={busy === 'void'} onClose={() => setVoiding(false)}
          onVoid={async (reason) => {
            if (!(await step('void', () => ops.passengerFeedback.void(id, reason), 'Feedback voided.'))) return;
            setVoiding(false);
          }} />
      )}
    </>
  );
}

// The Railway official tab's slots by direction: `perDir` on the up train, then as many on the down train,
// numbered through (2 each: F1 F2 up, F3 F4 down). A done one has its record.
export function railwaySlots(view, t, perDir) {
  let n = 0;
  return view.dirs.map((dir) => {
    const day = view.dayFor(dir);
    const slots = slotStates(t[dir], perDir, day != null).map((state, i) => ({ n: (n += 1), dir, day, state, record: t[dir].taken[i] }));
    return { dir, day, leg: view.leg(dir), slots };
  });
}

// Railway official tab: the journey card, then the railway feedbacks Train Master asks for in each direction
// (one when it gives no number). A slot opens once its train has run; tapping it opens the form for this
// journey only (no journey to pick). A done one opens its record, where it can be voided, which opens the slot again.
function RailwayOverview({ journeyId, divisionId, picked, setPicked }) {
  const ctx = useFeedbackJourney(journeyId, divisionId, picked);
  const res = useResource(ctx.id ? '/feedback/railway' : null, { journey_id: ctx.id, page_size: 200 });
  const [slot, setSlot] = useState(null);
  const [record, setRecord] = useState(null);
  const gate = journeyGate(ctx, journeyId);
  if (gate) return gate;

  const { journey, plan } = ctx;
  const view = journeyView(journey, plan);
  const kept = (res.data?.items ?? []).filter((f) => !['sync_rejected', 'rejected'].includes(railwayStatus(f).key));
  // Offline there is no plan: the number kept with the journey on this device is used.
  const target = plan ? plan.railway_target : journey.railway_feedback_target;
  const perDir = target || 1;
  const t = tally(kept, view.dirOf, perDir, () => 'all', () => true).get('all') ?? emptyTally();
  const groups = railwaySlots(view, t, perDir);
  const required = perDir * view.dirs.length;
  const completed = view.dirs.reduce((s, d) => s + Math.min(t[d].done, perDir), 0);

  return (
    <>
      <JourneyCard ctx={ctx} journeyId={journeyId} setPicked={setPicked} />
      <section className="card py-4" aria-label="Railway official feedback">
        <h2 className="text-center text-lg font-bold text-ink">Railway</h2>
        <p className="text-center text-xs text-muted" data-testid="railway-target">Completed <b className="text-ink">{completed}</b> of {required}</p>
        <div className="mt-3 grid gap-3" style={{ gridTemplateColumns: `repeat(${groups.length}, minmax(0, 1fr))` }}>
          {groups.map((g) => (
            <div key={g.dir} className="flex min-w-0 flex-col items-center gap-1.5">
              <div className="flex flex-wrap justify-center gap-x-4 gap-y-3">
                {g.slots.map((s) => (
                  <div key={s.n} className="flex flex-col items-center gap-1.5">
                    <p className="text-lg font-bold text-slate-600">F{s.n}</p>
                    <Slot big opens state={s.state} onClick={() => (s.record ? setRecord(s.record) : setSlot(s))}
                      aria={`Railway feedback F${s.n}, ${SLOT_TEXT[s.state]}${s.record ? ', open to see it' : ''}`} />
                  </div>
                ))}
              </div>
              <p className="text-center text-[11px] text-muted">
                {view.name(g.dir)}{g.leg ? ` · ${g.leg.train_no}` : ''}
                <span className="block">{g.slots.every((s) => s.state === 'done') ? 'Submitted · tap to see' : g.day == null ? 'Opens when the train runs' : `Day ${g.day}`}</span>
              </p>
            </div>
          ))}
        </div>
      </section>
      {slot && (
        <Dialog open wide title={`Railway feedback F${slot.n}`} onClose={() => setSlot(null)}>
          <RailwayForm journey={journey} day={slot.day} direction={slot.dir} onSaved={() => { setSlot(null); res.reload(); ctx.reloadSummary(); }} />
        </Dialog>
      )}
      {record && <RailwayDetail record={record} onClose={() => setRecord(null)} onChanged={() => { setRecord(null); res.reload(); ctx.reloadSummary(); }} />}
    </>
  );
}

// The railway official's form, for one journey and journey day (both fixed by the slot that opened it).
function RailwayForm({ journey, day, direction, onSaved }) {
  const { queue } = useSession();
  const notify = useNotify();
  const [form, setForm] = useState({ coach_code: '', railway_employee_id: '', official_name: '', comments: '' });
  const [ratings, setRatings] = useState({});
  const [remarks, setRemarks] = useState({}); // remarks on answers given Not attended (questions set to ask for them)
  const [gps, setGps] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  // The questions of the coach picked: the passenger ones for its class (AC, non-AC, general), or the railway bank's.
  const questions = useResource(form.coach_code ? '/feedback/questions' : null, { journey_id: journey.id, audience: 'railway', coach_code: form.coach_code });
  const asked = form.coach_code ? questions.data ?? [] : [];
  const bank = useBanks(journey.division_id).find((b) => b.questions.some((q) => q.id === asked[0]?.id));
  const gate = useSecurityGate('location');
  const missing = asked.filter((q) => q.required && !isAnswered(ratings[q.id])).length;
  // Only what the coach now picked is asked: an answer given for another class of coach is left out.
  const answers = answersPayload(withRemarks(Object.fromEntries(asked.filter((q) => q.id in ratings).map((q) => [q.id, ratings[q.id]])), remarks, asked, bank));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    const outcome = await queue.submit({
      type: 'feedback.railway.create',
      payload: {
        id: crypto.randomUUID(), journey_id: journey.id, journey_day: day, coach_code: form.coach_code,
        railway_employee_id: form.railway_employee_id, official_name: form.official_name, designation: null,
        comments: form.comments || null, ratings: answers, device_timestamp: deviceTimestamp(), ...gps,
      },
    });
    setBusy(false);
    outcomeToast(notify, outcome, 'Railway feedback');
    if (savedLocally(outcome)) onSaved();
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="flex items-center gap-2 rounded-xl bg-brand-50 px-3 py-2 text-[13px] text-brand-900 ring-1 ring-brand-100">
        <TrainSolidIcon className="h-4.5 w-4.5 shrink-0 text-brand-700" />
        <span className="min-w-0 truncate"><b>{journey.train_no}</b> · {journey.train_name} · {directionName(journey, direction)} · Day {day}</span>
      </p>
      <Field label="Coach">
        <Select value={form.coach_code} required placeholder="Select coach" onChange={(v) => set({ coach_code: v })}
          options={(journey.coaches ?? []).map((c) => ({ value: c.code, label: `${c.code} (${classLabel(c.classification)})` }))} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Railway employee ID"><input className="input" required minLength={2} value={form.railway_employee_id} onChange={(e) => set({ railway_employee_id: e.target.value })} /></Field>
        <Field label="Official name"><input className="input" required minLength={2} value={form.official_name} onChange={(e) => set({ official_name: e.target.value })} /></Field>
      </div>
      {!form.coach_code ? <p className="rounded-xl bg-canvas px-3 py-2 text-sm text-muted">Select the coach to see its questions.</p>
        : questions.loading ? <Loading label="Loading questions…" /> : questions.error ? <ErrorNote error={questions.error} /> : (
        <div className="space-y-3">
          {asked.map((q, i) => (
            <div key={q.id}>
              {q.text_hi && <p className="mb-1 text-sm">{i + 1}) {q.text_hi}</p>}
              <p className="mb-2 text-sm">{i + 1}) {q.text_en}{q.required && <span className="text-red-600"> *</span>}</p>
              {bank && <AnswerInput question={q} bank={bank} value={ratings[q.id]} label={`Answer for question ${i + 1}`}
                onChange={(v) => setRatings((r) => ({ ...r, [q.id]: v }))}
                remark={remarks[q.id]} onRemark={(t) => setRemarks((r) => ({ ...r, [q.id]: t }))} />}
            </div>
          ))}
        </div>
      )}
      <Field label="Comments"><textarea className="input h-20 py-3" value={form.comments} onChange={(e) => set({ comments: e.target.value })} /></Field>
      <GpsCapture value={gps} onChange={setGps} />
      {gate.notice}
      <SubmitBar busy={busy} disabled={!gps || questions.loading || !answers.length || missing > 0 || !gate.allowed} label="Submit" />
    </form>
  );
}

// Journeys for the record filters: every journey the user can see, newest first.
function useJourneyOptions(divisionId, enabled = true) {
  const res = useResource(enabled ? '/journeys' : null, { page_size: 200, division_id: divisionId });
  return (res.data?.items ?? []).map((j) => ({ value: j.id, label: `${j.train_no} · ${fmtDate(j.journey_date)}` }));
}

function PassengerRecords({ journeyId: fixedJourneyId, divisionId }) {
  const journeys = useJourneyOptions(divisionId, !fixedJourneyId);
  const [journeyId, setJourneyId] = useState('');
  const [status, setStatus] = useState('');
  const [pageNo, setPageNo] = useState(1);
  const res = useResource('/feedback/passenger', { journey_id: fixedJourneyId || journeyId, status, division_id: divisionId, page: pageNo, page_size: 50 });
  const filter = (fn) => (v) => { fn(v); setPageNo(1); };
  return (
    <>
      <FilterBar>
        {!fixedJourneyId && <Field label="Journey filter"><Select value={journeyId} onChange={filter(setJourneyId)} placeholder="All journeys" options={journeys} /></Field>}
        <Field label="Status"><Select value={status} onChange={filter(setStatus)} placeholder="Any status" options={PASSENGER_STATUS} /></Field>
      </FilterBar>
      <DataState res={res} empty="No passenger feedback recorded yet.">
        {(page) => (
          <>
            <Table rows={page.items} onRowClick={(f) => navigate(`/feedback/passenger/${f.id}`)} columns={[
              { key: 'passenger_name', label: 'Passenger' },
              { key: 'coach', label: 'Coach / day', render: (f) => `${f.coach_code} · D${f.journey_day}` },
              { key: 'mobile_masked', label: 'Mobile' },
              { key: 'status', label: 'Status', render: (f) => (f.sync_status === 'pending' ? <Badge tone="amber">Not synced</Badge> : <Badge tone={STATE_TONE[f.status]}>{label(f.status)}</Badge>) },
              { key: 'when', label: 'Captured', render: (f) => fmtDateTime(f.device_timestamp) },
            ]} />
            <Pager data={page} onPage={setPageNo} />
          </>
        )}
      </DataState>
    </>
  );
}

// The verification state of a railway feedback record as this device knows it. A row straight from the server has no
// sync_status: it is synced. Only a status received from
// the server is shown as verified or rejected; nothing is assumed.
export function railwayStatus(f) {
  if (f.sync_status === 'rejected' || f.sync_status === 'conflict') return { key: 'sync_rejected', label: 'Rejected by server (not saved)', tone: 'red' };
  if (f.sync_status && f.sync_status !== 'synced') return { key: 'not_synced', label: 'Saved on device, not yet submitted', tone: 'amber' };
  // The server accepts every railway feedback on arrival ('verified'): to the user it is simply Completed.
  if (f.verification_status === 'verified') return { key: 'verified', label: 'Completed', tone: 'green' };
  if (f.verification_status === 'rejected') return { key: 'rejected', label: 'Void, not counted', tone: 'red' };
  if (f.verification_status === 'submitted') return { key: 'submitted', label: 'Completed once synced', tone: 'amber' };
  return { key: 'unknown', label: 'Status unknown (not yet received)', tone: 'slate' };
}

const RailwayStatusBadge = ({ record }) => {
  const s = railwayStatus(record);
  return <Badge tone={s.tone}>{s.label}</Badge>;
};

// No GET /feedback/railway/{id} exists on the server: the detail is the list row.
// Void (feedback.review) is the server's "rejected": the record is kept, not counted, and its place (F1, F2, ...) opens again.
function RailwayDetail({ record, onClose, onChanged }) {
  const bank = useBanks(record.division_id).find((b) => b.id === record.bank_id);
  const { me, ops } = useSession();
  const { busy, error, run, clearError } = useAction();
  const [voiding, setVoiding] = useState(false);
  const canVoid = railwayStatus(record).key === 'verified' && canAct(me, 'feedback.railway.review', record);
  return (
    <Dialog open title={`${record.official_name} · ${record.railway_employee_id}`} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2"><SyncBadge status={record.sync_status} error={record.last_sync_error} /><RailwayStatusBadge record={record} /></div>
        <DetailList items={[
          ['Completed', record.verified_at ? fmtDateTime(record.verified_at) : null],
          ['Designation', record.designation],
          ['Coach', record.coach_code],
          ['Journey day', record.journey_day],
          ['Captured', fmtDateTime(record.device_timestamp)],
          ['Comments', record.comments],
        ]} />
        <RatingsView ratings={record.ratings} bank={bank} />
        <ReviewPanel record={record} done="Completed" />
        {canVoid && <OnlineButton className="btn-secondary w-full text-red-700" onClick={() => setVoiding(true)}>Void feedback</OnlineButton>}
      </div>
      {voiding && (
        <VoidDialog open title="Void railway feedback" busy={busy === 'void'} onClose={() => { setVoiding(false); clearError(); }}
          onVoid={async (reason) => {
            if (await run('void', () => ops.railwayFeedback.review(record.id, 'rejected', reason), 'Feedback voided. Its place is open again.')) onChanged();
          }}>
          <ErrorNote error={error} />
          <p>Its place opens again, so another one can be taken.</p>
        </VoidDialog>
      )}
    </Dialog>
  );
}

function RailwayRecords({ journeyId: fixedJourneyId, divisionId }) {
  const journeys = useJourneyOptions(divisionId, !fixedJourneyId);
  const [journeyId, setJourneyId] = useState('');
  const [pageNo, setPageNo] = useState(1);
  const [open, setOpen] = useState(null);
  const res = useResource('/feedback/railway', { journey_id: fixedJourneyId || journeyId, division_id: divisionId, page: pageNo, page_size: 50 });
  return (
    <>
      {!fixedJourneyId && (
        <FilterBar>
          <Field label="Journey filter"><Select value={journeyId} onChange={(v) => { setJourneyId(v); setPageNo(1); }} placeholder="All journeys" options={journeys} /></Field>
        </FilterBar>
      )}
      <DataState res={res} empty="No railway official feedback recorded yet.">
        {(page) => (
          <>
            <Table rows={page.items} onRowClick={setOpen} columns={[
              { key: 'official_name', label: 'Official', render: (f) => <>{f.official_name}<span className="block text-xs text-slate-500">{f.railway_employee_id}</span></> },
              { key: 'coach', label: 'Coach / day', render: (f) => `${f.coach_code ?? '—'} · D${f.journey_day}` },
              { key: 'ratings', label: 'Answers', render: (f) => f.ratings?.length ?? 0 },
              { key: 'sync', label: 'Sync', render: (f) => <SyncState record={f} /> },
              { key: 'verification', label: 'Status', render: (f) => <RailwayStatusBadge record={f} /> },
            ]} />
            <Pager data={page} onPage={setPageNo} />
          </>
        )}
      </DataState>
      {open && <RailwayDetail record={open} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); res.reload(); }} />}
    </>
  );
}

function FeedbackRecords({ journeyId, divisionId }) {
  const [audience, setAudience] = useState('passenger');
  const one = useResource(journeyId ? `/journeys/${journeyId}` : null);
  const scopeKey = `${journeyId ?? 'all'}:${divisionId}`;
  return (
    <Panel>
      {one.data && (
        <p className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-brand-900">
          <TrainSolidIcon className="h-4.5 w-4.5 shrink-0 text-brand-700" />
          <span className="truncate">{journeyLabel(one.data)}</span>
        </p>
      )}
      <div className="mb-4"><Segmented label="Feedback type" value={audience} onChange={setAudience}
        options={[{ value: 'passenger', label: 'Passenger' }, { value: 'railway', label: 'Railway official' }]} /></div>
      {audience === 'passenger' ? <PassengerRecords journeyId={journeyId} divisionId={divisionId} key={scopeKey} /> : <RailwayRecords journeyId={journeyId} divisionId={divisionId} key={scopeKey} />}
    </Panel>
  );
}

// Routes: #/feedback (overview), #/feedback/journey/<id> (overview of a journey), #/feedback/new/<journey>/<coach>/<day>
// (passenger step 1), #/feedback/passenger/<id> (a passenger record: verification, ratings, comments).
export default function Feedback({ parts }) {
  const { can } = useSession();
  // Office and station filter, as on Journeys: the pickers hide themselves for someone with only one.
  const division = useDivision();
  const tabs = [
    can('feedback.collect') && { value: 'passenger', label: 'Passenger' },
    can('feedback.railway.submit') && { value: 'railway', label: 'Railway official' },
    can('feedback.read') && { value: 'list', label: 'Records' },
  ].filter(Boolean);
  const [tab, setTab] = useState(tabs[0]?.value);
  // The journey picked on the Passenger tab is the one the Railway official tab works on too.
  const [picked, setPicked] = useState('');
  const journeyId = parts[0] === 'journey' ? parts[1] : undefined;
  useEffect(() => {
    setTab(tabs[0]?.value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [journeyId]);
  if (parts[0] === 'passenger' && parts[1]) return <PassengerFlow id={parts[1]} key={parts[1]} />;
  if (parts[0] === 'new' && parts[3]) {
    return <PassengerStart journeyId={parts[1]} coach={decodeURIComponent(parts[2])} day={Math.max(1, Number(parts[3]) || 1)}
      round={Number(parts[4]) > 0 ? Number(parts[4]) : null} key={parts.join('/')} />;
  }
  return (
    <>
      <PageHeader title="Feedback" back={journeyId ? `#/journeys/${journeyId}` : '#/'}
        actions={!journeyId && <DivisionPicker division={division} />} />
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'passenger' && <FeedbackOverview journeyId={journeyId} divisionId={division.divisionId} picked={picked} setPicked={setPicked} key={`${journeyId ?? 'all'}:${division.divisionId}`} />}
      {tab === 'railway' && <RailwayOverview journeyId={journeyId} divisionId={division.divisionId} picked={picked} setPicked={setPicked} key={`${journeyId ?? 'all'}:${division.divisionId}`} />}
      {tab === 'list' && <FeedbackRecords journeyId={journeyId} divisionId={division.divisionId} key={`${journeyId ?? 'all'}:${division.divisionId}`} />}
    </>
  );
}
