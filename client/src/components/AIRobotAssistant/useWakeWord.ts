import { useEffect, useRef } from 'react';
import { LanguageCode } from '../../i18n';

/*
 * "Hey Drishti" / "Hello Drishti" (also హే / హలో దృష్టి and हे / हैलो दृष्टि) wakes the assistant.
 * Opt-in only, because it keeps the microphone listening while the page is open; it uses the browser's own speech
 * recognition, pauses whenever the assistant itself is listening or speaking, and stops when the page is hidden.
 */
export const WAKE_PATTERN = /(hey|hello|hi|hai|హే|హాయ్|హలో|हे|हाय|हैलो|हेलो)[\s,!.]*(drishti|dristi|drishty|drushti|dhristi|dristy|दृष्टि|द्रष्टि|दृष्टी|దృష్టి|ద్రిష్టి)/i;

export function isWakePhrase(text: string): boolean {
  return WAKE_PATTERN.test(text.normalize('NFC'));
}

const BCP47: Record<string, string> = { en: 'en-IN', te: 'te-IN', hi: 'hi-IN' };

/** Subscribe only for the mounted, signed-in portal. Unmounting for a call releases the mic. */
export function listenAndroidWake(lang: string, wake: () => void, unavailable: (reason: string) => void) {
  const bridge = window.DrishtiPortal;
  if (!bridge?.setWake) { unavailable('unsupported'); return; }
  let active = false;
  let timer: number | undefined;
  let failed = false;
  const sync = () => {
    window.clearTimeout(timer);
    active = !failed && document.visibilityState === 'visible';
    bridge.setWake?.(active, lang);
  };
  const result = (event: Event) => {
    if (!active || document.visibilityState !== 'visible') return;
    active = false;
    const reason = (event as CustomEvent<string>).detail;
    if (reason !== 'wake') {
      failed = true;
      unavailable(reason);
      return;
    }
    wake();
    // Give the follow-up recorder priority. Speaking/listening tears down this subscription.
    timer = window.setTimeout(sync, 2500);
  };
  window.addEventListener('drishti:wake', result);
  document.addEventListener('visibilitychange', sync);
  sync();
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('drishti:wake', result);
    document.removeEventListener('visibilitychange', sync);
    bridge.setWake?.(false, lang);
  };
}

export function useWakeWord(options: { enabled: boolean; paused: boolean; lang: LanguageCode; onWake: () => void; onUnavailable?: (reason: string) => void }) {
  const { enabled, paused, lang, onWake, onUnavailable } = options;
  const wakeRef = useRef(onWake);
  wakeRef.current = onWake;
  const unavailableRef = useRef(onUnavailable);
  unavailableRef.current = onUnavailable;

  useEffect(() => {
    const Recognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!enabled || paused) return undefined;
    if (window.DrishtiDevice) {
      return listenAndroidWake(BCP47[lang] || 'en-IN', () => wakeRef.current(), reason => unavailableRef.current?.(reason));
    }
    if (!Recognition) { unavailableRef.current?.('unsupported'); return undefined; }
    let stopped = false;
    let restartTimer: number | undefined;
    let recognition: any = null;

    const start = () => {
      if (stopped || document.visibilityState !== 'visible') return;
      recognition = new Recognition();
      recognition.lang = BCP47[lang] || 'en-IN';
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 3;
      recognition.onresult = (event: any) => {
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          for (let j = 0; j < event.results[i].length; j += 1) {
            if (isWakePhrase(event.results[i][j].transcript || '')) {
              stopped = true;
              try { recognition.abort(); } catch { /* ignore */ }
              wakeRef.current();
              return;
            }
          }
        }
      };
      recognition.onerror = (event: any) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') { stopped = true; unavailableRef.current?.('permission'); }
      };
      recognition.onend = () => { if (!stopped) restartTimer = window.setTimeout(start, 400); };
      try { recognition.start(); } catch { restartTimer = window.setTimeout(start, 1500); }
    };
    const onVisibility = () => { if (document.visibilityState === 'visible' && !stopped) start(); else try { recognition?.abort(); } catch { /* ignore */ } };

    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      window.clearTimeout(restartTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      try { recognition?.abort(); } catch { /* ignore */ }
    };
  }, [enabled, paused, lang]);
}
