import crypto from 'crypto';
import QRCode from 'qrcode';
import mongoose from 'mongoose';
import { User } from './userModel.js';
import { Patient } from '../patient/patientModel.js';
import { createDeviceSession } from './deviceService.js';
import { signAccessToken } from './tokenService.js';
import { getRoleCapabilities } from './authorizationEngine.js';
import { logger } from '../../config/logger.js';
import { AuditLog } from '../audit/auditModel.js';
import { Otp, OtpPurpose } from './otpModel.js';
import { sendOtpSms } from './smsService.js';
import { DEMO_OTP_CODE, issueOtpCode } from '../../config/security.js';

interface IOtpEntry {
  phone: string;
  purpose: OtpPurpose;
  otpHash: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  lastSentAt: number;
}

// In-memory store for active patient OTP sessions (fallback & fast cache)
const otpStore = new Map<string, IOtpEntry>();

// Clean expired OTPs every 60 seconds
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of otpStore.entries()) {
    if (entry.expiresAt <= now) {
      otpStore.delete(key);
    }
  }
}, 60000).unref();

function hashOtp(otp: string): string {
  return crypto.createHash('sha256').update(otp).digest('hex');
}

export class PatientOtpService {
  /**
   * Request a 6-digit mobile OTP for patient authentication
   * Cooldown: 60 seconds | Expiry: 300 seconds (5 mins) | Max Attempts: 5
   * Supports purposes: 'REGISTER' | 'LOGIN' | 'RESET' (Default: 'REGISTER')
   */
  static async requestOtp(
    phone: string,
    ip: string = '127.0.0.1',
    purpose: OtpPurpose = 'REGISTER'
  ): Promise<{
    success: boolean;
    expiresInSeconds: number;
    cooldownSeconds: number;
    message: string;
    demoOtpHint?: string;
    purpose: OtpPurpose;
  }> {
    const cleanPhone = phone.replace(/[^0-9+]/g, '').trim();
    if (!cleanPhone || cleanPhone.length < 10) {
      throw new Error('Valid 10-digit Indian mobile number is required');
    }

    const now = Date.now();
    const memKey = `${cleanPhone}:${purpose}`;

    // 1. Cooldown check via MongoDB if active
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      const existingDoc = await Otp.findOne({ phone: cleanPhone, purpose }).catch(() => null);
      if (existingDoc && existingDoc.createdAt) {
        const elapsed = now - new Date(existingDoc.createdAt).getTime();
        if (elapsed < 60000) {
          const waitTime = Math.ceil((60000 - elapsed) / 1000);
          throw new Error(`Please wait ${waitTime} seconds before requesting a new OTP`);
        }
      }
    }

    // 2. Cooldown check via in-memory store
    const existing = otpStore.get(memKey) || otpStore.get(cleanPhone);
    if (existing && now - existing.lastSentAt < 60000) {
      const waitTime = Math.ceil((60000 - (now - existing.lastSentAt)) / 1000);
      throw new Error(`Please wait ${waitTime} seconds before requesting a new OTP`);
    }

    // Random 6-digit code when SMS delivery is configured; the demo code only where demo OTP is
    // allowed (outside production or ALLOW_DEMO_OTP=true); otherwise 503 SMS_UNAVAILABLE.
    const issued = issueOtpCode();
    const otp = issued.code;

    const codeHash = hashOtp(otp);
    const expiresInSeconds = 300;
    const expiresAt = new Date(now + expiresInSeconds * 1000);

    // 3. Persist in MongoDB Otp collection with TTL index (expires: 0)
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      await Otp.findOneAndUpdate(
        { phone: cleanPhone, purpose },
        {
          phone: cleanPhone,
          purpose,
          codeHash,
          attempts: 0,
          expiresAt,
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).catch((err) => {
        logger.warn({ err }, 'Could not persist OTP document in MongoDB, falling back to memory');
      });
    }

    // 4. Update memory store for fast lookups & offline/test resilience
    const entry: IOtpEntry = {
      phone: cleanPhone,
      purpose,
      otpHash: codeHash,
      createdAt: now,
      expiresAt: now + expiresInSeconds * 1000,
      attempts: 0,
      lastSentAt: now,
    };
    otpStore.set(memKey, entry);
    otpStore.set(cleanPhone, entry);

    // 5. Dispatch OTP via SMS provider (MSG91 Flow API in production / dev console in dev)
    await sendOtpSms(cleanPhone, otp);

    logger.info({ phone: cleanPhone.slice(-4), purpose, simulation: true }, 'Patient OTP challenge generated and dispatched');

    if (mongoose.connection && mongoose.connection.readyState === 1) {
      await AuditLog.create({
        action: 'auth.patient_otp_requested',
        actorId: `phone_${cleanPhone.slice(-4)}`,
        actorRole: 'patient',
        resourceType: 'auth_otp',
        resourceId: cleanPhone.slice(-4),
        ip,
        statusCode: 200,
        metadata: {
          phoneMasked: `XXXXXX${cleanPhone.slice(-4)}`,
          purpose,
          simulation: true,
        },
        simulation: true,
      }).catch((err) => {
        logger.warn({ err }, 'Could not record OTP audit log');
      });
    }

    return {
      success: true,
      expiresInSeconds,
      cooldownSeconds: 60,
      purpose,
      message: issued.demo
        ? `OTP sent successfully to your mobile number. (Demo code: ${DEMO_OTP_CODE})`
        : 'OTP sent successfully to your mobile number via SMS.',
      demoOtpHint: issued.demo ? DEMO_OTP_CODE : undefined,
    };
  }

  /**
   * Verify patient mobile OTP, create or link patient persona, and issue JWT session
   */
  static async verifyOtp(params: {
    phone: string;
    otp: string;
    purpose?: OtpPurpose;
    deviceId?: string;
    deviceName?: string;
    userAgent?: string;
    ip?: string;
  }): Promise<{
    verified: true;
    user: any;
    accessToken: string;
    refreshToken: string;
    deviceSessionId: string;
    patient: any;
  }> {
    const { phone, otp, purpose = 'REGISTER', deviceId, deviceName, userAgent = 'Unknown', ip = '127.0.0.1' } = params;
    const cleanPhone = phone.replace(/[^0-9+]/g, '').trim();
    const memKey = `${cleanPhone}:${purpose}`;

    let verified = false;

    // 1. Verify against MongoDB Otp collection if available
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      let otpDoc = await Otp.findOne({ phone: cleanPhone, purpose }).catch(() => null);
      if (!otpDoc) {
        // Fallback: match any active OTP for this phone if purpose wasn't strictly separated
        otpDoc = await Otp.findOne({ phone: cleanPhone }).sort({ createdAt: -1 }).catch(() => null);
      }

      if (otpDoc) {
        if (new Date() > otpDoc.expiresAt) {
          await Otp.deleteOne({ _id: otpDoc._id }).catch(() => {});
          throw new Error('OTP has expired. Please request a new OTP.');
        }

        if (otpDoc.attempts >= 5) {
          await Otp.deleteOne({ _id: otpDoc._id }).catch(() => {});
          throw new Error('Too many failed OTP attempts. Please request a new OTP.');
        }

        const inputHash = hashOtp(otp.trim());
        if (inputHash !== otpDoc.codeHash) {
          otpDoc.attempts += 1;
          await otpDoc.save().catch(() => {});
          throw new Error(`Invalid OTP code. ${5 - otpDoc.attempts} attempt(s) remaining.`);
        }

        // Successfully validated: remove single-use OTP document
        await Otp.deleteOne({ _id: otpDoc._id }).catch(() => {});
        verified = true;
      }
    }

    // 2. Fallback to in-memory store if DB was unpopulated or test environment
    if (!verified) {
      const entry = otpStore.get(memKey) || otpStore.get(cleanPhone);

      if (!entry) {
        throw new Error('OTP expired or not found. Please request a new OTP.');
      }

      if (Date.now() > entry.expiresAt) {
        otpStore.delete(memKey);
        otpStore.delete(cleanPhone);
        throw new Error('OTP has expired. Please request a new OTP.');
      }

      if (entry.attempts >= 5) {
        otpStore.delete(memKey);
        otpStore.delete(cleanPhone);
        throw new Error('Too many failed OTP attempts. Please request a new OTP.');
      }

      const inputHash = hashOtp(otp.trim());
      if (inputHash !== entry.otpHash) {
        entry.attempts += 1;
        throw new Error(`Invalid OTP code. ${5 - entry.attempts} attempt(s) remaining.`);
      }

      verified = true;
    }

    // OTP Verified! Clean up memory store
    otpStore.delete(memKey);
    otpStore.delete(cleanPhone);

    return PatientOtpService.createSessionForVerifiedPhone({ cleanPhone, purpose, deviceId, deviceName, userAgent, ip });
  }

  // Internal session creation only. Both OTP flows must first verify and consume their own challenge.
  static async createSessionForVerifiedPhone({ cleanPhone, purpose, deviceId, deviceName, userAgent = 'Unknown', ip = '127.0.0.1' }: {
    cleanPhone: string;
    purpose: OtpPurpose;
    deviceId?: string;
    deviceName?: string;
    userAgent?: string;
    ip?: string;
  }) {
    if (purpose === 'LOGIN' && mongoose.connection && mongoose.connection.readyState === 1) {
      const phoneCandidates = [cleanPhone, cleanPhone.slice(-10), `+91${cleanPhone.slice(-10)}`];
      const registeredUser = await User.findOne({ role: 'patient', phone: { $in: phoneCandidates } });
      if (registeredUser) {
        const existingPatient = registeredUser.patientId
          ? await Patient.findOne({ patientId: registeredUser.patientId }).lean()
          : null;
        const tokenPair = await createDeviceSession({
          user: registeredUser,
          deviceId: deviceId || `device_${crypto.randomUUID().slice(0, 8)}`,
          deviceName: deviceName || 'Mobile Patient PWA',
          userAgent,
          ip,
        });
        const patientProfile = existingPatient || {
          patientId: registeredUser.patientId,
          fullName: registeredUser.fullName,
          villageName: registeredUser.village,
          mandal: registeredUser.mandal,
          district: registeredUser.district,
          phone: registeredUser.phone,
          hospitalId: registeredUser.hospitalId,
        };
        return {
          verified: true,
          user: {
            userId: registeredUser.userId,
            username: registeredUser.username,
            fullName: registeredUser.fullName,
            role: 'patient',
            patientId: registeredUser.patientId,
            phone: registeredUser.phone,
            yearOfBirth: registeredUser.yearOfBirth,
            gender: registeredUser.gender,
            address: registeredUser.address,
            village: registeredUser.village,
            mandal: registeredUser.mandal,
            pincode: registeredUser.pincode,
            verificationStatus: registeredUser.verificationStatus,
            capabilities: getRoleCapabilities('patient'),
          },
          ...tokenPair,
          patient: patientProfile,
        };
      }
    }

    const suffix = cleanPhone.slice(-4);
    let patient: any;
    let user: any;
    let tokenPair: any;

    if (mongoose.connection && mongoose.connection.readyState === 1) {
      // 1. Locate or create linked Patient in database
      patient = await Patient.findOne({
        $or: [
          { phone: cleanPhone },
          { phone: cleanPhone.slice(-10) },
        ],
      });

      if (!patient) {
        // Auto-register patient record for rural mobile user
        patient = await Patient.create({
          patientId: `PAT-PAD-${suffix}-${Math.floor(100 + Math.random() * 900)}`,
          fullName: `Tribal Beneficiary (${suffix})`,
          gender: 'other',
          ageEstimated: 40,
          phone: cleanPhone,
          villageId: 'VILLAGE_PADERU_01',
          villageName: 'Vankachinta Settlement',
          mandal: 'Paderu Agency',
          district: 'Alluri Sitharama Raju',
          originalAddressText: 'Near Old Mango Tree, Vankachinta, Paderu',
          hospitalId: 'HOSP-PAD-01',
          registeredBy: 'self_mobile_otp',
          registrationMethod: 'manual',
          consentObtained: true,
          simulation: true,
        });
      }

      // 2. Locate or create linked User login record
      const patientUsername = `patient_${cleanPhone.slice(-10)}`;
      // Only patient accounts: a staff account that shares the phone number must never be
      // signed in through the patient OTP flow.
      user = await User.findOne({
        role: 'patient',
        $or: [
          { username: patientUsername },
          { phone: cleanPhone },
        ],
      });
      if (!user && await User.exists({ role: { $ne: 'patient' }, $or: [{ username: patientUsername }, { phone: cleanPhone }] })) {
        throw Object.assign(new Error('This mobile number belongs to a staff account. Staff sign in with their login ID and password.'), { statusCode: 409, code: 'STAFF_ACCOUNT_PHONE' });
      }

      if (!user) {
        user = await User.create({
          userId: `USR-${patient.patientId}`,
          username: patientUsername,
          role: 'patient',
          fullName: patient.fullName,
          phone: cleanPhone,
          patientId: patient.patientId,
          hospitalId: patient.hospitalId,
          passwordHash: 'argon2_managed_patient_otp',
          status: 'active',
          simulation: true,
        });
      } else {
        // Ensure patientId is mapped
        if (!user.patientId) {
          user.patientId = patient.patientId;
          await user.save();
        }
      }

      // 3. Issue standard JWT token session
      tokenPair = await createDeviceSession({
        user,
        deviceId: deviceId || `device_${crypto.randomUUID().slice(0, 8)}`,
        deviceName: deviceName || 'Mobile Patient PWA',
        userAgent,
        ip,
      });

      await AuditLog.create({
        action: 'auth.patient_otp_verified',
        actorId: user.userId,
        actorRole: 'patient',
        resourceType: 'patient',
        resourceId: patient.patientId,
        ip,
        statusCode: 200,
        metadata: {
          phoneMasked: `XXXXXX${cleanPhone.slice(-4)}`,
          patientId: patient.patientId,
          simulation: true,
        },
        simulation: true,
      }).catch((err) => {
        logger.warn({ err }, 'Could not record OTP verification audit log');
      });
    } else {
      // Offline / unit-test fallback when DB is disconnected
      patient = {
        patientId: `PAT-PAD-${suffix}-DEMO`,
        fullName: `Tribal Beneficiary (${suffix})`,
        gender: 'other',
        phone: cleanPhone,
        villageName: 'Vankachinta Settlement',
        mandal: 'Paderu Agency',
        district: 'Alluri Sitharama Raju',
        hospitalId: 'HOSP-PAD-01',
      };
      user = {
        userId: `USR-${patient.patientId}`,
        username: `patient_${cleanPhone.slice(-10)}`,
        fullName: patient.fullName,
        role: 'patient',
        phone: cleanPhone,
        patientId: patient.patientId,
        hospitalId: patient.hospitalId,
        simulation: true,
      };
      const sessionId = `ses_${crypto.randomUUID()}`;
      const scopes = getRoleCapabilities('patient');
      const accessToken = signAccessToken({
        userId: user.userId,
        role: 'patient',
        scopes,
        deviceSessionId: sessionId,
        deviceId: deviceId || 'device_offline_test',
      });
      tokenPair = {
        accessToken,
        refreshToken: `offline_refresh_${crypto.randomUUID()}`,
        expiresInSec: 15 * 60,
        deviceSessionId: sessionId,
      };
    }

    return {
      verified: true,
      user: {
        userId: user.userId,
        username: user.username,
        fullName: user.fullName,
        role: 'patient',
        patientId: patient.patientId,
        hospitalId: user.hospitalId,
        capabilities: getRoleCapabilities('patient'),
      },
      ...tokenPair,
      patient: {
        patientId: patient.patientId,
        fullName: patient.fullName,
        villageName: patient.villageName,
        mandal: patient.mandal,
        district: patient.district,
        phone: patient.phone,
      },
    };
  }

  /**
   * Generates an Aarogya Setu / ABHA interoperable QR code for clinic kiosk or mobile scan
   */
  static async generateAarogyaSetuQr(params: {
    hospitalId?: string;
    kioskId?: string;
  } = {}): Promise<{
    qrCodeDataUrl: string;
    authSessionId: string;
    expiresAt: string;
    deepLink: string;
    simulation: boolean;
  }> {
    const authSessionId = `as_sess_${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const deepLink = `aarogyasetu://abha/connect?session=${authSessionId}&hospitalId=${params.hospitalId || 'HOSP-PAD-01'}&app=aarogya-drishti`;

    const qrCodeDataUrl = await QRCode.toDataURL(deepLink, {
      errorCorrectionLevel: 'M',
      width: 320,
      margin: 2,
      color: {
        dark: '#1e3a8a',
        light: '#ffffff',
      },
    });

    return {
      qrCodeDataUrl,
      authSessionId,
      expiresAt,
      deepLink,
      simulation: true,
    };
  }

  /**
   * Processes scanned Aarogya Setu / ABHA QR code payload:
   * Reads the mobile number, locates the already-registered patient account and sends a
   * LOGIN verification code. Unregistered numbers get 404 NOT_REGISTERED.
   */
  static async processAarogyaSetuScan(params: {
    qrPayload: string | Record<string, any>;
    deviceId?: string;
    deviceName?: string;
    ip?: string;
  }): Promise<any> {
    let parsed: any;
    if (typeof params.qrPayload === 'string') {
      try {
        parsed = JSON.parse(params.qrPayload);
      } catch {
        const queryIdx = params.qrPayload.indexOf('?');
        if (queryIdx !== -1) {
          const qs = new URLSearchParams(params.qrPayload.slice(queryIdx + 1));
          parsed = Object.fromEntries(qs.entries());
        } else {
          parsed = { abhaAddress: params.qrPayload };
        }
      }
    } else {
      parsed = params.qrPayload;
    }

    // A scanned QR is untrusted input: it may only start a sign-in for a patient who has already
    // registered with consent. It never creates patient records or picks a facility.
    const phone = String(parsed?.phone || parsed?.mobile || '').replace(/[^0-9]/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) {
      throw Object.assign(new Error('The QR code does not contain a valid mobile number.'), { statusCode: 400, code: 'QR_PHONE_MISSING' });
    }
    const user: any = mongoose.connection && mongoose.connection.readyState === 1
      ? await User.findOne({ role: 'patient', status: 'active', phone: { $in: [phone, `+91${phone}`] } }).select('patientId fullName').lean()
      : null;
    if (!user) {
      throw Object.assign(new Error('No patient account is registered for this mobile number. Please register first.'), { statusCode: 404, code: 'NOT_REGISTERED' });
    }

    const otpResult = await PatientOtpService.requestOtp(phone, params.ip || '127.0.0.1', 'LOGIN');

    return {
      status: 'OTP_SENT_TO_LINKED_MOBILE',
      patientId: user.patientId,
      fullName: user.fullName,
      maskedPhone: `XXXXXX${phone.slice(-4)}`,
      otpDetails: otpResult,
      simulation: true,
      message: 'Patient account found. Enter the 6-digit verification code sent to the registered mobile number.',
    };
  }
}
