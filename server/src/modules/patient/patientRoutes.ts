import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { requireAuth } from '../../middleware/authGuard.js';
import { auditTag } from '../../middleware/auditTag.js';
import { authorizeCapability, hasCapability } from '../auth/authorizationEngine.js';
import { validate } from '../../middleware/validate.js';
import { Patient } from './patientModel.js';
import { DuplicateReview } from './duplicateReviewModel.js';
import { SyncLedger } from './syncLedgerModel.js';
import { evaluateDuplicateCandidate } from './duplicateDetector.js';
import { patientEvents } from './patientEvents.js';
import { HealthWorkerAssignment } from '../assignment/assignmentModel.js';
import { Village } from '../reference/villageModel.js';
import { User } from '../auth/userModel.js';
import { AuditLog } from '../audit/auditModel.js';
import { Appointment } from '../appointment/appointmentModel.js';
import { Referral } from '../referral/referralModel.js';
import { ScreeningCase } from '../screening/screeningCaseModel.js';
import { AiScreening } from '../ai/aiScreeningModel.js';
import { FIELD_WORKER_ROLES, getActiveWorkerAssignment, resolveWorkerPatientScope } from './workerPatientScope.js';
import { isOutsideFacility } from '../auth/facilityScope.js';

const router = Router();

const CreatePatientSchema = z.object({
  fullName: z.string().min(2, 'Full name required'),
  gender: z.enum(['male', 'female', 'other']),
  ageEstimated: z.number().int().min(1).max(120),
  phone: z.string().optional(),
  guardianName: z.string().optional(),
  villageId: z.string().optional(),
  villageName: z.string().min(1, 'Village Name required'),
  mandal: z.string().min(1, 'Mandal required'),
  district: z.string().default('Alluri Sitharama Raju'),
  originalAddressText: z.string().min(1, 'Original submitted address text is required'),
  pincode: z.string().regex(/^[1-9]\d{5}$/, 'PIN code must be 6 digits').optional(),
  emergencyContact: z.string().optional(),
  caregiverDetails: z.string().optional(),
  maskedAadhaar: z.string().optional(),
  registrationMethod: z.enum(['aadhaar_assisted', 'manual', 'health_worker_assisted']).optional(),
  consentObtained: z.boolean().optional(),
  hospitalId: z.string().min(1, 'Hospital ID required'),
  clientMutationId: z.string().optional(),
});

/**
 * Resolves villageId internally from reference data, health-worker assignment, or regional slug.
 * Rural patients and frontline health workers do NOT enter synthetic village IDs in the UI.
 */
export async function resolveInternalVillageId(
  providedVillageId: string | undefined,
  villageName: string,
  mandal: string,
  userId?: string,
  userRole?: string
): Promise<string> {
  const trimmed = providedVillageId?.trim();
  if (trimmed) {
    return trimmed;
  }

  // 1. Try finding an existing village in the master reference database by villageName and mandal
  if (villageName) {
    const escapedVillageName = villageName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedMandal = mandal?.trim()?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    let matched: any = await Village.findOne({
      villageName: { $regex: new RegExp(`^${escapedVillageName}$`, 'i') },
      ...(escapedMandal ? { mandal: { $regex: new RegExp(`^${escapedMandal}$`, 'i') } } : {}),
    });

    if (!matched) {
      matched = await Village.findOne({
        villageName: { $regex: new RegExp(`^${escapedVillageName}$`, 'i') },
      });
    }

    if (matched && matched.villageId) {
      return matched.villageId;
    }
  }

  // 2. Health worker explicit jurisdiction assignment fallback (ASHA/ANM worker)
  if (userId && (userRole === 'asha' || userRole === 'anm')) {
    const assignment: any = await HealthWorkerAssignment.findOne({
      workerId: userId,
      status: 'active',
    });

    if (assignment?.assignedVillages && assignment.assignedVillages.length > 0) {
      return assignment.assignedVillages[0];
    }
  }

  // 3. Fallback: Lookup any village in the mandal, or create a normalized village slug
  if (mandal) {
    const escapedMandal = mandal.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const mandalVillage: any = await Village.findOne({
      mandal: { $regex: new RegExp(`^${escapedMandal}$`, 'i') },
    });

    if (mandalVillage && mandalVillage.villageId) {
      return mandalVillage.villageId;
    }
  }

  const cleanMandal = (mandal || 'general').toLowerCase().replace(/[^a-z0-9]/g, '_');
  const cleanVillage = (villageName || 'habitation').toLowerCase().replace(/[^a-z0-9]/g, '_');
  return `vil_${cleanMandal}_${cleanVillage}`;
}

const ResolveReviewSchema = z.object({
  resolution: z.enum(['resolved_distinct', 'resolved_merged']),
  resolutionNotes: z.string().min(3, 'Resolution notes required'),
});

const SyncBatchSchema = z.object({
  items: z.array(
    z.object({
      clientMutationId: z.string().min(1, 'clientMutationId required for sync idempotency'),
      patientData: CreatePatientSchema,
    })
  ).min(1, 'At least one sync item required'),
});

export function generateTribalPatientId(): string {
  const year = new Date().getFullYear();
  const randomSuffix = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
  return `AD-${year}-${randomSuffix}`;
}

// ==========================================
// 1. Register Patient (OTP-Free, Idempotent, Duplicate Scored)
// ==========================================
router.post(
  '/',
  requireAuth,
  authorizeCapability('patient:create'),
  validate({ body: CreatePatientSchema }),
  auditTag('PATIENT_CREATE', 'patient'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = req.body;
      const clientMutationId = data.clientMutationId;
      const isFieldWorker = FIELD_WORKER_ROLES.has(req.user!.role);
      const workerScope = isFieldWorker
        ? await resolveWorkerPatientScope({
            workerId: req.user!.id,
            authenticatedHospitalId: req.user!.hospitalId,
            requestedHospitalId: data.hospitalId,
            mandal: data.mandal,
            villageId: data.villageId,
            villageName: data.villageName,
          })
        : null;

      // 1. REPLAY PREVENTION / IDEMPOTENT SYNC LEDGER CHECK
      if (clientMutationId) {
        const existingLedger = await SyncLedger.findOne({ clientMutationId });
        if (existingLedger) {
          const existingPatient = await Patient.findOne({ patientId: existingLedger.entityId });
          if (isFieldWorker && (!existingPatient || existingPatient.villageId !== workerScope?.villageId || existingPatient.hospitalId !== workerScope?.hospitalId)) {
            res.envelopeError('PATIENT_SCOPE_DENIED', 'This registration belongs to a patient outside your assigned scope.', undefined, 403);
            return;
          }
          res.status(200).envelope({
            patient: existingPatient || existingLedger.responsePayload,
            idempotentReplay: true,
            replayedMutationId: clientMutationId,
            message: 'Replayed request creates no second record; returned existing record from idempotency ledger',
            simulation: true,
          });
          return;
        }

        // Secondary check on Patient collection directly
        const directPatient = await Patient.findOne({ clientMutationId });
        if (directPatient) {
          if (isFieldWorker && (directPatient.villageId !== workerScope?.villageId || directPatient.hospitalId !== workerScope?.hospitalId)) {
            res.envelopeError('PATIENT_SCOPE_DENIED', 'This registration belongs to a patient outside your assigned scope.', undefined, 403);
            return;
          }
          res.status(200).envelope({
            patient: directPatient,
            idempotentReplay: true,
            replayedMutationId: clientMutationId,
            message: 'Replayed request creates no second record; returned existing patient record',
            simulation: true,
          });
          return;
        }
      }

      const patientId = generateTribalPatientId();

      // Resolve village ID internally if not provided by patient intake
      const resolvedVillageId = workerScope?.villageId || await resolveInternalVillageId(
        data.villageId,
        data.villageName,
        data.mandal,
        req.user?.id,
        req.user?.role
      );
      const resolvedVillageName = workerScope?.villageName || data.villageName;
      const resolvedMandal = workerScope?.mandal || data.mandal;

      // 2. COMPOSITE DUPLICATE DETECTION EVALUATION
      const duplicateResult = await evaluateDuplicateCandidate({
        fullName: data.fullName,
        gender: data.gender,
        ageEstimated: data.ageEstimated,
        phone: data.phone,
        guardianName: data.guardianName,
        villageId: resolvedVillageId,
        mandal: resolvedMandal,
      });

      let duplicateReviewId: string | null = null;
      let isDuplicateCandidate = false;
      let duplicateReviewStatus: 'none' | 'pending_review' = 'none';

      // 3. DUPLICATE FLAGGING (NEVER AUTO-MERGED)
      if (duplicateResult.isDuplicate && duplicateResult.topCandidate) {
        isDuplicateCandidate = true;
        duplicateReviewStatus = 'pending_review';
        duplicateReviewId = `rev_${uuidv4()}`;

        await DuplicateReview.create({
          reviewId: duplicateReviewId,
          newPatientId: patientId,
          existingPatientId: duplicateResult.topCandidate.patientId,
          matchScore: duplicateResult.matchScore,
          matchReasons: duplicateResult.matchReasons,
          status: 'pending',
          simulation: true,
        });
      }

      // 4. CREATE PATIENT RECORD (PRESERVING originalAddressText VERBATIM)
      const patient = await Patient.create({
        patientId,
        fullName: data.fullName.trim(),
        gender: data.gender,
        ageEstimated: data.ageEstimated,
        phone: data.phone?.trim() || undefined,
        guardianName: data.guardianName?.trim() || undefined,
        villageId: resolvedVillageId,
        villageName: resolvedVillageName,
        mandal: resolvedMandal,
        district: data.district || 'Alluri Sitharama Raju',
        originalAddressText: data.originalAddressText, // Preserved verbatim
        ...(data.pincode ? { pincode: data.pincode } : {}),
        emergencyContact: data.emergencyContact?.trim() || undefined,
        caregiverDetails: data.caregiverDetails?.trim() || undefined,
        maskedAadhaar: isFieldWorker ? undefined : data.maskedAadhaar?.trim() || undefined,
        registrationMethod: data.registrationMethod || 'manual',
        consentObtained: data.consentObtained ?? true,
        hospitalId: workerScope?.hospitalId || data.hospitalId,
        registeredBy: req.user!.id,
        registeredAt: new Date(),
        isDuplicateCandidate,
        duplicateReviewStatus,
        duplicateCandidateOf: duplicateResult.topCandidate?.patientId,
        matchScore: duplicateResult.matchScore,
        matchReasons: duplicateResult.matchReasons,
        clientMutationId: clientMutationId || undefined,
        history: [
          {
            timestamp: new Date(),
            action: 'INITIAL_REGISTRATION',
            performedBy: req.user!.id,
            details: {
              otpFree: true,
              hospitalId: data.hospitalId,
              isDuplicateCandidate,
              duplicateReviewId,
            },
          },
        ],
        simulation: true,
      });

      if (data.consentObtained ?? true) {
        const { Consent } = await import('../consent/consentModel.js');
        const validUntil = new Date(); validUntil.setFullYear(validUntil.getFullYear() + 1);
        await Consent.create({ consentId: `con_${uuidv4()}`, patientId, purpose: 'screening_ai_analysis', status: 'granted', validUntil, grantedAt: new Date(), actorId: req.user!.id, actorRole: req.user!.role, language: 'en', termsVersion: '1.0.0', simulation: true });
      }

      // 5. RECORD IN IDEMPOTENT SYNC LEDGER
      if (clientMutationId) {
        await SyncLedger.create({
          clientMutationId,
          entityType: 'patient',
          entityId: patient.patientId,
          responsePayload: patient.toObject(),
          simulation: true,
        });
      }

      // 6. EMIT patient.registered DOMAIN EVENT
      await patientEvents.emitAsync('patient.registered', {
        patientId: patient.patientId,
        fullName: patient.fullName,
        villageId: patient.villageId,
        mandal: patient.mandal,
        originalAddressText: patient.originalAddressText,
        registeredBy: req.user!.id,
        isDuplicateCandidate,
        timestamp: new Date(),
        simulation: true,
      });


      res.status(201).envelope({
        patient,
        duplicateReview: isDuplicateCandidate
          ? {
              flagged: true,
              reviewId: duplicateReviewId,
              matchScore: duplicateResult.matchScore,
              matchReasons: duplicateResult.matchReasons,
              candidatePatientId: duplicateResult.topCandidate?.patientId,
              policy: 'Duplicates are flagged for administrative review; never auto-merged.',
            }
          : { flagged: false },
        simulation: true,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 2. Query Patients (Role & Assignment Scoped)
// ==========================================
router.get(
  '/',
  requireAuth,
  authorizeCapability('patient:read'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { mandal, villageId, hospitalId, search, duplicateOnly } = req.query as Record<string, string>;
      const filter: Record<string, unknown> = {};

      if (mandal) filter.mandal = mandal;
      if (villageId) filter.villageId = villageId;
      if (hospitalId) filter.hospitalId = hospitalId;
      if (duplicateOnly === 'true') filter.isDuplicateCandidate = true;

      // HEALTH WORKER JURISDICTION SCOPING
      const isFieldWorker = FIELD_WORKER_ROLES.has(req.user!.role);
      let facilityScopeOnly = false;
      let ownRegistrationsOnly = false;
      if (isFieldWorker) {
        const assignment = await getActiveWorkerAssignment(req.user!.id);
        const assignedVillages = assignment?.assignedVillages || [];
        const workerHospitalId = assignment?.hospitalId || req.user!.hospitalId;
        if (!workerHospitalId) {
          res.envelopeError(
            'WORKER_FACILITY_REQUIRED',
            'Your account must be linked to a healthcare facility before loading patients.',
            undefined,
            403
          );
          return;
        }

        if (assignedVillages.length > 0) {
          filter.villageId = { $in: assignedVillages };
          filter.hospitalId = workerHospitalId;
        } else {
          filter.hospitalId = workerHospitalId;
          filter.registeredBy = req.user!.id;
          facilityScopeOnly = true;
          ownRegistrationsOnly = true;
        }
      }

      if (search) {
        filter.$or = [
          { fullName: { $regex: search, $options: 'i' } },
          { patientId: { $regex: search, $options: 'i' } },
          { phone: { $regex: search, $options: 'i' } },
        ];
      }

      const patientQuery = Patient.find(filter).sort({ registeredAt: -1 }).limit(100);
      if (isFieldWorker) {
        patientQuery.select('patientId fullName gender ageEstimated phone villageId villageName mandal hospitalId registeredAt isDuplicateCandidate duplicateReviewStatus matchScore');
      }
      const patients = await patientQuery.lean();

      if (isFieldWorker) {
        const patientIds = patients.map((patient) => patient.patientId);
        const [screenings, referrals, appointments, aiScreenings] = await Promise.all([
          ScreeningCase.find({ patientId: { $in: patientIds } }).select('patientId status createdAt').sort({ createdAt: -1 }).lean(),
          Referral.find({ patientId: { $in: patientIds } }).select('patientId status createdAt').sort({ createdAt: -1 }).lean(),
          Appointment.find({ patientId: { $in: patientIds } }).select('patientId status createdAt').sort({ createdAt: -1 }).lean(),
          AiScreening.find({ patientId: { $in: patientIds } })
            .select('patientId screeningId createdAt clinicianReview.status')
            .sort({ createdAt: -1 })
            .lean(),
        ]);
        const latestStatusByPatient = (entries: unknown) => {
          const statuses = new Map<string, string>();
          if (!Array.isArray(entries)) return statuses;
          for (const entry of entries) {
            if (entry && typeof entry === 'object') {
              const record = entry as Record<string, unknown>;
              if (typeof record.patientId === 'string' && typeof record.status === 'string' && !statuses.has(record.patientId)) {
                statuses.set(record.patientId, record.status);
              }
            }
          }
          return statuses;
        };
        const latestScreening = latestStatusByPatient(screenings);
        const latestReferral = latestStatusByPatient(referrals);
        const latestAppointment = latestStatusByPatient(appointments);
        const latestAiScreening = new Map<string, { screeningId: string; createdAt: Date; reviewStatus: string }>();
        for (const screening of aiScreenings) {
          if (!latestAiScreening.has(screening.patientId)) {
            latestAiScreening.set(screening.patientId, {
              screeningId: screening.screeningId,
              createdAt: screening.createdAt,
              reviewStatus: screening.clinicianReview?.status || 'PENDING',
            });
          }
        }
        const trackedPatients = patients.map((patient) => ({
          ...patient,
          flow: {
            screening: latestScreening.get(patient.patientId) || 'not_started',
            aiScreening: latestAiScreening.get(patient.patientId)
              ? {
                  ...latestAiScreening.get(patient.patientId)!,
                  status: latestAiScreening.get(patient.patientId)!.reviewStatus === 'PENDING'
                    ? 'awaiting_clinician_review'
                    : 'clinician_reviewed',
                }
              : { status: 'not_started' },
            referral: latestReferral.get(patient.patientId) || 'not_referred',
            appointment: latestAppointment.get(patient.patientId) || 'not_booked',
          },
        }));

        res.envelope({
          patients: trackedPatients,
          total: trackedPatients.length,
          assignedScopeOnly: !facilityScopeOnly,
          facilityScopeOnly,
          ownRegistrationsOnly,
          simulation: true,
        });
        return;
      }

      res.envelope({
        patients,
        total: patients.length,
        simulation: true,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 3. Duplicate Review Queue
// ==========================================
router.get(
  '/duplicates/review',
  requireAuth,
  authorizeCapability('patient:duplicate_review'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const pendingReviews = await DuplicateReview.find({ status: 'pending' })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();

      // Hydrate with patient summary cards
      const hydrated = await Promise.all(
        pendingReviews.map(async (rev) => {
          const [newPatient, existingPatient] = await Promise.all([
            Patient.findOne({ patientId: rev.newPatientId }).lean(),
            Patient.findOne({ patientId: rev.existingPatientId }).lean(),
          ]);
          return {
            ...rev,
            newPatient,
            existingPatient,
          };
        })
      );

      res.envelope({
        reviews: hydrated,
        total: hydrated.length,
        simulation: true,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 4. Resolve Duplicate Review (Manual Merge or Confirmed Distinct)
// ==========================================
router.post(
  '/duplicates/:reviewId/resolve',
  requireAuth,
  authorizeCapability('patient:duplicate_review'),
  validate({ body: ResolveReviewSchema }),
  auditTag('PATIENT_DUPLICATE_RESOLVE', 'patient'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const reviewId = req.params.reviewId as string;
      const { resolution, resolutionNotes } = req.body;

      const review = await DuplicateReview.findOne({ reviewId });
      if (!review) {
        res.envelopeError('REVIEW_NOT_FOUND', 'Duplicate review ticket not found', undefined, 404);
        return;
      }

      review.status = resolution;
      review.resolvedBy = req.user!.id;
      review.resolvedAt = new Date();
      review.resolutionNotes = resolutionNotes;
      await review.save();

      const newStatus = resolution === 'resolved_distinct' ? 'confirmed_distinct' : 'merged_manual';

      await Patient.updateOne(
        { patientId: review.newPatientId },
        {
          $set: {
            duplicateReviewStatus: newStatus,
            isDuplicateCandidate: resolution !== 'resolved_distinct',
          },
          $push: {
            history: {
              timestamp: new Date(),
              action: `DUPLICATE_REVIEW_${resolution.toUpperCase()}`,
              performedBy: req.user!.id,
              details: { reviewId, resolutionNotes },
            },
          },
        }
      );

      res.envelope({
        reviewId: review.reviewId,
        status: review.status,
        resolutionNotes,
        simulation: true,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 5. Batch Idempotent Sync Endpoint (Offline Queue Ingestion)
// ==========================================
router.post(
  '/sync',
  requireAuth,
  authorizeCapability('sync:submit'),
  validate({ body: SyncBatchSchema }),
  auditTag('PATIENT_SYNC_BATCH', 'sync'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { items } = req.body;
      const results: Array<Record<string, unknown>> = [];

      for (const item of items) {
        const { clientMutationId, patientData } = item;

        // Idempotency check
        const existing = await SyncLedger.findOne({ clientMutationId });
        if (existing) {
          results.push({
            clientMutationId,
            patientId: existing.entityId,
            idempotentReplay: true,
            status: 'replayed_without_mutation',
          });
          continue;
        }

        const patientId = generateTribalPatientId();

        const resolvedVillageId = await resolveInternalVillageId(
          patientData.villageId,
          patientData.villageName,
          patientData.mandal,
          req.user?.id,
          req.user?.role
        );

        const duplicateResult = await evaluateDuplicateCandidate({
          fullName: patientData.fullName,
          gender: patientData.gender,
          ageEstimated: patientData.ageEstimated,
          phone: patientData.phone,
          guardianName: patientData.guardianName,
          villageId: resolvedVillageId,
          mandal: patientData.mandal,
        });

        let duplicateReviewId: string | null = null;
        let isDuplicateCandidate = false;
        let duplicateReviewStatus: 'none' | 'pending_review' = 'none';

        if (duplicateResult.isDuplicate && duplicateResult.topCandidate) {
          isDuplicateCandidate = true;
          duplicateReviewStatus = 'pending_review';
          duplicateReviewId = `rev_${uuidv4()}`;

          await DuplicateReview.create({
            reviewId: duplicateReviewId,
            newPatientId: patientId,
            existingPatientId: duplicateResult.topCandidate.patientId,
            matchScore: duplicateResult.matchScore,
            matchReasons: duplicateResult.matchReasons,
            status: 'pending',
            simulation: true,
          });
        }

        const patient = await Patient.create({
          patientId,
          fullName: patientData.fullName.trim(),
          gender: patientData.gender,
          ageEstimated: patientData.ageEstimated,
          phone: patientData.phone?.trim() || undefined,
          guardianName: patientData.guardianName?.trim() || undefined,
          villageId: resolvedVillageId,
          villageName: patientData.villageName,
          mandal: patientData.mandal,
          district: patientData.district || 'Alluri Sitharama Raju',
          originalAddressText: patientData.originalAddressText,
          ...(patientData.pincode ? { pincode: patientData.pincode } : {}),
          hospitalId: patientData.hospitalId,
          registeredBy: req.user!.id,
          registeredAt: new Date(),
          isDuplicateCandidate,
          duplicateReviewStatus,
          duplicateCandidateOf: duplicateResult.topCandidate?.patientId,
          matchScore: duplicateResult.matchScore,
          matchReasons: duplicateResult.matchReasons,
          clientMutationId,
          history: [
            {
              timestamp: new Date(),
              action: 'OFFLINE_SYNC_REGISTRATION',
              performedBy: req.user!.id,
              details: { clientMutationId, duplicateReviewId },
            },
          ],
          simulation: true,
        });

        await SyncLedger.create({
          clientMutationId,
          entityType: 'patient',
          entityId: patient.patientId,
          responsePayload: patient.toObject(),
          simulation: true,
        });

        patientEvents.emit('patient.registered', {
          patientId: patient.patientId,
          fullName: patient.fullName,
          villageId: patient.villageId,
          mandal: patient.mandal,
          originalAddressText: patient.originalAddressText,
          registeredBy: req.user!.id,
          isDuplicateCandidate,
          timestamp: new Date(),
          simulation: true,
        });

        results.push({
          clientMutationId,
          patientId: patient.patientId,
          idempotentReplay: false,
          isDuplicateCandidate,
          duplicateReviewId,
          status: 'created',
        });
      }

      res.status(200).envelope({
        processedCount: results.length,
        results,
        simulation: true,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ==========================================
// 6. Get Patient by ID with History
// ==========================================
router.patch(
  '/:id/verify',
  requireAuth,
  authorizeCapability('patient:verify'),
  auditTag('PATIENT_IN_PERSON_VERIFIED', 'patient'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = req.params.id as string;
      if (!['medical_officer', 'anm', 'asha', 'asha_worker'].includes(req.user!.role)) {
        res.envelopeError('FORBIDDEN', 'Only a health worker or medical officer may verify patient accounts', undefined, 403);
        return;
      }
      const patient = await User.findOne({ patientId, role: 'patient' });
      if (!patient) {
        res.envelopeError('PATIENT_NOT_FOUND', 'Patient account not found', undefined, 404);
        return;
      }

      if (req.user!.role === 'asha' || req.user!.role === 'asha_worker' || req.user!.role === 'anm') {
        const [assignment, village] = await Promise.all([
          HealthWorkerAssignment.findOne({ workerId: req.user!.id, status: 'active' }),
          Village.findOne({
            villageName: { $regex: new RegExp(`^${(patient.village || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
            mandal: { $regex: new RegExp(`^${(patient.mandal || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
          }),
        ]);
        if (!assignment?.assignedVillages?.includes(village?.villageId || '')) {
          res.envelopeError('PATIENT_SCOPE_DENIED', 'Patient is outside your assigned village scope', undefined, 403);
          return;
        }
        patient.hospitalId = assignment.hospitalId;
      } else if (req.user!.role === 'medical_officer' && req.user!.hospitalId) {
        patient.hospitalId = req.user!.hospitalId;
      }

      patient.verificationStatus = 'VERIFIED';
      patient.verificationDetails = {
        ...(patient.verificationDetails || {}),
        verifiedBy: req.user!.id,
        verifiedAt: new Date(),
      };
      await patient.save();
      res.envelope({ patientId, verificationStatus: patient.verificationStatus, message: 'Patient account verified in person.' });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/:id',
  requireAuth,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const patientId = req.params.id as string;
      const isFieldWorker = FIELD_WORKER_ROLES.has(req.user!.role);

      // Patients can only access their own patient record (Invariant 7: Cross-Hospital & Patient Privacy Scoping)
      if (req.user!.role === 'patient') {
        const user: any = await User.findOne({ userId: req.user!.id }).lean();
        const isOwnRecord = user?.patientId === patientId || user?.userId === patientId;
        if (!isOwnRecord) {
          res.envelopeError('FORBIDDEN', 'Access denied. Patients may only view their own clinical records.', undefined, 403);
          return;
        }
      } else {
        const authorized = await hasCapability(req.user!, 'patient:read');
        if (!authorized) {
          res.envelopeError('FORBIDDEN', 'Access denied. You do not have permission to view patient records.', undefined, 403);
          return;
        }
      }

      const patient = await Patient.findOne({ patientId }).lean();

      if (!patient) {
        res.envelopeError('PATIENT_NOT_FOUND', 'Patient record not found', undefined, 404);
        return;
      }

      if (isFieldWorker) {
        const assignment = await getActiveWorkerAssignment(req.user!.id);
        const assignedVillages = assignment?.assignedVillages || [];
        const workerHospitalId = assignment?.hospitalId || req.user!.hospitalId;
        const hasVillageAssignment = assignedVillages.length > 0;
        const canAccessPatient = hasVillageAssignment
          ? assignedVillages.includes(patient.villageId) && patient.hospitalId === workerHospitalId
          : Boolean(workerHospitalId
            && patient.hospitalId === workerHospitalId
            && patient.registeredBy === req.user!.id);
        if (!canAccessPatient) {
          res.envelopeError('PATIENT_NOT_FOUND', 'Patient record not found in your assigned villages.', undefined, 404);
          return;
        }
        if (typeof req.query.healthCardDownload === 'string') {
          res.envelopeError('FORBIDDEN', 'Health-card downloads are not available from the field-worker registry.', undefined, 403);
          return;
        }
      }

      // Staff health-card/record reads remain constrained to their facility.
      if (req.user!.role !== 'patient' && isOutsideFacility(req.user!, patient.hospitalId)) {
        res.envelopeError('PATIENT_SCOPE_DENIED', 'Patient is outside your assigned hospital scope', undefined, 403);
        return;
      }

      if (typeof req.query.healthCardDownload === 'string' && ['png', 'pdf'].includes(req.query.healthCardDownload)) {
        if (AuditLog.db.readyState === 1) {
          await AuditLog.create({ action: 'patient.health_card_download', resourceType: 'patient', resourceId: patientId, actorId: req.user!.id, actorRole: req.user!.role, ip: req.ip || req.socket.remoteAddress || '127.0.0.1', userAgent: req.get('user-agent'), statusCode: 200, metadata: { format: req.query.healthCardDownload }, simulation: true });
        }
      }

      const patientData = isFieldWorker
        ? {
            patientId: patient.patientId,
            fullName: patient.fullName,
            gender: patient.gender,
            ageEstimated: patient.ageEstimated,
            phone: patient.phone,
            villageId: patient.villageId,
            villageName: patient.villageName,
            mandal: patient.mandal,
            registeredAt: patient.registeredAt,
            isDuplicateCandidate: patient.isDuplicateCandidate,
            duplicateReviewStatus: patient.duplicateReviewStatus,
          }
        : patient;

      res.envelope({
        patient: patientData,
        simulation: true,
      });
    } catch (err) {
      next(err);
    }
  }
);

export const patientRouter = router;
