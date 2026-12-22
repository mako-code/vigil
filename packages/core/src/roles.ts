/**
 * Live roles. A role is a named set of permissions (per resource type, and on single resources) and capabilities,
 * kept in `roles`; `role_bindings` say who holds it: a person or a group. Nothing is copied: `personPermission`
 * (permissions.ts) reads the roles bound to the person and to their groups at every check, so a change to a role, or a
 * binding made or taken away, applies at once to everyone it reaches. A group mapped from single sign-on or managed by
 * SCIM carries its roles to its members the same way.
 *
 * Capabilities are what a role lets its holders do beside permissions on resources: `audit.read` (read, verify and
 * export the audit log: an auditor) and `secrets.environments.manage` (make and change secret environments). Admins
 * have every capability; a service user and a limited API key have none.
 */
import { CAPABILITIES, PERMISSION_LEVELS, RESOURCE_TYPES, RoleDocSchema, SPECIFIC_PERMISSIONS, isCapability } from '@vigil/shared';
import type {
  Capability,
  PermissionLevel,
  PermissionLevelAndSpecifics,
  ResourceType,
  Role,
  RoleBinding,
  RoleDoc,
  RoleTargetGrant,
  SpecificPermission,
  User,
  UserTarget,
} from '@vigil/shared';
import { core } from './core.ts';
import { json, newId } from './db.ts';
import { limitedKey } from './key-scope.ts';
import { HttpError } from './users.ts';

interface RoleRow {
  id: string;
  name: string;
  description: string;
  grants: string;
  capabilities: string;
  created_at: number;
  updated_at: number;
}
type Grants = Pick<Role, 'all' | 'targets'>;
const rowToRole = (r: RoleRow): Role => {
  const g = json<Partial<Grants>>(r.grants, {});
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    all: g.all ?? {},
    targets: g.targets ?? [],
    capabilities: json<string[]>(r.capabilities, []).filter(isCapability),
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
};

export const allRoles = (): Role[] => core.db.all<RoleRow>('SELECT * FROM roles ORDER BY name COLLATE NOCASE').map(rowToRole);
export function findRole(ident: string): Role {
  const r = core.db.get<RoleRow>(
    'SELECT * FROM roles WHERE id = ? OR name = ? ORDER BY (id = ?) DESC LIMIT 1',
    ident ?? '',
    ident ?? '',
    ident ?? '',
  );
  if (!r) throw new HttpError(404, { code: 'err.usersAdmin.noRoleIdent', params: { ident } });
  return rowToRole(r);
}

// ------------------------------------------------------------------ shapes
function normalizeGrant(p: unknown): PermissionLevelAndSpecifics {
  const o = typeof p === 'string' ? { level: p, specific: [] } : ((p ?? {}) as { level?: string; specific?: string[] });
  const level = (o.level ?? 'None') as PermissionLevel;
  if (!PERMISSION_LEVELS.includes(level))
    throw new HttpError(400, {
      code: 'err.usersAdmin.theLevelIsOneOfPermission',
      params: { PERMISSION_LEVELS: PERMISSION_LEVELS.join(', ') },
    });
  const specific = [...new Set(o.specific ?? [])] as SpecificPermission[];
  for (const s of specific)
    if (!SPECIFIC_PERMISSIONS.includes(s))
      throw new HttpError(400, {
        code: 'err.usersAdmin.sIsNotAPermissionSpecific',
        params: { s, SPECIFIC_PERMISSIONS: SPECIFIC_PERMISSIONS.join(', ') },
      });
  return { level, specific };
}
const isEmpty = (p: PermissionLevelAndSpecifics) => p.level === 'None' && !p.specific.length;
export const isPattern = (id: string) => id.length > 2 && id.startsWith('\\') && id.endsWith('\\');

/** A role's grants and capabilities as someone sent them, checked. `resolve` turns a resource's name into its id. */
export function cleanRole(
  p: { all?: unknown; targets?: unknown; capabilities?: unknown },
  resolve: (type: ResourceType, ref: string) => string | undefined,
): Grants & { capabilities: Capability[] } {
  const all: Role['all'] = {};
  for (const [t, v] of Object.entries((p.all ?? {}) as Record<string, unknown>)) {
    if (!RESOURCE_TYPES.includes(t as ResourceType))
      throw new HttpError(400, { code: 'err.usersAdmin.tIsNotAResourceType', params: { t } });
    const n = normalizeGrant(v);
    if (!isEmpty(n)) all[t as ResourceType] = n;
  }
  const targets: RoleTargetGrant[] = [];
  for (const t of (Array.isArray(p.targets) ? p.targets : []) as Partial<RoleTargetGrant>[]) {
    const type = t?.resource_type as ResourceType;
    if (!RESOURCE_TYPES.includes(type))
      throw new HttpError(400, { code: 'err.usersAdmin.theResourceTypeIsOneOf', params: { RESOURCE_TYPES: RESOURCE_TYPES.join(', ') } });
    const ref = String(t.resource_id ?? '');
    let id = ref;
    if (isPattern(ref)) {
      try {
        new RegExp(ref.replace(/^\\+|(?<!\\)\\+$/g, ''));
      } catch {
        throw new HttpError(400, { code: 'err.usersAdmin.idIsNotAValidPattern', params: { id: ref } });
      }
    } else {
      const found = resolve(type, ref);
      if (!found) throw new HttpError(404, { code: 'err.noTypeId', params: { type, id: ref } });
      id = found;
    }
    const g = normalizeGrant(t);
    if (isEmpty(g)) continue;
    const at = targets.findIndex((x) => x.resource_type === type && x.resource_id === id);
    if (at >= 0) targets[at] = { resource_type: type, resource_id: id, ...g };
    else targets.push({ resource_type: type, resource_id: id, ...g });
  }
  const capabilities: Capability[] = [];
  for (const c of (Array.isArray(p.capabilities) ? p.capabilities : []) as unknown[]) {
    if (!isCapability(c))
      throw new HttpError(400, {
        code: 'err.roles.noSuchCapability',
        params: { capability: String(c).slice(0, 64), among: CAPABILITIES.join(', ') },
      });
    if (!capabilities.includes(c)) capabilities.push(c);
  }
  return { all, targets, capabilities };
}

function cleanName(name: unknown, except_id = ''): string {
  const n = String(name ?? '').trim();
  if (!n || n.length > 64) throw new HttpError(400, { code: 'err.usersAdmin.nameTheRole' });
  const other = core.db.get<{ id: string }>('SELECT id FROM roles WHERE name = ?', n);
  if (other && other.id !== except_id) throw new HttpError(409, { code: 'err.usersAdmin.nameExists', params: { name: n } });
  return n;
}

// ------------------------------------------------------------------ changing roles
export function createRole(p: { name?: unknown; description?: unknown } & Grants & { capabilities: Capability[] }): Role {
  const name = cleanName(p.name);
  const now = Date.now();
  const id = newId();
  core.db.run(
    'INSERT INTO roles (id, name, description, grants, capabilities, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id,
    name,
    String(p.description ?? '').slice(0, 500),
    JSON.stringify({ all: p.all, targets: p.targets }),
    JSON.stringify(p.capabilities),
    now,
    now,
  );
  return findRole(id);
}
export function updateRole(cur: Role, p: { name?: unknown; description?: unknown } & Grants & { capabilities: Capability[] }): Role {
  const name = p.name === undefined ? cur.name : cleanName(p.name, cur.id);
  core.db.run(
    'UPDATE roles SET name = ?, description = ?, grants = ?, capabilities = ?, updated_at = ? WHERE id = ?',
    name,
    p.description === undefined ? cur.description : String(p.description).slice(0, 500),
    JSON.stringify({ all: p.all, targets: p.targets }),
    JSON.stringify(p.capabilities),
    Date.now(),
    cur.id,
  );
  return findRole(cur.id);
}
export function deleteRole(id: string) {
  // its bindings go with it (ON DELETE CASCADE)
  core.db.run('DELETE FROM roles WHERE id = ?', id);
}

// ------------------------------------------------------------------ bindings
interface BindingRow {
  role_id: string;
  subject_type: 'User' | 'UserGroup';
  subject_id: string;
  created_at: number;
  created_by: string;
}
const subjectName = (t: UserTarget): string | undefined =>
  t.type === 'User'
    ? core.db.get<{ username: string }>('SELECT username FROM users WHERE id = ?', t.id)?.username
    : core.db.get<{ name: string }>('SELECT name FROM user_groups WHERE id = ?', t.id)?.name;
const rowToBinding = (r: BindingRow): RoleBinding => {
  const subject = { type: r.subject_type, id: r.subject_id };
  return { role_id: r.role_id, subject, subject_name: subjectName(subject), created_at: r.created_at, created_by: r.created_by };
};
export const bindingsOfRole = (role_id: string): RoleBinding[] =>
  core.db.all<BindingRow>('SELECT * FROM role_bindings WHERE role_id = ? ORDER BY subject_type, created_at', role_id).map(rowToBinding);
/** The roles bound to exactly this person or group (not through anything else). */
export const rolesBoundTo = (t: UserTarget): Role[] =>
  core.db
    .all<RoleRow>(
      'SELECT r.* FROM roles r JOIN role_bindings b ON b.role_id = r.id WHERE b.subject_type = ? AND b.subject_id = ? ORDER BY r.name COLLATE NOCASE',
      t.type,
      t.id,
    )
    .map(rowToRole);

/** Bind a role. False when it was bound already. */
export function bindRole(role_id: string, t: UserTarget, by: string): boolean {
  return (
    core.db.run(
      'INSERT OR IGNORE INTO role_bindings (role_id, subject_type, subject_id, created_at, created_by) VALUES (?, ?, ?, ?, ?)',
      role_id,
      t.type,
      t.id,
      Date.now(),
      by,
    ).changes > 0
  );
}
export function unbindRole(role_id: string, t: UserTarget): boolean {
  return (
    core.db.run('DELETE FROM role_bindings WHERE role_id = ? AND subject_type = ? AND subject_id = ?', role_id, t.type, t.id).changes > 0
  );
}
/** A person or a group is gone: what was bound to them goes too. */
export const forgetSubject = (t: UserTarget) =>
  void core.db.run('DELETE FROM role_bindings WHERE subject_type = ? AND subject_id = ?', t.type, t.id);

// ------------------------------------------------------------------ what a person holds through roles
/** The roles a person holds: bound to them, or to a group they are in (`group_ids`: every group that holds them). */
export function rolesHeldBy(user_id: string, group_ids: string[]): Role[] {
  return core.db
    .all<RoleRow>(
      `SELECT DISTINCT r.* FROM roles r JOIN role_bindings b ON b.role_id = r.id
        WHERE (b.subject_type = 'User' AND b.subject_id = ?) OR (b.subject_type = 'UserGroup' AND b.subject_id IN (SELECT value FROM json_each(?)))`,
      user_id,
      JSON.stringify(group_ids),
    )
    .map(rowToRole);
}

/** Every group id that holds the person (their own groups and every "everyone" group). */
export function groupIdsOf(user_id: string): string[] {
  return core.db
    .all<{ id: string; data: string }>('SELECT id, data FROM user_groups')
    .filter((r) => {
      const d = json<{ everyone?: boolean; users?: string[] }>(r.data, {});
      return d.everyone || (d.users ?? []).includes(user_id);
    })
    .map((r) => r.id);
}

/**
 * The capabilities this request's user has. An admin has them all. Never through a limited API key (below Manage, or
 * reaching only some resources), and never a service user: a capability is a person's.
 */
export function capabilitiesOf(user: User | undefined | null): Capability[] {
  if (!user || user.id === 'System') return user ? [...CAPABILITIES] : [];
  if (limitedKey(user)) return [];
  if (user.admin || user.super_admin) return [...CAPABILITIES];
  if (user.service_user) return [];
  const held = new Set<Capability>();
  for (const r of rolesHeldBy(user.id, groupIdsOf(user.id))) for (const c of r.capabilities) held.add(c);
  return CAPABILITIES.filter((c) => held.has(c));
}
export const hasCapability = (user: User | undefined | null, cap: Capability): boolean => capabilitiesOf(user).includes(cap);

// ------------------------------------------------------------------ the sync format (kind: Role)
const resourceNameOf = (type: string, id: string) =>
  core.db.get<{ name: string }>('SELECT name FROM resources WHERE type = ? AND id = ?', type, id)?.name;
const resourceIdOf = (type: string, ref: string) =>
  core.db.get<{ id: string }>(
    'SELECT id FROM resources WHERE type = ? AND (name = ? OR id = ?) ORDER BY (name = ?) DESC LIMIT 1',
    type,
    ref,
    ref,
    ref,
  )?.id;

/** A role as a blueprint document: resources by name, holders by username and group name (what no longer exists is left out). */
export function roleToDoc(role: Role): RoleDoc {
  const users: string[] = [];
  const groups: string[] = [];
  for (const b of bindingsOfRole(role.id)) if (b.subject_name) (b.subject.type === 'User' ? users : groups).push(b.subject_name);
  return {
    kind: 'Role',
    name: role.name,
    config: {
      description: role.description,
      all: Object.fromEntries(
        Object.entries(role.all)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([t, g]) => [t, { level: g!.level, specific: [...g!.specific].sort() }]),
      ),
      targets: role.targets
        .map((t) => ({
          type: t.resource_type as string,
          name: isPattern(t.resource_id) ? t.resource_id : (resourceNameOf(t.resource_type, t.resource_id) ?? ''),
          level: t.level,
          specific: [...t.specific].sort(),
        }))
        .filter((t) => t.name)
        .sort((a, b) => `${a.type}/${a.name}`.localeCompare(`${b.type}/${b.name}`)),
      capabilities: [...role.capabilities].sort(),
      bindings: { users: users.sort(), groups: groups.sort() },
    },
  };
}
export const rolesToDocs = (): RoleDoc[] => allRoles().map(roleToDoc);

export interface RoleDocChange {
  name: string;
  kind: 'Create' | 'Update' | 'Delete';
  /** what the document names that is not there (a resource, a person, a group): the rest still applies */
  missing: string[];
}

/**
 * Make the roles what the documents say: each named role is created or changed (grants, capabilities and holders set
 * exactly), and with `delete_others` every role no document names is deleted. A resource, person or group a document
 * names that does not exist is reported in `missing` and left out. `dry` only says what would change.
 */
export function applyRoleDocs(docs: unknown[], o: { by: string; delete_others?: boolean; dry?: boolean }): RoleDocChange[] {
  const parsed = docs.map((d) => {
    const r = RoleDocSchema.safeParse(d);
    if (!r.success)
      throw new HttpError(400, {
        code: 'err.roles.theRoleDocumentIsNotValid',
        params: { name: String((d as { name?: unknown })?.name ?? '').slice(0, 64) || 'unnamed', why: r.error.issues[0]?.message ?? '' },
      });
    return r.data;
  });
  const names = new Set<string>();
  for (const d of parsed) {
    if (names.has(d.name.toLowerCase())) throw new HttpError(400, { code: 'err.roles.theRoleIsDeclaredTwice', params: { name: d.name } });
    names.add(d.name.toLowerCase());
  }
  const out: RoleDocChange[] = [];
  const run = () => {
    for (const d of parsed) {
      const missing: string[] = [];
      const cleaned = cleanRole(
        {
          all: d.config.all,
          targets: d.config.targets
            .map((t) => {
              if (isPattern(t.name))
                return { resource_type: t.type as ResourceType, resource_id: t.name, level: t.level, specific: t.specific };
              const id = resourceIdOf(t.type, t.name);
              if (!id) missing.push(`${t.type} ${t.name}`);
              return id ? { resource_type: t.type as ResourceType, resource_id: id, level: t.level, specific: t.specific } : null;
            })
            .filter((x) => x !== null),
          capabilities: d.config.capabilities,
        },
        (_type, ref) => ref,
      );
      const subjects: UserTarget[] = [];
      for (const u of d.config.bindings.users) {
        const id = core.db.get<{ id: string }>('SELECT id FROM users WHERE username = ?', u)?.id;
        if (id) subjects.push({ type: 'User', id });
        else missing.push(`user ${u}`);
      }
      for (const g of d.config.bindings.groups) {
        const id = core.db.get<{ id: string }>('SELECT id FROM user_groups WHERE name = ?', g)?.id;
        if (id) subjects.push({ type: 'UserGroup', id });
        else missing.push(`group ${g}`);
      }
      const cur = core.db.get<RoleRow>('SELECT * FROM roles WHERE name = ?', d.name);
      if (!cur) {
        out.push({ name: d.name, kind: 'Create', missing });
        if (o.dry) continue;
        const made = createRole({ name: d.name, description: d.config.description, ...cleaned });
        for (const s of subjects) bindRole(made.id, s, o.by);
        continue;
      }
      const role = rowToRole(cur);
      const want = JSON.stringify({ ...roleToDoc({ ...role, description: d.config.description, ...cleaned }).config, bindings: undefined });
      const have = JSON.stringify({ ...roleToDoc(role).config, bindings: undefined });
      const held = bindingsOfRole(role.id)
        .map((b) => `${b.subject.type}:${b.subject.id}`)
        .sort();
      const wanted = subjects.map((s) => `${s.type}:${s.id}`).sort();
      if (want === have && JSON.stringify(held) === JSON.stringify(wanted)) continue;
      out.push({ name: d.name, kind: 'Update', missing });
      if (o.dry) continue;
      updateRole(role, { description: d.config.description, ...cleaned });
      for (const b of bindingsOfRole(role.id)) if (!wanted.includes(`${b.subject.type}:${b.subject.id}`)) unbindRole(role.id, b.subject);
      for (const s of subjects) bindRole(role.id, s, o.by);
    }
    if (o.delete_others) {
      for (const r of allRoles()) {
        if (names.has(r.name.toLowerCase())) continue;
        out.push({ name: r.name, kind: 'Delete', missing: [] });
        if (!o.dry) deleteRole(r.id);
      }
    }
  };
  if (o.dry) run();
  else core.db.tx(run);
  return out;
}
