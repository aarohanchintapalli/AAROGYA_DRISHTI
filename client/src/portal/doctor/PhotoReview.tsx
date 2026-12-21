import { useState } from 'react';
import { LanguageCode } from '../../i18n';
import { api, fmtDateTime, newMutationId, Translate, useApi } from '../lib';
import { Card, Notice, Skeleton } from '../PortalShell';
import { RecordPatternChecks } from '../PatternChecks';
import { ModelComparison, PrivatePhoto, ScreeningSummary } from '../patient/ScreeningPage';

type Props = { t: Translate; lang: LanguageCode; patientId: string };
type Entry = { screeningId: string; createdAt: string; imageRef?: string; clinicianReview?: { status: string } };

export function PhotoReview({ t, lang, patientId }: Props) {
  const history = useApi<Entry[]>('/api/ai/screenings?patientId=' + encodeURIComponent(patientId), [patientId], 15000);
  const [id, select] = useState('');
  const photos = (history.data || []).filter(item => item.imageRef);
  if (history.error) return <Notice tone="error">{history.error}</Notice>;
  if (history.loading) return <Skeleton rows={2} />;
  if (!photos.length) return null;
  return <Card title={t('care.photos')} icon="scan">
    <label className="adp-field">{t('care.choosePhoto')}
      <select value={id} onChange={event => select(event.target.value)}>
        <option value="">{t('care.choosePhoto')}</option>
        {photos.map(item => <option key={item.screeningId} value={item.screeningId}>
          {fmtDateTime(item.createdAt, lang)} · {item.screeningId} · {t(item.clinicianReview?.status === 'PENDING' ? 'result.reviewPending' : 'result.reviewDone')}
        </option>)}
      </select>
    </label>
    {id && photos.some(row => row.screeningId === id) &&
      <ReviewDetails key={id} id={id} t={t} onSaved={history.reload} />}
  </Card>;
}

function ReviewDetails({ id, t, onSaved }: { id: string; t: Translate; onSaved: () => Promise<void> }) {
  const path = '/api/ai/screenings/' + encodeURIComponent(id);
  const summary = useApi<ScreeningSummary>(path + '/summary', [id]);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const result = summary.data;
  if (summary.error) return <Notice tone="error">{summary.error}</Notice>;
  if (!result || result.screeningId !== id) return <Skeleton rows={2} />;
  async function save(status: 'CONFIRMED' | 'OVERRIDDEN') {
    if (busy || !note.trim() || saved) return;
    setBusy(true);
    setError('');
    try {
      const response = await api<Entry>(path + '/review', {
        method: 'PATCH', body: JSON.stringify({ mutationId: newMutationId(), finalImpression: note.trim(), status })
      });
      if (response.screeningId !== id || response.clinicianReview?.status !== status) throw new Error(t('common.error'));
      setSaved(true);
      await Promise.all([summary.reload(), onSaved()]);
    } catch (e) { setError(e instanceof Error ? e.message : t('common.error')); }
    finally { setBusy(false); }
  }
  return <div style={{ display: 'grid', gap: 14, marginTop: 16 }}>
    {result.imageRef && <PrivatePhoto fileId={result.imageRef} alt={t('care.photos')} />}
    <ModelComparison screening={result} t={t} compact />
    {result.imageRef && <RecordPatternChecks key={result.imageRef} fileId={result.imageRef} t={t} />}
    {result.clinicianReview.status !== 'PENDING' || saved
      ? <Notice>{t('result.reviewDone')} · {result.clinicianReview.impression || ''}</Notice>
      : <>
        <label className="adp-field">{t('care.reviewNote')}
          <textarea value={note} disabled={busy} maxLength={600} rows={2} onChange={e => setNote(e.target.value)} />
        </label>
        {error && <Notice tone="error">{error}</Notice>}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="adp-btn adp-btn-primary" disabled={busy || !note.trim()} onClick={() => void save('CONFIRMED')}>{t('care.confirmReview')}</button>
          <button className="adp-btn adp-btn-outline" disabled={busy || !note.trim()} onClick={() => void save('OVERRIDDEN')}>{t('care.reviseReview')}</button>
        </div>
      </>}
  </div>;
}
