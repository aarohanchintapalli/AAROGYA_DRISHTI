/**
 * GET /api/v1/doctor-match?screeningId=… — the doctor Drishti suggests after a screening, with their earliest free slot.
 *
 * Order of preference:
 *  1. a verified doctor of the specialty the screening recommends who has a free slot in the next 14 days;
 *  2. otherwise the nearest dentist / oral-health doctor for primary care first (the patient is told to see the
 *     recommended specialist afterwards);
 *  3. otherwise any verified doctor with a free slot.
 * "Nearest" = the patient's own facility, then a facility in the patient's mandal, then anywhere.
 * Care-navigation support only: it never names a disease (Invariant 1) and only lists the caller's own screening.
 */
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/authGuard.js';
import { authorizeCapability } from '../auth/authorizationEngine.js';
import { validate } from '../../middleware/validate.js';
import { User } from '../auth/userModel.js';
import { Hospital } from '../hospital/hospitalModel.js';
import { Patient } from '../patient/patientModel.js';
import { AiScreening } from '../ai/aiScreeningModel.js';
import { doctorSlotsWithStatus } from './doctorSlotModel.js';
import { isUnsafePatientText } from '../assistant/geminiService.js';
import { logger } from '../../config/logger.js';

export const doctorMatchRouter = Router();

const SEARCH_DAYS = 14;
const ORAL_PRIMARY = ['dent', 'oral', 'bds', 'mds'];
/** Screening finding type → specialty words to look for in a doctor's department / specialization. */
const SPECIALTY_WORDS: Record<string, string[]> = {
  white_lesion: ['oral medicine', 'oral pathology', 'maxillofacial', 'oral surgeon', 'oral & maxillofacial'],
  red_lesion: ['oral medicine', 'oral pathology', 'maxillofacial', 'oral surgeon', 'oral & maxillofacial'],
  ulcerative: ['oral medicine', 'maxillofacial', 'oral surgeon'],
  pigmented: ['oral medicine', 'oral pathology', 'dermatolog'],
  dental_caries: ['conservative', 'endodont', 'dental surgeon', 'dentist'],
  benign_mucosa: ['dentist', 'dental'],
  other: ['oral medicine', 'dentist'],
};

export function specialtyWords(conditionCategory?: string, recommendedSpecialty?: string): string[] {
  const words = new Set(SPECIALTY_WORDS[conditionCategory || ''] || []);
  const text = String(recommendedSpecialty || '').toLowerCase();
  for (const word of ['oral medicine', 'maxillofacial', 'oral surgeon', 'periodont', 'endodont', 'orthodont', 'ent', 'dermatolog', 'dentist']) {
    if (word === 'ent' ? /\bent\b/.test(text) : text.includes(word)) words.add(word);
  }
  if (!words.size) words.add('dentist');
  return [...words];
}

export type MatchType = 'specialty' | 'oral_primary' | 'any';

export function classifyDoctor(specialization: string, wanted: string[]): MatchType {
  const spec = specialization.toLowerCase();
  if (wanted.some((word) => (word === 'ent' ? /\bent\b/.test(spec) : spec.includes(word)))) return 'specialty';
  if (ORAL_PRIMARY.some((word) => spec.includes(word))) return 'oral_primary';
  return 'any';
}

doctorMatchRouter.get(
  '/',
  requireAuth,
  authorizeCapability('appointment:read'),
  validate({ query: z.object({ screeningId: z.string().min(1).max(100) }) }),
  async (req, res) => {
    try {
      if (req.user!.role !== 'patient') return res.status(403).envelopeError('PATIENT_REQUIRED', 'Patient access is required.', undefined, 403);
      const selfId = (req.user as any).patientId || req.user!.id;
      const screening: any = await AiScreening.findOne({ screeningId: String(req.query.screeningId) }).lean();
      if (!screening || (screening.patientId !== selfId && screening.patientId !== req.user!.id)) {
        return res.status(404).envelopeError('SCREENING_NOT_FOUND', 'Screening record not found.', undefined, 404);
      }

      const g = screening.geminiAnalysis || {};
      const recommended = typeof g.recommendedDoctor?.specialty === 'string' && !isUnsafePatientText(g.recommendedDoctor.specialty) ? g.recommendedDoctor.specialty : null;
      const wanted = specialtyWords(g.conditionCategory, recommended || undefined);

      const patient: any = await Patient.findOne({ patientId: screening.patientId }).select('hospitalId mandal').lean();
      const doctors: any[] = await User.find({ role: { $in: ['medical_officer', 'specialist_doctor'] }, status: 'active', verificationStatus: { $in: ['verified', 'VERIFIED'] }, hospitalId: { $exists: true, $ne: '' } })
        .select('userId fullName hospitalId verificationDetails doctorCode').lean();
      const hospitals: any[] = await Hospital.find({ hospitalId: { $in: doctors.map((d) => d.hospitalId) } }).select('hospitalId name mandal').lean();
      const hospitalById = new Map(hospitals.map((h) => [h.hospitalId, h]));

      const from = new Date();
      const to = new Date(from.getTime() + SEARCH_DAYS * 86_400_000);
      const candidates = (await Promise.all(doctors.map(async (d) => {
        const slots = (await doctorSlotsWithStatus(d.userId, from, to)).filter((slot: any) => slot.isAvailable);
        if (!slots.length) return null;
        const first: any = slots.sort((a: any, b: any) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())[0];
        const specialization = String(d.verificationDetails?.departmentName || d.verificationDetails?.specialization || '');
        const hospital = hospitalById.get(d.hospitalId);
        const proximity = d.hospitalId === patient?.hospitalId ? 2 : patient?.mandal && hospital?.mandal === patient.mandal ? 1 : 0;
        return {
          userId: d.userId,
          name: d.fullName,
          doctorCode: d.doctorCode || null,
          specialization: specialization || null,
          hospitalId: d.hospitalId,
          hospitalName: hospital?.name || d.hospitalId,
          proximity: (['other_area', 'same_mandal', 'your_facility'] as const)[proximity],
          matchType: classifyDoctor(specialization, wanted),
          firstSlot: { startTime: first.startTime, endTime: first.endTime, consultationMode: first.consultationMode || 'offline' },
          _rank: proximity,
        };
      }))).filter(Boolean) as any[];

      const rankType: Record<MatchType, number> = { specialty: 0, oral_primary: 1, any: 2 };
      candidates.sort((a, b) => rankType[a.matchType as MatchType] - rankType[b.matchType as MatchType]
        || b._rank - a._rank
        || new Date(a.firstSlot.startTime).getTime() - new Date(b.firstSlot.startTime).getTime());
      const options = candidates.slice(0, 4).map(({ _rank, ...rest }) => rest);
      const best = options[0] || null;

      return res.envelope({
        screeningId: screening.screeningId,
        recommendedSpecialty: recommended,
        // 'specialty' = the recommended kind of doctor is free; 'oral_primary' = see the nearest oral doctor first,
        // then the specialist they refer to; 'any' / 'none' = no oral doctor free in the next 14 days.
        outcome: best ? best.matchType : 'none',
        best,
        options,
        searchDays: SEARCH_DAYS,
        disclaimer: 'Care navigation support only. A qualified doctor decides your care.',
      }, 'Doctor suggestion generated');
    } catch (err) {
      logger.error({ err }, 'Error in GET /api/v1/doctor-match');
      return res.status(500).envelopeError('DOCTOR_MATCH_ERROR', 'Doctor suggestion could not be loaded.', undefined, 500);
    }
  },
);
