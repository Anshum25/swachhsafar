// Master Data · Users: bulk import from a spreadsheet, and export.
// Import: pick a file (CSV, CSV.gz or Excel) → map its columns onto our fields (guessed, including the old
// Swachh Safar export's column names) → check (a dry run on the server: what each row would do) → import.
// Export: every user of the station with the current filters, in the same columns, so a file can go out,
// be edited and come back in.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ROLE_NAMES, useSession } from '../../../app/session.jsx';
import { Badge, Dialog, Field, Select, Stepper } from '../../../components/ui.jsx';
import { saveFile, safeName, XLSX_MIME, xlsxBytes } from '../../../utils/exporters.js';
import { readSheet, toCsv } from '../../../utils/sheetImport.js';

const MAX_ROWS = 2000;
const norm = (s) => String(s).toLowerCase().replace(/[\s_\-.()/]+/g, ' ').trim();

// Our fields, the column title used in exports and templates, and other names a file may use for them.
export const FIELDS = [
  { key: 'emp_id', label: 'Employee ID', required: true, aliases: ['emp id', 'employee id', 'empid', 'emp code', 'employee code', 'emp no'] },
  { key: 'name', label: 'Name', required: true, aliases: ['full name', 'employee name', 'staff name'] },
  { key: 'role', label: 'Role', required: true, aliases: ['role id', 'user role', 'role name'], hint: '1–6 or a name: Admin, Manager, Supervisor/EHK, Janitor, Contractor, ACCA, ACCA-CUM-Supervisor' },
  { key: 'mobile', label: 'Mobile', aliases: ['mobile no', 'mobile number', 'phone', 'phone no', 'contact', 'contact no'] },
  { key: 'username', label: 'Username', aliases: ['user name', 'login id'], hint: 'What they sign in with. Blank: the mobile number' },
  { key: 'email', label: 'Email', aliases: ['e mail', 'email id', 'mail'] },
  { key: 'gender', label: 'Gender', aliases: ['sex'], hint: 'M, F or O' },
  { key: 'status', label: 'Status', aliases: ['active'], hint: 'Active / Inactive (old system: 1 / 0; 2 = deleted, skipped)' },
  { key: 'password', label: 'Password', aliases: ['new password'], hint: 'At least 8 characters. Blank: no sign-in is created' },
  { key: 'password_md5', label: 'Password (old system)', aliases: ['password md5', 'md5', 'password hash'], hint: 'The old app’s password hash: staff keep their old password' },
  { key: 'designation', label: 'Designation', aliases: ['post'] },
  { key: 'name_hindi', label: 'Name (Hindi)', aliases: ['name hindi', 'hindi name'] },
  { key: 'lang', label: 'Language', aliases: ['lang'], hint: 'EN or HI' },
  { key: 'father_name', label: 'Father’s name', aliases: ['father name', 'fathers name', 'father'], kyc: true },
  { key: 'birth_date', label: 'Birth date', aliases: ['dob', 'date of birth', 'birthdate'], kyc: true },
  { key: 'first_engaged_on', label: 'Joining date', aliases: ['first engage', 'first engaged on', 'date of joining', 'doj', 'joining date'], kyc: true },
  { key: 'aadhaar_number', label: 'Aadhaar number', aliases: ['aadhar no', 'aadhaar no', 'aadhar', 'aadhaar', 'aadhar number'], kyc: true, hint: 'Only the last 4 digits are kept' },
  { key: 'rail_reg_id', label: 'Railway reg. ID', aliases: ['rail reg id', 'railway reg id'], kyc: true },
  { key: 'education', label: 'Education', aliases: ['qualification'], kyc: true },
  { key: 'address', label: 'Address', aliases: [], kyc: true },
];
// Columns that say which station a row belongs to (the old export carries several stations' ids).
const STATION_ALIASES = ['div id', 'division id', 'division', 'station', 'station code', 'division code'];
const MD5 = /^[0-9a-f]{32}$/i;

export function guessMapping(headers, rows) {
  const map = {};
  const used = new Set();
  const col = (names) => headers.findIndex((h, i) => !used.has(i) && names.includes(norm(h)));
  FIELDS.forEach((f) => {
    const i = col([norm(f.key), norm(f.label), ...f.aliases]);
    if (i >= 0) { map[f.key] = String(i); used.add(i); }
  });
  // The old export calls its MD5 hashes "password": put them where they belong.
  if (map.password && !map.password_md5) {
    const vals = rows.map((r) => r.cells[Number(map.password)].trim()).filter(Boolean);
    if (vals.length && vals.filter((v) => MD5.test(v)).length / vals.length > 0.8) {
      map.password_md5 = map.password;
      delete map.password;
    }
  }
  // When there is no Employee ID column, the username column is that too (old exports).
  if (!map.emp_id && map.username) map.emp_id = map.username;
  return map;
}

const roleText = (id) => ROLE_NAMES[id] ?? id;

// ---- export --------------------------------------------------------------------------------------------

const EXPORT_HEAD = ['Employee ID', 'Name', 'Role', 'Mobile', 'Username', 'Email', 'Gender', 'Status', 'Designation', 'Name (Hindi)', 'Language', 'Sign-in', 'Face', 'Fingerprint', 'Last updated'];

export async function fetchAllUsers(api, query) {
  const items = [];
  for (let page = 1; page < 500; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const data = await api.get('/users', { ...query, page, page_size: 200 });
    items.push(...data.items);
    if (items.length >= data.total || !data.items.length) break;
  }
  return items;
}

export async function exportUsers(api, { divisionId, divisionName, query, kind }) {
  const users = await fetchAllUsers(api, { division_id: divisionId, ...query });
  const body = users.map((u) => [
    u.emp_id, u.name, roleText(u.role_id), u.mobile ?? '', u.username ?? '', u.email ?? '', u.gender ?? '', u.status === 'active' ? 'Active' : 'Inactive',
    u.designation ?? '', u.name_hindi ?? '', (u.lang ?? 'en').toUpperCase(), u.password_set ? 'Password' : 'None',
    u.face_enrolled ? 'Yes' : 'No', u.fingerprint_enrolled ? 'Yes' : 'No', u.updated_at ? u.updated_at.slice(0, 10) : '',
  ]);
  const base = safeName(`users-${divisionName}-${new Date().toISOString().slice(0, 10)}`);
  if (kind === 'csv') return saveFile(new TextEncoder().encode(toCsv(EXPORT_HEAD, body)), `${base}.csv`, 'text/csv');
  return saveFile(xlsxBytes({ head: [EXPORT_HEAD], body }), `${base}.xlsx`, XLSX_MIME);
}

export function downloadTemplate() {
  const head = FIELDS.filter((f) => f.key !== 'password_md5').map((f) => f.label);
  const sample = { emp_id: 'DURG/0001', name: 'Ramesh Kumar', role: 'Janitor', mobile: '9876543210', gender: 'M', status: 'Active', lang: 'EN', first_engaged_on: '2026-12-01' };
  const body = [FIELDS.filter((f) => f.key !== 'password_md5').map((f) => sample[f.key] ?? '')];
  return saveFile(xlsxBytes({ head: [head], body }), 'users-import-template.xlsx', XLSX_MIME);
}

// A labelled "Export" button with an Excel / CSV choice.
export function ExportButton({ onExport, busy }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  return (
    <div className="relative" ref={box}>
      <button type="button" className="btn-secondary" disabled={busy} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {busy ? 'Exporting…' : 'Export'} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-48 animate-modal-in overflow-hidden rounded-2xl bg-white py-1.5 shadow-raised ring-1 ring-line">
          {[['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV (.csv)']].map(([k, l]) => (
            <button key={k} type="button" role="menuitem" className="block w-full px-4 py-2.5 text-left text-sm font-semibold text-ink transition hover:bg-brand-50"
              onClick={() => { setOpen(false); onExport(k); }}>{l}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- import dialog ---------------------------------------------------------------------------------------

const ACTION = {
  create: { tone: 'green', text: 'New' },
  update: { tone: 'brand', text: 'Update' },
  skip: { tone: 'slate', text: 'Skip' },
  error: { tone: 'red', text: 'Error' },
};

export default function ImportUsersDialog({ division, onClose, onDone }) {
  const { api } = useSession();
  const [step, setStep] = useState(0); // 0 file, 1 map, 2 check, 3 done
  const [sheet, setSheet] = useState(null); // { name, headers, rows }
  const [map, setMap] = useState({});
  const [stationCol, setStationCol] = useState('');
  const [stationVal, setStationVal] = useState('');
  const [updateExisting, setUpdateExisting] = useState(false);
  const [result, setResult] = useState(null);
  const [show, setShow] = useState('problems');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const pick = async (file) => {
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      const s = await readSheet(file);
      if (!s.rows.length) throw new Error('The file has a header row but no data.');
      setSheet({ name: file.name, ...s });
      setMap(guessMapping(s.headers, s.rows));
      const sc = s.headers.findIndex((h) => STATION_ALIASES.includes(norm(h)));
      setStationCol(sc >= 0 ? String(sc) : '');
      setStationVal('');
      setStep(1);
    } catch (e) {
      setError(e.message || 'Could not read this file.');
    } finally {
      setBusy(false);
    }
  };

  const stationValues = useMemo(() => {
    if (!sheet || stationCol === '') return [];
    const counts = new Map();
    sheet.rows.forEach((r) => { const v = r.cells[Number(stationCol)].trim(); counts.set(v, (counts.get(v) ?? 0) + 1); });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [sheet, stationCol]);

  const chosenRows = useMemo(() => (sheet ? sheet.rows.filter((r) => stationCol === '' || stationVal === '' || r.cells[Number(stationCol)].trim() === stationVal) : []), [sheet, stationCol, stationVal]);
  const missing = FIELDS.filter((f) => f.required && !map[f.key]);

  const payloadRows = () => chosenRows.map((r) => {
    const out = { row: r.line };
    FIELDS.forEach((f) => { if (map[f.key] !== undefined && map[f.key] !== '') out[f.key] = r.cells[Number(map[f.key])]; });
    return out;
  });

  const send = async (dryRun) => {
    setError('');
    setBusy(true);
    try {
      const out = await api.post('/users/import', { division_id: division.divisionId, dry_run: dryRun, update_existing: updateExisting, rows: payloadRows() });
      setResult(out);
      setShow(out.errors || out.skipped ? 'problems' : 'all');
      setStep(dryRun ? 2 : 3);
      if (!dryRun) onDone?.();
    } catch (e) {
      setError(e.message || 'The import failed.');
    } finally {
      setBusy(false);
    }
  };

  const shownResults = result ? result.results.filter((r) => show === 'all' || r.action === 'error' || r.action === 'skip' || r.messages.length) : [];
  const preview = sheet?.rows.slice(0, 3) ?? [];
  const colOptions = sheet ? sheet.headers.map((h, i) => ({ value: String(i), label: h })) : [];

  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="text-xs text-muted">{error ? <span className="font-medium text-red-600">{error}</span> : sheet && step > 0 && `${sheet.name} · ${chosenRows.length} row${chosenRows.length === 1 ? '' : 's'}`}</div>
      <div className="flex gap-2">
        {step === 1 && <button type="button" className="btn-secondary h-11" onClick={() => setStep(0)}>Back</button>}
        {step === 2 && <button type="button" className="btn-secondary h-11" onClick={() => setStep(1)}>Back to mapping</button>}
        {step === 1 && (
          <button type="button" className="btn-primary h-11 px-5" disabled={busy || missing.length > 0 || !chosenRows.length || chosenRows.length > MAX_ROWS} onClick={() => send(true)}>
            {busy ? 'Checking…' : 'Check rows'}
          </button>
        )}
        {step === 2 && (
          <button type="button" className="btn-primary h-11 px-5" disabled={busy || !(result.created + result.updated)} onClick={() => send(false)}>
            {busy ? 'Importing…' : `Import ${result.created + result.updated} user${result.created + result.updated === 1 ? '' : 's'}`}
          </button>
        )}
        {step === 3 && <button type="button" className="btn-primary h-11 px-6" onClick={onClose}>Done</button>}
      </div>
    </div>
  );

  return (
    <Dialog open title="Import users" onClose={busy ? () => {} : onClose} wide footer={step > 0 ? footer : null}>
      <Stepper steps={['File', 'Map columns', 'Check', 'Done']} current={step} />

      {step === 0 && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            Users are added to <b>{division.current?.name ?? 'this station'}</b>. Excel (.xlsx), CSV or a compressed
            CSV (.csv.gz) — including the export from the old Swachh Safar app — up to {MAX_ROWS} rows at a time.
          </p>
          <label className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-brand-200 bg-brand-50/40 px-4 py-10 text-center transition hover:bg-brand-50 ${busy ? 'opacity-60' : ''}`}>
            <span className="text-sm font-semibold text-brand-700">{busy ? 'Reading…' : 'Choose a file'}</span>
            <span className="text-xs text-muted">.xlsx · .csv · .csv.gz</span>
            <input type="file" className="sr-only" accept=".xlsx,.csv,.gz,.txt,text/csv,application/gzip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={busy} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {error && <p className="text-sm font-medium text-red-600">{error}</p>}
          <p className="text-xs text-muted">
            Starting from scratch? <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={downloadTemplate}>Download the template</button>.
          </p>
        </div>
      )}

      {step === 1 && sheet && (
        <div className="space-y-5">
          {stationCol !== '' && stationValues.length > 1 && (
            <div className="rounded-2xl bg-amber-50 p-3 ring-1 ring-amber-200">
              <Field label={`This file has rows for ${stationValues.length} stations (column “${sheet.headers[Number(stationCol)]}”). Import only:`}>
                <Select value={stationVal} onChange={setStationVal} placeholder={`All ${sheet.rows.length} rows`}
                  options={stationValues.map(([v, n]) => ({ value: v, label: `${v || '(blank)'} — ${n} rows` }))} />
              </Field>
            </div>
          )}
          <div>
            <h3 className="mb-2 text-sm font-bold text-ink">Match the file’s columns to user fields</h3>
            <div className="divide-y divide-line rounded-2xl ring-1 ring-line">
              {FIELDS.map((f) => (
                <div key={f.key} className="grid grid-cols-1 gap-1.5 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-center sm:gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-ink">
                      {f.label}{f.required && <span className="text-red-600"> *</span>}
                      {f.kyc && <span className="ml-1.5 text-[11px] font-medium text-slate-400">KYC</span>}
                    </div>
                    {f.hint && <div className="text-xs text-muted">{f.hint}</div>}
                  </div>
                  <div className="min-w-0">
                    <Select value={map[f.key] ?? ''} onChange={(v) => setMap((m) => ({ ...m, [f.key]: v }))} placeholder="— not in file —" options={colOptions}
                      aria-label={`Column for ${f.label}`} />
                    {map[f.key] && preview.length > 0 && (
                      <div className="mt-1 truncate text-[11px] text-slate-500">e.g. {preview.map((r) => r.cells[Number(map[f.key])]).filter(Boolean).slice(0, 2).map((v) => (v.length > 30 ? `${v.slice(0, 30)}…` : v)).join(' · ') || '(blank)'}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {missing.length > 0 && <p className="mt-2 text-sm font-medium text-red-600">Choose a column for: {missing.map((f) => f.label).join(', ')}.</p>}
            {chosenRows.length > MAX_ROWS && <p className="mt-2 text-sm font-medium text-red-600">{chosenRows.length} rows: split the file into parts of {MAX_ROWS} or fewer.</p>}
          </div>
          <label className="flex items-start gap-3 rounded-2xl bg-slate-50 p-3">
            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} />
            <span className="text-sm">
              <span className="font-semibold text-ink">Update users that already exist</span>
              <span className="block text-xs text-muted">Matched by Employee ID. Off: they are skipped. Existing passwords are never changed.</span>
            </span>
          </label>
        </div>
      )}

      {step >= 2 && result && (
        <div className="space-y-4">
          <div className={`rounded-2xl p-3 text-sm ${step === 3 ? 'bg-green-50 text-green-800 ring-1 ring-green-200' : 'bg-brand-50 text-brand-800 ring-1 ring-brand-100'}`}>
            {step === 3 ? 'Import finished.' : 'Nothing has been saved yet. This is what the import will do:'}
          </div>
          <div className="grid grid-cols-4 gap-2 text-center">
            {[['New', result.created, 'text-green-700'], ['Updated', result.updated, 'text-brand-700'], ['Skipped', result.skipped, 'text-slate-600'], ['Errors', result.errors, 'text-red-600']].map(([l, n, c]) => (
              <div key={l} className="rounded-2xl bg-white p-2.5 ring-1 ring-line"><div className={`text-xl font-bold ${c}`}>{n}</div><div className="text-xs text-muted">{l}</div></div>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-ink">Rows</h3>
            <Select value={show} onChange={setShow} options={[{ value: 'problems', label: 'Errors, skips and notes' }, { value: 'all', label: 'All rows' }]} aria-label="Rows to show" />
          </div>
          <div className="max-h-[22rem] overflow-y-auto rounded-2xl ring-1 ring-line">
            {shownResults.length === 0 && <p className="p-4 text-center text-sm text-muted">Every row is fine.</p>}
            <ul className="divide-y divide-line">
              {shownResults.map((r) => (
                <li key={r.row} className="flex items-start gap-3 px-3 py-2.5">
                  <span className="w-10 shrink-0 pt-0.5 text-xs text-slate-400">#{r.row}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-ink">{r.name || '—'} <span className="font-normal text-slate-500">{r.emp_id}</span></div>
                    {r.messages.map((m) => <div key={m} className={`text-xs ${r.action === 'error' ? 'text-red-600' : 'text-slate-500'}`}>{m}</div>)}
                  </div>
                  <Badge tone={ACTION[r.action].tone}>{ACTION[r.action].text}</Badge>
                </li>
              ))}
            </ul>
          </div>
          {step === 2 && result.errors > 0 && <p className="text-xs text-muted">Rows with errors are left out; the rest can be imported now. Fix them in the file and import it again later — existing users are skipped.</p>}
        </div>
      )}
    </Dialog>
  );
}
