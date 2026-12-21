import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { requireAuth } from '../../middleware/authGuard.js';
import { auditTag } from '../../middleware/auditTag.js';
import { validate } from '../../middleware/validate.js';
import { authorizeCapability } from '../auth/authorizationEngine.js';
import { User } from '../auth/userModel.js';
import { hashPassword } from '../auth/tokenService.js';
import { AiScreening } from '../ai/aiScreeningModel.js';
import { riskLevelFor } from '../ai/patientScreeningSummary.js';
import { Hospital } from '../hospital/hospitalModel.js';
import { Patient } from '../patient/patientModel.js';

/**
 * Admin records: mandal / hospital / village / ASHA-worker summaries, CSV exports, the field-worker list with each
 * worker's history, and ASHA/ANM password resets.
 *
 * - Invariant 7: `admin` sees only their own facility; `system_admin` sees every facility.
 * - Invariant 3: every aggregate count of 1–4 in summaries and exports is shown as "< 5".
 * - Invariant 5: exports carry no Aadhaar data, names, phone numbers or addresses; the register uses patient IDs only.
 */
export const adminRecordsRouter = Router();

const ADMIN_ROLES = new Set(['admin', 'system_admin']);
const WORKER_ROLES = ['asha', 'asha_worker', 'anm'];
const MAX_ROWS = 20_000;

function requireAdminRole(req: Request, res: Response, next: NextFunction): void {
  if (!req.user || !ADMIN_ROLES.has(req.user.role)) {
    res.status(403).envelopeError('ADMIN_REQUIRED', 'Only administrators can view records and exports.', undefined, 403);
    return;
  }
  next();
}

const guard = [requireAuth, authorizeCapability('hospital:manage'), requireAdminRole];

/** Facilities this administrator may see. */
function hospitalScope(req: Request, requestedHospitalId?: string): Record<string, unknown> {
  if (req.user!.role === 'system_admin') return requestedHospitalId ? { hospitalId: requestedHospitalId } : {};
  return { hospitalId: req.user!.hospitalId || '__none__' };
}

/** Invariant 3: small-count suppression for aggregates. */
export function suppress(count: number): number | '< 5' {
  return count >= 1 && count < 5 ? '< 5' : count;
}

const FilterQuery = z.object({
  groupBy: z.enum(['mandal', 'hospital', 'village', 'worker']).default('mandal'),
  hospitalId: z.string().max(100).optional(),
  mandal: z.string().max(100).optional(),
  villageId: z.string().max(150).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});
type Filters = z.infer<typeof FilterQuery>;

async function loadScopedData(req: Request, filters: Filters) {
  const patientFilter: Record<string, unknown> = { ...hospitalScope(req, filters.hospitalId) };
  if (filters.mandal) patientFilter.mandal = filters.mandal;
  if (filters.villageId) patientFilter.villageId = filters.villageId;
  const patients = await Patient.find(patientFilter).select('patientId villageId villageName mandal hospitalId registeredBy registeredAt').limit(MAX_ROWS).lean() as any[];
  const byId = new Map(patients.map((p) => [p.patientId, p]));

  const screeningFilter: Record<string, unknown> = { patientId: { $in: Array.from(byId.keys()) } };
  if (filters.from || filters.to) {
    screeningFilter.createdAt = { ...(filters.from ? { $gte: new Date(filters.from) } : {}), ...(filters.to ? { $lte: new Date(filters.to) } : {}) };
  }
  const screenings = await AiScreening.find(screeningFilter)
    .select('screeningId patientId createdAt label geminiAnalysis moduleA referToSpecialist combinedRecommendation clinicianReview performedBy hospitalId')
    .sort({ createdAt: -1 }).limit(MAX_ROWS).lean() as any[];

  const hospitalIds = Array.from(new Set(patients.map((p) => p.hospitalId)));
  const hospitals = await Hospital.find({ hospitalId: { $in: hospitalIds } }).select('hospitalId name').lean() as any[];
  const hospitalNames = new Map<string, string>(hospitals.map((h) => [h.hospitalId, h.name]));

  const workerIds = Array.from(new Set([...patients.map((p) => p.registeredBy), ...screenings.map((s) => s.performedBy?.userId)].filter(Boolean)));
  const workers = await User.find({ userId: { $in: workerIds } }).select('userId fullName username role').lean() as any[];
  // Only staff are named. Patients who screened themselves are grouped together, so no patient name reaches an export.
  const workerNames = new Map<string, string>(workers.map((w) => [w.userId,
    w.role === 'patient' || w.role === 'community_volunteer' ? 'Patient self-screening'
      : WORKER_ROLES.includes(w.role) || ['doctor', 'specialist_doctor', 'medical_officer', 'chief_medical_officer', 'admin', 'system_admin', 'hospital_manager'].includes(w.role) ? (w.fullName || w.username)
        : 'Other']));

  return { patients, byId, screenings, hospitalNames, workerNames };
}

interface SummaryRow { key: string; label: string; mandal: string | null; patients: number; screenings: number; high: number; moderate: number; low: number; pendingReview: number }

async function buildSummary(req: Request, filters: Filters) {
  const { patients, byId, screenings, hospitalNames, workerNames } = await loadScopedData(req, filters);
  const rows = new Map<string, SummaryRow>();
  const row = (key: string, label: string, mandal: string | null) => {
    let r = rows.get(key);
    if (!r) { r = { key, label, mandal, patients: 0, screenings: 0, high: 0, moderate: 0, low: 0, pendingReview: 0 }; rows.set(key, r); }
    return r;
  };
  const keyFor = (p: any, workerId?: string): [string, string, string | null] => {
    switch (filters.groupBy) {
      case 'hospital': return [p.hospitalId, hospitalNames.get(p.hospitalId) || p.hospitalId, null];
      case 'village': return [p.villageId, p.villageName || p.villageId, p.mandal || null];
      case 'worker': { const label = workerNames.get(workerId || '') || 'Patient self-screening'; return [label === 'Patient self-screening' ? 'self' : (workerId || 'unknown'), label, null]; }
      default: return [p.mandal || 'unknown', p.mandal || 'Unknown mandal', p.mandal || null];
    }
  };
  for (const p of patients) {
    const [key, label, mandal] = keyFor(p, p.registeredBy);
    row(key, label, mandal).patients += 1;
  }
  for (const s of screenings) {
    const p = byId.get(s.patientId);
    if (!p) continue;
    const [key, label, mandal] = keyFor(p, s.performedBy?.userId);
    const r = row(key, label, mandal);
    r.screenings += 1;
    r[riskLevelFor(s)] += 1;
    if ((s.clinicianReview?.status || 'PENDING') === 'PENDING') r.pendingReview += 1;
  }
  const list = Array.from(rows.values()).sort((a, b) => b.screenings - a.screenings || b.patients - a.patients || a.label.localeCompare(b.label));
  const totals = list.reduce((acc, r) => ({ patients: acc.patients + r.patients, screenings: acc.screenings + r.screenings, high: acc.high + r.high, moderate: acc.moderate + r.moderate, low: acc.low + r.low, pendingReview: acc.pendingReview + r.pendingReview }), { patients: 0, screenings: 0, high: 0, moderate: 0, low: 0, pendingReview: 0 });
  const safe = (r: Omit<SummaryRow, 'key' | 'label' | 'mandal'>) => ({ patients: suppress(r.patients), screenings: suppress(r.screenings), high: suppress(r.high), moderate: suppress(r.moderate), low: suppress(r.low), pendingReview: suppress(r.pendingReview) });
  return {
    groupBy: filters.groupBy,
    rows: list.map((r) => ({ key: r.key, label: r.label, mandal: r.mandal, ...safe(r) })),
    totals: safe(totals),
    suppression: 'Counts from 1 to 4 are shown as "< 5" to protect patient privacy.',
  };
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  // Neutralise spreadsheet formula injection and quote every cell.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}
const toCsv = (header: string[], rows: unknown[][]) => [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const stamp = () => new Date().toISOString().slice(0, 10);

/* ---------- Options for the filters (scoped facilities, mandals, villages) ---------- */
adminRecordsRouter.get('/options', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scope = hospitalScope(req);
    const [hospitals, villages] = await Promise.all([
      Hospital.find(scope).select('hospitalId name mandal').sort({ name: 1 }).lean(),
      Patient.aggregate([{ $match: scope }, { $group: { _id: '$villageId', villageName: { $first: '$villageName' }, mandal: { $first: '$mandal' }, hospitalId: { $first: '$hospitalId' } } }, { $sort: { villageName: 1 } }, { $limit: 2000 }]),
    ]);
    const mandals = Array.from(new Set([...(hospitals as any[]).map((h) => h.mandal), ...villages.map((v: any) => v.mandal)].filter(Boolean))).sort();
    res.envelope({
      hospitals: (hospitals as any[]).map((h) => ({ hospitalId: h.hospitalId, name: h.name, mandal: h.mandal })),
      mandals,
      villages: villages.map((v: any) => ({ villageId: v._id, villageName: v.villageName, mandal: v.mandal, hospitalId: v.hospitalId })),
    }, 'Record filters loaded.');
  } catch (err) { next(err); }
});

/* ---------- Grouped summary (JSON and CSV) ---------- */
adminRecordsRouter.get('/summary', ...guard, validate({ query: FilterQuery }), async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.envelope(await buildSummary(req, FilterQuery.parse(req.query)), 'Records summary loaded.');
  } catch (err) { next(err); }
});

adminRecordsRouter.get('/summary.csv', ...guard, validate({ query: FilterQuery }), auditTag('ADMIN_RECORDS_SUMMARY_EXPORT', 'report_export'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filters = FilterQuery.parse(req.query);
    const summary = await buildSummary(req, filters);
    const groupLabel = { mandal: 'Mandal', hospital: 'Hospital', village: 'Village', worker: 'ASHA/ANM worker' }[filters.groupBy];
    const header = filters.groupBy === 'village' ? [groupLabel, 'Mandal'] : [groupLabel];
    const csv = toCsv(
      [...header, 'Patients registered', 'Screenings', 'High', 'Moderate', 'Low', 'Pending doctor review'],
      [
        ...summary.rows.map((r) => [...(filters.groupBy === 'village' ? [r.label, r.mandal] : [r.label]), r.patients, r.screenings, r.high, r.moderate, r.low, r.pendingReview]),
        [...(filters.groupBy === 'village' ? ['TOTAL', ''] : ['TOTAL']), summary.totals.patients, summary.totals.screenings, summary.totals.high, summary.totals.moderate, summary.totals.low, summary.totals.pendingReview],
        [summary.suppression],
        ['DEMO AI screening support only - SIMULATION DATA - NOT FOR CLINICAL USE'],
      ],
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="aarogya-summary-by-${filters.groupBy}-${stamp()}.csv"`);
    res.send(csv);
  } catch (err) { next(err); }
});

/* ---------- Screening register (record level, pseudonymous) ---------- */
adminRecordsRouter.get('/register.csv', ...guard, validate({ query: FilterQuery }), auditTag('ADMIN_SCREENING_REGISTER_EXPORT', 'report_export'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filters = FilterQuery.parse(req.query);
    const { byId, screenings, hospitalNames, workerNames } = await loadScopedData(req, filters);
    const rows = screenings.map((s) => {
      const p = byId.get(s.patientId) || {};
      const cloud = s.geminiAnalysis?.riskTier ? (s.geminiAnalysis.analyzedByProvider || 'gemini') : 'trained model only';
      return [
        s.screeningId, new Date(s.createdAt).toISOString(), s.patientId, p.villageName || '', p.mandal || '', hospitalNames.get(p.hospitalId) || p.hospitalId || '',
        workerNames.get(s.performedBy?.userId) || 'Patient self-screening', s.performedBy?.role || '',
        riskLevelFor(s), cloud, s.clinicianReview?.status || 'PENDING',
      ];
    });
    const csv = toCsv(
      ['Screening ID', 'Date (UTC)', 'Patient ID', 'Village', 'Mandal', 'Hospital', 'Screened by', 'Role', 'Risk level (DEMO AI)', 'AI source', 'Doctor review'],
      [...rows, ['DEMO AI screening support only - SIMULATION DATA - NOT FOR CLINICAL USE. Patient IDs only; no names, phone numbers or Aadhaar data.']],
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="aarogya-screening-register-${stamp()}.csv"`);
    res.send(csv);
  } catch (err) { next(err); }
});

/* ---------- ASHA / ANM workers ---------- */
adminRecordsRouter.get('/workers', ...guard, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const workers = await User.find({ role: { $in: WORKER_ROLES }, ...hospitalScope(req) })
      .select('userId username fullName phone role status hospitalId mustChangePassword createdAt').sort({ fullName: 1 }).limit(2000).lean() as any[];
    const ids = workers.map((w) => w.userId);
    const [patientCounts, screeningCounts, hospitals] = await Promise.all([
      Patient.aggregate([{ $match: { registeredBy: { $in: ids } } }, { $group: { _id: '$registeredBy', n: { $sum: 1 }, last: { $max: '$registeredAt' } } }]),
      AiScreening.aggregate([{ $match: { 'performedBy.userId': { $in: ids } } }, { $group: { _id: '$performedBy.userId', n: { $sum: 1 }, last: { $max: '$createdAt' } } }]),
      Hospital.find({ hospitalId: { $in: Array.from(new Set(workers.map((w) => w.hospitalId).filter(Boolean))) } }).select('hospitalId name').lean() as Promise<any[]>,
    ]);
    const pc = new Map(patientCounts.map((r: any) => [r._id, r]));
    const sc = new Map(screeningCounts.map((r: any) => [r._id, r]));
    const hn = new Map(hospitals.map((h) => [h.hospitalId, h.name]));
    res.envelope({
      workers: workers.map((w) => {
        const p: any = pc.get(w.userId); const s: any = sc.get(w.userId);
        const last = [p?.last, s?.last].filter(Boolean).map((d) => new Date(d).getTime());
        return {
          userId: w.userId, username: w.username, fullName: w.fullName, phone: w.phone || null, role: w.role, status: w.status,
          hospitalId: w.hospitalId || null, hospitalName: hn.get(w.hospitalId) || w.hospitalId || null, mustChangePassword: Boolean(w.mustChangePassword),
          patientsRegistered: suppress(p?.n || 0), screeningsDone: suppress(s?.n || 0),
          lastActivityAt: last.length ? new Date(Math.max(...last)).toISOString() : null,
        };
      }),
    }, 'Field workers loaded.');
  } catch (err) { next(err); }
});

const WorkerParams = z.object({ userId: z.string().min(1).max(100) });

async function scopedWorker(req: Request, res: Response) {
  const worker = await User.findOne({ userId: req.params.userId, role: { $in: WORKER_ROLES }, ...hospitalScope(req) });
  if (!worker) { res.status(404).envelopeError('WORKER_NOT_FOUND', 'No ASHA or ANM worker with this ID in your facility.', undefined, 404); return null; }
  return worker;
}

/** One worker's registrations and screenings (record access within the admin's own facility scope). */
adminRecordsRouter.get('/workers/:userId/history', ...guard, validate({ params: WorkerParams }), auditTag('ADMIN_WORKER_HISTORY_VIEW', 'user'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const worker: any = await scopedWorker(req, res); if (!worker) return;
    const [patients, screenings] = await Promise.all([
      Patient.find({ registeredBy: worker.userId }).select('patientId fullName gender ageEstimated villageName mandal registeredAt').sort({ registeredAt: -1 }).limit(500).lean() as Promise<any[]>,
      AiScreening.find({ 'performedBy.userId': worker.userId }).select('screeningId patientId createdAt label geminiAnalysis moduleA referToSpecialist combinedRecommendation clinicianReview').sort({ createdAt: -1 }).limit(500).lean() as Promise<any[]>,
    ]);
    const names = new Map(patients.map((p) => [p.patientId, p.fullName]));
    res.envelope({
      worker: { userId: worker.userId, username: worker.username, fullName: worker.fullName, role: worker.role, hospitalId: worker.hospitalId || null, status: worker.status },
      patients: patients.map((p) => ({ patientId: p.patientId, fullName: p.fullName, gender: p.gender, age: p.ageEstimated, villageName: p.villageName, mandal: p.mandal, registeredAt: p.registeredAt })),
      screenings: screenings.map((s) => ({ screeningId: s.screeningId, patientId: s.patientId, patientName: names.get(s.patientId) || null, createdAt: s.createdAt, riskLevel: riskLevelFor(s), reviewStatus: s.clinicianReview?.status || 'PENDING' })),
    }, 'Worker history loaded.');
  } catch (err) { next(err); }
});

function generatePassword(): string {
  // Shown to the admin once; stored only as a hash. The worker must change it at next login.
  const body = crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x');
  return `As@${body.slice(0, 8)}${crypto.randomInt(10, 100)}`;
}

adminRecordsRouter.post('/workers/:userId/reset-password', ...guard, validate({ params: WorkerParams }), auditTag('ADMIN_WORKER_PASSWORD_RESET', 'user'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const worker: any = await scopedWorker(req, res); if (!worker) return;
    const temporaryPassword = generatePassword();
    worker.passwordHash = await hashPassword(temporaryPassword);
    worker.mustChangePassword = true;
    worker.lockout = { failedAttempts: 0, lockedUntil: null, lastFailedAt: null };
    await worker.save();
    res.envelope({ credentials: { loginId: worker.username, temporaryPassword } }, 'New temporary password issued.');
  } catch (err) { next(err); }
});
