/**
 * A way back in for someone locked out, run on Core's host against its data dir (Core stopped or running):
 *
 *   node packages/core/src/main.ts reset-password <username> [--admin] [--stdin] [--revoke-keys] [--clear-admin-networks] [--data-dir <dir>]
 *
 * It sets a new password (a random one, printed once; or the one given on stdin with --stdin), ends every session of
 * that person, with --admin also makes them an admin and enables them, and is recorded in Activity. Their API keys keep
 * working unless --revoke-keys deletes them too (without it, it says how many are left). There is no network
 * path to it: it opens the database file itself, so it takes the file access Core has. It runs only as the user that
 * owns the database (the one Core runs as), so nothing it writes beside it (its WAL) ends up owned by someone else
 * (host-command.ts).
 *
 * It leaves two-step sign-in in place: someone who also lost their second step (a key, a phone) and has no recovery
 * code runs `reset-two-step <username>` (reset-two-step.ts), the same kind of command.
 *
 * It also lifts a lockout on the account (wrong tries counted against it are forgotten), and with
 * --clear-admin-networks empties the security policy's admin networks: the way back when the address admins come
 * from changed (a new proxy, a new office range) and nobody is inside the ranges any more.
 */
import { randomBytes } from 'node:crypto';
import { userInfo } from 'node:os';
import type { ResourceTarget } from '@vigil/shared';
import { core, initCore } from './core.ts';
import { ownDataDir } from './host-command.ts';
import { recordWrite } from './updates.ts';
import { passwordChosen } from './bootstrap.ts';
import { clearPolicyNetworks, securityPolicy } from './policy.ts';
import { unlockAccount } from './lockout.ts';
import { audit } from './audit.ts';
import { checkNewPassword, getUserByName, hashPassword, revokeSessionsOf, SYSTEM_USER, updateStored } from './users.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const USAGE =
  'Usage: node packages/core/src/main.ts reset-password <username> [--admin] [--stdin] [--revoke-keys] [--clear-admin-networks] [--data-dir <dir>]';

async function readStdin(): Promise<string> {
  let s = '';
  for await (const chunk of process.stdin) {
    s += chunk;
    if (s.length > 4096) throw new Error('The password on stdin is longer than 4096 characters');
  }
  // one line: the new line a shell or a pipe adds is not part of it
  return s.replace(/\r?\n$/, '');
}

/** Runs the command; the exit code. Errors go to stderr, the new password (once) to stdout. */
export async function resetPasswordCommand(argv: string[]): Promise<number> {
  const fail = (msg: string) => {
    console.error(msg);
    return 1;
  };
  const flags = new Set<string>();
  const words: string[] = [];
  let dataDir = process.env.VIGIL_DATA_DIR ?? './data';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-dir') dataDir = argv[++i] ?? '';
    else if (a.startsWith('--data-dir=')) dataDir = a.slice(11);
    else if (a === '--admin' || a === '--stdin' || a === '--revoke-keys' || a === '--clear-admin-networks') flags.add(a);
    else if (a.startsWith('-')) return fail(`Unknown option ${a}\n${USAGE}`);
    else words.push(a);
  }
  const username = words[0];
  if (!username || words.length > 1 || !dataDir) return fail(USAGE);

  // the data dir as Core's user sees it: there, holding a database, readable and writable, and owned by this user
  const data = ownDataDir(dataDir);
  if (data.refusal) return fail(data.refusal);
  const dir = data.dir;

  let password: string;
  let keys = 0;
  try {
    initCore({ data_dir: dir });
    const user = getUserByName(username);
    if (!user) return fail(`No user ${username} in ${dir}`);
    if (user.service_user) return fail(`${username} is a service user: it signs in with API keys only`);
    if (user.linked_logins?.Ldap) return fail(`${username} signs in with the directory: reset their password there`);
    if (flags.has('--stdin')) {
      password = await readStdin();
      checkNewPassword(password, { username });
    } else {
      // 24 characters or the minimum, whichever is longer (6 bits a character)
      password = randomBytes(Math.ceil(Math.max(24, securityPolicy().password.min_length) * 0.75)).toString('base64url');
    }
    const now = Date.now();
    keys = core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ?', user.id)?.n ?? 0;
    const hash = await hashPassword(password);
    core.db.tx(() => {
      core.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, now, user.id);
      // someone locked out may also have lost a key; --revoke-keys takes every one of theirs away
      if (flags.has('--revoke-keys')) core.db.run('DELETE FROM api_keys WHERE user_id = ?', user.id);
      updateStored(user.id, (d) => {
        d.linked_logins.Local = { id: user.username, linked_at: now };
        if (flags.has('--admin')) {
          d.admin = true;
          d.enabled = true;
          delete d.deactivated_at;
          delete d.deactivated_by;
          delete d.deactivated_reason;
        }
      });
      // wrong tries counted against the account are forgotten: it does not wait
      unlockAccount(user.id);
    });
    if (flags.has('--clear-admin-networks') && clearPolicyNetworks()) {
      audit({
        action: 'policy.changed',
        details: { operation: 'ResetPasswordFromShell', changes: ["networks.admin_cidrs: cleared on Core's host"] },
      });
      console.error("The security policy's admin networks are empty now: admins may sign in from any address.");
    }
    // every session of theirs ends, in a running Core too (it reads the session's row on each request)
    revokeSessionsOf(user.id, { reason: 'credentials_changed' });
    // a password Core made for the first admin is replaced: its file goes, and the next sign-in is a plain one
    passwordChosen(user.id);
    const made = flags.has('--admin') && !(user.admin && user.enabled) ? ', made an admin and enabled' : '';
    const revoked = flags.has('--revoke-keys') ? `; ${keys === 1 ? '1 API key' : `${keys} API keys`} deleted` : '';
    recordWrite(
      'ResetPasswordFromShell',
      SYS,
      SYSTEM_USER,
      `Reset the password of ${user.username} on Core's host (as ${userInfo().username})${made}; their sessions ended${revoked}`,
      {},
      { target: { type: 'User', id: user.id, name: user.username }, details: { reason: 'shell' } },
    );
  } catch (e) {
    return fail(`The password was not reset: ${(e as Error).message}`);
  }
  const keyLine = flags.has('--revoke-keys')
    ? `${keys === 1 ? 'Their 1 API key was' : `Their ${keys} API keys were`} deleted.`
    : keys
      ? `${keys === 1 ? 'Their 1 API key still works' : `Their ${keys} API keys still work`}: run this again with --revoke-keys to delete ${keys === 1 ? 'it' : 'them'}, or delete them in Your account › API keys.`
      : 'They have no API keys.';
  if (flags.has('--stdin')) console.log(`The password of ${username} is set. Their sessions have ended. ${keyLine}`);
  else
    console.log(
      `New password for ${username} (shown once, write it down):\n\n  ${password}\n\nTheir sessions have ended. ${keyLine} Change the password after signing in (Your account › Sign-in).`,
    );
  return 0;
}
