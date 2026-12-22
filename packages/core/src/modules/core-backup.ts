/** Core's own database: backups (copied while Core runs, encrypted when a key is set, to S3 when set up) and a restore at the next start. */
import type { ResourceTarget } from '@vigil/shared';
import { redact } from '@vigil/shared';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execute, read, write } from '../api.ts';
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  createReadStream,
  createWriteStream,
} from 'node:fs';
import { basename, join } from 'node:path';
import { core, keepPrivate } from '../core.ts';
import { hasBaseline, json, RESTORE_PENDING, type RestoreMeta, SCHEMA_VERSION } from '../db.ts';
import { requireAdmin } from '../permissions.ts';
import { SECRETS_KV } from '../secrets-lock.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { putObject } from '../s3.ts';
import { pipeline } from 'node:stream/promises';
import { DecryptStream, EncryptStream, ENCRYPTED_EXT, fingerprint, readHeader, withKeys } from '@vigil/shared/node/backup-crypt';
import { allBackupKeys, encryptBackups, ensureBackupKey } from '../backup-key.ts';
import { unopenedAccounts, unopenedLines } from '../lost-keys.ts';
import { unopenedSecrets } from '../secret-store.ts';
import { log } from '../log.ts';
import { raiseAlert } from './alerts.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };

interface S3Upload {
  ok: boolean;
  key?: string;
  error?: string;
  ts: number;
}

export function registerCoreBackup() {
  // backups written before are made private on start too
  try {
    keepBackupsPrivate();
  } catch (e) {
    log.warn(`Backups were not made private: ${(e as Error).message}`);
  }
  // the store, copied while Core runs (SQLite VACUUM INTO), the last 14 kept; also uploaded to S3 when set up
  execute('BackupCoreDatabase', async (_p, ctx) => {
    requireAdmin(ctx.user);
    const dir = backupsDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    keepPrivate(dir, 0o700);
    // encrypted to the backup key unless an admin turned that off (Settings, Backups)
    const encrypt = encryptBackups();
    const name = `vigil-${new Date().toISOString().replace(/[:.]/g, '-')}.db${encrypt ? ENCRYPTED_EXT : ''}`;
    const file = join(dir, name);
    const plain = encrypt ? join(dir, `.${name}.part`) : file;
    const sealed = join(dir, `.${name}.sealing.part`);
    // a plain copy a run before left (Core stopped while it was encrypted) goes first
    sweepPlainParts(dir);
    if (encrypt) for (const f of [plain, sealed]) writingParts.add(basename(f));
    ctx.update.stage('Back up the database', `VACUUM INTO ${plain}${encrypt ? ` | encrypt > ${file}` : ''}`);
    try {
      core.db.backup(plain);
      // the copy is Core's user's alone, as the database is
      keepPrivate(plain, 0o600);
      if (encrypt) {
        const key = ensureBackupKey();
        // the plain copy lives only beside the database it copies (Core's data dir), and only while it is encrypted
        await pipeline(
          createReadStream(plain),
          new EncryptStream(key, randomBytes(32), 'core-database'),
          createWriteStream(sealed, { mode: 0o600, flags: 'wx' }),
          { signal: ctx.signal },
        );
        // under its own name only once it is whole: one cut short is no backup, and never counts as one
        renameSync(sealed, file);
        ctx.update.out(`Encrypted with the backup key ${fingerprint(key.id)}`);
      }
    } finally {
      if (encrypt) {
        for (const f of [plain, sealed]) {
          rmSync(f, { force: true });
          writingParts.delete(basename(f));
        }
      }
    }
    ctx.update.out(`Wrote ${file} (${(statSync(file).size / 1048576).toFixed(1)} MB)`);
    const all = readdirSync(dir)
      .filter((f) => BACKUP_NAME.test(f))
      .sort();
    for (const old of all.slice(0, Math.max(0, all.length - 14))) rmSync(join(dir, old), { force: true });
    ctx.update.end(true);
    if (s3Enabled()) {
      const c = core.config.backup_s3;
      ctx.update.stage('Upload to S3', `PUT s3://${c.bucket}/${`${c.prefix}${name}`.replace(/^\/+/, '')}`);
      const uploads = core.db.kvGet<Partial<Record<string, S3Upload>>>('backup_s3_uploads') ?? {};
      try {
        const r = await uploadBackupToS3(file, name, ctx.signal);
        uploads[name] = { ok: true, key: r.key, ts: Date.now() };
        ctx.update.out(`Uploaded to ${r.where} at ${new URL(s3Endpoint()).host}`);
        ctx.update.end(true);
      } catch (e) {
        const msg = redact((e as Error).message, [c.secret_access_key]);
        uploads[name] = { ok: false, error: msg, ts: Date.now() };
        ctx.update.err(`The upload failed (the backup on Core's disk is kept): ${msg}`);
        ctx.update.end(false);
      }
      // only the last few are kept here (the files themselves rotate at 14)
      core.db.kvSet('backup_s3_uploads', Object.fromEntries(Object.entries(uploads).sort().slice(-30)));
    }
  });
  read('ListCoreBackups', (_p, ctx) => {
    requireAdmin(ctx.user);
    const dir = backupsDir();
    const uploads = core.db.kvGet<Partial<Record<string, S3Upload>>>('backup_s3_uploads') ?? {};
    const have = new Set(allBackupKeys().map((k) => k.id));
    try {
      return readdirSync(dir)
        .filter((f) => BACKUP_NAME.test(f))
        .sort()
        .reverse()
        .map((f) => {
          const st = statSync(join(dir, f));
          const key_id = f.endsWith(ENCRYPTED_EXT) ? keyIdOf(join(dir, f)) : undefined;
          return {
            file: f,
            size: st.size,
            ts: st.mtimeMs,
            s3: uploads[f],
            encrypted: f.endsWith(ENCRYPTED_EXT),
            ...(key_id !== undefined ? { key_id, key_here: !!key_id && have.has(key_id) } : {}),
          };
        });
    } catch {
      return [];
    }
  });
  /** Where backups go, whether S3 is set up (never its keys), and a restore waiting for a restart. */
  read('GetCoreBackupStatus', (_p, ctx) => {
    requireAdmin(ctx.user);
    const c = core.config.backup_s3;
    const uploads = Object.entries(core.db.kvGet<Record<string, S3Upload>>('backup_s3_uploads') ?? {}).sort();
    const last = uploads.at(-1);
    return {
      dir: backupsDir(),
      keep: 14,
      s3: s3Enabled()
        ? {
            enabled: true as const,
            endpoint: new URL(s3Endpoint()).host,
            bucket: c.bucket,
            prefix: c.prefix,
            region: c.region,
            last_upload: last ? { file: last[0], ...last[1] } : undefined,
          }
        : { enabled: false as const },
      pending_restore: pendingRestore(),
      last_restore: json<RestoreMeta | null>(readFileOr(join(core.config.data_dir, 'last-restore.json')), null),
    };
  });
  /**
   * Put a backup made by BackupCoreDatabase back. Admins only. Nothing is overwritten while Core runs: the backup
   * is checked, the current database is copied to backups/pre-restore first, and the backup is staged; Core swaps
   * it in when it next starts, so it must be restarted.
   */
  execute('RestoreCoreDatabase', async (p: { file: string; password?: string; code?: string; assertion?: object }, ctx) => {
    requireAdmin(ctx.user);
    const name = String(p.file ?? '');
    if (basename(name) !== name || !BACKUP_NAME.test(name))
      throw new HttpError(400, { code: 'err.misc.nameABackupFromListcorebackupsVigil' });
    const src = join(backupsDir(), name);
    const st = existsSync(src) ? lstatSync(src) : undefined;
    if (!st?.isFile()) throw new HttpError(404, { code: 'err.misc.noBackupNamedName', params: { name } });
    ctx.update.stage('Check the backup', name);
    // the copy that will run is the one checked (the source could change in between): an encrypted backup is opened
    // into it with the backup key (each chunk checked), a plain one copied
    const tmp = join(core.config.data_dir, `${RESTORE_PENDING}.tmp`);
    rmSync(tmp, { force: true });
    let facts: ReturnType<typeof checkBackupFile>;
    try {
      if (name.endsWith(ENCRYPTED_EXT)) {
        const dec = new DecryptStream(withKeys(allBackupKeys()), { kind: 'core-database' });
        try {
          await pipeline(createReadStream(src), dec, createWriteStream(tmp, { mode: 0o600, flags: 'wx' }), { signal: ctx.signal });
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
        ctx.update.out(`Opened with the backup key ${fingerprint(dec.header!.key_id)}`);
      } else copyFileSync(src, tmp);
      keepPrivate(tmp, 0o600);
      facts = checkBackupFile(tmp);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    ctx.update.out(
      `A Vigil database at schema ${facts.schema} with ${facts.users} user${facts.users === 1 ? '' : 's'} and ${facts.resources} resource${facts.resources === 1 ? '' : 's'}; integrity ok`,
    );
    ctx.update.end(true);

    // what this Core has no vault key for is said now, while the restore can still be taken back
    for (const line of unopenedIn(tmp)) ctx.update.out(line);

    ctx.update.stage('Keep a copy of the current database');
    const keepDir = join(backupsDir(), 'pre-restore');
    mkdirSync(keepDir, { recursive: true, mode: 0o700 });
    keepPrivate(backupsDir(), 0o700);
    keepPrivate(keepDir, 0o700);
    const kept = join(keepDir, `vigil-pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    core.db.backup(kept);
    keepPrivate(kept, 0o600);
    ctx.update.out(`Wrote ${kept}`);
    ctx.update.end(true);

    ctx.update.stage('Stage the restore');
    // the secrets password is this install's, whatever the backup holds: a backup from before it was set
    // would leave every admin seeing secrets as typed, and an older one would bring back a password that was changed
    const sp = core.db.kvGet(SECRETS_KV);
    if (sp !== undefined) {
      const staged = new DatabaseSync(tmp);
      try {
        staged
          .prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .run(SECRETS_KV, JSON.stringify(sp));
      } finally {
        staged.close();
      }
      ctx.update.out('The secrets password and its recovery key stay as they are now (the backup does not change them)');
    }
    renameSync(tmp, join(core.config.data_dir, RESTORE_PENDING));
    writeFileSync(
      join(core.config.data_dir, PENDING_META),
      JSON.stringify({
        file: name,
        // when the backup was made (the time its list shows): said in the audit log and the alert once it is restored
        backup_ts: Math.round(st.mtimeMs),
        staged_at: Date.now(),
        staged_by: ctx.user.username,
        staged_by_id: ctx.user.id,
        kept,
      } satisfies RestoreMeta),
    );
    ctx.update.out(`${name} replaces the database when Core next starts. Restart Core now: what changes until then is lost.`);
    ctx.update.end(true);
  });
  // (the proof is asked by `dispatch` before this run starts, api.ts: `proof` in EXECUTIONS; `password` and `code`
  // never reach this handler)
  /** Take back a staged restore before Core restarts. */
  write('CancelRestoreCoreDatabase', (_p, ctx) => {
    requireAdmin(ctx.user);
    const was = pendingRestore();
    if (!was) throw new HttpError(404, { code: 'err.misc.noRestoreIsWaiting' });
    rmSync(join(core.config.data_dir, RESTORE_PENDING), { force: true });
    rmSync(join(core.config.data_dir, PENDING_META), { force: true });
    recordWrite('CancelRestoreCoreDatabase', SYS, ctx.user, `Cancelled the restore of ${was.file}`);
    return { ok: true };
  });
}

/**
 * Core started on a restored database. Everyone who is told of alerts hears of it, at once and
 * through the notification channels: one admin put back an older state of everything (accounts, API keys, approval
 * policies, the audit log itself), and the others should know who and from when. Critical, like break-glass; recorded
 * in the database that was restored, so it is there whatever the backup held. Called once at start (main.ts).
 */
export function alertRestored() {
  const r = core.db.restored;
  if (!r) return;
  raiseAlert(SYS, 'CoreDatabaseRestored', 'Critical', {
    file: r.file,
    by: r.staged_by || '',
    ...(r.backup_ts ? { backup_made_at: new Date(r.backup_ts).toISOString() } : {}),
    ...(r.staged_at ? { staged_at: new Date(r.staged_at).toISOString() } : {}),
  });
}

// ------------------------------------------------------------------ backups: restore and S3
const backupsDir = () => join(core.config.data_dir, 'backups');
/**
 * Backups are copies of the whole store that leave the data dir (S3, a person's download): the folder is
 * 0700 and every copy in it 0600, set when one is written and on every start, as the database itself is.
 */
function keepBackupsPrivate() {
  for (const dir of [backupsDir(), join(backupsDir(), 'pre-restore')]) {
    if (!existsSync(dir)) continue;
    keepPrivate(dir, 0o700);
    sweepPlainParts(dir);
    for (const f of readdirSync(dir))
      if ((f.endsWith('.db') || f.endsWith(ENCRYPTED_EXT)) && lstatSync(join(dir, f)).isFile()) keepPrivate(join(dir, f), 0o600);
  }
}
/** the plain copy BackupCoreDatabase encrypts from (`.vigil-….db.vgb.part`) and what it writes, there only while it runs */
const PLAIN_PART = /^\.vigil-[0-9A-Za-z-]+\.db\.vgb(\.sealing)?\.part$/;
/** the plain copies this process is encrypting from now (any other one was left by a Core that stopped) */
const writingParts = new Set<string>();
/** Plain copies left by a database backup cut short while it was encrypted are removed. */
function sweepPlainParts(dir: string) {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (!PLAIN_PART.test(f) || writingParts.has(f) || !lstatSync(join(dir, f)).isFile()) continue;
    rmSync(join(dir, f), { force: true });
    log.warn(`Removed ${f}: the plain copy of a database backup that was cut short while it was encrypted`);
  }
}
/** what BackupCoreDatabase names its files; nothing else is ever restored */
const BACKUP_NAME = /^vigil-[0-9A-Za-z-]+\.db(\.vgb)?$/;
/** the backup key id an encrypted backup's header names ('' when it cannot be read) */
function keyIdOf(path: string): string {
  try {
    const fd = openSync(path, 'r');
    try {
      const head = Buffer.alloc(16 * 1024 + 12);
      const n = readSync(fd, head, 0, head.length, 0);
      return readHeader(head.subarray(0, n))?.header.key_id ?? '';
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
}
const PENDING_META = 'restore-pending.json';

function s3Enabled(): boolean {
  const c = core.config.backup_s3;
  return !!(c.bucket && c.access_key_id && c.secret_access_key);
}
function s3Endpoint(): string {
  const c = core.config.backup_s3;
  return c.endpoint || `https://s3.${c.region}.amazonaws.com`;
}

/** PUT one backup to S3 (path-style: works with AWS, MinIO, R2, B2…), signed with SigV4 (s3.ts). */
async function uploadBackupToS3(path: string, name: string, signal?: AbortSignal): Promise<{ key: string; where: string }> {
  const c = core.config.backup_s3;
  // the body is the whole database (hashes, tokens, secrets): https unless VIGIL_BACKUP_S3_ALLOW_HTTP says
  // otherwise, and never re-sent to wherever a redirect points (fetch would send the body again on a 307 or 308)
  if (!/^https:\/\//i.test(s3Endpoint()) && !c.allow_http)
    throw new Error(
      `The S3 endpoint ${new URL(s3Endpoint()).host} is not https: set VIGIL_BACKUP_S3_ALLOW_HTTP=1 to upload the database there in the clear`,
    );
  const key = `${c.prefix}${name}`.replace(/^\/+/, '');
  // the S3 client the agents' volume backups use too: SigV4, the address guard, no redirect followed
  await putObject(
    c,
    key,
    readFileSync(path),
    name.endsWith(ENCRYPTED_EXT) ? 'application/octet-stream' : 'application/vnd.sqlite3',
    signal,
  );
  return { key, where: `s3://${c.bucket}/${key}` };
}

/**
 * Is this file a Vigil database we can run on? A SQLite file that opens, passes its integrity check, has Vigil's
 * tables at a schema this Core knows, and has an enabled admin (a store with none would let the next sign-up
 * become its admin).
 */
function checkBackupFile(path: string): { schema: number; users: number; resources: number } {
  const head = Buffer.alloc(16);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, head, 0, 16, 0);
  } finally {
    closeSync(fd);
  }
  if (head.toString('latin1') !== 'SQLite format 3\0') throw new HttpError(400, { code: 'err.misc.thatFileIsNotASqlite' });
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path, { readOnly: true });
  } catch (e) {
    throw new HttpError(400, { code: 'err.misc.thatDatabaseDoesNotOpenError', params: { error: (e as Error).message } });
  }
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name),
    );
    const missing = ['migrations', 'kv', 'resources', 'users', 'runs'].filter((t) => !tables.has(t));
    if (missing.length)
      throw new HttpError(400, {
        code: 'err.misc.thatIsNotAVigilBackup',
        params: { missing: missing.join(', '), v: missing.length === 1 ? '' : 's' },
      });
    const schema = (db.prepare('SELECT MAX(n) AS n FROM migrations').get() as { n: number | null }).n;
    if (schema === null) throw new HttpError(400, { code: 'err.misc.thatBackupHasNoSchemaVersion' });
    if (!hasBaseline(db)) throw new HttpError(400, { code: 'err.misc.thatBackupIsFromBefore10' });
    if (schema > SCHEMA_VERSION) throw new HttpError(400, { code: 'err.misc.thatBackupWasMadeByA', params: { schema, SCHEMA_VERSION } });
    const integrity = db.prepare('PRAGMA integrity_check').all() as Record<string, string>[];
    if (integrity.length !== 1 || Object.values(integrity[0])[0] !== 'ok')
      throw new HttpError(400, { code: 'err.misc.thatBackupFailsItsIntegrityCheck' });
    const users = db.prepare('SELECT data FROM users').all() as { data: string }[];
    const admin = users.some((u) => {
      const d = json<{ enabled?: boolean; admin?: boolean; super_admin?: boolean }>(u.data, {});
      return d.enabled && (d.admin || d.super_admin);
    });
    if (!admin) throw new HttpError(400, { code: 'err.misc.thatBackupHasNoEnabledAdmin' });
    const resources = (db.prepare('SELECT COUNT(*) AS n FROM resources').get() as { n: number }).n;
    return { schema, users: users.length, resources };
  } finally {
    db.close();
  }
}

/** What of a backup would not open here, in lines for its run: its secrets and the accounts with an authenticator. */
function unopenedIn(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const all = <T>(q: string) => db.prepare(q).all() as T[];
    return unopenedLines({ secrets: unopenedSecrets(all), accounts: unopenedAccounts(all) });
  } finally {
    db.close();
  }
}

function pendingRestore(): RestoreMeta | null {
  if (!existsSync(join(core.config.data_dir, RESTORE_PENDING))) return null;
  return json(readFileOr(join(core.config.data_dir, PENDING_META)), { file: '(unknown)', staged_at: 0, staged_by: '' });
}
function readFileOr(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}
