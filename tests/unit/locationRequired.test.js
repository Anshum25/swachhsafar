import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decide } from '../../src/security/policy.js';
import { createLocationGuard } from '../../src/security/location.js';

const policy = { gps_enforced: true, gps_block_app: false, gps_max_accuracy_m: 100, gps_max_age_seconds: 120, vpn_policy: 'off' };
const loc = (code) => ({ evaluate: () => ({ ok: code === 'ok', code }), getState: () => ({ suspicious: null }) });
const network = { vpn: false, check: 'server' };

describe('location is required to use the app', () => {
  it.each(['gps_disabled', 'location_denied'])('%s closes the app even without gps_block_app', (code) => {
    const d = decide('app', { policy, location: loc(code), network });
    expect(d.allowed).toBe(false);
    expect(d.blockers).toEqual([code]);
  });

  it.each(['location_inaccurate', 'location_stale', 'location_timeout', 'location_pending'])('%s leaves the app open without gps_block_app', (code) => {
    expect(decide('app', { policy, location: loc(code), network }).allowed).toBe(true);
  });

  it('softer problems still close the app when the division sets gps_block_app', () => {
    expect(decide('app', { policy: { ...policy, gps_block_app: true }, location: loc('location_stale'), network }).blockers).toEqual(['location_stale']);
  });

  it('an imprecise fix never blocks: captures go ahead and it is stored as a warning', () => {
    const capture = decide('location', { policy: { ...policy, gps_block_app: true }, location: loc('location_inaccurate'), network });
    expect(capture).toEqual({ allowed: true, blockers: [], warnings: ['location_inaccurate'] });
    expect(decide('app', { policy: { ...policy, gps_block_app: true }, location: loc('location_inaccurate'), network }).allowed).toBe(true);
  });

  it('nothing is blocked when GPS is not enforced', () => {
    expect(decide('app', { policy: { ...policy, gps_enforced: false }, location: loc('gps_disabled'), network }).allowed).toBe(true);
  });
});

describe('location guard refresh', () => {
  // As on Node 20 (CI) and any runtime without a navigator: the guard must not depend on one.
  beforeEach(() => { vi.stubGlobal('navigator', undefined); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('shares one request between concurrent refreshes', async () => {
    let resolve;
    const geo = { getCurrentPosition: vi.fn((ok) => { resolve = ok; }), watchPosition: vi.fn(() => 1), clearWatch: vi.fn() };
    const guard = createLocationGuard({ geo });
    const a = guard.refresh();
    const b = guard.refresh({ prompt: false });
    await Promise.resolve(); await Promise.resolve();
    expect(geo.getCurrentPosition).toHaveBeenCalledTimes(1);
    resolve({ coords: { latitude: 19, longitude: 72.8, accuracy: 10 }, timestamp: Date.now() });
    const [fa, fb] = await Promise.all([a, b]);
    expect(fa).toBe(fb);
    expect(fa.latitude).toBe(19);
  });

  it('a background check on Android never asks for permission', async () => {
    const native = {
      getLocationStatus: vi.fn(async () => ({ permission: 'denied', servicesEnabled: true })),
      requestLocationPermission: vi.fn(async () => ({ permission: 'granted' })),
    };
    globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { SwachhSecurity: native } };
    try {
      const guard = createLocationGuard();
      expect(await guard.refresh({ prompt: false })).toBeNull();
      expect(native.requestLocationPermission).not.toHaveBeenCalled();
      expect(guard.evaluate().code).toBe('location_denied');
    } finally {
      delete globalThis.Capacitor;
    }
  });

  it('switched-off location on Android is reported as gps_disabled', async () => {
    const native = { getLocationStatus: vi.fn(async () => ({ permission: 'granted', servicesEnabled: false })) };
    globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { SwachhSecurity: native } };
    try {
      const guard = createLocationGuard();
      await guard.refresh({ prompt: false });
      expect(guard.evaluate().code).toBe('gps_disabled');
    } finally {
      delete globalThis.Capacitor;
    }
  });
});

describe('captureFix (screens use the background fix)', async () => {
  const { captureFix } = await import('../../src/utils/capture.js');
  const guardWith = ({ fix = null, fresh = null, error = null, permission = 'granted' } = {}) => {
    let state = { fix, error, permission };
    return {
      getState: () => state,
      getPolicy: () => ({ gps_max_age_seconds: 120 }),
      refresh: vi.fn(async () => { if (fresh) state = { ...state, fix: fresh }; return fresh; }),
    };
  };
  const now = 1_000_000_000_000;

  it('uses a recent background fix without asking again', async () => {
    const g = guardWith({ fix: { latitude: 1, longitude: 2, accuracy: 8, timestamp: now - 5000 } });
    const f = await captureFix(g, { now: () => now });
    expect(f).toMatchObject({ location_status: 'ok', latitude: 1, longitude: 2, gps_accuracy_m: 8 });
    expect(g.refresh).not.toHaveBeenCalled();
  });

  it('asks for a fresh fix, silently, when the background one is old', async () => {
    const g = guardWith({ fix: { latitude: 1, longitude: 2, accuracy: 8, timestamp: now - 60_000 }, fresh: { latitude: 3, longitude: 4, accuracy: 5, timestamp: now } });
    expect(await captureFix(g, { now: () => now })).toMatchObject({ latitude: 3 });
    expect(g.refresh).toHaveBeenCalledWith({ prompt: false });
  });

  it('reports denied / unavailable when there is no usable fix', async () => {
    expect(await captureFix(guardWith({ error: 'denied', permission: 'denied' }), { now: () => now, timeout: 10 })).toEqual({ location_status: 'denied' });
    expect(await captureFix(guardWith({ fix: { latitude: 1, longitude: 2, timestamp: now - 600_000 } }), { now: () => now, timeout: 10 })).toEqual({ location_status: 'unavailable' });
  });
});
