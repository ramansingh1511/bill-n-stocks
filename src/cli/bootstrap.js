import { usersRepo } from '../repositories/users.js';
import { checkName, checkPassword, checkUsername, normalizeUsername } from '../../shared/validate.js';

/**
 * The first platform admin. While no account exists at all, ADMIN_USERNAME, ADMIN_NAME and ADMIN_PASSWORD (set in the
 * host's settings) create one, who must choose a new password at first login. Once any account exists these are
 * ignored; remove ADMIN_PASSWORD from the host afterwards.
 */
export async function bootstrapAdmin({ db, auth, env, log }) {
  const users = usersRepo(db);
  if (!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD) return false;
  if (await users.countAll() > 0) {
    log.info('ADMIN_PASSWORD is set but accounts already exist, so it was ignored. You can remove it from the settings.');
    return false;
  }
  const username = normalizeUsername(env.ADMIN_USERNAME);
  const name = env.ADMIN_NAME || 'Administrator';
  const problem = checkUsername(username) || checkName(name) || checkPassword(env.ADMIN_PASSWORD, { username, name });
  if (problem) throw new Error(`The first admin could not be made: ${problem}`);
  await users.create({ username, name, role: 'platform_admin', passwordHash: await auth.hashPassword(env.ADMIN_PASSWORD), mustChangePassword: true, now: Date.now() });
  log.info(`Made the first admin account "${username}". It must choose a new password at first login.`);
  return true;
}
