/**
 * Secrets Core keeps sealed at rest: AES-256-GCM, each blob bound to what it is (its purpose is the additional
 * data, so a sealed webhook secret cannot be passed off as the private key). The key is VIGIL_VAULT_KEY (32 bytes,
 * base64 or hex) or, without it, a key Core makes once in its data dir (keys/vault.key, mode 0600), apart from the
 * database: a copy of the database alone (a backup, a stray file) does not carry what it seals.
 *
 * Used for the GitHub App's private key, client secret and webhook secret, the tokens of stored git
 * and registry accounts, and (at-rest.ts) every other secret the database keeps. A database restored on a host without the key opens the rest as before; those cannot be
 * opened there and are entered again (lost-keys.ts names them).
 *
 * Rotation (RotateVaultKey: modules/vault-rotate.ts): a new keys/vault.key is made and every sealed value
 * sealed again with it. The key before is kept by its id in keys/old/<id>.key (and as keys/vault.key.old until the next
 * start succeeds), so a backup made before can still be opened once restored: a blob is tried with the current key,
 * then with each old one. The id is a hash of the key (it says nothing about it).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { envOrFile } from '@vigil/shared/node/env';
import { core, keepPrivate, writePrivateFile } from './core.ts';
import { HttpError } from './users.ts';
import { log } from './log.ts';

const PREFIX = 'v1.';
interface Keys {
  dir: string;
  key: Buffer;
  id: string;
  /** from VIGIL_VAULT_KEY (Core cannot rotate it: the operator sets a new one there) */
  fromEnv: boolean;
  /** keys before (keys/old/<id>.key, keys/vault.key.old), by id */
  old: Map<string, Buffer>;
  /** key files that hold no key (cut short, or something else) or cannot be read: what they once held is not known to be gone */
  unread: string[];
}
let cached: Keys | null = null;

/** A key's id: the start of a hash of it, to name its file by (nothing about the key can be learnt from it). */
export const vaultKeyId = (k: Buffer) => createHash('sha256').update('vigil-vault-key-id:').update(k).digest('hex').slice(0, 16);
const keysDir = (dir: string) => join(dir, 'keys');
const oldDir = (dir: string) => join(keysDir(dir), 'old');
const oldCopy = (dir: string) => join(keysDir(dir), 'vault.key.old');

/** Whether a file is there. Only "no such file" is no: a folder that cannot be read is an error, never a key that is gone. */
function isThere(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}

/**
 * The keys before, from keys/old/ and keys/vault.key.old, and keys/vault.key while VIGIL_VAULT_KEY is the key. One that
 * does not parse is said and left out.
 */
function loadOld(dir: string, fromEnv: boolean): Pick<Keys, 'old' | 'unread'> {
  const old = new Map<string, Buffer>();
  const unread: string[] = [];
  const add = (file: string) => {
    const k = parseKey(readFileSync(file, 'utf8'));
    if (!k) {
      unread.push(file);
      return log.warn(`${file} is not a vault key: left out`);
    }
    keepPrivate(file, 0o600);
    old.set(vaultKeyId(k), k);
  };
  if (isThere(oldDir(dir)))
    for (const f of readdirSync(oldDir(dir)).sort()) if (f.endsWith('.key') && !f.startsWith('backup-')) add(join(oldDir(dir), f));
  if (isThere(oldCopy(dir))) add(oldCopy(dir));
  const own = join(keysDir(dir), 'vault.key');
  if (fromEnv && isThere(own))
    try {
      add(own);
    } catch (e) {
      // it is not the key in use, so Core starts without it
      unread.push(own);
      log.warn(`${own} cannot be read: left out (${(e as Error).message})`);
    }
  return { old, unread };
}

function parseKey(s: string): Buffer | null {
  const t = s.trim();
  const b = /^[0-9a-f]{64}$/i.test(t) ? Buffer.from(t, 'hex') : Buffer.from(t, 'base64');
  return b.length === 32 ? b : null;
}

/** Why a key of 32 bytes is still easy to guess (few different bytes, or text typed as a password), if it is. */
function weakness(k: Buffer): string | undefined {
  const distinct = new Set(k).size;
  if (distinct < 16) return `it has only ${distinct} different bytes of 32`;
  if (k.every((b) => b >= 0x20 && b < 0x7f)) return 'every byte of it is printable text, as a typed password is';
  return undefined;
}

/**
 * The key, from VIGIL_VAULT_KEY or keys/vault.key. One that does not parse is an error, never replaced (a
 * new key would lose everything sealed with the old one). A new one is written whole: a temporary file, synced, then
 * renamed (writePrivateFile).
 */
function loadKey(dir: string): Buffer {
  // VIGIL_VAULT_KEY, or the file VIGIL_VAULT_KEY_FILE names
  const fromEnv = envOrFile('VIGIL_VAULT_KEY');
  if (fromEnv) {
    const k = parseKey(fromEnv);
    if (!k) throw new Error('VIGIL_VAULT_KEY must be 32 bytes, as base64 or 64 hex digits');
    const weak = weakness(k);
    if (weak) log.warn(`VIGIL_VAULT_KEY looks easy to guess: ${weak}. Make one with: openssl rand -base64 32`);
    return k;
  }
  const file = join(dir, 'keys', 'vault.key');
  if (isThere(file)) {
    const k = parseKey(readFileSync(file, 'utf8'));
    if (!k)
      throw new Error(
        `${file} is not a vault key (32 bytes, as base64 or 64 hex digits). Core does not replace it: what is sealed with it would be lost. Restore it from a backup of keys/, or move it aside to start with a new key (every secret it sealed is then entered again).`,
      );
    keepPrivate(file, 0o600);
    return k;
  }
  const k = randomBytes(32);
  writePrivateFile(file, `${k.toString('base64')}\n`);
  return k;
}

function load(dir: string): Keys {
  const key = loadKey(dir);
  const fromEnv = !!envOrFile('VIGIL_VAULT_KEY');
  const { old, unread } = loadOld(dir, fromEnv);
  const id = vaultKeyId(key);
  old.delete(id);
  return { dir, key, id, fromEnv, old, unread };
}

function keys(): Keys {
  const dir = core.config.data_dir;
  if (cached?.dir === dir) return cached;
  try {
    cached = load(dir);
  } catch (e) {
    throw new HttpError(500, (e as Error).message);
  }
  return cached;
}
const key = () => keys().key;

/** The current key's id and the old keys' ids (none is a secret), and the key files that hold no key. */
export function vaultKeyInfo(): { id: string; from_env: boolean; old_ids: string[]; unread: string[] } {
  const k = keys();
  return { id: k.id, from_env: k.fromEnv, old_ids: [...k.old.keys()], unread: k.unread };
}

/**
 * Rotation, the key files' part: the current key kept by its id in keys/old/ and as keys/vault.key.old, then a new
 * keys/vault.key (each written whole). From here on seal() uses the new key and open() still opens what the old one
 * sealed; the caller seals every value again (modules/vault-rotate.ts). Refused when the key comes from VIGIL_VAULT_KEY.
 */
export function rotateVaultKeyFiles(): { old_id: string; new_id: string } {
  const k = keys();
  if (k.fromEnv) throw new HttpError(400, { code: 'err.vault.theVaultKeyComesFromVigil' });
  const text = `${k.key.toString('base64')}\n`;
  const kept = join(oldDir(k.dir), `${k.id}.key`);
  if (!existsSync(kept)) writePrivateFile(kept, text);
  writePrivateFile(oldCopy(k.dir), text);
  const next = randomBytes(32);
  writePrivateFile(join(keysDir(k.dir), 'vault.key'), `${next.toString('base64')}\n`);
  const old = new Map(k.old);
  old.set(k.id, k.key);
  cached = { ...k, key: next, id: vaultKeyId(next), old };
  return { old_id: k.id, new_id: cached.id };
}

/** After a start that succeeded: keys/vault.key.old is no longer needed (the old key stays in keys/old/<id>.key). */
export function dropOldVaultKeyCopy() {
  const f = oldCopy(core.config.data_dir);
  if (!existsSync(f)) return;
  try {
    rmSync(f, { force: true });
    log.info(`Removed ${f}: the vault key before the last rotation stays in keys/old/ for backups made before it`);
  } catch (e) {
    log.error(`${f} was not removed: ${(e as Error).message}`);
  }
}

/**
 * At start (main.ts): a vault key that is there is read now, so one that does not parse stops Core before anything
 * would use it. None yet: it is made when first needed.
 */
export function checkVaultKey() {
  const dir = core.config.data_dir;
  if (!envOrFile('VIGIL_VAULT_KEY') && !isThere(join(dir, 'keys', 'vault.key'))) return;
  cached = load(dir);
}

/** A secret sealed for keeping: `v1.` + base64url(iv ‖ ciphertext ‖ tag). */
export function seal(plain: string, purpose: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(`vigil:${purpose}`));
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, body, c.getAuthTag()]).toString('base64url');
}

/**
 * A stored git or registry account's token as the database keeps it: sealed, and marked `vault:` (a token
 * as typed may itself start with `v1.`). A value without the mark is not one Core wrote (nothing is kept
 * as typed, and no store from before 1.0 is read): it does not open.
 */
const STORED = 'vault:';
export const sealStored = (plain: string, purpose: string) => (plain ? STORED + seal(plain, purpose) : '');
export const isSealedStored = (s: string) => s.startsWith(STORED);
export function openStored(stored: string, purpose: string): string {
  if (!stored) return '';
  if (!stored.startsWith(STORED)) throw new HttpError(500, { code: 'err.vault.thatSecretIsNotSealed' });
  return open(stored.slice(STORED.length), purpose);
}

/** The secret back, for one use now. Throws when it was sealed with another key or for another purpose. */
export function open(sealed: string, purpose: string): string {
  if (!sealed.startsWith(PREFIX)) throw new HttpError(500, { code: 'err.vault.thatSecretIsNotSealed' });
  const raw = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
  if (raw.length < 12 + 16) throw new HttpError(500, { code: 'err.vault.thatSealedSecretIsCutShort' });
  const k = keys();
  // the current key, then each kept from before a rotation (a restored backup's blobs)
  for (const kk of [k.key, ...k.old.values()]) {
    const plain = tryOpen(kk, raw, purpose);
    if (plain !== undefined) return plain;
  }
  throw new HttpError(500, { code: 'err.vault.coreCannotOpenItsSealedPurpose', params: { purpose } });
}

/**
 * Whether a sealed value (stored, `vault:` + blob, or a bare blob) opens with a key Core has. Keys that cannot be read
 * are an error, never a value that does not open.
 */
export function storedOpens(sealed: string, purpose: string): boolean {
  keys();
  try {
    open(sealed.startsWith(STORED) ? sealed.slice(STORED.length) : sealed, purpose);
    return true;
  } catch {
    return false;
  }
}

/** Whether a blob was sealed with the current key (not one from before a rotation). */
export function sealedWithCurrent(sealed: string, purpose: string): boolean {
  if (!sealed.startsWith(PREFIX)) return false;
  const raw = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
  return raw.length >= 28 && tryOpen(key(), raw, purpose) !== undefined;
}

function tryOpen(k: Buffer, raw: Buffer, purpose: string): string | undefined {
  const d = createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12));
  d.setAAD(Buffer.from(`vigil:${purpose}`));
  d.setAuthTag(raw.subarray(raw.length - 16));
  try {
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

/**
 * Rotation: a blob sealed again with the current key (one that opens with no key Core has is left as it is, and
 * `undefined` says so). `stored` is a stored value (`vault:` + blob) or a bare blob.
 */
export function resealBlob(sealed: string, purpose: string): string | undefined {
  const stored = sealed.startsWith(STORED);
  const blob = stored ? sealed.slice(STORED.length) : sealed;
  if (!blob.startsWith(PREFIX)) return sealed;
  let plain: string;
  try {
    plain = open(blob, purpose);
  } catch {
    return undefined;
  }
  return (stored ? STORED : '') + seal(plain, purpose);
}
