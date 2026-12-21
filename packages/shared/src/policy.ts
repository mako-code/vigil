/**
 * The security policy, account lifecycle, live roles and SCIM: what Core, the web and the CLI agree on.
 *
 * The policy is one record (Core: policy.ts; Settings › Access › Security policy). Its networks are CIDR ranges, read
 * by the pure functions here so the page can say whether an address is inside before anything is saved.
 */
import type { PermissionLevel, ResourceType, SpecificPermission } from './common.ts';
import type { PermissionLevelAndSpecifics } from './common-schema.ts';
import type { UserTarget } from './entities.ts';

// ------------------------------------------------------------------ the policy
export const TWO_STEP_REQUIRED = ['off', 'admins', 'everyone', 'groups'] as const;
export type TwoStepRequired = (typeof TWO_STEP_REQUIRED)[number];
/**
 * What counts as two-step sign-in for the people the policy names: any second step (an authenticator app, a passkey or
 * a security key), a phishing-resistant one (a passkey or a security key: a code from an app alone does not count), or
 * a key bound to one device (a credential that cannot be copied: a synced passkey does not count).
 */
export const TWO_STEP_COUNTS = ['any', 'phishing_resistant', 'device_bound'] as const;
export type TwoStepCounts = (typeof TWO_STEP_COUNTS)[number];
/**
 * Whether one credential (a passkey or a security key) is a second step a choice takes: any of them, but for a key
 * bound to one device, only one whose authenticator said it stays there. A credential whose binding is unknown (added
 * before bindings were kept) is no device-bound one.
 */
export const credentialCounts = (k: { device_type?: string }, counts: TwoStepCounts = 'any'): boolean =>
  counts !== 'device_bound' || k.device_type === 'singleDevice';
/**
 * The one rule for whether an account has the second step a choice asks for. Core asks it wherever two-step is
 * decided: at enrolment (the enrol-only session, an API key's refusal, the users list, the policy's preview) and at
 * sign-in (`signInTakesOnlyTheKey`: what the second step accepts). The policy page asks the same code.
 */
export function meetsTwoStep(u: { totp_enabled?: boolean; passkeys?: { device_type?: string }[] }, counts: TwoStepCounts = 'any'): boolean {
  if ((u.passkeys ?? []).some((k) => credentialCounts(k, counts))) return true;
  // a code from an authenticator app counts only where any second step does
  return counts === 'any' && !!u.totp_enabled;
}
/**
 * Whether a sign-in of this person takes only a credential that counts (or a recovery code): the policy names them
 * (`covered`), asks for more than any second step, and they have a credential that meets it. Then a code from an
 * authenticator app is refused at the second step, and so is a credential that does not count (a synced passkey
 * where a key bound to one device is asked): a phished code must not sign in someone whose policy asks for their key.
 * Someone who has no such credential yet is not held up here: they sign in as before and are sent to set one up.
 */
export function signInTakesOnlyTheKey(
  u: { totp_enabled?: boolean; passkeys?: { device_type?: string }[] },
  counts: TwoStepCounts,
  covered: boolean,
): boolean {
  return covered && counts !== 'any' && meetsTwoStep(u, counts);
}
/** A second step an account can have: a code from an authenticator app, a passkey, a security key. */
export const SECOND_STEPS = ['totp', 'passkey', 'security_key'] as const;
export type SecondStep = (typeof SECOND_STEPS)[number];
/**
 * Where an account stands with two-step sign-in, whole: what it has, what a sign-in asks for after the first step
 * today, what the security policy asks of this person, and what is still missing. The one answer every place that
 * says "two-step sign-in is on" reads (`twoStepStatus`): the sign-in itself, Your account, the users list, a user's
 * page, the policy's preview.
 */
export interface TwoStepStatus {
  /** the second steps the account has, in the order of `SECOND_STEPS` */
  has: SecondStep[];
  /**
   * what a sign-in asks for after the password (or a provider's sign-in) today: any one of them. Empty: the first
   * step alone signs in. Fewer than `has` where the policy asks this person for their key and they have one that
   * counts: then a code from the app is refused, and so is a credential that does not count.
   */
  asks: SecondStep[];
  /** the security policy names this person */
  required: boolean;
  /** what the policy counts as two-step (`any` while it asks nobody) */
  counts: TwoStepCounts;
  /** the account has a second step the policy's choice takes (`meetsTwoStep`) */
  ok: boolean;
  /** the policy names this person and they have nothing that counts yet: what to add is `counts` */
  missing: boolean;
  /** a sign-in takes only a credential that counts, or a recovery code (`signInTakesOnlyTheKey`) */
  only_key: boolean;
}
/** `TwoStepStatus` as Core answers it: with when the person must have what the policy asks (ms; 0 when it does not name them). */
export interface TwoStepStatusResult extends TwoStepStatus {
  deadline: number;
}
/**
 * The one function for where an account stands with two-step sign-in. `counts` is the policy's choice, `covered`
 * whether the policy names this person. A credential with no kind is a passkey (a row from before kinds were kept).
 */
export function twoStepStatus(
  u: { totp_enabled?: boolean; passkeys?: { kind?: string; device_type?: string }[] },
  counts: TwoStepCounts = 'any',
  covered = false,
): TwoStepStatus {
  const keys = u.passkeys ?? [];
  const kindOf = (k: { kind?: string }): SecondStep => (k.kind === 'security_key' ? 'security_key' : 'passkey');
  const among = (list: { kind?: string }[]) => {
    const kinds = new Set<SecondStep>(list.map(kindOf));
    return SECOND_STEPS.filter((s) => s !== 'totp' && kinds.has(s));
  };
  const has: SecondStep[] = [...(u.totp_enabled ? (['totp'] as const) : []), ...among(keys)];
  const ok = meetsTwoStep(u, counts);
  const only_key = signInTakesOnlyTheKey(u, counts, covered);
  return {
    has,
    asks: only_key ? among(keys.filter((k) => credentialCounts(k, counts))) : has,
    required: covered,
    counts,
    ok,
    missing: covered && !ok,
    only_key,
  };
}
export const SIGN_UP_MODES = ['off', 'approval'] as const;
export type SignUpMode = (typeof SIGN_UP_MODES)[number];

export interface SecurityPolicy {
  accounts: {
    /** the sign-up form: `off` (people come in by invitation, single sign-on or SCIM), or `approval` (anyone may ask, an admin enables them) */
    sign_up: SignUpMode;
  };
  two_step: {
    required: TwoStepRequired;
    /** user group ids, when `required` is `groups` */
    groups: string[];
    /** how long someone who must enrol may still work without it, counted from when the requirement began for them */
    grace_days: number;
    /** a single sign-on whose provider says it asked for a second factor (`amr`) counts as two-step */
    trust_provider_mfa: boolean;
    /** what counts as two-step for the people `required` names (`any` unless chosen: every second step) */
    counts: TwoStepCounts;
  };
  password: { min_length: number; max_length: number; block_common: boolean; block_username: boolean };
  lockout: { attempts: number; window_min: number; lock_min: number; notify_admins: boolean };
  sessions: { idle_min: number; absolute_hours: number };
  networks: { admin_cidrs: string[]; api_key_default_cidrs: string[] };
  api_keys: { max_days: number; idle_days: number; require_expiry: boolean };
}

/** The policy as stored and returned: the record, and what Core adds about it. */
export interface SecurityPolicyRecord extends SecurityPolicy {
  /** counts up with every save */
  version: number;
  updated_at: number;
  updated_by: string;
  /** when the two-step requirement last began (off → required, or a wider `required`): grace is counted from here */
  two_step_since: number;
}

/** What `GetSecurityPolicy` answers: the policy, the limits it may be set within, and what Core sees of the caller. */
export interface SecurityPolicyView {
  policy: SecurityPolicyRecord;
  /** VIGIL_SECURITY_POLICY_LOCKED: the policy is what the environment says and cannot be changed here */
  locked: boolean;
  limits: PolicyLimits;
  /** the address Core sees this request come from (what `admin_cidrs` is checked against) */
  your_address: string;
  /** whether a proxy is trusted to name the client's address (VIGIL_TRUSTED_PROXIES) */
  trusted_proxies: boolean;
  /** VIGIL_DISABLE_USER_REGISTRATION: no new accounts at all, whatever `sign_up` says */
  registration_closed: boolean;
}
export interface PolicyLimits {
  /** the environment's session limits: the policy may only tighten them (0: the environment sets none) */
  idle_min_max: number;
  absolute_hours_max: number;
  /** the environment's shortest password (VIGIL_PASSWORD_MIN_LENGTH): the policy may only ask for more */
  password_min: number;
}

export const POLICY_BOUNDS = {
  grace_days: [0, 90],
  password_min: [8, 128],
  password_max: [64, 256],
  attempts: [3, 20],
  window_min: [1, 1440],
  lock_min: [1, 1440],
  idle_min: [5, 43_200],
  absolute_hours: [1, 2160],
  key_max_days: [0, 3650],
  key_idle_days: [0, 3650],
  cidrs: 50,
  groups: 100,
} as const;

/** What a save would do, before it is saved (`PreviewSecurityPolicy`). */
export interface SecurityPolicyPreview {
  /** what differs from the policy in force, as field paths (`two_step.required`) */
  changes: string[];
  two_step: {
    /** people the requirement covers who have no second factor yet */
    must_enrol: { id: string; username: string; admin: boolean; sso_only: boolean; deadline: number }[];
    covered: number;
    /** of the people covered, how many already have what each choice of `counts` asks for */
    meets: { any: number; phishing_resistant: number; device_bound: number };
    /**
     * of the people covered, how many will from then on sign in only with their key (or a recovery code): they have a
     * credential the policy's choice takes, so a code from an authenticator app is refused at their second step
     */
    key_at_sign_in: number;
    /** of those, how many use an authenticator app now: the people for whom a sign-in changes */
    code_refused: number;
  };
  api_keys: {
    /** keys that last longer than `max_days`, or never expire while an expiry is required */
    over_limit: { key: string; name: string; username: string; expires: number }[];
    /** keys not used for `idle_days` (the daily job turns these off) */
    idle: { key: string; name: string; username: string; last_used_at: number }[];
  };
  sessions: { would_end: number };
  networks: {
    your_address: string;
    /** false: this save would shut your own address out of admin calls (the save is refused) */
    you_are_inside: boolean;
    admins_outside: { id: string; username: string; address: string }[];
    keys_restricted_by_default: boolean;
  };
  /** why the save would be refused (err.policy.*), when it would be */
  refusal?: { code: string; params?: Record<string, unknown> };
}

// ------------------------------------------------------------------ addresses
/** An address as 16 bytes (IPv4 as ::ffff:a.b.c.d), or null when it is none. */
export function ipBytes(ip: string): Uint8Array | null {
  let s = String(ip ?? '').trim();
  if (!s) return null;
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const out = new Uint8Array(16);
  const v4 = (t: string): number[] | null => {
    const p = t.split('.');
    if (p.length !== 4) return null;
    const n: number[] = [];
    for (const x of p) {
      if (!/^(0|[1-9]\d{0,2})$/.test(x)) return null;
      const v = Number(x);
      if (v > 255) return null;
      n.push(v);
    }
    return n;
  };
  if (!s.includes(':')) {
    const b = v4(s);
    if (!b) return null;
    out[10] = 0xff;
    out[11] = 0xff;
    out.set(b, 12);
    return out;
  }
  // IPv6, perhaps with an IPv4 tail
  let tail: number[] | null = null;
  const lastColon = s.lastIndexOf(':');
  if (s.slice(lastColon + 1).includes('.')) {
    tail = v4(s.slice(lastColon + 1));
    if (!tail) return null;
    s = `${s.slice(0, lastColon + 1)}0:0`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const groups = (t: string): number[] | null => {
    if (t === '') return [];
    const g: number[] = [];
    for (const x of t.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(x)) return null;
      g.push(parseInt(x, 16));
    }
    return g;
  };
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  if (!head || !rest) return null;
  const fill = 8 - head.length - rest.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = [...head, ...Array.from({ length: halves.length === 2 ? fill : 0 }, () => 0), ...rest];
  if (all.length !== 8) return null;
  all.forEach((g, i) => {
    out[i * 2] = g >> 8;
    out[i * 2 + 1] = g & 0xff;
  });
  if (tail) out.set(tail, 12);
  return out;
}

const isMapped = (b: Uint8Array) => b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff;

export interface Cidr {
  bytes: Uint8Array;
  /** prefix length over the 128-bit form */
  bits: number;
  /** as written back: the network address and its prefix */
  text: string;
}

/**
 * A range as people write it: `10.0.0.0/8`, `192.168.1.7` (one address), `2001:db8::/32`. Null when it is none. An
 * IPv4 range also matches the same address written as IPv4-mapped IPv6 (`::ffff:10.1.2.3`).
 */
export function parseCidr(raw: string): Cidr | null {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 64) return null;
  const slash = s.indexOf('/');
  const addr = slash < 0 ? s : s.slice(0, slash);
  const bytes = ipBytes(addr);
  if (!bytes) return null;
  const v4 = !addr.includes(':');
  const max = v4 ? 32 : 128;
  let prefix = max;
  if (slash >= 0) {
    const p = s.slice(slash + 1);
    if (!/^\d{1,3}$/.test(p)) return null;
    prefix = Number(p);
    if (prefix > max) return null;
  }
  const bits = v4 ? prefix + 96 : prefix;
  // the network address: host bits cleared
  const net = bytes.slice();
  for (let i = 0; i < 16; i++) {
    const keep = Math.min(8, Math.max(0, bits - i * 8));
    net[i] = net[i]! & (0xff << (8 - keep)) & 0xff;
  }
  return { bytes: net, bits, text: `${v4 ? net.slice(12).join('.') : ipText(net)}/${prefix}` };
}

/** 16 bytes as an IPv6 address (the longest run of zero groups folded). */
function ipText(b: Uint8Array): string {
  const g: number[] = [];
  for (let i = 0; i < 16; i += 2) g.push((b[i]! << 8) | b[i + 1]!);
  let best = -1;
  let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i > 1) {
      best = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = (x: number[]) => x.map((v) => v.toString(16)).join(':');
  if (best < 0) return hex(g);
  return `${hex(g.slice(0, best))}::${hex(g.slice(best + bestLen))}`;
}

/** An address as Core compares it: IPv4 for an IPv4-mapped IPv6 address, otherwise as given (trimmed). */
export function normalIp(ip: string): string {
  const b = ipBytes(ip);
  if (!b) return String(ip ?? '').trim();
  return isMapped(b) ? b.slice(12).join('.') : ipText(b);
}

export function ipInCidr(ip: string, c: Cidr): boolean {
  const b = ipBytes(ip);
  if (!b) return false;
  for (let i = 0; i < 16; i++) {
    const keep = Math.min(8, Math.max(0, c.bits - i * 8));
    if (keep === 0) break;
    const mask = (0xff << (8 - keep)) & 0xff;
    if ((b[i]! & mask) !== (c.bytes[i]! & mask)) return false;
  }
  return true;
}

/**
 * Whether an address is inside any of the ranges. An empty list is no restriction (true). An address that cannot be
 * read is inside nothing; a range that cannot be read matches nothing.
 */
export function ipInCidrs(ip: string | undefined, cidrs: readonly string[] | undefined): boolean {
  if (!cidrs?.length) return true;
  if (!ip) return false;
  for (const raw of cidrs) {
    const c = parseCidr(raw);
    if (c && ipInCidr(ip, c)) return true;
  }
  return false;
}

/** A list of ranges as typed (one a line, or comma separated), checked: the clean list, and what could not be read. */
export function cleanCidrs(input: unknown): { cidrs: string[]; bad: string[] } {
  const raw = Array.isArray(input) ? input.map((x) => String(x ?? '')) : String(input ?? '').split(/[\s,]+/);
  const cidrs: string[] = [];
  const bad: string[] = [];
  for (const r of raw.map((x) => x.trim()).filter(Boolean)) {
    const c = parseCidr(r);
    if (!c) bad.push(r.slice(0, 64));
    else if (!cidrs.includes(c.text)) cidrs.push(c.text);
  }
  return { cidrs, bad };
}

// ------------------------------------------------------------------ roles
/** What a role may carry beside permissions on resources. */
export const CAPABILITIES = ['audit.read', 'secrets.environments.manage'] as const;
export type Capability = (typeof CAPABILITIES)[number];
export const isCapability = (s: unknown): s is Capability => typeof s === 'string' && (CAPABILITIES as readonly string[]).includes(s);

export interface RoleTargetGrant {
  resource_type: ResourceType;
  /** an id, a name or a \regex\ over names */
  resource_id: string;
  level: PermissionLevel;
  specific: SpecificPermission[];
}
/**
 * A role: a named set of permissions and capabilities. It is bound to people and groups (never copied onto them), so
 * a change to the role changes what everyone bound to it may do, at once.
 */
export interface Role {
  id: string;
  name: string;
  description: string;
  /** base permissions per resource type */
  all: Partial<Record<ResourceType, PermissionLevelAndSpecifics>>;
  /** permissions on single resources */
  targets: RoleTargetGrant[];
  capabilities: Capability[];
  created_at: number;
  updated_at: number;
  /** who holds it (set on the roles an admin lists) */
  bindings?: RoleBinding[];
}
export interface RoleBinding {
  role_id: string;
  subject: UserTarget;
  /** the person's or the group's name, when it still exists */
  subject_name?: string;
  created_at: number;
  created_by: string;
}

// ------------------------------------------------------------------ lifecycle
export interface Invitation {
  id: string;
  username: string;
  email: string;
  /** user group ids the new account joins */
  groups: string[];
  admin: boolean;
  created_by: string;
  created_by_name?: string;
  created_at: number;
  expires_at: number;
  accepted_at?: number;
  accepted_user?: string;
  revoked_at?: number;
  /** open | accepted | expired | revoked */
  state: 'open' | 'accepted' | 'expired' | 'revoked';
}

/** What a person holds that would be left without an owner when they go. */
export interface UserHoldings {
  user: { id: string; username: string };
  /** resources that run as this person (they saved them last): their webhooks and schedules stop when the person is gone */
  resources: { type: ResourceType; id: string; name: string; limited_key: boolean }[];
  tags: { id: string; name: string }[];
  service_users: { id: string; username: string }[];
  /** open invitations they sent */
  invitations: { id: string; username: string }[];
  api_keys: number;
  total: number;
}

// ------------------------------------------------------------------ SCIM
export interface ScimConnection {
  id: string;
  name: string;
  created_at: number;
  created_by: string;
  last_used_at?: number;
  /** how the token starts (the rest is never shown again) */
  token_hint: string;
  users: number;
  /** it lists and changes every person's account, not only the ones it made (an admin turns this on; off by default) */
  manage_all: boolean;
}
/** How an account says it is managed by a provisioning connection: `scim:<connection id>`. */
export const scimManaged = (connection_id: string) => `scim:${connection_id}`;
export const isScimManaged = (managed_by: string | undefined): boolean => !!managed_by && managed_by.startsWith('scim:');
