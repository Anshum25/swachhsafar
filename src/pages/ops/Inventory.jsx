// CP-10 Inventory: issue / return of consumables per journey.
//
// Transactions are immutable and recorded through the operations queue ('inventory.record', a
// /sync/batch operation), so they work offline. The local repository refuses a return larger than the
// quantity issued for the same journey, item, coach and person, as the server does; balances are always
// derived from the ledger, never edited.
//
// One grid covers a whole round, every item at once: a row per coach, a column per item, nothing to select
// first. Each coach can be handed to its EHK or a janitor. "Same for every coach" fills whole columns and
// "Give all to" every row; one confirmation records a transaction for each cell with a quantity. A return
// lists each coach and person still holding something, with what they hold.
import { useState } from 'react';
import { FIELD_STAFF_ROLES, ROLE_NAMES, SUPERVISOR_ROLES, useResource, useSession } from '../../app/session.jsx';
import { useNotify } from '../../app/Layout.jsx';
import JourneyPicker from '../../components/JourneyPicker.jsx';
import { savedLocally } from '../../components/Capture.jsx';
import {
  Badge, ConfirmDialog, DataState, Dialog, Empty, ErrorNote, Loading, PageHeader, Pager, Panel, STATE_TONE, Segmented,
  SubmitBar, SyncState, Table, fmtDateTime, label,
} from '../../components/ui.jsx';
import { canAct } from '../../services/authorization.js';

const qty = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, ''));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Outstanding (issued − returned) for an item, coach and person, from the balance rows.
export const outstandingOf = (balance, itemId, coachCode, recipientId = null) => {
  const row = (balance ?? []).find((r) => r.item_id === itemId && (r.coach_code ?? null) === (coachCode || null)
    && (r.recipient_id ?? null) === (recipientId || null));
  return row ? row.issued - row.returned : 0;
};

// What a person does on the journey: EHK (its supervisor, or a supervisor role), janitor or ACCA.
const roleOf = (p) => (p.supervisor || SUPERVISOR_ROLES.includes(p.role_id) ? 'EHK' : FIELD_STAFF_ROLES.includes(p.role_id) ? ROLE_NAMES[p.role_id] : 'Staff');

// The people stock can be handed to: the journey's EHK (supervisor) and its current staff, EHKs first.
export const journeyPeople = (j) => {
  const seen = new Set();
  return [...(j.supervisor_id ? [{ user_id: j.supervisor_id, name: j.supervisor_name, supervisor: true }] : []),
    ...(j.staff ?? []).filter((s) => !s.removed_at)]
    .filter((p) => p.user_id && !seen.has(p.user_id) && seen.add(p.user_id))
    .map((p) => ({ ...p, role: roleOf(p) }))
    .sort((a, b) => (a.role === 'EHK' ? 0 : 1) - (b.role === 'EHK' ? 0 : 1));
};

// Issue rows: the AC coaches only (linen and amenities are issued to AC coaches).
export const isAcCoach = (c) => c.classification === 'AC';
export const coachTargets = (j) => j.coaches.filter(isAcCoach)
  .map((c) => ({ key: `c:${c.code}`, label: c.code, coach_code: c.code, recipient_id: null }));

// Return rows: every coach and person still holding some item, in coach order.
export function heldTargets(j, balance) {
  const people = new Map(journeyPeople(j).map((p) => [p.user_id, p]));
  const order = new Map(j.coaches.map((c, i) => [c.code, i]));
  const rows = new Map();
  for (const r of balance ?? []) {
    if (r.issued - r.returned <= 1e-9) continue;
    const key = `${r.coach_code ?? ''}:${r.recipient_id ?? ''}`;
    if (rows.has(key)) continue;
    const who = r.recipient_id ? people.get(r.recipient_id) : null;
    const where = r.coach_code ?? 'Whole journey';
    const person = r.recipient_id ? `${who?.name ?? 'Staff'} (${who?.role ?? 'Staff'})` : null;
    rows.set(key, { key, label: person ? `${where} · ${person}` : where, coach_code: r.coach_code ?? null, recipient_id: r.recipient_id ?? null });
  }
  return [...rows.values()].sort((a, b) => (order.get(a.coach_code) ?? -1) - (order.get(b.coach_code) ?? -1));
}

const cellKey = (rowKey, itemId) => `${rowKey}|${itemId}`;

function MovementForm({ journey, type, balance, onClose, onDone }) {
  const { queue } = useSession();
  const notify = useNotify();
  const itemsRes = useResource('/inventory/items', { division_id: journey.division_id, active: true });
  const [cells, setCells] = useState({});          // cellKey -> quantity text
  const [givenTo, setGivenTo] = useState({});      // row key -> user id ('' = the coach itself)
  const [same, setSame] = useState({});            // item id -> quantity text for every coach
  const [remarks, setRemarks] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const returning = type === 'return';
  const people = journeyPeople(journey);
  const personLabel = (id) => {
    const p = people.find((x) => x.user_id === id);
    return p ? `${p.name ?? 'Staff'} (${p.role})` : '';
  };
  const personOptions = [{ value: '', label: 'Coach (no one)' }, ...people.map((p) => ({ value: p.user_id, label: `${p.name ?? 'Staff'} (${p.role})` }))];

  const rows = returning ? heldTargets(journey, balance) : coachTargets(journey);
  // Every active item is a column; a return shows only items someone still holds.
  const items = (itemsRes.data ?? []).filter((i) => !returning || rows.some((r) => outstandingOf(balance, i.id, r.coach_code, r.recipient_id) > 1e-9));
  const recipientOf = (r) => (returning ? r.recipient_id : givenTo[r.key] || null);
  const open = (r, i) => outstandingOf(balance, i.id, r.coach_code, r.recipient_id);

  const entries = [];
  const errors = [];
  for (const r of rows) {
    for (const i of items) {
      const raw = String(cells[cellKey(r.key, i.id)] ?? '').trim();
      if (!raw) continue;
      const n = Number(raw);
      const error = !Number.isFinite(n) || n <= 0 || n > 1_000_000 ? 'enter a quantity above 0'
        : returning && n > open(r, i) + 1e-9 ? `at most ${qty(open(r, i))}` : null;
      if (error) errors.push({ key: cellKey(r.key, i.id), text: `${r.label} ${i.name}: ${error}` });
      else entries.push({ row: r, item: i, n, recipient_id: recipientOf(r) });
    }
  }
  const bad = new Set(errors.map((e) => e.key));
  const coachCount = new Set(entries.map((e) => e.row.key)).size;
  const itemCount = new Set(entries.map((e) => e.item.id)).size;
  const valid = entries.length > 0 && errors.length === 0;
  const rowLabel = (r, recipient) => (recipient && !returning ? `${r.label} · ${personLabel(recipient)}` : r.label);

  const setCell = (key, v) => setCells((c) => ({ ...c, [key]: v }));
  const fillColumns = () => setCells((c) => {
    const next = { ...c };
    for (const i of items) {
      const v = String(same[i.id] ?? '').trim();
      if (v) for (const r of rows) next[cellKey(r.key, i.id)] = v;
    }
    return next;
  });
  const fillOutstanding = () => {
    const next = {};
    for (const r of rows) for (const i of items) if (open(r, i) > 1e-9) next[cellKey(r.key, i.id)] = qty(open(r, i));
    setCells(next);
  };
  const giveAll = (id) => setGivenTo(Object.fromEntries(rows.map((r) => [r.key, id])));

  async function record() {
    setBusy(true);
    const failed = [];
    let saved = 0;
    let pending = 0;
    for (const e of entries) {
      const outcome = await queue.submit({
        type: 'inventory.record',
        // backend TxnIn (unknown fields are refused)
        payload: {
          id: crypto.randomUUID(), journey_id: journey.id, item_id: e.item.id, coach_code: e.row.coach_code,
          ...(e.recipient_id ? { recipient_id: e.recipient_id } : {}),
          txn_type: type, quantity: e.n, remarks: remarks.trim() || null,
        },
      });
      if (savedLocally(outcome)) {
        saved += 1;
        if (outcome.status !== 'synced') pending += 1;
      } else {
        failed.push(`${rowLabel(e.row, e.recipient_id)} ${e.item.name}: ${outcome.message}`);
      }
    }
    setBusy(false);
    setConfirming(false);
    const what = returning ? 'Returned' : 'Issued';
    if (saved) {
      notify(pending ? 'warning' : 'success', pending
        ? `${what} ${plural(saved, 'entry', 'entries')}. Saved on this device; it will sync when the server is reachable.`
        : `${what} ${plural(saved, 'entry', 'entries')}.`);
    }
    for (const f of failed) notify('error', f);
    if (saved) onDone();
  }

  // Confirmation: one line per coach, with every item given to it.
  const byRow = [];
  for (const e of entries) {
    const key = `${e.row.key}|${e.recipient_id ?? ''}`;
    let g = byRow.find((x) => x.key === key);
    if (!g) byRow.push(g = { key, label: rowLabel(e.row, e.recipient_id), parts: [] });
    g.parts.push(`${e.item.name} ${qty(e.n)}`);
  }

  const showPeople = !returning && people.length > 0;
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (valid) setConfirming(true); }} className="space-y-3">
      <ErrorNote error={itemsRes.error} />
      {itemsRes.loading && !itemsRes.data ? <Loading /> : items.length === 0 ? (
        <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-600">
          {returning ? 'Nothing is outstanding on this journey.' : 'No active items in this division. Add them in Master data → Inventory items.'}
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-600">This journey has no AC coaches. Inventory is issued to AC coaches only.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-2.5">
            {returning ? (
              <button type="button" className="btn-secondary h-10 text-sm" onClick={fillOutstanding}>Return all outstanding</button>
            ) : (
              <>
                <button type="button" className="btn-secondary h-10 text-sm" disabled={!Object.values(same).some((v) => String(v).trim())}
                  onClick={fillColumns}>Fill every coach</button>
                {showPeople && (
                  <label className="flex items-center gap-2 text-sm font-medium text-slate-600">
                    Give all to
                    <select className="input h-10 w-auto max-w-[12rem] text-sm" aria-label="Give all to" value="" onChange={(e) => giveAll(e.target.value)}>
                      <option value="" disabled>Choose…</option>
                      {personOptions.map((o) => <option key={o.value || 'coach'} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                )}
              </>
            )}
            <button type="button" className="btn-link ml-auto text-xs" onClick={() => { setCells({}); setGivenTo({}); setSame({}); }}>Clear</button>
          </div>

          <div className="max-h-[55vh] overflow-auto rounded-xl ring-1 ring-slate-200">
            <table className="w-full border-separate border-spacing-0 text-sm" aria-label={returning ? 'Return per coach and item' : 'Issue per coach and item'}>
              <thead className="sticky top-0 z-10 bg-white">
                <tr>
                  <th className="sticky left-0 z-20 bg-white px-3 py-2 text-left text-xs font-semibold uppercase text-slate-500">Coach</th>
                  {showPeople && <th className="px-2 py-2 text-left text-xs font-semibold uppercase text-slate-500">Given to</th>}
                  {items.map((i) => (
                    <th key={i.id} className="px-1.5 py-2 text-center text-xs font-semibold text-slate-700">
                      <span className="block max-w-[6rem] truncate" title={i.name}>{i.name}</span>
                      <span className="block font-normal text-slate-400">{i.unit}</span>
                    </th>
                  ))}
                </tr>
                {!returning && (
                  <tr className="bg-brand-50/60">
                    <th className="sticky left-0 z-20 bg-brand-50 px-3 py-1.5 text-left text-[11px] font-semibold text-brand-800">Same for every coach</th>
                    {showPeople && <th />}
                    {items.map((i) => (
                      <th key={i.id} className="px-1.5 py-1.5">
                        <input className="input h-9 w-16 text-right" inputMode="decimal" aria-label={`${i.name} for every coach`}
                          value={same[i.id] ?? ''} onChange={(e) => setSame((s) => ({ ...s, [i.id]: e.target.value }))} placeholder="–" />
                      </th>
                    ))}
                  </tr>
                )}
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-t border-slate-100">
                    <th scope="row" className="sticky left-0 z-[5] whitespace-nowrap border-t border-slate-100 bg-white px-3 py-1.5 text-left font-semibold">{r.label}</th>
                    {showPeople && (
                      <td className="border-t border-slate-100 px-2 py-1.5">
                        <select className="input h-9 w-36 text-xs" aria-label={`${r.label} given to`}
                          value={givenTo[r.key] ?? ''} onChange={(e) => setGivenTo((g) => ({ ...g, [r.key]: e.target.value }))}>
                          {personOptions.map((o) => <option key={o.value || 'coach'} value={o.value}>{o.label}</option>)}
                        </select>
                      </td>
                    )}
                    {items.map((i) => {
                      const key = cellKey(r.key, i.id);
                      const held = returning ? open(r, i) : null;
                      const disabled = returning && held <= 1e-9;
                      return (
                        <td key={i.id} className="border-t border-slate-100 px-1.5 py-1.5 text-center">
                          <input className={`input h-9 w-16 text-right ${bad.has(key) ? 'ring-2 ring-red-400' : cells[key] ? 'bg-brand-50' : ''}`}
                            inputMode="decimal" aria-label={`${r.label} ${i.name}`} disabled={disabled}
                            value={cells[key] ?? ''} onChange={(e) => setCell(key, e.target.value)}
                            placeholder={returning ? (disabled ? '–' : qty(held)) : '0'}
                            title={returning && !disabled ? `Outstanding ${qty(held)} ${i.unit}` : undefined} />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {returning && <p className="text-xs text-slate-500">Each box shows what is still outstanding.</p>}
          {errors.length > 0 && (
            <ul className="space-y-0.5 text-xs text-red-600" role="alert">{errors.slice(0, 5).map((e) => <li key={e.key}>{e.text}</li>)}</ul>
          )}
          <label className="block text-sm">
            <span className="mb-1.5 block text-[13px] font-medium text-slate-600">Remarks (optional)</span>
            <input className="input" maxLength={300} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
          </label>
        </>
      )}

      <SubmitBar disabled={!valid} onCancel={onClose}
        label={!valid ? (returning ? 'Return' : 'Issue')
          : `${returning ? 'Return' : 'Issue'} · ${plural(coachCount, 'coach', 'coaches')} · ${plural(itemCount, 'item', 'items')}`} />
      <ConfirmDialog open={confirming} title={returning ? 'Confirm return' : 'Confirm issue'} busy={busy}
        confirmLabel={returning ? 'Record return' : 'Record issue'} onClose={() => setConfirming(false)} onConfirm={record}>
        <ul className="max-h-64 space-y-1 overflow-y-auto rounded-xl bg-slate-50 px-3 py-2 text-sm">
          {byRow.map((g) => <li key={g.key}><strong>{g.label}</strong>: {g.parts.join(', ')}</li>)}
        </ul>
        <p className="text-xs text-slate-500">Inventory transactions cannot be edited or deleted once recorded. A mistake is corrected with a new transaction.</p>
      </ConfirmDialog>
    </form>
  );
}

function JourneyInventory({ id }) {
  const { me, queue, can } = useSession();
  const journey = useResource(`/journeys/${id}`);
  const j = journey.data;
  const readable = can('inventory.read');
  const balance = useResource(j && readable ? `/inventory/journeys/${id}/balance` : null);
  const [pageNo, setPageNo] = useState(1);
  const ledger = useResource(j && readable ? `/inventory/journeys/${id}/transactions` : null, { page: pageNo, page_size: 50 });
  const [type, setType] = useState(null);
  const [scope, setScope] = useState('');

  if (journey.loading && !j) return <Loading />;
  if (!j) return <ErrorNote error={journey.error} onRetry={journey.reload} />;
  const canRecord = canAct(me, 'inventory.record', j);
  const people = [...(j.supervisor_id ? [{ user_id: j.supervisor_id, name: j.supervisor_name }] : []), ...j.staff];
  const by = (uid) => people.find((p) => p.user_id === uid)?.name ?? (uid ? 'Other user' : '—');
  const unsynced = (ledger.data?.items ?? []).filter((t) => t.sync_status === 'pending').length;
  const refresh = () => {
    balance.reload();
    ledger.reload();
    queue.refresh();
  };
  const toWhom = (r) => [r.coach_code ?? (r.recipient_id ? null : 'Journey'), r.recipient_id ? by(r.recipient_id) : null].filter(Boolean).join(' · ');
  // Inventory goes to AC coaches only. A non-AC coach or the whole journey is offered only while it still
  // has movements from before that rule, so old records stay reachable.
  const held = balance.data ?? [];
  const scopeOptions = [{ value: '', label: 'All' },
    ...(held.some((r) => !r.coach_code && !r.recipient_id) ? [{ value: 'journey', label: 'Whole journey' }] : []),
    { value: 'janitors', label: 'Given to staff' },
    ...j.coaches.filter((c) => isAcCoach(c) || held.some((r) => r.coach_code === c.code)).map((c) => ({ value: c.code, label: c.code }))];
  const coachRows = (rows) => rows.filter((r) => !scope
    || (scope === 'journey' ? !r.coach_code : scope === 'janitors' ? !!r.recipient_id : r.coach_code === scope));

  return (
    <>
      <PageHeader back="#/inventory"
        title="Inventory" subtitle={`${j.train_no} · ${j.train_name}`}
        actions={canRecord && (
          <>
            <button type="button" className="btn-primary h-10 text-sm" onClick={() => setType('issue')}>Issue</button>
            <button type="button" className="btn-secondary" onClick={() => setType('return')}>Return</button>
          </>
        )} />
      {!canRecord && can('inventory.transact') && (
        <p className="mb-3 text-sm text-slate-500">Only the journey supervisor, its allocated staff or a journey manager can record movements, while the journey is open.</p>
      )}
      {!readable ? <Empty title="You can record movements but not view the journey ledger.">Ask for inventory.read to see balances.</Empty> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium uppercase text-slate-500">Scope</span>
            <Segmented label="Scope" value={scope} onChange={setScope}
              options={scopeOptions} />
          </div>
          <Panel title="Balance">
            {unsynced > 0 && balance.source === 'remote' && (
              <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
                {unsynced} movement(s) recorded on this device are not yet included in the server balance.
              </p>
            )}
            <DataState res={balance} empty="Nothing issued on this journey yet.">
              {(rows) => (
                <Table rowKey={(r) => `${r.item_id}:${r.coach_code ?? ''}:${r.recipient_id ?? ''}`} rows={coachRows(rows)} columns={[
                  { key: 'item_name', label: 'Item', render: (r) => <><span className="font-medium">{r.item_name}</span><span className="block text-xs text-slate-500">{r.unit}</span></> },
                  { key: 'coach', label: 'Coach / given to', render: toWhom },
                  { key: 'issued', label: 'Issued', render: (r) => qty(r.issued) },
                  { key: 'returned', label: 'Returned', render: (r) => qty(r.returned) },
                  { key: 'consumed', label: 'Consumed', render: (r) => qty(r.consumed) },
                  { key: 'ideal', label: 'Ideal qty', render: (r) => qty(r.ideal_qty) },
                ]} />
              )}
            </DataState>
          </Panel>
          <Panel title="Transactions">
            <DataState res={ledger} empty="No transactions recorded.">
              {(page) => (
                <>
                  <Table rows={coachRows([...page.items].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))))} columns={[
                    { key: 'when', label: 'When', render: (t) => fmtDateTime(t.created_at) },
                    { key: 'type', label: 'Type', render: (t) => <Badge tone={STATE_TONE[t.txn_type]}>{label(t.txn_type)}</Badge> },
                    { key: 'item', label: 'Item', render: (t) => t.item_name ?? (balance.data ?? []).find((b) => b.item_id === t.item_id)?.item_name ?? '—' },
                    { key: 'qty', label: 'Quantity', render: (t) => `${qty(t.quantity)}${t.unit ? ` ${t.unit}` : ''}` },
                    { key: 'coach', label: 'Coach / given to', render: toWhom },
                    { key: 'by', label: 'Recorded by', render: (t) => by(t.created_by_id) },
                    { key: 'remarks', label: 'Remarks', render: (t) => t.remarks ?? '—' },
                    { key: 'sync', label: 'Sync', render: (t) => <SyncState record={t} /> },
                  ]} />
                  <Pager data={page} onPage={setPageNo} />
                </>
              )}
            </DataState>
          </Panel>
        </div>
      )}
      <Dialog open={!!type} title={type === 'issue' ? 'Issue inventory' : 'Return inventory'} onClose={() => setType(null)} wide>
        {type && <MovementForm journey={j} type={type} balance={balance.data} onClose={() => setType(null)} onDone={() => { setType(null); refresh(); }} />}
      </Dialog>
    </>
  );
}

export default function Inventory({ parts }) {
  if (parts[0]) return <JourneyInventory id={parts[0]} key={parts[0]} />;
  return (
    <>
      <PageHeader title="Inventory" subtitle="Consumables issued to and returned from journeys" />
      <JourneyPicker base="/inventory" />
    </>
  );
}
