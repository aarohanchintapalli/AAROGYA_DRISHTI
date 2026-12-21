import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { Otp, OtpPurpose } from './otpModel.js';
import { sendOtpSms } from './smsService.js';
import { PatientOtpService } from './patientOtpService.js';
import { createRateLimiter } from '../../middleware/rateLimiter.js';
import { logger } from '../../config/logger.js';
import { DEMO_OTP_CODE, getJwtSecret, issueOtpCode } from '../../config/security.js';

export const otpRouter = Router();

const limiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  skipInTests: true,
});

const validPhone = (p: string): boolean => /^[6-9]\d{9}$/.test(p);

// In-memory fallback store for offline operation and rapid unit tests
interface IMemOtp {
  phone: string;
  purpose: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  createdAt: Date;
}
export const inMemoryOtpStore = new Map<string, IMemOtp>();

/**
 * POST /api/otp/send & /api/v1/otp/send
 * Dispatches a 6-digit OTP via MSG91 SMS Flow API
 * Enforces 30s cooldown and hashes code with bcrypt
 */
otpRouter.post('/send', limiter, async (req: Request, res: Response) => {
  const { phone, purpose = 'REGISTER' } = req.body || {};
  if (!phone || !validPhone(phone)) {
    return res.status(400).json({ message: 'Invalid phone number' });
  }

  const key = `${phone}:${purpose}`;
  let lastCreatedAt: number | null = null;

  if (mongoose.connection && mongoose.connection.readyState === 1) {
    const last = await Otp.findOne({ phone, purpose }).sort({ createdAt: -1 }).catch(() => null);
    if (last && last.createdAt) {
      lastCreatedAt = new Date(last.createdAt).getTime();
    }
  } else {
    const lastMem = inMemoryOtpStore.get(key);
    if (lastMem) {
      lastCreatedAt = lastMem.createdAt.getTime();
    }
  }

  if (lastCreatedAt && Date.now() - lastCreatedAt < 30 * 1000) {
    return res.status(429).json({ message: 'Wait 30 seconds before requesting again' });
  }

  // Random code when SMS is configured; the demo code only where demo OTP is allowed
  // (outside production, or ALLOW_DEMO_OTP=true); otherwise 503 instead of an undeliverable code.
  let issued: { code: string; demo: boolean };
  try {
    issued = issueOtpCode();
  } catch (err: any) {
    return res.status(err.statusCode || 503).json({ message: err.message, code: err.code || 'SMS_UNAVAILABLE' });
  }
  const otp = issued.code;
  const codeHash = await bcrypt.hash(otp, 8);
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
  const now = new Date();

  if (mongoose.connection && mongoose.connection.readyState === 1) {
    await Otp.deleteMany({ phone, purpose }).catch(() => null);
    await Otp.create({
      phone,
      purpose: purpose as OtpPurpose,
      codeHash,
      expiresAt,
    }).catch(() => null);
  }

  inMemoryOtpStore.set(key, {
    phone,
    purpose,
    codeHash,
    attempts: 0,
    expiresAt,
    createdAt: now,
  });

  try {
    await sendOtpSms(phone, otp);
  } catch (err) {
    logger.error({ err, phone: phone.slice(-4) }, 'Could not dispatch OTP SMS');
    return res.status(502).json({ message: 'Could not send OTP, try again' });
  }

  return res.json({
    message: 'OTP sent',
    demoOtp: issued.demo ? DEMO_OTP_CODE : undefined,
  });
});

/**
 * POST /api/otp/verify & /api/v1/otp/verify
 * Validates entered OTP code against the stored bcrypt codeHash (demo mode stores the demo code)
 * Enforces max 5 attempts, deletes single-use OTP, and returns 10m phoneToken
 * If purpose is 'LOGIN', also returns authenticated user session
 */
otpRouter.post('/verify', limiter, verifyChallenge(false));
otpRouter.post('/login', limiter, verifyChallenge(true));

// /send stores bcrypt challenges. Verify once here instead of passing the
// consumed code to the separate patient OTP service's challenge store.
function verifyChallenge(loginOnly: boolean) {
  return async (req: Request, res: Response) => {
    const { phone, otp, deviceName, deviceId } = req.body || {};
    const purpose = loginOnly ? 'LOGIN' : (req.body?.purpose ?? 'REGISTER');
    if (typeof phone !== 'string' || !validPhone(phone) || !['LOGIN', 'REGISTER', 'RESET'].includes(purpose)) {
      return res.status(400).json({ message: 'Invalid phone number or OTP purpose' });
    }
    if (purpose === 'LOGIN' && !/^\d{6}$/.test(String(otp ?? ''))) {
      return res.status(400).json({ message: 'Enter the 6-digit code sent to your phone' });
    }
    const key = `${phone}:${purpose}`;

    const isMongoActive = Boolean(mongoose.connection && mongoose.connection.readyState === 1);
    const rec = isMongoActive
      ? await Otp.findOne({ phone, purpose }).catch(() => null)
      : inMemoryOtpStore.get(key);

    if (!rec || new Date(rec.expiresAt).getTime() <= Date.now()) {
      return res.status(400).json({ message: 'OTP expired or not requested' });
    }

    if (rec.attempts >= 5) {
      inMemoryOtpStore.delete(key);
      if (isMongoActive && typeof rec.deleteOne === 'function') {
        await rec.deleteOne().catch(() => null);
      }
      return res.status(429).json({ message: 'Too many attempts' });
    }

    // Always checked against the code that was issued: a fixed demo code is never a bypass.
    const match = await bcrypt.compare(String(otp || ''), rec.codeHash);
    if (!match) {
      if (isMongoActive) {
        await Otp.updateOne({ _id: rec._id, codeHash: rec.codeHash }, { $inc: { attempts: 1 } }).catch(() => null);
      } else if (inMemoryOtpStore.get(key) === rec) {
        rec.attempts += 1;
      }
      return res.status(400).json({ message: 'Wrong OTP' });
    }

    // Consume only the challenge we compared, including concurrent submissions.
    if (isMongoActive) {
      const consumed = await Otp.deleteOne({ _id: rec._id, codeHash: rec.codeHash, attempts: { $lt: 5 }, expiresAt: { $gt: new Date() } }).catch(() => null);
      if (consumed?.deletedCount !== 1) return res.status(400).json({ message: 'OTP expired or not requested' });
    } else if (inMemoryOtpStore.get(key) !== rec || rec.attempts >= 5 || rec.expiresAt <= new Date()) {
      return res.status(400).json({ message: 'OTP expired or not requested' });
    }
    inMemoryOtpStore.delete(key);

    const secret = getJwtSecret();
    const phoneToken = jwt.sign({ phone, purpose }, secret, { expiresIn: '10m' });

    // For LOGIN flow: also resolve full authenticated patient session
    let loginData: any = undefined;
    if (purpose === 'LOGIN') {
      try {
        loginData = await PatientOtpService.createSessionForVerifiedPhone({
          cleanPhone: phone,
          purpose: 'LOGIN',
          deviceName: deviceName || 'Patient Portal (OTP)',
          deviceId,
          ip: req.ip || '127.0.0.1',
        });
      } catch {
        return res.status(400).json({ message: 'Unable to sign in. Please request a new code.' });
      }
      if (loginOnly) return res.json({ message: 'Login successful via OTP', ...loginData });
    }

    return res.json({
      phoneToken,
      demoVerified: String(otp || '').trim() === DEMO_OTP_CODE,
      ...(loginData ? { user: loginData.user, ...loginData } : {}),
    });
  };
}
