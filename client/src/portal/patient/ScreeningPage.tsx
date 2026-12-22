import React, { useEffect, useRef, useState } from 'react';
import { LanguageCode } from '../../i18n';
import { Card, Empty, Notice, PageHeader, Skeleton, StatusPill } from '../PortalShell';
import { Icon } from '../icons';
import { PhotoReport, explainPhoto } from '../PhotoReport';
import { PatternChecks, RecordPatternChecks } from '../PatternChecks';
import reference from '../../services/scoreReference.json';
import { accessToken, api, ApiError, fmtDateTime, isNetworkError, newMutationId, Translate, useApi } from '../lib';
import { OfflineScreeningResult, runOfflineScreening } from '../../services/aiEngineService';
import { prepareScreeningPhoto, temporaryScreeningFailure } from '../../services/screeningPhoto';
import { queueOfflineScreening } from '../../offline/screeningOutbox';
import type { ScreeningOutboxItem } from '../../db/aarogyaDb';

export interface ModelCard {
  validated: boolean; disclaimer: string;
  modelVersion?: string; datasetDescription?: string; sampleSize?: number; evaluatedAt?: string;
  accuracy?: number; sensitivity?: number; specificity?: number; notes?: string;
}
export type LesionGroup = 'typical' | 'irritation' | 'patch_to_monitor' | 'high_concern';
export interface TrainedModels {
  lesion: {
    group: LesionGroup; confidence: number | null;
    referralNeeded?: boolean; breakdown?: Array<{ group: LesionGroup; probability: number }>; modelVersion?: string | null;
  } | null;
  dental: Array<{ finding: 'caries' | 'gingivitis'; flagged: boolean; probability?: number | null; threshold?: number | null }>;
  dentalModelVersion?: string | null;
}
export interface CloudAnalysis {
  riskLevel: 'low' | 'moderate' | 'high'; confidence: number | null; provider: string; model: string | null;
}
export interface ScreeningSummary {
  screeningId: string; createdAt: string; reanalysisOf: string | null; imageRef: string | null;
  analysisSource: 'detailed' | 'basic'; analyzedBy: string | null; lowConfidence: boolean;
  riskLevel: 'low' | 'moderate' | 'high'; summary: string | null; observedCondition: string | null;
  findingType: string | null; findingTypeLabel: string | null; anatomicalSite: string | null;
  trainedModels: TrainedModels;
  cloudAnalysis?: CloudAnalysis | null;
  visualFindings: string[]; imageObservation: string | null;
  possibleConditions: string[]; possibleCauses: string[]; reasons: string[]; warningSigns: string[];
  thingsToAvoid: string[]; whatToTellDoctor: string[]; whenToSeekReview: string[];
  confidence: number | null; imageQuality: { ok: boolean; reason: string | null } | null;
  nextStep: { urgency: 'routine' | 'soon' | 'urgent'; withinDays: number; text: string; suggestedDoctorType: string | null; facility: string | null; reason: string | null };
  modelVersion: string | null;
  clinicianReview: { status: string; reviewedAt: string | null; impression: string | null };
  label: string; disclaimer: string; modelCard: ModelCard;
}
export interface ScreeningListItem { screeningId: string; createdAt: string; riskLevel?: 'low' | 'moderate' | 'high'; clinicianReviewStatus?: string }

const pct = (value?: number | null) => (typeof value === 'number' ? `${Math.round(value * 100)}%` : '—');
const RISK_TONE = { low: 'green', moderate: 'amber', high: 'red' } as const;

/* ---------- Small building blocks ---------- */
const Ring: React.FC<{ value: number }> = ({ value }) => {
  const r = 30; const c = 2 * Math.PI * r; const v = Math.max(0, Math.min(1, value));
  const color = v >= 0.75 ? 'var(--adp-primary)' : v >= 0.5 ? '#f59e0b' : '#e5484d';
  return (
    <svg width="76" height="76" viewBox="0 0 76 76" role="img" aria-label={`${Math.round(v * 100)}%`}>
      <circle cx="38" cy="38" r={r} fill="none" stroke="var(--adp-border)" strokeWidth="8" />
      <circle cx="38" cy="38" r={r} fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" strokeDasharray={`${c * v} ${c}`} transform="rotate(-90 38 38)" />
      <text x="38" y="43" textAnchor="middle" fontSize="15" fontWeight="800" fill="var(--adp-text)">{Math.round(v * 100)}%</text>
    </svg>
  );
};

const Section: React.FC<{ icon: keyof typeof Icon; title: string; children: React.ReactNode; wide?: boolean }> = ({ icon, title, children, wide }) => {
  const IconCmp = Icon[icon];
  return <section className={`adp-panel${wide ? ' adp-panel-wide' : ''}`}><h3><IconCmp size={18} />{title}</h3>{children}</section>;
};

const Bullets: React.FC<{ items: string[] }> = ({ items }) => <ul className="adp-bullets">{items.map((item) => <li key={item}>{item}</li>)}</ul>;

/** Loads the private screening photo with the user's token (never a public URL). */
export const PrivatePhoto: React.FC<{ fileId: string; alt: string }> = ({ fileId, alt }) => {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let url = ''; let alive = true;
    fetch(`/api/v1/storage/files/${encodeURIComponent(fileId)}`, { headers: { Authorization: `Bearer ${accessToken()}` } })
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error('photo unavailable'))))
      .then((blob) => { if (alive && blob.type.startsWith('image/')) { url = URL.createObjectURL(blob); setSrc(url); } })
      .catch(() => { /* photo is optional */ });
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [fileId]);
  return src ? <img className="adp-result-photo" src={src} alt={alt} /> : null;
};

/* ---------- Trained models vs Gemini, side by side (patient and doctor panels) ---------- */
type ComparableScreening = Pick<ScreeningSummary, 'trainedModels' | 'findingTypeLabel' | 'anatomicalSite' | 'visualFindings' | 'observedCondition'> & { cloudAnalysis?: CloudAnalysis | null };

const PROVIDER_NAME: Record<string, string> = { gemini: 'Gemini', grok: 'Grok', cloudflare: 'Cloudflare' };

const Bar: React.FC<{ value: number; tone?: 'green' | 'amber' | 'red' | 'blue'; marker?: number | null }> = ({ value, tone = 'blue', marker }) => (
  <span className={`adp-bar adp-bar-${tone}`} aria-hidden="true">
    <span style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} />
    {typeof marker === 'number' && <i style={{ left: `${Math.round(Math.max(0, Math.min(1, marker)) * 100)}%` }} />}
  </span>
);
const GROUP_TONE: Record<LesionGroup, 'green' | 'amber' | 'red' | 'blue'> = { typical: 'green', irritation: 'blue', patch_to_monitor: 'amber', high_concern: 'red' };

export const ModelComparison: React.FC<{ t: Translate; screening: ComparableScreening; compact?: boolean }> = ({ t, screening, compact }) => {
  const trained = screening.trainedModels;
  const lesion = trained?.lesion || null;
  const dental = trained?.dental || [];
  const cloud = screening.cloudAnalysis || null;
  const findings = (screening.visualFindings || []).slice(0, compact ? 3 : 6);
  const providerName = cloud ? (PROVIDER_NAME[cloud.provider] || cloud.provider) : 'Gemini';
  const hasReport = trained && !!explainPhoto(trained, t);
  const referral = lesion ? (lesion.referralNeeded ?? (lesion.group === 'patch_to_monitor' || lesion.group === 'high_concern'))
    || (lesion.modelVersion === reference.liningVersion && lesion.confidence != null && lesion.confidence < reference.reviewThreshold) : null;
  const versions = [lesion?.modelVersion, trained?.dentalModelVersion].filter(Boolean).join(' · ');
  const [showModel, setShowModel] = useState(false);
  const trainedPanel = (
      <div className="adp-compare-col" data-source="trained">
        <header>
          <Icon.scan size={18} />
          <div><strong>{t('result.compareTrained')}</strong><small>{t('result.compareTrainedSub')}</small></div>
        </header>
        {lesion || dental.length ? (
          <>
            {referral !== null && (
              <div className={`adp-verdict adp-verdict-${referral ? (lesion?.group === 'high_concern' ? 'red' : 'amber') : 'green'}`}>
                <small>{t('result.referralQ')}</small>
                <strong>{referral ? t('result.referralYes') : t('result.referralNo')}</strong>
              </div>
            )}
            {lesion && (
              <div className="adp-stack">
                <small className="adp-stack-label">{t('result.trainedLining')}</small>
                <strong>{t(`result.group_${lesion.group}`)}</strong>
                {lesion.confidence !== null && <span className="adp-bar-row"><Bar value={lesion.confidence} tone={GROUP_TONE[lesion.group]} /><b>{pct(lesion.confidence)}</b></span>}
              </div>
            )}
            {!compact && !hasReport && lesion?.breakdown && lesion.breakdown.length > 1 && (
              <div className="adp-stack">
                <small className="adp-stack-label">{t('result.allScores')}</small>
                {lesion.breakdown.map((item) => (
                  <div key={item.group} className="adp-score">
                    <span>{t(`result.group_${item.group}`)}</span>
                    <span className="adp-bar-row"><Bar value={item.probability} tone={GROUP_TONE[item.group]} /><b>{pct(item.probability)}</b></span>
                  </div>
                ))}
              </div>
            )}
            {dental.length > 0 && (
              <div className="adp-stack">
                <small className="adp-stack-label">{t('result.dentalTitle')}</small>
                {dental.map((item) => (
                  <div key={item.finding} className="adp-score">
                    <span>{t(`result.dental_${item.finding}`)} <StatusPill tone={item.flagged ? 'amber' : 'green'}>{t(item.flagged ? 'result.dentalFlagged' : 'result.dentalNotFlagged')}</StatusPill></span>
                    {!compact && typeof item.probability === 'number' && <span className="adp-bar-row"><Bar value={item.probability} tone={item.flagged ? 'amber' : 'green'} marker={item.threshold} /><b>{pct(item.probability)}</b></span>}
                  </div>
                ))}
              </div>
            )}
            {!compact && versions && <small className="adp-muted">{t('result.modelVersion')}: {versions}</small>}
          </>
        ) : <p className="adp-muted">{t('result.compareTrainedNone')}</p>}
      </div>
  );
  const cloudPanel = (
      <div className="adp-compare-col" data-source="cloud">
        <header>
          <Icon.stethoscope size={18} />
          <div><strong>{t('result.compareCloud', { p: providerName })}</strong><small>{cloud?.model || t('result.compareCloudSub')}</small></div>
        </header>
        {cloud ? (
          <>
            <div className={`adp-verdict adp-verdict-${RISK_TONE[cloud.riskLevel]}`}>
              <small>{t('result.severity')}</small>
              <strong>{t(`result.${cloud.riskLevel}`)}</strong>
            </div>
            {cloud.confidence !== null && (
              <div className="adp-stack">
                <small className="adp-stack-label">{t('result.confidence')}</small>
                <span className="adp-bar-row"><Bar value={cloud.confidence} /><b>{pct(cloud.confidence)}</b></span>
              </div>
            )}
            {screening.findingTypeLabel && <div className="adp-stack"><small className="adp-stack-label">{t('result.findingType')}</small><strong>{screening.findingTypeLabel}</strong></div>}
            {screening.anatomicalSite && <div className="adp-stack"><small className="adp-stack-label">{t('result.site')}</small><strong>{screening.anatomicalSite}</strong></div>}
            {findings.length > 0 ? <div className="adp-stack"><small className="adp-stack-label">{t('result.whatSeen')}</small><Bullets items={findings} /></div>
              : screening.observedCondition ? <p>{screening.observedCondition}</p> : null}
          </>
        ) : (
          <div className="adp-compare-empty">
            <Icon.alert size={22} />
            <p>{t('result.compareCloudNone')}</p>
          </div>
        )}
      </div>
  );
  // Without a cloud result (offline or no key) the trained model is the only result, so it is shown directly.
  if (!cloud) {
    return (
      <section className={`adp-compare${compact ? ' adp-compare-compact' : ''}`} aria-label={t('result.compareTitle')}>
        {trainedPanel}
        {hasReport && <div className="adp-compare-col"><PhotoReport models={trained} t={t} /></div>}
        {!compact && <p className="adp-muted adp-compare-note">{t('result.cloudMissingNote')}</p>}
      </section>
    );
  }
  return (
    <section className={`adp-compare adp-compare-main${compact ? ' adp-compare-compact' : ''}`} aria-label={t('result.compareTitle')}>
      {cloudPanel}
      {(lesion || dental.length > 0) && (
        <button type="button" className="adp-btn adp-btn-outline adp-model-toggle" aria-expanded={showModel} onClick={() => setShowModel((v) => !v)}>
          <Icon.scan size={18} />
          {showModel ? t('result.hideModel') : t('result.showModel')}
          {!showModel && referral && <span className="adp-model-flag">{t('result.modelFlagged')}</span>}
        </button>
      )}
      {showModel && (
        <>
          {trainedPanel}
        {hasReport && <div className="adp-compare-col"><PhotoReport models={trained} t={t} /></div>}
          <p className="adp-muted adp-compare-note">{t('result.modelSecondaryNote')}</p>
        </>
      )}
    </section>
  );
};

/* ---------- Result view ---------- */
export const ScreeningResultView: React.FC<{ t: Translate; lang: LanguageCode; summary: ScreeningSummary; onBook: () => void; onOpenResult?: (id: string) => void }> = ({ t, lang, summary, onBook, onOpenResult }) => {
  const level = summary.riskLevel;
  const levelIndex = level === 'low' ? 0 : level === 'moderate' ? 1 : 2;
  const card = summary.modelCard;
  const detailed = summary.analysisSource === 'detailed';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mutationId = useRef(newMutationId());
  const watchFor = [...summary.warningSigns, ...summary.whenToSeekReview];

  const rerun = async () => {
    setBusy(true); setError('');
    try {
      const data = await api<{ screeningId: string }>(`/api/ai/screenings/${encodeURIComponent(summary.screeningId)}/reanalyze`, { method: 'POST', body: JSON.stringify({ clientId: mutationId.current, language: lang }) });
      onOpenResult?.(data.screeningId);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.error'));
      mutationId.current = newMutationId();
    } finally { setBusy(false); }
  };

  return (
    <div className="adp-result">
      {/* Header */}
      <Card>
        <div className="adp-result-top">
          <div style={{ display: 'grid', gap: 14, minWidth: 0 }}>
            <div className="adp-result-head">
              <div>
                <h2 style={{ fontSize: '1.3rem' }}>{summary.reanalysisOf ? t('result.newResult') : t('result.title')}</h2>
                <p style={{ color: 'var(--adp-text-3)', fontSize: '.85rem' }}>{fmtDateTime(summary.createdAt, lang)} · {summary.screeningId}</p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <StatusPill tone={detailed ? 'green' : 'gray'}>{detailed ? t('result.analyzedDetailed') : t('result.analyzedBasic')}</StatusPill>
                <span className="adp-tag-demo"><Icon.alert size={14} />{t('common.demoAi')}</span>
              </div>
            </div>

            <div className={`adp-severity adp-severity-${level}`}>
              <div className="adp-severity-top">
                <div><small>{t('result.severity')}</small><strong>{t(`result.${level}`)}</strong></div>
                <p style={{ maxWidth: 420, color: 'var(--adp-text-2)', fontWeight: 600 }}>{t(`result.${level}Hint`)}</p>
              </div>
              <div className="adp-meter" aria-hidden="true">{[0, 1, 2].map((index) => <span key={index} className={index <= levelIndex ? `on-${level}` : ''} />)}</div>
              <div className="adp-meter-labels" aria-hidden="true"><span>{t('result.low')}</span><span>{t('result.moderate')}</span><span>{t('result.high')}</span></div>
            </div>
          </div>
        </div>

        {!detailed && (
          <div className="adp-basic-warning" role="status">
            <Icon.alert size={22} />
            <div style={{ flex: 1, minWidth: 220 }}>
              <strong>{t('result.compareTrained')}</strong>
              <p>{t('photoReport.local')}</p>
              {error && <p style={{ color: 'var(--adp-red)', marginTop: 6 }}>{error}</p>}
            </div>
            {summary.imageRef && onOpenResult && (
              <button type="button" className="adp-btn adp-btn-primary" disabled={busy} onClick={() => void rerun()}>
                <Icon.scan size={18} />{busy ? t('result.rerunning') : t('result.rerun')}
              </button>
            )}
          </div>
        )}

        {summary.summary && (
          <div className="adp-summary">
            <h3>{t('result.summary')}</h3>
            <p>{summary.summary}</p>
          </div>
        )}
      </Card>

      {summary.imageQuality && !summary.imageQuality.ok && <Notice tone="warn">{t('result.imageQuality')}{summary.imageQuality.reason ? `: ${summary.imageQuality.reason}` : ''}</Notice>}

      {/* Trained models and Gemini, side by side */}
      <Card title={t('result.mainAiTitle')} icon="stethoscope">
        <ModelComparison t={t} screening={summary} />
        {summary.imageRef && <RecordPatternChecks key={summary.imageRef} fileId={summary.imageRef} t={t} />}
        {summary.imageObservation && <p className="adp-muted" style={{ marginTop: 10 }}>{summary.imageObservation}</p>}
      </Card>

      {/* Details */}
      <div className="adp-result-grid">
        {summary.possibleConditions.length > 0 && (
          <Section icon="stethoscope" title={t('result.possibleConditions')}>
            <div className="adp-chips">{summary.possibleConditions.map((item) => <span key={item} className="adp-chip">{item}</span>)}</div>
            <p className="adp-muted" style={{ marginTop: 10 }}>{t('result.possibleConditionsNote')}</p>
          </Section>
        )}

        {(summary.possibleCauses.length > 0 || summary.reasons.length > 0) && (
          <Section icon="alert" title={t('result.whyFlagged')}>
            {summary.possibleCauses.length > 0 && <><p className="adp-subhead">{t('result.causes')}</p><Bullets items={summary.possibleCauses} /></>}
            {summary.reasons.length > 0 && <><p className="adp-subhead" style={{ marginTop: 10 }}>{t('result.reportedFactors')}</p><Bullets items={summary.reasons} /></>}
          </Section>
        )}

        {watchFor.length > 0 && (
          <Section icon="bell" title={t('result.warning')}>
            <Bullets items={Array.from(new Set(watchFor)).slice(0, 6)} />
          </Section>
        )}

        {(summary.whatToTellDoctor.length > 0 || summary.thingsToAvoid.length > 0) && (
          <Section icon="file" title={t('result.beforeVisit')}>
            {summary.whatToTellDoctor.length > 0 && <><p className="adp-subhead">{t('result.tellDoctor')}</p><Bullets items={summary.whatToTellDoctor} /></>}
            {summary.thingsToAvoid.length > 0 && <><p className="adp-subhead" style={{ marginTop: 10 }}>{t('result.avoid')}</p><Bullets items={summary.thingsToAvoid} /></>}
          </Section>
        )}

        <Section icon="check" title={t('result.confidence')}>
          <div className="adp-gauge">
            {summary.confidence !== null ? <Ring value={summary.confidence} /> : <strong>—</strong>}
            <div>
              <p>{t('result.confidenceHint')}</p>
              {summary.analyzedBy && <p className="adp-muted" style={{ marginTop: 6 }}>{t('result.analysedBy', { m: summary.analyzedBy })}</p>}
            </div>
          </div>
        </Section>

        <Section icon="shield" title={t('result.modelAccuracy')}>
          {card?.validated ? (
            <div style={{ display: 'grid', gap: 10 }}>
              <div className="adp-metrics">
                <div className="adp-metric"><small>{t('result.accuracy')}</small><strong>{pct(card.accuracy)}</strong></div>
                {typeof card.sensitivity === 'number' && <div className="adp-metric"><small>{t('result.sensitivity')}</small><strong>{pct(card.sensitivity)}</strong></div>}
                {typeof card.specificity === 'number' && <div className="adp-metric"><small>{t('result.specificity')}</small><strong>{pct(card.specificity)}</strong></div>}
              </div>
              <p className="adp-muted">{t('result.measuredOn', { n: card.sampleSize ?? '?', dataset: card.datasetDescription ?? '' })} · {card.modelVersion} · {card.evaluatedAt}</p>
            </div>
          ) : (
            <div>
              <StatusPill tone="gray">{t('result.notValidated')}</StatusPill>
              <p className="adp-muted" style={{ marginTop: 8 }}>{t('result.notValidatedHint')}</p>
            </div>
          )}
        </Section>
      </div>

      {/* Next step */}
      <div className="adp-next">
        <div style={{ minWidth: 0 }}>
          <strong>{t('result.nextStep')}: {t('result.withinDays', { d: summary.nextStep.withinDays })}</strong>
          <p>{summary.nextStep.text}</p>
          <div className="adp-next-meta">
            {summary.nextStep.suggestedDoctorType && <span><Icon.stethoscope size={16} />{t('result.suggestedDoctor')}: {summary.nextStep.suggestedDoctorType}</span>}
            {summary.nextStep.facility && <span><Icon.clinic size={16} />{t('result.facility')}: {summary.nextStep.facility}</span>}
          </div>
        </div>
        <button type="button" className="adp-btn" onClick={onBook}><Icon.calendar size={18} />{t('result.bookNow')}</button>
      </div>

      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong>{t('result.clinicianReview')}:</strong>
          {summary.clinicianReview.status === 'PENDING'
            ? <StatusPill tone="amber">{t('result.reviewPending')}</StatusPill>
            : <StatusPill tone="green">{t('result.reviewDone')}</StatusPill>}
          {summary.clinicianReview.impression && <span style={{ color: 'var(--adp-text-2)' }}>{summary.clinicianReview.impression}</span>}
          {summary.reanalysisOf && onOpenResult && <button type="button" className="adp-link" style={{ marginLeft: 'auto' }} onClick={() => onOpenResult(summary.reanalysisOf!)}>{t('result.viewOriginal')}</button>}
        </div>
      </Card>

      <p className="adp-disclaimer"><Icon.alert size={18} />{t('result.disclaimer')}</p>
    </div>
  );
};

/* ---------- Result loader page ---------- */
export const ScreeningResultPage: React.FC<{ t: Translate; lang: LanguageCode; screeningId: string; onBook: () => void; onBack: () => void; onOpenResult: (id: string) => void }> = ({ t, lang, screeningId, onBook, onBack, onOpenResult }) => {
  const { data, error, loading, reload } = useApi<ScreeningSummary>(`/api/ai/screenings/${encodeURIComponent(screeningId)}/summary?lang=${lang}`, [screeningId, lang]);
  return (
    <>
      <button type="button" className="adp-link" onClick={onBack}>← {t('common.back')}</button>
      {loading ? <Skeleton rows={3} label={t('common.loading')} /> : error ? <><Notice tone="error">{error}</Notice><button type="button" className="adp-btn adp-btn-outline" onClick={() => void reload()}>{t('common.retry')}</button></>
        : data ? <ScreeningResultView t={t} lang={lang} summary={data} onBook={onBook} onOpenResult={onOpenResult} /> : null}
    </>
  );
};

/* ---------- History list (also used on Records page) ---------- */
export const ScreeningHistory: React.FC<{ t: Translate; lang: LanguageCode; patientId?: string; onOpen: (id: string) => void; limit?: number }> = ({ t, lang, patientId, onOpen, limit }) => {
  const { data, error, loading } = useApi<ScreeningListItem[]>(patientId ? `/api/ai/screenings?patientId=${encodeURIComponent(patientId)}` : null, [patientId]);
  const items = (data || []).slice(0, limit || 100);
  if (loading) return <Skeleton rows={2} label={t('common.loading')} />;
  if (error) return <Notice tone="error">{error}</Notice>;
  if (!items.length) return <Empty icon="scan">{t('screening.noHistory')}</Empty>;
  return (
    <div className="adp-list">
      {items.map((item) => (
        <button key={item.screeningId} type="button" className="adp-quick-item" onClick={() => onOpen(item.screeningId)}>
          <span className="adp-quick-icon"><Icon.scan size={22} /></span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <strong>{fmtDateTime(item.createdAt, lang)}</strong>
            <small>{item.clinicianReviewStatus === 'PENDING' ? t('result.reviewPending') : t('result.reviewDone')}</small>
          </span>
          {item.riskLevel && <StatusPill tone={RISK_TONE[item.riskLevel]}>{t(`result.${item.riskLevel}`)}</StatusPill>}
          <Icon.chevron size={18} />
        </button>
      ))}
    </div>
  );
};

/* ---------- Upload + analyse ---------- */
/* ---------- Result taken without internet (on-device models; full analysis follows after sync) ---------- */
export const OfflineScreeningResultView: React.FC<{ t: Translate; result: OfflineScreeningResult; onAnother: () => void; retry?: () => void; busy?: boolean }> = ({ t, result, onAnother, retry, busy }) => {
  const level = result.riskLevel;
  const levelIndex = ['low', 'moderate', 'high'].indexOf(level);
  return (
    <Card>
      <div className="adp-result-head">
        <div><h2 style={{ fontSize: '1.3rem' }}>{t(retry ? 'screening.localPreview' : 'result.offlineTitle')}</h2><p className="adp-muted">{t(retry ? 'screening.notSaved' : 'result.offlineSaved')}</p></div>
        <span className="adp-tag-demo"><Icon.alert size={14} />{t('common.demoAi')}</span>
      </div>
      <Notice tone="warn">{t(retry ? 'screening.localOnly' : 'result.offlineNote')}</Notice>
      {retry && <button type="button" className="adp-btn adp-btn-primary" disabled={busy} onClick={retry}>{busy ? t('screening.analyzing') : t('common.retry')}</button>}
      {result.patterns && <PatternChecks state={result.patterns} t={t} />}
      <div className={`adp-severity adp-severity-${level}`} style={{ marginTop: 12 }}>
        <div className="adp-severity-top">
          <div><small>{t('result.severity')}</small><strong>{t(`result.${level}`)}</strong></div>
          <p style={{ maxWidth: 420, color: 'var(--adp-text-2)', fontWeight: 600 }}>{t(`result.${level}Hint`)}</p>
        </div>
        <div className="adp-meter" aria-hidden="true">{[0, 1, 2].map((index) => <span key={index} className={index <= levelIndex ? `on-${level}` : ''} />)}</div>
      </div>
      {result.lesion && (
        <div className="adp-stack" style={{ marginTop: 12 }}>
          <small className="adp-stack-label">{t('result.trainedTitle')}</small>
          <strong>{t(`result.group_${result.lesion.group}`)}</strong>
          {result.lesion.breakdown.map((row) => (
            <div key={row.group} className="adp-score">
              <span>{t(`result.group_${row.group}`)}</span>
              <span className="adp-bar-row"><Bar value={row.probability} tone={GROUP_TONE[row.group]} /><b>{pct(row.probability)}</b></span>
            </div>
          ))}
        </div>
      )}
      {result.dental.some((d) => d.flagged) && (
        <div className="adp-stack" style={{ marginTop: 12 }}>
          <small className="adp-stack-label">{t('result.dentalTitle')}</small>
          {result.dental.filter((d) => d.flagged).map((d) => <span key={d.finding}>{t(`result.dental_${d.finding}`)}</span>)}
        </div>
      )}
      {!result.imageQuality.ok && <Notice tone="warn">{t('result.offlineQuality')}</Notice>}
      <button type="button" className="adp-btn adp-btn-outline" style={{ marginTop: 14 }} disabled={busy} onClick={onAnother}><Icon.camera size={18} />{t('result.offlineAnother')}</button>
      <p className="adp-disclaimer"><Icon.alert size={18} />{t('result.disclaimer')}</p>
    </Card>
  );
};

export const ScreeningPage: React.FC<{
  t: Translate; lang: LanguageCode; patientId?: string; onOpenResult: (id: string) => void; onBook: () => void;
  /** Consent recorded on this phone while offline; it is saved on the server before the screening uploads. */
  pendingConsent?: ScreeningOutboxItem['consent'];
  patientLabel?: string;
}> = ({ t, lang, patientId, onOpenResult, pendingConsent, patientLabel }) => {
  const [previewOnly, setPreviewOnly] = useState(false);
  const [offlineResult, setOfflineResult] = useState<OfflineScreeningResult | null>(null);
  // "pending:<mutationId>" = a patient registered offline whose server ID is not known yet.
  const pendingPatientMutationId = patientId?.startsWith('pending:') ? patientId.slice(8) : undefined;
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cameraError, setCameraError] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const clientId = useRef(newMutationId());

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  useEffect(() => {
    if (!cameraStream || !videoRef.current) return;
    const video = videoRef.current;
    video.srcObject = cameraStream;
    void video.play().then(() => setCameraReady(Boolean(video.videoWidth && video.videoHeight))).catch(() => setCameraError(t('screening.cameraPlayError')));
    return () => { video.srcObject = null; };
  }, [cameraStream, t]);
  useEffect(() => () => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const stopCamera = () => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    setCameraStream(null);
    setCameraReady(false);
  };

  const startCamera = async () => {
    setCameraError('');
    setError('');
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(t('screening.cameraSecureContext'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      cameraStreamRef.current = stream;
      setCameraReady(false);
      setCameraStream(stream);
    } catch (cause) {
      const name = cause instanceof Error ? cause.name : '';
      setCameraError(name === 'NotAllowedError' || name === 'PermissionDeniedError'
        ? t('screening.cameraPermission')
        : name === 'NotFoundError' || name === 'DevicesNotFoundError'
          ? t('screening.cameraUnavailable')
          : name === 'NotReadableError' || name === 'TrackStartError'
            ? t('screening.cameraBusy')
            : t('screening.cameraStartError'));
    }
  };

  const captureFromCamera = async () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !cameraReady || !video.videoWidth || !video.videoHeight) {
      setCameraError(t('screening.cameraNotReady'));
      return;
    }
    const maxDimension = 1920;
    const scale = Math.min(1, maxDimension / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext('2d');
    if (!context) { setCameraError(t('screening.cameraCaptureError')); return; }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      if (!blob) throw new Error('capture');
      choose(new File([blob], `patient-screening-${Date.now()}.jpg`, { type: 'image/jpeg', lastModified: Date.now() }));
      stopCamera();
      setCameraError('');
    } catch {
      setCameraError(t('screening.cameraCaptureError'));
    }
  };

  const choose = (next: File | undefined) => {
    setError('');
    setCameraError('');
    if (!next) return;
    if (!next.type.startsWith('image/')) { setError(t('screening.photoRequired')); return; }
    setFile(next); setPreview(URL.createObjectURL(next));
    clientId.current = newMutationId();
  };

  const selectGallery = async (source?: File) => {
    if (!source || busy) return;
    setBusy(true);
    removePhoto();
    try { choose(await prepareScreeningPhoto(source)); }
    catch { setError(t('screening.invalidFile')); }
    finally { setBusy(false); }
  };

  const removePhoto = () => {
    setFile(null);
    setPreview('');
    setError('');
    setCameraError('');
    clientId.current = newMutationId();
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const analyse = async () => {
    if (!file) { setError(t('screening.photoRequired')); return; }
    if (!patientId) { setError(t('common.error')); return; }
    setBusy(true); setError('');
    setPreviewOnly(false);
    setOfflineResult(null);
    const saveOffline = async () => {
      const localResult = await runOfflineScreening(file);
      await queueOfflineScreening({
        clientId: clientId.current,
        patientId: pendingPatientMutationId ? undefined : patientId,
        pendingPatientMutationId,
        patientLabel,
        language: lang,
        consent: pendingConsent,
        photo: file,
        localResult,
      });
      setOfflineResult(localResult);
    };
    try {
      if (!navigator.onLine || pendingPatientMutationId || pendingConsent) { await saveOffline(); return; }
      const form = new FormData();
      form.append('image', file, file.name || 'oral-photo.jpg');
      form.append('patientId', patientId);
      form.append('consentGiven', 'true');
      form.append('clientId', clientId.current);
      form.append('language', lang);
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 90000);
      try {
        const result = await api<{ screeningId: string }>('/api/ai/analyze', { method: 'POST', body: form, signal: controller.signal });
        if (!result?.screeningId) throw new ApiError(t('common.error'), 502);
        onOpenResult(result.screeningId);
      } finally { window.clearTimeout(timeout); }
    } catch (e) {
      if (e instanceof ApiError && temporaryScreeningFailure(e.status, e.code)) {
        // A gateway timeout can arrive after a successful save. Keep the same
        // clientId for retries and never claim an unconfirmed upload was saved.
        try {
          const local = await runOfflineScreening(file);
          setPreviewOnly(true);
          setOfflineResult(local);
        } catch (localError) {
          setError(localError instanceof Error ? localError.message : t('screening.checkUnavailable'));
        }
      } else if (isNetworkError(e)) {
        try { await saveOffline(); } catch (offlineError) { setError(offlineError instanceof Error ? offlineError.message : t('common.error')); }
      } else setError(e instanceof ApiError && e.code === 'MOUTH_PHOTO_REQUIRED'
        ? t('screening.mouthRequired') : e instanceof Error ? e.message : t('common.error'));
    } finally { setBusy(false); }
  };

  if (offlineResult) {
    return (
      <>
        <PageHeader title={t('screening.title')} subtitle={t('screening.intro')} />
        <OfflineScreeningResultView t={t} result={offlineResult} retry={previewOnly ? () => void analyse() : undefined} busy={busy} onAnother={() => { setOfflineResult(null); removePhoto(); }} />
      </>
    );
  }

  return (
    <>
      <PageHeader title={t('screening.title')} subtitle={t('screening.intro')} />
      <Card>
        <div className="adp-upload">
          {cameraStream ? (
            <div className="adp-dropzone adp-live-capture">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                onLoadedData={() => setCameraReady(Boolean(videoRef.current?.videoWidth && videoRef.current?.videoHeight))}
                onPlaying={() => setCameraReady(Boolean(videoRef.current?.videoWidth && videoRef.current?.videoHeight))}
                aria-label={t('screening.liveCameraPreview')}
              />
              <span className="adp-live-badge"><span aria-hidden="true" />{cameraReady ? t('screening.cameraReady') : t('screening.cameraOpening')}</span>
              <button
                type="button"
                className="adp-btn adp-btn-primary adp-camera-capture-center"
                disabled={!cameraReady || busy}
                onClick={() => void captureFromCamera()}
                aria-label={t('screening.capturePhoto')}
                title={t('screening.capturePhoto')}
              >
                <Icon.camera size={24} />
                <span className="sr-only">{t('screening.capturePhoto')}</span>
              </button>
            </div>
          ) : (
            <div className="adp-dropzone">
              {preview ? <img src={preview} alt="" /> : (
                <button type="button" className="adp-btn adp-btn-ghost" disabled={busy} onClick={() => void startCamera()} aria-label={t('screening.useLiveCamera')}>
                  <span className="adp-quick-icon" style={{ width: 64, height: 64 }}><Icon.camera size={30} /></span>
                  <strong>{t('screening.useLiveCamera')}</strong>
                </button>
              )}
            </div>
          )}
          <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => {
            const selected = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            void selectGallery(selected);
          }} aria-label={t('screening.uploadPhoto')} style={{ display: 'none' }} />
          <canvas ref={canvasRef} className="adp-camera-canvas" aria-hidden="true" />
          <div style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
            {cameraStream ? (
              <div className="adp-camera-actions">
                <button type="button" className="adp-btn adp-btn-outline" disabled={busy} onClick={stopCamera}>{t('screening.stopCamera')}</button>
              </div>
            ) : (
              <button type="button" className="adp-btn adp-btn-outline adp-camera-start" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                <Icon.camera size={18} />{t('screening.uploadPhoto')}
              </button>
            )}
            {file && preview && !cameraStream && (
              <button type="button" className="adp-btn adp-btn-ghost" disabled={busy} onClick={removePhoto}>
                <Icon.x size={18} />{t('screening.removePhoto')}
              </button>
            )}
            {cameraError && <Notice tone="error">{cameraError}</Notice>}
            <ul className="adp-tips">
              <li><Icon.check size={18} />{t('screening.tip1')}</li>
              <li><Icon.check size={18} />{t('screening.tip2')}</li>
              <li><Icon.check size={18} />{t('screening.tip3')}</li>
            </ul>
            <p className="adp-consent-note"><Icon.shield size={18} />{t('screening.consent')}</p>
            {error && <Notice tone="error">{error}</Notice>}
            <button type="button" className="adp-btn adp-btn-primary adp-btn-block" disabled={busy || !file || !!cameraStream} onClick={() => void analyse()}>
              <Icon.scan size={18} />{busy ? t('screening.analyzing') : t('screening.analyze')}
            </button>
            {busy && <p className="adp-muted" role="status">{t('screening.wait')}</p>}
            <p className="adp-disclaimer"><Icon.alert size={18} />{t('result.disclaimer')}</p>
          </div>
        </div>
      </Card>
      <Card title={t('screening.history')} icon="history">
        {pendingPatientMutationId ? <Empty>{t('result.offlinePendingPatient')}</Empty> : <ScreeningHistory t={t} lang={lang} patientId={patientId} onOpen={onOpenResult} limit={5} />}
      </Card>
    </>
  );
};
