// The live camera for station activity photos: getUserMedia only, the rear camera first. There is no file
// input, so nothing can be picked from the gallery (as with the face attendance camera). Each shot is drawn to
// a canvas and re-encoded (utils/capture.js captureFrame), which drops EXIF and keeps the photo under the size
// the server accepts. The stream is stopped when the camera closes and whenever the app goes to the background,
// and restarted when it comes back.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CameraIcon, FlipCameraIcon, Spinner, XIcon } from './Icons.jsx';
import { captureFrame } from '../utils/capture.js';

// Same wording as the other live cameras (face/LiveFaceCapture.jsx, face/GroupPhotoCapture.jsx).
const CAMERA_ERRORS = {
  NotAllowedError: 'Camera permission is off for this app. Allow the camera in the phone settings and try again.',
  SecurityError: 'Camera permission is off for this app. Allow the camera in the phone settings and try again.',
  NotFoundError: 'No camera was found on this device.',
  OverconstrainedError: 'No camera was found on this device.',
  NotReadableError: 'The camera is in use by another app. Close it and try again.',
};

// `onShot({ dataUrl, takenAt })`: called for every photo taken; the caller decides whether the camera stays.
// `stamp`: lines drawn across the foot of each photo. `busy`: the caller is still handling the last shot.
// `compact`: evidence photos of a few tens of KB (utils/capture.js EVIDENCE_PHOTO).
export default function LiveCamera({ onShot, onClose, stamp = [], busy = false, title = 'Take photo', count = 0, max = 5, compact = false }) {
  const video = useRef(null);
  const stream = useRef(null);
  const [facing, setFacing] = useState('environment');
  const [phase, setPhase] = useState('starting'); // starting | live | failed
  const [error, setError] = useState(null);

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const start = useCallback(async (mode) => {
    stop();
    setError(null);
    setPhase('starting');
    if (!navigator.mediaDevices?.getUserMedia) {
      setPhase('failed');
      setError('This device cannot open the camera here.');
      return;
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: mode }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
      });
      stream.current = s;
      if (video.current) {
        video.current.srcObject = s;
        await video.current.play().catch(() => {});
      }
      setPhase('live');
    } catch (e) {
      stop();
      setPhase('failed');
      setError(CAMERA_ERRORS[e?.name] ?? e?.message ?? 'The camera could not start.');
    }
  }, [stop]);

  useEffect(() => {
    start(facing);
    return stop;
  }, [facing, start, stop]);

  // Never keep the camera running behind the app (screen off, another app, the app killed next).
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) stop();
      else if (!stream.current) start(facing);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [facing, start, stop]);

  function shoot() {
    if (busy || phase !== 'live') return;
    try {
      const { dataUrl } = captureFrame(video.current, { lines: stamp, compact });
      onShot({ dataUrl, takenAt: new Date() });
    } catch (e) {
      setError(e.message);
    }
  }

  const full = count >= max;
  // On document.body: inside the page a transformed ancestor would trap `fixed`, squeezing the camera into
  // the content area under the app bar and bottom navigation (no video, shutter over the header).
  return createPortal(
    <div className="fixed inset-0 z-[100] flex h-[100dvh] flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label={title}>
      <div className="flex items-center justify-between px-4 py-3">
        <button type="button" className="tap rounded-full bg-white/10 p-3" onClick={onClose} aria-label="Close camera"><XIcon className="h-6 w-6" /></button>
        <span className="text-sm font-semibold">{title}{count ? ` · ${count}/${max}` : ''}</span>
        <button type="button" className="tap rounded-full bg-white/10 p-3" aria-label="Switch camera"
          onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}><FlipCameraIcon className="h-6 w-6" /></button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video ref={video} playsInline muted autoPlay className="h-full w-full object-cover" data-testid="live-camera-video" />
        {phase === 'starting' && <div className="absolute inset-0 flex items-center justify-center"><Spinner className="h-8 w-8" /></div>}
        {phase === 'failed' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-8 text-center" role="alert">
            <CameraIcon className="h-12 w-12 opacity-70" />
            <p className="text-base">{error}</p>
            <button type="button" className="btn-primary" onClick={() => start(facing)}>Try again</button>
          </div>
        )}
        {phase === 'live' && error && <p className="absolute inset-x-4 top-4 rounded-xl bg-red-600/90 px-3 py-2 text-sm" role="alert">{error}</p>}
      </div>
      <div className="flex items-center justify-center gap-6 px-4 pb-8 pt-4">
        <button type="button" onClick={shoot} disabled={phase !== 'live' || busy || full} aria-label="Take photo"
          className="tap flex h-20 w-20 items-center justify-center rounded-full border-4 border-white bg-white/20 disabled:opacity-40">
          {busy ? <Spinner className="h-7 w-7" /> : <span className="h-14 w-14 rounded-full bg-white" />}
        </button>
      </div>
      {full && <p className="pb-6 text-center text-sm">{max} photos taken — the most a record holds.</p>}
    </div>,
    document.body,
  );
}
