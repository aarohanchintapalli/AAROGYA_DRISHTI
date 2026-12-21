import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listenAndroidWake } from '../../client/src/components/AIRobotAssistant/useWakeWord';

function dashboard() {
  const setWake = vi.fn();
  const onWake = vi.fn();
  const unavailable = vi.fn();
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const app = Object.assign(new EventTarget(), {
    DrishtiPortal: { setWake }, setTimeout, clearTimeout,
  });
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', app);
  const unsubscribe = listenAndroidWake('te-IN', onWake, unavailable);
  const signal = (detail: string) => app.dispatchEvent(Object.assign(new Event('drishti:wake'), { detail }));
  const visibility = (state: string) => {
    page.visibilityState = state;
    page.dispatchEvent(new Event('visibilitychange'));
  };
  return { setWake, visibility, onWake, unavailable, unsubscribe, signal };
}

describe('Android foreground wake bridge', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('pauses while hidden, resumes when visible and releases on call navigation', () => {
    const d = dashboard();
    expect(d.setWake).toHaveBeenLastCalledWith(true, 'te-IN');
    d.visibility('hidden');
    expect(d.setWake).toHaveBeenLastCalledWith(false, 'te-IN');
    d.signal('wake');
    expect(d.onWake).not.toHaveBeenCalled();
    d.visibility('visible');
    expect(d.setWake).toHaveBeenLastCalledWith(true, 'te-IN');
    d.unsubscribe?.();
    d.visibility('visible');
    d.signal('wake');
    expect(d.setWake).toHaveBeenLastCalledWith(false, 'te-IN');
    expect(d.onWake).not.toHaveBeenCalled();
  });

  it('handles partial and final matches once and cancels rearming when follow-up audio starts', () => {
    vi.useFakeTimers();
    const d = dashboard();
    d.signal('wake');
    d.signal('wake');
    expect(d.onWake).toHaveBeenCalledTimes(1);
    expect(d.onWake).toHaveBeenCalledWith();
    d.unsubscribe?.();
    vi.advanceTimersByTime(5000);
    expect(d.setWake.mock.calls).toEqual([[true, 'te-IN'], [false, 'te-IN']]);
  });

  it('uses only on-device wake recognition and ships the same pinned fallback in both builds', () => {
    const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
    const java = 'android-local/app/src/main/java/org/itda/drishtilocal/';
    const dashboardSource = read(java + 'DashboardWake.java');
    const offline = read(java + 'OfflineWake.java');
    expect(dashboardSource).toContain('SpeechRecognizer.createOnDeviceSpeechRecognizer(');
    expect(dashboardSource).not.toContain('SpeechRecognizer.createSpeechRecognizer(');
    expect(offline).toContain('PHRASES.contains(text)');
    expect(offline).toContain('put("[unk]")');
    expect(offline).not.toMatch(/android\.util\.Log|java\.net\.|okhttp/);
    const model = offline.match(/String MODEL = "([^"]+)"/)?.[1];
    expect(model).toBeTruthy();
    const prepare = read('android-local/build-local.ps1');
    expect(prepare).toContain(model + '.zip');
    expect(prepare).toContain('30F26242C4EB449F948E42CB302DD7A686CB29A3423A8367F99FF41780942498');
    for (const gradle of ['android-local/app/build.gradle', 'flutter_local/android/app/build.gradle']) {
      const config = read(gradle);
      expect(config).toContain('wake/' + model + '.zip');
      expect(config).toContain('com.alphacephei:vosk-android:0.3.75');
      expect(config).toContain('net.java.dev.jna:jna:5.18.1@aar');
    }
  });

  it.each(['unsupported', 'permission', 'language'])('stays off after %s', (reason) => {
    const d = dashboard();
    d.signal(reason);
    expect(d.unavailable).toHaveBeenCalledWith(reason);
    d.visibility('visible');
    d.signal('wake');
    expect(d.onWake).not.toHaveBeenCalled();
    expect(d.setWake).toHaveBeenLastCalledWith(false, 'te-IN');
    d.unsubscribe?.();
  });
});
