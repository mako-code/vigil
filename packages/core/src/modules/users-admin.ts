/**
 * Users, service users, user groups and permissions, with these rules:
 *
 *   - admins manage users, groups and permissions; only a super admin makes or unmakes admins, and only a super
 *     admin changes another admin; nobody changes a super admin through these calls;
 *   - permissions are set on a user or a group, for one resource (by id, by name, or a \regex\ over names) or for
 *     every resource of a type (the target's `all`); admins are never given permissions (they have them all);
 *   - a change takes effect at once (every request reads permissions afresh); disabling a user also ends every
 *     session they hold (each is revoked, so an old session stays dead if they are enabled again).
 *
 * Also: roles (roles.ts: named sets of permissions and capabilities, bound to a user or a group with BindRole and
 * taken away with UnbindRole; a role's change applies at once to everyone bound to it), an admin password reset and a
 * two-step reset for a lost device, and last-seen times.
 */
import type {
  PermissionLevel,
  PermissionLevelAndSpecifics,
  ResourceTarget,
  ResourceType,
  Role,
  SpecificPermission,
  User,
  UserGroup,
} from '@vigil/shared';
import { PERMISSION_LEVELS, RESOURCE_TYPES, SECRETS_TYPE, SPECIFIC_PERMISSIONS } from '@vigil/shared';
import type { DirectGrant, UserResult } from '../openapi-results.ts';
import { mergeNames } from '../merge-list.ts';
import { read, write } from '../api.ts';
import { ciUserId } from '../ci-trust.ts';
import { bus } from '../bus.ts';
import { revokeGrantsOf } from '../secrets-lock.ts';
import { lastSignIn } from '../auth-extra.ts';
import { core } from '../core.ts';
import { json, newId } from '../db.ts';
import { effectivePermission, groupsOf, requireAdmin } from '../permissions.ts';
import { findResource, resourceName } from '../resources.ts';
import { reservedByBlueprint } from '../blueprint-usernames.ts';
import { recordWrite } from '../updates.ts';
import { forgetIdentitiesOf, identitiesOf, noLongerWaiting, requirePasswordSignIn } from '../sign-in.ts';
import {
  checkNewPassword,
  createApiKey,
  createUser,
  createUserWithPassword,
  usernameTaken,
  getUser,
  getUserRow,
  hashPassword,
  HttpError,
  listApiKeys,
  revokeSessionsOf,
  rowToUser,
  storedData,
  noteTwoStepCover,
  twoStepFromKey,
  twoStepStatusOf,
  updateStored,
  type UserRow,
} from '../users.ts';
import { audit } from '../audit.ts';
import { keyExpiry, keyName, keyNetworks, newKeyScope, newRevealPaths, type KeyParams } from './key-params.ts';
import {
  isPattern,
  allRoles,
  bindRole,
  bindingsOfRole,
  capabilitiesOf,
  cleanRole,
  createRole,
  deleteRole,
  findRole,
  forgetSubject,
  rolesBoundTo,
  unbindRole,
  updateRole,
} from '../roles.ts';
import { deactivateUser, forgetUser, holdingsOf, mustStay, reactivateUser, transferHoldings, withdrawAllOf } from '../lifecycle.ts';
import { refuseWhileOnlyApprovers } from '../approvals.ts';
import { noteGroupRename, refuseWhilePolicyNames } from '../policy.ts';
import { accountLockedUntil } from '../lockout.ts';
import { passwordChosen } from '../bootstrap.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
type UT = { type: 'User' | 'UserGroup'; id: string };
type PermissionRow = {
  id: string;
  user_type: UT['type'];
  user_id: string;
  resource_type: ResourceType | typeof SECRETS_TYPE;
  resource_id: string;
  resource_name: string | null;
  level: PermissionLevel;
  specific: string;
};

// ------------------------------------------------------------------ lookups
function userNamed(ident: string): User | undefined {
  // the account with this id before one with this name (which of two rows an OR finds first is SQLite's choice)
  const r = core.db.get<UserRow>(
    'SELECT * FROM users WHERE id = ? OR username = ? ORDER BY (id = ?) DESC LIMIT 1',
    ident ?? '',
    ident ?? '',
    ident ?? '',
  );
  return r && rowToUser(r);
}
export function findUser(ident: string): User {
  const u = userNamed(ident);
  if (!u) throw new HttpError(404, { code: 'err.usersAdmin.noUserIdent', params: { ident } });
  return u;
}
function rowToGroup(r: { id: string; name: string; data: string }): UserGroup {
  return {
    id: r.id,
    name: r.name,
    ...json<Omit<UserGroup, 'id' | 'name'>>(r.data, { everyone: false, users: [], all: {}, updated_at: 0 }),
  };
}
function findGroup(ident: string): UserGroup {
  const r = core.db.get<{ id: string; name: string; data: string }>(
    'SELECT * FROM user_groups WHERE id = ? OR name = ?',
    ident ?? '',
    ident ?? '',
  );
  if (!r) throw new HttpError(404, { code: 'err.usersAdmin.noGroupIdent', params: { ident } });
  return rowToGroup(r);
}
function saveGroup(g: UserGroup) {
  const { id, name, ...data } = g;
  data.updated_at = Date.now();
  core.db.run('UPDATE user_groups SET name = ?, data = ? WHERE id = ?', name, JSON.stringify(data), id);
  // who the security policy asks for two-step sign-in may have changed with the members: their time starts now
  noteTwoStepCover();
  return { ...g, updated_at: data.updated_at };
}
const allGroups = () =>
  core.db.all<{ id: string; name: string; data: string }>('SELECT * FROM user_groups ORDER BY name COLLATE NOCASE').map(rowToGroup);
/** When the user was last about: a sign-in, an API key used, an update they made or read. */
function lastSeen(u: User): number | undefined {
  const t = [
    lastSignIn(u.id),
    core.db.get<{ ts: number | null }>('SELECT MAX(last_used_at) AS ts FROM api_keys WHERE user_id = ?', u.id)?.ts ?? undefined,
    core.db.get<{ ts: number | null }>('SELECT MAX(start_ts) AS ts FROM runs WHERE operator = ?', u.id)?.ts ?? undefined,
    u.last_activity_view || undefined,
  ].filter((x): x is number => typeof x === 'number' && x > 0);
  return t.length ? Math.max(...t) : undefined;
}
/** A user as an admin sees them: no secrets, plus how they sign in and when they were last about. */
export function present(u: User): UserResult {
  const identities = identitiesOf(u.id);
  const row = getUserRow(u.id);
  const d = storedData(u.id);
  const status = twoStepStatusOf(u);
  // (their colours are theirs: /auth/me gives a person their own; an admin's lists leave them out)
  const { appearance: _a, ...rest } = u;
  return {
    ...rest,
    email: d.email,
    avatar: d.avatar,
    has_password: !!row?.password_hash,
    logins: [
      ...(row?.password_hash ? ['Local'] : []),
      ...(d.linked_logins?.Ldap ? ['Ldap'] : []),
      ...identities.map((i) => i.provider_name),
      // (a security key is a second step, never a way to sign in)
      ...(d.webauthn?.some((w) => w.kind !== 'security_key') ? ['Passkey'] : []),
    ],
    identities,
    display_name: d.display_name,
    ldap_dn: d.ldap_dn,
    directory_refused: d.directory_refused,
    directory_refused_why: d.directory_refused_why,
    // where they stand with two-step sign-in, whole (users.ts `twoStepStatusOf`: the one answer, the sign-in's too):
    // what they have, what a sign-in asks for, what the policy asks and what is missing. The three older fields say
    // parts of it: what they have, whether it counts for the policy, and by when what is missing is due
    two_step: status,
    two_factor: status.has,
    two_step_ok: status.ok,
    ...(status.missing ? { two_step_due: status.deadline } : {}),
    // the service user CI jobs act as (ci-trust.ts): Vigil's own, worded by the UI in the reader's language
    ...(u.service_user && u.id === ciUserId() ? { ci_user: true } : {}),
    groups: groupsOf(u.id).map((g) => ({ id: g.id, name: g.name, everyone: g.everyone })),
    // the roles bound to the person themselves (those of their groups are the groups')
    roles: rolesBoundTo({ type: 'User', id: u.id }).map((r) => ({ id: r.id, name: r.name })),
    capabilities: capabilitiesOf(u),
    // wrong sign-ins made the account wait until then (UnlockUser lifts it)
    ...(accountLockedUntil(u.id) ? { locked_until: accountLockedUntil(u.id) } : {}),
    last_seen: lastSeen(u),
  };
}

// ------------------------------------------------------------------ permission shapes
function normalizePermission(p: unknown): PermissionLevelAndSpecifics {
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

/** A UserTarget, as { type, id } (or { User: id } / { UserGroup: id }), its id a name or an id. */
function resolveUserTarget(t: unknown): UT {
  const o = (t ?? {}) as Record<string, string>;
  const type = (o.type ?? (o.User !== undefined ? 'User' : o.UserGroup !== undefined ? 'UserGroup' : '')) as UT['type'];
  const ident = o.id ?? o.User ?? o.UserGroup;
  if (type === 'User') return { type, id: findUser(ident).id };
  if (type === 'UserGroup') return { type, id: findGroup(ident).id };
  throw new HttpError(400, { code: 'err.usersAdmin.nameWhoTypeUserUsergroupId' });
}
/** The checks for a user target: enabled, and not an admin (admins have everything already). */
function checkUserTarget(t: UT) {
  if (t.type !== 'User') return;
  const u = getUser(t.id)!;
  if (!u.enabled) throw new HttpError(400, { code: 'err.usersAdmin.usernameIsNotEnabledEnableThem', params: { username: u.username } });
  if (u.admin || u.super_admin)
    throw new HttpError(400, { code: 'err.usersAdmin.usernameIsAnAdminAndCan', params: { username: u.username } });
}
function resolveResourceTarget(t: unknown): { type: ResourceType; id: string } {
  const o = (t ?? {}) as { type?: string; id?: string };
  const type = o.type as ResourceType;
  if (!RESOURCE_TYPES.includes(type))
    throw new HttpError(400, { code: 'err.usersAdmin.theResourceTypeIsOneOf', params: { RESOURCE_TYPES: RESOURCE_TYPES.join(', ') } });
  const id = String(o.id ?? '');
  if (isPattern(id)) {
    try {
      new RegExp(id.replace(/^\\+|(?<!\\)\\+$/g, ''));
    } catch {
      throw new HttpError(400, { code: 'err.usersAdmin.idIsNotAValidPattern', params: { id } });
    }
    return { type, id };
  }
  const r = findResource(type, id);
  if (!r) throw new HttpError(404, { code: 'err.noTypeId', params: { type: type, id } });
  return { type, id: r.id };
}
function toPermission(r: PermissionRow): DirectGrant {
  const grant = {
    id: r.id,
    user_target: { type: r.user_type, id: r.user_id },
    level: r.level,
  };
  if (r.resource_type === SECRETS_TYPE)
    return {
      ...grant,
      resource_target: { type: SECRETS_TYPE, id: r.resource_id },
      specific: json<'Reveal'[]>(r.specific, []),
    };
  return {
    ...grant,
    resource_target: { type: r.resource_type, id: r.resource_id },
    specific: json<SpecificPermission[]>(r.specific, []),
    resource_name: isPattern(r.resource_id) ? r.resource_id : (r.resource_name ?? undefined),
  };
}
const permissionsOf = (t: UT) =>
  core.db
    .all<PermissionRow>(
      `SELECT p.*, r.name AS resource_name FROM permissions p
       LEFT JOIN resources r ON r.id = p.resource_id AND r.type = p.resource_type
       WHERE p.user_type = ? AND p.user_id = ? ORDER BY p.resource_type, p.resource_id`,
      t.type,
      t.id,
    )
    .map(toPermission);

function setOnTarget(ut: UT, rt: { type: ResourceType; id: string }, p: PermissionLevelAndSpecifics) {
  if (isEmpty(p)) {
    core.db.run(
      'DELETE FROM permissions WHERE user_type = ? AND user_id = ? AND resource_type = ? AND resource_id = ?',
      ut.type,
      ut.id,
      rt.type,
      rt.id,
    );
    return;
  }
  core.db.run(
    `INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level, specific) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_type, user_id, resource_type, resource_id) DO UPDATE SET level = excluded.level, specific = excluded.specific`,
    newId(),
    ut.type,
    ut.id,
    rt.type,
    rt.id,
    p.level,
    JSON.stringify(p.specific),
  );
}
function setOnType(ut: UT, type: ResourceType, p: PermissionLevelAndSpecifics) {
  const put = (all: Partial<Record<ResourceType, PermissionLevelAndSpecifics>>) => {
    if (isEmpty(p)) delete all[type];
    else all[type] = p;
  };
  if (ut.type === 'User') updateStored(ut.id, (d) => put((d.all ??= {})));
  else {
    const g = findGroup(ut.id);
    put((g.all ??= {}));
    saveGroup(g);
  }
}
const targetWords = (t: UT) => (t.type === 'User' ? getUser(t.id)?.username : `group ${findGroup(t.id).name}`);
const permWords = (p: PermissionLevelAndSpecifics) => `${p.level}${p.specific.length ? ` + ${p.specific.join(', ')}` : ''}`;

// ------------------------------------------------------------------ roles (roles.ts)
const resolveForRole = (type: ResourceType, ref: string) => findResource(type, ref)?.id;
/** A role as an admin sees it: its target resources named, and who holds it. */
const presentRole = (r: Role) => ({
  ...r,
  targets: r.targets.map((t) => ({
    ...t,
    resource_name: isPattern(t.resource_id) ? t.resource_id : resourceName(t.resource_type, t.resource_id),
  })),
  bindings: bindingsOfRole(r.id),
});
/**
 * A fresh install gets one role ready: Auditor, who may read, verify and export the audit log and nothing else. It is
 * a role like any other: change it, bind it, or delete it. Made once (never again after it was deleted).
 */
function seedRoles() {
  if (core.db.kvGet<boolean>('roles_seeded')) return;
  core.db.kvSet('roles_seeded', true);
  // no description of Core's own: the capability says what it is, in the reader's language
  if (!allRoles().length) createRole({ name: 'Auditor', description: '', all: {}, targets: [], capabilities: ['audit.read'] });
}

export function registerUsersAdmin() {
  seedRoles();
  // ================================================================ users
  read('GetUser', (_p, ctx) => present(ctx.user));
  read('ListUsers', (p: { service_users?: 'Include' | 'Exclude' | 'Only' }, ctx) => {
    requireAdmin(ctx.user);
    const mode = p.service_users ?? 'Include';
    return core.db
      .all<UserRow>('SELECT * FROM users ORDER BY username COLLATE NOCASE')
      .map(rowToUser)
      .filter((u) => (mode === 'Include' ? true : mode === 'Only' ? u.service_user : !u.service_user))
      .map(present);
  });
  read('FindUser', (p: { user: string }, ctx) => {
    requireAdmin(ctx.user);
    return present(findUser(p.user));
  });

  write('CreateLocalUser', async (p: { username: string; password: string }, ctx) => {
    requireAdmin(ctx.user);
    checkNewPassword(p.password, { username: p.username });
    const u = await createUserWithPassword({ username: p.username ?? '', password: p.password, enabled: true, created_by: ctx.user.id });
    recordWrite(
      'CreateLocalUser',
      SYS,
      ctx.user,
      `Created the user ${u.username}`,
      {},
      { target: { type: 'User', id: u.id, name: u.username } },
    );
    return present(getUser(u.id)!);
  });
  write(
    'DeleteUser',
    (p: { user: string; transfer_to?: string; force?: boolean }, ctx) => {
      requireAdmin(ctx.user);
      const u = findUser(p.user);
      if (u.id === ctx.user.id) throw new HttpError(400, { code: 'err.usersAdmin.youCannotDeleteYourself' });
      if (u.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.aSuperAdminCannotBeDeleted' });
      if (u.admin && !ctx.user.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyASuperAdminCanDelete' });
      // what runs as them would stop: handed to someone first (transfer_to), or left to stop on purpose (force)
      let said = '';
      if (p.transfer_to) {
        const t = transferHoldings(u, findUser(p.transfer_to), ctx.user);
        said = `; ${t.transferred.length} of their resources now run as ${findUser(p.transfer_to).username}`;
      }
      const held = holdingsOf(u);
      if (held.total && !p.force) {
        throw new HttpError(409, {
          code: p.transfer_to ? 'err.lifecycle.someHoldingsCouldNotMove' : 'err.lifecycle.theyStillHoldThings',
          params: { username: u.username, n: held.total, resources: held.resources.length },
        });
      }
      const gone = present(u);
      core.db.tx(() => {
        // everything a deactivation ends goes with the account too, while it still has a name to say: their sessions,
        // the invitations they sent, the requests they made that wait, the share links nobody opened, a break-glass window
        revokeSessionsOf(u.id, { by: ctx.user, reason: 'deleted' });
        withdrawAllOf(u, { by: ctx.user, how: 'deleted' });
        core.db.run('DELETE FROM users WHERE id = ?', u.id);
        core.db.run('DELETE FROM api_keys WHERE user_id = ?', u.id);
        forgetIdentitiesOf(u.id);
        core.db.run("DELETE FROM permissions WHERE user_type = 'User' AND user_id = ?", u.id);
        core.db.run(
          'DELETE FROM kv WHERE key IN (?, ?, ?, ?)',
          `last_login:${u.id}`,
          `totp_step:${u.id}`,
          `totp_pending:${u.id}`,
          twoStepFromKey(u.id),
        );
        forgetUser(u.id);
        for (const g of allGroups()) if (g.users.includes(u.id)) saveGroup({ ...g, users: g.users.filter((x) => x !== u.id) });
      });
      revokeGrantsOf(u.id);
      bus.emit({ type: 'user_deactivated', user_id: u.id });
      noLongerWaiting(u.id);
      recordWrite(
        'DeleteUser',
        SYS,
        ctx.user,
        `Deleted the user ${u.username}${said}${held.total ? `; ${held.resources.length} of their resources no longer run by themselves` : ''}`,
        {},
        { target: { type: 'User', id: u.id, name: u.username } },
      );
      return gone;
    },
    {
      summary:
        'Delete an account. Refused (409) while it holds things (resources that run as it, tags, service users it made) unless transfer_to names who takes them over, or force is true (its resources then stop running from webhooks and schedules until someone saves them).',
      params: { user: 'string', transfer_to: 'string?', force: 'boolean?' },
    },
  );
  write('UpdateUserAdmin', (p: { user: string; admin: boolean }, ctx) => {
    if (!ctx.user.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyASuperAdminCanMake' });
    const u = findUser(p.user);
    if (!u.enabled) throw new HttpError(400, { code: 'err.usersAdmin.usernameIsNotEnabledEnableThem', params: { username: u.username } });
    if (u.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.superAdminsCannotBeChanged' });
    updateStored(u.id, (d) => (d.admin = !!p.admin));
    noteTwoStepCover();
    recordWrite(
      'UpdateUserAdmin',
      SYS,
      ctx.user,
      `${p.admin ? 'Made' : 'Unmade'} ${u.username} an admin`,
      {},
      { target: { type: 'User', id: u.id, name: u.username }, details: { was: String(!!u.admin), to: String(!!p.admin) } },
    );
    return present(getUser(u.id)!);
  });
  write('UpdateUserCreateRights', (p: { user: string; enabled?: boolean; create_servers?: boolean; create_builds?: boolean }, ctx) => {
    requireAdmin(ctx.user);
    const u = findUser(p.user);
    if (u.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.aSuperAdminSPermissionsCannot' });
    if (u.admin && !ctx.user.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyASuperAdminCanChange' });
    if (u.id === ctx.user.id && p.enabled === false) throw new HttpError(400, { code: 'err.usersAdmin.youCannotDisableYourself' });
    const turnsOff = p.enabled === false && u.enabled;
    const turnsOn = p.enabled === true && !u.enabled;
    // the last admin stays, whoever asks (lifecycle.ts): said before anything else of this call is written
    if (turnsOff) {
      const stay = mustStay(u);
      if (stay) throw stay;
    }
    const said: string[] = [];
    /** what the audit log is told, one event for each thing that changed */
    const events: { was: string; to: string }[] = [];
    updateStored(u.id, (d) => {
      if (p.create_servers !== undefined) {
        if (d.may_create_servers !== p.create_servers)
          events.push({ was: `create_servers:${d.may_create_servers}`, to: `create_servers:${p.create_servers}` });
        d.may_create_servers = p.create_servers;
        said.push(`${p.create_servers ? 'may' : 'may not'} create servers`);
      }
      if (p.create_builds !== undefined) {
        if (d.may_create_builds !== p.create_builds)
          events.push({ was: `create_builds:${d.may_create_builds}`, to: `create_builds:${p.create_builds}` });
        d.may_create_builds = p.create_builds;
        said.push(`${p.create_builds ? 'may' : 'may not'} create builds`);
      }
    });
    if (turnsOff) said.unshift('deactivated');
    if (turnsOn) said.unshift('enabled');
    const update = recordWrite('UpdateUserCreateRights', SYS, ctx.user, `${u.username}: ${said.join(', ') || 'no change'}`);
    for (const e of events)
      audit({
        action: 'permission.changed',
        actor: ctx.user,
        target: { type: 'User', id: u.id, name: u.username },
        details: { operation: 'UpdateUserCreateRights', was: e.was, to: e.to },
        run_id: update.id,
      });
    // turning an account off is a deactivation, whichever call asks: sessions, keys and grants end with it (lifecycle.ts)
    if (turnsOff) deactivateUser(u, { by: ctx.user, run_id: update.id });
    if (turnsOn) reactivateUser(u, { by: ctx.user, run_id: update.id });
    // an account that waited for approval (a provider's first sign-in) is decided by this too
    if (turnsOff || turnsOn) noLongerWaiting(u.id);
    return present(getUser(u.id)!);
  });
  write(
    'DeactivateUser',
    (p: { user: string; reason?: string }, ctx) => {
      requireAdmin(ctx.user);
      const u = findUser(p.user);
      if (u.id === ctx.user.id) throw new HttpError(400, { code: 'err.usersAdmin.youCannotDisableYourself' });
      if (u.admin && !u.super_admin && !ctx.user.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyASuperAdminCanChange' });
      const stay = mustStay(u);
      if (stay) throw stay;
      if (!u.enabled) throw new HttpError(409, { code: 'err.lifecycle.alreadyDeactivated', params: { username: u.username } });
      const reason = String(p.reason ?? '')
        .trim()
        .slice(0, 200);
      const update = recordWrite('DeactivateUser', SYS, ctx.user, `Deactivated ${u.username}${reason ? ` (${reason})` : ''}`);
      const r = deactivateUser(u, { by: ctx.user, reason, run_id: update.id });
      noLongerWaiting(u.id);
      return { ...present(getUser(u.id)!), ended: r };
    },
    {
      summary:
        "End an account's access at once: it is disabled, every session revoked, every API key turned off (they stay off when it is reactivated), reveal grants, the invitations it sent and the share links it made that nobody opened withdrawn. Never the super admin or the last enabled admin.",
      params: { user: 'string', reason: 'string?' },
    },
  );
  write(
    'ReactivateUser',
    (p: { user: string }, ctx) => {
      requireAdmin(ctx.user);
      const u = findUser(p.user);
      if (u.admin && !ctx.user.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyASuperAdminCanChange' });
      if (u.enabled) throw new HttpError(409, { code: 'err.lifecycle.alreadyEnabled', params: { username: u.username } });
      const update = recordWrite(
        'ReactivateUser',
        SYS,
        ctx.user,
        `Enabled ${u.username} again; their API keys stay off until each is turned on`,
      );
      const back = reactivateUser(u, { by: ctx.user, run_id: update.id });
      noLongerWaiting(u.id);
      return present(getUser(back.id)!);
    },
    {
      summary: 'Let a deactivated (or not yet enabled) account sign in again. Its API keys stay off: turn each on with EnableApiKey.',
      params: { user: 'string' },
    },
  );
  write('SetUserPassword', async (p: { user: string; password: string }, ctx) => {
    requireAdmin(ctx.user);
    // nobody signs in with a password while it is off: none is set either
    requirePasswordSignIn();
    const u = findUser(p.user);
    if (u.service_user) throw new HttpError(400, { code: 'err.usersAdmin.serviceUsersSignInWithApi' });
    if (u.linked_logins?.Ldap)
      throw new HttpError(400, { code: 'err.usersAdmin.usernameSignsInWithTheDirectory', params: { username: u.username } });
    if ((u.admin || u.super_admin) && !ctx.user.super_admin && u.id !== ctx.user.id)
      throw new HttpError(403, { code: 'err.usersAdmin.onlyASuperAdminCanSet' });
    if (core.config.locked_logins.includes(u.username))
      throw new HttpError(403, { code: 'err.authRoutes.thisAccountSCredentialsAreLocked' });
    checkNewPassword(p.password, { username: u.username });
    core.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', await hashPassword(p.password), Date.now(), u.id);
    updateStored(u.id, (d) => (d.linked_logins.Local = { id: u.username, linked_at: Date.now() }));
    // their sessions end (an admin who sets their own keeps theirs)
    if (u.id !== ctx.user.id) revokeSessionsOf(u.id, { by: ctx.user, reason: 'credentials_changed' });
    passwordChosen(u.id);
    recordWrite(
      'SetUserPassword',
      SYS,
      ctx.user,
      `Set a new password for ${u.username}`,
      {},
      { target: { type: 'User', id: u.id, name: u.username } },
    );
    return { ok: true };
  });
  write('ResetUserTwoFactor', (p: { user: string }, ctx) => {
    requireAdmin(ctx.user);
    const u = findUser(p.user);
    if ((u.admin || u.super_admin) && !ctx.user.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyASuperAdminCanReset' });
    core.db.run('UPDATE users SET totp_secret = NULL, updated_at = ? WHERE id = ?', Date.now(), u.id);
    updateStored(u.id, (d) => {
      d.totp_enabled = false;
      d.recovery_codes = [];
      d.webauthn = [];
    });
    revokeSessionsOf(u.id, { by: ctx.user, reason: 'credentials_changed' });
    recordWrite(
      'ResetUserTwoFactor',
      SYS,
      ctx.user,
      `Reset the two-step sign-in of ${u.username}: their authenticator app, passkeys, security keys and recovery codes are removed; their sessions ended`,
      {},
      { target: { type: 'User', id: u.id, name: u.username } },
    );
    return present(getUser(u.id)!);
  });
  // your own account
  write('UpdateUsername', (p: { username: string }, ctx) => {
    if (core.config.locked_logins.includes(ctx.user.username))
      throw new HttpError(403, { code: 'err.authRoutes.thisAccountSCredentialsAreLocked' });
    const name = (p.username ?? '').trim();
    if (!/^[\w.@+-]{1,64}$/.test(name)) throw new HttpError(400, { code: 'err.users.usernamesAre164CharactersA' });
    if (usernameTaken(name, ctx.user.id)) throw new HttpError(409, { code: 'err.usersAdmin.nameIsTaken', params: { name } });
    // a name a blueprint gives a group or a role to is an admin's to give (blueprint-usernames.ts): taking it would be
    // taking what the files give its holder at the next apply
    if (!ctx.user.admin && reservedByBlueprint(name, ctx.user.id))
      throw new HttpError(409, { code: 'err.usersAdmin.nameIsReservedByABlueprint', params: { name } });
    core.db.run('UPDATE users SET username = ?, updated_at = ? WHERE id = ?', name, Date.now(), ctx.user.id);
    recordWrite(
      'UpdateUsername',
      SYS,
      ctx.user,
      `${ctx.user.username} is now ${name}`,
      {},
      { target: { type: 'User', id: ctx.user.id, name }, details: { was: ctx.user.username } },
    );
    return present(getUser(ctx.user.id)!);
  });

  // ================================================================ service users
  const serviceUser = (ident: string) => {
    const u = findUser(ident);
    if (!u.service_user) throw new HttpError(400, { code: 'err.usersAdmin.usernameIsNotAServiceUser', params: { username: u.username } });
    return u;
  };
  write('CreateServiceUser', (p: { username: string; description?: string }, ctx) => {
    if (!ctx.user.admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyAdminsCanManageServiceUsers' });
    const u = createUser({ username: p.username ?? '', service: true, description: p.description ?? '', created_by: ctx.user.id });
    recordWrite(
      'CreateServiceUser',
      SYS,
      ctx.user,
      `Created the service user ${u.username}`,
      {},
      { target: { type: 'User', id: u.id, name: u.username } },
    );
    return present(u);
  });
  write('UpdateServiceUserDescription', (p: { user: string; description: string }, ctx) => {
    if (!ctx.user.admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyAdminsCanManageServiceUsers' });
    const u = serviceUser(p.user);
    updateStored(u.id, (d) => (d.service_description = p.description ?? ''));
    return present(getUser(u.id)!);
  });
  write('CreateApiKeyForServiceUser', (p: KeyParams & { user: string }, ctx) => {
    if (!ctx.user.admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyAdminsCanManageServiceUsers' });
    const u = serviceUser(p.user);
    const k = createApiKey(
      u.id,
      keyName(p.name),
      keyExpiry(p.expires),
      { ...newKeyScope(p, u), reveal_paths: newRevealPaths(p, ctx.user, u) },
      keyNetworks(p.allowed_cidrs),
    );
    recordWrite(
      'CreateApiKeyForServiceUser',
      SYS,
      ctx.user,
      `Made the API key ${p.name || 'API key'} for ${u.username}`,
      {},
      { target: { type: 'User', id: u.id, name: u.username }, details: { key_name: p.name || 'API key' } },
    );
    return k;
  });
  write('DeleteApiKeyForServiceUser', (p: { key: string }, ctx) => {
    if (!ctx.user.admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyAdminsCanManageServiceUsers' });
    const r = core.db.get<{ user_id: string; name: string }>('SELECT user_id, name FROM api_keys WHERE key = ?', p.key);
    if (!r) throw new HttpError(404, { code: 'err.usersAdmin.noSuchKey' });
    const u = serviceUser(r.user_id);
    core.db.run('DELETE FROM api_keys WHERE key = ?', p.key);
    recordWrite(
      'DeleteApiKeyForServiceUser',
      SYS,
      ctx.user,
      `Deleted the API key ${r.name} of ${u.username}`,
      {},
      { target: { type: 'User', id: u.id, name: u.username }, details: { key_name: r.name } },
    );
    return { ok: true };
  });
  read('ListApiKeysForServiceUser', (p: { user: string }, ctx) => {
    requireAdmin(ctx.user);
    return listApiKeys(serviceUser(p.user).id);
  });

  // ================================================================ user groups
  read('ListUserGroups', (_p, ctx) => {
    const gs = allGroups();
    return ctx.user.admin ? gs : gs.filter((g) => g.everyone || g.users.includes(ctx.user.id));
  });
  read('GetUserGroup', (p: { user_group: string }, ctx) => {
    const g = findGroup(p.user_group);
    if (!ctx.user.admin && !g.everyone && !g.users.includes(ctx.user.id))
      throw new HttpError(404, { code: 'err.usersAdmin.noGroupUserGroup', params: { user_group: p.user_group } });
    return g;
  });
  write('CreateUserGroup', (p: { name: string }, ctx) => {
    requireAdmin(ctx.user);
    const name = (p.name ?? '').trim();
    if (!name) throw new HttpError(400, { code: 'err.usersAdmin.nameTheGroup' });
    if (core.db.get('SELECT 1 FROM user_groups WHERE name = ?', name))
      throw new HttpError(409, { code: 'err.usersAdmin.nameExists', params: { name } });
    const id = newId();
    const g: UserGroup = { id, name, everyone: false, users: [], all: {}, updated_at: Date.now() };
    core.db.run(
      'INSERT INTO user_groups (id, name, data) VALUES (?, ?, ?)',
      id,
      name,
      JSON.stringify({ everyone: false, users: [], all: {}, updated_at: g.updated_at }),
    );
    recordWrite(
      'CreateUserGroup',
      SYS,
      ctx.user,
      `Created the group ${name}`,
      {},
      { target: { type: 'UserGroup', id: g.id, name: g.name } },
    );
    return g;
  });
  write('RenameUserGroup', (p: { user_group: string; name: string }, ctx) => {
    requireAdmin(ctx.user);
    const g = findGroup(p.user_group);
    const name = (p.name ?? '').trim();
    if (!name) throw new HttpError(400, { code: 'err.usersAdmin.nameTheGroup' });
    const other = core.db.get<{ id: string }>('SELECT id FROM user_groups WHERE name = ?', name);
    if (other && other.id !== g.id) throw new HttpError(409, { code: 'err.usersAdmin.nameExists', params: { name } });
    noteGroupRename(g);
    recordWrite(
      'RenameUserGroup',
      SYS,
      ctx.user,
      `Renamed the group ${g.name} to ${name}`,
      {},
      { target: { type: 'UserGroup', id: g.id, name }, details: { was: g.name } },
    );
    return saveGroup({ ...g, name });
  });
  write('DeleteUserGroup', (p: { user_group: string }, ctx) => {
    requireAdmin(ctx.user);
    const g = findGroup(p.user_group);
    refuseWhilePolicyNames(g);
    refuseWhileOnlyApprovers(g);
    core.db.tx(() => {
      core.db.run('DELETE FROM user_groups WHERE id = ?', g.id);
      core.db.run("DELETE FROM permissions WHERE user_type = 'UserGroup' AND user_id = ?", g.id);
      forgetSubject({ type: 'UserGroup', id: g.id });
    });
    recordWrite(
      'DeleteUserGroup',
      SYS,
      ctx.user,
      `Deleted the group ${g.name}`,
      {},
      { target: { type: 'UserGroup', id: g.id, name: g.name } },
    );
    return g;
  });
  write('AddUserToUserGroup', (p: { user_group: string; user: string }, ctx) => {
    requireAdmin(ctx.user);
    const g = findGroup(p.user_group);
    const u = findUser(p.user);
    recordWrite(
      'AddUserToUserGroup',
      SYS,
      ctx.user,
      `Added ${u.username} to ${g.name}`,
      {},
      { target: { type: 'UserGroup', id: g.id, name: g.name }, details: { username: u.username } },
    );
    return saveGroup({ ...g, users: [...new Set([...g.users, u.id])] });
  });
  write('RemoveUserFromUserGroup', (p: { user_group: string; user: string }, ctx) => {
    requireAdmin(ctx.user);
    const g = findGroup(p.user_group);
    const u = findUser(p.user);
    recordWrite(
      'RemoveUserFromUserGroup',
      SYS,
      ctx.user,
      `Removed ${u.username} from ${g.name}`,
      {},
      { target: { type: 'UserGroup', id: g.id, name: g.name }, details: { username: u.username } },
    );
    return saveGroup({ ...g, users: g.users.filter((x) => x !== u.id) });
  });
  write('SetUsersInUserGroup', (p: { user_group: string; users: string[]; was_users?: string[] }, ctx) => {
    requireAdmin(ctx.user);
    const g = findGroup(p.user_group);
    const named = [...new Set((p.users ?? []).map((x) => findUser(x).id))];
    const users = p.was_users
      ? mergeNames(
          g.users,
          // by name or id, as `users` is; one who is gone since counts for nothing
          p.was_users.map((x) => userNamed(x)?.id ?? x),
          named,
        )
      : named;
    recordWrite(
      'SetUsersInUserGroup',
      SYS,
      ctx.user,
      `${g.name} now has ${users.length} ${users.length === 1 ? 'member' : 'members'}`,
      {},
      { target: { type: 'UserGroup', id: g.id, name: g.name }, details: { count: users.length } },
    );
    return saveGroup({ ...g, users });
  });
  write('SetGroupForEveryone', (p: { user_group: string; everyone: boolean }, ctx) => {
    requireAdmin(ctx.user);
    const g = findGroup(p.user_group);
    recordWrite(
      'SetGroupForEveryone',
      SYS,
      ctx.user,
      `${g.name} ${p.everyone ? 'now holds everyone' : 'holds only its members'}`,
      {},
      { target: { type: 'UserGroup', id: g.id, name: g.name } },
    );
    return saveGroup({ ...g, everyone: !!p.everyone });
  });
  read('ListPermissions', (_p, ctx) => permissionsOf({ type: 'User', id: ctx.user.id }), {
    summary: 'List your direct resource and secret path grants. Group and role grants are separate.',
  });
  read('GetPermission', (p: { target: { type: ResourceType; id: string } }, ctx) => {
    if (ctx.user.admin || ctx.user.super_admin) return { level: 'Manage', specific: [...SPECIFIC_PERMISSIONS] };
    const r = findResource(p.target?.type, p.target?.id ?? '');
    if (!r) return { level: 'None', specific: [] };
    const e = effectivePermission(ctx.user, { type: p.target.type, id: r.id });
    return { level: e.level, specific: [...e.specific] };
  });
  read(
    'ListGrantsOf',
    (p: { user_target: UT }, ctx) => {
      requireAdmin(ctx.user);
      return permissionsOf(resolveUserTarget(p.user_target));
    },
    { summary: 'List direct resource and secret path grants for a user or group. Admins only.' },
  );
  write('GrantOnResource', (p: { user_target: UT; resource_target: { type: ResourceType; id: string }; permission: unknown }, ctx) => {
    requireAdmin(ctx.user);
    const ut = resolveUserTarget(p.user_target);
    checkUserTarget(ut);
    const rt = resolveResourceTarget(p.resource_target);
    const perm = normalizePermission(p.permission);
    setOnTarget(ut, rt, perm);
    const name = isPattern(rt.id) ? rt.id : resourceName(rt.type, rt.id);
    recordWrite(
      'GrantOnResource',
      SYS,
      ctx.user,
      `${targetWords(ut)}: ${permWords(perm)} on ${rt.type.toLowerCase()} ${name}`,
      {},
      { target: { type: ut.type, id: ut.id, name: targetWords(ut) } },
    );
    return { ok: true };
  });
  write('GrantOnType', (p: { user_target: UT; resource_type: ResourceType; permission: unknown }, ctx) => {
    requireAdmin(ctx.user);
    const ut = resolveUserTarget(p.user_target);
    checkUserTarget(ut);
    if (!RESOURCE_TYPES.includes(p.resource_type))
      throw new HttpError(400, { code: 'err.usersAdmin.theResourceTypeIsOneOf', params: { RESOURCE_TYPES: RESOURCE_TYPES.join(', ') } });
    const perm = normalizePermission(p.permission);
    setOnType(ut, p.resource_type, perm);
    recordWrite(
      'GrantOnType',
      SYS,
      ctx.user,
      `${targetWords(ut)}: ${permWords(perm)} on every ${p.resource_type.toLowerCase()}`,
      {},
      { target: { type: ut.type, id: ut.id, name: targetWords(ut) } },
    );
    return { ok: true };
  });

  // ================================================================ roles (Vigil): bound, never copied
  read(
    'ListRoles',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      return allRoles().map(presentRole);
    },
    { summary: 'Every role with its permissions, capabilities and who holds it (admins).' },
  );
  read(
    'ListRolesOfUserTarget',
    (p: { user_target: UT }, ctx) => {
      requireAdmin(ctx.user);
      return rolesBoundTo(resolveUserTarget(p.user_target)).map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        capabilities: r.capabilities,
      }));
    },
    { summary: 'The roles bound to this person or group itself (admins).', params: { user_target: '{ type: "User" | "UserGroup", id }' } },
  );
  write(
    'CreateRole',
    (p: Partial<Role>, ctx) => {
      requireAdmin(ctx.user);
      const role = createRole({ name: p.name, description: p.description, ...cleanRole(p, resolveForRole) });
      recordWrite(
        'CreateRole',
        SYS,
        ctx.user,
        `Created the role ${role.name}`,
        {},
        { target: { type: 'Role', id: role.id, name: role.name }, details: { capabilities: role.capabilities } },
      );
      return presentRole(role);
    },
    {
      summary:
        'Make a role. all: { <ResourceType>: { level, specific } }; targets: [{ resource_type, resource_id (an id, a name or a \\regex\\), level, specific }]; capabilities: audit.read | secrets.environments.manage.',
      params: { name: 'string', description: 'string?', all: 'object?', targets: 'object[]?', capabilities: 'string[]?' },
    },
  );
  write(
    'UpdateRole',
    (p: Partial<Role> & { id: string }, ctx) => {
      requireAdmin(ctx.user);
      const cur = findRole(p.id);
      const next = updateRole(cur, {
        name: p.name,
        description: p.description,
        ...cleanRole(
          { all: p.all ?? cur.all, targets: p.targets ?? cur.targets, capabilities: p.capabilities ?? cur.capabilities },
          resolveForRole,
        ),
      });
      const holders = bindingsOfRole(cur.id).length;
      recordWrite(
        'UpdateRole',
        SYS,
        ctx.user,
        `Changed the role ${next.name}: it applies at once to its ${holders} ${holders === 1 ? 'holder' : 'holders'}`,
        {},
        {
          target: { type: 'Role', id: next.id, name: next.name },
          details: { capabilities: next.capabilities, count: holders, ...(cur.name !== next.name ? { was: cur.name } : {}) },
        },
      );
      return presentRole(next);
    },
    {
      summary: 'Change a role. What it grants changes for everyone bound to it at once.',
      params: { id: 'string', name: 'string?', description: 'string?', all: 'object?', targets: 'object[]?', capabilities: 'string[]?' },
    },
  );
  write('DeleteRole', (p: { id: string }, ctx) => {
    requireAdmin(ctx.user);
    const r = findRole(p.id);
    const holders = bindingsOfRole(r.id).length;
    deleteRole(r.id);
    recordWrite(
      'DeleteRole',
      SYS,
      ctx.user,
      `Deleted the role ${r.name}${holders ? `: ${holders} ${holders === 1 ? 'holder loses' : 'holders lose'} what it gave` : ''}`,
      {},
      { target: { type: 'Role', id: r.id, name: r.name }, details: { count: holders } },
    );
    return { ok: true };
  });
  /** Binds a role to a user or a group: they hold everything it grants, as the role is now and as it changes. */
  write(
    'BindRole',
    (p: { role: string; user_target: UT }, ctx) => {
      requireAdmin(ctx.user);
      const role = findRole(p.role);
      const ut = resolveUserTarget(p.user_target);
      checkUserTarget(ut);
      const made = bindRole(role.id, ut, ctx.user.id);
      if (made)
        recordWrite(
          'BindRole',
          SYS,
          ctx.user,
          `Gave ${targetWords(ut)} the role ${role.name}`,
          {},
          { target: { type: ut.type, id: ut.id, name: targetWords(ut) }, details: { role: role.name } },
        );
      return { ok: true, bound: made };
    },
    {
      summary:
        'Bind a role to a person or a group. Nothing is copied: they hold what the role grants, and a later change to the role changes it for them at once.',
      params: { role: 'string (id or name)', user_target: '{ type: "User" | "UserGroup", id }' },
    },
  );
  write(
    'UnbindRole',
    (p: { role: string; user_target: UT }, ctx) => {
      requireAdmin(ctx.user);
      const role = findRole(p.role);
      const ut = resolveUserTarget(p.user_target);
      const gone = unbindRole(role.id, ut);
      if (gone)
        recordWrite(
          'UnbindRole',
          SYS,
          ctx.user,
          `Took the role ${role.name} from ${targetWords(ut)}`,
          {},
          { target: { type: ut.type, id: ut.id, name: targetWords(ut) }, details: { role: role.name } },
        );
      return { ok: true, unbound: gone };
    },
    {
      summary: 'Take a role away from a person or a group. What it gave them ends at once.',
      params: { role: 'string (id or name)', user_target: '{ type: "User" | "UserGroup", id }' },
    },
  );
}
