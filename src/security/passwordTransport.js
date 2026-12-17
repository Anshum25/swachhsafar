// Passwords leave this device encrypted, never as readable text in the request (backend app/security/transport.py).
//
// The older system's idea: append md5(random) to the password and strip it on the server. Here the server issues
// that random value (`nonce`, 32 hex characters, usable once), and password + nonce is encrypted to the server's
// public key: ECDH P-256 with a key pair made for this one request, HKDF-SHA-256, AES-256-GCM. The request then
// carries `enc1.<token>.<key>.<iv>.<ciphertext>`, which reads as nothing in developer tools or a proxy log and
// is refused if sent a second time.
import { API_BASE } from '../services/apiClient.js';

const DEMO_MODE = import.meta.env?.VITE_DEMO_MODE === 'true'; // as services/demoApi.js: no server to ask

const HKDF_INFO = new TextEncoder().encode('swachh-safar password transport v1');

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (text) => {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

const subtle = () => globalThis.crypto?.subtle;

export async function fetchPasswordKey(fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`${API_BASE}/auth/password-key`, { headers: { Accept: 'application/json' } });
  } catch {
    throw Object.assign(new Error('Cannot reach the Swachh Safar server. Check the connection.'), { code: 'network_error', status: 0 });
  }
  if (res.status === 404) return null; // a server from before encrypted passwords
  if (!res.ok) throw Object.assign(new Error('Could not prepare the sign-in. Try again.'), { code: 'password_key_unavailable', status: res.status });
  return res.json();
}

// Encrypts `password` (with the key's nonce appended) for the server. Exported for tests.
export async function sealWithKey(key, password) {
  const c = subtle();
  const enc = new TextEncoder();
  const token = enc.encode(key.token);
  const server = await c.importKey('raw', unb64url(key.public_key), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const eph = await c.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const shared = await c.deriveBits({ name: 'ECDH', public: server }, eph.privateKey, 256);
  const hkdf = await c.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const aes = await c.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: token, info: HKDF_INFO }, hkdf,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await c.encrypt({ name: 'AES-GCM', iv, additionalData: token }, aes, enc.encode(password + key.nonce));
  const epk = await c.exportKey('raw', eph.publicKey);
  return `enc1.${key.token}.${b64url(epk)}.${b64url(iv)}.${b64url(ct)}`;
}

// The value to send in place of `password`. Empty stays empty (an optional field left blank). The plain password
// is sent only where encryption cannot happen: a browser without Web Crypto (a page on plain http, not
// localhost) or a server that does not offer it yet; the server can be set to refuse those.
export async function sealPassword(password, fetchImpl = fetch) {
  if (!password || DEMO_MODE) return password;
  if (!subtle()) return password;
  const key = await fetchPasswordKey(fetchImpl);
  if (!key) return password;
  return sealWithKey(key, password);
}
