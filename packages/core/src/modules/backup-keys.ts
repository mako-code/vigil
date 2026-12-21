/**
 * The backup key's calls (the key itself: backup-key.ts). Admins only, as Core's own backups are.
 *
 *   GetBackupKey             whether new backups are encrypted, the key's id (its fingerprint) and whether a copy was
 *                            taken, the keys kept from before; never a key
 *   ShowBackupKey            the key's text, once (made now when there is none): to save apart from the backups
 *   RotateBackupKey          a new key (shown once); the one before is kept in keys/old/, its backups stay readable
 *   AddBackupKey             a key from elsewhere (another Core's), kept to open the backups it made
 *   UpdateBackupEncryption   new backups encrypted or not (on by default)
 *
 * Seeing or making a key, or turning encryption off, once a secrets password is set takes the same proof as seeing
 * secrets (an unlocked session).
 */
import type { ResourceTarget, User } from '@vigil/shared';
import { fingerprint } from '@vigil/shared/node/backup-crypt';
import { read, write } from '../api.ts';
import {
  addBackupKey,
  backupKeyMeta,
  currentBackupKey,
  encryptBackups,
  oldBackupKeys,
  oldFileName,
  rotateBackupKey,
  setEncryptBackups,
  takeBackupKey,
} from '../backup-key.ts';
import { requireAdmin } from '../permissions.ts';
import { secretsPasswordSet, seesSecrets } from '../secrets-lock.ts';
import { recordWrite } from '../updates.ts';
import { getUser, HttpError } from '../users.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };

function proven(user: User) {
  requireAdmin(user);
  if (secretsPasswordSet() && !seesSecrets(user)) throw new HttpError(403, { code: 'err.backupKeys.unlockSecretsWithTheSecretsPassword' });
}

export function registerBackupKeys() {
  read('GetBackupKey', (_p, ctx) => {
    requireAdmin(ctx.user);
    const k = currentBackupKey();
    const m = backupKeyMeta();
    return {
      encrypt: encryptBackups(),
      key: k
        ? {
            id: k.id,
            fingerprint: fingerprint(k.id),
            created_at: m?.created_at || undefined,
            saved: !!m?.shown_at || !!m?.elsewhere,
            saved_at: m?.shown_at,
            saved_by: m?.shown_by ? (getUser(m.shown_by)?.username ?? m.shown_by) : undefined,
            file: 'keys/backup.key',
          }
        : null,
      old: oldBackupKeys()
        .filter((o) => o.id !== k?.id)
        .map((o) => ({ id: o.id, fingerprint: fingerprint(o.id), file: `keys/old/${oldFileName(o.id)}` })),
    };
  });

  write('ShowBackupKey', (_p, ctx) => {
    proven(ctx.user);
    const { key, text } = takeBackupKey(ctx.user.id);
    recordWrite('ShowBackupKey', SYS, ctx.user, `Took the copy of the backup key ${fingerprint(key.id)} (shown once)`);
    return { id: key.id, fingerprint: fingerprint(key.id), text, file_name: `vigil-backup-key-${key.id}.txt` };
  });

  write('RotateBackupKey', (_p, ctx) => {
    proven(ctx.user);
    const r = rotateBackupKey(ctx.user.id);
    recordWrite(
      'RotateBackupKey',
      SYS,
      ctx.user,
      `Made the backup key ${fingerprint(r.key.id)}${r.old_id ? `; the key before, ${fingerprint(r.old_id)}, is kept in keys/old/${oldFileName(r.old_id)} for the backups it made` : ''}`,
    );
    return {
      id: r.key.id,
      fingerprint: fingerprint(r.key.id),
      text: r.text,
      file_name: `vigil-backup-key-${r.key.id}.txt`,
      old_id: r.old_id,
    };
  });

  write('AddBackupKey', (p: { key?: string }, ctx) => {
    proven(ctx.user);
    const text = String(p.key ?? '');
    if (text.length > 4096) throw new HttpError(400, { code: 'err.backupKeys.aBackupKeyFileIsA' });
    const r = addBackupKey(text);
    if (!r.already)
      recordWrite(
        'AddBackupKey',
        SYS,
        ctx.user,
        `Added the backup key ${fingerprint(r.id)} (keys/old/${oldFileName(r.id)}) to open the backups it made`,
      );
    return { id: r.id, fingerprint: fingerprint(r.id), already: r.already };
  });

  write('UpdateBackupEncryption', (p: { encrypt?: boolean }, ctx) => {
    requireAdmin(ctx.user);
    if (typeof p.encrypt !== 'boolean') throw new HttpError(400, { code: 'err.backupKeys.sayEncryptTrueOrFalse' });
    // turning encryption off takes the same proof as seeing the key (on needs none)
    if (!p.encrypt) proven(ctx.user);
    setEncryptBackups(p.encrypt);
    recordWrite(
      'UpdateBackupEncryption',
      SYS,
      ctx.user,
      p.encrypt
        ? 'New backups are encrypted with the backup key'
        : 'New backups are no longer encrypted (the ones made before stay as they are)',
    );
    return { encrypt: p.encrypt };
  });
}
