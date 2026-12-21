/**
 * First-boot setup: the initial admin, and the default resources a new install has.
 *
 * A fresh install is never claimable by whoever opens it first. With
 * VIGIL_INIT_ADMIN_USERNAME and VIGIL_INIT_ADMIN_PASSWORD set, that account is made, as before. Without them, Core makes
 * `admin` with a strong random password, writes it to `<data>/initial-admin-password` (0600, Core's user's alone) and
 * says in its log where it is (never the password). The first sign-in with it chooses a new password before any
 * session is given (auth-routes.ts `/auth/initial-password`); the file is deleted once that is done. An install that
 * already has people is never touched.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { core, writePrivateFile } from './core.ts';
import { createUserWithPassword, getUserByName, storedData, updateStored, userCount } from './users.ts';
import { log } from './log.ts';

const INITIAL_ADMIN = 'admin';
const initialPasswordFile = () => join(core.config.data_dir, 'initial-admin-password');

/** The first admin made by Core and not yet given a password of its own: who, and where its password is. */
export function initialAdmin(): { username: string; file: string } | undefined {
  const u = getUserByName(INITIAL_ADMIN);
  if (!u || !storedData(u.id).must_change_password) return undefined;
  return { username: u.username, file: initialPasswordFile() };
}

/** A person chose their own password: Core's one for them is forgotten (the file deleted). */
export function passwordChosen(user_id: string) {
  const d = storedData(user_id);
  if (!d.must_change_password) return;
  updateStored(user_id, (x) => delete x.must_change_password);
  try {
    rmSync(initialPasswordFile(), { force: true });
  } catch (e) {
    log.error(`${initialPasswordFile()} was not deleted: ${(e as Error).message}. Delete it by hand.`);
  }
}

export async function bootstrap() {
  const c = core.config;
  if (c.init_admin_username && c.init_admin_password) {
    // the initial admin is made on a fresh install only. With people already here it would be one more
    // account (disabled and not an admin), so it is skipped and said so.
    if (getUserByName(c.init_admin_username)) return;
    if (userCount() > 0) {
      log.info(`VIGIL_INIT_ADMIN_USERNAME is set, but this Core already has users: ${c.init_admin_username} was not created`);
      return;
    }
    await createUserWithPassword({ username: c.init_admin_username, password: c.init_admin_password });
    log.info(`Created the initial admin ${c.init_admin_username}`);
    return;
  }
  const file = initialPasswordFile();
  if (userCount() > 0) {
    if (initialAdmin() && existsSync(file))
      log.info(
        `The admin account ${INITIAL_ADMIN} still has the password Core made: it is in ${file}. Sign in with it and choose your own.`,
      );
    return;
  }
  // 24 random bytes: 32 characters, nothing to guess
  const password = randomBytes(24).toString('base64url');
  writePrivateFile(file, `${password}\n`);
  const u = await createUserWithPassword({ username: INITIAL_ADMIN, password });
  updateStored(u.id, (d) => (d.must_change_password = true));
  log.info(
    `Created the admin account ${INITIAL_ADMIN}. Its password is in ${file} (readable by Core's user only). Sign in with it and choose your own; the file is deleted then.`,
  );
}
