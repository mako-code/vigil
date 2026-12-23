/**
 * A new vault key.
 *
 *   GetVaultKeyStatus   the key's id, where it comes from, the ids kept from before (admins; no key itself)
 *   RotateVaultKey      a new keys/vault.key and every sealed value sealed again with it, in one transaction
 *
 * RotateVaultKey is an admin's, and once a secrets password is set, an admin's whose session unlocked secrets (the
 * same grant that shows them). It is recorded in Activity that names the keys by id and counts what it sealed again; no
 * secret is in it. After the transaction the database is written again whole and its WAL emptied (VACUUM with
 * secure_delete on, then a checkpoint), so no value sealed under the old key stays in either file.
 *
 * The old key is kept in keys/old/<id>.key (and keys/vault.key.old until the next start succeeds): backups made
 * before the rotation hold values sealed with it, and opening one of them restored needs it. Delete
 * keys/old/<id>.key once no backup from before is kept.
 */
import type { ResourceTarget } from '@vigil/shared';
import { read, write } from '../api.ts';
import { resealApprovals } from '../approvals.ts';
import { resealAtRest } from '../at-rest.ts';
import { forgetSecretKeys, resealSecretKeys } from '../secret-store.ts';
import { core } from '../core.ts';
import { requireAdmin } from '../permissions.ts';
import { resealStoredTokens } from '../secrets.ts';
import { secretsPasswordSet, seesSecrets } from '../secrets-lock.ts';
import { UpdateLog } from '../updates.ts';
import { HttpError } from '../users.ts';
import { resealBlob, rotateVaultKeyFiles, vaultKeyInfo } from '../vault.ts';
import { resealGithubApp } from './github-app.ts';
import { resealCiReceiveKeys } from '../ci-trust.ts';
import { audit } from '../audit.ts';
import { resealAuditSinks } from '../audit-forward.ts';
import { resealVolumeBackups } from './volumes.ts';
import { resealSignInProviders } from '../sign-in.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const ROTATED_KV = 'vault_key_rotated';

export function registerVaultRotate() {
  read('GetVaultKeyStatus', (_p, ctx) => {
    requireAdmin(ctx.user);
    const k = vaultKeyInfo();
    const last = core.db.kvGet<{ at: number; by: string; from: string; to: string }>(ROTATED_KV);
    return { key_id: k.id, from_env: k.from_env, old_key_ids: k.old_ids, ...(last ? { rotated_at: last.at, rotated_by: last.by } : {}) };
  });

  write('RotateVaultKey', (_p, ctx) => {
    requireAdmin(ctx.user);
    if (secretsPasswordSet() && !seesSecrets(ctx.user))
      throw new HttpError(403, { code: 'err.vaultRotate.unlockSecretsWithTheSecretsPassword' });
    const u = new UpdateLog('RotateVaultKey', SYS, ctx.user);
    const step = (stage: string, stdout: string, ok = true) => {
      const now = Date.now();
      u.push({ stage, command: '', stdout: ok ? stdout : '', stderr: ok ? '' : stdout, success: ok, start_ts: now, end_ts: now });
    };
    let files: { old_id: string; new_id: string };
    try {
      files = rotateVaultKeyFiles();
    } catch (e) {
      step('New key', (e as Error).message, false);
      audit({
        action: 'vault.rotated',
        outcome: 'failure',
        actor: ctx.user,
        details: { operation: 'RotateVaultKey' },
        run_id: u.finish(false).id,
      });
      throw e;
    }
    step(
      'New key',
      `Made the vault key ${files.new_id} in keys/vault.key. The key before, ${files.old_id}, is kept in keys/old/${files.old_id}.key and keys/vault.key.old.`,
    );
    let resealed = 0;
    let dataKeys = 0;
    const unopened: string[] = [];
    const re = (stored: string, purpose: string) => {
      const next = resealBlob(stored, purpose);
      if (next === undefined) {
        unopened.push(purpose);
        return stored;
      }
      if (next !== stored) resealed++;
      return next;
    };
    try {
      core.db.tx(() => {
        resealAtRest(re);
        resealStoredTokens(re);
        resealGithubApp(re);
        resealCiReceiveKeys(re);
        resealVolumeBackups(re);
        resealAuditSinks(re);
        resealSignInProviders(re);
        resealApprovals(re);
        // the secret manager's values are sealed under their environments' data keys: only those keys (and the
        // digest key) are sealed again, however many values there are
        dataKeys = resealSecretKeys(re);
      });
    } catch (e) {
      step(
        'Seal again',
        `Nothing was sealed again: ${(e as Error).message}. The new key is in place and what the old one sealed still opens with it (keys/old/); rotate again.`,
        false,
      );
      audit({
        action: 'vault.rotated',
        outcome: 'failure',
        actor: ctx.user,
        details: { operation: 'RotateVaultKey', key: files.new_id },
        run_id: u.finish(false).id,
      });
      throw new HttpError(500, { code: 'err.vaultRotate.theValuesWereNotSealedAgain', params: { error: (e as Error).message } });
    }
    forgetSecretKeys();
    step(
      'Seal again',
      `Sealed ${resealed} value${resealed === 1 ? '' : 's'} again with the new key in one transaction.${unopened.length ? ` ${unopened.length} did not open with any key Core has and stay as they were (enter them again): ${unopened.join(', ')}.` : ''}`,
      true,
    );
    // secure_delete is on: VACUUM writes the file again with no page holding an old blob, the checkpoint empties the WAL
    core.db.compact();
    step(
      'Wipe',
      'Wrote the database again whole and emptied its write-ahead log: no value sealed under the old key is left in either file.',
    );
    step(
      'Backups',
      `Backups made before now hold values sealed with the old key ${files.old_id}: restoring one needs keys/old/${files.old_id}.key beside it. Keep that file while you keep those backups, and back up keys/ with the database.`,
    );
    core.db.kvSet(ROTATED_KV, { at: Date.now(), by: ctx.user.id, from: files.old_id, to: files.new_id });
    const done = u.finish(true);
    audit({
      action: 'vault.rotated',
      actor: ctx.user,
      details: { operation: 'RotateVaultKey', key: files.new_id, was: files.old_id, count: resealed },
      run_id: done.id,
    });
    return {
      ok: true,
      key_id: files.new_id,
      old_key_id: files.old_id,
      resealed,
      data_keys: dataKeys,
      unopened: unopened.length,
      run_id: done.id,
    };
  });
}
