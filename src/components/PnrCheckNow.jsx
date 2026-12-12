// "Check now": checks the feedback whose PNR is not confirmed (yellow) without waiting for the server's own run.
// `journeyId`: that journey only; without it every journey (Super Admin). `onDone` runs once something was checked.
import { useState } from 'react';
import { useSession } from '../app/session.jsx';
import { useNotify } from '../app/Layout.jsx';
import { OnlineButton } from './ui.jsx';
import { Spinner } from './Icons.jsx';
import { recheckMessage } from '../utils/pnrRecheck.js';

export default function PnrCheckNow({ journeyId = null, disabled = false, onDone }) {
  const { ops } = useSession();
  const notify = useNotify();
  const [progress, setProgress] = useState(null);

  const run = async () => {
    let last = { checked: 0 };
    setProgress(last);
    try {
      last = await ops.passengerFeedback.recheckPnrs(journeyId, (p) => { last = p; setProgress(p); });
      const [tone, text] = recheckMessage(last);
      notify(tone, text);
    } catch (e) {
      notify('error', e.message);
    } finally {
      setProgress(null);
      if (last.checked) onDone?.();
    }
  };

  return (
    <OnlineButton className="btn-secondary h-10 shrink-0 px-3 text-sm" disabled={disabled || !!progress} onClick={run} data-testid="pnr-check-now">
      {progress ? <><Spinner /> Checking{progress.checked ? `… ${progress.checked} done` : '…'}</> : 'Check now'}
    </OnlineButton>
  );
}
