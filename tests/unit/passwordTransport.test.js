import { describe, expect, it } from 'vitest';
import { sealPassword, sealWithKey } from '../../src/security/passwordTransport.js';

const c = globalThis.crypto.subtle;
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const unb64url = (text) => new Uint8Array(Buffer.from(text, 'base64url'));

// A stand-in for the server (backend app/security/transport.py): a key pair, and the same decryption steps.
async function fakeServer() {
  const pair = await c.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const nonce = 'a'.repeat(16) + '0123456789abcdef';
  const key = { public_key: b64url(await c.exportKey('raw', pair.publicKey)), nonce, token: `${nonce}-1999999999-sig`, expires_in: 300 };
  async function open(envelope) {
    const [prefix, ...rest] = envelope.split('.');
    expect(prefix).toBe('enc1');
    const [token, epk, iv, ct] = rest;
    const peer = await c.importKey('raw', unb64url(epk), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = await c.deriveBits({ name: 'ECDH', public: peer }, pair.privateKey, 256);
    const hkdf = await c.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const t = new TextEncoder().encode(token);
    const aes = await c.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: t, info: new TextEncoder().encode('swachh-safar password transport v1') },
      hkdf, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    return new TextDecoder().decode(await c.decrypt({ name: 'AES-GCM', iv: unb64url(iv), additionalData: t }, aes, unb64url(ct)));
  }
  return { key, open };
}

const respond = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });

describe('password transport', () => {
  it('encrypts password + nonce; the readable password is nowhere in the request', async () => {
    const server = await fakeServer();
    const sealed = await sealWithKey(server.key, 'skydoT@5143s');
    expect(sealed).not.toContain('skydoT');
    expect(await server.open(sealed)).toBe(`skydoT@5143s${server.key.nonce}`);
    // A fresh ephemeral key and IV every time: the same password never looks the same twice.
    expect(await sealWithKey(server.key, 'skydoT@5143s')).not.toBe(sealed);
  });

  it('asks the server for a key', async () => {
    const server = await fakeServer();
    const sealed = await sealPassword('Secret-123', respond(200, server.key));
    expect(await server.open(sealed)).toBe(`Secret-123${server.key.nonce}`);
  });

  it('leaves an empty optional password empty, and falls back only for an older server', async () => {
    expect(await sealPassword('', respond(200, {}))).toBe('');
    expect(await sealPassword(null, respond(200, {}))).toBe(null);
    expect(await sealPassword('Secret-123', respond(404, {}))).toBe('Secret-123');
    await expect(sealPassword('Secret-123', respond(500, {}))).rejects.toMatchObject({ code: 'password_key_unavailable' });
    await expect(sealPassword('Secret-123', async () => { throw new TypeError('offline'); })).rejects.toMatchObject({ code: 'network_error' });
  });
});
