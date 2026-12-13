// DISABLED (Dec 2026): Google Maps is switched off while its billing account is overdue. Nothing imports
// this module any more, so the build leaves it out and Google is never contacted. Reverse geocoding uses
// OpenStreetMap (src/services/osmGeocode.js, Nominatim then Photon) and the capture map is OpenStreetMap's
// embed (src/components/LocationMap.jsx). Kept as is, with its tests, to switch back on.
//
// The Google Maps JavaScript API, loaded in the browser and only when a map is actually shown.
//
// Why in the browser and not through our server, as reverse geocoding is: the key issued for this app is a
// browser key restricted by HTTP referrer (ehk.itfarmer.in), which is exactly how the Maps JS API is meant
// to be keyed -- a referrer-restricted key is refused when it is used from a server (REQUEST_DENIED). The
// restriction is what keeps the key from being used elsewhere, so the key living in the bundle is expected.
//
// Everything here is best effort. This app is offline first: with no key, no network, a blocked script or a
// referrer the key does not allow, load() resolves to null, and every caller falls back to showing the
// coordinates on their own. Nothing about capturing or saving a record depends on a map.

export const MAPS_KEY = import.meta.env?.VITE_GOOGLE_MAPS_API_KEY ?? '';
// `region`/`language` bias place names and addresses to India (the same bias the server geocoder uses).
const REGION = import.meta.env?.VITE_GOOGLE_MAPS_REGION ?? 'IN';
const LANGUAGE = import.meta.env?.VITE_GOOGLE_MAPS_LANGUAGE ?? 'en-IN';
const LOAD_TIMEOUT_MS = 12_000;

export const mapsConfigured = () => !!MAPS_KEY;

let loading = null;
// Set when Google reports the key itself was refused (bad key, referrer not allowed, billing off). The
// script stays loaded but every map would render as an error tile, so callers show coordinates instead.
//
// Google calls gm_authFailure *after* the load callback has already run, so this cannot be checked once at
// load time and forgotten: a map is built, and only then does the refusal arrive. Listeners are told when
// it does, so the map can take itself away instead of leaving Google's "this page can't load Google Maps
// correctly" overlay in the middle of the attendance dialog.
let authFailed = false;
const authListeners = new Set();

export const mapsAuthFailed = () => authFailed;

/** Calls `fn` if (or when) Google refuses the key. Returns an unsubscribe function. */
export function onMapsAuthFailure(fn) {
  if (authFailed) {
    fn();
    return () => {};
  }
  authListeners.add(fn);
  return () => authListeners.delete(fn);
}

// Also called by a map that saw Google's error box without a gm_authFailure call (components/LocationMap.jsx).
export function markMapsRefused() {
  if (!authFailed) failAuth();
}

function failAuth() {
  authFailed = true;
  for (const fn of [...authListeners]) {
    authListeners.delete(fn);
    try { fn(); } catch { /* a listener that throws must not stop the others */ }
  }
}

/**
 * Resolves with the `google.maps` namespace, or null when it cannot be had. Loads the script once per
 * page; concurrent and later callers share the same promise. Never throws.
 */
// Google reports every refusal of the key on the console ("Google Maps JavaScript API error:
// RefererNotAllowedMapError", ApiNotActivatedMapError, BillingNotEnabledMapError, InvalidKeyMapError...), but calls
// gm_authFailure for only some of them: in the Android app (https://localhost, not on the key's referrer list) the
// map showed "This page can't load Google Maps correctly" with no callback (12 Dec 2026). So the console is
// watched too (wrapped once, unless something replaced the wrapper since); whatever is logged still reaches it.
export const isMapsError = (args) => args.some((a) => /Google Maps JavaScript API error/i.test(String(a?.message ?? a ?? '')));
function watchConsole() {
  if (typeof console === 'undefined' || typeof console.error !== 'function' || console.error.swachhMaps) return;
  const original = console.error;
  const wrapper = (...args) => {
    try { if (!authFailed && isMapsError(args)) failAuth(); } catch { /* never break logging */ }
    return original.apply(console, args);
  };
  wrapper.swachhMaps = true;
  console.error = wrapper;
}

export function loadGoogleMaps() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.resolve(null);
  watchConsole();
  // Armed before anything else, and on every path: a key can be refused for an API that was already
  // loaded (by an earlier map, or by anything else on the page), and that refusal has to reach us too.
  window.gm_authFailure = failAuth;
  if (window.google?.maps) return Promise.resolve(authFailed ? null : window.google.maps);
  if (loading) return loading;
  if (!MAPS_KEY) return Promise.resolve(null);
  if (navigator?.onLine === false) return Promise.resolve(null);

  loading = new Promise((resolve) => {
    const callback = '__swachhMapsReady';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      delete window[callback];
      // A failed load is not cached: the next map opened with a network again gets a fresh attempt.
      if (!value) loading = null;
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), LOAD_TIMEOUT_MS);

    window[callback] = () => finish(authFailed ? null : window.google?.maps ?? null);

    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({
      key: MAPS_KEY, callback, loading: 'async', region: REGION, language: LANGUAGE,
    })}`;
    script.async = true;
    script.onerror = () => { script.remove(); finish(null); };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * The address of a fix from the Maps JS geocoder, or null. Used only as a fallback for the server lookup
 * (src/services/geocode.js), so a division whose server has no geocoding key still gets an address on the
 * photo stamp from the browser key.
 *
 * Note this is the *JavaScript* geocoder, not the Geocoding web service: a referrer-restricted key is
 * refused outright by the REST endpoint ("API keys with referer restrictions cannot be used with this
 * API"), which is why this cannot be done from our server with the same key.
 */
export async function reverseGeocodeInBrowser({ latitude, longitude } = {}, { timeoutMs = 8000 } = {}) {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return null;
  if (authFailed) return null;
  const maps = await loadGoogleMaps();
  if (!maps?.Geocoder || authFailed) return null;
  try {
    // A geocode under a refused key never settles at all -- Google answers the auth failure instead, and
    // the promise is simply left hanging. Without this race the caller waits for ever and the photo stamp
    // reads "Address pending" until the dialog is closed.
    const answer = await Promise.race([
      new maps.Geocoder().geocode({ location: { lat: latitude, lng: longitude } }),
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), timeoutMs);
        const off = onMapsAuthFailure(() => { clearTimeout(timer); resolve(null); });
        // Whichever arrives first, stop listening for the other.
        setTimeout(off, timeoutMs);
      }),
    ]);
    const first = (answer?.results ?? [])[0];
    return typeof first?.formatted_address === 'string' && first.formatted_address.trim()
      ? first.formatted_address.trim() : null;
  } catch {
    // ZERO_RESULTS, OVER_QUERY_LIMIT, a refused key, offline: no address, no error for the user.
    return null;
  }
}

export const _resetGoogleMaps = () => { loading = null; authFailed = false; authListeners.clear(); }; // tests only
