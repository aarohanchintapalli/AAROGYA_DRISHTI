import React, { useEffect, useRef, useState } from 'react';
import { rememberCardQr, scanCardQrFrame } from '../services/localIdentityOcr';
import { Icon } from './icons';
import { Translate } from './lib';

/*
 * Live camera for one side of an identity card, shared by the patient self-registration and ASHA register forms.
 * - Only the area inside the on-screen card frame is kept, so the photo is the card and not the room around it.
 * - While the camera is open the frame is checked for the Aadhaar QR code a couple of times a second; when it decodes,
 *   the photo is taken automatically and the decoded details are reused, so reading the card is instant.
 * The photo stays in browser memory as a data URL and is never uploaded (Invariant 5).
 */

const CARD_RATIO = 85.6 / 54; // ID-1 card
const MAX_OUTPUT = 1600; // px, longest side kept for OCR
const LIVE_SCAN_WIDTH = 960; // px, frame size used for the live QR check
const LIVE_SCAN_EVERY = 450; // ms

/** Source rectangle (video pixels) under the on-screen frame, for a video shown with object-fit: cover. */
function frameCrop(video: HTMLVideoElement, frame: HTMLElement) {
  const view = video.getBoundingClientRect();
  const box = frame.getBoundingClientRect();
  const scale = Math.max(view.width / video.videoWidth, view.height / video.videoHeight);
  const offsetX = (view.width - video.videoWidth * scale) / 2;
  const offsetY = (view.height - video.videoHeight * scale) / 2;
  const margin = 0.03; // keep a thin border so the card edges are not cut
  const x = (box.left - view.left - offsetX) / scale - (box.width / scale) * margin;
  const y = (box.top - view.top - offsetY) / scale - (box.height / scale) * margin;
  const w = (box.width / scale) * (1 + 2 * margin);
  const h = (box.height / scale) * (1 + 2 * margin);
  const sx = Math.max(0, x);
  const sy = Math.max(0, y);
  return { sx, sy, sw: Math.min(video.videoWidth - sx, w), sh: Math.min(video.videoHeight - sy, h) };
}

function drawCrop(video: HTMLVideoElement, frame: HTMLElement, maxWidth: number): HTMLCanvasElement {
  const { sx, sy, sw, sh } = frameCrop(video, frame);
  const scale = Math.min(1, maxWidth / sw);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  canvas.getContext('2d', { willReadFrequently: true })?.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Gallery photos are shrunk to the same size limit so large phone photos do not slow the scan down. */
function shrinkFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, 2000 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.naturalWidth * scale);
      canvas.height = Math.round(image.naturalHeight * scale);
      canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.9));
    };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
    image.src = url;
  });
}

export const CardCamera: React.FC<{ t: Translate; label: string; image: string; onImage: (dataUrl: string) => void; disabled?: boolean }> = ({ t, label, image, onImage, disabled }) => {
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [open, setOpen] = useState(false);
  const [qrSeen, setQrSeen] = useState(false);
  const [error, setError] = useState('');

  const stop = () => { stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null; setOpen(false); setQrSeen(false); };
  useEffect(() => () => stop(), []);
  useEffect(() => {
    const onStop = () => stop();
    window.addEventListener('aarogya:stop-camera', onStop);
    return () => window.removeEventListener('aarogya:stop-camera', onStop);
  }, []);

  const start = async () => {
    setError('');
    window.dispatchEvent(new Event('aarogya:stop-camera')); // only one camera open at a time
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('no camera');
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      const track = media.getVideoTracks()[0];
      void track?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => undefined);
      stream.current = media; setOpen(true);
      requestAnimationFrame(() => { if (video.current) { video.current.srcObject = media; void video.current.play(); } });
    } catch { setError(t('public.reg.cameraError')); stop(); }
  };

  const capture = () => {
    const el = video.current;
    if (!el || !el.videoWidth || !frame.current) return;
    onImage(drawCrop(el, frame.current, MAX_OUTPUT).toDataURL('image/jpeg', 0.92));
    stop();
  };

  // Live QR check while the camera is open: take the photo as soon as the Aadhaar QR reads.
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    let busy = false;
    const timer = setInterval(async () => {
      const el = video.current;
      if (busy || cancelled || !el?.videoWidth || !frame.current) return;
      busy = true;
      try {
        const fields = await scanCardQrFrame(drawCrop(el, frame.current, LIVE_SCAN_WIDTH));
        if (fields && !cancelled) {
          setQrSeen(true);
          const photo = drawCrop(el, frame.current, MAX_OUTPUT).toDataURL('image/jpeg', 0.92);
          rememberCardQr(photo, fields);
          onImage(photo);
          stop();
        }
      } catch { /* keep trying */ } finally { busy = false; }
    }, LIVE_SCAN_EVERY);
    return () => { cancelled = true; clearInterval(timer); };
  }, [open]);

  const fromFile = async (file?: File) => {
    if (!file || !file.type.startsWith('image/')) return;
    try { onImage(await shrinkFile(file)); } catch { setError(t('public.reg.cameraError')); }
  };

  return (
    <div className="adp-card-slot">
      <h3>{label}</h3>
      {open ? (
        <div className="adp-camera">
          <div className="adp-camera-view">
            <video ref={video} playsInline muted />
            <div ref={frame} className="adp-camera-frame" style={{ aspectRatio: String(CARD_RATIO) }} aria-hidden="true">
              <span /><span /><span /><span />
            </div>
            <div className={`adp-camera-hint${qrSeen ? ' ok' : ''}`}>{qrSeen ? t('public.reg.qrFound') : t('public.reg.fitCard')}</div>
          </div>
          <p>{t('public.reg.cameraHelp')}</p>
          <div className="adp-camera-actions">
            <button type="button" className="adp-btn adp-btn-ghost" onClick={stop}>{t('common.cancel')}</button>
            <button type="button" className="adp-btn adp-btn-primary adp-btn-xl adp-shutter" onClick={capture}><Icon.camera size={24} />{t('public.reg.capture')}</button>
          </div>
        </div>
      ) : image ? (
        <div className="adp-card-preview">
          <img src={image} alt={label} />
          <button type="button" className="adp-btn adp-btn-ghost" disabled={disabled} onClick={() => onImage('')}><Icon.repeat size={18} />{t('public.reg.retake')}</button>
        </div>
      ) : (
        <div className="adp-card-empty">
          <button type="button" className="adp-btn adp-btn-primary adp-btn-xl" disabled={disabled} onClick={() => void start()}><Icon.camera size={24} />{t('public.reg.useCamera')}</button>
          <label className="adp-btn adp-btn-outline">
            <Icon.file size={18} />{t('public.reg.upload')}
            <input type="file" accept="image/*" hidden disabled={disabled} onChange={(e) => { void fromFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </div>
      )}
      {error && <p className="adp-notice adp-notice-warn">{error}</p>}
    </div>
  );
};
