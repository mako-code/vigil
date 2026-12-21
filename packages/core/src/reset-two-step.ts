/**
 * A way back in for someone locked out of their second step, run on Core's host against its data dir (Core stopped or
 * running):
 *
 *   node packages/core/src/main.ts reset-two-step <username> [--data-dir <dir>]
 *
 * It removes everything that account has for two-step sign-in (its authenticator app, its passkeys, its security keys
 * and its recovery codes), ends every session of that person, lifts a wait that wrong codes put on the account, and is
 * recorded in Activity and in the audit log (`auth.two_step.reset`, on Core's host: who ran it is not known to Vigil,
 * only the host's user). The password is left as it is: `reset-password` is the command for that.
 *
 * It is for the admin who lost their key or phone, has no recovery code left, and has no other admin to press "Reset
 * two-step sign-in" for them: with the security policy able to ask for a key at sign-in, that is one lost key away.
 * Afterwards the person signs in with their first step alone. Where the policy asks them for two-step sign-in and
 * their time to set it up is over, that sign-in opens the one screen that sets a second step up, as it does after an
 * admin's reset.
 *
 * Like reset-password there is no network path to it: it opens the database file itself, so only someone who already
 * controls the host can run it (host-command.ts). It prints no secret: there is none to print.
 */
import { userInfo } from 'node:os';
import type { ResourceTarget } from '@vigil/shared';
import { core, initCore } from './core.ts';
import { ownDataDir } from './host-command.ts';
import { recordWrite } from './updates.ts';
import { unlockAccount } from './lockout.ts';
import { getUser, getUserByName, getUserRow, revokeSessionsOf, storedData, SYSTEM_USER, twoStepStatusOf, updateStored } from './users.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const USAGE = 'Usage: node packages/core/src/main.ts reset-two-step <username> [--data-dir <dir>]';

/** "1 passkey", "2 passkeys" */
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "a", "a and b", "a, b and c" */
const listed = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** Runs the command; the exit code. Errors go to stderr, what was done to stdout. Nothing it prints is a secret. */
export async function resetTwoStepCommand(argv: string[]): Promise<number> {
  const fail = (msg: string) => {
    console.error(msg);
    return 1;
  };
  const words: string[] = [];
  let dataDir = process.env.VIGIL_DATA_DIR ?? './data';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--data-dir') dataDir = argv[++i] ?? '';
    else if (a.startsWith('--data-dir=')) dataDir = a.slice(11);
    else if (a.startsWith('-')) return fail(`Unknown option ${a}\n${USAGE}`);
    else words.push(a);
  }
  const username = words[0];
  if (!username || words.length > 1 || !dataDir) return fail(USAGE);
  const data = ownDataDir(dataDir);
  if (data.refusal) return fail(data.refusal);

  let said: string;
  try {
    initCore({ data_dir: data.dir });
    const user = getUserByName(username);
    if (!user) return fail(`No user ${username} in ${data.dir}`);
    if (user.service_user) return fail(`${username} is a service user: it signs in with API keys only and has no two-step sign-in`);
    const d = storedData(user.id);
    const row = getUserRow(user.id);
    // what the account holds, counted before it goes: names and numbers only, for the words below and the record
    const app = !!(d.totp_enabled || row?.totp_secret);
    const keys = d.webauthn ?? [];
    const passkeys = keys.filter((w) => w.kind !== 'security_key').length;
    const securityKeys = keys.length - passkeys;
    const codes = d.recovery_codes?.length ?? 0;
    const pending = !!core.db.kvGet(`totp_pending:${user.id}`);
    if (!app && !keys.length && !codes && !pending) {
      console.log(`${username} has no two-step sign-in: no authenticator app, no passkey, no security key. Nothing was changed.`);
      return 0;
    }
    const now = Date.now();
    core.db.tx(() => {
      core.db.run('UPDATE users SET totp_secret = NULL, updated_at = ? WHERE id = ?', now, user.id);
      updateStored(user.id, (s) => {
        s.totp_enabled = false;
        s.recovery_codes = [];
        s.webauthn = [];
      });
      // an authenticator set up halfway, and the last code's step, go with the app
      core.db.run('DELETE FROM kv WHERE key IN (?, ?)', `totp_pending:${user.id}`, `totp_step:${user.id}`);
      // wrong codes and touches counted against the account are forgotten: it does not wait
      unlockAccount(user.id);
    });
    // every session of theirs ends, in a running Core too (it reads the session's row on each request)
    revokeSessionsOf(user.id, { reason: 'credentials_changed' });
    const removed = listed(
      [
        app ? 'the authenticator app' : '',
        passkeys ? count(passkeys, 'passkey', 'passkeys') : '',
        securityKeys ? count(securityKeys, 'security key', 'security keys') : '',
        codes ? count(codes, 'recovery code', 'recovery codes') : '',
      ].filter(Boolean),
    );
    recordWrite(
      'ResetTwoStepFromShell',
      SYS,
      SYSTEM_USER,
      `Reset the two-step sign-in of ${user.username} on Core's host (as ${userInfo().username}): removed ${removed || 'an authenticator app that was being set up'}; their sessions ended`,
      {},
      {
        target: { type: 'User', id: user.id, name: user.username },
        // on Core's host: Vigil does not know who (the actor is the system); how many credentials went, never which
        details: { reason: 'shell', count: (app ? 1 : 0) + keys.length },
      },
    );
    // what their next sign-in is, by the rule the sign-in follows (users.ts `twoStepStatusOf`, read after the reset)
    const after = twoStepStatusOf(getUser(user.id)!);
    const hasPassword = !!row?.password_hash;
    const otherWayIn = !!d.linked_logins?.Ldap || Object.keys(d.linked_logins ?? {}).some((k) => k !== 'Local');
    const next = hasPassword
      ? 'They sign in with their password alone.'
      : otherWayIn
        ? 'They sign in through their directory or sign-in provider, with nothing asked after it.'
        : `They have no password${passkeys ? ' and the passkey they signed in with is gone' : ''}: give them one with reset-password ${username}.`;
    const policy = after.missing
      ? after.deadline <= now
        ? ' The security policy asks them for two-step sign-in: their next sign-in opens the screen that sets it up, and nothing else until it is done.'
        : ` The security policy asks them for two-step sign-in: they have until ${new Date(after.deadline).toISOString()} to set it up.`
      : '';
    said = `Two-step sign-in of ${username} is reset: ${removed || 'an authenticator app that was being set up'} removed. Their sessions have ended; their password and API keys are unchanged.\n${next}${policy}`;
  } catch (e) {
    return fail(`Two-step sign-in was not reset: ${(e as Error).message}`);
  }
  console.log(said);
  return 0;
}
