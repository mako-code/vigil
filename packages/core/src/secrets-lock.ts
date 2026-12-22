/**
 * The secrets password. Once an admin sets one, a secret is shown as typed only to
 * an admin who proved it in this session: UnlockSecrets gives the session (its cookie, bearer token or API key) a
 * reveal grant for GRANT_MS. Without one, every read that would show a secret (a secret variable's value, a webhook
 * secret, an alerter's endpoint, a sync's YAML, an export with secrets) shows it masked, as it does to non-admins.
 * Until a password is set, admins see secrets as before.
 *
 * Core never needs the password itself: what is sealed at rest (at-rest.ts) opens with the vault key, so nothing
 * waits for an unlock. The password is kept as an scrypt hash (its own random salt: one per install, as there is one
 * password), the recovery key as a SHA-256 hash (it is 160 random bits, nothing to guess).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { User } from '@vigil/shared';
import { bus } from './bus.ts';
import { core } from './core.ts';
import { sessionIdOf } from './users.ts';

export const SECRETS_KV = 'secrets_password';
/** How long a reveal grant lasts: five minutes (VIGIL_SECRETS_GRANT_S changes it, for tests; at most an hour). */
export const GRANT_MS = Math.min(Math.max(Number(process.env.VIGIL_SECRETS_GRANT_S) || 300, 1), 3600) * 1000;

export interface SecretsPasswordRow {
  /** scrypt$salt$hash (users.ts hashPassword) */
  hash: string;
  set_at: number;
  set_by: string;
  changed_at?: number;
  changed_by?: string;
  /** sha256 hex of the recovery key, normalised */
  recovery_hash: string;
  recovery_at: number;
}

export const secretsPasswordRow = () => core.db.kvGet<SecretsPasswordRow>(SECRETS_KV);
export const secretsPasswordSet = () => !!secretsPasswordRow()?.hash;

// ------------------------------------------------------------------ the recovery key
const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** A new recovery key: 32 characters from a 32-letter alphabet (160 bits), in groups of four. */
export function newRecoveryKey(): string {
  const bytes = randomBytes(32);
  let s = '';
  for (let i = 0; i < 32; i++) s += B32[bytes[i] & 31];
  return `VSRK-${s.match(/.{4}/g)!.join('-')}`;
}
const normaliseKey = (k: string) =>
  String(k ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^VSRK/, '');
export const hashRecoveryKey = (k: string) =>
  createHash('sha256')
    .update(`vigil-secrets-recovery:${normaliseKey(k)}`)
    .digest('hex');
export function recoveryKeyMatches(k: string, row: SecretsPasswordRow | undefined): boolean {
  if (!row?.recovery_hash || normaliseKey(k).length < 32) return false;
  const a = Buffer.from(hashRecoveryKey(k), 'hex');
  const b = Buffer.from(row.recovery_hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

// ------------------------------------------------------------------ reveal grants
/** Grants by the hash of the credential they were given to (memory only: a restart ends every grant). */
const grants = new Map<string, { user_id: string; exp: number }>();
/** A session's grants are kept under its id (so they go when it is ended by id), any other credential's under its hash. */
const credentialKey = (credential: string) => {
  const sid = sessionIdOf(credential);
  return sid ? `sid:${sid}` : createHash('sha256').update(credential).digest('base64url');
};
// a reveal grant ends with its session (signed out, revoked, gone idle)
bus.on((e) => {
  if (e.type === 'session_revoked') grants.delete(`sid:${e.session_id}`);
});

export function grant(credential: string, user_id: string): number {
  const exp = Date.now() + GRANT_MS;
  grants.set(credentialKey(credential), { user_id, exp });
  for (const [k, g] of grants) if (g.exp < Date.now()) grants.delete(k);
  return exp;
}
export function grantFor(credential: string | undefined, user_id: string): number | undefined {
  if (!credential) return undefined;
  const g = grants.get(credentialKey(credential));
  if (!g || g.user_id !== user_id) return undefined;
  if (g.exp <= Date.now()) {
    grants.delete(credentialKey(credential));
    return undefined;
  }
  return g.exp;
}
export const revokeGrant = (credential: string | undefined) => void (credential && grants.delete(credentialKey(credential)));
/** Every grant of one person ends (no longer an admin, disabled, signed out everywhere). */
export function revokeGrantsOf(user_id: string) {
  for (const [k, g] of grants) if (g.user_id === user_id) grants.delete(k);
}
/** Every grant ends (the password changed or was reset). */
export const revokeAllGrants = () => grants.clear();

// ------------------------------------------------------------------ who sees secrets
const REVEAL = Symbol('vigil.reveal');
const NEVER = Symbol('vigil.never-reveal');
const MCP = Symbol('vigil.mcp');
/**
 * This request's user never sees a secret as typed, admin or not, grant or not (an MCP session: what an AI client
 * reads may go anywhere its model does). mcp.ts marks the user object it made for each call.
 */
export function markNeverReveal(user: User, o: { mcp?: boolean } = {}) {
  (user as User & { [NEVER]?: true })[NEVER] = true;
  // an MCP session reads no value by any means, a key's reveal paths included
  if (o.mcp) (user as User & { [MCP]?: true })[MCP] = true;
}
/**
 * An API key that never sees a secret as typed by a grant, so the secrets password does nothing for it: RevealSecret
 * reads inside its reveal paths only (none, nothing). Every key but an admin's own with Manage access on all
 * resources, which is that admin (a limited key has `admin` off, so it is one of these too).
 */
export const readsOnlyInRevealPaths = (user: User) =>
  !!user.key_scope && (user.key_scope.access !== 'Manage' || !(user.admin || user.super_admin));
/**
 * The request's user holds a reveal grant (server.ts marks the user object it made for this one request).
 * `mayReveal`: whether this person holds Reveal on any secret (permissions.ts holdsRevealSomewhere), asked only when
 * it matters: a grant is an admin's, or theirs.
 */
export function markReveal(user: User, credential: string | undefined, mayReveal: () => boolean = () => false) {
  if (readsOnlyInRevealPaths(user)) return markNeverReveal(user);
  // a grant never outlives what gave it (no longer an admin, Reveal taken away): made one again, it is
  // not given back
  if (!(user.admin || user.super_admin)) {
    // (asked only of someone who holds a grant at all: every other request of a non-admin reads nothing for this)
    if (![...grants.values()].some((g) => g.user_id === user.id)) return;
    if (!mayReveal()) return revokeGrantsOf(user.id);
  }
  const exp = grantFor(credential, user.id);
  if (exp) (user as User & { [REVEAL]?: number })[REVEAL] = exp;
}
/** An MCP session's user: no value is read over MCP by any means, a key's reveal paths included. */
export const neverReveals = (user: User) => !!(user as User & { [MCP]?: true })[MCP];
const unlocked = (user: User) => {
  if ((user as User & { [NEVER]?: true })[NEVER]) return false;
  if (!secretsPasswordSet()) return true;
  const exp = (user as User & { [REVEAL]?: number })[REVEAL];
  return !!exp && exp > Date.now();
};
/**
 * Whether this person is shown secrets as typed where a page shows them whole (a webhook secret, an alerter's
 * endpoint, an export with secrets): an admin, and, once a secrets password is set, only with a reveal grant that has
 * not run out. A stored secret's value is never shown this way: RevealSecret reads one at a time.
 */
export function seesSecrets(user: User | undefined): boolean {
  if (!user || !(user.admin || user.super_admin)) return false;
  return unlocked(user);
}
/**
 * Whether this session may read a value it holds Reveal on: no MCP session ever, and once a secrets password is set,
 * only after proving it (UnlockSecrets), admin or not.
 */
export function revealUnlocked(user: User | undefined): boolean {
  return !!user && unlocked(user);
}
