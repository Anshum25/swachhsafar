// Whether station alerts can reach this phone, and the one action that fixes it when they cannot.
// Android: notifications + location "Allow all the time", so the alert arrives with the app closed.
// Browser: notifications only, and the alert arrives only while the app is open; it says so.
import { useEffect, useState } from 'react';
import { alertPermissions, nativeAlerts, requestAlertPermissions } from '../services/stationAlertsRuntime.js';

const box = 'mb-3 rounded-xl px-3 py-2 text-sm ring-1';

export default function StationAlertsNotice({ onChange }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const reload = () => alertPermissions().then(setSt, () => setSt({ supported: false }));
  useEffect(() => {
    reload();
    // Coming back from the system settings screen.
    const onVisible = () => document.visibilityState === 'visible' && reload();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  if (!st?.supported) return null;

  const notifications = st.notifications === 'granted';
  const location = !st.closedApp || st.location === 'granted';
  const background = !st.closedApp || st.background === 'granted';
  const ask = async () => {
    setBusy(true);
    try {
      await requestAlertPermissions();
    } catch { /* the state below says what is still missing */ }
    await reload();
    setBusy(false);
    onChange?.();
  };
  const settings = () => nativeAlerts()?.openSettings?.().catch(() => {});

  if (notifications && location && background) {
    return (
      <p className={`${box} bg-emerald-50 text-emerald-900 ring-emerald-200`} data-testid="station-alerts" data-state="on">
        Station alerts are on: this phone alerts one station before each station below.
        {!st.closedApp && ' Keep the app open: a browser cannot alert while it is closed.'}
      </p>
    );
  }
  const denied = st.notifications === 'denied' || (st.closedApp && st.location === 'denied');
  const missing = !notifications ? 'notifications' : !location ? 'location' : 'location “Allow all the time”';
  return (
    <div className={`${box} bg-amber-50 text-amber-900 ring-amber-200`} data-testid="station-alerts" data-state="off">
      <p>
        Station alerts are off on this phone ({missing} not allowed). With them on, you are told one station before each
        station below{st.closedApp ? ', even with the app closed' : ''}.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {denied || (notifications && location && !background)
          ? <button type="button" className="btn-secondary text-xs" onClick={settings} disabled={!st.closedApp}>Open settings</button>
          : <button type="button" className="btn-primary text-xs" onClick={ask} disabled={busy}>{busy ? 'Asking…' : 'Turn on station alerts'}</button>}
      </div>
      {st.closedApp && notifications && location && !background && (
        <p className="mt-2 text-xs">In Settings → Permissions → Location, choose “Allow all the time”.</p>
      )}
    </div>
  );
}
