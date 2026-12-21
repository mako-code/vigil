// Signing in to a Core as its first admin, fresh or not (shared by the e2e seeds and checks).
//
// A fresh Core is never claimable by a sign-up (packages/core/src/bootstrap.ts). It has its admin in one of two ways:
//   - Core started with VIGIL_INIT_ADMIN_USERNAME and VIGIL_INIT_ADMIN_PASSWORD: that account; signIn() just logs in.
//   - otherwise `admin` with a password Core made, in <data dir>/initial-admin-password. signIn() reads that file
//     (VIGIL_INITIAL_PASSWORD_FILE, else VIGIL_DATA_DIR/initial-admin-password, else dataDir) and chooses the password
//     you asked for, as a person's first sign-in does (/auth/initial-password); Core deletes the file then.
// An older Core whose first sign-up is the admin still works: signIn() signs up when nothing else let it in.
//
//   import { signIn } from './first-admin.mjs';
//   const { cookie } = await signIn('http://localhost:9370', 'admin', 'vigil-admin-pw', { dataDir: '/tmp/vigil-dev' });
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const post = (base, path, body) =>
  fetch(`${base}/auth/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify(body),
  });

const cookieOf = (r) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

/** where a Core's made-up first password is, when it is anywhere this process can tell */
export function initialPasswordFile(dataDir) {
  if (process.env.VIGIL_INITIAL_PASSWORD_FILE) return process.env.VIGIL_INITIAL_PASSWORD_FILE;
  const dir = dataDir ?? process.env.VIGIL_DATA_DIR;
  return dir ? join(dir, 'initial-admin-password') : undefined;
}

/** sign in as `username`/`password`, claiming a fresh Core's admin with it when that is the account. Returns the
 * session's cookie header and the answer's JSON. */
export async function signIn(base, username, password, { dataDir } = {}) {
  let r = await post(base, 'login', { username, password });
  if (r.ok) {
    const j = await r.json();
    if (!j.change_password) return { cookie: cookieOf(r), body: j };
    // the password given is the one Core made: a person keeps it only until they choose theirs
    throw new Error(`${username}'s password is still the one Core made: give signIn() the password to choose instead`);
  }
  const file = initialPasswordFile(dataDir);
  if (r.status === 401 && file && existsSync(file)) {
    const made = readFileSync(file, 'utf8').trim();
    const first = await post(base, 'login', { username, password: made });
    const j = first.ok ? await first.json() : null;
    if (j?.change_password) {
      r = await post(base, 'initial-password', { ticket: j.ticket, password });
      if (!r.ok) throw new Error(`choosing ${username}'s first password failed: ${r.status} ${await r.text()}`);
      return { cookie: cookieOf(r), body: await r.json() };
    }
  }
  // an older Core: the first sign-up is the admin
  r = await post(base, 'signup', { username, password });
  if (r.ok) {
    const c = cookieOf(r);
    if (c) return { cookie: c, body: await r.json() };
    r = await post(base, 'login', { username, password });
    if (r.ok) return { cookie: cookieOf(r), body: await r.json() };
  }
  throw new Error(
    `sign in as ${username} failed: ${r.status} ${await r.text()}. On a fresh Core set VIGIL_INIT_ADMIN_USERNAME/VIGIL_INIT_ADMIN_PASSWORD ` +
      `when starting it, or VIGIL_DATA_DIR (or VIGIL_INITIAL_PASSWORD_FILE) here so the initial-admin-password file can be read`,
  );
}
