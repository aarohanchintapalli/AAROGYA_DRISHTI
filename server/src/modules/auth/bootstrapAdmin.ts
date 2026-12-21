import { User } from './userModel.js';
import { hashPassword } from './tokenService.js';
import { logger } from '../../config/logger.js';

const MIN_BOOTSTRAP_PASSWORD_LENGTH = 12;

/**
 * Creates the first system administrator from BOOTSTRAP_ADMIN_USERNAME and
 * BOOTSTRAP_ADMIN_PASSWORD when that username does not exist yet. It never changes an existing
 * account, so the variables can be removed after the first start and the password changed in
 * the app. This is how a production deployment gets an administrator without demo accounts.
 */
export async function ensureBootstrapAdmin(): Promise<'created' | 'exists' | 'skipped'> {
  const username = (process.env.BOOTSTRAP_ADMIN_USERNAME || '').trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
  if (!username || !password) return 'skipped';

  if (!/^[a-z0-9._-]{3,50}$/.test(username)) {
    logger.error({ event: 'bootstrap_admin_invalid' }, 'BOOTSTRAP_ADMIN_USERNAME may use 3-50 letters, digits, dots, dashes or underscores');
    return 'skipped';
  }
  if (password.length < MIN_BOOTSTRAP_PASSWORD_LENGTH) {
    logger.error({ event: 'bootstrap_admin_invalid' }, `BOOTSTRAP_ADMIN_PASSWORD must be at least ${MIN_BOOTSTRAP_PASSWORD_LENGTH} characters`);
    return 'skipped';
  }

  if (await User.exists({ username })) return 'exists';

  await User.create({
    userId: `usr_sysadmin_${username.replace(/[^a-z0-9]/g, '_')}`,
    username,
    role: 'system_admin',
    fullName: 'System Administrator',
    passwordHash: await hashPassword(password),
    status: 'active',
    simulation: true,
  });
  logger.info({ event: 'bootstrap_admin_created', username }, 'Bootstrap system administrator created');
  return 'created';
}
