/**
 * A new API key's scope from a call's params (CreateApiKey, CreateApiKeyForServiceUser): its access, the resources
 * and tags it reaches (each resource one its person can read, so a name never tells of what they cannot see), and
 * its expiry. key-scope.ts holds what a scope means.
 */
import type { KeyAccess, KeyWhere, ResourceType, User } from '@vigil/shared';
import { can, checkSecretPattern, secretGrantsOf } from '../permissions.ts';
import { revealUnlocked } from '../secrets-lock.ts';
import { findResource } from '../resources.ts';
import { HttpError } from '../users.ts';
import { parseKeyScope, WORKFLOW_KEY_PREFIX } from '../key-scope.ts';
import { checkKeyExpiry, securityPolicy } from '../policy.ts';
import { cleanCidrs, POLICY_BOUNDS } from '@vigil/shared';

export interface KeyParams {
  name: string;
  expires?: number;
  access?: KeyAccess;
  resources?: { type: ResourceType; id: string }[];
  tags?: string[];
  /** `environment:path` patterns whose secrets it may read as typed, with no secrets password */
  reveal_paths?: string[];
  /** the networks a request with the key may come from (CIDR ranges); left out: the policy's default for new keys */
  allowed_cidrs?: string[];
}

export function newKeyScope(p: KeyParams, person: User): { access: KeyAccess; where: KeyWhere } {
  return parseKeyScope(p, (type, ref) => {
    const r = findResource(type, ref);
    return r && can(person, { type, id: r.id }, 'View') ? r : undefined;
  });
}

/**
 * The paths a new key may reveal. Whoever makes it gives away their own reading: they hold Reveal by that very
 * pattern (an admin holds it everywhere), and their session is unlocked now. A service user's key is made by an admin,
 * for a user who holds Reveal by the pattern.
 */
export function newRevealPaths(p: KeyParams, maker: User, person: User = maker): string[] {
  if (p.reveal_paths === undefined) return [];
  if (!Array.isArray(p.reveal_paths) || p.reveal_paths.length > 20) throw new HttpError(400, { code: 'err.secrets.revealPaths' });
  const paths = [...new Set(p.reveal_paths.map((x) => checkSecretPattern(x)))];
  if (!paths.length) return [];
  if (maker.key_scope) throw new HttpError(403, { code: 'err.secrets.revealPathsNeedAPerson' });
  if (!revealUnlocked(maker)) throw new HttpError(403, { code: 'err.secrets.unlockFirst' });
  const admin = (u: User) => !!(u.admin || u.super_admin);
  for (const u of person.id === maker.id ? [maker] : [maker, person]) {
    if (admin(u)) continue;
    const own = new Set(
      secretGrantsOf(u)
        .filter((g) => g.reveal)
        .map((g) => g.pattern),
    );
    const lacking = paths.find((x) => !own.has(x));
    if (lacking) throw new HttpError(403, { code: 'err.secrets.revealPathNotYours', params: { pattern: lacking, username: u.username } });
  }
  return paths;
}

/** A new key's expiry: a time ahead, and inside what the security policy allows (its maximum lifetime, a required expiry). */
export function keyExpiry(expires: unknown): number {
  const n = Number(expires ?? 0);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, { code: 'err.keyParams.expiresIsATimeInMilliseconds' });
  if (n && n <= Date.now()) throw new HttpError(400, { code: 'err.keyParams.aKeyCannotExpireInThe' });
  checkKeyExpiry(n);
  return n;
}

/**
 * A key's networks as given: checked ranges, or (left out) the policy's default for new keys. An empty list means
 * anywhere, which a caller may only say while the policy sets no default: a key is never made wider than the policy's.
 */
export function keyNetworks(given: unknown): string[] {
  const def = securityPolicy().networks.api_key_default_cidrs;
  if (given === undefined || given === null) return def;
  const { cidrs, bad } = cleanCidrs(given);
  if (bad.length) throw new HttpError(400, { code: 'err.policy.notANetwork', params: { field: 'allowed_cidrs', value: bad[0] } });
  if (cidrs.length > POLICY_BOUNDS.cidrs)
    throw new HttpError(400, { code: 'err.policy.tooManyNetworks', params: { field: 'allowed_cidrs', max: POLICY_BOUNDS.cidrs } });
  if (!cidrs.length && def.length) throw new HttpError(400, { code: 'err.policy.keysNeedNetworks' });
  return cidrs;
}

/**
 * The name a person gives a key. never one that reads as a workflow run's own key: a call made with such
 * a name would be traced to that run and to everyone behind it (approvals.ts `scriptRunOf`).
 */
export function keyName(name: unknown): string {
  const n = String(name ?? '').trim() || 'API key';
  if (n.toLowerCase().startsWith(WORKFLOW_KEY_PREFIX))
    throw new HttpError(400, { code: 'err.keyParams.nameIsAWorkflowRuns', params: { prefix: WORKFLOW_KEY_PREFIX } });
  return n;
}
