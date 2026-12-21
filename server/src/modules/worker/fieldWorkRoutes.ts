import { Router, Request, Response, NextFunction } from 'express';
import { requireAuth } from '../../middleware/authGuard.js';
import { authorizeCapability } from '../auth/authorizationEngine.js';
import { AiScreening } from '../ai/aiScreeningModel.js';
import { riskLevelFor } from '../ai/patientScreeningSummary.js';
import { Hospital } from '../hospital/hospitalModel.js';
import { Patient } from '../patient/patientModel.js';
import { FIELD_WORKER_ROLES } from '../patient/workerPatientScope.js';

/**
 * ASHA / ANM home data: the worker's own registrations and screenings (Invariant 7: only their own work).
 * Counts here describe the worker's own caseload, not a population aggregate.
 */
export const fieldWorkRouter = Router();

fieldWorkRouter.get('/me', requireAuth, authorizeCapability('patient:read'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!FIELD_WORKER_ROLES.has(req.user!.role)) {
      res.envelopeError('FIELD_WORKER_REQUIRED', 'Only ASHA and ANM workers have a field workspace.', undefined, 403);
      return;
    }
    const workerId = req.user!.id;
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    const [patients, screenings, hospital] = await Promise.all([
      Patient.find({ registeredBy: workerId }).select('patientId fullName gender ageEstimated villageName mandal registeredAt').sort({ registeredAt: -1 }).limit(500).lean(),
      AiScreening.find({ 'performedBy.userId': workerId }).select('screeningId patientId createdAt label geminiAnalysis moduleA referToSpecialist combinedRecommendation clinicianReview').sort({ createdAt: -1 }).limit(500).lean(),
      req.user!.hospitalId ? Hospital.findOne({ hospitalId: req.user!.hospitalId }).select('name mandal').lean() : null,
    ]);
    const names = new Map<string, string>((patients as any[]).map((p) => [p.patientId, p.fullName]));
    const missing = Array.from(new Set((screenings as any[]).map((s) => s.patientId).filter((id) => !names.has(id))));
    if (missing.length) {
      (await Patient.find({ patientId: { $in: missing } }).select('patientId fullName').lean() as any[]).forEach((p) => names.set(p.patientId, p.fullName));
    }
    const rows = (screenings as any[]).map((s) => ({
      screeningId: s.screeningId,
      patientId: s.patientId,
      patientName: names.get(s.patientId) || null,
      createdAt: s.createdAt,
      riskLevel: riskLevelFor(s),
      reviewStatus: s.clinicianReview?.status || 'PENDING',
    }));
    res.envelope({
      worker: { userId: workerId, fullName: (req.user as any).fullName || null, hospitalId: req.user!.hospitalId || null, hospitalName: (hospital as any)?.name || null, mandal: (hospital as any)?.mandal || null },
      stats: {
        patientsRegistered: patients.length,
        screeningsTotal: rows.length,
        screeningsToday: rows.filter((r) => new Date(r.createdAt) >= startOfDay).length,
        needsFollowUp: rows.filter((r) => r.riskLevel !== 'low').length,
        pendingReview: rows.filter((r) => r.reviewStatus === 'PENDING').length,
      },
      recentPatients: (patients as any[]).slice(0, 50).map((p) => ({ patientId: p.patientId, fullName: p.fullName, gender: p.gender, age: p.ageEstimated, villageName: p.villageName, mandal: p.mandal, registeredAt: p.registeredAt })),
      recentScreenings: rows.slice(0, 50),
    }, 'Field workspace loaded.');
  } catch (err) { next(err); }
});
