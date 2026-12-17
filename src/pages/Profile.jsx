// The signed-in user's profile (#/profile), its editing (#/profile/edit) and password change (#/profile/password).
// A Super Admin also sets their master password here (#/profile/master).
import { useState } from 'react';
import { ROLE_NAMES, useResource, useSession } from '../app/session.jsx';
import { navigate } from '../app/router.js';
import { useDivision } from '../app/division.jsx';
import { useNetworkStatus } from '../hooks/useNetworkStatus.js';
import PasswordInput from '../components/PasswordInput.jsx';
import { AlertIcon, CheckIcon, ChevronRightIcon, KeyIcon, LogoutIcon, ShieldIcon, Spinner, UserIcon, UserSolidIcon } from '../components/Icons.jsx';
import { DetailList, Field, PageHeader, Panel, Select, Tabs, fmtDate } from '../components/ui.jsx';
import { validatePassword } from '../utils/validation.js';
import { sealPassword } from '../security/passwordTransport.js';

const AUTH_MESSAGES = {
  wrong_password: 'Your current password is not correct.',
  login_locked: 'Too many attempts. Try again later.',
  rate_limited: 'Too many attempts. Try again later.',
  network_error: 'No connection. Changing your password needs internet.',
  password_unchanged: 'The new password must be different from the current one.',
  validation_error: 'Choose a stronger password (at least 8 characters).',
};

function ChangePassword() {
  const { changePassword } = useSession();
  const online = useNetworkStatus();
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [state, setState] = useState({ busy: false, error: null, done: false });
  const nextError = next ? validatePassword(next) : null;
  const confirmError = confirm && confirm !== next ? 'The two new passwords do not match.' : null;
  const ready = online && next && !nextError && confirm === next;

  async function submit(e) {
    e.preventDefault();
    setState({ busy: true, error: null, done: false });
    try {
      await changePassword(next);
      setNext(''); setConfirm('');
      setState({ busy: false, error: null, done: true });
    } catch (err) {
      setState({ busy: false, error: AUTH_MESSAGES[err.code] ?? err.message, done: false });
    }
  }

  return (
    <Panel className="mx-auto max-w-md">
      <div className="mb-4 flex items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-full bg-brand-100 text-brand-700"><KeyIcon className="h-5 w-5" /></span>
        <div><h2 className="text-[15px] font-bold text-ink">Set a new password</h2><p className="text-xs text-muted">Use at least 8 characters.</p></div>
      </div>
      <form onSubmit={submit} className="space-y-4">
        {!online && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">Changing your password needs internet.</p>}
        <PasswordInput label="New password" value={next} onChange={setNext} error={nextError} showStrength />
        <PasswordInput label="Confirm new password" value={confirm} onChange={setConfirm} error={confirmError} placeholder="Repeat the new password" />
        {state.error && <p className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800" role="alert"><AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />{state.error}</p>}
        {state.done && <p className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status"><CheckIcon className="h-4 w-4" />Password changed. You stay signed in here; other devices signed in as you have been signed out.</p>}
        <button type="submit" className="btn-primary w-full" disabled={!ready || state.busy}>{state.busy && <Spinner />} Update password</button>
      </form>
    </Panel>
  );
}


const SUPER_ADMIN = 1;
const MASTER_MESSAGES = {
  ...AUTH_MESSAGES,
  weak_password: 'Use at least 8 characters with a letter and a number.',
  password_unchanged: 'The master password must be different from your own password.',
  network_error: 'No connection. The master password needs internet.',
};

// The Super Admin's master password (GET/PUT /auth/master-password, POST .../remove): with any other employee's
// username at the sign-in screen, it opens their account. Never shown back; set, changed or removed with the
// Super Admin's own password. Every sign-in with it is recorded under Security events.
function MasterPassword() {
  const { api } = useSession();
  const online = useNetworkStatus();
  const status = useResource('/auth/master-password');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [state, setState] = useState({ busy: false, error: null, done: '' });
  const isSet = !!status.data?.set;
  const nextError = next ? validatePassword(next) : null;
  const confirmError = confirm && confirm !== next ? 'The two passwords do not match.' : null;
  const ready = online && current && next && !nextError && confirm === next;

  async function run(call, done) {
    setState({ busy: true, error: null, done: '' });
    try {
      await call();
      setCurrent(''); setNext(''); setConfirm('');
      setState({ busy: false, error: null, done });
      status.reload();
    } catch (err) {
      setState({ busy: false, error: MASTER_MESSAGES[err.code] ?? err.message, done: '' });
    }
  }
  const save = (e) => {
    e.preventDefault();
    run(async () => api.put('/auth/master-password', { current_password: await sealPassword(current), new_password: await sealPassword(next) }),
      isSet ? 'Master password changed. The old one no longer works.' : 'Master password set.');
  };
  const remove = () => {
    if (!current) { setState({ busy: false, error: 'Type your own current password to remove it.', done: '' }); return; }
    if (!window.confirm('Remove the master password? Nobody can sign in with it after this.')) return;
    run(async () => api.post('/auth/master-password/remove', { current_password: await sealPassword(current) }), 'Master password removed.');
  };

  return (
    <Panel className="mx-auto max-w-md">
      <div className="mb-4 flex items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-full bg-brand-100 text-brand-700"><ShieldIcon className="h-5 w-5" /></span>
        <div>
          <h2 className="text-[15px] font-bold text-ink">Master password</h2>
          <p className="text-xs text-muted" data-testid="master-status">
            {status.loading ? 'Checking…' : isSet ? `Set${status.data.set_at ? ` on ${fmtDate(status.data.set_at)}` : ''}` : 'Not set'}
          </p>
        </div>
      </div>
      <p className="mb-4 rounded-xl bg-brand-50 px-3 py-2 text-xs text-brand-900 ring-1 ring-brand-100">
        On the sign-in screen, type any employee&apos;s username (or Employee ID) with this password to open their account.
        It does not open another Super Admin. Every such sign-in is recorded under Security events. Keep it secret.
      </p>
      <form onSubmit={save} className="space-y-4">
        {!online && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">The master password needs internet.</p>}
        <PasswordInput label="Your own current password" value={current} onChange={setCurrent} placeholder="Proves it is you" />
        <PasswordInput label={isSet ? 'New master password' : 'Master password'} value={next} onChange={setNext} error={nextError} showStrength />
        <PasswordInput label="Confirm master password" value={confirm} onChange={setConfirm} error={confirmError} placeholder="Repeat it" />
        {state.error && <p className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800" role="alert"><AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />{state.error}</p>}
        {state.done && <p className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status"><CheckIcon className="h-4 w-4" />{state.done}</p>}
        <button type="submit" className="btn-primary w-full" disabled={!ready || state.busy}>{state.busy && <Spinner />} {isSet ? 'Change master password' : 'Set master password'}</button>
        {isSet && (
          <button type="button" className="btn-secondary w-full text-red-600" disabled={!online || state.busy} onClick={remove}>Remove master password</button>
        )}
      </form>
    </Panel>
  );
}

const GENDERS = [{ value: 'M', label: 'Male' }, { value: 'F', label: 'Female' }, { value: 'O', label: 'Other' }];
const LANGS = [{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी (Hindi)' }];
const PROFILE_MESSAGES = {
  ...AUTH_MESSAGES,
  network_error: 'No connection. Saving your profile needs internet.',
  conflict: 'That email or mobile number is already used by another account.',
};

// Personal details kept with the employee record (GET /users/{id}/kyc). None yet is a normal answer.
function usePersonal(userId) {
  const res = useResource(userId ? `/users/${userId}/kyc` : null);
  const missing = res.error && (res.error.status === 404 || res.error.code === 'not_found');
  return { ...res, data: missing ? {} : res.data, error: missing ? null : res.error };
}

// The person edits their own name, language, contact and personal details (PATCH /auth/me). The sign-in
// email and mobile are credentials: changing either asks for the current password, as the server does.
// Role, station, employee ID and ID documents are changed by an administrator.
function EditProfile() {
  const { user, api, reload } = useSession();
  const online = useNetworkStatus();
  const personal = usePersonal(user.id);
  const start = {
    name: user.name ?? '', name_hindi: user.name_hindi ?? '', gender: user.gender ?? '', lang: user.lang ?? 'en',
    email: user.email ?? '', mobile: user.mobile ?? '',
    father_name: personal.data?.father_name ?? '', birth_date: personal.data?.birth_date ?? '',
    education: personal.data?.education ?? '', address: personal.data?.address ?? '',
  };
  const [edits, setEdits] = useState({});
  const [password, setPassword] = useState('');
  const [state, setState] = useState({ busy: false, error: null, done: false });
  const f = { ...start, ...edits };
  const set = (k) => (v) => { setEdits((e) => ({ ...e, [k]: typeof v === 'string' ? v : v.target.value })); setState((s) => ({ ...s, done: false })); };
  const changed = Object.keys(edits).filter((k) => (edits[k] ?? '') !== (start[k] ?? ''));
  const credentials = changed.filter((k) => k === 'email' || k === 'mobile');
  const mobileError = f.mobile && !/^[6-9][0-9]{9}$/.test(f.mobile) ? 'Enter a 10-digit mobile number.' : null;
  const emailError = f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email) ? 'Enter a valid email address.' : null;
  const nameError = !f.name.trim() || f.name.trim().length < 2 ? 'Enter your name.' : null;
  const ready = online && changed.length > 0 && !mobileError && !emailError && !nameError && (!credentials.length || password);

  async function submit(e) {
    e.preventDefault();
    if (!ready) return;
    setState({ busy: true, error: null, done: false });
    const body = Object.fromEntries(changed.map((k) => [k, f[k].trim() === '' ? null : f[k].trim()]));
    if (credentials.length) body.current_password = password;
    try {
      await api.patch('/auth/me', body);
      await reload?.();
      personal.reload?.();
      setEdits({});
      setPassword('');
      setState({ busy: false, error: null, done: true });
    } catch (err) {
      const code = err.status === 409 ? 'conflict' : err.code;
      setState({ busy: false, error: PROFILE_MESSAGES[code] ?? err.message, done: false });
    }
  }

  return (
    <Panel className="mx-auto max-w-md">
      <div className="mb-4 flex items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-full bg-brand-100 text-brand-700"><UserIcon className="h-5 w-5" /></span>
        <div><h2 className="text-[15px] font-bold text-ink">Edit profile</h2><p className="text-xs text-muted">Role, station and employee ID are changed by your administrator.</p></div>
      </div>
      <form onSubmit={submit} className="space-y-3">
        {!online && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">Saving your profile needs internet.</p>}
        <Field label="Name" error={edits.name !== undefined ? nameError : null}><input className="input" value={f.name} onChange={set('name')} maxLength={100} autoComplete="name" /></Field>
        <Field label="Name in Hindi (optional)"><input className="input" value={f.name_hindi} onChange={set('name_hindi')} maxLength={100} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Gender"><Select value={f.gender} onChange={set('gender')} placeholder="Not set" options={GENDERS} /></Field>
          <Field label="App language"><Select value={f.lang} onChange={set('lang')} options={LANGS} /></Field>
        </div>

        <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted">Sign-in details</p>
        <Field label="Email" error={emailError}><input className="input" type="email" value={f.email} onChange={set('email')} autoComplete="email" /></Field>
        <Field label="Mobile" error={mobileError}><input className="input" inputMode="numeric" maxLength={10} value={f.mobile} onChange={(e) => set('mobile')(e.target.value.replace(/\D/g, ''))} autoComplete="tel-national" /></Field>
        {credentials.length > 0 && (
          <div className="rounded-xl bg-brand-50/60 p-3">
            <p className="mb-2 text-xs text-slate-600">You sign in with your {credentials.join(' and ')}, so confirm it is you.</p>
            <PasswordInput label="Current password" value={password} onChange={setPassword} autoComplete="current-password" placeholder="Your current password" />
          </div>
        )}

        <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted">Personal details</p>
        <Field label="Father's name"><input className="input" value={f.father_name} onChange={set('father_name')} maxLength={100} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date of birth"><input className="input" type="date" value={f.birth_date} onChange={set('birth_date')} /></Field>
          <Field label="Education"><input className="input" value={f.education} onChange={set('education')} maxLength={100} /></Field>
        </div>
        <Field label="Address"><textarea className="input h-20 py-3" value={f.address} onChange={set('address')} maxLength={1000} autoComplete="street-address" /></Field>

        {state.error && <p className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800" role="alert"><AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />{state.error}</p>}
        {state.done && <p className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status"><CheckIcon className="h-4 w-4" />Profile saved.</p>}
        <button type="submit" className="btn-primary w-full" disabled={!ready || state.busy}>{state.busy && <Spinner />} Save profile</button>
      </form>
    </Panel>
  );
}

export default function Profile({ parts = [] }) {
  const { user, signOut } = useSession();
  const { divisions } = useDivision();
  const superAdmin = user.role_id === SUPER_ADMIN;
  const tab = parts[0] === 'password' ? 'password' : parts[0] === 'edit' ? 'edit' : parts[0] === 'master' && superAdmin ? 'master' : 'profile';
  const personal = usePersonal(tab === 'profile' ? user.id : null).data ?? {};
  const TITLES = { profile: 'User Profile', edit: 'Edit Profile', password: 'Change Password', master: 'Master Password' };
  return (
    <>
      <PageHeader title={TITLES[tab]} back={tab === 'profile' ? '#/' : '#/profile'} />
      <div className="mx-auto max-w-md">
        <Tabs value={tab} onChange={(v) => navigate(v === 'profile' ? '/profile' : `/profile/${v}`)}
          tabs={[{ value: 'profile', label: 'Profile' }, { value: 'edit', label: 'Edit' }, { value: 'password', label: 'Password' },
            ...(superAdmin ? [{ value: 'master', label: 'Master' }] : [])]} />
      </div>
      {tab === 'master' ? <MasterPassword /> : tab === 'password' ? <ChangePassword /> : tab === 'edit' ? <EditProfile /> : (
        <div className="mx-auto max-w-md space-y-3">
          <Panel>
            <div className="mb-4 flex flex-col items-center text-center">
              <span className="grid h-20 w-20 place-items-center rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-[0_8px_20px_rgba(7,89,214,0.3)]"><UserSolidIcon className="h-10 w-10" /></span>
              <p className="mt-3 max-w-full truncate text-lg font-bold text-ink">{user.name}</p>
              <p className="text-sm text-muted">{ROLE_NAMES[user.role_id]} · {user.emp_id}</p>
            </div>
            <DetailList items={[
              ['Employee ID', user.emp_id],
              ['Username', user.username],
              ['Role', ROLE_NAMES[user.role_id]],
              ['Email', user.email],
              ['Mobile', user.mobile],
              ['Designation', user.designation],
              ['Divisions', divisions.map((d) => d.name).join(', ')],
              ...[
                ["Father's name", personal.father_name],
                ['Date of birth', personal.birth_date ? fmtDate(personal.birth_date) : null],
                ['Education', personal.education],
                ['Address', personal.address],
              ].filter(([, v]) => v),
            ]} />
          </Panel>
          <div className="card divide-y divide-line/70 p-1.5">
            <a href="#/profile/edit" className="flex min-h-12 items-center gap-3.5 rounded-xl px-3 text-[15px] font-semibold text-ink hover:bg-brand-50">
              <UserIcon className="h-5 w-5 text-brand-700" /><span className="flex-1">Edit Profile</span><ChevronRightIcon className="h-5 w-5 text-slate-400" />
            </a>
            <a href="#/profile/password" className="flex min-h-12 items-center gap-3.5 rounded-xl px-3 text-[15px] font-semibold text-ink hover:bg-brand-50">
              <KeyIcon className="h-5 w-5 text-brand-700" /><span className="flex-1">Change Password</span><ChevronRightIcon className="h-5 w-5 text-slate-400" />
            </a>
            {superAdmin && (
              <a href="#/profile/master" className="flex min-h-12 items-center gap-3.5 rounded-xl px-3 text-[15px] font-semibold text-ink hover:bg-brand-50">
                <ShieldIcon className="h-5 w-5 text-brand-700" /><span className="flex-1">Master Password</span><ChevronRightIcon className="h-5 w-5 text-slate-400" />
              </a>
            )}
            <button type="button" onClick={signOut} className="flex min-h-12 w-full items-center gap-3.5 rounded-xl px-3 text-left text-[15px] font-semibold text-ink hover:bg-red-50 hover:text-red-700">
              <LogoutIcon className="h-5 w-5" /><span className="flex-1">Logout</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
