export type Facing = 'user' | 'environment';

export function cameraDirection(track: MediaStreamTrack): Facing | undefined {
  const mode = track.getSettings().facingMode;
  if (mode === 'user' || mode === 'environment') return mode;
  return labelDirection(track.label);
}

function labelDirection(label: string): Facing | undefined {
  if (/\b(rear|back|environment)\b/i.test(label)) return 'environment';
  if (/\b(front|user|facetime)\b/i.test(label)) return 'user';
}

// Prefer native capture dimensions. A forced widescreen crop loses much of
// the image on phones whose cameras normally deliver 4:3 frames.
export const cameraSize: MediaTrackConstraints = {
  width: { ideal: 1280 }, height: { ideal: 960 }, aspectRatio: { ideal: 4 / 3 },
  resizeMode: { ideal: 'none' },
} as MediaTrackConstraints;

export async function switchVideo(
  previous: MediaStreamTrack, from: Facing, sender: RTCRtpSender,
  active: () => boolean,
): Promise<{ track: MediaStreamTrack; facing: Facing; restored: boolean } | null> {
  const wanted = from === 'user' ? 'environment' : 'user';
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const inputs = devices.filter(d => d.kind === 'videoinput' && d.deviceId);
  const before = previous.getSettings().deviceId
    || (previous.label && inputs.find(d => d.label === previous.label)?.deviceId);
  const cameras = inputs.filter(d => d.deviceId !== before);
  const alternate = cameras.find(d => labelDirection(d.label) === wanted)
    ?? (before && cameras.length === 1 && !labelDirection(cameras[0].label) ? cameras[0] : undefined);
  const requests: MediaTrackConstraints[] = [{ facingMode: { exact: wanted } }];
  if (alternate) requests.push({ deviceId: { exact: alternate.deviceId } });
  let busy = false;
  const acquire = async (constraints: MediaTrackConstraints, restore = false) => {
    const media = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...cameraSize, ...constraints } });
    const track = media.getVideoTracks()[0];
    if (!track) return null;
    const direction = cameraDirection(track);
    const id = track.getSettings().deviceId;
    const sameDevice = before && id ? id === before : !direction && !!track.label && track.label === previous.label;
    if (!active() || track.readyState !== 'live' || (!restore && (direction === from || sameDevice))) {
      track.stop();
      return null;
    }
    busy = false;
    track.enabled = previous.enabled;
    try { await sender.replaceTrack(track); }
    catch {
      // A sender failure cannot be fixed by closing the working camera.
      track.stop();
      return null;
    }
    if (!active()) { track.stop(); return null; }
    return { track, facing: direction ?? (restore ? from : wanted), restored: restore };
  };

  // A few Android camera drivers allow only one open lens. Try a seamless
  // switch first, then release only the video track and retry on a busy error.
  for (let pass = 0; pass < 2 && active(); pass++) {
    for (const constraints of requests) {
      if (!active()) return null;
      try {
        const result = await acquire(constraints);
        if (result) return result;
      } catch (err) {
        const name = (err as Error).name;
        if (name === 'NotAllowedError') return null;
        if (['NotReadableError', 'AbortError', 'TrackStartError'].includes(name)) busy = true;
      }
    }
    if (!busy || pass || !active()) break;
    previous.stop();
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!active() || previous.readyState !== 'ended') return null;
  try {
    return await acquire(before ? { deviceId: { exact: before } } : { facingMode: { exact: from } }, true);
  } catch { return null; }
}
