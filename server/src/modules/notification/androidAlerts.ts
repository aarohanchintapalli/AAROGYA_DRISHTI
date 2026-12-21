import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../../config/security.js';
import { hasCapability } from '../auth/authorizationEngine.js';
import { DeviceSession } from '../auth/deviceSessionModel.js';
import { User, type UserRole } from '../auth/userModel.js';

const audience = 'aarogya-drishti:notifications:android-count';
const tokenType = 'android-alerts';
const lifetime = 24 * 60 * 60;

// Keep this credential separate from all tokens accepted by general auth.
const signingKey = () => createHmac('sha256', getJwtSecret()).update(audience).digest();

async function activeOwner(sessionId: string, expectedUserId?: string): Promise<string | null> {
  const session = await DeviceSession.findOne({
    sessionId, status: 'active', expiresAt: { $gt: new Date() },
    ...(expectedUserId ? { userId: expectedUserId } : {}),
  }).select('userId').lean<{ userId: string }>();
  if (!session) return null;

  const user = await User.findOne({
    userId: session.userId, status: 'active', isActive: { $ne: false },
  }).select('role').lean<{ role: UserRole }>();
  if (!user || !await hasCapability({ id: session.userId, role: user.role }, 'notification:read_own')) return null;
  return session.userId;
}

export async function issueAndroidAlertToken(userId: string, deviceSessionId?: string): Promise<string | undefined> {
  if (!deviceSessionId || !userId || !await activeOwner(deviceSessionId, userId)) return undefined;
  return jwt.sign({ type: tokenType, deviceSessionId }, signingKey(), {
    algorithm: 'HS256', audience, expiresIn: lifetime,
  });
}

export async function androidAlertOwner(authorization?: string): Promise<string | null> {
  if (!authorization?.startsWith('Bearer ')) return null;
  let claims: string | jwt.JwtPayload;
  try {
    claims = jwt.verify(authorization.slice(7), signingKey(), {
      algorithms: ['HS256'], audience, maxAge: lifetime,
    });
  } catch {
    return null;
  }
  if (typeof claims === 'string' || claims.type !== tokenType || claims.aud !== audience
    || typeof claims.exp !== 'number' || typeof claims.deviceSessionId !== 'string' || !claims.deviceSessionId) return null;
  return activeOwner(claims.deviceSessionId);
}
