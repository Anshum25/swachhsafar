// Report photos, fetched politely. A report can hold hundreds of photos and each costs two requests (the link,
// then the file), while the server lets one person make about 120 at once (nginx limit_req, burst 120). Asked
// for all at once -- a long report scrolled through, or every thumbnail reloading together when the tab comes
// back -- the requests past the limit were refused (429) and those photos stayed blank for good.
//
// So: a few at a time, a refused or failed one is tried again after a pause, and a photo already fetched is
// kept (as a blob URL) instead of being downloaded again when its thumbnail is drawn anew.
import { loadMedia } from '../components/MediaPreview.jsx';
import { getToken, subscribeAuth } from '../security/authToken.js';

export const MAX_PARALLEL = 4;
export const RETRY_DELAYS_MS = [1500, 4000, 10000];
const KEEP = 400; // photos kept; the oldest is let go beyond that

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// Worth another try: the server said "slow down" (429) or had a moment's trouble (5xx). Offline (0) or a
// refusal (403, 404) would only fail again.
const passing = (e) => e?.status === 429 || (e?.status >= 500 && e?.status < 600);

// Runs `task` with at most `limit` running at a time, in the order asked.
export function createLimiter(limit) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= limit || !waiting.length) return;
    running += 1;
    const { task, resolve, reject } = waiting.shift();
    Promise.resolve().then(task).then(resolve, reject).finally(() => { running -= 1; next(); });
  };
  return (task) => new Promise((resolve, reject) => { waiting.push({ task, resolve, reject }); next(); });
}

// `load` again after each delay while it fails for a passing reason.
export async function withRetry(load, { delays = RETRY_DELAYS_MS, wait = pause } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await load();
    } catch (e) {
      if (!passing(e) || attempt >= delays.length) throw e;
      await wait(delays[attempt]);
    }
  }
}

const queue = createLimiter(MAX_PARALLEL);
const kept = new Map(); // id -> Promise<{ url, type, source }>

// { url, type, source } of media `id` for a report, from the cache or fetched through the queue. The URL stays
// valid while the photo is kept, so callers never revoke it.
export function loadReportMedia(id, { store, api, permissions }) {
  const have = kept.get(id);
  if (have) {
    kept.delete(id); // most recently used goes to the end
    kept.set(id, have);
    return have;
  }
  const p = queue(() => withRetry(() => loadMedia({ id, store, api, permissions })));
  kept.set(id, p);
  p.catch(() => { if (kept.get(id) === p) kept.delete(id); }); // a failure is not kept: the next showing tries again
  while (kept.size > KEEP) {
    const [oldest, old] = kept.entries().next().value;
    kept.delete(oldest);
    old.then((m) => m.revoke?.(), () => {});
  }
  return p;
}

export function forgetReportMedia() {
  for (const p of kept.values()) p.then((m) => m.revoke?.(), () => {});
  kept.clear();
}

// Photos fetched for one signed-in person are not kept for the next one.
let signedIn = getToken();
subscribeAuth(() => {
  const now = getToken();
  if (now !== signedIn) forgetReportMedia();
  signedIn = now;
});
