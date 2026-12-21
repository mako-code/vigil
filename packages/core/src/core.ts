/**
 * Core's shared state: the config, the store, Core's identity and its start time. Initialised once by main.ts
 * (or a test) with initCore; every module imports `core` from here.
 */
import type { Identity } from '@vigil/shared/node/keys';
import { loadOrCreateIdentity } from '@vigil/shared/node/keys';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type CoreConfig, readCoreConfig } from './config.ts';
import { Db } from './db.ts';
import { log } from './log.ts';

export interface Core {
  config: CoreConfig;
  db: Db;
  identity: Identity;
  started_at: number;
  /** HMAC key for session tokens and webhook-less signatures (keys/session.key, never in the database) */
  jwt_secret: string;
}

export let core: Core;

/** Make a path Core's user's alone (a folder 0700, a file 0600); says so when it cannot (a mount it does not own). */
export function keepPrivate(path: string, mode: 0o700 | 0o600) {
  try {
    chmodSync(path, mode);
  } catch (e) {
    log.warn(`Could not make ${path} private (mode ${mode.toString(8)}): ${(e as Error).message}`);
  }
}

/**
 * A file only Core's user reads, written whole or not at all: a temporary file beside it (0600), synced to disk,
 * then renamed over it, and the folder synced so the rename lasts a power cut.
 */
export function writePrivateFile(file: string, contents: string) {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, contents);
    fsyncSync(fd);
  } catch (e) {
    closeSync(fd);
    rmSync(tmp, { force: true });
    throw e;
  }
  closeSync(fd);
  renameSync(tmp, file);
  try {
    const d = openSync(dir, 'r');
    try {
      fsyncSync(d);
    } finally {
      closeSync(d);
    }
  } catch {
    // a folder that cannot be opened for sync (some platforms): the rename itself is still atomic
  }
}

/** A session key Core made starts with this. */
const SESSION_KEY_MARK = 'v2.';

/**
 * The session key lives in keys/session.key (0600) beside the vault's key, never in the database, so a copy of the
 * database alone signs no session. There is one session key and no other: a file that does not hold a key Core made
 * (the `v2.` mark) is refused at start, never taken as the key and never kept to check anything.
 */
function sessionKey(dataDir: string): string {
  const file = join(dataDir, 'keys', 'session.key');
  if (existsSync(file)) {
    const key = readFileSync(file, 'utf8').trim();
    if (key.length < 32 || !key.startsWith(SESSION_KEY_MARK))
      throw new Error(
        `${file} does not hold a session key. Restore it from a backup of keys/, or remove it: Core then makes a new one, and every session and API key ends.`,
      );
    keepPrivate(file, 0o600);
    return key;
  }
  const key = `${SESSION_KEY_MARK}${randomBytes(48).toString('base64')}`;
  writePrivateFile(file, `${key}\n`);
  return key;
}

export function initCore(over: Partial<CoreConfig> = {}, dbFile?: string): Core {
  const config = readCoreConfig(over);
  // the data dir, its keys and the database are Core's user's alone, on create and on every start
  mkdirSync(config.data_dir, { recursive: true, mode: 0o700 });
  keepPrivate(config.data_dir, 0o700);
  const db = new Db(config.data_dir, dbFile, { version: config.version });
  const identity = loadOrCreateIdentity(join(config.data_dir, 'keys'), 'core.pem');
  keepPrivate(join(config.data_dir, 'keys'), 0o700);
  core = { config, db, identity, started_at: Date.now(), jwt_secret: sessionKey(config.data_dir) };
  return core;
}

export function setIdentity(id: Identity) {
  core.identity = id;
}
