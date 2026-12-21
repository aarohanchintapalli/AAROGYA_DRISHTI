import crypto from 'node:crypto';

/**
 * Central security policy. Every value is read when it is needed, not at import time:
 * server.ts calls dotenv.config() after its static imports have been evaluated, so a value
 * captured at module load would miss anything set only in server/.env.
 */

/** Development and test fallback only. Production refuses to start without JWT_SECRET. */
const DEV_ONLY_JWT_SECRET = 'aarogya-drishti-jwt-secret-phase20';
const PLACEHOLDER_SECRET = /replace-with|change_?me|generate_with/i;
const MIN_PRODUCTION_SECRET_LENGTH = 32;

export class SecurityConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityConfigError';
  }
}

export const isProduction = (): boolean => process.env.NODE_ENV === 'production';

/** Secret used to sign access tokens, device sessions, OTP phone tokens and ABHA HMACs. */
export function getJwtSecret(): string {
  const configured = (process.env.JWT_SECRET || process.env.JWT_ACCESS_SECRET || '').trim();
  if (!isProduction()) return configured || DEV_ONLY_JWT_SECRET;
  if (!configured || configured.length < MIN_PRODUCTION_SECRET_LENGTH || PLACEHOLDER_SECRET.test(configured)) {
    throw new SecurityConfigError(
      `JWT_SECRET must be set to a random value of at least ${MIN_PRODUCTION_SECRET_LENGTH} characters in production (for example: openssl rand -hex 32).`
    );
  }
  return configured;
}

/** True when an SMS gateway key is configured, so real OTP codes can be delivered. */
export const liveSmsConfigured = (): boolean => Boolean(process.env.MSG91_AUTH_KEY);

/**
 * The fixed demo OTP (123456) is accepted only outside production, or in a simulation-only
 * production deployment that opts in explicitly with ALLOW_DEMO_OTP=true.
 */
export const demoOtpAllowed = (): boolean => !isProduction() || process.env.ALLOW_DEMO_OTP === 'true';

export const DEMO_OTP_CODE = '123456';

/**
 * Chooses the OTP for a new challenge: a random code when SMS delivery is configured, the demo
 * code when demo OTP is allowed, otherwise an error (503 SMS_UNAVAILABLE) rather than a code
 * nobody can receive.
 */
export function issueOtpCode(): { code: string; demo: boolean } {
  if (liveSmsConfigured()) return { code: String(crypto.randomInt(100000, 1000000)), demo: false };
  if (demoOtpAllowed()) return { code: DEMO_OTP_CODE, demo: true };
  throw Object.assign(new Error('SMS delivery is not configured, so a one-time code cannot be sent.'), {
    statusCode: 503,
    code: 'SMS_UNAVAILABLE',
  });
}

/** Demo staff/patient accounts with published passwords: never in production unless opted in. */
export const demoAccountsAllowed = (): boolean => !isProduction() || process.env.SEED_DEMO_ACCOUNTS === 'true';

/** Legacy "sim_user_<role>" bearer tokens exist only for the automated test suite. */
export const simulationTokensAllowed = (): boolean => process.env.NODE_ENV === 'test';

/** Fails fast at startup when production is missing required security configuration. */
export function assertSecurityConfig(): void {
  if (isProduction()) getJwtSecret();
}
