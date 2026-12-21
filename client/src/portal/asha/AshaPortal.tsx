import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LanguageCode } from '../../i18n';
import { db } from '../../db/aarogyaDb';
import { enqueueOfflinePatient, listPendingPatients } from '../../offline/cryptoQueue';
import { getSyncStatus, runSync, SyncStatus } from '../../offline/autoSync';
import { listOutbox } from '../../offline/screeningOutbox';
import type { ScreeningOutboxItem } from '../../db/aarogyaDb';
import { Card, Empty, Notice, PageHeader, PortalNavItem, PortalShell, Skeleton, StatusPill } from '../PortalShell';
import { Icon } from '../icons';
import { api, fmtDate, fmtDateTime, initials, makeT, newMutationId, Translate, useApi, isNetworkError, OFFLINE_MESSAGE } from '../lib';
import { NotificationsPage } from '../SharedPages';
import { ScreeningPage } from '../patient/ScreeningPage';
import { extractIdentityFromImages, prepareIdentityOcr } from '../../services/localIdentityOcr';
import { CardCamera } from '../CardCamera';

/* ASHA / ANM field portal: register patients, screen them, and review your own work. */

interface AshaPortalProps { currentUser: any; lang: LanguageCode; onChangeLang: (lang: LanguageCode) => void; route: string; onLogout: () => void }
type Risk = 'low' | 'moderate' | 'high';
interface ScreeningRow { screeningId: string; patientId: string; patientName: string | null; createdAt: string; riskLevel: Risk; reviewStatus: string }
interface PatientRow { patientId: string; fullName: string; gender: string; age?: number; ageEstimated?: number; villageName: string; mandal: string; registeredAt: string; phone?: string }
interface FieldMe {
  worker: { userId: string; fullName: string | null; hospitalId: string | null; hospitalName: string | null; mandal: string | null };
  stats: { patientsRegistered: number; screeningsTotal: number; screeningsToday: number; needsFollowUp: number; pendingReview: number };
  recentPatients: PatientRow[];
  recentScreenings: ScreeningRow[];
}
interface Village { villageId: string; villageName: string; mandal: string; hospitalId: string }

const go = (path: string) => { window.location.hash = `#/field${path ? `/${path}` : ''}`; };
const RISK_TONE = { low: 'green', moderate: 'amber', high: 'red' } as const;
const queryParam = (route: string, key: string) => new URLSearchParams(route.split('?')[1] || '').get(key) || undefined;

/* ---------- Shared helpers ---------- */
function usePendingQueue() {
  const [pending, setPending] = useState(0);
  const refresh = async () => {
    try { setPending(await db.encryptedQueue.where('status').anyOf(['pending', 'failed']).count()); } catch { setPending(0); }
  };
  useEffect(() => { void refresh(); }, []);
  return { pending, refresh };
}

/** The worker's assigned villages; cached in IndexedDB so registration keeps working offline (Invariant 4). */
function useWorkerVillages(user: any) {
  const [villages, setVillages] = useState<Village[]>([]);
  const [hospitalId, setHospitalId] = useState<string>(user?.hospitalId || '');
  const [state, setState] = useState<'loading' | 'ready' | 'cached' | 'error'>('loading');
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    const workerId = user?.userId || user?.id;
    (async () => {
      try {
        const [assignment, reference] = await Promise.all([
          api<{ assignment: { hospitalId?: string; assignedVillages?: string[]; assignedMandal?: string } | null }>(`/api/v1/assignments/worker/${encodeURIComponent(workerId)}`),
          api<{ villages: Village[]; hospitalId?: string }>('/api/v1/reference/villages'),
        ]);
        const assigned = assignment.assignment?.assignedVillages || [];
        const facility = assignment.assignment?.hospitalId || reference.hospitalId || user?.hospitalId || '';
        const list = (reference.villages || []).filter((v) => (assigned.length ? assigned.includes(v.villageId) : v.hospitalId === facility))
          .map((v) => ({ villageId: v.villageId, villageName: v.villageName, mandal: v.mandal, hospitalId: v.hospitalId }));
        if (!alive) return;
        setVillages(list); setHospitalId(facility); setState('ready');
        try {
          await db.workerScopes.put({ workerId, hospitalId: facility, scopeType: assigned.length ? 'assignment' : 'facility', assignedMandal: assignment.assignment?.assignedMandal || '', assignedVillages: list.map((v) => v.villageId), villages: list, cachedAt: Date.now() } as any);
        } catch { /* cache is best effort */ }
      } catch (e) {
        const cached: any = await db.workerScopes.get(workerId).catch(() => undefined);
        if (!alive) return;
        if (cached?.villages?.length) { setVillages(cached.villages); setHospitalId(cached.hospitalId); setState('cached'); }
        else { setError(e instanceof Error ? e.message : ''); setState('error'); }
      }
    })();
    return () => { alive = false; };
  }, [user?.userId, user?.id, user?.hospitalId]);
  return { villages, hospitalId, state, error };
}

const ScreeningList: React.FC<{ t: Translate; lang: LanguageCode; items: ScreeningRow[]; showPatient?: boolean }> = ({ t, lang, items, showPatient = true }) => (
  <div className="adp-list">
    {items.map((s) => (
      <button key={s.screeningId} type="button" className="adp-quick-item" onClick={() => go(`result?id=${encodeURIComponent(s.screeningId)}`)}>
        <span className="adp-quick-icon"><Icon.scan size={22} /></span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <strong>{showPatient ? (s.patientName || s.patientId) : fmtDateTime(s.createdAt, lang)}</strong>
          <small>{showPatient ? `${s.patientId} · ${fmtDateTime(s.createdAt, lang)}` : s.screeningId} · {s.reviewStatus === 'PENDING' ? t('result.reviewPending') : t('result.reviewDone')}</small>
        </span>
        <StatusPill tone={RISK_TONE[s.riskLevel]}>{t(`result.${s.riskLevel}`)}</StatusPill>
        <Icon.chevron size={18} />
      </button>
    ))}
  </div>
);

/* ---------- Dashboard ---------- */
const DashboardPage: React.FC<{ t: Translate; lang: LanguageCode; user: any; pending: number }> = ({ t, lang, user, pending }) => {
  const { data, error, loading } = useApi<FieldMe>('/api/v1/field/me', [], 30_000);
  const name = String(data?.worker.fullName || user?.fullName || '').replace(/\s*\(.*\)$/, '');
  const stats: Array<{ icon: keyof typeof Icon; label: string; value: number; tone?: string }> = [
    { icon: 'users', label: t('asha.statPatients'), value: data?.stats.patientsRegistered ?? 0 },
    { icon: 'scan', label: t('asha.statToday'), value: data?.stats.screeningsToday ?? 0 },
    { icon: 'alert', label: t('asha.statFollowUp'), value: data?.stats.needsFollowUp ?? 0, tone: data?.stats.needsFollowUp ? 'is-alert' : '' },
    { icon: 'clock', label: t('asha.statPending'), value: data?.stats.pendingReview ?? 0 },
  ];
  const quick: Array<{ key: string; icon: keyof typeof Icon; title: string; sub: string; path: string }> = [
    { key: 'register', icon: 'user', title: t('asha.quickRegister'), sub: t('asha.quickRegisterSub'), path: 'register' },
    { key: 'screen', icon: 'camera', title: t('asha.quickScreen'), sub: t('asha.quickScreenSub'), path: 'screen' },
    { key: 'patients', icon: 'users', title: t('asha.quickPatients'), sub: t('asha.quickPatientsSub'), path: 'patients' },
    { key: 'offline', icon: 'repeat', title: t('asha.quickOffline', { n: pending }), sub: t('asha.quickOfflineSub'), path: 'offline' },
  ];
  return (
    <>
      <PageHeader title={t('asha.greeting', { name })} subtitle={[data?.worker.hospitalName, data?.worker.mandal].filter(Boolean).join(' · ') || t('asha.subtitle')} />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="adp-stats">
        {stats.map((item) => { const IconCmp = Icon[item.icon]; return <div key={item.label} className={`adp-stat ${item.tone || ''}`}><span><IconCmp size={22} /></span><div><strong>{loading ? '–' : item.value}</strong><small>{item.label}</small></div></div>; })}
      </div>
      <div className="adp-asha-quick">
        {quick.map((item) => { const IconCmp = Icon[item.icon]; return (
          <button key={item.key} type="button" className="adp-quick-item" onClick={() => go(item.path)}>
            <span className="adp-quick-icon"><IconCmp size={22} /></span>
            <span style={{ flex: 1, minWidth: 0 }}><strong>{item.title}</strong><small>{item.sub}</small></span>
            <Icon.chevron size={18} />
          </button>
        ); })}
      </div>
      <div className="adp-grid-2">
        <Card title={t('asha.recentScreenings')} icon="scan" action={<button type="button" className="adp-link" onClick={() => go('activity')}>{t('common.viewAll')} <Icon.arrow size={16} /></button>}>
          {loading ? <Skeleton rows={3} /> : !data?.recentScreenings.length ? <Empty icon="scan" action={<button type="button" className="adp-btn adp-btn-primary adp-btn-sm" onClick={() => go('screen')}>{t('asha.quickScreen')}</button>}>{t('asha.noScreenings')}</Empty>
            : <ScreeningList t={t} lang={lang} items={data.recentScreenings.slice(0, 6)} />}
        </Card>
        <Card title={t('asha.recentPatients')} icon="users" action={<button type="button" className="adp-link" onClick={() => go('patients')}>{t('common.viewAll')} <Icon.arrow size={16} /></button>}>
          {loading ? <Skeleton rows={3} /> : !data?.recentPatients.length ? <Empty icon="users" action={<button type="button" className="adp-btn adp-btn-primary adp-btn-sm" onClick={() => go('register')}>{t('asha.quickRegister')}</button>}>{t('asha.noPatients')}</Empty>
            : <PatientList t={t} lang={lang} items={data.recentPatients.slice(0, 6)} />}
        </Card>
      </div>
    </>
  );
};

/* ---------- Aadhaar card scan (MOCK) — runs only in this browser ---------- */
export interface CardDetails {
  fullName?: string; gender?: 'male' | 'female' | 'other'; age?: number; dob?: string; address?: string; pincode?: string;
  village?: string; mandal?: string; parts: Array<[string, string]>; maskedIdentity?: string; checksumValid?: boolean; source: string;
}
const normalizeName = (value?: string) => (value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const AadhaarScanCard: React.FC<{ t: Translate; onExtracted: (details: CardDetails) => void }> = ({ t, onExtracted }) => {
  const [front, setFront] = useState<string>('');
  const [back, setBack] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CardDetails | null>(null);
  useEffect(() => { prepareIdentityOcr(); }, []);
  // Card photos live only in this component's memory and are dropped after the scan (Invariant 5).
  const release = () => { setFront(''); setBack(''); };
  const pick = (side: 'front' | 'back') => (photo: string) => { if (side === 'front') setFront(photo); else setBack(photo); setResult(null); setError(''); };

  const scan = async () => {
    setBusy(true); setError(''); setProgress(0);
    try {
      const fields = await extractIdentityFromImages([front, back].filter(Boolean), 'aadhaar', setProgress);
      const parts: Array<[string, string]> = ([
        ['careOf', fields.careOf], ['house', fields.house], ['street', fields.street], ['landmark', fields.landmark || fields.habitation],
        ['locality', fields.locality], ['village', fields.village], ['postOffice', fields.postOffice], ['mandal', fields.mandal],
        ['district', fields.district], ['state', fields.state], ['pincode', fields.pincode],
      ] as Array<[string, string | undefined]>).filter((entry): entry is [string, string] => Boolean(entry[1]));
      const sources = new Set(Object.values(fields.fieldSources || {}));
      const details: CardDetails = {
        fullName: fields.fullName, gender: fields.gender === 'transgender' ? 'other' : fields.gender, age: fields.ageEstimated, dob: fields.dob,
        address: fields.address, pincode: fields.pincode, village: fields.village || fields.locality, mandal: fields.mandal, parts,
        maskedIdentity: fields.maskedIdentity, checksumValid: fields.aadhaarValid,
        source: sources.has('QR') && sources.has('OCR') ? 'QR + OCR' : sources.has('QR') ? 'QR' : 'OCR',
      };
      // The full 12-digit number is never kept: only the checksum result and masked display survive this function.
      fields.aadhaarNumber = undefined;
      setResult(details);
      onExtracted(details);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.error'));
    } finally {
      setBusy(false);
      release();
    }
  };

  return (
    <Card title={<>{t('asha.aadhaarTitle')} <span className="adp-tag-demo">MOCK</span></>} icon="scan">
      <p className="adp-muted" style={{ marginBottom: 12 }}>{t('asha.aadhaarIntro')}</p>
      <div className="adp-card-pair">
        <CardCamera t={t} label={t('asha.aadhaarFront')} image={front} onImage={pick('front')} disabled={busy} />
        <CardCamera t={t} label={t('asha.aadhaarBack')} image={back} onImage={pick('back')} disabled={busy} />
      </div>
      {busy && (
        <div className="adp-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${Math.max(5, progress)}%` }} /><small>{progress < 20 ? t('asha.aadhaarReadingQr') : t('asha.aadhaarReadingText', { p: progress })}</small>
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {result && (
        <div className="adp-aadhaar-result">
          <Notice tone="success">{t('asha.aadhaarFilled', { s: result.source })}</Notice>
          <dl className="adp-doc-grid">
            {result.fullName && <div><dt>{t('asha.fullName')}</dt><dd>{result.fullName}</dd></div>}
            {result.dob && <div><dt>{t('asha.dob')}</dt><dd>{result.dob}</dd></div>}
            {result.age !== undefined && <div><dt>{t('asha.age')}</dt><dd>{result.age}</dd></div>}
            {result.gender && <div><dt>{t('asha.gender')}</dt><dd>{t(`asha.${result.gender}`)}</dd></div>}
            {result.parts.map(([key, value]) => <div key={key}><dt>{t(`asha.part_${key}`)}</dt><dd>{value}</dd></div>)}
            {result.maskedIdentity && <div><dt>{t('asha.aadhaarNumber')}</dt><dd>{result.maskedIdentity}{result.checksumValid !== undefined && <> · {result.checksumValid ? t('asha.checksumOk') : t('asha.checksumBad')}</>}</dd></div>}
          </dl>
          <p className="adp-muted">{t('asha.aadhaarCheck')}</p>
        </div>
      )}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
        <button type="button" className="adp-btn adp-btn-primary" disabled={busy || !front} onClick={() => void scan()}><Icon.scan size={18} />{busy ? t('asha.aadhaarScanning') : t('asha.aadhaarScan')}</button>
      </div>
      <p className="adp-muted" style={{ marginTop: 10 }}><Icon.shield size={14} /> {t('asha.aadhaarPrivacy')}</p>
    </Card>
  );
};

/* ---------- Register ---------- */
const RegisterPage: React.FC<{ t: Translate; user: any; onQueued: () => void }> = ({ t, user, onQueued }) => {
  const { villages, hospitalId, state, error: scopeError } = useWorkerVillages(user);
  const empty = { fullName: '', gender: '', age: '', phone: '', guardianName: '', villageId: '', address: '', pincode: '' };
  const [form, setForm] = useState(empty);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ kind: 'online' | 'offline'; patientId?: string; duplicate?: boolean } | null>(null);
  const mutationId = useRef(newMutationId());
  const set = (key: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const village = villages.find((v) => v.villageId === form.villageId);
  const age = Number(form.age);
  const valid = form.fullName.trim().length >= 2 && form.gender && Number.isInteger(age) && age >= 1 && age <= 120 && village && form.address.trim() && consent && (!form.phone || /^[6-9]\d{9}$/.test(form.phone)) && (!form.pincode || /^[1-9]\d{5}$/.test(form.pincode));

  const payload = () => ({
    fullName: form.fullName.trim(), gender: form.gender, ageEstimated: age,
    ...(form.phone ? { phone: form.phone } : {}), ...(form.guardianName.trim() ? { guardianName: form.guardianName.trim() } : {}),
    villageId: village!.villageId, villageName: village!.villageName, mandal: village!.mandal,
    // Verbatim address / landmark, never rewritten (Invariant 5).
    originalAddressText: form.address,
    ...(form.pincode ? { pincode: form.pincode } : {}),
    registrationMethod: 'health_worker_assisted' as const, consentObtained: true,
    hospitalId: village!.hospitalId || hospitalId, clientMutationId: mutationId.current,
  });

  const saveOffline = async () => {
    await enqueueOfflinePatient(payload());
    setDone({ kind: 'offline' }); onQueued();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid) { setError(t('asha.formInvalid')); return; }
    setBusy(true); setError('');
    try {
      if (!navigator.onLine) { await saveOffline(); return; }
      const result = await api<{ patient: { patientId: string }; duplicateReview?: { flagged: boolean } }>('/api/v1/patients', { method: 'POST', body: JSON.stringify(payload()) });
      setDone({ kind: 'online', patientId: result.patient.patientId, duplicate: Boolean(result.duplicateReview?.flagged) });
    } catch (e: any) {
      if (isNetworkError(e)) {
        // Connection lost: keep the same mutation ID so the queued copy can never create a duplicate.
        try { await saveOffline(); return; } catch { /* fall through */ }
      }
      setError(e instanceof Error ? e.message : t('common.error'));
    } finally { setBusy(false); }
  };

  const reset = () => { setForm(empty); setConsent(false); setDone(null); setError(''); mutationId.current = newMutationId(); };
  const [cardVillageNote, setCardVillageNote] = useState('');
  const applyCard = (card: CardDetails) => {
    const wanted = [card.village, card.mandal].map(normalizeName).filter(Boolean);
    const match = villages.find((v) => normalizeName(v.villageName) === normalizeName(card.village))
      || villages.find((v) => wanted.some((w) => w.length > 3 && (normalizeName(v.villageName).includes(w) || w.includes(normalizeName(v.villageName)))));
    setForm((f) => ({
      ...f,
      fullName: card.fullName || f.fullName,
      gender: card.gender || f.gender,
      age: card.age !== undefined ? String(card.age) : f.age,
      address: card.address || f.address,
      pincode: card.pincode || f.pincode,
      villageId: match?.villageId || f.villageId,
    }));
    setCardVillageNote(!match && card.village ? t('asha.cardVillageNoMatch', { v: card.village }) : '');
  };

  if (done) {
    return (
      <>
        <PageHeader title={t('asha.registerTitle')} />
        <Card>
          <div className="adp-asha-done">
            <span className="adp-quick-icon" style={{ width: 56, height: 56 }}><Icon.check size={28} /></span>
            <h2>{done.kind === 'online' ? t('asha.registered') : t('asha.savedOffline')}</h2>
            {done.patientId && <p><span className="adp-code-tag">{done.patientId}</span></p>}
            <p className="adp-muted">{done.kind === 'online' ? t('asha.registeredHint') : t('asha.savedOfflineHint')}</p>
            {done.duplicate && <Notice tone="warn">{t('asha.duplicateFlagged')}</Notice>}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              {done.patientId && <button type="button" className="adp-btn adp-btn-primary" onClick={() => go(`screen?id=${encodeURIComponent(done.patientId!)}`)}><Icon.camera size={18} />{t('asha.screenNow')}</button>}
              <button type="button" className="adp-btn adp-btn-outline" onClick={reset}><Icon.user size={18} />{t('asha.registerAnother')}</button>
            </div>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title={t('asha.registerTitle')} subtitle={t('asha.registerIntro')} />
      {state === 'cached' && <Notice tone="warn">{t('asha.villagesCached')}</Notice>}
      {state === 'error' && <Notice tone="error">{scopeError || t('asha.villagesError')}</Notice>}
      <AadhaarScanCard t={t} onExtracted={applyCard} />
      <Card>
        <form className="adp-asha-form" onSubmit={(e) => void submit(e)} noValidate>
          <fieldset>
            <legend>{t('asha.sectionPerson')}</legend>
            <label className="adp-field adp-span-2">{t('asha.fullName')} *<input value={form.fullName} onChange={set('fullName')} maxLength={120} autoComplete="off" required /></label>
            <label className="adp-field">{t('asha.gender')} *
              <select value={form.gender} onChange={set('gender')} required>
                <option value="">{t('asha.choose')}</option>
                <option value="female">{t('asha.female')}</option><option value="male">{t('asha.male')}</option><option value="other">{t('asha.other')}</option>
              </select>
            </label>
            <label className="adp-field">{t('asha.age')} *<input type="number" inputMode="numeric" min={1} max={120} value={form.age} onChange={set('age')} required /></label>
            <label className="adp-field">{t('asha.phone')}<input type="tel" inputMode="numeric" maxLength={10} value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value.replace(/\D/g, '') }))} placeholder="9XXXXXXXXX" /></label>
            <label className="adp-field">{t('asha.guardian')}<input value={form.guardianName} onChange={set('guardianName')} maxLength={120} /></label>
          </fieldset>
          <fieldset>
            <legend>{t('asha.sectionPlace')}</legend>
            <label className="adp-field adp-span-2">{t('asha.village')} *
              <select value={form.villageId} onChange={set('villageId')} disabled={state === 'loading' || !villages.length} required>
                <option value="">{state === 'loading' ? t('common.loading') : t('asha.chooseVillage')}</option>
                {villages.map((v) => <option key={v.villageId} value={v.villageId}>{v.villageName} · {v.mandal}</option>)}
              </select>
            </label>
            <label className="adp-field adp-span-2">{t('asha.address')} *<textarea rows={2} value={form.address} onChange={set('address')} maxLength={500} placeholder={t('asha.addressHint')} required /></label>
            <label className="adp-field">{t('asha.pincode')}<input inputMode="numeric" maxLength={6} value={form.pincode} onChange={(e) => setForm((f) => ({ ...f, pincode: e.target.value.replace(/\D/g, '') }))} placeholder="531024" /></label>
            {cardVillageNote && <div className="adp-span-2"><Notice tone="warn">{cardVillageNote}</Notice></div>}
          </fieldset>
          <label className="adp-check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>{t('asha.consent')}</span></label>
          {!navigator.onLine && <Notice tone="warn">{t('asha.offlineNow')}</Notice>}
          {error && <Notice tone="error">{error}</Notice>}
          <button type="submit" className="adp-btn adp-btn-primary adp-btn-block" disabled={busy || !valid}><Icon.check size={18} />{busy ? t('common.loading') : navigator.onLine ? t('asha.registerBtn') : t('asha.saveOfflineBtn')}</button>
        </form>
      </Card>
    </>
  );
};

/* ---------- Patients ---------- */
const PatientList: React.FC<{ t: Translate; lang: LanguageCode; items: PatientRow[] }> = ({ t, lang, items }) => (
  <div className="adp-list">
    {items.map((p) => (
      <button key={p.patientId} type="button" className="adp-quick-item" onClick={() => go(`patients?id=${encodeURIComponent(p.patientId)}`)}>
        <span className="adp-appt-avatar" aria-hidden="true">{initials(p.fullName)}</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <strong>{p.fullName}</strong>
          <small>{p.patientId} · {[p.villageName, p.mandal].filter(Boolean).join(', ')} · {t('asha.registeredOn', { d: fmtDate(p.registeredAt, lang) })}</small>
        </span>
        <Icon.chevron size={18} />
      </button>
    ))}
  </div>
);

const PatientsPage: React.FC<{ t: Translate; lang: LanguageCode; selectedId?: string }> = ({ t, lang, selectedId }) => {
  const [search, setSearch] = useState('');
  const { data, error, loading } = useApi<{ patients: PatientRow[] }>('/api/v1/patients', []);
  if (selectedId) return <PatientDetail t={t} lang={lang} patientId={selectedId} patient={data?.patients.find((p) => p.patientId === selectedId)} />;
  const q = search.trim().toLowerCase();
  const items = (data?.patients || []).filter((p) => !q || `${p.fullName} ${p.patientId} ${p.villageName} ${p.phone || ''}`.toLowerCase().includes(q));
  return (
    <>
      <PageHeader title={t('asha.patientsTitle')} subtitle={t('asha.patientsIntro')} action={<button type="button" className="adp-btn adp-btn-primary" onClick={() => go('register')}><Icon.user size={18} />{t('asha.quickRegister')}</button>} />
      <Card>
        <label className="adp-field"><span className="sr-only">{t('asha.search')}</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('asha.search')} /></label>
      </Card>
      <Card title={`${t('asha.patientsTitle')} (${items.length})`} icon="users">
        {loading ? <Skeleton rows={4} /> : error ? <Notice tone="error">{error}</Notice> : !items.length ? <Empty icon="users">{t('asha.noPatients')}</Empty> : <PatientList t={t} lang={lang} items={items} />}
      </Card>
    </>
  );
};

const PatientDetail: React.FC<{ t: Translate; lang: LanguageCode; patientId: string; patient?: PatientRow }> = ({ t, lang, patientId, patient }) => {
  const history = useApi<Array<{ screeningId: string; createdAt: string; riskLevel: Risk; clinicianReview: { status: string } }>>(`/api/ai/screenings?patientId=${encodeURIComponent(patientId)}`, [patientId]);
  const rows: ScreeningRow[] = (history.data || []).map((s) => ({ screeningId: s.screeningId, patientId, patientName: patient?.fullName || null, createdAt: s.createdAt, riskLevel: s.riskLevel, reviewStatus: s.clinicianReview?.status || 'PENDING' }));
  return (
    <>
      <button type="button" className="adp-link" onClick={() => go('patients')}>← {t('common.back')}</button>
      <Card>
        <div className="adp-record-head">
          <span className="adp-appt-avatar" style={{ width: 64, height: 64, fontSize: '1.2rem' }}>{initials(patient?.fullName || patientId)}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 style={{ fontSize: '1.3rem' }}>{patient?.fullName || patientId}</h2>
            <div className="adp-meta"><span className="adp-code-tag">{patientId}</span></div>
          </div>
          <button type="button" className="adp-btn adp-btn-primary" onClick={() => go(`screen?id=${encodeURIComponent(patientId)}`)}><Icon.camera size={18} />{t('asha.screenNow')}</button>
        </div>
        {patient && (
          <dl className="adp-doc-grid" style={{ marginTop: 16 }}>
            <div><dt>{t('records.age')}</dt><dd>{patient.ageEstimated ?? patient.age ?? '—'}</dd></div>
            <div><dt>{t('records.gender')}</dt><dd>{patient.gender ? t(`asha.${patient.gender}`) : '—'}</dd></div>
            <div><dt>{t('records.village')}</dt><dd>{[patient.villageName, patient.mandal].filter(Boolean).join(', ')}</dd></div>
            <div><dt>{t('records.registered')}</dt><dd>{fmtDate(patient.registeredAt, lang)}</dd></div>
          </dl>
        )}
      </Card>
      <Card title={`${t('records.screenings')} (${rows.length})`} icon="scan">
        {history.loading ? <Skeleton rows={3} /> : history.error ? <Notice tone="error">{history.error}</Notice> : !rows.length ? <Empty icon="scan">{t('asha.noScreeningsPatient')}</Empty> : <ScreeningList t={t} lang={lang} items={rows} showPatient={false} />}
      </Card>
    </>
  );
};

/* ---------- Screening: choose patient → consent → photo ---------- */
const ScreenPage: React.FC<{ t: Translate; lang: LanguageCode; patientId?: string }> = ({ t, lang, patientId }) => {
  const pendingPatient = patientId?.startsWith('pending:');
  const patients = useApi<{ patients: PatientRow[] }>(patientId ? null : '/api/v1/patients', [patientId]);
  const consent = useApi<{ hasValidConsent: boolean }>(patientId && !pendingPatient ? `/api/v1/consent/verify?patientId=${encodeURIComponent(patientId)}&purpose=screening_ai_analysis` : null, [patientId]);
  const [offlinePatients, setOfflinePatients] = useState<Awaited<ReturnType<typeof listPendingPatients>>>([]);
  const [offlineConsent, setOfflineConsent] = useState<ScreeningOutboxItem['consent']>();
  const [witness, setWitness] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => { void listPendingPatients().then(setOfflinePatients).catch(() => setOfflinePatients([])); }, [patientId]);

  if (!patientId) {
    const q = search.trim().toLowerCase();
    const items = (patients.data?.patients || []).filter((p) => !q || `${p.fullName} ${p.patientId} ${p.villageName}`.toLowerCase().includes(q));
    const waiting = offlinePatients.filter((p) => !q || `${p.fullName} ${p.villageName || ''}`.toLowerCase().includes(q));
    return (
      <>
        <PageHeader title={t('asha.screenTitle')} subtitle={t('asha.screenChoose')} />
        <Card><label className="adp-field"><span className="sr-only">{t('asha.search')}</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('asha.search')} /></label></Card>
        <Card>
          {patients.loading ? <Skeleton rows={4} /> : (
            <>
              {patients.error && !waiting.length && <Notice tone="error">{patients.error}</Notice>}
              {!items.length && !waiting.length ? (!patients.error && <Empty icon="users" action={<button type="button" className="adp-btn adp-btn-primary adp-btn-sm" onClick={() => go('register')}>{t('asha.quickRegister')}</button>}>{t('asha.noPatients')}</Empty>) : (
                <div className="adp-list">
                  {waiting.map((p) => (
                    <button key={p.mutationId} type="button" className="adp-quick-item" onClick={() => go(`screen?id=${encodeURIComponent(`pending:${p.mutationId}`)}`)}>
                      <span className="adp-appt-avatar" aria-hidden="true">{initials(p.fullName)}</span>
                      <span style={{ flex: 1, minWidth: 0 }}><strong>{p.fullName}</strong><small>{t('asha.waitingSync')}{p.villageName ? ` · ${p.villageName}` : ''}</small></span>
                      <StatusPill tone="amber">{t('asha.queue_pending')}</StatusPill>
                    </button>
                  ))}
                  {items.map((p) => (
                    <button key={p.patientId} type="button" className="adp-quick-item" onClick={() => go(`screen?id=${encodeURIComponent(p.patientId)}`)}>
                      <span className="adp-appt-avatar" aria-hidden="true">{initials(p.fullName)}</span>
                      <span style={{ flex: 1, minWidth: 0 }}><strong>{p.fullName}</strong><small>{p.patientId} · {p.villageName}</small></span>
                      <Icon.camera size={18} />
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </Card>
      </>
    );
  }

  const consentRecord = { purpose: 'screening_ai_analysis', language: lang, ...(witness.trim() ? { witnessName: witness.trim() } : {}) };
  const recordConsent = async () => {
    setBusy(true); setError('');
    try {
      if (pendingPatient || !navigator.onLine) { setOfflineConsent(consentRecord); return; }
      await api('/api/v1/consent', { method: 'POST', body: JSON.stringify({ patientId, ...consentRecord }) });
      await consent.reload();
    } catch (e) {
      // No internet: keep the consent on this phone; it is saved on the server before the screening uploads.
      if (isNetworkError(e)) setOfflineConsent(consentRecord);
      else setError(e instanceof Error ? e.message : t('common.error'));
    } finally { setBusy(false); }
  };

  const pendingInfo = pendingPatient ? offlinePatients.find((p) => `pending:${p.mutationId}` === patientId) : undefined;
  // The consent check itself could not reach the server: record consent on the phone instead.
  const offlineConsentCheck = Boolean(consent.error) && (consent.error === OFFLINE_MESSAGE || !navigator.onLine);
  const needsConsent = !offlineConsent && (pendingPatient || offlineConsentCheck || !consent.data?.hasValidConsent);
  return (
    <>
      <button type="button" className="adp-link" onClick={() => go('screen')}>← {t('asha.changePatient')}</button>
      <Notice>{t('asha.screeningFor', { id: pendingInfo ? `${pendingInfo.fullName} (${t('asha.waitingSync')})` : patientId })}</Notice>
      {offlineConsent && <Notice tone="warn">{t('asha.consentOffline')}</Notice>}
      {consent.loading && !pendingPatient ? <Skeleton rows={2} /> : consent.error && !offlineConsentCheck && !offlineConsent ? <Notice tone="error">{consent.error}</Notice> : needsConsent ? (
        <Card title={t('asha.consentTitle')} icon="shield">
          <p style={{ marginBottom: 12 }}>{t('asha.consentBody')}</p>
          <label className="adp-field">{t('asha.witness')}<input value={witness} onChange={(e) => setWitness(e.target.value)} maxLength={120} /></label>
          <label className="adp-check" style={{ marginTop: 12 }}><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /><span>{t('asha.consentConfirm')}</span></label>
          {error && <Notice tone="error">{error}</Notice>}
          <button type="button" className="adp-btn adp-btn-primary" style={{ marginTop: 12 }} disabled={!agreed || busy} onClick={() => void recordConsent()}><Icon.shield size={18} />{busy ? t('common.loading') : t('asha.consentSave')}</button>
        </Card>
      ) : (
        <ScreeningPage t={t} lang={lang} patientId={patientId} pendingConsent={offlineConsent} patientLabel={pendingInfo?.fullName} onOpenResult={(id) => go(`result?id=${encodeURIComponent(id)}`)} onBook={() => undefined} />
      )}
    </>
  );
};

/* ---------- Result (worker-safe summary) ---------- */
interface WorkerSummary { screeningId: string; createdAt: string; riskLevel: Risk; summary: string | null; findingTypeLabel: string | null; nextStep: { text: string; withinDays: number; suggestedDoctorType: string | null; facility: string | null }; clinicianReview: { status: string }; disclaimer: string }
const ResultPage: React.FC<{ t: Translate; lang: LanguageCode; screeningId: string }> = ({ t, lang, screeningId }) => {
  const { data, error, loading } = useApi<WorkerSummary>(`/api/ai/screenings/${encodeURIComponent(screeningId)}/summary?lang=${lang}`, [screeningId, lang]);
  return (
    <>
      <button type="button" className="adp-link" onClick={() => window.history.back()}>← {t('common.back')}</button>
      {loading ? <Skeleton rows={3} /> : error ? <Notice tone="error">{error}</Notice> : data ? (
        <div className="adp-result">
          <Card>
            <div className="adp-result-head">
              <div>
                <h2 style={{ fontSize: '1.3rem' }}>{t('result.title')}</h2>
                <p style={{ color: 'var(--adp-text-3)', fontSize: '.85rem' }}>{fmtDateTime(data.createdAt, lang)} · {data.screeningId}</p>
              </div>
              <span className="adp-tag-demo"><Icon.alert size={14} />{t('common.demoAi')}</span>
            </div>
            <div className={`adp-severity adp-severity-${data.riskLevel}`} style={{ marginTop: 14 }}>
              <div className="adp-severity-top">
                <div><small>{t('result.severity')}</small><strong>{t(`result.${data.riskLevel}`)}</strong></div>
                <p style={{ maxWidth: 420, color: 'var(--adp-text-2)', fontWeight: 600 }}>{t(`result.${data.riskLevel}Hint`)}</p>
              </div>
            </div>
            {data.findingTypeLabel && <p style={{ marginTop: 12, fontWeight: 600 }}>{data.findingTypeLabel}</p>}
            {data.summary && <div className="adp-summary"><h3>{t('result.summary')}</h3><p>{data.summary}</p></div>}
          </Card>
          <div className="adp-next">
            <div style={{ minWidth: 0 }}>
              <strong>{t('result.nextStep')}: {t('result.withinDays', { d: data.nextStep.withinDays })}</strong>
              <p>{data.nextStep.text}</p>
              <div className="adp-next-meta">
                {data.nextStep.suggestedDoctorType && <span><Icon.stethoscope size={16} />{t('result.suggestedDoctor')}: {data.nextStep.suggestedDoctorType}</span>}
                {data.nextStep.facility && <span><Icon.clinic size={16} />{t('result.facility')}: {data.nextStep.facility}</span>}
              </div>
            </div>
          </div>
          <Card>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <strong>{t('result.clinicianReview')}:</strong>
              {data.clinicianReview.status === 'PENDING' ? <StatusPill tone="amber">{t('result.reviewPending')}</StatusPill> : <StatusPill tone="green">{t('result.reviewDone')}</StatusPill>}
              <span className="adp-muted">{t('asha.savedToHistory')}</span>
            </div>
          </Card>
          <p className="adp-disclaimer"><Icon.alert size={18} />{t('result.disclaimer')}</p>
        </div>
      ) : null}
    </>
  );
};

/* ---------- My activity ---------- */
const ActivityPage: React.FC<{ t: Translate; lang: LanguageCode }> = ({ t, lang }) => {
  const { data, error, loading } = useApi<FieldMe>('/api/v1/field/me', []);
  const [tab, setTab] = useState<'screenings' | 'patients'>('screenings');
  return (
    <>
      <PageHeader title={t('asha.activityTitle')} subtitle={t('asha.activityIntro')} action={
        <div className="adp-tabs" role="group">
          <button type="button" aria-pressed={tab === 'screenings'} onClick={() => setTab('screenings')}>{t('records.screenings')} ({data?.stats.screeningsTotal ?? 0})</button>
          <button type="button" aria-pressed={tab === 'patients'} onClick={() => setTab('patients')}>{t('asha.patientsTitle')} ({data?.stats.patientsRegistered ?? 0})</button>
        </div>
      } />
      <Card>
        {loading ? <Skeleton rows={4} /> : error ? <Notice tone="error">{error}</Notice>
          : tab === 'screenings' ? (data?.recentScreenings.length ? <ScreeningList t={t} lang={lang} items={data.recentScreenings} /> : <Empty icon="scan">{t('asha.noScreenings')}</Empty>)
            : (data?.recentPatients.length ? <PatientList t={t} lang={lang} items={data.recentPatients} /> : <Empty icon="users">{t('asha.noPatients')}</Empty>)}
      </Card>
    </>
  );
};

/* ---------- Offline queue ---------- */
const OfflinePage: React.FC<{ t: Translate; lang: LanguageCode; onChanged: () => void }> = ({ t, lang, onChanged }) => {
  const [items, setItems] = useState<Array<{ clientMutationId: string; type: string; status: string; createdAt?: number; lastError?: string }>>([]);
  const [screenings, setScreenings] = useState<ScreeningOutboxItem[]>([]);
  const [sync, setSync] = useState<SyncStatus>(getSyncStatus());
  const [online, setOnline] = useState(navigator.onLine);
  const load = async () => {
    try { setItems(await db.encryptedQueue.orderBy('createdAt').reverse().toArray() as any); } catch { setItems([]); }
    try { setScreenings(await listOutbox()); } catch { setScreenings([]); }
  };
  useEffect(() => {
    void load();
    const onStatus = (event: Event) => { setSync((event as CustomEvent<SyncStatus>).detail); void load(); };
    const onSynced = () => onChanged();
    const onNet = () => setOnline(navigator.onLine);
    window.addEventListener('aarogya:sync-status', onStatus);
    window.addEventListener('aarogya:synced', onSynced);
    window.addEventListener('online', onNet); window.addEventListener('offline', onNet);
    return () => {
      window.removeEventListener('aarogya:sync-status', onStatus); window.removeEventListener('aarogya:synced', onSynced);
      window.removeEventListener('online', onNet); window.removeEventListener('offline', onNet);
    };
  }, []);
  const pending = items.filter((i) => ['pending', 'failed'].includes(i.status)).length + screenings.filter((i) => i.status !== 'synced').length;
  return (
    <>
      <PageHeader title={t('asha.offlineTitle')} subtitle={t('asha.autoSyncIntro')} action={<button type="button" className="adp-btn adp-btn-primary" disabled={sync.running || !pending || !online} onClick={() => void runSync()}><Icon.repeat size={18} />{sync.running ? t('asha.syncing') : t('asha.syncNow')}</button>} />
      {!online ? <Notice tone="warn">{t('asha.offlineNow')}</Notice> : sync.running ? <Notice>{t('asha.syncing')}</Notice> : sync.error ? <Notice tone="error">{sync.error}</Notice> : sync.lastRunAt ? <Notice tone="success">{t('asha.lastSync', { time: fmtDateTime(new Date(sync.lastRunAt), lang), n: sync.lastSynced })}</Notice> : null}
      <Card title={t('asha.queueItems', { n: pending })} icon="shield">
        {!items.length && !screenings.length ? <Empty icon="check">{t('asha.queueEmpty')}</Empty> : (
          <div className="adp-list">
            {screenings.map((item) => (
              <div key={item.clientId} className="adp-mini-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{t('asha.queueScreening')}{item.patientLabel ? ` · ${item.patientLabel}` : item.patientId ? ` · ${item.patientId}` : ''}</strong>
                  <small>{fmtDateTime(new Date(item.createdAt), lang)}{item.status === 'synced' && item.screeningId ? ` · ${item.screeningId}` : ''}{!item.patientId && item.pendingPatientMutationId ? ` · ${t('asha.waitingPatientSync')}` : ''}{item.lastError ? ` · ${item.lastError}` : ''}</small>
                </div>
                {item.status === 'synced' && item.screeningId
                  ? <button type="button" className="adp-btn adp-btn-ghost adp-btn-sm" onClick={() => go(`result?id=${encodeURIComponent(item.screeningId!)}`)}>{t('asha.openResult')}</button>
                  : null}
                <StatusPill tone={item.status === 'synced' ? 'green' : item.status === 'failed' ? 'red' : 'amber'}>{t(`asha.queue_${['synced', 'failed'].includes(item.status) ? item.status : 'pending'}`)}</StatusPill>
              </div>
            ))}
            {items.map((item) => (
              <div key={item.clientMutationId} className="adp-mini-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{item.type === 'patient_registration' ? t('asha.queueRegistration') : item.type}</strong>
                  <small>{item.createdAt ? fmtDateTime(new Date(item.createdAt), lang) : ''} · {item.clientMutationId.slice(0, 12)}…{item.lastError ? ` · ${item.lastError}` : ''}</small>
                </div>
                <StatusPill tone={item.status === 'synced' ? 'green' : item.status === 'failed' ? 'red' : 'amber'}>{t(`asha.queue_${['synced', 'failed'].includes(item.status) ? item.status : 'pending'}`)}</StatusPill>
              </div>
            ))}
          </div>
        )}
        <p className="adp-muted" style={{ marginTop: 12 }}>{t('asha.queueSecurity')}</p>
      </Card>
    </>
  );
};

/* ---------- Portal ---------- */
export const AshaPortal: React.FC<AshaPortalProps> = ({ currentUser, lang, onChangeLang, route, onLogout }) => {
  const t = useMemo(() => makeT(lang), [lang]);
  const page = route.replace(/^#\/field\/?/, '').split('?')[0].split('/').filter(Boolean)[0] || 'dashboard';
  const notifications = useApi<{ unreadCount: number }>('/api/v1/notifications?limit=1', [], 30_000);
  const unread = Number(notifications.data?.unreadCount || 0);
  const queue = usePendingQueue();
  useEffect(() => { window.scrollTo({ top: 0 }); }, [page]);

  const nav: PortalNavItem[] = [
    { key: 'dashboard', label: t('nav.dashboard'), icon: 'home', mobile: true },
    { key: 'register', label: t('asha.navRegister'), icon: 'user', mobile: true },
    { key: 'screen', label: t('asha.navScreen'), icon: 'camera', mobile: true },
    { key: 'patients', label: t('asha.navPatients'), icon: 'users', mobile: true },
    { key: 'activity', label: t('asha.navActivity'), icon: 'history' },
    { key: 'offline', label: t('asha.navOffline'), icon: 'repeat', badge: queue.pending },
    { key: 'notifications', label: t('nav.notifications'), icon: 'bell', badge: unread },
  ];
  const active = page === 'result' ? 'activity' : nav.some((item) => item.key === page) ? page : 'dashboard';

  let content: React.ReactNode;
  switch (page) {
    case 'register': content = <RegisterPage t={t} user={currentUser} onQueued={() => void queue.refresh()} />; break;
    case 'patients': content = <PatientsPage key={queryParam(route, 'id') || 'list'} t={t} lang={lang} selectedId={queryParam(route, 'id')} />; break;
    case 'screen': content = <ScreenPage key={queryParam(route, 'id') || 'choose'} t={t} lang={lang} patientId={queryParam(route, 'id')} />; break;
    case 'result': content = queryParam(route, 'id') ? <ResultPage t={t} lang={lang} screeningId={queryParam(route, 'id')!} /> : <ActivityPage t={t} lang={lang} />; break;
    case 'activity': content = <ActivityPage t={t} lang={lang} />; break;
    case 'offline': content = <OfflinePage t={t} lang={lang} onChanged={() => void queue.refresh()} />; break;
    case 'notifications': content = <NotificationsPage t={t} lang={lang} onChanged={() => void notifications.reload()} />; break;
    default: content = <DashboardPage t={t} lang={lang} user={currentUser} pending={queue.pending} />;
  }

  return (
    <PortalShell
      t={t} lang={lang} onChangeLang={onChangeLang}
      userName={currentUser?.fullName || currentUser?.username || 'ASHA'} userRole={t(currentUser?.role === 'anm' ? 'asha.roleAnm' : 'asha.roleAsha')}
      nav={nav} active={active} onNavigate={(key) => go(key === 'dashboard' ? '' : key)} onLogout={onLogout}
      notificationCount={unread} onOpenNotifications={() => go('notifications')}
    >
      {content}
    </PortalShell>
  );
};
