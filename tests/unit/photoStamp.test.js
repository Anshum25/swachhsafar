// What a captured photo says about where and when it was taken (src/utils/capture.js stampLines), and the
// address lookup behind it (src/services/geocode.js).
//
// A record's evidence is its coordinates. The address is a convenience for whoever reads the photo later,
// so every path here has to survive not having one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stampLines } from '../../src/utils/capture.js';
import { BUSY_RETRY_MS, _clearGeocodeCache, reverseGeocode } from '../../src/services/geocode.js';
import { reverseGeocodeOnDevice as reverseGeocodeInBrowser } from '../../src/services/osmGeocode.js';

// The browser Maps key is the fallback for the server lookup; the real one needs a referrer-restricted
// key and a loaded Maps JS API, neither of which exists in a unit test.
vi.mock('../../src/services/osmGeocode.js', () => ({ reverseGeocodeOnDevice: vi.fn(async () => null) }));

const AT = new Date('2026-11-16T09:30:00+05:30');
const FIX = { latitude: 23.259933, longitude: 77.412615, gps_accuracy_m: 12.4 };

describe('photo stamp', () => {
  it('shows the address first, with the coordinates and time under it', () => {
    const lines = stampLines({ ...FIX, address: 'Platform 1, Bhopal Junction, Madhya Pradesh 462001', at: AT });
    expect(lines[0]).toBe('Platform 1, Bhopal Junction, Madhya Pradesh 462001');
    expect(lines[1]).toContain('23.25993, 77.41262');
    expect(lines[1]).toContain('±12 m');
    expect(lines).toHaveLength(2);
  });

  it('says the address is pending rather than leaving the photo unexplained offline', () => {
    const lines = stampLines({ ...FIX, address: null, at: AT });
    expect(lines[0]).toContain('23.25993, 77.41262');
    expect(lines[1]).toContain('Address pending');
  });

  it('stamps nothing at all without a fix, instead of printing "undefined"', () => {
    expect(stampLines({})).toEqual([]);
    expect(stampLines()).toEqual([]);
    expect(stampLines({ address: 'Somewhere' })).toEqual([]);
  });

  it('leaves out an accuracy the device did not report', () => {
    expect(stampLines({ latitude: 1, longitude: 2, at: AT })[0]).not.toContain('±');
  });
});

describe('address lookup', () => {
  const api = (impl) => ({ get: impl, calls: 0 });
  beforeEach(() => {
    _clearGeocodeCache();
    vi.mocked(reverseGeocodeInBrowser).mockClear();
    vi.stubGlobal('navigator', { onLine: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks the server once for fixes within the same few metres', async () => {
    const calls = [];
    const fake = { get: async (path, q) => { calls.push([path, q]); return { address: 'Bhopal Junction', source: 'lookup' }; } };
    expect(await reverseGeocode(fake, FIX)).toBe('Bhopal Junction');
    expect(await reverseGeocode(fake, { ...FIX, latitude: 23.259939 })).toBe('Bhopal Junction');
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('/geo/reverse');
  });

  it('never throws: offline, an error, or no address at those coordinates', async () => {
    expect(await reverseGeocode(api(async () => { throw new Error('network'); }), FIX)).toBeNull();
    _clearGeocodeCache();
    expect(await reverseGeocode(api(async () => ({ address: null, source: 'disabled' })), FIX)).toBeNull();
    _clearGeocodeCache();
    expect(await reverseGeocode(null, FIX)).toBeNull();
    expect(await reverseGeocode(api(async () => ({})), {})).toBeNull();
  });

  it('does not call the server at all while the device is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    let called = false;
    expect(await reverseGeocode(api(async () => { called = true; return {}; }), FIX)).toBeNull();
    expect(called).toBe(false);
  });

  it('falls back to the device\'s own OpenStreetMap lookup when the server has no geocoding of its own', async () => {
    reverseGeocodeInBrowser.mockResolvedValueOnce('Platform 3, Bhopal Junction');
    const server = { get: async () => ({ address: null, source: 'disabled' }) };
    expect(await reverseGeocode(server, FIX)).toBe('Platform 3, Bhopal Junction');
    // Cached like any other answer: the browser key is not asked twice for the same platform.
    expect(await reverseGeocode(server, FIX)).toBe('Platform 3, Bhopal Junction');
    expect(reverseGeocodeInBrowser).toHaveBeenCalledTimes(1);
  });

  it('does not ask the browser when the server said there is nothing at those coordinates', async () => {
    expect(await reverseGeocode({ get: async () => ({ address: null, source: 'lookup' }) }, FIX)).toBeNull();
    expect(reverseGeocodeInBrowser).not.toHaveBeenCalled();
  });

  it('remembers "no address here" but retries after an outage', async () => {
    let n = 0;
    const flaky = { get: async () => { n += 1; return n === 1 ? { address: null, source: 'unavailable' } : { address: 'Found later', source: 'lookup' }; } };
    expect(await reverseGeocode(flaky, FIX)).toBeNull();
    expect(await reverseGeocode(flaky, FIX)).toBe('Found later'); // the outage was not cached
    expect(await reverseGeocode(flaky, FIX)).toBe('Found later'); // the answer was
    expect(n).toBe(2);
  });
  it('asks again while the server is busy, when the caller allows it', async () => {
    vi.useFakeTimers();
    try {
      const answers = [{ address: null, source: 'unavailable' }, { address: null, source: 'unavailable' }, { address: 'Bhopal Junction', source: 'lookup' }];
      let n = 0;
      const busy = { get: async () => { n += 1; return answers.shift(); } };
      const found = reverseGeocode(busy, FIX, { busyRetries: 3 });
      await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS * 2);
      expect(await found).toBe('Bhopal Junction');
      expect(n).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not repeat a request that failed outright (no network)', async () => {
    let n = 0;
    const down = { get: async () => { n += 1; throw new Error('network'); } };
    expect(await reverseGeocode(down, FIX, { busyRetries: 3 })).toBeNull();
    expect(n).toBe(1);
  });

  it('does not remember "no geocoder on the server": one may be switched on while the app is open', async () => {
    let n = 0;
    const server = { get: async () => { n += 1; return n === 1 ? { address: null, source: 'disabled' } : { address: 'Bhopal Junction', source: 'lookup' }; } };
    expect(await reverseGeocode(server, FIX)).toBeNull();
    expect(await reverseGeocode(server, FIX)).toBe('Bhopal Junction');
  });
});
