import React, { useEffect, useRef, useState } from 'react';
import { Translate } from '../../portal/lib';

/*
 * Drishti's mouth-photo camera. Every ~250 ms it checks a small copy of the frame for light, sharpness, glare and
 * movement. With "Auto capture" on, it takes the photo by itself once the view has stayed good for about a second;
 * the shutter button always works too. The frame never leaves the device until the user's flow uploads it.
 */

export type ViewIssue = 'dark' | 'bright' | 'blurry' | 'glare' | 'moving' | 'good';
const AUTO_KEY = 'aarogya_drishti_autocapture';
const CHECK_MS = 250;
const GOOD_STREAK = 4; // ≈ 1 second of good frames

/** Scores one small frame. Pure function so it can be tested. */
export function assessFrame(data: Uint8ClampedArray, width: number, height: number, previous?: Float32Array): { issue: ViewIssue; gray: Float32Array } {
  const gray = new Float32Array(width * height);
  let sum = 0; let glare = 0;
  for (let i = 0, p = 0; i < gray.length; i += 1, p += 4) {
    const value = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    gray[i] = value; sum += value;
    if (value > 245) glare += 1;
  }
  const mean = sum / gray.length;
  let edges = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      edges += Math.abs(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - width] - gray[i + width]);
    }
  }
  const sharpness = edges / ((width - 2) * (height - 2));
  let motion = 0;
  if (previous && previous.length === gray.length) {
    for (let i = 0; i < gray.length; i += 1) motion += Math.abs(gray[i] - previous[i]);
    motion /= gray.length;
  }
  const issue: ViewIssue = mean < 55 ? 'dark' : mean > 215 ? 'bright' : glare / gray.length > 0.12 ? 'glare' : previous && motion > 14 ? 'moving' : sharpness < 6 ? 'blurry' : 'good';
  return { issue, gray };
}

export const DrishtiCamera: React.FC<{ t: Translate; onCapture: (photo: Blob) => void; onCancel: () => void }> = ({ t, onCapture, onCancel }) => {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [issue, setIssue] = useState<ViewIssue>('blurry');
  const [streak, setStreak] = useState(0);
  const [auto, setAuto] = useState(() => { try { return localStorage.getItem(AUTO_KEY) !== 'off'; } catch { return true; } });
  const taken = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('insecure');
        const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false });
        if (cancelled) { media.getTracks().forEach((track) => track.stop()); return; }
        stream.current = media;
        void media.getVideoTracks()[0]?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => undefined);
        if (video.current) { video.current.srcObject = media; await video.current.play(); setReady(true); }
      } catch (cause) {
        const name = cause instanceof Error ? cause.name : '';
        setError(name === 'NotAllowedError' ? t('drishti.cameraPermission') : t('drishti.cameraError'));
      }
    })();
    return () => { cancelled = true; stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null; };
  }, [t]);

  const capture = async () => {
    const el = video.current;
    if (!el?.videoWidth || taken.current) return;
    taken.current = true;
    const scale = Math.min(1, 1600 / Math.max(el.videoWidth, el.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(el.videoWidth * scale); canvas.height = Math.round(el.videoHeight * scale);
    canvas.getContext('2d')!.drawImage(el, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    stream.current?.getTracks().forEach((track) => track.stop());
    if (blob) onCapture(blob); else { taken.current = false; setError(t('drishti.cameraError')); }
  };

  // Live view check + auto capture.
  useEffect(() => {
    if (!ready) return undefined;
    const small = document.createElement('canvas');
    small.width = 160; small.height = 120;
    const ctx = small.getContext('2d', { willReadFrequently: true })!;
    let previous: Float32Array | undefined;
    let good = 0;
    const timer = window.setInterval(() => {
      const el = video.current;
      if (!el?.videoWidth || taken.current) return;
      ctx.drawImage(el, 0, 0, small.width, small.height);
      const result = assessFrame(ctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height, previous);
      previous = result.gray;
      good = result.issue === 'good' ? good + 1 : 0;
      setIssue(result.issue); setStreak(good);
      if (auto && good >= GOOD_STREAK) void capture();
    }, CHECK_MS);
    return () => window.clearInterval(timer);
  }, [ready, auto]);

  const toggleAuto = () => setAuto((value) => { try { localStorage.setItem(AUTO_KEY, value ? 'off' : 'on'); } catch { /* ignore */ } return !value; });
  const progress = Math.min(100, Math.round((streak / GOOD_STREAK) * 100));

  return (
    <div className="drishti-camera">
      <div className={`drishti-camera-view issue-${issue}`}>
        <video ref={video} playsInline muted />
        <div className="drishti-camera-guide" aria-hidden="true" />
        <div className="drishti-camera-hint" role="status">{error || (ready ? t(`drishti.view_${issue}`) : t('drishti.cameraOpening'))}</div>
        {auto && ready && issue === 'good' && <div className="drishti-camera-progress" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>}
      </div>
      <div className="drishti-camera-bar">
        <label className="drishti-switch">
          <input type="checkbox" checked={auto} onChange={toggleAuto} />
          <span>{t('drishti.autoCapture')}</span>
        </label>
        <button type="button" className="drishti-btn ghost" onClick={onCancel}>{t('common.cancel')}</button>
        <button type="button" className="drishti-btn primary shutter" disabled={!ready} onClick={() => void capture()} aria-label={t('drishti.capture')}>📸 {t('drishti.capture')}</button>
      </div>
    </div>
  );
};
