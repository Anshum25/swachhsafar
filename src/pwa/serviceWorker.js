// Service worker: precaches the app shell (HTML, every JS/CSS chunk including lazily-loaded screens,
// SQLite WASM, icons, manifest) so the installed app starts and navigates without a network connection.
//
// There is deliberately NO runtime caching. Requests that are not precached, including every /api call
// (private, authenticated data) and any third-party traffic, go straight to the network and are never stored
// by this worker. Operational data lives in SQLite (OPFS), which this worker never touches, so installing
// a new version cannot affect records waiting to sync.
//
// Lifecycle: the first install activates at once. A later version waits until the page asks for it
// (SKIP_WAITING, sent when the app is at a fresh start: just opened, nobody using it yet -- see
// src/pwa/freshStart.js), so a page in use keeps the chunks it was built with;
// cleanupOutdatedCaches then removes only caches of older precache versions.
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { clientsClaim } from 'workbox-core';

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});
clientsClaim();
cleanupOutdatedCaches();

precacheAndRoute(self.__WB_MANIFEST);

// Single-page app: every same-origin navigation is served the cached index.html (API paths excluded).
// /downloads/ (APK files) always goes to the network: serving the app shell there makes browsers that
// navigate to a download link (Firefox, Samsung Internet...) show the app instead of downloading.
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), { denylist: [/^\/api\//, /^\/downloads\//] }));

// Station alerts (src/services/stationAlertsRuntime.js): a tap opens the station list. An open app window is
// focused and moved there; otherwise a new one opens at it. Only the app's own hash routes are followed.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const hash = String(event.notification.data?.url ?? '');
  const target = new URL(`/${hash.startsWith('#/') ? hash : ''}`, self.location.origin).href;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = open.find((c) => new URL(c.url).origin === self.location.origin);
    if (client) {
      await client.focus();
      return client.navigate?.(target);
    }
    return self.clients.openWindow(target);
  })());
});
