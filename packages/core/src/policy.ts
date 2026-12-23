/**
 * The security policy: one record that says who must use two-step sign-in, what a password must be, when an account
 * waits after wrong tries, how long sessions and API keys last and where admin calls and keys may come from.
 *
 *   - kept in `kv security_policy`, with a version that counts up with every save; a save is a `policy.changed` event
 *     that names each field that changed, with what it was and what it is now (settings, never a secret);
 *   - share links for secrets are not here: the secret manager keeps that switch with its own policy
 *     (secret-store.ts `secretsPolicy`, SetSecretsPolicy), and the Security policy page shows it beside these;
 *   - its defaults are the environment's: VIGIL_SECURITY_POLICY (JSON, any part of the record), VIGIL_SIGN_UPS,
 *     VIGIL_PASSWORD_MIN_LENGTH, VIGIL_SESSION_IDLE_S and VIGIL_JWT_TTL_S. With VIGIL_SECURITY_POLICY_LOCKED=1 the
 *     environment's policy is the policy and nothing here changes it;
 *   - a save that would shut its own author out is refused (`selfLockout`): admin networks that do not hold the
 *     address the save comes from.
 *
 * Everything that enforces it reads it through `securityPolicy()` at the moment it decides, so a save applies at once.
 */
import { gunzipSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { POLICY_BOUNDS, SIGN_UP_MODES, TWO_STEP_COUNTS, TWO_STEP_REQUIRED, cleanCidrs, ipInCidrs, normalIp } from '@vigil/shared';
import type { PolicyLimits, SecurityPolicy, SecurityPolicyRecord, TwoStepCounts, User } from '@vigil/shared';
import { core } from './core.ts';
import type { Db } from './db.ts';
import { HttpError, noteTwoStepCover } from './users.ts';
import { log } from './log.ts';

const KV = 'security_policy';
const DAY = 86_400_000;

export const policyLocked = () => /^(1|true|yes|on)$/i.test(process.env.VIGIL_SECURITY_POLICY_LOCKED ?? '');

/** What the environment allows at most: the policy tightens these, never loosens them. */
export function policyLimits(): PolicyLimits {
  return {
    idle_min_max: Math.floor(core.config.session_idle_s / 60),
    absolute_hours_max: Math.max(1, Math.floor(core.config.jwt_ttl_s / 3600)),
    password_min: core.config.password_min_length,
  };
}

/** The policy of an install nobody has changed: safe defaults, with the environment's limits. */
export function builtinPolicy(): SecurityPolicy {
  const l = policyLimits();
  return {
    accounts: { sign_up: 'off' },
    two_step: { required: 'off', groups: [], grace_days: 7, trust_provider_mfa: false, counts: 'any' },
    password: { min_length: l.password_min, max_length: 128, block_common: true, block_username: true },
    lockout: { attempts: 5, window_min: 15, lock_min: 15, notify_admins: true },
    sessions: { idle_min: l.idle_min_max, absolute_hours: l.absolute_hours_max },
    networks: { admin_cidrs: [], api_key_default_cidrs: [] },
    api_keys: { max_days: 0, idle_days: 0, require_expiry: false },
  };
}

// i18n-dynamic: err.policy.
const refuse = (code: string, params?: Record<string, unknown>) => new HttpError(400, { code: `err.policy.${code}`, params });

function whole(v: unknown, [min, max]: readonly [number, number], field: string, also: number[] = []): number {
  const n = Number(v);
  if (!Number.isInteger(n) || (!also.includes(n) && (n < min || n > max))) throw refuse('aNumberOutOfRange', { field, min, max });
  return n;
}
function oneOf<T extends string>(v: unknown, among: readonly T[], field: string): T {
  if (typeof v !== 'string' || !among.includes(v as T)) throw refuse('notOneOf', { field, among: among.join(', ') });
  return v as T;
}
const flag = (v: unknown, field: string): boolean => {
  if (typeof v !== 'boolean') throw refuse('notYesOrNo', { field });
  return v;
};
function ranges(v: unknown, field: string): string[] {
  const { cidrs, bad } = cleanCidrs(v ?? []);
  if (bad.length) throw refuse('notANetwork', { field, value: bad[0] });
  if (cidrs.length > POLICY_BOUNDS.cidrs) throw refuse('tooManyNetworks', { field, max: POLICY_BOUNDS.cidrs });
  return cidrs;
}

/**
 * A policy as someone sent it, laid over `base` and checked: every field of the record, in its bounds. What it leaves
 * out keeps `base`'s value; a field that is not the policy's is refused (a typo never silently means "off").
 */
export function cleanPolicy(
  input: unknown,
  base: SecurityPolicy,
  o: { groupExists?: (id: string) => string | undefined } = {},
): SecurityPolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw refuse('notAPolicy');
  const i = input as Record<string, unknown>;
  const META = ['version', 'updated_at', 'updated_by', 'two_step_since'];
  for (const k of Object.keys(i)) if (!(k in base) && !META.includes(k)) throw refuse('unknownField', { field: k });
  const part = <K extends keyof SecurityPolicy>(k: K): SecurityPolicy[K] => {
    const given = i[k];
    if (given === undefined) return base[k];
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw refuse('notAPolicy');
    for (const f of Object.keys(given)) if (!(f in base[k])) throw refuse('unknownField', { field: `${k}.${f}` });
    return { ...base[k], ...(given as object) };
  };
  const l = policyLimits();
  const a = part('accounts');
  const t = part('two_step');
  const p = part('password');
  const lo = part('lockout');
  const s = part('sessions');
  const n = part('networks');
  const k = part('api_keys');

  const required = oneOf(t.required, TWO_STEP_REQUIRED, 'two_step.required');
  let groups = Array.isArray(t.groups) ? [...new Set(t.groups.map((x) => String(x ?? '')).filter(Boolean))] : [];
  if (groups.length > POLICY_BOUNDS.groups) throw refuse('tooManyGroups', { max: POLICY_BOUNDS.groups });
  if (o.groupExists) {
    // a group the stored policy names already may be gone since (a blueprint, or Vigil 1.1.3 and older, deleted it): that
    // refuses no save of something else. It leaves the policy with the next save while another group is still named;
    // the last one stays named, so the requirement never turns into nobody without an admin choosing that
    const known = groups.map((g) => {
      const id = o.groupExists!(g);
      if (!id && !base.two_step.groups.includes(g)) throw refuse('noSuchGroup', { group: g });
      return { ref: g, id };
    });
    const there = known.flatMap((g) => (g.id ? [g.id] : []));
    groups = [...new Set(there.length ? there : known.map((g) => g.ref))];
  }
  if (required === 'groups' && !groups.length) throw refuse('nameAGroup');

  const min_length = whole(
    p.min_length,
    [Math.max(POLICY_BOUNDS.password_min[0], l.password_min), POLICY_BOUNDS.password_min[1]],
    'password.min_length',
  );
  const max_length = whole(p.max_length, POLICY_BOUNDS.password_max, 'password.max_length');
  if (max_length < min_length)
    throw refuse('aNumberOutOfRange', { field: 'password.max_length', min: min_length, max: POLICY_BOUNDS.password_max[1] });

  // sessions only tighten what the environment sets; where it sets no idle limit, the policy may (0 keeps none)
  const idle_min =
    l.idle_min_max > 0
      ? whole(s.idle_min, [POLICY_BOUNDS.idle_min[0], Math.max(POLICY_BOUNDS.idle_min[0], l.idle_min_max)], 'sessions.idle_min')
      : whole(s.idle_min, POLICY_BOUNDS.idle_min, 'sessions.idle_min', [0]);
  const absolute_hours = whole(s.absolute_hours, [POLICY_BOUNDS.absolute_hours[0], l.absolute_hours_max], 'sessions.absolute_hours');

  return {
    accounts: { sign_up: oneOf(a.sign_up, SIGN_UP_MODES, 'accounts.sign_up') },
    two_step: {
      required,
      groups: required === 'groups' ? groups : [],
      grace_days: whole(t.grace_days, POLICY_BOUNDS.grace_days, 'two_step.grace_days'),
      trust_provider_mfa: flag(t.trust_provider_mfa, 'two_step.trust_provider_mfa'),
      // what counts as two-step: every second step unless the policy asks for a stronger kind (a record saved before
      // this choice existed has none: every second step, as it was)
      counts: oneOf(t.counts ?? 'any', TWO_STEP_COUNTS, 'two_step.counts'),
    },
    password: {
      min_length,
      max_length,
      block_common: flag(p.block_common, 'password.block_common'),
      block_username: flag(p.block_username, 'password.block_username'),
    },
    lockout: {
      attempts: whole(lo.attempts, POLICY_BOUNDS.attempts, 'lockout.attempts'),
      window_min: whole(lo.window_min, POLICY_BOUNDS.window_min, 'lockout.window_min'),
      lock_min: whole(lo.lock_min, POLICY_BOUNDS.lock_min, 'lockout.lock_min'),
      notify_admins: flag(lo.notify_admins, 'lockout.notify_admins'),
    },
    sessions: { idle_min, absolute_hours },
    networks: {
      admin_cidrs: ranges(n.admin_cidrs, 'networks.admin_cidrs'),
      api_key_default_cidrs: ranges(n.api_key_default_cidrs, 'networks.api_key_default_cidrs'),
    },
    api_keys: {
      max_days: whole(k.max_days, POLICY_BOUNDS.key_max_days, 'api_keys.max_days'),
      idle_days: whole(k.idle_days, POLICY_BOUNDS.key_idle_days, 'api_keys.idle_days'),
      require_expiry: flag(k.require_expiry, 'api_keys.require_expiry'),
    },
  };
}

/** The environment's policy: the built-in one, with VIGIL_SIGN_UPS and VIGIL_SECURITY_POLICY laid over it. */
function environmentPolicy(): SecurityPolicy {
  let p = builtinPolicy();
  const signUps = (process.env.VIGIL_SIGN_UPS ?? '').trim().toLowerCase();
  if (signUps) {
    if (!(SIGN_UP_MODES as readonly string[]).includes(signUps))
      throw new Error(`VIGIL_SIGN_UPS is ${JSON.stringify(signUps.slice(0, 40))}: it is off or approval`);
    p = { ...p, accounts: { sign_up: signUps as SecurityPolicy['accounts']['sign_up'] } };
  }
  const raw = (process.env.VIGIL_SECURITY_POLICY ?? '').trim();
  if (raw) {
    let given: unknown;
    try {
      given = JSON.parse(raw);
    } catch {
      throw new Error('VIGIL_SECURITY_POLICY is not JSON (as {"two_step":{"required":"everyone"}})');
    }
    try {
      p = cleanPolicy(given, p);
    } catch (e) {
      throw new Error(`VIGIL_SECURITY_POLICY: ${(e as Error).message}`);
    }
  }
  return p;
}

// ------------------------------------------------------------------ the record
let cached: { db: Db; stored: string | undefined; record: SecurityPolicyRecord } | null = null;
/** For a test that changes the environment under a running process. */
export const forgetPolicyCache = () => void (cached = null);

/** The policy in force now. */
export function securityPolicy(): SecurityPolicyRecord {
  // the stored record is looked at each time, and read again only when it is another: the shell's way back in
  // (reset-password --clear-admin-networks) writes it from a process of its own while Core runs
  const text = core.db.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', KV)?.value;
  if (cached && cached.db === core.db && cached.stored === text) return cached.record;
  const env = environmentPolicy();
  const stored = policyLocked() || !text ? undefined : (JSON.parse(text) as Partial<SecurityPolicyRecord>);
  let policy = env;
  if (stored) {
    try {
      // a stored record is laid over today's environment, so a limit the environment has since tightened holds
      policy = cleanPolicy(clampToLimits(stored), env);
    } catch (e) {
      log.error(
        `The stored security policy cannot be read (${(e as Error).message}): the environment's policy is in force until it is saved again`,
      );
    }
  }
  const record: SecurityPolicyRecord = {
    ...policy,
    version: stored?.version ?? 0,
    updated_at: stored?.updated_at ?? 0,
    updated_by: stored?.updated_by ?? '',
    two_step_since: stored?.two_step_since ?? 0,
  };
  cached = { db: core.db, stored: text, record };
  return record;
}

/** A stored policy's session and password limits, held inside what the environment allows today. */
function clampToLimits(p: Partial<SecurityPolicyRecord>): Partial<SecurityPolicyRecord> {
  const l = policyLimits();
  const out = structuredClone(p);
  if (out.sessions) {
    if (l.idle_min_max > 0)
      out.sessions.idle_min = Math.min(
        Math.max(out.sessions.idle_min || l.idle_min_max, POLICY_BOUNDS.idle_min[0]),
        Math.max(POLICY_BOUNDS.idle_min[0], l.idle_min_max),
      );
    out.sessions.absolute_hours = Math.min(out.sessions.absolute_hours, l.absolute_hours_max);
  }
  if (out.password) out.password.min_length = Math.max(out.password.min_length, l.password_min);
  return out;
}

/** The parts of a record that are the policy (what a person sets). */
export function policyOf(r: SecurityPolicyRecord): SecurityPolicy {
  const { version: _v, updated_at: _a, updated_by: _b, two_step_since: _s, ...p } = r;
  return p;
}

const show = (v: unknown): string => (Array.isArray(v) ? (v.length ? v.join(' ') : 'none') : String(v));
/** What differs between two policies: `field: was → is`, for the audit log and the preview. */
export function policyChanges(was: SecurityPolicy, now: SecurityPolicy): string[] {
  const out: string[] = [];
  for (const section of Object.keys(now) as (keyof SecurityPolicy)[]) {
    const a = was[section] as Record<string, unknown>;
    const b = now[section] as Record<string, unknown>;
    for (const f of Object.keys(b))
      if (JSON.stringify(a[f]) !== JSON.stringify(b[f])) out.push(`${section}.${f}: ${show(a[f])} → ${show(b[f])}`);
  }
  return out;
}

/** Why a save from this address would shut its own author out, when it would. */
export function selfLockout(next: SecurityPolicy, ip: string | undefined): { code: string; params?: Record<string, unknown> } | undefined {
  if (next.networks.admin_cidrs.length && !ipInCidrs(ip, next.networks.admin_cidrs))
    return { code: 'err.policy.yourAddressIsOutside', params: { address: ip ? normalIp(ip) : 'unknown' } };
  return undefined;
}

/**
 * Whether `next` asks more people for two-step than `was` did, or a stronger kind of the same people (grace starts
 * again for them: someone whose authenticator app counted until now has the policy's days to add a key).
 */
export const twoStepWidened = (was: SecurityPolicy['two_step'], next: SecurityPolicy['two_step']) => {
  if (next.required === 'off') return false;
  if (was.required !== next.required) return true;
  if (TWO_STEP_COUNTS.indexOf(next.counts ?? 'any') > TWO_STEP_COUNTS.indexOf(was.counts ?? 'any')) return true;
  return next.required === 'groups' && next.groups.some((g) => !was.groups.includes(g));
};
/** What counts as two-step now: the policy's choice while it asks anyone for two-step, every second step otherwise. */
export const twoStepCounts = (policy: Pick<SecurityPolicy, 'two_step'> = securityPolicy()): TwoStepCounts =>
  policy.two_step.required === 'off' ? 'any' : (policy.two_step.counts ?? 'any');

/** groups renamed while the environment's policy named them: the name it says, and the groups that had it */
const RENAMED_KV = 'policy_groups_renamed';
type Renamed = Record<string, string[]>;
/**
 * The ids of the groups a policy names: each by its id, or (as VIGIL_SECURITY_POLICY can only say it) by its name, also
 * the one it had before a rename.
 */
const namedGroups = (named: string[]): string[] => {
  const renamed = core.db.kvGet<Renamed>(RENAMED_KV) ?? {};
  const groups = [...named, ...named.flatMap((n) => (Object.hasOwn(renamed, n) ? renamed[n]! : []))];
  return core.db
    .all<{ id: string }>(
      'SELECT id FROM user_groups WHERE id IN (SELECT value FROM json_each(?)) OR name IN (SELECT value FROM json_each(?))',
      JSON.stringify(groups),
      JSON.stringify(named),
    )
    .map((r) => r.id);
};
/** The policy as it is shown: a group it names by a name it had before is named by its id, so the page finds it. */
export function policyShown(): SecurityPolicyRecord {
  const p = securityPolicy();
  const groups = p.two_step.groups.flatMap((g) => {
    const ids = namedGroups([g]);
    return ids.length === 1 ? ids : [g];
  });
  return { ...p, two_step: { ...p.two_step, groups } };
}
/** Refuses to delete a group while the policy asks its members for two-step sign-in: gone, it would ask nobody, unsaid. */
export function refuseWhilePolicyNames(g: { id: string; name: string }) {
  const t = securityPolicy().two_step;
  if (t.required === 'groups' && namedGroups(t.groups).includes(g.id))
    throw new HttpError(409, { code: 'err.policy.theGroupIsNamed', params: { name: g.name } });
}

/**
 * A group is about to get another name. VIGIL_SECURITY_POLICY can only name it by the one it had, so that name goes on
 * meaning this group: under the new one the requirement would otherwise end unsaid. (By its id, a rename changes nothing.)
 */
export function noteGroupRename(g: { id: string; name: string }) {
  const t = securityPolicy().two_step;
  if (t.required !== 'groups' || !t.groups.includes(g.name)) return;
  const renamed = core.db.kvGet<Renamed>(RENAMED_KV) ?? {};
  const had = Object.hasOwn(renamed, g.name) ? renamed[g.name]! : [];
  core.db.kvSet(RENAMED_KV, { ...renamed, [g.name]: [...new Set([...had, g.id])] });
}

/** Save a checked policy. Returns the record and what changed. */
export function storePolicy(next: SecurityPolicy, by: User): { record: SecurityPolicyRecord; changes: string[] } {
  if (policyLocked()) throw new HttpError(403, { code: 'err.policy.lockedByTheEnvironment' });
  const was = securityPolicy();
  const changes = policyChanges(policyOf(was), next);
  const now = Date.now();
  const record: SecurityPolicyRecord = {
    ...next,
    version: was.version + 1,
    updated_at: now,
    updated_by: by.id,
    two_step_since: twoStepWidened(was.two_step, next.two_step) ? now : next.two_step.required === 'off' ? 0 : was.two_step_since || now,
  };
  core.db.kvSet(KV, record);
  cached = null;
  // whoever it asks from now on has the time the policy gives from now
  noteTwoStepCover();
  return { record, changes };
}

/** Back to the environment's policy for its networks only (the shell's way out of a lockout by address). */
export function clearPolicyNetworks(): boolean {
  const stored = core.db.kvGet<SecurityPolicyRecord>(KV);
  if (!stored?.networks?.admin_cidrs?.length) return false;
  core.db.kvSet(KV, {
    ...stored,
    networks: { ...stored.networks, admin_cidrs: [] },
    version: (stored.version ?? 0) + 1,
    updated_at: Date.now(),
    updated_by: 'System',
  });
  cached = null;
  return true;
}

// ------------------------------------------------------------------ sessions
/** How long a session may go unused, in ms (0: no idle limit): the tighter of the environment's and the policy's. */
export function sessionIdleMs(): number {
  const env = core.config.session_idle_s * 1000;
  const pol = securityPolicy().sessions.idle_min * 60_000;
  if (!env) return pol;
  return pol ? Math.min(env, pol) : env;
}
/** How long a session lasts at most, in ms. */
export const sessionAbsoluteMs = (): number => Math.min(core.config.jwt_ttl_s * 1000, securityPolicy().sessions.absolute_hours * 3_600_000);

// ------------------------------------------------------------------ passwords
let common: Set<string> | null = null;
/** The bundled list: the 20,000 most used passwords of eight characters or more (assets/common-passwords.txt.gz). */
function commonPasswords(): Set<string> {
  if (common) return common;
  const file = new URL('../assets/common-passwords.txt.gz', import.meta.url);
  common = existsSync(file) ? new Set(gunzipSync(readFileSync(file)).toString('utf8').split('\n').filter(Boolean)) : new Set();
  if (!common.size)
    log.error('The common-passwords list is missing (packages/core/assets/common-passwords.txt.gz): common passwords are not refused');
  return common;
}

/**
 * A new password against the policy (NIST SP 800-63B): long enough, not longer than the limit, not one of the most
 * used, and not holding the account's own name. No rules about which characters: they make passwords worse.
 */
export function checkPassword(pw: unknown, o: { username?: string } = {}): asserts pw is string {
  const p = securityPolicy().password;
  const length = typeof pw === 'string' ? [...pw].length : 0;
  if (typeof pw !== 'string' || length < p.min_length)
    throw new HttpError(400, { code: 'err.users.passwordsAreAtLeastNCharacters', params: { n: p.min_length } });
  if (length > p.max_length) throw new HttpError(400, { code: 'err.policy.passwordsAreAtMostNCharacters', params: { n: p.max_length } });
  const lower = pw.toLowerCase();
  if (p.block_common && commonPasswords().has(lower)) throw new HttpError(400, { code: 'err.policy.thatPasswordIsCommon' });
  if (p.block_username && o.username) {
    const name = o.username.toLowerCase();
    // the name itself, and for a name that is an email address the part before the @
    for (const part of new Set([name, name.split('@')[0]!])) {
      if (part.length >= 4 && lower.includes(part)) throw new HttpError(400, { code: 'err.policy.thePasswordHoldsTheUsername' });
    }
  }
}

// ------------------------------------------------------------------ two-step
export interface TwoStepState {
  /** the policy asks this person for two-step sign-in */
  required: boolean;
  /** they have a second step that counts (`twoStepCounts`: any, or the stronger kind the policy asks for) */
  enrolled: boolean;
  /** when they must have one (ms); 0 when nothing is asked of them */
  deadline: number;
  /** required, not enrolled, and the grace is over: their sessions may only enrol */
  overdue: boolean;
}

/** Whether the policy's two-step requirement covers this person (service users never: their keys have their own rules). */
function twoStepCovers(
  u: Pick<User, 'id' | 'admin' | 'super_admin' | 'service_user'>,
  groupIdsOf: (user_id: string) => string[],
  policy = securityPolicy(),
): boolean {
  if (u.service_user || u.id === 'System') return false;
  const t = policy.two_step;
  if (t.required === 'off') return false;
  if (t.required === 'everyone') return true;
  if (t.required === 'admins') return !!(u.admin || u.super_admin);
  const mine = groupIdsOf(u.id);
  return namedGroups(t.groups).some((g) => mine.includes(g));
}

/** `from`: when the requirement began for this person, when that is later than the policy (users.ts `twoStepFrom`). */
export function twoStepStateOf(
  u: Pick<User, 'id' | 'admin' | 'super_admin' | 'service_user' | 'created_at'>,
  enrolled: boolean,
  groupIdsOf: (user_id: string) => string[],
  now = Date.now(),
  policy = securityPolicy(),
  from = 0,
): TwoStepState {
  const required = twoStepCovers(u, groupIdsOf, policy);
  if (!required) return { required: false, enrolled, deadline: 0, overdue: false };
  const deadline = Math.max(u.created_at ?? 0, policy.two_step_since, from) + policy.two_step.grace_days * DAY;
  return { required, enrolled, deadline, overdue: !enrolled && now >= deadline };
}

/** `amr` values that say the provider asked for more than a password (RFC 8176). */
const AMR_SECOND = new Set(['mfa', 'otp', 'hwk', 'swk']);
/** Whether an ID token's `amr` says the provider asked for a second factor. Anything but a list of strings says nothing. */
export function amrSaysSecondFactor(amr: unknown): boolean {
  if (!Array.isArray(amr)) return false;
  return amr.some((x) => typeof x === 'string' && AMR_SECOND.has(x.toLowerCase()));
}

// ------------------------------------------------------------------ networks
/** Whether a request from `ip` may act as an admin (always, while the policy names no admin networks). */
export const adminNetworkAllows = (ip: string | undefined): boolean => ipInCidrs(ip, securityPolicy().networks.admin_cidrs);

// ------------------------------------------------------------------ API keys
/**
 * A new key's expiry under the policy: 0 (never) only while no expiry is required and no maximum is set; never past
 * `max_days` from now.
 */
export function checkKeyExpiry(expires: number, now = Date.now()) {
  const k = securityPolicy().api_keys;
  if (!expires && (k.require_expiry || k.max_days > 0))
    throw new HttpError(400, {
      code: k.max_days > 0 ? 'err.policy.keysExpireWithinNDays' : 'err.policy.keysNeedAnExpiry',
      params: { n: k.max_days },
    });
  // a minute's slack: the page works the date out a moment before Core reads it
  if (expires && k.max_days > 0 && expires > now + k.max_days * DAY + 60_000)
    throw new HttpError(400, { code: 'err.policy.keysExpireWithinNDays', params: { n: k.max_days } });
}
/**
 * Whether a key lasts longer from now than the policy allows a new one to (an older key is listed, never silently
 * changed). Counted from now as a new key's expiry is, so a key given the policy's longest life today is over it no more.
 */
export function keyOverPolicy(
  k: { expires: number },
  p: SecurityPolicy['api_keys'] = securityPolicy().api_keys,
  now = Date.now(),
): boolean {
  if (!k.expires) return p.require_expiry || p.max_days > 0;
  return p.max_days > 0 && k.expires > now + p.max_days * DAY + 60_000;
}
