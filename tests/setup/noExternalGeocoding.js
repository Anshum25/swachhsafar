// Unit tests never reach the real OpenStreetMap geocoders (src/services/osmGeocode.js): a request to them is
// answered as if the network were down, so a test whose fake server says "no geocoder" gets no address
// instead of a real one from the internet. A test that wants an answer stubs fetch itself (vi.stubGlobal).
const BLOCKED = /^https:\/\/(nominatim\.openstreetmap\.org|photon\.komoot\.io)\//;
const realFetch = globalThis.fetch;
if (typeof realFetch === 'function') {
  globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input?.url ?? String(input);
    if (BLOCKED.test(url)) return Promise.reject(new TypeError('fetch failed (blocked in unit tests)'));
    return realFetch(input, init);
  };
}
