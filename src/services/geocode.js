// The street address of a GPS fix, for the stamp on a captured photo.
//
// Convenience, never evidence: the record stores coordinates, and the address is what a reviewer reads
// instead of two numbers. Offline — which is most of the time in this app — there is no address, and
// nothing about saving a record changes.
//
// The lookup goes through our own server (GET /geo/reverse) first, so the geocoding key stays there and
// staff coordinates are not handed to a third party by every phone in the field. When the server has no
// geocoding provider configured (or its providers are down), the device asks OpenStreetMap itself
// (Nominatim, then Photon: src/services/osmGeocode.js), so the photo still carries a place name instead of
// two numbers.
//
// The Google Maps JS geocoder used to be that fallback; it is switched off while the Maps billing account is
// overdue. To bring it back: import { reverseGeocodeInBrowser } from './googleMaps.js' and call it below.
// import { reverseGeocodeInBrowser } from './googleMaps.js';
import { reverseGeocodeOnDevice } from './osmGeocode.js';

// Fixes within ~11 m share an answer, matching the server's own rounding: a shift photographed on one
// platform asks once. Kept for the life of the page.
const PRECISION = 4;
const cache = new Map();
const key = (lat, lon) => `${lat.toFixed(PRECISION)},${lon.toFixed(PRECISION)}`;

// How long to wait before asking again when the server said it was busy. Its OpenStreetMap lookup takes one
// request a second for the whole server and answers "unavailable" at once inside that gap (backend
// providers/external.py NominatimGeocoder), so a phone sending a backlog of offline photos would otherwise
// get no address for most of them.
export const BUSY_RETRY_MS = 1200;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Resolves to an address string, or null when there is none to be had (offline, provider off or down,
// nothing at those coordinates). Never throws and never blocks the caller for long.
// `busyRetries`: how many more times to ask, BUSY_RETRY_MS apart, while the server answers "unavailable".
// A request that fails outright (no network) is not repeated.
export async function reverseGeocode(api, { latitude, longitude } = {}, { signal, busyRetries = 0 } = {}) {
  if (api == null || typeof latitude !== 'number' || typeof longitude !== 'number') return null;
  const k = key(latitude, longitude);
  if (cache.has(k)) return cache.get(k);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  let source = 'unavailable';
  let address = null;
  for (let attempt = 0; ; attempt += 1) {
    let answered = false;
    try {
      const res = await api.get('/geo/reverse', { lat: latitude.toFixed(PRECISION), lon: longitude.toFixed(PRECISION) });
      answered = true;
      source = res?.source ?? 'unavailable';
      address = typeof res?.address === 'string' && res.address.trim() ? res.address.trim() : null;
    } catch {
      if (signal?.aborted) return null;
    }
    if (!answered || source !== 'unavailable' || attempt >= busyRetries) break;
    await pause(BUSY_RETRY_MS);
    if (signal?.aborted) return null;
  }
  // The server answered with a place: done. 'disabled' (no key there) and 'unavailable' (provider down,
  // or the call itself failed) fall through to the device's own OpenStreetMap lookup; 'lookup'/'cache' with no address means
  // there is genuinely nothing at those coordinates, so asking again would only waste a call.
  if (!address && (source === 'disabled' || source === 'unavailable')) {
    address = await reverseGeocodeOnDevice({ latitude, longitude });
    // address = await reverseGeocodeInBrowser({ latitude, longitude }); // Google: off (billing)
    if (address) {
      cache.set(k, address);
      return address;
    }
  }
  // A "no address here" answer is worth remembering; an outage is not, so it can be retried later. Nor is
  // "disabled": the server may be given a geocoder while the app stays open, and a remembered null would
  // keep every photo at those coordinates on "Address pending" until the app is restarted.
  if (source === 'lookup' || source === 'cache') cache.set(k, address);
  return address;
}

export const _clearGeocodeCache = () => cache.clear(); // tests only
