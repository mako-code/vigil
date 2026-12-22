/**
 * Users, sessions and API keys. Passwords are scrypt (N=2^15); a session is a row in `sessions`, named by an
 * HMAC-signed token (a JWT shape) held in an httpOnly cookie, and ends when its row is revoked or runs out; API keys
 * are a public key plus a secret shown once and stored as a hash.
 */
import { coreText, type Coded } from '@vigil/shared/i18n/core';
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type {
  ApiKey,
  CiRunNote,
  CredentialBinding,
  CredentialKind,
  KeyAccess,
  KeyScope,
  KeyWhere,
  ResourceType,
  SessionInfo,
  TwoStepCounts,
  TwoStepStatusResult,
  User,
} from '@vigil/shared';
import { core } from './core.ts';
import { json, newId } from './db.ts';
import { audit } from './audit.ts';
import { bus } from './bus.ts';
import {
  adminNetworkAllows,
  checkPassword,
  securityPolicy,
  sessionAbsoluteMs,
  sessionIdleMs,
  twoStepCounts,
  twoStepStateOf,
  type TwoStepState,
} from './policy.ts';
import { groupIdsOf } from './roles.ts';
import { ciWho, ipInCidrs, meetsTwoStep, normalIp, twoStepStatus } from '@vigil/shared';

export interface UserRow {
  id: string;
  username: string;
  password_hash: string | null;
  totp_secret: string | null;
  data: string;
  created_at: number;
  updated_at: number;
}
/** one recently viewed resource as stored: [id, when it was opened] */
type StoredRecent = [string, number];
/** what is kept in users.data beside the columns */
export type StoredUser = Omit<
  User,
  'id' | 'username' | 'created_at' | 'updated_at' | 'recents' | 'recently_viewed' | 'capabilities' | 'admin_outside_network' | 'restricted'
> & {
  /** who deactivated the account, and who made it when someone did (an admin, an invitation's sender) */
  deactivated_by?: string;
  created_by?: string;
  /** the given and family name a provisioning connection sent (returned to it as sent), and that it asked for the account's deletion */
  scim_name?: { given?: string; family?: string };
  scim_deleted?: number;
  /** made by a provisioning connection (never set on an account that existed before one took it over) */
  scim_created?: boolean;
  /** a directory account: its name in the directory as it last signed in (its Vigil username may be another) */
  ldap_username?: string;
  recents: Partial<Record<ResourceType, StoredRecent[]>>;
  recovery_codes?: string[];
  external_ids?: Record<string, string>;
  /**
   * The account's WebAuthn credentials. What the authenticator said when one was added is kept beside its key: how it
   * was added (`kind`: a passkey, or a security key that is a second step only), whether it stays on one device
   * (`device_type`), whether it was backed up then, how it talks (`transports`) and its model (`aaguid`). A row from
   * before these were kept has none of them: a passkey of unknown binding, which keeps working as it did.
   */
  webauthn?: {
    id: string;
    name: string;
    public_key: string;
    counter: number;
    created_at: number;
    transports?: string[];
    last_used_at?: number;
    kind?: CredentialKind;
    device_type?: CredentialBinding;
    backed_up?: boolean;
    aaguid?: string;
  }[];
};

/**
 * A refusal with its HTTP status. Its words are English (`message`, what API clients, the CLI and MCP read) and, when
 * written as `{ code, params }`, a stable code the UI shows in the person's language (`@vigil/shared/i18n/core`).
 */
export class HttpError extends Error {
  status: number;
  code?: string;
  params?: Record<string, unknown>;
  constructor(status: number, message: string | Coded) {
    super(typeof message === 'string' ? message : coreText(message.code, message.params));
    this.status = status;
    if (typeof message !== 'string') {
      this.code = message.code;
      if (message.params) this.params = message.params;
    }
  }
}

/**
 * A new password (sign-up, an invitation, a change, an admin's, a reset) against the security policy: its length, the
 * list of common passwords, and the account's own name (policy.ts `checkPassword`).
 */
export function checkNewPassword(pw: unknown, o: { username?: string } = {}): asserts pw is string {
  checkPassword(pw, o);
}

/** scrypt as Core has always run it: a stored hash names only its salt, so these never change for an existing one */
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
/**
 * A password is hashed on Node's thread pool (`crypto.scrypt`), never on Core's one thread, so
 * a sign-in holds up nobody else's request. Two run at once (each takes 32 MiB and one of the pool's four threads, which
 * file reads and name lookups share); the rest wait in line, and past `HASH_QUEUE_MAX` waiting a new one is refused
 * (503) instead of queued: a flood of sign-ins costs a bounded amount of memory and time. The lockout's throttle is
 * asked before any hash (lockout.ts), so an address or an account that waits never gets this far.
 */
const HASHES_AT_ONCE = 2;
const HASH_QUEUE_MAX = 64;
let hashing = 0;
const hashQueue: (() => void)[] = [];
/** How many hashes run now and how many wait for one of the two places. */
export const hashLoad = () => ({ running: hashing, waiting: hashQueue.length });
function hashSlot(): Promise<void> {
  if (hashing < HASHES_AT_ONCE) {
    hashing++;
    return Promise.resolve();
  }
  if (hashQueue.length >= HASH_QUEUE_MAX) return Promise.reject(new HttpError(503, { code: 'err.authRoutes.tooManyPasswordChecksAtOnce' }));
  // the place is handed on by whoever finishes (`hashing` stays as it is)
  return new Promise<void>((resolve) => hashQueue.push(resolve));
}
function hashDone() {
  const next = hashQueue.shift();
  if (next) next();
  else hashing--;
}
async function scryptKey(pw: string, salt: Buffer, length: number): Promise<Buffer> {
  await hashSlot();
  try {
    return await new Promise<Buffer>((resolve, reject) => scrypt(pw, salt, length, SCRYPT, (e, key) => (e ? reject(e) : resolve(key))));
  } finally {
    hashDone();
  }
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptKey(pw, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  if (!stored?.startsWith('scrypt$')) {
    // same cost as a real check, so timing does not tell who has an account
    await scryptKey(pw, Buffer.alloc(16), 32);
    return false;
  }
  const [, salt, hash] = stored.split('$');
  const want = Buffer.from(hash, 'base64');
  const got = await scryptKey(pw, Buffer.from(salt, 'base64'), want.length);
  return timingSafeEqual(want, got);
}

const defaults = (): StoredUser => ({
  enabled: false,
  super_admin: false,
  admin: false,
  may_create_servers: false,
  may_create_builds: false,
  primary_login: 'Local',
  linked_logins: {},
  service_user: false,
  totp_enabled: false,
  passkeys: [],
  last_activity_view: 0,
  recents: {},
  all: {},
});

/**
 * Recently viewed, as the API shows it: `recents` stays ids per type (newest first), and `recently_viewed`
 * puts every type in one list, newest first, for ordering across types. An entry that is not [id, time] is skipped.
 */
export function recentsOf(stored: StoredUser['recents'] | undefined): Pick<User, 'recents' | 'recently_viewed'> {
  const recents: User['recents'] = {};
  const all: { type: ResourceType; id: string; ts: number; i: number }[] = [];
  for (const [type, list] of Object.entries(stored ?? {}) as [ResourceType, StoredRecent[] | undefined][]) {
    if (!Array.isArray(list)) continue;
    const ids: string[] = [];
    list.forEach((e, i) => {
      const [id, ts] = Array.isArray(e) && typeof e[0] === 'string' ? [e[0], Number(e[1]) || 0] : ['', 0];
      if (!id || ids.includes(id)) return;
      ids.push(id);
      all.push({ type, id, ts, i });
    });
    recents[type] = ids;
  }
  all.sort((a, b) => b.ts - a.ts || a.i - b.i);
  return { recents, recently_viewed: all.map(({ type, id, ts }) => ({ type, id, ts })) };
}

/** A deleted resource leaves everyone's recently viewed. */
export function forgetRecent(type: ResourceType, id: string) {
  const rows = core.db.all<{ id: string }>('SELECT id FROM users WHERE instr(data, ?) > 0', JSON.stringify(id));
  for (const r of rows) {
    const d = storedData(r.id);
    const list = d.recents?.[type];
    if (!Array.isArray(list)) continue;
    const kept = list.filter((e) => e[0] !== id);
    if (kept.length !== list.length) updateStored(r.id, (x) => (x.recents[type] = kept));
  }
}

/** Recently viewed without what is gone since (one deleted before Core forgot on delete). */
export function presentRecents(u: Pick<User, 'recents' | 'recently_viewed'>): Pick<User, 'recents' | 'recently_viewed'> {
  const ids = [...new Set((u.recently_viewed ?? []).map((x) => x.id))];
  if (!ids.length) return { recents: u.recents, recently_viewed: u.recently_viewed };
  const there = new Set(
    core.db
      .all<{ type: string; id: string }>('SELECT type, id FROM resources WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(ids))
      .map((r) => `${r.type}:${r.id}`),
  );
  const has = (type: string, id: string) => there.has(`${type}:${id}`);
  const recents: User['recents'] = {};
  for (const [type, list] of Object.entries(u.recents ?? {}) as [ResourceType, string[]][])
    recents[type] = list.filter((id) => has(type, id));
  return { recents, recently_viewed: (u.recently_viewed ?? []).filter((x) => has(x.type, x.id)) };
}

export function rowToUser(r: UserRow): User {
  const d = { ...defaults(), ...json<Partial<StoredUser>>(r.data, {}) };
  const {
    recovery_codes: _r,
    webauthn,
    external_ids: _e,
    recents,
    deactivated_by: _db,
    created_by: _cb,
    scim_name: _sn,
    scim_deleted: _sd,
    scim_created: _sc,
    ldap_username: _lu,
    ...rest
  } = d;
  return {
    ...rest,
    ...recentsOf(recents),
    passkeys: (webauthn ?? []).map((w) => ({
      id: w.id,
      name: w.name,
      created_at: w.created_at,
      ...(w.kind ? { kind: w.kind } : {}),
      ...(w.device_type ? { device_type: w.device_type } : {}),
      ...(w.backed_up !== undefined ? { backed_up: w.backed_up } : {}),
    })),
    id: r.id,
    username: r.username,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export function getUserRow(id: string) {
  return core.db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
}
export function getUser(id: string) {
  const r = getUserRow(id);
  return r ? rowToUser(r) : undefined;
}
export function getUserByName(username: string) {
  const r = core.db.get<UserRow>('SELECT * FROM users WHERE username = ?', username);
  return r ? rowToUser(r) : undefined;
}
export function storedData(id: string): StoredUser {
  const r = getUserRow(id);
  if (!r) throw new HttpError(404, { code: 'err.users.noSuchUser' });
  return { ...defaults(), ...json<Partial<StoredUser>>(r.data, {}) };
}
export function updateStored(id: string, fn: (d: StoredUser) => void) {
  const d = storedData(id);
  fn(d);
  core.db.run('UPDATE users SET data = ?, updated_at = ? WHERE id = ?', JSON.stringify(d), Date.now(), id);
  return getUser(id)!;
}

/**
 * Whether a username is someone's already: another account's name, or any account's id. The API takes a
 * person by id or by name (`FindUser`, `UpdateUserAdmin`, a group's members, a sync's), so a name that is somebody's id
 * would be a second answer to the question "who is <id>?".
 */
/**
 * The names Core's own actions carry in a run, a request and the audit log ("System", "Vigil"). Nobody's
 * account has one, in any case of letters: a person named System would read as Core itself wherever a name is shown.
 */
const CORES_OWN_NAMES = new Set(['system', 'vigil']);
export function usernameTaken(username: string, except_id = ''): boolean {
  if (CORES_OWN_NAMES.has(username.trim().toLowerCase())) return true;
  return !!core.db.get('SELECT 1 FROM users WHERE (username = ? AND id != ?) OR id = ?', username, except_id, username);
}

export function userCount(): number {
  return core.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM users WHERE json_extract(data, '$.service_user') IS NOT 1`)!.n;
}

const USERNAME = /^[\w.@+-]{1,64}$/;
/**
 * A new account. One that signs in with a password is given its hash (`createUserWithPassword`): nothing is hashed
 * here, so this stays one synchronous step (the name is checked and taken in the same breath).
 */
export function createUser(o: {
  username: string;
  password_hash?: string;
  login?: string;
  service?: boolean;
  description?: string;
  external?: { provider: string; id: string };
  email?: string;
  avatar?: string;
  /** set by who vouches for the account (an invitation, a provisioning connection): it does not wait for an admin */
  enabled?: boolean;
  created_by?: string;
  managed_by?: string;
  display_name?: string;
}): User {
  const username = o.username.trim();
  if (!USERNAME.test(username)) throw new HttpError(400, { code: 'err.users.usernamesAre164CharactersA' });
  if (usernameTaken(username)) throw new HttpError(409, { code: 'err.users.usernameIsTaken', params: { username } });
  const first = userCount() === 0 && !o.service;
  const d: StoredUser = {
    ...defaults(),
    // an account is enabled when someone vouches for it (the caller says so: an invitation, an admin, a
    // provisioning connection, a provider's own rule), never by a setting of the environment: a sign-up waits for an
    // admin, as the security policy says ("with an admin's approval")
    enabled: first || !!o.service || o.enabled === true,
    super_admin: first,
    admin: first,
    primary_login: o.service ? 'Service' : (o.login ?? 'Local'),
    service_user: !!o.service,
    service_description: o.description,
    email: o.email,
    avatar: o.avatar,
    ...(o.created_by ? { created_by: o.created_by } : {}),
    ...(o.managed_by ? { managed_by: o.managed_by } : {}),
    ...(o.display_name ? { display_name: o.display_name } : {}),
    external_ids: o.external ? { [o.external.provider]: o.external.id } : {},
    linked_logins: o.external
      ? { [o.external.provider]: { id: o.external.id, linked_at: Date.now() } }
      : o.password_hash
        ? { Local: { id: username, linked_at: Date.now() } }
        : {},
  };
  const id = newId();
  const now = Date.now();
  core.db.run(
    'INSERT INTO users (id, username, password_hash, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    username,
    o.password_hash ?? null,
    JSON.stringify(d),
    now,
    now,
  );
  return getUser(id)!;
}
/** A new account that signs in with `password`, hashed off Core's thread first. */
export async function createUserWithPassword(
  o: Omit<Parameters<typeof createUser>[0], 'password_hash'> & { password: string },
): Promise<User> {
  const { password, ...rest } = o;
  // the name is looked at before a hash is paid for; `createUser` checks it again as it takes it
  const username = rest.username.trim();
  if (!USERNAME.test(username)) throw new HttpError(400, { code: 'err.users.usernamesAre164CharactersA' });
  if (usernameTaken(username)) throw new HttpError(409, { code: 'err.users.usernameIsTaken', params: { username } });
  return createUser({ ...rest, password_hash: await hashPassword(password) });
}

// ------------------------------------------------------------------ session tokens
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signToken(payload: Record<string, unknown>, ttl_s = core.config.jwt_ttl_s): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ ...payload, iat: now, exp: now + ttl_s }));
  const sig = createHmac('sha256', core.jwt_secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

export function verifyToken<T = Record<string, unknown>>(token: string): (T & { iat: number; exp: number }) | null {
  const [head, body, sig] = token.split('.');
  if (!head || !body || !sig) return null;
  const want = createHmac('sha256', core.jwt_secret).update(`${head}.${body}`).digest();
  const got = Buffer.from(sig, 'base64url');
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const p = json<T & { iat: number; exp: number }>(Buffer.from(body, 'base64url').toString(), null as never);
  if (!p || p.exp < Date.now() / 1000) return null;
  return p;
}

/** A directory user the directory no longer lets in (ldap.ts): no session or API key of theirs works until it does. */
export const directoryRefused = (u: User) => !!u.directory_refused;

// ------------------------------------------------------------------ sessions
/**
 * A sign-in is a row. The cookie's token is signed and carries only the row's id (`jti`): the row says whose it is,
 * how they signed in, from where, when it was last used and when it ends. No row, a revoked one, one not used for
 * `session_idle_s` or one older than `jwt_ttl_s` is no session, so one session can be listed and ended by its id.
 */
interface SessionRow {
  id: string;
  user_id: string;
  created_at: number;
  last_seen_at: number;
  idle_expires_at: number;
  expires_at: number;
  method: string;
  second_factor: string;
  ip: string;
  user_agent: string;
  restricted: string;
  revoked_at: number | null;
  revoked_by: string | null;
  revoke_reason: string | null;
  /** when its person last signed in for it (`signedInAt`); 0 in a row made before the column */
  signed_in_at: number;
}
export interface SessionMeta {
  /** password | ldap | passkey | invitation | oidc:<provider> | oauth2:<provider> */
  method: string;
  /** '' | totp | recovery_code | passkey | provider (the single sign-on provider asked for one, and the policy trusts it) */
  second_factor?: string;
  ip?: string;
  user_agent?: string;
  /** why there is a new one when it is not a sign-in (the account's credentials changed and this browser carries on) */
  reason?: string;
  /**
   * When the person signed in, for a session that is not a sign-in itself but carries one on (`reason`): the time of the
   * sign-in it carries on from. Left out for a sign-in: now.
   */
  signed_in_at?: number;
}
/** a session's last use is written at most this often */
const SEEN_EVERY_MS = 60_000;
/** the tighter of the environment's idle limit and the policy's (policy.ts) */
const idleMs = () => sessionIdleMs();
/** when a session ends whatever its use: the row's own end, or sooner when the policy's limit was tightened since */
const endsAt = (r: SessionRow) => Math.min(r.expires_at, r.created_at + sessionAbsoluteMs());

/**
 * Whether the person has a second step of their own that counts: an authenticator app, a passkey or a security key,
 * or only the stronger kind the security policy asks for (`two_step.counts`: a passkey or security key, or a key bound
 * to one device). The one place this is decided (shared `meetsTwoStep`): the enrol-only session, an API key's
 * refusal, the users list and the policy's preview all ask here. `counts` is the policy's choice unless given.
 */
export const hasTwoStep = (u: Pick<User, 'totp_enabled' | 'passkeys'>, counts: TwoStepCounts = twoStepCounts()) => meetsTwoStep(u, counts);
/** Where this person stands with the policy's two-step requirement (policy.ts). */
function twoStepState(u: User, now = Date.now()): TwoStepState {
  const st = twoStepStateOf(u, hasTwoStep(u), groupIdsOf, now);
  if (!st.required) return st;
  // (someone a blueprint or the shell brought in: noted the first time it is asked)
  const from = twoStepFrom(u.id) ?? beginTwoStep(u.id);
  return from ? twoStepStateOf(u, st.enrolled, groupIdsOf, now, undefined, from) : st;
}

/**
 * When the policy's two-step requirement began for a person who came under it after it was set (they joined a group it
 * names, or became an admin): their time to set it up is counted from then. One row in `kv` for each person it asks: 0
 * for those it asked already when Core began to keep this, whose deadline stays what it was.
 */
export const twoStepFromKey = (user_id: string) => `two_step_from:${user_id}`;
export const twoStepFrom = (user_id: string) => core.db.kvGet<number>(twoStepFromKey(user_id));
/** set once Core has noted everyone the policy asked at the time */
const TWO_STEP_FROM_KEPT = 'two_step_from_kept';
function beginTwoStep(user_id: string): number {
  const at = core.db.kvGet<boolean>(TWO_STEP_FROM_KEPT) ? Date.now() : 0;
  core.db.kvSet(twoStepFromKey(user_id), at);
  return at;
}
/**
 * Notes whom the policy asks now: people it did not ask before from this moment, and those it asks no more not at all.
 * Called at start and after whatever changes it: a policy saved, a group's members, an admin made.
 */
export function noteTwoStepCover() {
  const off = securityPolicy().two_step.required === 'off';
  for (const r of core.db.all<UserRow>("SELECT * FROM users WHERE json_extract(data, '$.service_user') IS NOT 1")) {
    const noted = twoStepFrom(r.id) !== undefined;
    const asked = !off && twoStepStateOf(rowToUser(r), true, groupIdsOf).required;
    if (asked && !noted) beginTwoStep(r.id);
    else if (!asked && noted) core.db.run('DELETE FROM kv WHERE key = ?', twoStepFromKey(r.id));
  }
  if (!core.db.kvGet<boolean>(TWO_STEP_FROM_KEPT)) core.db.kvSet(TWO_STEP_FROM_KEPT, true);
}
/**
 * Where this person stands with two-step sign-in, whole (shared `twoStepStatus`): what they have, what a sign-in asks
 * of them after the first step today, what the security policy asks, what is missing and by when. Every answer that
 * says whether an account has two-step sign-in is read from here: the second step of a sign-in
 * (`secondFactorRequired`), who-am-I, the users list and a user's page (`present`), the handover's check.
 */
export function twoStepStatusOf(u: User, now = Date.now()): TwoStepStatusResult {
  const st = twoStepState(u, now);
  return { ...twoStepStatus(u, twoStepCounts(), st.required), deadline: st.deadline };
}
/**
 * What the second step of a sign-in takes from this person, by the same rule that decides enrolment (shared
 * `signInTakesOnlyTheKey`). `only_key`: the policy names them, asks for a passkey or security key (or a key bound to
 * one device), and they have one: then only a credential that counts, or a recovery code, signs them in. A code from
 * an authenticator app is refused, and so is a passkey that does not count. `counts` is what a credential is held to.
 */
export function secondStepRule(u: User): { counts: TwoStepCounts; only_key: boolean } {
  const counts = twoStepCounts();
  if (counts === 'any') return { counts, only_key: false };
  return { counts, only_key: twoStepStatusOf(u).only_key };
}
/**
 * What a session of this person may do: '' (everything they may), or 'enroll_two_step' when the policy asks them for
 * two-step sign-in, they have none, their grace is over, and this session was not vouched for by a provider's own
 * second factor. Worked out at every request, so a policy change applies to sessions that are open already, and
 * enrolling lifts it at once.
 */
function restrictionOf(u: User, second_factor: string, now = Date.now()): string {
  if (securityPolicy().two_step.required === 'off') return '';
  if (second_factor === 'provider' && securityPolicy().two_step.trust_provider_mfa) return '';
  return twoStepState(u, now).overdue ? 'enroll_two_step' : '';
}

/**
 * The user as a request from `ip` sees them. An admin's request from outside the policy's admin networks is no
 * admin's: `admin` and `super_admin` are off for it (and a key's `person_admin`), so every admin check refuses and
 * permissions are the person's own grants. An address Core was not told counts as outside.
 */
export function asSeenFrom(u: User, ip: string | undefined): User {
  if (!(u.admin || u.super_admin || u.key_scope?.person_admin)) return u;
  if (adminNetworkAllows(ip)) return u;
  return {
    ...u,
    admin: false,
    super_admin: false,
    admin_outside_network: true,
    ...(u.key_scope ? { key_scope: { ...u.key_scope, person_admin: false } } : {}),
  };
}

const infoOf = (r: SessionRow, restricted = ''): SessionInfo => ({
  id: r.id,
  user_id: r.user_id,
  created_at: r.created_at,
  last_seen_at: r.last_seen_at,
  idle_expires_at: idleMs() > 0 ? Math.min(r.last_seen_at + idleMs(), endsAt(r)) : endsAt(r),
  expires_at: endsAt(r),
  method: r.method,
  second_factor: r.second_factor,
  ip: r.ip,
  user_agent: r.user_agent,
  restricted,
});
const sessionRow = (id: string) => core.db.get<SessionRow>('SELECT * FROM sessions WHERE id = ?', id);
/** Whether a row is a session at `now`: not revoked, not older than its absolute end, used within the idle limit. */
const alive = (r: SessionRow, now: number) => !r.revoked_at && now < endsAt(r) && !(idleMs() > 0 && now >= r.last_seen_at + idleMs());

/** A new session for a user: the row, and the token that names it. */
export function sessionToken(user: User, meta: SessionMeta): string {
  const id = randomBytes(18).toString('base64url');
  const now = Date.now();
  const ttl = Math.max(1, Math.floor(sessionAbsoluteMs() / 1000));
  // what the session may do is worked out at every request (restrictionOf); the row keeps what it was when made
  const restricted = restrictionOf(user, meta.second_factor ?? '', now);
  core.db.run(
    'INSERT INTO sessions (id, user_id, created_at, last_seen_at, idle_expires_at, expires_at, method, second_factor, ip, user_agent, restricted, signed_in_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    user.id,
    now,
    now,
    idleMs() > 0 ? Math.min(now + idleMs(), now + ttl * 1000) : now + ttl * 1000,
    now + ttl * 1000,
    meta.method,
    meta.second_factor ?? '',
    (meta.ip ?? '').slice(0, 64),
    (meta.user_agent ?? '').slice(0, 256),
    restricted,
    // never later than now, whatever a caller hands in
    Math.min(meta.signed_in_at && meta.signed_in_at > 0 ? meta.signed_in_at : now, now),
  );
  audit({
    action: 'session.created',
    actor: user,
    credential: id,
    target: { type: 'Session', id },
    details: {
      method: meta.method,
      second_factor: meta.second_factor ?? '',
      ...(meta.reason ? { reason: meta.reason } : {}),
      ...(restricted ? { scope: restricted } : {}),
    },
    ip: meta.ip,
    user_agent: meta.user_agent,
  });
  return signToken({ sub: user.id, kind: 'session', jti: id }, ttl);
}

// ------------------------------------------------------------------ a CI job's credential
/**
 * What a CI job gets for its OIDC token (ci-trust.ts): a session that lasts 15 minutes and carries, in its row
 * (`restricted`: `ci:` and JSON), the rule it was given under and the job. Every request with it is the rule's grant
 * and nothing more (`key_scope.ci`: permissions.ts gives it the rule's apps at the rule's access and nothing of any
 * person's, api.ts only the calls a CI job makes). It is a session like any other: listed, ended by its id. A rule
 * changed, turned off or deleted since ends it too (`rule_at` is the rule's last change when the credential was made).
 *
 * `userFromSession` answers for one only where the caller says `ci: true`: the API's one route. Sockets, terminals,
 * downloads and every other route get nobody.
 */
const CI_SESSION_METHOD = 'ci_oidc';
export const CI_KEY_PREFIX = 'ci:';
export interface CiSessionScope {
  rule_id: string;
  rule_at: number;
  note: CiRunNote;
}
type CiScopeResolver = (scope: CiSessionScope, session_id: string) => KeyScope | null;
let ciResolver: CiScopeResolver = () => null;
/** ci-trust.ts says what a credential's rule gives now (nothing when the rule moved since). */
export const setCiScopeResolver = (f: CiScopeResolver) => void (ciResolver = f);
const ciScopeOf = (r: Pick<SessionRow, 'method' | 'restricted'>): CiSessionScope | null => {
  if (r.method !== CI_SESSION_METHOD || !r.restricted.startsWith(CI_KEY_PREFIX)) return null;
  const s = json<CiSessionScope | null>(r.restricted.slice(CI_KEY_PREFIX.length), null);
  return s && typeof s.rule_id === 'string' && typeof s.rule_at === 'number' && s.note && typeof s.note === 'object' ? s : null;
};
/** The user a CI session acts as, under its rule's grant; nobody when its scope cannot be read or its rule moved. */
function ciSessionUser(r: SessionRow, u: User): User | null {
  const scope = ciScopeOf(r);
  // a row that says it is a CI job's and carries no readable scope is nobody's (never its user's whole self)
  if (!scope || !u.service_user) return null;
  const key_scope = ciResolver(scope, r.id);
  if (!key_scope) return null;
  return { ...u, admin: false, super_admin: false, may_create_servers: false, may_create_builds: false, key_scope };
}
/** A CI job's credential: the session's row (as long as `ttl_s`, whatever the policy's limits) and its token. */
export function ciSessionToken(
  user: User,
  scope: CiSessionScope,
  o: { ttl_s: number; ip?: string; user_agent?: string },
): { token: string; id: string; expires_at: number } {
  const id = randomBytes(18).toString('base64url');
  const now = Date.now();
  const expires_at = now + o.ttl_s * 1000;
  core.db.run(
    'INSERT INTO sessions (id, user_id, created_at, last_seen_at, idle_expires_at, expires_at, method, second_factor, ip, user_agent, restricted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    user.id,
    now,
    now,
    expires_at,
    expires_at,
    CI_SESSION_METHOD,
    '',
    (o.ip ?? '').slice(0, 64),
    (o.user_agent ?? '').slice(0, 256),
    `${CI_KEY_PREFIX}${JSON.stringify(scope)}`,
  );
  return { token: signToken({ sub: user.id, kind: 'session', jti: id }, o.ttl_s), id, expires_at };
}
/**
 * Who a CI credential is now, by its key (`ci:<session id>`). `ended: true` also answers once its 15 minutes are over
 * (never once it was revoked, or its rule moved): only for carrying out an approved request the job asked for in time.
 */
export function userForCiKey(key: string, o: { ended?: boolean } = {}): User | null {
  const r = sessionRow(key.slice(CI_KEY_PREFIX.length));
  if (!r || r.method !== CI_SESSION_METHOD || r.revoked_at) return null;
  if (!o.ended && Date.now() >= r.expires_at) return null;
  const u = getUser(r.user_id);
  if (!u || !u.enabled || directoryRefused(u)) return null;
  return ciSessionUser(r, u);
}

/** The id of the session a token names, when the token is Core's own (its signature holds); the row is not read. */
export function sessionIdOf(token: string | undefined): string | undefined {
  if (!token) return undefined;
  const p = verifyToken<{ kind?: string; jti?: string }>(token);
  return p && p.kind === 'session' && typeof p.jti === 'string' ? p.jti : undefined;
}

function endRow(r: SessionRow, by: string, reason: string, now = Date.now()) {
  core.db.run(
    'UPDATE sessions SET revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE id = ? AND revoked_at IS NULL',
    now,
    by,
    reason,
    r.id,
  );
  // its sockets close and its reveal grant goes (ws.ts, terminals.ts, secrets-lock.ts)
  bus.emit({ type: 'session_revoked', session_id: r.id, user_id: r.user_id });
}

/**
 * The session's user: the token is Core's, its row is alive, the user enabled and let in by the directory. `touch`
 * (the default) counts this as the session being used, written at most once a minute; a socket that only asks whether
 * its session still stands passes `touch: false`, so an open page alone does not keep a session from going idle.
 *
 * `ip` is the address the request came from: an admin outside the policy's admin networks is no admin for it
 * (`asSeenFrom`; a caller that gives none is outside any). A session that may only enrol a second factor
 * (`restrictionOf`) is nobody here: only the few routes that say `restricted: true` (who am I, enrolling, signing out)
 * get its user, marked `restricted`. Everything else, the API, the sockets and every download, asks without it.
 */
export function userFromSession(
  token: string | undefined,
  o: { touch?: boolean; ip?: string; restricted?: boolean; ci?: boolean } = {},
): User | null {
  if (!token) return null;
  const p = verifyToken<{ sub: string; kind?: string; jti?: string }>(token);
  if (!p || p.kind !== 'session' || typeof p.jti !== 'string') return null;
  const r = sessionRow(p.jti);
  if (!r || r.revoked_at || r.user_id !== p.sub) return null;
  const now = Date.now();
  // a CI job's credential: the rule's grant for its 15 minutes, on the API's route only, or nobody (never its user's
  // whole self, and never past the row's own end whatever the policy's limits say)
  if (r.method === CI_SESSION_METHOD) {
    if (o.ci !== true || now >= r.expires_at) return null;
    const owner = getUser(p.sub);
    return owner && owner.enabled && !directoryRefused(owner) ? ciSessionUser(r, owner) : null;
  }
  if (now >= endsAt(r)) return null;
  if (idleMs() > 0 && now >= r.last_seen_at + idleMs()) {
    // said once: the row is ended, so the next request finds it revoked
    endRow(r, 'System', 'idle', now);
    const owner = getUser(r.user_id);
    audit({
      action: 'session.expired_idle',
      actor: owner ?? { type: 'user', id: r.user_id },
      credential: r.id,
      target: { type: 'Session', id: r.id },
      details: { method: r.method, seconds: Math.round((now - r.last_seen_at) / 1000) },
    });
    return null;
  }
  const u = getUser(p.sub);
  if (!u || !u.enabled || directoryRefused(u)) return null;
  const restricted = restrictionOf(u, r.second_factor, now);
  if (restricted && o.restricted !== true) return null;
  if (o.touch !== false && now - r.last_seen_at >= SEEN_EVERY_MS)
    core.db.run(
      'UPDATE sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?',
      now,
      idleMs() > 0 ? now + idleMs() : r.expires_at,
      r.id,
    );
  const seen = asSeenFrom(u, o.ip);
  return restricted ? { ...seen, restricted } : seen;
}
/**
 * Why a token that is Core's own gets no user: 'enroll_two_step' when its session may only enrol a second factor.
 * '' for anything else (no session, or a full one). For the answer a refused call gives the page.
 */
export function sessionRestriction(token: string | undefined): string {
  const u = userFromSession(token, { touch: false, restricted: true, ip: undefined });
  return u?.restricted ?? '';
}

/** A person's live sessions, the newest first. */
export function listSessions(user_id: string, current?: string): SessionInfo[] {
  const now = Date.now();
  const u = getUser(user_id);
  return core.db
    .all<SessionRow>('SELECT * FROM sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC', user_id)
    .filter((r) => (r.method === CI_SESSION_METHOD ? now < r.expires_at : alive(r, now)))
    .map((r) => {
      if (r.method === CI_SESSION_METHOD) {
        const ci = ciScopeOf(r);
        const ks = ci ? ciResolver(ci, r.id) : null;
        return {
          ...infoOf(r),
          idle_expires_at: r.expires_at,
          expires_at: r.expires_at,
          ...(ci
            ? { ci: { rule: ci.note.rule, who: ciWho(ci.note), access: ks?.access === 'View' ? ('View' as const) : ('Operate' as const) } }
            : {}),
        };
      }
      return { ...infoOf(r, u ? restrictionOf(u, r.second_factor, now) : ''), ...(r.id === current ? { current: true } : {}) };
    });
}
export const sessionInfo = (id: string): SessionInfo | undefined => {
  const r = sessionRow(id);
  return r ? infoOf(r) : undefined;
};
/**
 * When the person last signed in for this session, from its row: a session a sign-in made says when; one that carries
 * on after the account's credentials changed (`reissueSession`) keeps the time of the sign-in it carries on from, so
 * changing how an account signs in never makes a session look freshly signed in. A row from before the column (0) is
 * as old as it was made. Nothing for a session that is over or someone else's, a CI job's credential, or no session at
 * all (an API key).
 */
export function signedInAt(id: string | undefined, user_id: string, now = Date.now()): number | undefined {
  const r = id ? sessionRow(id) : undefined;
  if (!r || r.user_id !== user_id || r.method === CI_SESSION_METHOD || !alive(r, now)) return undefined;
  return r.signed_in_at > 0 ? Math.min(r.signed_in_at, r.created_at) : r.created_at;
}
/**
 * How long after a sign-in an account with nothing else to prove itself with (no password, no code: it signs in
 * through a provider) may change how it signs in: ten minutes.
 */
export const FRESH_SIGN_IN_MS = 10 * 60_000;
/** Whether this is a live session of that person's, signed in within the last ten minutes. */
export const signedInJustNow = (id: string | undefined, user_id: string, now = Date.now()): boolean => {
  const at = signedInAt(id, user_id, now);
  return at !== undefined && now - at <= FRESH_SIGN_IN_MS;
};

/** who ended it, for the event and the row: a user, or Core itself */
type By = User | null | undefined;
function auditRevoked(owner_id: string, ids: string[], by: By, reason: string) {
  if (!ids.length) return;
  const owner = getUser(owner_id);
  audit({
    action: 'session.revoked',
    actor: by ?? undefined,
    target: { type: 'User', id: owner_id, name: owner?.username },
    details: { reason, count: ids.length, sessions: ids, ...(ids.length === 1 ? { session_id: ids[0] } : {}) },
  });
}
/**
 * End one session of a user. False when it is not theirs or is over already. `reason`: signed_out | revoked |
 * revoked_by_admin | credentials_changed | disabled | deleted | directory | restored (a database restore, endRestoredSessions).
 */
export function revokeSession(user_id: string, id: string, o: { by?: By; reason: string }): boolean {
  const r = sessionRow(id);
  if (!r || r.user_id !== user_id || !alive(r, Date.now())) return false;
  endRow(r, o.by?.id ?? 'System', o.reason);
  auditRevoked(user_id, [id], o.by, o.reason);
  return true;
}
/** End every live session of a user (all but `except`): how many ended. One audit event names them. */
export function revokeSessionsOf(user_id: string, o: { by?: By; reason: string; except?: string }): number {
  const now = Date.now();
  const rows = core.db
    .all<SessionRow>('SELECT * FROM sessions WHERE user_id = ? AND revoked_at IS NULL', user_id)
    .filter((r) => r.id !== o.except && alive(r, now));
  for (const r of rows) endRow(r, o.by?.id ?? 'System', o.reason, now);
  auditRevoked(
    user_id,
    rows.map((r) => r.id),
    o.by,
    o.reason,
  );
  return rows.length;
}
/**
 * A database restore was swapped in at this start: every session it holds ends, and everyone signs in again. The
 * copy is the sessions as they stood when the backup was made: one that was ended since (signed out everywhere after a
 * theft, an admin's sign-out, a password changed, an account turned off and on again) would be alive again, for
 * whoever still holds its token. Ended by whoever staged the restore (Core, when that account is not in the copy),
 * with a reason of its own, `restored` (never as an admin's sign-out). How many ended.
 */
export function endRestoredSessions(): number {
  const restored = core.db.restored;
  if (!restored) return 0;
  const by = (restored.staged_by_id ? getUser(restored.staged_by_id) : undefined) ?? undefined;
  const now = Date.now();
  const rows = core.db.all<SessionRow>('SELECT * FROM sessions WHERE revoked_at IS NULL').filter((r) => alive(r, now));
  const of = new Map<string, string[]>();
  for (const r of rows) {
    endRow(r, by?.id ?? 'System', 'restored', now);
    of.set(r.user_id, [...(of.get(r.user_id) ?? []), r.id]);
  }
  for (const [user_id, ids] of of) auditRevoked(user_id, ids, by, 'restored');
  return rows.length;
}

/** Signing out: the session the token names ends. Its user, when there was one. */
export function revokeToken(token: string | undefined): User | undefined {
  const id = sessionIdOf(token);
  const r = id ? sessionRow(id) : undefined;
  if (!r || r.revoked_at) return undefined;
  const user = getUser(r.user_id);
  endRow(r, r.user_id, 'signed_out');
  return user;
}
/** Every session of the user ends (a password change, a disable, a directory's refusal). */
export const revokeAllSessions = (user_id: string, o: { by?: By; reason?: string } = {}) =>
  revokeSessionsOf(user_id, { by: o.by, reason: o.reason ?? 'credentials_changed' });

/** Rows of sessions that ended more than a week ago go (the audit log keeps what happened to them). */
export function sweepSessions(now = Date.now()) {
  const before = now - 7 * 86_400_000;
  core.db.run('DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)', before, before);
}
/** How many of everyone's live sessions a tighter absolute limit (hours) would end now. For the policy's preview. */
export function sessionsOlderThan(hours: number, now = Date.now()): number {
  return core.db
    .all<SessionRow>('SELECT * FROM sessions WHERE revoked_at IS NULL')
    .filter((r) => alive(r, now) && now >= r.created_at + hours * 3_600_000).length;
}

// ------------------------------------------------------------------ API keys
/** A new key: Manage and everywhere unless its scope says less (it is never widened afterwards; key-scope.ts). */
export function createApiKey(
  user_id: string,
  name: string,
  expires = 0,
  scope: { access: KeyAccess; where: KeyWhere; reveal_paths?: string[] } = { access: 'Manage', where: {} },
  allowed_cidrs: string[] = securityPolicy().networks.api_key_default_cidrs,
): { key: string; secret: string } {
  const key = `K-${randomBytes(15).toString('base64url')}`;
  const secret = `S-${randomBytes(30).toString('base64url')}`;
  core.db.run(
    'INSERT INTO api_keys (key, secret_hash, user_id, name, created_at, expires, access, scope, reveal_paths, allowed_cidrs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    key,
    hashSecret(secret),
    user_id,
    name,
    Date.now(),
    expires,
    scope.access,
    JSON.stringify(scope.where ?? {}),
    JSON.stringify(scope.reveal_paths ?? []),
    JSON.stringify(allowed_cidrs ?? []),
  );
  return { key, secret };
}

/** An API key's hash, made under the session key, starts with this: a row without it is no hash of Core's. */
const HASH_V2 = 'v2:';
const hmac64 = (key: string, s: string) => createHmac('sha256', key).update(s).digest('base64');
const sameText = (x: string, y: string) => {
  const a = Buffer.from(x);
  const b = Buffer.from(y);
  return a.length === b.length && timingSafeEqual(a, b);
};
export function hashSecret(s: string) {
  return `${HASH_V2}${hmac64(core.jwt_secret, s)}`;
}

/** a key refused for its network is said at most once a minute for each key and address */
const saidRefused = new Map<string, number>();
function auditRefusedNetwork(r: { key: string; name: string; user_id: string }, ip: string | undefined) {
  const k = `${r.key}|${ip ?? ''}`;
  const now = Date.now();
  if (now - (saidRefused.get(k) ?? 0) < 60_000) return;
  if (saidRefused.size > 5000) saidRefused.clear();
  saidRefused.set(k, now);
  const owner = getUser(r.user_id);
  audit({
    action: 'api_key.refused_network',
    outcome: 'denied',
    actor: owner ? { type: 'api_key', id: owner.id, name: owner.username } : { type: 'api_key', id: r.user_id },
    credential: r.key,
    target: { type: 'ApiKey', id: r.key, name: r.name },
    reason: 'err.policy.keyFromThisNetwork',
    details: { key_name: r.name, address: ip ? normalIp(ip) : '' },
    ...(ip ? { ip } : {}),
  });
}

/**
 * The person a key and its secret sign in, for a request from `ip`. Nobody when the secret is wrong, the key expired
 * or turned off (`disabled_at`), the request comes from outside the key's networks (`allowed_cidrs`; an address Core
 * was not told is outside any), its person is disabled, or the policy asks its person for two-step sign-in they have
 * not set up within their grace.
 */
export function userFromApiKey(key: string | undefined, secret: string | undefined, ip: string | undefined): User | null {
  if (!key || !secret) return null;
  const r = core.db.get<{
    key: string;
    name: string;
    secret_hash: string;
    user_id: string;
    expires: number;
    allowed_cidrs: string;
    disabled_at: number | null;
  }>('SELECT key, name, secret_hash, user_id, expires, allowed_cidrs, disabled_at FROM api_keys WHERE key = ?', key);
  if (!r) return null;
  // one session key, one form of hash: a row whose hash was made any other way signs nobody in
  if (!r.secret_hash.startsWith(HASH_V2) || !sameText(r.secret_hash, hashSecret(secret))) return null;
  if (r.expires && r.expires < Date.now()) return null;
  if (r.disabled_at) return null;
  // the secret was right: a refusal for where the request came from is the key's own event
  const cidrs = json<string[]>(r.allowed_cidrs, []);
  if (cidrs.length && !ipInCidrs(ip, cidrs)) {
    auditRefusedNetwork(r, ip);
    return null;
  }
  const u = userForKey(key, ip);
  if (u) core.db.run('UPDATE api_keys SET last_used_at = ? WHERE key = ?', Date.now(), key);
  return u;
}

interface KeyRow {
  key: string;
  user_id: string;
  name: string;
  expires: number;
  access: KeyAccess;
  scope: string;
  reveal_paths: string;
  disabled_at: number | null;
}
/**
 * The person a key acts as, carrying the key's scope (`key_scope`), read again now: a deleted or expired key, or a
 * disabled person, is nobody. Below Manage, or reaching only some resources, the object is no admin (every admin-only
 * check refuses it); permissions.ts reads the person's own admin from the scope. The secret is checked by
 * `userFromApiKey`; this is for a socket or an MCP session that proved it once and asks again who it is (with the
 * address it asks from: an admin outside the admin networks is no admin), and for a resource's unattended runs as the
 * key that saved it (no request, so no address: those keys are limited ones, never an admin's whole self).
 */
export function userForKey(key: string | undefined, ip?: string): User | null {
  if (!key) return null;
  // a CI job's credential is no stored key: nobody here (a socket, MCP, a saved resource's runs never act as one)
  if (key.startsWith(CI_KEY_PREFIX)) return null;
  const r = core.db.get<KeyRow>(
    'SELECT key, user_id, name, expires, access, scope, reveal_paths, disabled_at FROM api_keys WHERE key = ?',
    key,
  );
  if (!r) return null;
  if (r.expires && r.expires < Date.now()) return null;
  if (r.disabled_at) return null;
  const u = getUser(r.user_id);
  if (!u?.enabled || directoryRefused(u)) return null;
  // a person the policy asks for two-step sign-in, past their grace without it, acts through no key either
  if (!u.service_user && securityPolicy().two_step.required !== 'off' && twoStepState(u).overdue) return null;
  const where = json<KeyWhere>(r.scope, {});
  const access = (r.access || 'Manage') as KeyAccess;
  const person_admin = !!(u.admin || u.super_admin);
  const reveal_paths = json<string[]>(r.reveal_paths, []);
  const limited = access !== 'Manage' || !!(where.resources?.length || where.tags?.length);
  const as: User = {
    ...u,
    ...(limited ? { admin: false, super_admin: false } : {}),
    key_scope: { key: r.key, name: r.name, access, where, person_admin, ...(reveal_paths.length ? { reveal_paths } : {}) },
  };
  // a limited key is no admin anyway; a whole one is its person, seen from where the request came
  return ip === undefined && limited ? as : asSeenFrom(as, ip);
}

export function listApiKeys(user_id: string): ApiKey[] {
  return core.db
    .all<
      Omit<ApiKey, 'allowed_cidrs' | 'where' | 'reveal_paths'> & {
        scope: string;
        allowed_cidrs: string;
        reveal_paths: string;
        disabled_at: number | null;
      }
    >(
      'SELECT key, user_id, name, created_at, expires, last_used_at, access, scope, reveal_paths, allowed_cidrs, disabled_at, disabled_reason FROM api_keys WHERE user_id = ? ORDER BY created_at DESC',
      user_id,
    )
    .map(({ scope, allowed_cidrs, reveal_paths, disabled_at, disabled_reason, ...k }) => ({
      ...k,
      access: k.access || 'Manage',
      where: json<KeyWhere>(scope, {}),
      reveal_paths: json<string[]>(reveal_paths, []),
      allowed_cidrs: json<string[]>(allowed_cidrs, []),
      ...(disabled_at ? { disabled_at, disabled_reason } : {}),
    }));
}

/** The System operator, for schedules, webhooks and polls. */
export const SYSTEM_USER: User = {
  id: 'System',
  username: 'System',
  enabled: true,
  super_admin: true,
  admin: true,
  may_create_servers: true,
  may_create_builds: true,
  primary_login: 'Service',
  linked_logins: {},
  service_user: true,
  totp_enabled: false,
  passkeys: [],
  last_activity_view: 0,
  recents: {},
  all: {},
  created_at: 0,
  updated_at: 0,
};
