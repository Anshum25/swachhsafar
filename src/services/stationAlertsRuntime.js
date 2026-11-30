// Delivers station alerts (stationAlerts.js) to the phone.
//
// Android app: the native SwachhStationAlerts plugin takes the whole list on every refresh and does the rest
// itself, app open or closed: a foreground service watches GPS while an alert's window is open, alarms carry
// the timetable fallback, each alert fires once. An empty list (signed out, no journey) stops everything.
// Browser (PWA): the same rules run here while the app is open (watchPosition + a timer), and the
// notification is shown through the service worker. A browser cannot alert with the app closed; the screen
// says so.
import { isNativeApp } from '../security/native.js';
import { addDays, istDate } from '../utils/businessDate.js';
import { fallbackDue, live, onFix, planAlerts, watching } from './stationAlerts.js';

export const nativeAlerts = () => (isNativeApp() ? globalThis.Capacitor?.Plugins?.SwachhStationAlerts ?? null : null);

// The alerts for `me` from what is stored on this device: open journeys they are crew on (active, or starting
// by tomorrow) and their stations not yet done.
export async function computeAlerts(store, me, now = Date.now()) {
  if (!me?.user?.id) return [];
  const today = istDate(new Date(now));
  const mine = await store.journeys.list({ mineUserId: me.user.id, today });
  const open = mine.filter((j) => j.state === 'active' || (j.state === 'scheduled' && j.journey_date <= addDays(today, 1)));
  if (!open.length) return [];
  const tasks = await store.stationActivities.alertTasks(open.map((j) => j.id));
  return planAlerts({ me, journeys: open, tasks, now });
}

const FIRED_KEY = 'swachh_station_alerts_fired_v1';

// The browser runner. `deps` are injectable for tests.
export function createWebAlertRunner({
  geo = globalThis.navigator?.geolocation,
  notify = showWebNotification,
  storage = globalThis.localStorage,
  now = () => Date.now(),
  setInterval: every = globalThis.setInterval?.bind(globalThis),
  clearInterval: stop = globalThis.clearInterval?.bind(globalThis),
} = {}) {
  let alerts = [];
  let mem = {};
  let lastFixAt = null;
  let watchId = null;
  let timer = null;
  const fired = new Set(readFired(storage));

  const fire = (a) => {
    if (fired.has(a.id)) return;
    fired.add(a.id);
    writeFired(storage, fired);
    notify(a);
  };

  const tick = () => {
    const t = now();
    for (const a of live(alerts, fired, t)) if (fallbackDue(a, lastFixAt, t)) fire(a);
    reconcile();
  };

  const onPosition = (p) => {
    const fix = { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy ?? null };
    const t = now();
    lastFixAt = t;
    for (const a of live(alerts, fired, t)) {
      if (!watching(a, t)) continue;
      const r = onFix(a, mem[a.id] ?? {}, fix);
      mem[a.id] = r.mem;
      if (r.fire) fire(a);
    }
  };

  // GPS only while some alert's window is open; the timer while any alert is still live.
  function reconcile() {
    const t = now();
    const pending = live(alerts, fired, t);
    const wantGps = pending.some((a) => watching(a, t));
    if (wantGps && watchId == null && geo) {
      watchId = geo.watchPosition(onPosition, () => {}, { enableHighAccuracy: true, maximumAge: 30_000, timeout: 60_000 });
    } else if (!wantGps && watchId != null) {
      geo?.clearWatch(watchId);
      watchId = null;
    }
    if (pending.length && timer == null && every) timer = every(tick, 30_000);
    else if (!pending.length && timer != null) {
      stop?.(timer);
      timer = null;
    }
  }

  return {
    sync(next) {
      alerts = next;
      const ids = new Set(next.map((a) => a.id));
      mem = Object.fromEntries(Object.entries(mem).filter(([id]) => ids.has(id)));
      // Forget fired alerts that are no longer planned, so the stored set does not grow without end.
      for (const id of [...fired]) if (!ids.has(id)) fired.delete(id);
      writeFired(storage, fired);
      tick();
    },
    stop() {
      alerts = [];
      reconcile();
    },
    get state() {
      return { alerts, fired: [...fired], gps: watchId != null, lastFixAt };
    },
  };
}

function readFired(storage) {
  try {
    return JSON.parse(storage?.getItem(FIRED_KEY) ?? '[]');
  } catch {
    return [];
  }
}

function writeFired(storage, fired) {
  try {
    storage?.setItem(FIRED_KEY, JSON.stringify([...fired]));
  } catch { /* private mode or blocked storage: an alert may repeat after a reload, nothing worse */ }
}

async function showWebNotification(a) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const options = { body: a.body, tag: `station-${a.id}`, data: { url: a.url }, icon: '/pwa-192x192.png', requireInteraction: true };
  try {
    const reg = await globalThis.navigator?.serviceWorker?.getRegistration?.();
    if (reg) await reg.showNotification(a.title, options);
    else new Notification(a.title, options); // eslint-disable-line no-new
  } catch { /* the notification is a convenience; the station list still shows what is pending */ }
}

// One controller per app: refresh() recomputes from the device and hands the list to native or the web runner.
export function createStationAlerts({ store, getMe, native = nativeAlerts(), web = null, go = openHash, inApp = isNativeApp() } = {}) {
  // An APK from before station alerts has no plugin, and its WebView cannot show notifications: do nothing there
  // (no GPS watched for alerts that could not be shown). The bundle still runs on it; alerts need the new APK.
  if (inApp && !native) return { refresh: () => Promise.resolve(), clear: () => Promise.resolve() };
  const runner = native ? null : (web ?? createWebAlertRunner());
  if (native) {
    // A tapped alert opens its station list: while running ("alertOpened") or from a cold start (taken once).
    native.addListener?.('alertOpened', ({ url }) => go(url))?.catch?.(() => {});
    native.takeOpenedUrl?.().then(({ url }) => url && go(url), () => {});
  }
  let running = Promise.resolve();
  const deliver = async (alerts) => {
    if (native) await native.sync({ alerts });
    else runner.sync(alerts);
  };
  return {
    // Serialised: a refresh never overtakes an earlier one. Never throws.
    refresh() {
      running = running.then(async () => {
        try {
          await deliver(await computeAlerts(store, getMe()));
        } catch { /* nothing to alert from a database that is not ready; the next refresh tries again */ }
      });
      return running;
    },
    // Signed out: nothing may stay scheduled for the previous user on a shared phone.
    clear() {
      running = running.then(() => deliver([]).catch(() => {}));
      return running;
    },
  };
}

// Only the app's own hash routes are followed.
function openHash(url) {
  if (typeof url === 'string' && url.startsWith('#/')) globalThis.location.hash = url.slice(1);
}

// Permission state for the screen, on either platform:
// { supported, notifications, location, background, closedApp }; each permission 'granted' | 'denied' | 'prompt'.
export async function alertPermissions() {
  const native = nativeAlerts();
  if (native) {
    try {
      return { supported: true, closedApp: true, ...(await native.checkStatus()) };
    } catch {
      return { supported: false };
    }
  }
  if (typeof Notification === 'undefined') return { supported: false };
  return { supported: true, closedApp: false, notifications: Notification.permission === 'default' ? 'prompt' : Notification.permission };
}

export async function requestAlertPermissions() {
  const native = nativeAlerts();
  if (native) return native.requestPermissions();
  if (typeof Notification === 'undefined') return { notifications: 'denied' };
  const r = await Notification.requestPermission();
  return { notifications: r === 'default' ? 'prompt' : r };
}
