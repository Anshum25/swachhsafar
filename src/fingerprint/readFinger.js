// One finger read on the scanner and compared with the employee's registered templates on this device (works
// offline). Never throws: the answer is { status, ... } with status matched | mismatch | not_enrolled |
// wrong_matcher | unreadable | unreadable_template | error (then `code`, `message` and the scanner's own `detail`).
import { captureFinger, matchFinger } from './scanner.js';
import { decideFingerprint } from './fingerprintMatch.js';

// The phone holds no templates for this employee: ask the main database directly (registered after the
// last sync), and keep what comes back so the next scan works offline too. Offline, or not registered /
// not this user's staff on the server, it is null -- still "not registered", now for a checked reason.
async function fetchProfile({ api, store, employeeId }) {
  try {
    const profile = await api.get(`/users/${employeeId}/fingerprint/profile`);
    if (!profile?.fingers?.length) return null;
    await store.masters.saveFingerprintProfile(profile).catch(() => {});
    return profile;
  } catch {
    return null;
  }
}

export async function readFinger({ api, store, employeeId, threshold }) {
  try {
    const profile = await store.masters.getFingerprintProfile(employeeId)
      ?? await fetchProfile({ api, store, employeeId });
    if (!profile) return { status: 'not_enrolled' };
    const captured = await captureFinger({});
    const result = await matchFinger({ template: captured.template, profile });
    const decision = decideFingerprint({ result, profile, threshold });
    return { status: decision.matched ? 'matched' : decision.reason, ...decision, threshold };
  } catch (e) {
    return { status: 'error', code: e.code ?? null, message: e.message, detail: e.detail ?? null };
  }
}
