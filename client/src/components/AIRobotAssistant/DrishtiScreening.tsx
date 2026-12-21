import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LanguageCode } from '../../i18n';
import { api, isNetworkError, makeT, newMutationId } from '../../portal/lib';
import { runOfflineScreening, OfflineScreeningResult } from '../../services/aiEngineService';
import { queueOfflineScreening } from '../../offline/screeningOutbox';
import { DrishtiCamera } from './DrishtiCamera';
import './drishti.css';

/*
 * Screening through Drishti. Only a signed-in patient can screen here, so every photo is analysed and saved in their
 * own records (Invariant 7); a visitor is asked to sign in first and nothing is analysed before that. Health workers
 * are sent to the field screening page, where they pick the patient. Without internet the on-device models give a
 * quick result and the photo uploads by itself later. Results are DEMO AI support only (Invariant 1).
 */

type Step = 'consent' | 'camera' | 'analyzing' | 'result' | 'offline' | 'login' | 'worker';
interface Summary {
  screeningId: string; riskLevel: 'low' | 'moderate' | 'high'; summary: string | null; findingTypeLabel: string | null;
  nextStep: { text: string; withinDays: number; suggestedDoctorType: string | null; facility: string | null };
}
interface DoctorOption {
  userId: string; name: string; specialization: string | null; hospitalId: string; hospitalName: string;
  matchType: 'specialty' | 'oral_primary' | 'any'; proximity: 'your_facility' | 'same_mandal' | 'other_area';
  firstSlot: { startTime: string; endTime: string; consultationMode: 'online' | 'offline' };
}
interface DoctorMatch { outcome: 'specialty' | 'oral_primary' | 'any' | 'none'; recommendedSpecialty: string | null; best: DoctorOption | null; options: DoctorOption[] }

const FIELD_ROLES = ['asha', 'asha_worker', 'anm'];

export const DrishtiScreening: React.FC<{
  lang: LanguageCode;
  user?: { userId: string; role: string; patientId?: string; fullName?: string } | null;
  /** A photo the user attached in the chat; screened right after consent instead of opening the camera. */
  initialPhoto?: Blob;
  onClose: () => void;
  onNavigate: (hash: string) => void;
  speak: (text: string) => void;
}> = ({ lang, user, initialPhoto, onClose, onNavigate, speak }) => {
  const t = useMemo(() => makeT(lang), [lang]);
  const role = user?.role?.toLowerCase() || '';
  const [step, setStep] = useState<Step>(() => (!user ? 'login' : FIELD_ROLES.includes(role) ? 'worker' : role === 'patient' ? 'consent' : 'login'));
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [offline, setOffline] = useState<OfflineScreeningResult | null>(null);
  const [match, setMatch] = useState<DoctorMatch | null>(null);
  const [chosen, setChosen] = useState<DoctorOption | null>(null);
  const [booking, setBooking] = useState<'idle' | 'busy' | 'done'>('idle');
  const clientId = useRef(newMutationId());
  const patientId = user?.patientId || user?.userId || '';

  useEffect(() => {
    if (step === 'login') speak(t('drishti.loginFirst'));
    if (step === 'worker') speak(t('drishti.workerScreen'));
    if (step === 'consent') speak(t('drishti.consentSpoken'));
  }, [step]);

  const fmtSlot = (iso: string) => new Date(iso).toLocaleString(lang === 'te' ? 'te-IN' : lang === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

  const analyse = async (photo: Blob) => {
    setStep('analyzing'); setError('');
    const saveOffline = async () => {
      const local = await runOfflineScreening(photo);
      await queueOfflineScreening({ clientId: clientId.current, patientId, language: lang, photo, localResult: local });
      setOffline(local); setStep('offline');
      speak(`${t('drishti.offlineSpoken')} ${t(`result.${local.riskLevel}`)}`);
    };
    try {
      if (!navigator.onLine) { await saveOffline(); return; }
      const form = new FormData();
      form.append('image', photo, 'drishti-oral-photo.jpg');
      form.append('patientId', patientId);
      form.append('consentGiven', 'true');
      form.append('clientId', clientId.current);
      form.append('language', lang);
      const saved = await api<{ screeningId: string }>('/api/ai/analyze', { method: 'POST', body: form });
      const result = await api<Summary>(`/api/ai/screenings/${encodeURIComponent(saved.screeningId)}/summary?lang=${lang}`);
      setSummary(result); setStep('result');
      const doctors = await api<DoctorMatch>(`/api/v1/doctor-match?screeningId=${encodeURIComponent(saved.screeningId)}`).catch(() => null);
      setMatch(doctors); setChosen(doctors?.best || null);
      const doctorLine = doctors?.best
        ? t(doctors.outcome === 'specialty' ? 'drishti.doctorSpecialtySpoken' : 'drishti.doctorPrimarySpoken', { name: doctors.best.name, time: fmtSlot(doctors.best.firstSlot.startTime) })
        : t('drishti.noDoctorSpoken');
      speak([t(`result.${result.riskLevel}`), result.summary, result.nextStep.text, doctorLine].filter(Boolean).join('. '));
    } catch (e) {
      if (isNetworkError(e)) { try { await saveOffline(); return; } catch (inner) { setError(inner instanceof Error ? inner.message : t('common.error')); } }
      else setError(e instanceof Error ? e.message : t('common.error'));
      setStep('camera'); clientId.current = newMutationId();
    }
  };

  const book = async () => {
    if (!chosen || !summary) return;
    setBooking('busy'); setError('');
    try {
      const mutationId = newMutationId();
      await api('/api/v1/appointments', {
        method: 'POST',
        body: JSON.stringify({
          patientId, destinationHospitalId: chosen.hospitalId, destinationHospitalName: chosen.hospitalName,
          assignedDoctorId: chosen.userId, assignedDoctorName: chosen.name,
          slotStartTime: chosen.firstSlot.startTime, slotEndTime: chosen.firstSlot.endTime, consultationMode: chosen.firstSlot.consultationMode,
          patientNote: t('drishti.bookingNote'), mutationId, idempotencyKey: mutationId,
          screeningId: summary.screeningId, consentGiven: true,
          visitDetails: { shareReport: true, shareProfile: true, consentGivenAt: new Date().toISOString() },
          type: 'clinical_consultation',
          reason: 'Appointment booked through Drishti after a DEMO AI screening',
        }),
      });
      setBooking('done');
      speak(t('drishti.bookedSpoken', { name: chosen.name, time: fmtSlot(chosen.firstSlot.startTime) }));
    } catch (e) { setBooking('idle'); setError(e instanceof Error ? e.message : t('common.error')); }
  };

  return (
    <div className="drishti-overlay" role="dialog" aria-modal="true" aria-label={t('drishti.title')}>
      <div className="drishti-sheet">
        <header className="drishti-sheet-head">
          <div><strong>{t('drishti.title')}</strong><span className="drishti-demo">DEMO AI</span></div>
          <button type="button" className="drishti-icon-btn" onClick={onClose} aria-label={t('common.close')}>×</button>
        </header>

        {step === 'login' && (
          <div className="drishti-body">
            <p>{t('drishti.loginFirst')}</p>
            <button type="button" className="drishti-btn primary" onClick={() => { onNavigate('#/patient/login'); onClose(); }}>{t('drishti.login')}</button>
          </div>
        )}

        {step === 'worker' && (
          <div className="drishti-body">
            <p>{t('drishti.workerScreen')}</p>
            <button type="button" className="drishti-btn primary" onClick={() => { onNavigate('#/field/screen'); onClose(); }}>{t('drishti.openFieldScreen')}</button>
          </div>
        )}

        {step === 'consent' && (
          <div className="drishti-body">
            <p>{t('drishti.consentBody')}</p>
            <ul className="drishti-tips"><li>{t('drishti.tip1')}</li><li>{t('drishti.tip2')}</li><li>{t('drishti.tip3')}</li></ul>
            <label className="drishti-check"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /><span>{t('drishti.consentAgree')}</span></label>
            <button type="button" className="drishti-btn primary" disabled={!agreed} onClick={() => (initialPhoto ? void analyse(initialPhoto) : setStep('camera'))}>{initialPhoto ? `🔍 ${t('drishti.screenPhoto')}` : `📷 ${t('drishti.openCamera')}`}</button>
          </div>
        )}

        {step === 'camera' && (
          <div className="drishti-body">
            {error && <p className="drishti-error">{error}</p>}
            <DrishtiCamera t={t} onCapture={(photo) => void analyse(photo)} onCancel={onClose} />
          </div>
        )}

        {step === 'analyzing' && <div className="drishti-body drishti-center"><div className="drishti-spinner" aria-hidden="true" /><p>{t('drishti.analyzing')}</p></div>}

        {step === 'offline' && offline && (
          <div className="drishti-body">
            <div className={`drishti-risk risk-${offline.riskLevel}`}><small>{t('result.severity')}</small><strong>{t(`result.${offline.riskLevel}`)}</strong></div>
            <p>{t('result.offlineNote')}</p>
            <button type="button" className="drishti-btn ghost" onClick={onClose}>{t('common.close')}</button>
          </div>
        )}

        {step === 'result' && summary && (
          <div className="drishti-body">
            <div className={`drishti-risk risk-${summary.riskLevel}`}><small>{t('result.severity')}</small><strong>{t(`result.${summary.riskLevel}`)}</strong></div>
            {summary.findingTypeLabel && <p className="drishti-strong">{summary.findingTypeLabel}</p>}
            {summary.summary && <p>{summary.summary}</p>}
            <div className="drishti-next"><strong>{t('drishti.nextStep')}</strong><p>{summary.nextStep.text}</p>{summary.nextStep.suggestedDoctorType && <small>🩺 {summary.nextStep.suggestedDoctorType}</small>}</div>

            <section className="drishti-doctors">
              <h4>{t('drishti.suggestedDoctor')}</h4>
              {!match ? <p className="drishti-muted">{t('drishti.findingDoctor')}</p> : !match.options.length ? <p>{t('drishti.noDoctor')}</p> : (
                <>
                  <p className="drishti-muted">{t(match.outcome === 'specialty' ? 'drishti.matchSpecialty' : match.outcome === 'oral_primary' ? 'drishti.matchPrimary' : 'drishti.matchAny', { specialty: match.recommendedSpecialty || summary.nextStep.suggestedDoctorType || '' })}</p>
                  {match.options.map((option) => (
                    <label key={option.userId} className={`drishti-doctor${chosen?.userId === option.userId ? ' selected' : ''}`}>
                      <input type="radio" name="drishti-doctor" checked={chosen?.userId === option.userId} onChange={() => setChosen(option)} disabled={booking !== 'idle'} />
                      <span>
                        <strong>{option.name}</strong>
                        <small>{option.specialization || t('drishti.doctor')} · {option.hospitalName} · {t(`drishti.near_${option.proximity}`)}</small>
                        <small>🗓 {fmtSlot(option.firstSlot.startTime)} · {t(option.firstSlot.consultationMode === 'online' ? 'drishti.online' : 'drishti.inPerson')}</small>
                      </span>
                    </label>
                  ))}
                  {booking === 'done'
                    ? <p className="drishti-success">✅ {t('drishti.booked', { name: chosen?.name || '', time: chosen ? fmtSlot(chosen.firstSlot.startTime) : '' })}</p>
                    : <button type="button" className="drishti-btn primary" disabled={!chosen || booking === 'busy'} onClick={() => void book()}>{booking === 'busy' ? t('common.loading') : t('drishti.book')}</button>}
                </>
              )}
            </section>
            {error && <p className="drishti-error">{error}</p>}
            <div className="drishti-actions">
              <button type="button" className="drishti-btn ghost" onClick={() => { onNavigate(`#/patient/screening/${encodeURIComponent(summary.screeningId)}`); onClose(); }}>{t('drishti.fullReport')}</button>
              {booking === 'done' && <button type="button" className="drishti-btn ghost" onClick={() => { onNavigate('#/patient/appointments'); onClose(); }}>{t('drishti.myAppointments')}</button>}
            </div>
            <p className="drishti-disclaimer">{t('result.disclaimer')}</p>
          </div>
        )}
      </div>
    </div>
  );
};
