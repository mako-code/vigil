/**
 * Vigil's own secret manager, the store (1.0). No permission is asked here: modules/secrets-api.ts asks who may, and
 * secrets.ts (the Interpolator) asks who may use.
 *
 *   an environment     `base` (what every other falls back to) and the ones an admin makes (`production`…). Each has
 *                      its own data key: 32 random bytes, kept sealed with the vault key (purpose
 *                      `secret-env-dek:<id>`). Only data keys are held in memory, never an opened value.
 *   a secret           a name in a folder (`/shop/payments` + `STRIPE_KEY`), secret or plain.
 *   a version          one value of it for an environment, or for one server or swarm (an override, always kept with
 *                      `base`). A secret's value is `v2.<data key id>.<iv ‖ ciphertext ‖ tag>` (AES-256-GCM), bound to
 *                      its secret, environment, target and version number, so a blob moved to another row does not
 *                      open there; a plain one is kept as typed. Its digest is a keyed hash: two versions compare
 *                      without being opened, and the database alone says nothing about a value.
 *   a change           what one person did at once: the versions it wrote, or (a protected environment) a draft kept
 *                      sealed until someone applies it.
 *
 * Nothing is ever rewritten: a rollback, a revert and a restore write new versions. Rotating the vault key seals the
 * data keys again and touches no version; RotateEnvironmentKey seals one environment's versions under a new data key;
 * deleting an environment destroys its data key, and what it sealed with it.
 *
 * A data key no vault key here opens (a backup restored without its vault key) is replaced at start and kept beside
 * the new one, still sealed (`secret_keys_kept`): what it sealed is named until it is entered again, and opens again
 * once the vault key is back.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ResourceType, SecretGenerator, SecretRotation, User } from '@vigil/shared';
import {
  BASE_ENV,
  normSecretPath,
  SECRET_ENV_SLUG,
  SECRET_GENERATORS,
  SECRET_NAME,
  secretKey,
  secretSearchPaths,
  splitSecretRef,
} from '@vigil/shared';
import { core } from './core.ts';
import { json, newId } from './db.ts';
import { HttpError } from './users.ts';
import { openStored as vaultOpen, sealStored as vaultSeal, storedOpens } from './vault.ts';
import { log } from './log.ts';

// ------------------------------------------------------------------ rows
export interface SecretEnv {
  id: string;
  slug: string;
  name: string;
  position: number;
  protected: boolean;
  data_key_id: string;
  created_at: number;
  updated_at: number;
}
export interface SecretRow {
  id: string;
  path: string;
  name: string;
  is_secret: boolean;
  description: string;
  generator: Partial<SecretGenerator>;
  rotation: Partial<SecretRotation>;
  rotated_at: number;
  created_at: number;
  created_by: string;
  updated_at: number;
  deleted_at: number | null;
}
type StoredTarget = '' | 'Server' | 'Swarm';
export interface VersionRow {
  id: string;
  secret_id: string;
  env_id: string;
  target_type: StoredTarget;
  target_id: string;
  version: number;
  value: string;
  sealed: number;
  digest: string;
  removed: number;
  created_at: number;
  created_by: string;
  change_id: string;
  superseded_at: number | null;
}
export type ChangeSource =
  'ui' | 'api' | 'cli' | 'sync' | 'rotation' | 'ci_oidc' | 'restore' | 'rollback' | 'revert' | 'generate' | 'import';
export type ChangeStatus = 'applied' | 'pending' | 'rejected' | 'withdrawn';
/** One line of a change: which value it wrote (never the value). */
export interface ChangeMeta {
  secret_id: string;
  path: string;
  name: string;
  target_type: StoredTarget;
  target_id: string;
  kind: 'set' | 'remove';
  /** the version it wrote (0 while the change waits) */
  version: number;
  /** the version that was current when it was asked for (0: none) */
  prev_version: number;
  /** the keyed digest of what it wrote ('' for a removal, and while it waits) */
  digest: string;
  /** the name was a plain value and this change makes it a secret, its earlier versions with it */
  made_secret?: boolean;
  /** what Core's own change does, by its code (the same on every line of the change): see ChangeNote */
  note?: ChangeNote;
}
/**
 * What a change Core makes for someone does, as a code with its values that the UI words in the reader's language
 * (never English kept as its comment): back to a version of a name (a rollback), every value of an earlier change put
 * back as it was before it (a revert, `of` its time), an environment back as it was at a moment or a snapshot (a restore).
 */
export type ChangeNote =
  { code: 'rollback'; version: number } | { code: 'revert'; of: number } | { code: 'restore'; at?: number; snapshot?: string };
export interface ChangeRow {
  id: string;
  ts: number;
  user_id: string;
  env_id: string;
  summary: string;
  status: ChangeStatus;
  draft_digest: string;
  items: ChangeMeta[];
  comment: string;
  approval_id: string | null;
  applied_at: number | null;
  applied_by: string;
  source: ChangeSource;
}
/** What someone asks to change: one value of one name. */
export interface ChangeItem {
  path: string;
  name: string;
  /** an override for one server or swarm (base environment only) */
  target?: { type: 'Server' | 'Swarm'; id: string };
  value?: string;
  remove?: boolean;
  /**
   * `true`: the value is a secret, so a name that is plain is made one first. `false` keeps a new name plain (it never
   * opens one that is a secret). Left out: a new name is a secret, any other stays what it is.
   */
  is_secret?: boolean;
  description?: string;
  /** for a name this change makes: how its later values are generated */
  generator?: Partial<SecretGenerator>;
}

/** A value at most this long (a certificate chain or a key file fits; a database dump does not). */
export const SECRET_VALUE_MAX = 64 * 1024;
const now = () => Date.now();

// ------------------------------------------------------------------ keys
interface Dek {
  key: Buffer;
  key_id: string;
}
/** Data keys by environment id: the only thing of a secret this process keeps. */
const deks = new Map<string, Dek>();
const dekPurpose = (env_id: string) => `secret-env-dek:${env_id}`;
const DIGEST_KV = 'secret_digest_key';
const DIGEST_PURPOSE = 'secret-digest-key';
let digestKey: Buffer | null = null;

function newDek(env_id: string): { sealed: string; dek: Dek } {
  const key = randomBytes(32);
  const dek = { key, key_id: randomBytes(6).toString('hex') };
  return { sealed: vaultSeal(key.toString('base64'), dekPurpose(env_id)), dek };
}

function dekOf(env_id: string): Dek {
  const hit = deks.get(env_id);
  if (hit) return hit;
  const row = core.db.get<{ data_key: string; data_key_id: string }>(
    'SELECT data_key, data_key_id FROM secret_environments WHERE id = ?',
    env_id,
  );
  if (!row) throw new HttpError(410, { code: 'err.secrets.environmentIsGone' });
  const key = Buffer.from(vaultOpen(row.data_key, dekPurpose(env_id)), 'base64');
  if (key.length !== 32) throw new HttpError(500, { code: 'err.secrets.dataKeyUnreadable' });
  const dek = { key, key_id: row.data_key_id };
  deks.set(env_id, dek);
  return dek;
}

/** The keys that were replaced because no vault key opened them, as they were sealed. */
interface KeptKeys {
  data: { env_id: string; key_id: string; sealed: string }[];
  digest: string[];
}
const KEPT_KV = 'secret_keys_kept';
const keptKeys = (): KeptKeys => core.db.kvGet<KeptKeys>(KEPT_KV) ?? { data: [], digest: [] };
/** Kept data keys that opened, by environment and key id. */
const keptDeks = new Map<string, Dek>();
const keyIdOf = (stored: string) => /^v2\.([0-9a-f]+)\./.exec(stored)?.[1] ?? '';

/** The data key that sealed this value: the environment's, or a kept one that opens again. Undefined when it is gone. */
function dekFor(env_id: string, stored: string): Dek | undefined {
  const cur = dekOf(env_id);
  const key_id = keyIdOf(stored);
  if (!key_id || key_id === cur.key_id) return cur;
  const hit = keptDeks.get(`${env_id}:${key_id}`);
  if (hit) return hit;
  const kept = keptKeys().data.find((k) => k.env_id === env_id && k.key_id === key_id);
  // (a blob moved here from another environment names a key this one never had: it does not open, as before)
  if (!kept) return cur;
  if (!storedOpens(kept.sealed, dekPurpose(env_id))) return undefined;
  const dek = { key: Buffer.from(vaultOpen(kept.sealed, dekPurpose(env_id)), 'base64'), key_id };
  keptDeks.set(`${env_id}:${key_id}`, dek);
  return dek;
}

/**
 * At start: every data key and the digest key that no vault key here opens is replaced, so values can be entered again.
 * The old one is kept as it was sealed; one kept before that opens now takes its place again. How many were replaced.
 */
export function replaceLostSecretKeys(): number {
  const envs = core.db.all<{ id: string; data_key: string; data_key_id: string }>(
    'SELECT id, data_key, data_key_id FROM secret_environments',
  );
  const lost = envs.filter((e) => !storedOpens(e.data_key, dekPurpose(e.id)));
  const digest = core.db.kvGet<string>(DIGEST_KV);
  const digestLost = !!digest && !storedOpens(digest, DIGEST_PURPOSE);
  if (!lost.length && !digestLost) return 0;
  const kept = keptKeys();
  core.db.tx(() => {
    for (const e of lost) {
      const back = kept.data.find((k) => k.env_id === e.id && storedOpens(k.sealed, dekPurpose(e.id)));
      const { sealed, dek } = newDek(e.id);
      const next = back ?? { sealed, key_id: dek.key_id };
      kept.data = [...kept.data.filter((k) => k !== back), { env_id: e.id, key_id: e.data_key_id, sealed: e.data_key }];
      core.db.run('UPDATE secret_environments SET data_key = ?, data_key_id = ? WHERE id = ?', next.sealed, next.key_id, e.id);
    }
    if (digestLost) {
      const back = kept.digest.find((d) => storedOpens(d, DIGEST_PURPOSE));
      kept.digest = [...kept.digest.filter((d) => d !== back), digest];
      core.db.kvSet(DIGEST_KV, back ?? vaultSeal(randomBytes(32).toString('base64'), DIGEST_PURPOSE));
    }
    core.db.kvSet(KEPT_KV, kept);
  });
  forgetSecretKeys();
  return lost.length + (digestLost ? 1 : 0);
}

/** A secret whose current value does not open: its key, the environment, and the server or swarm of an override. */
export interface UnopenedSecret {
  key: string;
  env: string;
  target?: string;
}
/**
 * Every current value no vault key here opens, by name. `all` reads another store than Core's own (a backup about to be
 * restored: modules/core-backup.ts).
 */
export function unopenedSecrets(all: <T>(q: string) => T[] = (q) => core.db.all(q)): UnopenedSecret[] {
  const sealed = new Map<string, boolean>();
  const add = (env_id: string, key_id: string, blob: string) => sealed.set(`${env_id}:${key_id}`, storedOpens(blob, dekPurpose(env_id)));
  for (const e of all<{ id: string; data_key: string; data_key_id: string }>('SELECT id, data_key, data_key_id FROM secret_environments'))
    add(e.id, e.data_key_id, e.data_key);
  for (const r of all<{ value: string }>(`SELECT value FROM kv WHERE key = '${KEPT_KV}'`))
    for (const k of json<Partial<KeptKeys>>(r.value, {}).data ?? []) add(k.env_id, k.key_id, k.sealed);
  if (![...sealed.values()].includes(false)) return [];
  return all<{ path: string; name: string; env_id: string; slug: string; target: string | null; value: string }>(
    `SELECT s.path, s.name, v.env_id, e.slug, COALESCE(r.name, v.target_id) AS target, v.value
       FROM secret_versions v JOIN secrets s ON s.id = v.secret_id JOIN secret_environments e ON e.id = v.env_id
       LEFT JOIN resources r ON r.id = v.target_id
      WHERE v.superseded_at IS NULL AND v.removed = 0 AND v.sealed = 1 AND s.deleted_at IS NULL
      ORDER BY s.path, s.name COLLATE NOCASE, e.position`,
  )
    .filter((v) => sealed.get(`${v.env_id}:${keyIdOf(v.value)}`) === false)
    .map((v) => ({ key: secretKey(v.path, v.name), env: v.slug, ...(v.target ? { target: v.target } : {}) }));
}

/** For tests, and after anything that replaces keys under this process: every data key is read again when next needed. */
export function forgetSecretKeys() {
  deks.clear();
  keptDeks.clear();
  digestKey = null;
}
/** How many data keys this process holds now (for tests: a deleted environment's is not among them). */
export const heldSecretKeys = () => [...deks.keys()];

function digestKeyNow(): Buffer {
  if (digestKey) return digestKey;
  const stored = core.db.kvGet<string>(DIGEST_KV);
  if (stored) digestKey = Buffer.from(vaultOpen(stored, DIGEST_PURPOSE), 'base64');
  else {
    digestKey = randomBytes(32);
    core.db.kvSet(DIGEST_KV, vaultSeal(digestKey.toString('base64'), DIGEST_PURPOSE));
  }
  return digestKey;
}
/**
 * A value's digest: a keyed hash over the secret's id and the value. The same value under two names gives two
 * digests (a reader of digests never learns that two secrets are equal); two versions of one secret compare.
 */
export const digestOf = (secret_id: string, value: string) =>
  createHmac('sha256', digestKeyNow()).update(`${secret_id}\u0000${value}`).digest('hex');
const draftDigest = (change_id: string, text: string, key = digestKeyNow()) =>
  createHmac('sha256', key).update(`draft\u0000${change_id}\u0000${text}`).digest('hex');
/** The digest key, and those kept from before that open again (a draft that waited since then is checked with its own). */
const digestKeys = () => [
  digestKeyNow(),
  ...keptKeys()
    .digest.filter((d) => storedOpens(d, DIGEST_PURPOSE))
    .map((d) => Buffer.from(vaultOpen(d, DIGEST_PURPOSE), 'base64')),
];

function sealWith(dek: Dek, plain: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', dek.key, iv);
  c.setAAD(Buffer.from(`vigil:secret:${aad}`));
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v2.${dek.key_id}.${Buffer.concat([iv, body, c.getAuthTag()]).toString('base64url')}`;
}
function openWith(dek: Dek, stored: string, aad: string): string {
  const m = /^v2\.([0-9a-f]+)\.([A-Za-z0-9_-]+)$/.exec(stored);
  if (!m) throw new HttpError(500, { code: 'err.secrets.valueIsNotSealed' });
  const raw = Buffer.from(m[2], 'base64url');
  if (m[1] !== dek.key_id || raw.length < 28) throw new HttpError(500, { code: 'err.secrets.valueDoesNotOpen' });
  const d = createDecipheriv('aes-256-gcm', dek.key, raw.subarray(0, 12));
  d.setAAD(Buffer.from(`vigil:secret:${aad}`));
  d.setAuthTag(raw.subarray(raw.length - 16));
  try {
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
  } catch {
    throw new HttpError(500, { code: 'err.secrets.valueDoesNotOpen' });
  }
}
const versionAad = (v: Pick<VersionRow, 'secret_id' | 'env_id' | 'target_type' | 'target_id' | 'version'>) =>
  `${v.secret_id}:${v.env_id}:${v.target_type}:${v.target_id}:v${v.version}`;

/** A version's value as typed: opened with its environment's data key for this one use (nothing keeps it). */
export function openVersion(v: VersionRow): string {
  if (v.removed) return '';
  if (!v.sealed) return v.value;
  const dek = dekFor(v.env_id, v.value);
  if (!dek) {
    const s = secretById(v.secret_id);
    throw new HttpError(409, { code: 'err.secrets.valueKeyIsGone', params: { key: s ? secretKey(s.path, s.name) : v.secret_id } });
  }
  return openWith(dek, v.value, versionAad(v));
}
/** Whether a version's data key is here. One that is not is entered again; it never stands in the way of the others. */
export const versionOpens = (v: VersionRow) => !v.sealed || !!v.removed || !!dekFor(v.env_id, v.value);

/**
 * Rotating the vault key (modules/vault-rotate.ts): the data keys and the digest key sealed again, in the caller's
 * transaction. No version is touched: as many rows as there are environments, however many values they hold.
 */
export function resealSecretKeys(re: (stored: string, purpose: string) => string): number {
  let n = 0;
  for (const e of core.db.all<{ id: string; data_key: string }>('SELECT id, data_key FROM secret_environments')) {
    const next = re(e.data_key, dekPurpose(e.id));
    if (next !== e.data_key) {
      core.db.run('UPDATE secret_environments SET data_key = ? WHERE id = ?', next, e.id);
      n++;
    }
  }
  const dk = core.db.kvGet<string>(DIGEST_KV);
  if (dk) {
    const next = re(dk, DIGEST_PURPOSE);
    if (next !== dk) core.db.kvSet(DIGEST_KV, next);
  }
  const kept = keptKeys();
  if (kept.data.length || kept.digest.length)
    core.db.kvSet(KEPT_KV, {
      data: kept.data.map((k) => ({ ...k, sealed: re(k.sealed, dekPurpose(k.env_id)) })),
      digest: kept.digest.map((d) => re(d, DIGEST_PURPOSE)),
    } satisfies KeptKeys);
  return n;
}

// ------------------------------------------------------------------ environments
interface EnvDbRow {
  id: string;
  slug: string;
  name: string;
  position: number;
  protected: number;
  data_key_id: string;
  created_at: number;
  updated_at: number;
}
const ENV_COLS = 'id, slug, name, position, protected, data_key_id, created_at, updated_at';
const toEnv = (r: EnvDbRow): SecretEnv => ({ ...r, protected: !!r.protected });

/** The base environment is made when first asked for (a fresh install has it from its first read). */
function ensureBase() {
  if (core.db.get('SELECT 1 AS x FROM secret_environments WHERE id = ?', BASE_ENV)) return;
  const { sealed, dek } = newDek(BASE_ENV);
  const t = now();
  core.db.run(
    'INSERT OR IGNORE INTO secret_environments (id, slug, name, position, protected, data_key, data_key_id, created_at, updated_at) VALUES (?, ?, ?, 0, 0, ?, ?, ?, ?)',
    BASE_ENV,
    BASE_ENV,
    'Base',
    sealed,
    dek.key_id,
    t,
    t,
  );
  deks.delete(BASE_ENV);
}

/** Every environment, the base one first, then in the order an admin gave them. */
export function listEnvs(): SecretEnv[] {
  ensureBase();
  return core.db
    .all<EnvDbRow>(`SELECT ${ENV_COLS} FROM secret_environments ORDER BY (id = 'base') DESC, position, name COLLATE NOCASE`)
    .map(toEnv);
}
export function findEnv(ref: string | undefined | null): SecretEnv | undefined {
  ensureBase();
  const k = !ref ? BASE_ENV : String(ref);
  const r = core.db.get<EnvDbRow>(`SELECT ${ENV_COLS} FROM secret_environments WHERE slug = ? OR id = ?`, k, k);
  return r ? toEnv(r) : undefined;
}
/** An environment by its slug (`''` and `base` are the base one). */
export function envOf(ref: string | undefined | null): SecretEnv {
  const e = findEnv(ref);
  if (!e) throw new HttpError(404, { code: 'err.secrets.noEnvironment', params: { env: String(ref ?? '') } });
  return e;
}
export const baseEnv = () => envOf(BASE_ENV);

const slugOf = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|(?<!-)-+$/g, '')
    .slice(0, 40);

export function createEnv(o: { name?: string; slug?: string; protected?: boolean; position?: number }): SecretEnv {
  ensureBase();
  const name = String(o.name ?? '').trim();
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e]/.test(name))
    throw new HttpError(400, { code: 'err.secrets.environmentNeedsAName' });
  const slug = String(o.slug ?? '').trim() || slugOf(name);
  if (!SECRET_ENV_SLUG.test(slug) || slug === BASE_ENV) throw new HttpError(400, { code: 'err.secrets.environmentSlug' });
  if (core.db.get('SELECT 1 AS x FROM secret_environments WHERE slug = ? OR id = ? OR name = ? COLLATE NOCASE', slug, slug, name))
    throw new HttpError(409, { code: 'err.secrets.environmentExists', params: { name } });
  const id = newId();
  const { sealed, dek } = newDek(id);
  const t = now();
  const position = Number.isInteger(o.position)
    ? Number(o.position)
    : (core.db.get<{ m: number | null }>('SELECT MAX(position) AS m FROM secret_environments')?.m ?? 0) + 1;
  core.db.run(
    'INSERT INTO secret_environments (id, slug, name, position, protected, data_key, data_key_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    slug,
    name,
    position,
    o.protected ? 1 : 0,
    sealed,
    dek.key_id,
    t,
    t,
  );
  return envOf(id);
}

export function updateEnv(env: SecretEnv, o: { name?: string; protected?: boolean; position?: number }): SecretEnv {
  if (o.name !== undefined) {
    const name = String(o.name).trim();
    if (!name || name.length > 60) throw new HttpError(400, { code: 'err.secrets.environmentNeedsAName' });
    if (core.db.get('SELECT 1 AS x FROM secret_environments WHERE name = ? COLLATE NOCASE AND id != ?', name, env.id))
      throw new HttpError(409, { code: 'err.secrets.environmentExists', params: { name } });
    core.db.run('UPDATE secret_environments SET name = ? WHERE id = ?', name, env.id);
  }
  if (o.protected !== undefined) core.db.run('UPDATE secret_environments SET protected = ? WHERE id = ?', o.protected ? 1 : 0, env.id);
  if (o.position !== undefined && Number.isInteger(o.position))
    core.db.run('UPDATE secret_environments SET position = ? WHERE id = ?', o.position, env.id);
  core.db.run('UPDATE secret_environments SET updated_at = ? WHERE id = ?', now(), env.id);
  return envOf(env.id);
}

/**
 * An environment deleted: its data key is destroyed first (the row, and this process's copy), so every value it
 * sealed is unreadable from that moment, here and in any copy of the versions; then its versions, drafts, snapshots
 * and uses go. secure_delete is on and the WAL is emptied, so the sealed key is in neither file afterwards. A backup
 * made before still holds the sealed key: it is as readable as the vault key it was sealed with.
 */
export function deleteEnv(env: SecretEnv): { versions: number; secrets: number } {
  if (env.id === BASE_ENV) throw new HttpError(400, { code: 'err.secrets.baseStays' });
  const counts = core.db.get<{ v: number; s: number }>(
    'SELECT COUNT(*) AS v, COUNT(DISTINCT secret_id) AS s FROM secret_versions WHERE env_id = ?',
    env.id,
  ) ?? { v: 0, s: 0 };
  core.db.tx(() => {
    core.db.run('DELETE FROM secret_environments WHERE id = ?', env.id);
    dropKeptKeys(env.id);
    core.db.run('DELETE FROM secret_versions WHERE env_id = ?', env.id);
    // every value it held is gone: so is what was handed out from one of them
    for (const f of valueEndedListeners) f({ env_id: env.id, why: 'environment_deleted', at: now() });
    core.db.run(
      "UPDATE secret_changes SET draft = '', status = CASE WHEN status = 'pending' THEN 'withdrawn' ELSE status END WHERE env_id = ?",
      env.id,
    );
    core.db.run('DELETE FROM secret_snapshots WHERE env_id = ?', env.id);
    core.db.run('DELETE FROM secret_uses WHERE env_id = ?', env.id);
    dropGoneRotationEnvs();
    core.db.run(
      'INSERT INTO secret_changes (id, ts, user_id, env_id, summary, status, applied_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      newId(),
      now(),
      'System',
      env.id,
      `The environment ${env.name} was deleted: its data key was destroyed, and ${counts.v} version${counts.v === 1 ? '' : 's'} of ${counts.s} secret${counts.s === 1 ? '' : 's'} with it`,
      'applied',
      now(),
      'api',
    );
  });
  const held = deks.get(env.id);
  if (held) held.key.fill(0);
  deks.delete(env.id);
  keptDeks.clear();
  core.db.checkpoint();
  return { versions: counts.v, secrets: counts.s };
}

/**
 * A rotation names the environments it writes: one that is gone leaves it. A rotation that named only gone ones stops
 * (naming none means every environment, which nobody asked for). Called as an environment is deleted, and at start for
 * those Vigil 1.1.3 and older left.
 */
export function dropGoneRotationEnvs() {
  const slugs = new Set(listEnvs().map((e) => e.slug));
  for (const r of core.db.all<{ id: string; rotation: string }>("SELECT id, rotation FROM secrets WHERE rotation != '{}'")) {
    const rotation = json<Partial<SecretRotation>>(r.rotation, {});
    const envs = (rotation.envs ?? []).filter((e) => slugs.has(e || BASE_ENV));
    if (envs.length === (rotation.envs ?? []).length) continue;
    core.db.run('UPDATE secrets SET rotation = ? WHERE id = ?', JSON.stringify(envs.length ? { ...rotation, envs } : {}), r.id);
  }
}

/** The kept data keys of an environment that seal nothing any more go (all of them once the environment is gone). */
function dropKeptKeys(env_id: string) {
  const kept = keptKeys();
  if (!kept.data.some((k) => k.env_id === env_id)) return;
  const used = new Set(
    core.db.get('SELECT 1 AS x FROM secret_environments WHERE id = ?', env_id)
      ? core.db
          .all<{ value: string }>(
            "SELECT value FROM secret_versions WHERE env_id = ? AND sealed = 1 UNION ALL SELECT draft AS value FROM secret_changes WHERE env_id = ? AND draft != ''",
            env_id,
            env_id,
          )
          .map((v) => keyIdOf(v.value))
      : [],
  );
  core.db.kvSet(KEPT_KV, { ...kept, data: kept.data.filter((k) => k.env_id !== env_id || used.has(k.key_id)) } satisfies KeptKeys);
}

/**
 * One environment's values sealed again under a new data key (after its key may have leaked): every version, in one
 * transaction, each still bound to its own row. The old key is gone with the transaction. A version whose data key is
 * not here (openVersion) stays as it is.
 */
export function rotateEnvKey(env: SecretEnv): number {
  const old = dekOf(env.id);
  const next = newDek(env.id);
  let n = 0;
  core.db.tx(() => {
    for (const v of core.db.all<VersionRow>('SELECT * FROM secret_versions WHERE env_id = ? AND sealed = 1 AND removed = 0', env.id)) {
      if (!versionOpens(v)) continue;
      core.db.run('UPDATE secret_versions SET value = ? WHERE id = ?', sealWith(next.dek, openVersion(v), versionAad(v)), v.id);
      n++;
    }
    for (const c of core.db.all<{ id: string; draft: string }>(
      "SELECT id, draft FROM secret_changes WHERE env_id = ? AND draft != ''",
      env.id,
    )) {
      const dek = dekFor(env.id, c.draft);
      if (!dek) continue;
      core.db.run(
        'UPDATE secret_changes SET draft = ? WHERE id = ?',
        sealWith(next.dek, openWith(dek, c.draft, `draft:${c.id}`), `draft:${c.id}`),
        c.id,
      );
    }
    core.db.run(
      'UPDATE secret_environments SET data_key = ?, data_key_id = ?, updated_at = ? WHERE id = ?',
      next.sealed,
      next.dek.key_id,
      now(),
      env.id,
    );
    dropKeptKeys(env.id);
  });
  old.key.fill(0);
  keptDeks.clear();
  deks.set(env.id, next.dek);
  // the old sealed key and the old blobs leave both files (secure_delete is on)
  core.db.compact();
  return n;
}

// ------------------------------------------------------------------ secrets
interface SecretDbRow extends Omit<SecretRow, 'is_secret' | 'generator' | 'rotation'> {
  is_secret: number;
  generator: string;
  rotation: string;
}
const toSecret = (r: SecretDbRow): SecretRow => ({
  ...r,
  is_secret: !!r.is_secret,
  generator: json<Partial<SecretGenerator>>(r.generator, {}),
  rotation: json<Partial<SecretRotation>>(r.rotation, {}),
});

export function findSecret(path: string, name: string, o: { deleted?: boolean } = {}): SecretRow | undefined {
  const r = core.db.get<SecretDbRow>(
    `SELECT * FROM secrets WHERE path = ? AND name = ?${o.deleted ? '' : ' AND deleted_at IS NULL'}`,
    path,
    name,
  );
  return r ? toSecret(r) : undefined;
}
export function secretById(id: string): SecretRow | undefined {
  const r = core.db.get<SecretDbRow>('SELECT * FROM secrets WHERE id = ?', id);
  return r ? toSecret(r) : undefined;
}
/** A secret by its folder and name, or by its id. */
export function secretOf(p: { path?: unknown; name?: unknown; id?: unknown }): SecretRow {
  if (p.id) {
    const s = secretById(String(p.id));
    if (s && !s.deleted_at) return s;
    throw new HttpError(404, { code: 'err.secrets.noSecret', params: { key: String(p.id) } });
  }
  const path = pathOf(p.path);
  const name = String(p.name ?? '');
  const s = findSecret(path, name);
  if (!s) throw new HttpError(404, { code: 'err.secrets.noSecret', params: { key: secretKey(path, name) } });
  return s;
}
/** A folder as it is kept, or the refusal that says why it is not one. */
export function pathOf(path: unknown): string {
  try {
    return normSecretPath(path);
  } catch (e) {
    throw new HttpError(400, { code: 'err.secrets.folder', params: { why: (e as Error).message } });
  }
}
export function nameOf(name: unknown): string {
  const n = String(name ?? '');
  if (!SECRET_NAME.test(n) || n.length > 120) throw new HttpError(400, { code: 'err.secrets.name' });
  return n;
}

/** Every secret (not the deleted), by folder then name; `path` alone is one folder, with `recursive` all under it. */
export function listSecrets(o: { path?: string; recursive?: boolean } = {}): SecretRow[] {
  const all = core.db.all<SecretDbRow>('SELECT * FROM secrets WHERE deleted_at IS NULL ORDER BY path, name COLLATE NOCASE').map(toSecret);
  if (!o.path) return all;
  const p = o.path;
  return all.filter((s) => s.path === p || (o.recursive && (p === '/' || s.path.startsWith(`${p}/`))));
}

export function currentVersion(secret_id: string, env_id: string, target_type = '', target_id = ''): VersionRow | undefined {
  return core.db.get<VersionRow>(
    'SELECT * FROM secret_versions WHERE secret_id = ? AND env_id = ? AND target_type = ? AND target_id = ? AND superseded_at IS NULL',
    secret_id,
    env_id,
    target_type,
    target_id,
  );
}
/** Every current value of a secret, in any environment and for any server or swarm. */
export function currentVersions(secret_id: string): VersionRow[] {
  return core.db.all<VersionRow>('SELECT * FROM secret_versions WHERE secret_id = ? AND superseded_at IS NULL AND removed = 0', secret_id);
}

export type ListedVersion = Pick<
  VersionRow,
  'secret_id' | 'env_id' | 'target_type' | 'target_id' | 'version' | 'digest' | 'created_at' | 'created_by'
> & {
  username: string | null;
  plain: string | null;
};

/** Only the rows in this listing, with the author's display name and no sealed data. */
export function listedVersions(ids: string[]) {
  const rows = core.db.all<ListedVersion>(
    `SELECT v.secret_id, v.env_id, v.target_type, v.target_id, v.version, v.digest, v.created_at, v.created_by, u.username,
            CASE WHEN v.sealed = 0 THEN v.value END AS plain
       FROM secret_versions v LEFT JOIN users u ON u.id = v.created_by
      WHERE v.secret_id IN (SELECT value FROM json_each(?))
        AND v.superseded_at IS NULL AND v.removed = 0`,
    JSON.stringify(ids),
  );
  return Map.groupBy(rows, (v) => v.secret_id);
}
export function listVersions(secret_id: string, env_id?: string, target?: { type: string; id: string }): VersionRow[] {
  const where = ['secret_id = ?'];
  const args: unknown[] = [secret_id];
  if (env_id) {
    where.push('env_id = ?');
    args.push(env_id);
  }
  if (target) {
    where.push('target_type = ? AND target_id = ?');
    args.push(target.type, target.id);
  }
  return core.db.all<VersionRow>(
    `SELECT * FROM secret_versions WHERE ${where.join(' AND ')} ORDER BY env_id, target_type, target_id, version DESC`,
    ...args,
  );
}

/** The environments that hold a value of a secret, now or in its history. */
export const envsWithValues = (s: SecretRow): SecretEnv[] => {
  const ids = new Set(listVersions(s.id).flatMap((v) => (v.removed ? [] : [v.env_id])));
  return listEnvs().filter((e) => ids.has(e.id));
};

export function versionOf(secret_id: string, env_id: string, version: number, target_type = '', target_id = ''): VersionRow | undefined {
  return core.db.get<VersionRow>(
    'SELECT * FROM secret_versions WHERE secret_id = ? AND env_id = ? AND target_type = ? AND target_id = ? AND version = ?',
    secret_id,
    env_id,
    target_type,
    target_id,
    version,
  );
}

// ------------------------------------------------------------------ looking a reference up
export interface Lookup {
  secret: SecretRow;
  version: VersionRow;
  /** where the value comes from */
  source: 'override' | 'env' | 'base';
  /** the environment that holds it (the base one for an override and a base value) */
  env_id: string;
}
export interface LookupContext {
  /** the environment's id (`base`: base values only) */
  env_id: string;
  /** the folder a bare name is looked for in first */
  path: string;
  /** the server and swarm the work runs on, most specific first */
  scopes: { type: string; id: string }[];
}

/** The environment's own value of a secret (never the base one's, never a server's). */
function ownValue(secret: SecretRow, env_id: string): Lookup | undefined {
  const v = currentVersion(secret.id, env_id);
  return v && !v.removed ? { secret, version: v, source: 'env', env_id } : undefined;
}
/** A context that reads a protected environment (the base one is never protected). */
const readsProtected = (ctx: LookupContext) => !!ctx.env_id && ctx.env_id !== BASE_ENV && !!findEnv(ctx.env_id)?.protected;

/**
 * One secret's value in a context: the server's or swarm's own, then the environment's, then the base one.
 *
 * A protected environment's own value comes first. A server's own value lives in the base environment,
 * where nothing waits for approval: read before the environment's, whoever may write the base one would set what
 * production runs with.
 */
export function valueIn(secret: SecretRow, ctx: LookupContext): Lookup | undefined {
  const guarded = readsProtected(ctx);
  if (guarded) {
    const own = ownValue(secret, ctx.env_id);
    if (own) return own;
  }
  for (const s of ctx.scopes) {
    if (!s?.id) continue;
    const v = currentVersion(secret.id, BASE_ENV, s.type, s.id);
    if (v && !v.removed) return { secret, version: v, source: 'override', env_id: BASE_ENV };
  }
  if (!guarded && ctx.env_id && ctx.env_id !== BASE_ENV) {
    const own = ownValue(secret, ctx.env_id);
    if (own) return own;
  }
  const v = currentVersion(secret.id, BASE_ENV);
  if (v && !v.removed) return { secret, version: v, source: 'base', env_id: BASE_ENV };
  return undefined;
}

/**
 * What `${{ secrets.ref }}` names in a context. A key (`/shop/KEY`) is that folder's and no other; a bare name is the nearest
 * one with a value here: the context's folder, then each folder above it.
 *
 * In a protected environment, the nearest folder where the environment itself has a value comes before
 * any folder that has only a base value: a name made in a nearer folder of the base environment takes no approved
 * value's place.
 */
export function lookup(ref: string, ctx: LookupContext): Lookup | undefined {
  const r = splitSecretRef(ref);
  const paths = r.path !== null ? [r.path] : secretSearchPaths(ctx.path || '/');
  const found = paths.map((p) => findSecret(p, r.name)).filter((s): s is SecretRow => !!s);
  if (readsProtected(ctx)) {
    for (const s of found) {
      const own = ownValue(s, ctx.env_id);
      if (own) return own;
    }
  }
  for (const s of found) {
    const hit = valueIn(s, ctx);
    if (hit) return hit;
  }
  return undefined;
}

// ------------------------------------------------------------------ changes
interface ChangeDbRow extends Omit<ChangeRow, 'items'> {
  items: string;
  draft: string;
}
const CHANGE_COLS = 'id, ts, user_id, env_id, summary, status, draft_digest, items, comment, approval_id, applied_at, applied_by, source';
const toChange = (r: Omit<ChangeDbRow, 'draft'>): ChangeRow => ({ ...r, items: json<ChangeMeta[]>(r.items, []) });

export function getChange(id: string): ChangeRow | undefined {
  const r = core.db.get<ChangeDbRow>(`SELECT ${CHANGE_COLS} FROM secret_changes WHERE id = ?`, id);
  return r ? toChange(r) : undefined;
}
export function listChanges(
  o: {
    env_id?: string;
    status?: ChangeStatus;
    secret_id?: string;
    limit?: number;
    before?: number;
    /** only those it holds for: read on past the others until the limit is filled */
    only?: (c: ChangeRow) => boolean;
  } = {},
): ChangeRow[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (o.env_id) {
    where.push('env_id = ?');
    args.push(o.env_id);
  }
  if (o.status) {
    where.push('status = ?');
    args.push(o.status);
  }
  if (o.before) {
    where.push('ts < ?');
    args.push(o.before);
  }
  const limit = Math.min(Math.max(Number(o.limit) || 100, 1), 500);
  const out: ChangeRow[] = [];
  for (const r of core.db.iterate<ChangeDbRow>(
    `SELECT ${CHANGE_COLS} FROM secret_changes ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC, id DESC`,
    ...args,
  )) {
    const c = toChange(r);
    if (o.secret_id && !c.items.some((i) => i.secret_id === o.secret_id)) continue;
    if (o.only && !o.only(c)) continue;
    if (out.push(c) >= limit) break;
  }
  return out;
}

/**
 * Whether a change is applied now or waits. The default: a protected environment's changes wait. The approvals
 * engine sets the gate (`setSecretChangeGate`: a break-glass window lets its person's changes through), and is told of
 * every change that waits (`onSecretChangePending`) so it opens its request and notes it (`noteChangeApproval`); once
 * approved it calls `applyPendingChange` with the digest the approval was on.
 */
export type ChangeGate = (o: { env: SecretEnv; user: User; source: ChangeSource; items: ChangeMeta[] }) => 'apply' | 'pending';
let gate: ChangeGate = ({ env }) => (env.protected ? 'pending' : 'apply');
export const setSecretChangeGate = (g: ChangeGate) => void (gate = g);
const pendingListeners: ((c: ChangeRow, by: User) => void)[] = [];
export const onSecretChangePending = (f: (c: ChangeRow, by: User) => void) => void pendingListeners.push(f);
const appliedListeners: ((c: ChangeRow, by: User) => void)[] = [];
/** After a change is applied (its transaction done): the change notice, the audit event. */
export const onSecretChangeApplied = (f: (c: ChangeRow, by: User) => void) => void appliedListeners.push(f);
export function noteChangeApproval(change_id: string, approval_id: string) {
  core.db.run('UPDATE secret_changes SET approval_id = ? WHERE id = ?', approval_id, change_id);
}

// ------------------------------------------------------------------ a value that is no longer what it was
/**
 * A secret's own value in an environment was replaced, removed or rolled back (`writeItem`), or the environment was
 * deleted with every value in it (`deleteEnv`; no `secret_id`). Told inside that change's transaction, so what hangs
 * on the value ends with it or the change does not happen: the share links made from it (modules/secret-shares.ts). A server's or a swarm's override is another value and tells nobody.
 */
export interface ValueEnded {
  secret_id?: string;
  env_id: string;
  why: 'changed' | 'rolled_back' | 'removed' | 'environment_deleted';
  at: number;
}
const valueEndedListeners: ((e: ValueEnded) => void)[] = [];
export const onSecretValueEnded = (f: (e: ValueEnded) => void) => void valueEndedListeners.push(f);
/** the ways a change puts an earlier value back */
const PUTS_BACK: ReadonlySet<ChangeSource> = new Set(['rollback', 'revert', 'restore']);

interface Normal extends ChangeItem {
  target_type: StoredTarget;
  target_id: string;
  /** in a waiting change: whether its name was a plain value when it was asked for (Vigil 1.1.4 and older did not say) */
  was_plain?: boolean;
}
function normalise(env: SecretEnv, items: ChangeItem[]): Normal[] {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, { code: 'err.secrets.nothingToChange' });
  if (items.length > 2000) throw new HttpError(400, { code: 'err.secrets.tooManyAtOnce' });
  const seen = new Set<string>();
  return items.map((i) => {
    const path = pathOf(i?.path);
    const name = nameOf(i?.name);
    const target_type = i.target?.type ?? '';
    const target_id = i.target?.id ?? '';
    if (target_type && target_type !== 'Server' && target_type !== 'Swarm')
      throw new HttpError(400, { code: 'err.misc.aScopeIsAServerOr' });
    if (target_type && (!target_id || env.id !== BASE_ENV)) throw new HttpError(400, { code: 'err.secrets.overrideIsBase' });
    if (i.remove ? i.value !== undefined : typeof i.value !== 'string')
      throw new HttpError(400, { code: 'err.secrets.valueOrRemove', params: { key: secretKey(path, name) } });
    if (!i.remove && i.value!.length > SECRET_VALUE_MAX)
      throw new HttpError(400, { code: 'err.secrets.valueTooLong', params: { key: secretKey(path, name), max: SECRET_VALUE_MAX } });
    const k = `${path}\u0000${name}\u0000${target_type}\u0000${target_id}`;
    if (seen.has(k)) throw new HttpError(400, { code: 'err.secrets.twiceInOneChange', params: { key: secretKey(path, name) } });
    seen.add(k);
    return {
      path,
      name,
      value: i.value,
      remove: !!i.remove,
      is_secret: i.is_secret,
      description: i.description,
      generator: i.generator,
      target_type,
      target_id,
    };
  });
}

const isPlain = (i: Pick<ChangeItem, 'path' | 'name'>) => findSecret(i.path, i.name)?.is_secret === false;

/** The names of a change that hold a plain value and go on doing so, because nobody said otherwise: whoever has View reads them. */
export const stayPlain = (items: ChangeItem[]): string[] =>
  items.filter((i) => !i.remove && i.is_secret === undefined && isPlain(i)).map((i) => secretKey(i.path, i.name));

/** Whether a value set as a secret goes to a name that is plain now: the name is made a secret with it. */
export const makesSecret = (s: SecretRow | undefined, i: Pick<ChangeItem, 'is_secret' | 'remove'>) =>
  !!s && !s.is_secret && !i.remove && i.is_secret === true;

/** What a change would do, by line, without doing it; lines that change nothing are left out. */
function plan(env: SecretEnv, items: Normal[]): { item: Normal; meta: ChangeMeta }[] {
  const out: { item: Normal; meta: ChangeMeta }[] = [];
  for (const item of items) {
    const s = findSecret(item.path, item.name);
    const cur = s ? currentVersion(s.id, env.id, item.target_type, item.target_id) : undefined;
    const has = !!cur && !cur.removed;
    if (item.remove) {
      if (!has) continue;
    } else if (has && s && cur!.digest === digestOf(s.id, item.value!) && !makesSecret(s, item)) continue;
    out.push({
      item,
      meta: {
        secret_id: s?.id ?? '',
        path: item.path,
        name: item.name,
        target_type: item.target_type,
        target_id: item.target_id,
        kind: item.remove ? 'remove' : 'set',
        version: 0,
        prev_version: cur?.version ?? 0,
        digest: '',
        ...(makesSecret(s, item) ? { made_secret: true } : {}),
      },
    });
  }
  return out;
}

export const summaryOf = (env: SecretEnv, metas: ChangeMeta[], source: ChangeSource) => {
  const sets = metas.filter((m) => m.kind === 'set');
  const removes = metas.filter((m) => m.kind === 'remove');
  const names = (l: ChangeMeta[]) => {
    const keys = l.map((m) => secretKey(m.path, m.name));
    return keys.length > 6 ? `${keys.slice(0, 6).join(', ')} and ${keys.length - 6} more` : keys.join(', ');
  };
  const made = metas.filter((m) => m.made_secret);
  const parts = [
    sets.length ? `set ${names(sets)}` : '',
    removes.length ? `removed ${names(removes)}` : '',
    made.length ? `${names(made)} ${made.length === 1 ? 'is a secret' : 'are secrets'} now` : '',
  ]
    .filter(Boolean)
    .join('; ');
  const how: Partial<Record<ChangeSource, string>> = {
    rollback: 'Rolled back',
    revert: 'Reverted',
    restore: 'Restored',
    rotation: 'Rotated',
    generate: 'Generated',
    import: 'Imported',
    sync: 'A blueprint',
  };
  return `${how[source] ? `${how[source]}: ` : ''}${parts} in ${env.name}`;
};

/** Inside a transaction: one line of a change written as a new version. */
function writeItem(env: SecretEnv, item: Normal, by: string, change_id: string, at: number, source: ChangeSource): ChangeMeta {
  let s = findSecret(item.path, item.name, { deleted: true });
  if (!s) {
    const id = newId();
    core.db.run(
      'INSERT INTO secrets (id, path, name, is_secret, description, generator, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      item.path,
      item.name,
      item.is_secret === false ? 0 : 1,
      String(item.description ?? '').slice(0, 2000),
      JSON.stringify(item.generator ?? {}),
      at,
      by,
      at,
    );
    s = secretById(id)!;
  } else if (s.deleted_at) {
    // a name that was deleted and is set again is the same secret: its history goes on, so one that was a secret
    // stays one (made plain, its old values would be open to whoever may write; UpdateSecretSettings asks for Reveal).
    // Put back (a revert, a restore), it is as it was, its schedule counted from now. Made anew by someone who typed a
    // value, it has none of the old one's settings: a schedule due since would replace that value within a minute
    const back = PUTS_BACK.has(source);
    core.db.run(
      'UPDATE secrets SET deleted_at = NULL, description = ?, generator = ?, rotation = ?, rotated_at = ?, updated_at = ? WHERE id = ?',
      back ? s.description : String(item.description ?? '').slice(0, 2000),
      JSON.stringify(back ? s.generator : (item.generator ?? {})),
      JSON.stringify(back ? s.rotation : {}),
      at,
      at,
      s.id,
    );
    // a name made anew is a secret unless it was said to be plain, whatever the deleted one was
    if (!s.is_secret && !back && item.is_secret !== false) kindChanged(s, true);
    s = secretById(s.id)!;
  }
  const made_secret = makesSecret(s, item);
  if (made_secret) {
    kindChanged(s, true);
    s = secretById(s.id)!;
  }
  const cur = currentVersion(s.id, env.id, item.target_type, item.target_id);
  const version =
    (core.db.get<{ m: number | null }>(
      'SELECT MAX(version) AS m FROM secret_versions WHERE secret_id = ? AND env_id = ? AND target_type = ? AND target_id = ?',
      s.id,
      env.id,
      item.target_type,
      item.target_id,
    )?.m ?? 0) + 1;
  if (cur) core.db.run('UPDATE secret_versions SET superseded_at = ? WHERE id = ?', at, cur.id);
  const row = { secret_id: s.id, env_id: env.id, target_type: item.target_type, target_id: item.target_id, version };
  const digest = item.remove ? '' : digestOf(s.id, item.value!);
  const stored = item.remove ? '' : s.is_secret ? sealWith(dekOf(env.id), item.value!, versionAad(row)) : item.value!;
  core.db.run(
    'INSERT INTO secret_versions (id, secret_id, env_id, target_type, target_id, version, value, sealed, digest, removed, created_at, created_by, change_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    newId(),
    s.id,
    env.id,
    item.target_type,
    item.target_id,
    version,
    stored,
    !item.remove && s.is_secret ? 1 : 0,
    digest,
    item.remove ? 1 : 0,
    at,
    by,
    change_id,
  );
  core.db.run('UPDATE secrets SET updated_at = ? WHERE id = ?', at, s.id);
  // the value this environment had for it is no longer the one in use: what was handed out from it ends now
  if (!item.target_type)
    for (const f of valueEndedListeners)
      f({ secret_id: s.id, env_id: env.id, why: item.remove ? 'removed' : PUTS_BACK.has(source) ? 'rolled_back' : 'changed', at });
  return {
    secret_id: s.id,
    path: s.path,
    name: s.name,
    target_type: item.target_type,
    target_id: item.target_id,
    kind: item.remove ? 'remove' : 'set',
    version,
    prev_version: cur?.version ?? 0,
    digest,
    ...(made_secret ? { made_secret } : {}),
  };
}

export interface ChangeResult {
  status: 'applied' | 'pending' | 'unchanged';
  change?: ChangeRow;
}

/**
 * One change: every line applied in one transaction, or (where the gate says so) kept as a draft sealed with the
 * environment's data key until it is applied. Lines that would change nothing are dropped; a change of none is none.
 */
export function submitChange(o: {
  env: SecretEnv;
  items: ChangeItem[];
  user: User;
  source: ChangeSource;
  comment?: string;
  /** what Core's own change does, kept on its lines for the UI to word */
  note?: ChangeNote;
  apply?: boolean;
}): ChangeResult {
  const planned = plan(o.env, normalise(o.env, o.items));
  if (!planned.length) return { status: 'unchanged' };
  const id = newId();
  const at = now();
  const comment = String(o.comment ?? '').slice(0, 1000);
  const noted = (m: ChangeMeta): ChangeMeta => (o.note ? { ...m, note: o.note } : m);
  const metas = planned.map((p) => noted(p.meta));
  if (!o.apply && gate({ env: o.env, user: o.user, source: o.source, items: metas }) === 'pending') {
    const text = JSON.stringify(planned.map((p) => ({ ...p.item, was_plain: isPlain(p.item) })));
    core.db.run(
      'INSERT INTO secret_changes (id, ts, user_id, env_id, summary, status, draft, draft_digest, items, comment, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      at,
      o.user.id,
      o.env.id,
      summaryOf(o.env, metas, o.source),
      'pending',
      sealWith(dekOf(o.env.id), text, `draft:${id}`),
      draftDigest(id, text),
      JSON.stringify(metas),
      comment,
      o.source,
    );
    const change = getChange(id)!;
    for (const f of pendingListeners) {
      try {
        f(change, o.user);
      } catch (e) {
        log.error('A pending secret change was not passed on', e);
      }
    }
    return { status: 'pending', change: getChange(id)! };
  }
  core.db.tx(() => {
    const done = planned.map((p) => noted(writeItem(o.env, p.item, o.user.id, id, at, o.source)));
    core.db.run(
      'INSERT INTO secret_changes (id, ts, user_id, env_id, summary, status, items, comment, applied_at, applied_by, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      at,
      o.user.id,
      o.env.id,
      summaryOf(o.env, done, o.source),
      'applied',
      JSON.stringify(done),
      comment,
      at,
      o.user.id,
      o.source,
    );
  });
  emptyLogOfPlain();
  return { status: 'applied', change: applied(id, o.user) };
}

function applied(id: string, by: User): ChangeRow {
  const change = getChange(id)!;
  for (const f of appliedListeners) {
    try {
      f(change, by);
    } catch (e) {
      log.error('What follows a secret change did not run', e);
    }
  }
  return change;
}

/** A waiting change's lines as they were asked for, values and all (for whoever applies it; never sent anywhere). */
function openDraft(c: { id: string; env_id: string; draft: string; draft_digest: string }): Normal[] {
  if (!c.draft) throw new HttpError(409, { code: 'err.secrets.changeHasNoDraft' });
  const dek = dekFor(c.env_id, c.draft);
  if (!dek) throw new HttpError(409, { code: 'err.secrets.draftKeyIsGone' });
  const text = openWith(dek, c.draft, `draft:${c.id}`);
  const b = Buffer.from(c.draft_digest, 'hex');
  const same = digestKeys().some((k) => {
    const a = Buffer.from(draftDigest(c.id, text, k), 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  });
  if (!same) throw new HttpError(409, { code: 'err.secrets.draftChanged' });
  return json<Normal[]>(text, []);
}

/**
 * Whether the ground under one line of a waiting change moved: the value it would replace is another now, or the name is
 * another secret's (the one it was asked for was deleted, or moved away).
 */
function movedSince(m: ChangeMeta, env_id: string): boolean {
  const s = findSecret(m.path, m.name);
  if (m.secret_id && s && s.id !== m.secret_id) return true;
  return ((s ? currentVersion(s.id, env_id, m.target_type, m.target_id) : undefined)?.version ?? 0) !== m.prev_version;
}
/**
 * Whether a waiting line would now do to its name what its change did not say: make a plain value a secret in every
 * environment, or show a value that was entered for a secret because the name was made plain since.
 */
function kindMoved(i: Normal, metas: ChangeMeta[]): boolean {
  if (i.remove || i.is_secret === false || !isPlain(i)) return false;
  if (i.is_secret) return !metas.some((m) => m.made_secret && m.path === i.path && m.name === i.name);
  return i.was_plain === false;
}
/** Whether the ground under a waiting change moved, in any of its lines. */
export function pendingChangeMoved(id: string): boolean {
  const row = core.db.get<ChangeDbRow>('SELECT * FROM secret_changes WHERE id = ?', id);
  if (!row || row.status !== 'pending') return true;
  const metas = json<ChangeMeta[]>(row.items, []);
  if (metas.some((m) => movedSince(m, row.env_id))) return true;
  // (a draft that does not open says so itself when it is applied)
  let items: Normal[];
  try {
    items = openDraft(row);
  } catch {
    return false;
  }
  return items.some((i) => kindMoved(i, metas));
}

/**
 * A waiting change applied, as it was asked for. `expect_digest` is the draft digest whoever approved it saw: another
 * draft is refused. So is one whose ground moved: a value it would replace was changed since it was asked for.
 */
export function applyPendingChange(id: string, by: User, o: { expect_digest?: string } = {}): ChangeRow {
  const row = core.db.get<ChangeDbRow>('SELECT * FROM secret_changes WHERE id = ?', id);
  if (!row) throw new HttpError(404, { code: 'err.secrets.noChange' });
  if (row.status !== 'pending') throw new HttpError(409, { code: 'err.secrets.changeIsNotWaiting', params: { status: row.status } });
  if (o.expect_digest !== undefined && o.expect_digest !== row.draft_digest) throw new HttpError(409, { code: 'err.secrets.draftChanged' });
  const env = envOf(row.env_id);
  const items = openDraft(row);
  const metas = json<ChangeMeta[]>(row.items, []);
  for (const m of metas) {
    if (movedSince(m, env.id)) throw new HttpError(409, { code: 'err.secrets.changeIsStale', params: { key: secretKey(m.path, m.name) } });
  }
  const other = items.find((i) => kindMoved(i, metas));
  if (other) throw new HttpError(409, { code: 'err.secrets.changeIsStale', params: { key: secretKey(other.path, other.name) } });
  const at = now();
  // the note it was asked with stays on the lines it writes
  const note = metas.find((m) => m.note)?.note;
  core.db.tx(() => {
    const done = items.map((i) => writeItem(env, i, row.user_id, id, at, row.source)).map((m) => (note ? { ...m, note } : m));
    // the draft goes with its use: a sealed copy of the values is kept only in the versions
    core.db.run(
      "UPDATE secret_changes SET status = 'applied', applied_at = ?, applied_by = ?, items = ?, draft = '' WHERE id = ?",
      at,
      by.id,
      JSON.stringify(done),
      id,
    );
  });
  emptyLogOfPlain();
  return applied(id, by);
}

/** A waiting change that will not be applied (`rejected` by someone else, `withdrawn` by whoever asked): its draft goes. */
export function closePendingChange(id: string, status: 'rejected' | 'withdrawn'): ChangeRow {
  const c = getChange(id);
  if (!c) throw new HttpError(404, { code: 'err.secrets.noChange' });
  if (c.status !== 'pending') throw new HttpError(409, { code: 'err.secrets.changeIsNotWaiting', params: { status: c.status } });
  core.db.run("UPDATE secret_changes SET status = ?, draft = '' WHERE id = ?", status, id);
  core.db.checkpoint();
  return getChange(id)!;
}

// ------------------------------------------------------------------ a secret's own settings
/**
 * A secret made plain, or a plain one made secret: every version it has is opened or sealed where it lies (the same
 * version numbers and digests; nothing new is written, as its value did not change).
 */
export function setSecretKind(s: SecretRow, is_secret: boolean) {
  if (s.is_secret === is_secret) return;
  core.db.tx(() => kindChanged(s, is_secret));
  emptyLogOfPlain();
}
let plainInLog = false;
/** After a transaction that sealed plain values: they leave the write-ahead log too. */
function emptyLogOfPlain() {
  if (plainInLog) core.db.checkpoint();
  plainInLog = false;
}
/** The same inside the caller's transaction (`emptyLogOfPlain` follows it). */
function kindChanged(s: SecretRow, is_secret: boolean) {
  if (is_secret) plainInLog = true;
  for (const v of core.db.all<VersionRow>('SELECT * FROM secret_versions WHERE secret_id = ? AND removed = 0', s.id)) {
    if (is_secret && !v.sealed)
      core.db.run('UPDATE secret_versions SET value = ?, sealed = 1 WHERE id = ?', sealWith(dekOf(v.env_id), v.value, versionAad(v)), v.id);
    // (one that does not open stays sealed: a sealed version is shown to nobody without Reveal, whatever its name is now)
    else if (!is_secret && v.sealed && versionOpens(v))
      core.db.run('UPDATE secret_versions SET value = ?, sealed = 0 WHERE id = ?', openVersion(v), v.id);
  }
  core.db.run('UPDATE secrets SET is_secret = ?, updated_at = ? WHERE id = ?', is_secret ? 1 : 0, now(), s.id);
}

export function updateSecretMeta(
  s: SecretRow,
  o: { description?: string; generator?: Partial<SecretGenerator>; rotation?: Partial<SecretRotation> },
) {
  if (o.description !== undefined)
    core.db.run('UPDATE secrets SET description = ? WHERE id = ?', String(o.description).slice(0, 2000), s.id);
  if (o.generator !== undefined) core.db.run('UPDATE secrets SET generator = ? WHERE id = ?', JSON.stringify(o.generator), s.id);
  if (o.rotation !== undefined) core.db.run('UPDATE secrets SET rotation = ? WHERE id = ?', JSON.stringify(o.rotation), s.id);
  core.db.run('UPDATE secrets SET updated_at = ? WHERE id = ?', now(), s.id);
}

export function moveSecret(s: SecretRow, to_path: string, to_name: string) {
  const other = findSecret(to_path, to_name, { deleted: true });
  if (other && other.id !== s.id) {
    if (!other.deleted_at) throw new HttpError(409, { code: 'err.secrets.exists', params: { key: secretKey(to_path, to_name) } });
    // a deleted secret of that name gives way (its history goes with it)
    core.db.run('DELETE FROM secrets WHERE id = ?', other.id);
  }
  core.db.run('UPDATE secrets SET path = ?, name = ?, updated_at = ? WHERE id = ?', to_path, to_name, now(), s.id);
}

/** A secret deleted: marked, once every value it had is removed (each a version, so a restore can bring it back). */
export function markDeleted(s: SecretRow) {
  core.db.run('UPDATE secrets SET deleted_at = ?, updated_at = ? WHERE id = ?', now(), now(), s.id);
}

// ------------------------------------------------------------------ history
export interface StateEntry {
  secret: SecretRow;
  version: VersionRow;
}
/** An environment as it was at a moment: per name (and server or swarm), the version that was current then. */
export function stateAt(env_id: string, ts: number): Map<string, StateEntry> {
  const out = new Map<string, StateEntry>();
  const secrets = new Map(core.db.all<SecretDbRow>('SELECT * FROM secrets').map((r) => [r.id, toSecret(r)]));
  for (const v of core.db.all<VersionRow>(
    'SELECT * FROM secret_versions WHERE env_id = ? AND created_at <= ? AND (superseded_at IS NULL OR superseded_at > ?) AND removed = 0 ORDER BY version',
    env_id,
    ts,
    ts,
  )) {
    const secret = secrets.get(v.secret_id);
    if (secret) out.set(`${v.secret_id}\u0000${v.target_type}\u0000${v.target_id}`, { secret, version: v });
  }
  return out;
}

export interface StateDiff {
  secret_id: string;
  path: string;
  name: string;
  is_secret: boolean;
  target_type: StoredTarget;
  target_id: string;
  /** what going back would do to it */
  kind: 'set' | 'remove';
  /** `added` since then (going back removes it), `removed` since then (going back sets it), or `changed` */
  since: 'added' | 'removed' | 'changed';
  version_then: number;
  version_now: number;
  digest_then: string;
  digest_now: string;
}
/** How an environment at a moment differs from now. */
export function diffSince(env_id: string, ts: number): StateDiff[] {
  const then = stateAt(env_id, ts);
  const cur = stateAt(env_id, now() + 1);
  const out: StateDiff[] = [];
  const line = (
    e: StateEntry,
    o: Pick<StateDiff, 'kind' | 'since' | 'version_then' | 'version_now' | 'digest_then' | 'digest_now'>,
  ): StateDiff => ({
    secret_id: e.secret.id,
    path: e.secret.path,
    name: e.secret.name,
    is_secret: e.secret.is_secret,
    target_type: e.version.target_type,
    target_id: e.version.target_id,
    ...o,
  });
  for (const [k, t] of then) {
    const c = cur.get(k);
    if (!c)
      out.push(
        line(t, {
          kind: 'set',
          since: 'removed',
          version_then: t.version.version,
          version_now: 0,
          digest_then: t.version.digest,
          digest_now: '',
        }),
      );
    else if (c.version.digest !== t.version.digest)
      out.push(
        line(t, {
          kind: 'set',
          since: 'changed',
          version_then: t.version.version,
          version_now: c.version.version,
          digest_then: t.version.digest,
          digest_now: c.version.digest,
        }),
      );
  }
  for (const [k, c] of cur)
    if (!then.has(k))
      out.push(
        line(c, {
          kind: 'remove',
          since: 'added',
          version_then: 0,
          version_now: c.version.version,
          digest_then: '',
          digest_now: c.version.digest,
        }),
      );
  return out.sort((a, b) => secretKey(a.path, a.name).localeCompare(secretKey(b.path, b.name)));
}
/** The lines that put an environment back as it was at a moment (each a new version: history is never rewritten). */
export function restoreItems(env_id: string, ts: number): (ChangeItem & { opens?: boolean })[] {
  const then = stateAt(env_id, ts);
  return diffSince(env_id, ts).map((d) => {
    const target = d.target_type ? { type: d.target_type as 'Server' | 'Swarm', id: d.target_id } : undefined;
    if (d.kind === 'remove') return { path: d.path, name: d.name, target, remove: true };
    const e = then.get(`${d.secret_id}\u0000${d.target_type}\u0000${d.target_id}`)!;
    return {
      path: d.path,
      name: d.name,
      target,
      value: openVersion(e.version),
      is_secret: d.is_secret,
      opens: !!e.version.sealed && !d.is_secret,
    };
  });
}

export interface SnapshotRow {
  id: string;
  env_id: string;
  ts: number;
  label: string;
  made_by: string;
}
export function createSnapshot(env: SecretEnv, label: string, by: string): SnapshotRow {
  const l = String(label ?? '')
    .trim()
    .slice(0, 120);
  if (!l) throw new HttpError(400, { code: 'err.secrets.snapshotNeedsALabel' });
  const id = newId();
  core.db.run('INSERT INTO secret_snapshots (id, env_id, ts, label, made_by) VALUES (?, ?, ?, ?, ?)', id, env.id, now(), l, by);
  return core.db.get<SnapshotRow>('SELECT * FROM secret_snapshots WHERE id = ?', id)!;
}
export const listSnapshots = (env_id?: string) =>
  core.db.all<SnapshotRow>(
    `SELECT * FROM secret_snapshots ${env_id ? 'WHERE env_id = ?' : ''} ORDER BY ts DESC`,
    ...(env_id ? [env_id] : []),
  );
export const getSnapshot = (id: string) => core.db.get<SnapshotRow>('SELECT * FROM secret_snapshots WHERE id = ?', id);

// ------------------------------------------------------------------ uses
export interface UseRow {
  resource_type: ResourceType;
  resource_id: string;
  ref: string;
  secret_id: string;
  env_id: string;
  deployed_digest: string;
  deployed_at: number;
}
/** What a deploy filled in, by reference as written: the digests it went out with (replaces the resource's rows). */
export function recordUses(
  resource: { type: ResourceType; id: string },
  uses: { ref: string; secret_id: string; env_id: string; digest: string }[],
) {
  const at = now();
  core.db.tx(() => {
    core.db.run('DELETE FROM secret_uses WHERE resource_type = ? AND resource_id = ?', resource.type, resource.id);
    for (const u of uses) {
      core.db.run(
        'INSERT OR REPLACE INTO secret_uses (resource_type, resource_id, ref, secret_id, env_id, deployed_digest, deployed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        resource.type,
        resource.id,
        u.ref,
        u.secret_id,
        u.env_id,
        u.digest,
        at,
      );
    }
  });
}
export const usesOf = (resource: { type: string; id: string }) =>
  core.db.all<UseRow>('SELECT * FROM secret_uses WHERE resource_type = ? AND resource_id = ?', resource.type, resource.id);
export const usesOfSecret = (secret_id: string) => core.db.all<UseRow>('SELECT * FROM secret_uses WHERE secret_id = ?', secret_id);
export const allUses = () => core.db.all<UseRow>('SELECT * FROM secret_uses');
export function useCounts(ids: string[]) {
  const rows = core.db.all<{ secret_id: string; n: number }>(
    'SELECT secret_id, count(*) AS n FROM secret_uses WHERE secret_id IN (SELECT value FROM json_each(?)) GROUP BY secret_id',
    JSON.stringify(ids),
  );
  return new Map(rows.map(({ secret_id, n }) => [secret_id, n]));
}
export const forgetUses = (resource: { type: string; id: string }) =>
  void core.db.run('DELETE FROM secret_uses WHERE resource_type = ? AND resource_id = ?', resource.type, resource.id);

// ------------------------------------------------------------------ every value, for redaction
/**
 * Every secret value Core's store holds now, in any environment and for any server, and each value replaced within
 * the last day (a container started before the change may still print the old one). Opened for this one call.
 */
export function everyStoredSecretValue(): string[] {
  const out = new Set<string>();
  const since = now() - 24 * 3600_000;
  for (const v of core.db.all<VersionRow>(
    'SELECT * FROM secret_versions WHERE sealed = 1 AND removed = 0 AND (superseded_at IS NULL OR superseded_at > ?)',
    since,
  )) {
    try {
      const plain = openVersion(v);
      if (plain) out.add(plain);
    } catch {
      // a version that no longer opens is not a value to look for
    }
  }
  return [...out];
}

// ------------------------------------------------------------------ policy
export interface SecretsPolicy {
  sharing: { enabled: boolean; max_hours: number; require_sign_in: boolean };
}
const POLICY_KV = 'secrets_policy';
export const SHARE_HOURS_MAX = 24;
export function secretsPolicy(): SecretsPolicy {
  const p = core.db.kvGet<Partial<SecretsPolicy>>(POLICY_KV) ?? {};
  const hours = Number(p.sharing?.max_hours);
  return {
    sharing: {
      enabled: p.sharing?.enabled !== false,
      max_hours: Number.isFinite(hours) && hours >= 1 ? Math.min(Math.floor(hours), SHARE_HOURS_MAX) : SHARE_HOURS_MAX,
      require_sign_in: !!p.sharing?.require_sign_in,
    },
  };
}
export function setSecretsPolicy(p: { sharing?: Partial<SecretsPolicy['sharing']> }): SecretsPolicy {
  const cur = secretsPolicy();
  core.db.kvSet(POLICY_KV, { sharing: { ...cur.sharing, ...(p.sharing ?? {}) } });
  return secretsPolicy();
}

// ------------------------------------------------------------------ generated values
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
// prettier-ignore
const WORDS = ('able acid aged also area army away baby back ball band bank base bath bear beat been beer bell belt best bird blow blue boat body bond bone book boom born boss both bowl bulk burn bush busy cafe cake call calm came camp card care case cash cast cell chat chip city club coal coat code cold come cook cool cope copy core cost crew crop dark data date dawn days dead deal dean dear debt deep deny desk dial diet dirt dish disk does done door dose down draw drew drop drug dual duke dust duty each earn ease east easy edge else even ever evil exit face fact fail fair fall farm fast fate fear feed feel feet fell felt file fill film find fine fire firm fish five flat flow food foot ford form fort four free from fuel full fund gain game gate gave gear gene gift girl give glad goal goes gold golf gone good gray grew grey grow gulf hair half hall hand hang hard harm hate have head hear heat held hell help here hero high hill hire hold hole holy home hope host hour huge hung hunt hurt idea inch into iron item jack jane jean john join jump jury just keen keep kent kept kick kind king knee knew know lack lady laid lake land lane last late lead left less life lift like line link list live load loan lock logo long look lord lose loss lost love luck made mail main make male many mark mass matt meal mean meat meet menu mere mike mile milk mill mind mine miss mode mood moon more most move much must name navy near neck need news next nice nick nine none nose note okay once only onto open oral over pace pack page paid pain pair palm park part pass past path peak pick pink pipe plan play plot plug plus poll pool poor port post pull pure push race rail rain rank rare rate read real rear rely rent rest rice rich ride ring rise risk road rock role roll roof room root rose rule rush ruth safe said sake sale salt same sand save seat seed seek seem seen self sell send sent ship shop shot show shut sick side sign site size skin slip slow snow soft soil sold sole some song soon sort soul spot star stay step stop such suit sure take tale talk tall tank tape task team tech tell tend term test text than that them then they thin this thus till time tiny told toll tone tony took tool tour town tree trip true tune turn twin type unit upon used user vary vast very vice view vote wage wait wake walk wall want ward warm wash wave ways weak wear week well went were west what when whom wide wife wild will wind wine wing wire wise wish with wood word wore work yard yeah year your zero zone').split(' ');

/** A generator as it is kept: a known kind, a length within what makes sense for it. */
export function normGenerator(g: Partial<SecretGenerator> | undefined): SecretGenerator {
  const kind = (g?.kind ?? 'password') as SecretGenerator['kind'];
  if (!SECRET_GENERATORS.includes(kind))
    throw new HttpError(400, { code: 'err.secrets.generatorKind', params: { kinds: SECRET_GENERATORS.join(', ') } });
  if (kind === 'uuid') return { kind };
  const def = kind === 'words' ? 8 : 32;
  const [min, max] = kind === 'words' ? [4, 24] : [16, 1024];
  const length = g?.length === undefined ? def : Number(g.length);
  if (!Number.isInteger(length) || length < min || length > max)
    throw new HttpError(400, { code: 'err.secrets.generatorLength', params: { min, max } });
  if (kind !== 'password' || g?.alphabet === undefined || g.alphabet === '') return { kind, length };
  const alphabet = [...new Set([...String(g.alphabet)])].join('');
  // eslint-disable-next-line no-control-regex
  if (alphabet.length < 10 || alphabet.length > 128 || /[\u0000-\u0020\u007f-\uffff]/.test(alphabet))
    throw new HttpError(400, { code: 'err.secrets.generatorAlphabet' });
  return { kind, length, alphabet };
}

/**
 * A new random value. Every character and word is drawn with `randomInt`, which rejects what would bias it (never
 * `byte % n`); hex and base64url are the random bytes themselves.
 */
export function generateValue(g: Partial<SecretGenerator> | undefined): string {
  const n = normGenerator(g);
  switch (n.kind) {
    case 'uuid':
      return randomUUID();
    case 'hex':
      return randomBytes(Math.ceil(n.length! / 2))
        .toString('hex')
        .slice(0, n.length);
    case 'base64url':
      return randomBytes(Math.ceil((n.length! * 3) / 4) + 2)
        .toString('base64url')
        .slice(0, n.length);
    case 'words':
      return Array.from({ length: n.length! }, () => WORDS[randomInt(WORDS.length)]).join('-');
    default: {
      const a = n.alphabet ?? ALNUM;
      let s = '';
      for (let i = 0; i < n.length!; i++) s += a[randomInt(a.length)];
      return s;
    }
  }
}
export const GENERATOR_WORDS = WORDS.length;
