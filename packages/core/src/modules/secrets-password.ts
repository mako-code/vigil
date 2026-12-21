/**
 * The secrets password's calls (secrets-lock.ts holds its state and the reveal grants).
 *
 *   GetSecretsStatus                     whether one is set, and whether this session may see secrets now
 *   SetSecretsPassword {password}        the first one; answers the recovery key, once
 *   ChangeSecretsPassword {old_password, password}
 *   ResetSecretsPasswordWithRecoveryKey {recovery_key, password}   answers a new recovery key (the old one is spent)
 *   RotateSecretsRecoveryKey {password}  a new recovery key (the old one stops working)
 *   UnlockSecrets {password}             a reveal grant for this session, GRANT_MS long
 *   LockSecrets                          this session's grant ends now
 *
 * Every attempt is recorded in Activity (never the password or the key). Wrong ones are slowed down as wrong sign-in
 * passwords are (five, then a wait that doubles up to 15 minutes; by account and by address), and FAIL_ALERT of them
 * within FAIL_WINDOW raise a SecretsPasswordFailures alert.
 */
import type { AuditAction, ResourceTarget, User } from '@vigil/shared';
import { audit } from '../audit.ts';
import { read, write, type ApiContext } from '../api.ts';
import { secretAttempts } from '../auth-routes.ts';
import { core } from '../core.ts';
import { holdsRevealSomewhere, requireAdmin } from '../permissions.ts';
import {
  GRANT_MS,
  grant,
  grantFor,
  hashRecoveryKey,
  newRecoveryKey,
  recoveryKeyMatches,
  revokeAllGrants,
  revokeGrant,
  SECRETS_KV,
  secretsPasswordRow,
  revealUnlocked,
  seesSecrets,
  type SecretsPasswordRow,
} from '../secrets-lock.ts';
import { UpdateLog } from '../updates.ts';
import { securityPolicy } from '../policy.ts';
import { checkNewPassword, hashPassword, HttpError, verifyPassword } from '../users.ts';
import { raiseAlert } from './alerts.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const FAIL_ALERT = 5;
const FAIL_WINDOW = 15 * 60_000;
const failures: number[] = [];

/** A run for one attempt: what was done, never what was typed. */
function record(operation: string, user: User, said: string, ok: boolean) {
  const u = new UpdateLog(operation, SYS, user);
  const now = Date.now();
  u.push({ stage: operation, command: '', stdout: ok ? said : '', stderr: ok ? '' : said, success: ok, start_ts: now, end_ts: now });
  u.finish(ok);
  // the audit log's record of the same attempt: what was tried and how it ended, never what was typed
  const action = ok ? DONE[operation] : operation === 'UnlockSecrets' ? 'secrets.unlock_failed' : 'secrets.password.failed';
  if (action)
    audit({
      action,
      outcome: ok ? 'success' : 'failure',
      actor: user,
      details: { operation, ...(operation === 'UnlockSecrets' && ok ? { seconds: GRANT_MS / 1000 } : {}) },
      run_id: u.id,
      ...(ok ? {} : { reason: 'err.secretsPassword.notThe' }),
    });
}
const DONE: Record<string, AuditAction> = {
  SetSecretsPassword: 'secrets.password.set',
  ChangeSecretsPassword: 'secrets.password.changed',
  ResetSecretsPasswordWithRecoveryKey: 'secrets.password.reset',
  RotateSecretsRecoveryKey: 'secrets.recovery_key.rotated',
  UnlockSecrets: 'secrets.unlocked',
  LockSecrets: 'secrets.locked',
};

const limitKeys = (ctx: ApiContext) => [`secrets-password:${ctx.user.id}`, `secrets-password-ip:${ctx.ip ?? ''}`];
function throttle(ctx: ApiContext) {
  for (const k of limitKeys(ctx)) secretAttempts.throttle(k);
}
/** A wrong password or key: counted, recorded, and past the threshold an alert; then refused. */
function refuse(operation: string, ctx: ApiContext, what: string): never {
  for (const k of limitKeys(ctx)) secretAttempts.failed(k);
  record(operation, ctx.user, `${ctx.user.username} gave a wrong ${what}${ctx.ip ? ` from ${ctx.ip}` : ''}`, false);
  const now = Date.now();
  failures.push(now);
  while (failures.length && failures[0] < now - FAIL_WINDOW) failures.shift();
  if (failures.length >= FAIL_ALERT) {
    raiseAlert(SYS, 'SecretsPasswordFailures', 'Warning', { attempts: failures.length, user: ctx.user.username, ip: ctx.ip ?? '', what });
    failures.length = 0;
  }
  throw new HttpError(403, { code: 'err.secretsPassword.notThe', params: { what: what === 'recovery key' ? 'recovery' : 'password' } });
}
function passed(ctx: ApiContext) {
  for (const k of limitKeys(ctx)) secretAttempts.passed(k);
}

function mustBeSet(): SecretsPasswordRow {
  const row = secretsPasswordRow();
  if (!row?.hash) throw new HttpError(400, { code: 'err.secretsPassword.noSecretsPasswordIsSetYet' });
  return row;
}
const save = (row: SecretsPasswordRow) => core.db.kvSet(SECRETS_KV, row);
/**
 * The secrets password, checked off Core's thread (users.ts). The wait is asked before the check and again after it:
 * tries sent together all pass the first, and each would otherwise be a guess the count never held back. Answers the
 * row as it stands after the check (another admin may have changed it meanwhile; a change then is refused as stale).
 */
async function checkPassword(operation: string, ctx: ApiContext, given: unknown): Promise<SecretsPasswordRow> {
  const row = mustBeSet();
  throttle(ctx);
  const right = await verifyPassword(String(given ?? ''), row.hash);
  throttle(ctx);
  if (!right) refuse(operation, ctx, 'secrets password');
  const now = mustBeSet();
  if (now.hash !== row.hash) throw new HttpError(409, { code: 'err.secretsPassword.changedMeanwhile' });
  passed(ctx);
  return now;
}

export function registerSecretsPassword() {
  read('GetSecretsStatus', (_p, ctx) => {
    const row = secretsPasswordRow();
    const admin = !!(ctx.user.admin || ctx.user.super_admin);
    // whoever holds Reveal on a secret may unlock too (to read that secret; never what only admins see)
    const may = admin || holdsRevealSomewhere(ctx.user);
    const exp = may && row?.hash ? grantFor(ctx.credential, ctx.user.id) : undefined;
    return {
      password_set: !!row?.hash,
      min_length: securityPolicy().password.min_length,
      grant_seconds: GRANT_MS / 1000,
      /** whether this session is shown secrets as typed now */
      sees_secrets: seesSecrets(ctx.user),
      /** whether this session may read the secrets it holds Reveal on now (RevealSecret) */
      may_unlock: may,
      can_reveal: may && revealUnlocked(ctx.user),
      unlocked: !!exp,
      ...(exp ? { expires_at: exp } : {}),
      ...(admin && row?.hash
        ? { set_at: row.set_at, changed_at: row.changed_at ?? row.set_at, recovery_key_made_at: row.recovery_at }
        : {}),
    };
  });

  write('SetSecretsPassword', async (p: { password?: string }, ctx) => {
    requireAdmin(ctx.user);
    if (secretsPasswordRow()?.hash) throw new HttpError(409, { code: 'err.secretsPassword.aSecretsPasswordIsSetAlready' });
    checkNewPassword(p.password);
    const hash = await hashPassword(p.password);
    // hashed off Core's thread: another admin may have set one meanwhile
    if (secretsPasswordRow()?.hash) throw new HttpError(409, { code: 'err.secretsPassword.aSecretsPasswordIsSetAlready' });
    const recovery_key = newRecoveryKey();
    const now = Date.now();
    save({
      hash,
      set_at: now,
      set_by: ctx.user.id,
      recovery_hash: hashRecoveryKey(recovery_key),
      recovery_at: now,
    });
    record('SetSecretsPassword', ctx.user, `${ctx.user.username} set the secrets password and made a recovery key`, true);
    return { ok: true, recovery_key };
  });

  write('ChangeSecretsPassword', async (p: { old_password?: string; password?: string }, ctx) => {
    requireAdmin(ctx.user);
    const row = await checkPassword('ChangeSecretsPassword', ctx, p.old_password);
    checkNewPassword(p.password);
    const hash = await hashPassword(p.password);
    if (mustBeSet().hash !== row.hash) throw new HttpError(409, { code: 'err.secretsPassword.changedMeanwhile' });
    save({ ...row, hash, changed_at: Date.now(), changed_by: ctx.user.id });
    revokeAllGrants();
    record('ChangeSecretsPassword', ctx.user, `${ctx.user.username} changed the secrets password; every reveal grant ended`, true);
    return { ok: true };
  });

  write('ResetSecretsPasswordWithRecoveryKey', async (p: { recovery_key?: string; password?: string }, ctx) => {
    requireAdmin(ctx.user);
    const row = mustBeSet();
    throttle(ctx);
    if (!recoveryKeyMatches(String(p.recovery_key ?? ''), row)) refuse('ResetSecretsPasswordWithRecoveryKey', ctx, 'recovery key');
    passed(ctx);
    checkNewPassword(p.password);
    const hash = await hashPassword(p.password);
    // hashed off Core's thread: the recovery key is spent once (a second request with it finds another key's hash here)
    const still = mustBeSet();
    if (still.recovery_hash !== row.recovery_hash || still.hash !== row.hash)
      throw new HttpError(409, { code: 'err.secretsPassword.changedMeanwhile' });
    const recovery_key = newRecoveryKey();
    const now = Date.now();
    save({
      ...row,
      hash,
      changed_at: now,
      changed_by: ctx.user.id,
      recovery_hash: hashRecoveryKey(recovery_key),
      recovery_at: now,
    });
    revokeAllGrants();
    record(
      'ResetSecretsPasswordWithRecoveryKey',
      ctx.user,
      `${ctx.user.username} reset the secrets password with the recovery key; it is spent and a new one was made; every reveal grant ended`,
      true,
    );
    return { ok: true, recovery_key };
  });

  write('RotateSecretsRecoveryKey', async (p: { password?: string }, ctx) => {
    requireAdmin(ctx.user);
    const row = await checkPassword('RotateSecretsRecoveryKey', ctx, p.password);
    const recovery_key = newRecoveryKey();
    save({ ...row, recovery_hash: hashRecoveryKey(recovery_key), recovery_at: Date.now() });
    record('RotateSecretsRecoveryKey', ctx.user, `${ctx.user.username} made a new recovery key; the old one no longer works`, true);
    return { ok: true, recovery_key };
  });

  write('UnlockSecrets', async (p: { password?: string }, ctx) => {
    if (!holdsRevealSomewhere(ctx.user)) requireAdmin(ctx.user);
    mustBeSet();
    if (!ctx.credential) throw new HttpError(400, { code: 'err.secretsPassword.onlyASignedInSessionOr' });
    await checkPassword('UnlockSecrets', ctx, p.password);
    const expires_at = grant(ctx.credential, ctx.user.id);
    record(
      'UnlockSecrets',
      ctx.user,
      `${ctx.user.username} unlocked secrets for ${GRANT_MS / 60_000} minutes${ctx.ip ? ` from ${ctx.ip}` : ''}`,
      true,
    );
    return { ok: true, expires_at, seconds: GRANT_MS / 1000 };
  });

  write('LockSecrets', (_p, ctx) => {
    if (!holdsRevealSomewhere(ctx.user)) requireAdmin(ctx.user);
    const had = !!grantFor(ctx.credential, ctx.user.id);
    revokeGrant(ctx.credential);
    if (had) record('LockSecrets', ctx.user, `${ctx.user.username} locked secrets again`, true);
    return { ok: true };
  });
}
