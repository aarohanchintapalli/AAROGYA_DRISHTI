import { androidDevice } from '../services/deviceInference';
import { useEffect, useState } from 'react';
import { accessToken, type Translate } from './lib';

const keys = ['calculus', 'ulcer'] as const;
type Pattern = { key: typeof keys[number]; score: number; cutoff: number; flagged: boolean };
type State = 'loading' | 'unavailable' | Pattern[];
const pct = (n: number) => (n * 100).toFixed(2) + '%';

export function checkedPatterns(data: any): Pattern[] {
  const values = data?.patterns;
  if (data?.version !== 'sonata-clip-linear-1' || data?.mouth_verified !== true ||
      data?.simulation !== true || !Array.isArray(values) || values.length !== keys.length ||
      !keys.every(key => values.some(item => item?.key === key && Number.isFinite(item.score) &&
        item.score >= 0 && item.score <= 1 && Number.isFinite(item.cutoff) && item.cutoff > 0 &&
        item.cutoff < 1 && item.flagged === (item.score >= item.cutoff)))) {
    throw Error('Invalid local model response');
  }
  return values;
}

export async function runPatterns(file: Blob, signal: AbortSignal) {
  if (!['localhost','127.0.0.1'].includes(location.hostname)) throw Error('Loopback required');
  if (androidDevice) {
    const { runOfflineScreening } = await import('../services/aiEngineService');
    const { patterns } = await runOfflineScreening(file);
    if (!patterns) throw Error('Model unavailable');
    return patterns;
  }
  const form = new FormData();
  form.append('image', file, file.type === 'image/png' ? 'photo.png' : 'photo.jpg');
  const res = await fetch('http://127.0.0.1:8001/patterns', {
    method: 'POST', body: form, redirect: 'error', credentials: 'omit', signal, referrerPolicy: 'no-referrer'
  });
  if (!res.ok) throw Error('Additional checks unavailable');
  return checkedPatterns(await res.json());
}

export function PatternChecks({ t, state }: { t: Translate; state: State }) {
  return <section className="photo-report extra-patterns">
    <h3>{t('research.title')}</h3>
    {typeof state === 'string' ? <p role="status">{t('research.' + state)}</p> : <>
      {state.map(({ key, score, cutoff, flagged }) => <div key={key} className="pattern-row">
        <strong>{t('research.' + key)}</strong>
        <p>{t(flagged ? 'research.yes' : 'research.no', { score: pct(score), limit: pct(cutoff) })}</p>
        {flagged && <p>{t('research.' + key + 'Ask')}</p>}
      </div>)}
      <small>{t('research.note')}</small>
    </>}
  </section>;
}

// The doctor and patient can opt in to a temporary local comparison on a demo record.
// Access still goes through authenticated private storage. No record is changed.
export function RecordPatternChecks({ fileId, t }: { fileId: string; t: Translate }) {
  const [requested, setRequested] = useState(false);
  const [state, setState] = useState<State>('loading');
  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    async function check() {
      const res = await fetch('/api/v1/storage/files/' + encodeURIComponent(fileId),
        { headers: { Authorization: 'Bearer ' + accessToken() }, signal, redirect: 'error' });
      if (!res.ok) throw Error('Private image unavailable');
      return runPatterns(await res.blob(), signal);
    }
    check().then(result => { if (!controller.signal.aborted) setState(result); })
      .catch(() => { if (!controller.signal.aborted) setState('unavailable'); });
    return () => controller.abort();
  }, [requested, fileId]);
  if ((!import.meta.env.DEV && !androidDevice) || !['localhost','127.0.0.1'].includes(location.hostname)) return null;
  return requested ? <PatternChecks t={t} state={state} /> : <div className="photo-report">
    <small>{t('research.consent')}</small>
    <button type="button" className="adp-btn adp-btn-outline" onClick={() => setRequested(true)}>{t('research.run')}</button>
  </div>;
}
