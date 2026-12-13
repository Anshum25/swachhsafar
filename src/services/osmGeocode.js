// Reverse geocoding straight from the device (Android app / browser), on OpenStreetMap data, with no key.
//
// The fallback for our server's lookup (src/services/geocode.js) when the server has geocoding switched off
// or its providers are busy or down. It replaces the Google Maps JS geocoder, which is switched off while
// the Maps billing account is overdue (src/services/googleMaps.js is no longer imported anywhere).
//
//   1. Nominatim  https://nominatim.openstreetmap.org/reverse?format=json&lat=..&lon=..&zoom=16&addressdetails=1
//   2. Photon     https://photon.komoot.io/reverse?lat=..&lon=..   (komoot; asked only when Nominatim fails)
//
// Both are free public services with fair-use limits (Nominatim: at most one request a second), so this
// device asks Nominatim at most once a second and skips straight to Photon inside that gap. Best effort
// throughout: resolves to an address string or null, never throws, and gives up on a slow answer.

export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/reverse';
export const PHOTON_URL = 'https://photon.komoot.io/reverse';
const NOMINATIM_GAP_MS = 1000;
const BACKOFF_MS = 60_000; // a provider that failed is left alone this long

let nominatimLast = 0;
const downUntil = { nominatim: 0, photon: 0 };

async function getJson(url, timeoutMs) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller?.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const clean = (s) => (typeof s === 'string' && s.trim() ? s.trim() : null);

// undefined = this provider could not answer (try the next); null = it answered "nothing here".
async function fromNominatim(latitude, longitude, timeoutMs) {
  const now = Date.now();
  if (now < downUntil.nominatim || now - nominatimLast < NOMINATIM_GAP_MS) return undefined;
  nominatimLast = now;
  const params = new URLSearchParams({
    format: 'json', lat: String(latitude), lon: String(longitude), zoom: '16', addressdetails: '1', 'accept-language': 'en',
  });
  try {
    const data = await getJson(`${NOMINATIM_URL}?${params}`, timeoutMs);
    if (data?.error) return null; // "Unable to geocode": the sea, say
    return clean(data?.display_name);
  } catch {
    downUntil.nominatim = Date.now() + BACKOFF_MS;
    return undefined;
  }
}

// A Photon feature's properties as one address line, most specific first, without repeats.
export function photonAddress(props = {}) {
  const street = [props.housenumber, props.street].filter(Boolean).join(' ');
  const parts = [props.name, street, props.locality, props.district, props.city, props.county, props.state,
    props.postcode, props.country];
  const seen = [];
  for (const part of parts) {
    const text = part == null ? '' : String(part).trim();
    if (text && !seen.includes(text)) seen.push(text);
  }
  return seen.length ? seen.join(', ') : null;
}

async function fromPhoton(latitude, longitude, timeoutMs) {
  if (Date.now() < downUntil.photon) return undefined;
  const params = new URLSearchParams({ lat: String(latitude), lon: String(longitude), lang: 'en', limit: '1' });
  try {
    const data = await getJson(`${PHOTON_URL}?${params}`, timeoutMs);
    const first = (data?.features ?? [])[0];
    return first ? photonAddress(first.properties) : null;
  } catch {
    downUntil.photon = Date.now() + BACKOFF_MS;
    return undefined;
  }
}

/** The address of a fix from OpenStreetMap (Nominatim, then Photon), or null. Never throws. */
export async function reverseGeocodeOnDevice({ latitude, longitude } = {}, { timeoutMs = 6000 } = {}) {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return null;
  if (typeof fetch !== 'function') return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const first = await fromNominatim(latitude, longitude, timeoutMs);
  if (first !== undefined) return first;
  const second = await fromPhoton(latitude, longitude, timeoutMs);
  return second ?? null;
}

export const _resetOsmGeocode = () => { nominatimLast = 0; downUntil.nominatim = 0; downUntil.photon = 0; }; // tests only
