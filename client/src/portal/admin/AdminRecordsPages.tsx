import React, { useState } from 'react';
import { LanguageCode } from '../../i18n';
import { Card, Empty, Notice, PageHeader, Skeleton, StatusPill } from '../PortalShell';
import { Icon } from '../icons';
import { accessToken, api, fmtDate, fmtDateTime, initials, Translate, useApi } from '../lib';
import { Credentials } from './CredentialsDialog';

type Count = number | '< 5';
type GroupBy = 'mandal' | 'hospital' | 'village' | 'worker';
const RISK_TONE = { low: 'green', moderate: 'amber', high: 'red' } as const;

/** Downloads a JWT-protected file (CSV export) without exposing a public URL. */
async function downloadWithAuth(path: string, fallbackName: string) {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${accessToken()}` } });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error?.message || `Download failed (${response.status})`);
  }
  const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- Records & exports ---------- */
interface Options { hospitals: Array<{ hospitalId: string; name: string; mandal: string }>; mandals: string[]; villages: Array<{ villageId: string; villageName: string; mandal: string; hospitalId: string }> }
interface Summary { groupBy: GroupBy; rows: Array<{ key: string; label: string; mandal: string | null; patients: Count; screenings: Count; high: Count; moderate: Count; low: Count; pendingReview: Count }>; totals: { patients: Count; screenings: Count; high: Count; moderate: Count; low: Count; pendingReview: Count }; suppression: string }

export const RecordsExportPage: React.FC<{ t: Translate; isSystemAdmin: boolean }> = ({ t, isSystemAdmin }) => {
  const [groupBy, setGroupBy] = useState<GroupBy>('mandal');
  const [hospitalId, setHospitalId] = useState('');
  const [mandal, setMandal] = useState('');
  const [villageId, setVillageId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const options = useApi<Options>('/api/v1/admin/records/options', []);
  const params = new URLSearchParams({ groupBy });
  if (hospitalId) params.set('hospitalId', hospitalId);
  if (mandal) params.set('mandal', mandal);
  if (villageId) params.set('villageId', villageId);
  if (from) params.set('from', new Date(`${from}T00:00:00`).toISOString());
  if (to) params.set('to', new Date(`${to}T23:59:59`).toISOString());
  const qs = params.toString();
  const summary = useApi<Summary>(`/api/v1/admin/records/summary?${qs}`, [qs]);
  const villages = (options.data?.villages || []).filter((v) => (!mandal || v.mandal === mandal) && (!hospitalId || v.hospitalId === hospitalId));

  const download = async (kind: 'summary' | 'register') => {
    setBusy(kind); setError('');
    try { await downloadWithAuth(`/api/v1/admin/records/${kind}.csv?${qs}`, `aarogya-${kind}.csv`); }
    catch (e) { setError(e instanceof Error ? e.message : t('common.error')); } finally { setBusy(''); }
  };
  const groups: GroupBy[] = ['mandal', 'hospital', 'village', 'worker'];

  return (
    <>
      <PageHeader title={t('adminRec.title')} subtitle={t('adminRec.intro')} />
      <Card>
        <div className="adp-tabs" role="group" aria-label={t('adminRec.groupBy')} style={{ marginBottom: 14 }}>
          {groups.map((g) => <button key={g} type="button" aria-pressed={groupBy === g} onClick={() => setGroupBy(g)}>{t(`adminRec.by_${g}`)}</button>)}
        </div>
        <div className="adp-filters">
          {isSystemAdmin && (
            <label className="adp-field">{t('adminRec.hospital')}
              <select value={hospitalId} onChange={(e) => { setHospitalId(e.target.value); setVillageId(''); }}>
                <option value="">{t('adminRec.all')}</option>
                {(options.data?.hospitals || []).map((h) => <option key={h.hospitalId} value={h.hospitalId}>{h.name}</option>)}
              </select>
            </label>
          )}
          <label className="adp-field">{t('adminRec.mandal')}
            <select value={mandal} onChange={(e) => { setMandal(e.target.value); setVillageId(''); }}>
              <option value="">{t('adminRec.all')}</option>
              {(options.data?.mandals || []).map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <label className="adp-field">{t('adminRec.village')}
            <select value={villageId} onChange={(e) => setVillageId(e.target.value)}>
              <option value="">{t('adminRec.all')}</option>
              {villages.map((v) => <option key={v.villageId} value={v.villageId}>{v.villageName}</option>)}
            </select>
          </label>
          <label className="adp-field">{t('adminRec.from')}<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="adp-field">{t('adminRec.to')}<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
          <button type="button" className="adp-btn adp-btn-primary" disabled={!!busy} onClick={() => void download('summary')}><Icon.file size={18} />{busy === 'summary' ? t('common.loading') : t('adminRec.downloadSummary', { g: t(`adminRec.by_${groupBy}`) })}</button>
          <button type="button" className="adp-btn adp-btn-outline" disabled={!!busy} onClick={() => void download('register')}><Icon.file size={18} />{busy === 'register' ? t('common.loading') : t('adminRec.downloadRegister')}</button>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <p className="adp-muted" style={{ marginTop: 10 }}>{t('adminRec.privacyNote')}</p>
      </Card>

      <Card title={t('adminRec.summaryBy', { g: t(`adminRec.by_${groupBy}`) })} icon="file">
        {summary.loading ? <Skeleton rows={4} /> : summary.error ? <Notice tone="error">{summary.error}</Notice> : !summary.data?.rows.length ? <Empty icon="file">{t('adminRec.none')}</Empty> : (
          <div className="adp-table-wrap">
            <table className="adp-table">
              <thead><tr>
                <th>{t(`adminRec.by_${groupBy}`)}</th>{groupBy === 'village' && <th>{t('adminRec.mandal')}</th>}
                <th className="num">{t('adminRec.patients')}</th><th className="num">{t('adminRec.screenings')}</th>
                <th className="num">{t('result.high')}</th><th className="num">{t('result.moderate')}</th><th className="num">{t('result.low')}</th><th className="num">{t('adminRec.pendingReview')}</th>
              </tr></thead>
              <tbody>
                {summary.data.rows.map((r) => (
                  <tr key={r.key}>
                    <td>{r.label}</td>{groupBy === 'village' && <td>{r.mandal || '—'}</td>}
                    <td className="num">{r.patients}</td><td className="num">{r.screenings}</td><td className="num">{r.high}</td><td className="num">{r.moderate}</td><td className="num">{r.low}</td><td className="num">{r.pendingReview}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr>
                <td>{t('adminRec.total')}</td>{groupBy === 'village' && <td />}
                <td className="num">{summary.data.totals.patients}</td><td className="num">{summary.data.totals.screenings}</td><td className="num">{summary.data.totals.high}</td><td className="num">{summary.data.totals.moderate}</td><td className="num">{summary.data.totals.low}</td><td className="num">{summary.data.totals.pendingReview}</td>
              </tr></tfoot>
            </table>
          </div>
        )}
        <p className="adp-muted" style={{ marginTop: 10 }}>{t('adminRec.suppression')}</p>
      </Card>
    </>
  );
};

/* ---------- ASHA / ANM workers ---------- */
interface Worker { userId: string; username: string; fullName: string; phone: string | null; role: string; status: string; hospitalName: string | null; mustChangePassword: boolean; patientsRegistered: Count; screeningsDone: Count; lastActivityAt: string | null }
interface WorkerHistory {
  worker: { userId: string; username: string; fullName: string; role: string; status: string };
  patients: Array<{ patientId: string; fullName: string; gender: string; age: number; villageName: string; mandal: string; registeredAt: string }>;
  screenings: Array<{ screeningId: string; patientId: string; patientName: string | null; createdAt: string; riskLevel: 'low' | 'moderate' | 'high'; reviewStatus: string }>;
}

const WorkerHistoryView: React.FC<{ t: Translate; lang: LanguageCode; userId: string; onBack: () => void }> = ({ t, lang, userId, onBack }) => {
  const { data, error, loading } = useApi<WorkerHistory>(`/api/v1/admin/records/workers/${encodeURIComponent(userId)}/history`, [userId]);
  const [tab, setTab] = useState<'screenings' | 'patients'>('screenings');
  return (
    <>
      <button type="button" className="adp-link" onClick={onBack}>← {t('common.back')}</button>
      {loading ? <Skeleton rows={4} /> : error ? <Notice tone="error">{error}</Notice> : data ? (
        <>
          <Card>
            <div className="adp-record-head">
              <span className="adp-appt-avatar" style={{ width: 56, height: 56 }}>{initials(data.worker.fullName)}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h2 style={{ fontSize: '1.25rem' }}>{data.worker.fullName}</h2>
                <div className="adp-meta"><span className="adp-code-tag">{data.worker.username}</span><StatusPill tone="blue">{data.worker.role.toUpperCase()}</StatusPill></div>
              </div>
              <div className="adp-tabs" role="group">
                <button type="button" aria-pressed={tab === 'screenings'} onClick={() => setTab('screenings')}>{t('records.screenings')} ({data.screenings.length})</button>
                <button type="button" aria-pressed={tab === 'patients'} onClick={() => setTab('patients')}>{t('adminRec.patients')} ({data.patients.length})</button>
              </div>
            </div>
          </Card>
          <Card>
            {tab === 'screenings' ? (!data.screenings.length ? <Empty icon="scan">{t('adminRec.none')}</Empty> : (
              <div className="adp-list">
                {data.screenings.map((s) => (
                  <div key={s.screeningId} className="adp-mini-row">
                    <div style={{ flex: 1, minWidth: 0 }}><strong>{s.patientName || s.patientId}</strong><small>{s.patientId} · {fmtDateTime(s.createdAt, lang)} · {s.reviewStatus === 'PENDING' ? t('result.reviewPending') : t('result.reviewDone')}</small></div>
                    <StatusPill tone={RISK_TONE[s.riskLevel]}>{t(`result.${s.riskLevel}`)}</StatusPill>
                  </div>
                ))}
              </div>
            )) : (!data.patients.length ? <Empty icon="users">{t('adminRec.none')}</Empty> : (
              <div className="adp-list">
                {data.patients.map((p) => (
                  <div key={p.patientId} className="adp-mini-row">
                    <div style={{ flex: 1, minWidth: 0 }}><strong>{p.fullName}</strong><small>{p.patientId} · {[p.villageName, p.mandal].filter(Boolean).join(', ')} · {fmtDate(p.registeredAt, lang)}</small></div>
                  </div>
                ))}
              </div>
            ))}
          </Card>
        </>
      ) : null}
    </>
  );
};

export const AshaWorkersPage: React.FC<{ t: Translate; lang: LanguageCode; onCredentials: (credentials: Credentials, name: string) => void }> = ({ t, lang, onCredentials }) => {
  const { data, error, loading, reload } = useApi<{ workers: Worker[] }>('/api/v1/admin/records/workers', []);
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState('');
  if (selected) return <WorkerHistoryView t={t} lang={lang} userId={selected} onBack={() => setSelected(null)} />;

  const reset = async (worker: Worker) => {
    if (!window.confirm(t('adminRec.resetConfirm', { name: worker.fullName }))) return;
    setBusy(worker.userId); setActionError('');
    try {
      const result = await api<{ credentials: Credentials }>(`/api/v1/admin/records/workers/${encodeURIComponent(worker.userId)}/reset-password`, { method: 'POST' });
      onCredentials(result.credentials, worker.fullName);
      void reload();
    } catch (e) { setActionError(e instanceof Error ? e.message : t('common.error')); } finally { setBusy(''); }
  };
  const q = search.trim().toLowerCase();
  const items = (data?.workers || []).filter((w) => !q || `${w.fullName} ${w.username} ${w.phone || ''} ${w.hospitalName || ''}`.toLowerCase().includes(q));

  return (
    <>
      <PageHeader title={t('adminRec.workersTitle')} subtitle={t('adminRec.workersIntro')} />
      <Card><label className="adp-field"><span className="sr-only">{t('adminRec.searchWorkers')}</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('adminRec.searchWorkers')} /></label></Card>
      {actionError && <Notice tone="error">{actionError}</Notice>}
      <Card title={`${t('adminRec.workersTitle')} (${items.length})`} icon="users">
        {loading ? <Skeleton rows={4} /> : error ? <Notice tone="error">{error}</Notice> : !items.length ? <Empty icon="users">{t('adminRec.noWorkers')}</Empty> : (
          <div className="adp-list">
            {items.map((w) => (
              <article key={w.userId} className="adp-appt">
                <span className="adp-appt-avatar" aria-hidden="true">{initials(w.fullName)}</span>
                <div className="adp-appt-main">
                  <div className="adp-appt-title">
                    <strong>{w.fullName}</strong>
                    <StatusPill tone="blue">{w.role.toUpperCase()}</StatusPill>
                    <StatusPill tone={w.status === 'active' ? 'green' : 'gray'}>{w.status}</StatusPill>
                    {w.mustChangePassword && <StatusPill tone="amber">{t('adminRec.mustChange')}</StatusPill>}
                  </div>
                  <div className="adp-meta">
                    <span><Icon.user size={16} />{w.username}</span>
                    {w.hospitalName && <span><Icon.clinic size={16} />{w.hospitalName}</span>}
                    <span><Icon.users size={16} />{t('adminRec.registeredN', { n: String(w.patientsRegistered) })}</span>
                    <span><Icon.scan size={16} />{t('adminRec.screenedN', { n: String(w.screeningsDone) })}</span>
                    <span><Icon.clock size={16} />{w.lastActivityAt ? fmtDateTime(w.lastActivityAt, lang) : t('adminRec.noActivity')}</span>
                  </div>
                </div>
                <div className="adp-appt-actions">
                  <button type="button" className="adp-btn adp-btn-outline adp-btn-sm" onClick={() => setSelected(w.userId)}><Icon.history size={16} />{t('adminRec.viewHistory')}</button>
                  <button type="button" className="adp-btn adp-btn-ghost adp-btn-sm" disabled={busy === w.userId} onClick={() => void reset(w)}><Icon.shield size={16} />{busy === w.userId ? t('common.loading') : t('adminRec.resetPassword')}</button>
                </div>
              </article>
            ))}
          </div>
        )}
      </Card>
    </>
  );
};
