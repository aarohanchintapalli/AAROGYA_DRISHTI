import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import { User } from '../src/modules/auth/userModel.js';
import { Hospital } from '../src/modules/hospital/hospitalModel.js';
import { Patient } from '../src/modules/patient/patientModel.js';
import { AiScreening } from '../src/modules/ai/aiScreeningModel.js';
import { getRoleCapabilities } from '../src/modules/auth/authorizationEngine.js';
import { signAccessToken, verifyPassword } from '../src/modules/auth/tokenService.js';
import { suppress } from '../src/modules/worker/adminRecordsRoutes.js';
import { createTestReplicaSet } from './setupReplSet.js';

const H1 = 'hosp_ar_1';
const H2 = 'hosp_ar_2';

describe('ASHA field workspace, admin records, exports and worker password reset', () => {
  let replSet: MongoMemoryReplSet;
  let app: ReturnType<typeof createApp>;
  const token: Record<string, string> = {};

  beforeAll(async () => {
    vi.stubEnv('GCS_BUCKET_NAME', '');
    vi.stubEnv('CLOUDINARY_CLOUD_NAME', '');
    replSet = await createTestReplicaSet('rsAdminRecords');
    await mongoose.connect(replSet.getUri());
    app = createApp();
    await Hospital.create([
      { hospitalId: H1, name: 'Facility One', type: 'district_hospital', district: 'ASR', mandal: 'Paderu' },
      { hospitalId: H2, name: 'Facility Two', type: 'area_hospital', district: 'ASR', mandal: 'Araku' },
    ]);
    const user = (userId: string, role: string, hospitalId: string, fullName = userId) => ({ userId, username: userId, fullName, role, hospitalId, passwordHash: 'x', status: 'active' });
    await User.create([
      user('ar_admin', 'admin', H1), user('ar_sys', 'system_admin', H1),
      user('ar_asha1', 'asha_worker', H1, 'Lakshmi ASHA'), user('ar_asha2', 'asha_worker', H2, 'Other ASHA'),
      user('ar_selfpat', 'patient', H1, 'Self Patient Name'),
    ]);
    const patient = (n: number, villageId: string, villageName: string, hospitalId: string, registeredBy: string) => ({
      patientId: `PAT-AR-${n}`, fullName: `Synthetic Person ${n}`, gender: 'female', ageEstimated: 40, villageId, villageName, mandal: hospitalId === H1 ? 'Paderu' : 'Araku',
      originalAddressText: 'Near Old Mango Tree', hospitalId, registeredBy,
    });
    await Patient.create([
      ...[1, 2, 3, 4, 5, 6].map((n) => patient(n, 'vil_a', 'Village A', H1, 'ar_asha1')),
      patient(7, 'vil_b', 'Village B', H1, 'ar_asha1'),
      patient(8, 'vil_c', 'Village C', H2, 'ar_asha2'),
    ]);
    const screening = (n: number, performer: string, role: string, tier: string) => ({
      patientId: `PAT-AR-${n}`, hospitalId: n === 8 ? H2 : H1, label: tier, confidence: 0.9, source: 'server',
      performedBy: { userId: performer, username: performer, role, fullName: performer === 'ar_asha1' ? 'Lakshmi ASHA' : 'x' },
      geminiAnalysis: { riskTier: tier, confidenceScore: 0.9, analyzedByProvider: 'gemini', analyzedByModel: 'test' },
      clinicianReview: { status: 'PENDING' }, clientId: `ar-client-${n}-${performer}`,
    });
    await AiScreening.create([
      ...[1, 2, 3, 4, 5].map((n) => screening(n, 'ar_asha1', 'asha_worker', 'low_risk_support')),
      screening(6, 'ar_asha1', 'asha_worker', 'high_risk_support'),
      screening(7, 'ar_selfpat', 'patient', 'moderate_risk_support'),
      screening(8, 'ar_asha2', 'asha_worker', 'low_risk_support'),
    ]);
    const sign = (userId: string, role: string, hospitalId: string) => signAccessToken({ userId, role, hospitalId, scopes: getRoleCapabilities(role as any) } as any);
    token.admin = sign('ar_admin', 'admin', H1);
    token.sys = sign('ar_sys', 'system_admin', H1);
    token.asha1 = sign('ar_asha1', 'asha_worker', H1);
  }, 60000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
  });

  it('suppresses counts of 1 to 4 (Invariant 3)', () => {
    expect([0, 1, 4, 5, 12].map(suppress)).toEqual([0, '< 5', '< 5', 5, 12]);
  });

  it('gives an ASHA worker only their own registrations and screenings', async () => {
    const res = await request(app).get('/api/v1/field/me').set('Authorization', `Bearer ${token.asha1}`);
    expect(res.status).toBe(200);
    expect(res.body.data.stats).toMatchObject({ patientsRegistered: 7, screeningsTotal: 6, needsFollowUp: 1, pendingReview: 6 });
    expect(res.body.data.recentScreenings.every((s: any) => s.patientId !== 'PAT-AR-8')).toBe(true);
    expect((await request(app).get('/api/v1/field/me').set('Authorization', `Bearer ${token.admin}`)).status).toBe(403);
  });

  it('summarises by mandal, village and worker within the admin facility, with suppression and no patient names', async () => {
    const byVillage = await request(app).get('/api/v1/admin/records/summary?groupBy=village').set('Authorization', `Bearer ${token.admin}`);
    expect(byVillage.status).toBe(200);
    const labels = byVillage.body.data.rows.map((r: any) => r.label);
    expect(labels).toEqual(expect.arrayContaining(['Village A', 'Village B']));
    expect(labels).not.toContain('Village C'); // other facility (Invariant 7)
    const a = byVillage.body.data.rows.find((r: any) => r.label === 'Village A');
    expect(a).toMatchObject({ patients: 6, screenings: 6, low: 5, high: '< 5' });
    expect(byVillage.body.data.rows.find((r: any) => r.label === 'Village B')).toMatchObject({ patients: '< 5', moderate: '< 5' });

    const byWorker = await request(app).get('/api/v1/admin/records/summary?groupBy=worker').set('Authorization', `Bearer ${token.admin}`);
    const workerLabels = byWorker.body.data.rows.map((r: any) => r.label);
    expect(workerLabels).toContain('Lakshmi ASHA');
    expect(workerLabels).toContain('Patient self-screening');
    expect(JSON.stringify(byWorker.body)).not.toContain('Self Patient Name');

    const sysByHospital = await request(app).get('/api/v1/admin/records/summary?groupBy=hospital').set('Authorization', `Bearer ${token.sys}`);
    expect(sysByHospital.body.data.rows.map((r: any) => r.label)).toEqual(expect.arrayContaining(['Facility One', 'Facility Two']));

    expect((await request(app).get('/api/v1/admin/records/summary').set('Authorization', `Bearer ${token.asha1}`)).status).toBe(403);
  });

  it('exports CSV summaries and a pseudonymous screening register', async () => {
    const summary = await request(app).get('/api/v1/admin/records/summary.csv?groupBy=mandal').set('Authorization', `Bearer ${token.admin}`);
    expect(summary.status).toBe(200);
    expect(summary.headers['content-type']).toContain('text/csv');
    expect(summary.headers['content-disposition']).toContain('aarogya-summary-by-mandal');
    expect(summary.text).toContain('"Paderu"');
    expect(summary.text).not.toContain('Araku');

    const register = await request(app).get('/api/v1/admin/records/register.csv').set('Authorization', `Bearer ${token.admin}`);
    expect(register.status).toBe(200);
    expect(register.text).toContain('PAT-AR-1');
    expect(register.text).not.toContain('Synthetic Person');
    expect(register.text).not.toContain('Near Old Mango Tree');
    expect(register.text).not.toContain('PAT-AR-8');
  });

  it('lists workers with history and resets an ASHA password only inside the admin facility', async () => {
    const list = await request(app).get('/api/v1/admin/records/workers').set('Authorization', `Bearer ${token.admin}`);
    expect(list.body.data.workers.map((w: any) => w.userId)).toEqual(['ar_asha1']);
    expect(list.body.data.workers[0]).toMatchObject({ patientsRegistered: 7, screeningsDone: 6 });

    const history = await request(app).get('/api/v1/admin/records/workers/ar_asha1/history').set('Authorization', `Bearer ${token.admin}`);
    expect(history.body.data.patients).toHaveLength(7);
    expect(history.body.data.screenings).toHaveLength(6);

    const reset = await request(app).post('/api/v1/admin/records/workers/ar_asha1/reset-password').set('Authorization', `Bearer ${token.admin}`);
    expect(reset.status).toBe(200);
    const stored: any = await User.findOne({ userId: 'ar_asha1' }).lean();
    expect(stored.mustChangePassword).toBe(true);
    expect(await verifyPassword(stored.passwordHash, reset.body.data.credentials.temporaryPassword)).toBe(true);

    expect((await request(app).post('/api/v1/admin/records/workers/ar_asha2/reset-password').set('Authorization', `Bearer ${token.admin}`)).status).toBe(404);
    expect((await request(app).post('/api/v1/admin/records/workers/ar_asha2/reset-password').set('Authorization', `Bearer ${token.sys}`)).status).toBe(200);
  });
});
