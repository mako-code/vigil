/**
 * Who may do what. A user's level on a resource is the highest of: admin (Write everywhere), the resource's
 * base permission, the user's and their groups' base level for the type, and explicit permissions on the
 * resource for the user or their groups (a target id may be a name, an id, or a \\regex\\ over names), and what
 * the roles bound to the user or their groups grant (roles.ts: read here at every check, so a role's change applies at
 * once).
 * Specific permissions (Terminal, Attach, Inspect, Logs, Processes) add up the same way.
 *
 * A request signed in with an API key carries the key's scope (`user.key_scope`, key-scope.ts): outside its where the
 * key has None, and inside it the person's level capped by the key's access (View only: Read; View and operate: Execute;
 * below Manage never Terminal or Attach). This is the one place a key's limits apply to a target.
 */
import type { PermissionLevel, PermissionLevelAndSpecifics, ResourceType, SpecificPermission, User, UserGroup } from '@vigil/shared';
import { PERMISSION_LEVELS, SECRETS_TYPE, parseSecretPattern, secretKey, secretPatternMatches } from '@vigil/shared';
import { core } from './core.ts';
import { json } from './db.ts';
import { HttpError } from './users.ts';
import { inKeyWhere, keyRefusal, limitedKey, secretNamesHidden, whereLimited } from './key-scope.ts';
import { rolesHeldBy } from './roles.ts';

const rank = (l: PermissionLevel) => PERMISSION_LEVELS.indexOf(l);
const maxLevel = (a: PermissionLevel, b: PermissionLevel) => (rank(a) >= rank(b) ? a : b);

export function groupsOf(user_id: string): UserGroup[] {
  return core.db
    .all<{ id: string; name: string; data: string }>('SELECT * FROM user_groups')
    .map((r) => ({
      id: r.id,
      name: r.name,
      ...json<Omit<UserGroup, 'id' | 'name'>>(r.data, { everyone: false, users: [], all: {}, updated_at: 0 }),
    }))
    .filter((g) => g.everyone || g.users.includes(user_id));
}

export interface Effective {
  level: PermissionLevel;
  specific: Set<SpecificPermission>;
}

const NONE = (): Effective => ({ level: 'None', specific: new Set() });
const minLevel = (a: PermissionLevel, b: PermissionLevel) => (rank(a) <= rank(b) ? a : b);

export function effectivePermission(user: User, target: { type: ResourceType; id: string }, depth = 0): Effective {
  const ks = user.key_scope;
  if (!ks) return personPermission(user, target, depth);
  // a CI job's credential (ci-trust.ts) is its rule's grant and nothing of a person's: the apps the rule names, at the
  // rule's access, with no specific permission; nothing anywhere else, whatever its user or everyone was given
  if (ks.ci) {
    const inside = depth === 0 && target.type === 'App' && !!ks.where.resources?.some((r) => r.type === 'App' && r.id === target.id);
    return inside ? { level: ks.access === 'View' ? 'View' : 'Operate', specific: new Set() } : NONE();
  }
  // the key's where is about the target asked for; what an app inherits from its server is its person's (capped)
  if (depth === 0 && !inKeyWhere(ks.where, target)) return NONE();
  const e = personPermission(user, target, depth);
  if (ks.access !== 'Manage') {
    e.level = minLevel(e.level, ks.access === 'View' ? 'View' : 'Operate');
    // a shell on a host or in a container (Terminal: terminals, exec, sandbox exec, vigil ssh;
    // Attach: a container's own stdin) is a Manage key's only. View and operate runs Vigil's executions, never a shell
    e.specific.delete('Terminal');
    e.specific.delete('Attach');
  }
  return e;
}

/** The person's own permission, before any key's limits. */
function personPermission(user: User, target: { type: ResourceType; id: string }, depth = 0): Effective {
  if (user.admin || user.super_admin || user.key_scope?.person_admin)
    return { level: 'Manage', specific: new Set(['Terminal', 'Attach', 'Inspect', 'Logs', 'Processes']) };
  const res = core.db.get<{ name: string; base_permission: string; config: string; info: string }>(
    'SELECT name, base_permission, config, info FROM resources WHERE id = ? AND type = ?',
    target.id,
    target.type,
  );
  if (!res) return { level: 'None', specific: new Set() };
  let level = 'None' as PermissionLevel;
  const specific = new Set<SpecificPermission>();
  // an app or a sandbox inherits the specific permissions the user has on its swarm or server,
  // a sandbox's from the server it lives on (its last deploy's), which its settings may already name another
  // of until its next Deploy: a shell, logs and inspect there are that server's to give
  if ((target.type === 'App' || target.type === 'Sandbox') && depth === 0) {
    const cfg = json<{ swarm_id?: string; server_id?: string }>(res.config, {});
    const lives = target.type === 'Sandbox' ? json<{ deployed_server_id?: string; deployed_name?: string }>(res.info, {}) : {};
    const parent =
      lives.deployed_server_id && lives.deployed_name
        ? { type: 'Server' as const, id: lives.deployed_server_id }
        : cfg.swarm_id
          ? { type: 'Swarm' as const, id: cfg.swarm_id }
          : cfg.server_id
            ? { type: 'Server' as const, id: cfg.server_id }
            : null;
    if (parent) for (const s of effectivePermission(user, parent, 1).specific) specific.add(s);
  }
  const add = (p?: Partial<PermissionLevelAndSpecifics>) => {
    if (!p) return;
    if (p.level) level = maxLevel(level, p.level);
    for (const s of p.specific ?? []) specific.add(s);
  };
  if (core.config.everyone_views) add({ level: 'View' });
  add(json<PermissionLevelAndSpecifics>(res.base_permission, { level: 'None', specific: [] }));
  add(user.all?.[target.type]);
  const groups = groupsOf(user.id);
  for (const g of groups) add(g.all?.[target.type]);
  const subjects = [{ type: 'User', id: user.id }, ...groups.map((g) => ({ type: 'UserGroup', id: g.id }))];
  for (const s of subjects) {
    const rows = core.db.all<{ resource_id: string; level: PermissionLevel; specific: string }>(
      'SELECT resource_id, level, specific FROM permissions WHERE user_type = ? AND user_id = ? AND resource_type = ?',
      s.type,
      s.id,
      target.type,
    );
    for (const r of rows) {
      if (matchesTarget(r.resource_id, target.id, res.name)) add({ level: r.level, specific: json(r.specific, []) });
    }
  }
  // roles bound to the person or to a group that holds them: their grants, as they are now
  for (const role of rolesHeldBy(
    user.id,
    groups.map((g) => g.id),
  )) {
    add(role.all?.[target.type]);
    for (const t of role.targets) if (t.resource_type === target.type && matchesTarget(t.resource_id, target.id, res.name)) add(t);
  }
  return { level, specific };
}

function matchesTarget(pattern: string, id: string, name: string): boolean {
  if (pattern === id || pattern === name) return true;
  if (pattern.length > 2 && pattern.startsWith('\\') && pattern.endsWith('\\')) {
    try {
      return new RegExp(pattern.replace(/^\\+|(?<!\\)\\+$/g, '')).test(name);
    } catch {
      return false;
    }
  }
  return false;
}

export function allows(access: Effective, level: PermissionLevel, specific?: SpecificPermission): boolean {
  return rank(access.level) >= rank(level) && (!specific || access.specific.has(specific));
}

export function can(
  user: User,
  target: { type: ResourceType; id: string },
  level: PermissionLevel,
  specific?: SpecificPermission,
): boolean {
  return allows(effectivePermission(user, target), level, specific);
}

/** The person's own permission, a key's limits aside: whether the key or its person is what lacks it. */
export function personCan(
  user: User,
  target: { type: ResourceType; id: string },
  level: PermissionLevel,
  specific?: SpecificPermission,
): boolean {
  return allows(personPermission(user, target), level, specific);
}

export function require_(user: User, target: { type: ResourceType; id: string }, level: PermissionLevel, specific?: SpecificPermission) {
  if (!can(user, target, level, specific)) {
    // the person may, the key may not: the refusal names the key's limit
    const ks = limitedKey(user);
    if (ks) {
      const p = personPermission(user, target);
      if (rank(p.level) >= rank(level) && (!specific || p.specific.has(specific)))
        throw keyRefusal(
          ks,
          inKeyWhere(ks.where, target)
            ? `it cannot do what needs ${level}${specific ? ` and ${specific}` : ''} here`
            : `this ${target.type.toLowerCase()} is outside it`,
        );
    }
    throw new HttpError(403, {
      code: 'err.permissions.youNeedLevelOnThis',
      params: { level, specific: specific ?? 'none', type: target.type },
    });
  }
}

// ------------------------------------------------------------------ secrets
/**
 * Secrets are not a resource type: a grant on them (a `permissions` row of type `Secrets`) names an environment and a
 * path pattern, `production:/shop/**`, and gives a level and, apart from it, Reveal:
 *
 *   None     the names are not listed either
 *   Read     names, descriptions, where it is used, its history; plain values; a secret's value masked
 *   Execute  Use: name it in a resource you save, and have it filled in when that resource deploys
 *   Write    set, remove, roll back, delete
 *   Reveal   read a secret's value as typed, one at a time (RevealSecret)
 *
 * Grants add up over the person, their groups and `Everyone` (a row whose subject type is Everyone: every signed-in
 * person). `*` as the environment covers every environment that is not protected; a protected one only a pattern
 * that names it. Admins hold Manage and Reveal everywhere. An API key is capped by its access, and reveals only inside
 * its own `reveal_paths` (below Manage it otherwise never does). One that reaches only chosen resources has nothing
 * outside those paths, and at most Use inside them: a secret feeds every app that names it, also those it does not reach.
 */
export interface SecretsEffective {
  level: PermissionLevel;
  reveal: boolean;
}
export const SECRETS_EVERYONE = 'Everyone';
export interface SecretGrant {
  id: string;
  subject: { type: 'User' | 'UserGroup' | 'Everyone'; id: string };
  pattern: string;
  level: PermissionLevel;
  reveal: boolean;
}
const grantOf = (r: {
  id: string;
  user_type: string;
  user_id: string;
  resource_id: string;
  level: PermissionLevel;
  specific: string;
}): SecretGrant => ({
  id: r.id,
  subject: { type: r.user_type as SecretGrant['subject']['type'], id: r.user_id },
  pattern: r.resource_id,
  level: r.level,
  reveal: json<string[]>(r.specific, []).includes('Reveal'),
});
export function secretGrants(): SecretGrant[] {
  return core.db
    .all<{ id: string; user_type: string; user_id: string; resource_id: string; level: PermissionLevel; specific: string }>(
      'SELECT * FROM permissions WHERE resource_type = ? ORDER BY resource_id',
      SECRETS_TYPE,
    )
    .map(grantOf);
}
/** The grants that count for one person: their own, their groups', and everyone's. */
export function secretGrantsOf(user: User): SecretGrant[] {
  const groups = new Set(groupsOf(user.id).map((g) => g.id));
  return secretGrants().filter(
    (g) =>
      g.subject.type === SECRETS_EVERYONE ||
      (g.subject.type === 'User' && g.subject.id === user.id) ||
      (g.subject.type === 'UserGroup' && groups.has(g.subject.id)),
  );
}

type GrantEnvironment = { slug: string; protected: boolean };

/** The person's own permission on one secret (its key, `/folder/NAME`) in one environment, a key's limits aside. */
function personSecretsPermission(user: User, env: GrantEnvironment, key: string, grants = secretGrantsOf): SecretsEffective {
  if (user.id === 'System' || user.admin || user.super_admin || user.key_scope?.person_admin) return { level: 'Manage', reveal: true };
  let level: PermissionLevel = core.config.everyone_views ? 'View' : 'None';
  let reveal = false;
  for (const g of grants(user)) {
    if (!secretPatternMatches(g.pattern, env, key)) continue;
    level = maxLevel(level, g.level);
    if (g.reveal) reveal = true;
  }
  return { level, reveal };
}

function effectiveSecretPermission(user: User, env: GrantEnvironment, key: string, grants = secretGrantsOf): SecretsEffective {
  // a CI job's credential reads no secret and no name of one (what it hands over is taken by its rule, ci-trust.ts)
  if (user.key_scope?.ci) return { level: 'None', reveal: false };
  const e = personSecretsPermission(user, env, key, grants);
  const ks = user.key_scope;
  if (!ks) return e;
  if (whereLimited(ks.where) && !ks.reveal_paths?.some((p) => secretPatternMatches(p, env, key))) return { level: 'None', reveal: false };
  if (ks.access !== 'Manage' || whereLimited(ks.where)) e.level = minLevel(e.level, ks.access === 'View' ? 'View' : 'Operate');
  // a key reveals inside its own reveal paths, and never more than its person may. One without any reveals nothing
  // but an admin's whole key (Manage, on all resources), which is that admin and needs the secrets password as the
  // admin does; a non-admin's whole key keeps Reveal here but never reads a value (secrets-lock.ts
  // readsOnlyInRevealPaths: RevealSecret and CreateSecretShare refuse it, requireReveal)
  if (ks.reveal_paths?.length) e.reveal = e.reveal && ks.reveal_paths.some((p) => secretPatternMatches(p, env, key));
  else if (limitedKey(user)) e.reveal = false;
  return e;
}

/** A single synchronous listing sees one set of grants. Never keep this reader across requests or writes. */
export function secretPermissionsForList(user: User) {
  let snapshot: SecretGrant[] | undefined;
  const grants = () => (snapshot ??= secretGrantsOf(user));
  return (env: GrantEnvironment, key: string) => effectiveSecretPermission(user, env, key, grants);
}

export function secretsPermission(user: User, env: GrantEnvironment, key: string): SecretsEffective {
  return effectiveSecretPermission(user, env, key);
}

/**
 * Whether the caller may know that a name exists in an environment: View on it, and for a key that is not told which
 * secrets exist (key-scope.ts), a secret's only inside its reveal paths. Every read that names secrets asks this.
 */
export function maySeeSecret(
  user: User,
  env: GrantEnvironment,
  key: string,
  is_secret: boolean,
  permission: (env: GrantEnvironment, key: string) => SecretsEffective = (e, k) => effectiveSecretPermission(user, e, k),
): boolean {
  const p = permission(env, key);
  if (rank(p.level) < rank('View')) return false;
  return !is_secret || !secretNamesHidden(user) || (!!user.key_scope?.reveal_paths?.length && p.reveal);
}

/** The same for one line of a change: its name, and the server or swarm where the value is for one alone. */
export function maySeeLine(
  user: User,
  env: GrantEnvironment,
  line: { secret_id: string; path: string; name: string; target_type: string; target_id: string },
  permission?: (env: GrantEnvironment, key: string) => SecretsEffective,
): boolean {
  // (asked only for whoever it matters to; a name that is not made yet, or is gone, counts as a secret)
  const is_secret =
    !secretNamesHidden(user) ||
    core.db.get<{ is_secret: number }>('SELECT is_secret FROM secrets WHERE id = ?', line.secret_id)?.is_secret !== 0;
  return (
    maySeeSecret(user, env, secretKey(line.path, line.name), is_secret, permission) &&
    (!line.target_type || can(user, { type: line.target_type as ResourceType, id: line.target_id }, 'View'))
  );
}

export function canSecret(user: User, env: { slug: string; protected: boolean }, key: string, level: PermissionLevel): boolean {
  return rank(secretsPermission(user, env, key).level) >= rank(level);
}
/** `said`: the name the refusal gives (the key asked for, unless the caller may not know of it). */
export function requireSecret(
  user: User,
  env: { slug: string; name?: string; protected: boolean },
  key: string,
  level: PermissionLevel,
  said = key,
) {
  if (canSecret(user, env, key, level)) return;
  const ks = user.key_scope;
  if (ks && rank(personSecretsPermission(user, env, key).level) >= rank(level))
    throw keyRefusal(ks, `it cannot do what needs ${level} on secrets`);
  throw new HttpError(403, { code: 'err.secrets.youNeedLevel', params: { level, key: said, env: env.name ?? env.slug } });
}
/** Whether the person holds Reveal on anything at all (who may unlock secrets with the secrets password). */
export function holdsRevealSomewhere(user: User): boolean {
  if (user.key_scope?.ci) return false;
  if (user.admin || user.super_admin || user.key_scope?.person_admin) return true;
  return secretGrantsOf(user).some((g) => g.reveal);
}
/** Whether a pattern is one a grant may carry, said as a refusal when it is not. */
export function checkSecretPattern(pattern: unknown): string {
  if (!parseSecretPattern(pattern)) throw new HttpError(400, { code: 'err.secrets.pattern' });
  return String(pattern);
}

export const isAdmin = (user: User) => !!(user.admin || user.super_admin);

export function requireAdmin(user: User) {
  if (!user.admin && !user.super_admin) {
    // an admin whose request comes from outside the policy's admin networks is no admin for it (users.ts)
    if (user.admin_outside_network) throw new HttpError(403, { code: 'err.policy.adminFromThisNetwork' });
    const ks = limitedKey(user);
    if (ks?.person_admin) throw keyRefusal(ks, 'admin calls need a key with Manage access on all resources');
    throw new HttpError(403, { code: 'err.permissions.onlyAdminsCanDoThis' });
  }
}

export function canCreate(user: User, type: ResourceType): boolean {
  // a key below Manage makes nothing; one that reaches only some resources would not reach what it made
  if (limitedKey(user)) return false;
  if (user.admin || user.super_admin) return true;
  if (core.config.admins_create_only) return false;
  // a Sync declares resources as the platform: admins only (a workflow with a script step is refused at its save)
  if (type === 'Blueprint') return false;
  // an alerter's endpoint has secrets filled in and receives alerts about everything (see the alerter save rule)
  if (type === 'NotificationChannel') return false;
  if (type === 'Server') return user.may_create_servers;
  if (type === 'Build') return user.may_create_builds;
  return true;
}

/** Ids of a type the user can read (all for admins), for list filtering in SQL. */
export function readableIds(user: User, type: ResourceType): Set<string> | 'all' {
  if ((user.admin || user.super_admin) && !user.key_scope?.ci) return 'all';
  const ids = new Set<string>();
  for (const r of core.db.all<{ id: string }>('SELECT id FROM resources WHERE type = ?', type)) {
    if (can(user, { type, id: r.id }, 'View')) ids.add(r.id);
  }
  return ids;
}
