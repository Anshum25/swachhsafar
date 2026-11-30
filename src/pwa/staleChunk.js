// A page left open across a deploy still runs the previous version, and the screens and tools it has not
// loaded yet (a report tab, the PDF library) are files of that version. When one of those files is no longer
// on the server, the browser reports "Failed to fetch dynamically imported module". Instead of showing that,
// the app loads the new version: the waiting service worker if there is one, otherwise a reload. Records are
// in SQLite/OPFS, which a reload never touches.
//
// At most once every 30 seconds, so a file that is genuinely missing cannot put the page in a reload loop.
import { pwa } from './pwaState.js';

const KEY = 'swachh.staleChunkReloadAt';

export function isStaleChunkError(e) {
  const text = String(e?.message ?? e ?? '');
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk \S+ failed/i.test(text);
}

export function recoverFromStaleChunk({ storage = globalThis.sessionStorage, reload = () => globalThis.location.reload(), now = Date.now() } = {}) {
  try {
    const last = Number(storage?.getItem(KEY));
    if (last && now - last < 30_000) return false;
    storage?.setItem(KEY, String(now));
  } catch { /* storage blocked: still recover, the 30 s guard is then per page load */ }
  if (pwa.get().updateReady) pwa.update();
  else reload();
  return true;
}

export function watchStaleChunks(win = globalThis) {
  // Vite raises this when a lazily-loaded file fails; preventDefault stops it surfacing as an error.
  win.addEventListener?.('vite:preloadError', (e) => {
    if (recoverFromStaleChunk()) e.preventDefault?.();
  });
  win.addEventListener?.('unhandledrejection', (e) => {
    if (isStaleChunkError(e.reason)) recoverFromStaleChunk();
  });
}
