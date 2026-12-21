import { afterEach, describe, expect, it, vi } from 'vitest';
import { cameraDirection, switchVideo } from '../../client/src/services/consultationCamera.js';

function camera(deviceId: string, facingMode?: string, label = '') {
  const track = {
    kind: 'video', label, enabled: true, readyState: 'live',
    getSettings: () => ({ deviceId, facingMode }),
    stop: vi.fn(() => { track.readyState = 'ended'; }),
  };
  return track as unknown as MediaStreamTrack;
}

const stream = (track: MediaStreamTrack) => ({ getVideoTracks: () => [track] });
const active = () => true;
function setup(devices: string[][] = []) {
  const getUserMedia = vi.fn();
  const enumerateDevices = vi.fn(async () => devices.map(([deviceId, label]) => ({ kind: 'videoinput', deviceId, label })));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, enumerateDevices } });
  const replaceTrack = vi.fn(async () => undefined);
  return { getUserMedia, replaceTrack, sender: { replaceTrack } as unknown as RTCRtpSender };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Appointment room video switching', () => {
  it('uses reported facing first and recognizes Android labels when facing is missing', () => {
    expect(cameraDirection(camera('1', 'user', 'Back'))).toBe('user');
    expect(cameraDirection(camera('2', undefined, 'camera2 0, facing back'))).toBe('environment');
    expect(cameraDirection(camera('3', undefined, 'Front Camera'))).toBe('user');
    expect(cameraDirection(camera('4', undefined, 'Camera 4'))).toBeUndefined();
  });

  it.each([['user', 'environment'], ['environment', 'user']] as const)(
    'switches from %s to %s without reopening audio or unmuting video', async (from, to) => {
      const { sender, getUserMedia, replaceTrack } = setup();
      const original = camera('1', from);
      original.enabled = false;
      const next = camera('2', to);
      getUserMedia.mockResolvedValue(stream(next));
      expect(await switchVideo(original, from, sender, active)).toEqual({ track: next, facing: to, restored: false });
      expect(getUserMedia).toHaveBeenCalledWith({
        audio: false, video: expect.objectContaining({ facingMode: { exact: to }, resizeMode: { ideal: 'none' } }),
      });
      expect(next.enabled).toBe(false);
      expect(replaceTrack).toHaveBeenCalledWith(next);
      expect(original.stop).not.toHaveBeenCalled();
    },
  );

  it('rejects a repeated lens and retries a distinct camera by ID', async () => {
    const { sender, getUserMedia, replaceTrack } = setup([['1', 'Camera A'], ['2', 'Camera B']]);
    const original = camera('', undefined, 'Camera A');
    const repeated = camera('1', undefined, 'Camera A');
    const next = camera('2', undefined, 'Camera B');
    getUserMedia.mockResolvedValueOnce(stream(repeated)).mockResolvedValueOnce(stream(next));
    const result = await switchVideo(original, 'user', sender, active);
    expect(result?.track).toBe(next);
    expect(repeated.stop).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenNthCalledWith(2, {
      audio: false, video: expect.objectContaining({ deviceId: { exact: '2' } }),
    });
    expect(replaceTrack).toHaveBeenCalledOnce();
  });

  it('keeps the current camera when the only alternative is also front-facing', async () => {
    const { sender, getUserMedia, replaceTrack } = setup([['1', 'Front'], ['2', 'Front wide']]);
    const original = camera('1', 'user');
    const wrongLens = camera('2', 'user');
    getUserMedia.mockResolvedValue(stream(wrongLens));
    expect(await switchVideo(original, 'user', sender, active)).toBeNull();
    expect(original.stop).not.toHaveBeenCalled();
    expect(wrongLens.stop).toHaveBeenCalledOnce();
    expect(replaceTrack).not.toHaveBeenCalled();
  });

  it.each([true, false])('handles an exclusive camera driver when retry success is %s', async success => {
    vi.useFakeTimers();
    const { sender, getUserMedia, replaceTrack } = setup();
    const original = camera('front', 'user');
    const next = success ? camera('rear', 'environment') : camera('front', 'user');
    getUserMedia.mockRejectedValueOnce({ name: 'NotReadableError' });
    if (!success) getUserMedia.mockRejectedValueOnce({ name: 'NotFoundError' });
    getUserMedia.mockResolvedValueOnce(stream(next));
    const pending = switchVideo(original, 'user', sender, active);
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ track: next, facing: success ? 'environment' : 'user', restored: !success });
    if (!success) expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: false, video: expect.objectContaining({ deviceId: { exact: 'front' } }),
    });
    expect(original.stop).toHaveBeenCalledOnce();
    expect(replaceTrack).toHaveBeenCalledWith(next);
  });

  it('stops retrying if a device request is denied after a busy error', async () => {
    const { sender, getUserMedia, replaceTrack } = setup([['2', 'Rear']]);
    const original = camera('1', 'user');
    getUserMedia.mockRejectedValueOnce({ name: 'NotReadableError' }).mockRejectedValueOnce({ name: 'NotAllowedError' });
    expect(await switchVideo(original, 'user', sender, active)).toBeNull();
    expect(original.stop).not.toHaveBeenCalled();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(replaceTrack).not.toHaveBeenCalled();
  });

  it('keeps the working camera if WebRTC refuses the replacement', async () => {
    const { sender, getUserMedia, replaceTrack } = setup();
    const original = camera('1', 'user');
    const next = camera('2', 'environment');
    getUserMedia.mockResolvedValue(stream(next));
    replaceTrack.mockRejectedValueOnce({ name: 'AbortError' });
    expect(await switchVideo(original, 'user', sender, active)).toBeNull();
    expect(next.stop).toHaveBeenCalledOnce();
    expect(original.stop).not.toHaveBeenCalled();
  });

  it('closes a newly acquired lens if the user leaves mid-switch', async () => {
    const { sender, getUserMedia, replaceTrack } = setup();
    const next = camera('2', 'environment');
    let open = true;
    getUserMedia.mockImplementation(async () => { open = false; return stream(next); });
    expect(await switchVideo(camera('1', 'user'), 'user', sender, () => open)).toBeNull();
    expect(next.stop).toHaveBeenCalledOnce();
    expect(replaceTrack).not.toHaveBeenCalled();
  });
});
