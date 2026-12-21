/**
 * The backup key: the X25519 key pair every backup Vigil writes is encrypted to (shared/src/node/
 * backup-crypt.ts has the format). It is not the vault key: the vault key seals values inside the database, the backup
 * key opens whole backups, so a backup can be restored on a fresh Core that is given this key alone.
 *
 *   keys/backup.key                 the current key (made on first use, mode 0600, written whole)
 *   keys/old/backup-<id>.key        keys before a rotation, and keys added to open backups made elsewhere
 *   kv backup_key                   when the current key was made and whether an admin has taken a copy (never the key)
 *   kv backups:encrypt              whether new backups are encrypted (on unless an admin turns it off)
 *
 * Agents get the public half only (to encrypt a volume backup), and for one restore the one backup's file key.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { backupKeyText, newBackupKey, parseBackupKey, type BackupKey } from '@vigil/shared/node/backup-crypt';
import { core, keepPrivate, writePrivateFile } from './core.ts';
import { HttpError } from './users.ts';
import { log } from './log.ts';

export interface BackupKeyMeta {
  id: string;
  created_at: number;
  /** when an admin took the copy shown once (and who) */
  shown_at?: number;
  shown_by?: string;
  /** the key file is not the one this database made (put in place by hand, or a database restored from
   * before it): whoever put it there has it, and it is never shown from here */
  elsewhere?: boolean;
}
const META = 'backup_key';
const ENCRYPT = 'backups:encrypt';

const keysDir = () => join(core.config.data_dir, 'keys');
const currentFile = () => join(keysDir(), 'backup.key');
const oldDir = () => join(keysDir(), 'old');
export const oldFileName = (id: string) => `backup-${id}.key`;

let cached: { dir: string; mtime: number; key: BackupKey | null } | null = null;

/** The current backup key, or null before the first one is made. One that does not parse is an error (never replaced). */
export function currentBackupKey(): BackupKey | null {
  const f = currentFile();
  if (!existsSync(f)) return null;
  const mtime = readMtime(f);
  if (cached && cached.dir === core.config.data_dir && cached.mtime === mtime) return cached.key;
  const k = parseBackupKey(readFileSync(f, 'utf8'));
  if (!k) throw new HttpError(500, { code: 'err.backupKey.fIsNotABackupKey', params: { f } });
  keepPrivate(f, 0o600);
  cached = { dir: core.config.data_dir, mtime, key: k };
  return k;
}
function readMtime(f: string): number {
  try {
    return statSync(f).mtimeMs;
  } catch {
    return 0;
  }
}

/** The current key, made now when there is none (the first backup, or an admin asking to see it). */
export function ensureBackupKey(): BackupKey {
  const had = currentBackupKey();
  if (had) return had;
  const k = newBackupKey();
  writePrivateFile(currentFile(), backupKeyText(k));
  cached = null;
  core.db.kvSet(META, { id: k.id, created_at: Date.now() } satisfies BackupKeyMeta);
  log.info(`Made the backup key ${k.id} in keys/backup.key: an admin takes a copy of it under Settings, Backups`);
  return k;
}

/** The keys before (keys/old/backup-*.key), by id. One that does not parse is said and left out. */
export function oldBackupKeys(): BackupKey[] {
  if (!existsSync(oldDir())) return [];
  const out: BackupKey[] = [];
  for (const f of readdirSync(oldDir()).sort()) {
    if (!/^backup-[0-9a-f]{16}\.key$/.test(f)) continue;
    const k = parseBackupKey(readFileSync(join(oldDir(), f), 'utf8'));
    if (!k) {
      log.warn(`keys/old/${f} is not a backup key: left out`);
      continue;
    }
    keepPrivate(join(oldDir(), f), 0o600);
    out.push(k);
  }
  return out;
}

/** Every key that may open a backup: the current one first. */
export function allBackupKeys(): BackupKey[] {
  const cur = currentBackupKey();
  return [...(cur ? [cur] : []), ...oldBackupKeys().filter((k) => k.id !== cur?.id)];
}

export function backupKeyMeta(): BackupKeyMeta | null {
  const k = currentBackupKey();
  if (!k) return null;
  const m = core.db.kvGet<BackupKeyMeta>(META);
  // a key put in place by hand (or a database restored from before it): known by its id, never shown from here
  return m && m.id === k.id ? m : { id: k.id, created_at: 0, elsewhere: true };
}

/** The key's text for the admin who takes the copy: once per key. */
export function takeBackupKey(by: string): { key: BackupKey; text: string } {
  const k = ensureBackupKey();
  const m = backupKeyMeta()!;
  if (m.elsewhere) throw new HttpError(409, { code: 'err.backupKey.theBackupKeyIdInKeys', params: { id: k.id } });
  if (m.shown_at)
    throw new HttpError(409, {
      code: 'err.backupKey.theBackupKeyIdWasShown',
      params: { id: k.id, v: m.shown_by ? ` (to ${m.shown_by})` : '' },
    });
  core.db.kvSet(META, { ...m, created_at: m.created_at || Date.now(), shown_at: Date.now(), shown_by: by } satisfies BackupKeyMeta);
  return { key: k, text: backupKeyText(k, new Date(m.created_at || Date.now())) };
}

/** A new key; the one before is kept in keys/old/ (backups made with it stay readable). Its text is shown once. */
export function rotateBackupKey(by: string): { old_id?: string; key: BackupKey; text: string } {
  const cur = currentBackupKey();
  if (cur) {
    const kept = join(oldDir(), oldFileName(cur.id));
    if (!existsSync(kept)) writePrivateFile(kept, readFileSync(currentFile(), 'utf8'));
  }
  const k = newBackupKey();
  const text = backupKeyText(k);
  writePrivateFile(currentFile(), text);
  cached = null;
  core.db.kvSet(META, { id: k.id, created_at: Date.now(), shown_at: Date.now(), shown_by: by } satisfies BackupKeyMeta);
  return { old_id: cur?.id, key: k, text };
}

/** A key from elsewhere (another Core's, or one rotated away and since lost here), kept to open its backups. */
export function addBackupKey(text: string): { id: string; already: boolean } {
  const k = parseBackupKey(text);
  if (!k) throw new HttpError(400, { code: 'err.backupKey.thatIsNotAVigilBackup' });
  if (allBackupKeys().some((x) => x.id === k.id)) return { id: k.id, already: true };
  writePrivateFile(join(oldDir(), oldFileName(k.id)), backupKeyText(k));
  return { id: k.id, already: false };
}

export const encryptBackups = () => core.db.kvGet<boolean>(ENCRYPT) !== false;
export const setEncryptBackups = (on: boolean) => core.db.kvSet(ENCRYPT, on);
