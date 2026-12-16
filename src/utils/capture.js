// Device capture helpers: GPS fix and camera photo (compressed JPEG data URL for the offline outbox).

export function getPosition({ timeout = 20_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('GPS is not available on this device.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, gps_accuracy_m: Math.min(p.coords.accuracy, 10000) }),
      (e) => reject(new Error(e.code === 1 ? 'Location permission denied. Allow GPS to continue.' : 'Could not get a GPS fix. Try again outdoors.')),
      { enableHighAccuracy: true, timeout, maximumAge: 30_000 },
    );
  });
}

// The lines stamped across the foot of a captured photo: where it was taken and when, so the picture
// carries its own context when it is reviewed weeks later, away from the record it belongs to.
//
// `address` is shown when one could be fetched; offline there is none, and the coordinates are stamped
// with a note saying so, rather than leaving a reviewer wondering why this photo has no place on it.
export function stampLines({ address, latitude, longitude, gps_accuracy_m: accuracy, at = new Date() } = {}) {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return [];
  const coords = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`
    + (typeof accuracy === 'number' ? ` ±${Math.round(accuracy)} m` : '');
  const when = at.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return address ? [address, `${coords} · ${when}`] : [coords, `Address pending · ${when}`];
}

// Inspection and complaint photos are stamped (above) only since this release went live; photos taken before
// it carry no stamp. `legacyBand(record)` gives such a photo the same lines, to be shown over it on screen
// (MediaPreview `band`), from what the record kept: place, coordinates and capture time. Photos taken after it
// already carry the stamp in the picture, and get nothing here, so the band is never shown twice.
export const STAMPED_SINCE = Date.parse('2026-12-04T06:37:00Z');
export function legacyBand({ at, latitude, longitude, gps_accuracy_m: accuracy, location_name: address } = {}) {
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime()) || when.getTime() >= STAMPED_SINCE) return null;
  const lat = latitude == null ? null : Number(latitude);
  const lng = longitude == null ? null : Number(longitude);
  const lines = stampLines({ address: address || null, latitude: lat, longitude: lng, gps_accuracy_m: accuracy == null ? undefined : Number(accuracy), at: when });
  // No address was looked up for it: the coordinates alone, without the "Address pending" note of a fresh photo.
  return lines.length ? (address ? lines : [lines[0], lines[1].replace(/^Address pending · /, '')]) : null;
}

// Draws `lines` in a dark band across the bottom of the canvas. Sized from the image width so the stamp
// is as readable on a 1280 px photo as the designer's sketch at any other size.
export function drawStamp(canvas, lines, { opaque = false } = {}) {
  if (!lines.length) return;
  const ctx = canvas.getContext('2d');
  const pad = Math.round(canvas.width * 0.025);
  const size = Math.max(11, Math.round(canvas.width * 0.04));
  const gap = Math.round(size * 0.42);
  ctx.font = `600 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textBaseline = 'top';
  // Long addresses wrap rather than run off the edge.
  const maxWidth = canvas.width - pad * 2;
  const wrapped = [];
  for (const line of lines) {
    let current = '';
    for (const word of String(line).split(/\s+/)) {
      const next = current ? `${current} ${word}` : word;
      if (current && ctx.measureText(next).width > maxWidth) {
        wrapped.push(current);
        current = word;
      } else {
        current = next;
      }
    }
    if (current) wrapped.push(current);
    if (wrapped.length >= 6) break; // never let a stamp swallow the photo
  }
  const band = wrapped.length * size + (wrapped.length - 1) * gap + pad * 2;
  // `opaque`: re-stamping a photo that already has a band -- the old text must not show through.
  ctx.fillStyle = opaque ? 'rgb(8, 15, 30)' : 'rgba(8, 15, 30, 0.62)';
  ctx.fillRect(0, canvas.height - band, canvas.width, band);
  ctx.fillStyle = '#ffffff';
  wrapped.forEach((line, i) => ctx.fillText(line, pad, canvas.height - band + pad + i * (size + gap)));
}

// Evidence photos (inspections, complaints, station activities): 960 px on the longest side as WebP, about
// 30-45 KB, against 200-300 KB for the 1280 px JPEG they used to be. A phone screen or a report cell shows no
// difference, and the place-and-time stamp stays readable. Attendance, selfie and face photos keep their own
// settings. A browser that cannot write WebP (Safari) gets a JPEG of the same size at `jpegQuality`.
// Every photo, of any kind, is at most PHOTO_MAX_BYTES (fitEncode).
export const EVIDENCE_PHOTO = { maxSide: 960, quality: 0.55, jpegQuality: 0.6 };

let webpOk;
// Whether this browser's canvas writes WebP; one that cannot quietly hands back a PNG instead.
export function canWriteWebp() {
  if (webpOk === undefined) {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 2;
      webpOk = c.toDataURL('image/webp', 0.5).startsWith('data:image/webp');
    } catch {
      webpOk = false;
    }
  }
  return webpOk;
}

// The largest photo the server keeps (backend settings photo_max_kb); it re-encodes anything bigger itself, so
// writing within it here only saves the upload and the space on the phone.
export const PHOTO_MAX_BYTES = 50 * 1024;

const dataUrlBytes = (url) => Math.floor((url.length - url.indexOf(',') - 1) * 0.75);

// The canvas as a `type` data URL of at most `maxBytes`, at the same width and height: starts at `quality` and
// lowers only the quality, a step at a time, until it fits (the lowest step if even that is bigger).
export function fitEncode(canvas, type, quality, maxBytes = PHOTO_MAX_BYTES) {
  let q = quality;
  let url = canvas.toDataURL(type, q);
  while (dataUrlBytes(url) > maxBytes && q > 0.15) {
    q = Math.max(0.1, Math.round((q - (q > 0.4 ? 0.1 : 0.05)) * 100) / 100);
    url = canvas.toDataURL(type, q);
  }
  return url;
}

// The canvas as a compact evidence photo within `maxBytes`: WebP when the browser writes it, otherwise JPEG.
export function encodeEvidence(canvas, { quality = EVIDENCE_PHOTO.quality, jpegQuality = EVIDENCE_PHOTO.jpegQuality, maxBytes = PHOTO_MAX_BYTES } = {}) {
  if (canWriteWebp()) {
    const url = fitEncode(canvas, 'image/webp', quality, maxBytes);
    if (url.startsWith('data:image/webp')) return url;
  }
  return fitEncode(canvas, 'image/jpeg', jpegQuality, maxBytes);
}

// Frees a canvas's pixels at once instead of when the garbage collector gets to it (a phone camera photo is
// tens of MB decoded, and Android closes the app in the background when memory runs short).
const release = (canvas) => { canvas.width = 0; canvas.height = 0; };

// Resizes the camera image so queued evidence stays small enough for SQLite and slow networks, and stamps
// where and when it was taken across the bottom. `compact`: an evidence photo (EVIDENCE_PHOTO), which ignores
// maxSide and quality. Either way within PHOTO_MAX_BYTES: `quality` is lowered as far as needed, never the size.
export function compressImage(file, maxSide = 1280, quality = 0.8, lines = [], { compact = false } = {}) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = compact ? EVIDENCE_PHOTO.maxSide : maxSide;
      const scale = Math.min(1, side / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      img.onerror = null;
      img.src = ''; // the full-size decoded photo can go now
      URL.revokeObjectURL(url);
      drawStamp(canvas, lines);
      const out = compact ? encodeEvidence(canvas) : fitEncode(canvas, 'image/jpeg', quality);
      release(canvas);
      resolve(out);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read the photo.'));
    };
    img.src = url;
  });
}

// Stamps `lines` onto an existing photo (a data URL), e.g. a live-camera photo after its face check has run
// on the clean frame, or a photo taken offline getting its address. Keeps the photo's width, height and format
// (a WebP stays a WebP, anything else is a JPEG) and lowers its quality to fit PHOTO_MAX_BYTES -- also with nothing
// to stamp, so a 150 KB selfie is never uploaded as it is. Resolves to the original photo when it cannot be read.
export function stampDataUrl(dataUrl, lines = [], { opaque = false } = {}) {
  if (!dataUrl || typeof Image === 'undefined') return Promise.resolve(dataUrl);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      drawStamp(canvas, lines, { opaque });
      const webp = dataUrl.startsWith('data:image/webp') && canWriteWebp();
      resolve(webp ? encodeEvidence(canvas) : fitEncode(canvas, 'image/jpeg', 0.8));
      release(canvas);
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

// Timestamp with the device's timezone offset (the backend rejects naive timestamps).
export function deviceTimestamp(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  const local = new Date(d.getTime() + off * 60_000).toISOString().slice(0, 19);
  return `${local}${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

export const today = () => deviceTimestamp().slice(0, 10);
export const daysAgo = (n) => deviceTimestamp(new Date(Date.now() - n * 86_400_000)).slice(0, 10);

// ---- live camera (station activities) --------------------------------------------------------------------
// Photo settings for the live camera: the longest edge, the JPEG quality to start from, and the size the server
// keeps (PHOTO_MAX_BYTES). Re-encoding through a canvas drops any EXIF; the location
// is kept in the record's own fields instead.
export const LIVE_PHOTO = { maxSide: 1600, quality: 0.7, maxBytes: PHOTO_MAX_BYTES };

// The current frame of a playing <video> as a JPEG data URL, scaled to `maxSide` and stamped with `lines`.
// Lowers the quality step by step until the frame fits `maxBytes`. `compact`: an evidence photo
// (EVIDENCE_PHOTO: 960 px WebP, a few tens of KB), which ignores maxSide and quality.
export function captureFrame(video, { maxSide = LIVE_PHOTO.maxSide, quality = LIVE_PHOTO.quality, maxBytes = LIVE_PHOTO.maxBytes, lines = [], compact = false } = {}) {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) throw new Error('The camera has not started yet. Wait a moment and try again.');
  const scale = Math.min(1, (compact ? EVIDENCE_PHOTO.maxSide : maxSide) / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  drawStamp(canvas, lines);
  if (compact) {
    const out = { dataUrl: encodeEvidence(canvas), width: canvas.width, height: canvas.height };
    release(canvas);
    return out;
  }
  const url = fitEncode(canvas, 'image/jpeg', quality, maxBytes);
  return { dataUrl: url, width: canvas.width, height: canvas.height };
}

// The fix for a record, in locateOnce's shape, taken from the app's location guard (the background fix
// SecurityProvider keeps fresh) so every screen uses the same location, with the same mock/accuracy
// checks. A recent background fix is used as is; otherwise a fresh one is asked for (never longer than
// `timeout`, never with a permission dialog), and failing that the last fix still within the division's
// age limit. Without a guard (outside the signed-in app) it falls back to locateOnce.
export async function captureFix(guard, { timeout = 8000, freshSeconds = 30, now = () => Date.now() } = {}) {
  if (!guard) return locateOnce({ timeout });
  const shape = (f) => ({
    location_status: 'ok', latitude: f.latitude, longitude: f.longitude,
    gps_accuracy_m: f.accuracy != null ? Math.min(f.accuracy, 10000) : null, gps_timestamp: deviceTimestamp(new Date(f.timestamp || now())),
  });
  const age = (f) => (f ? (now() - (f.timestamp || 0)) / 1000 : Infinity);
  const known = guard.getState().fix;
  if (age(known) <= freshSeconds) return shape(known);
  let timer;
  const fresh = await Promise.race([guard.refresh({ prompt: false }), new Promise((r) => { timer = setTimeout(() => r(null), timeout); })]);
  clearTimeout(timer);
  if (fresh) return shape(fresh);
  const last = guard.getState().fix;
  if (last && age(last) <= (guard.getPolicy?.().gps_max_age_seconds ?? 120)) return shape(last);
  const s = guard.getState();
  return { location_status: s.error === 'denied' || s.permission === 'denied' ? 'denied' : 'unavailable' };
}

// One location fix for a record taken at the shutter. Never rejects and never waits longer than `timeout`, so
// a capture offline or indoors is never held up: without a fix the record is kept as 'denied' (the user refused
// location) or 'unavailable' (no fix in time, no GPS) and reports flag it.
export function locateOnce({ timeout = 8000, geo = globalThis.navigator?.geolocation } = {}) {
  return new Promise((resolve) => {
    if (!geo) return resolve({ location_status: 'unavailable' });
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const timer = setTimeout(() => finish({ location_status: 'unavailable' }), timeout + 500);
    geo.getCurrentPosition(
      (p) => {
        clearTimeout(timer);
        finish({
          location_status: 'ok', latitude: p.coords.latitude, longitude: p.coords.longitude,
          gps_accuracy_m: Math.min(p.coords.accuracy, 10000), gps_timestamp: deviceTimestamp(new Date(p.timestamp || Date.now())),
        });
      },
      (e) => {
        clearTimeout(timer);
        finish({ location_status: e?.code === 1 ? 'denied' : 'unavailable' });
      },
      { enableHighAccuracy: true, timeout, maximumAge: 30_000 },
    );
  });
}
