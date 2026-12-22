/**
 * SCIM 2.0 (RFC 7643, 7644) at /scim/v2: an identity provider (Okta, Microsoft Entra ID) makes, changes and ends
 * accounts and groups here, so access ends at the directory's word and not at the next sign-in.
 *
 *   Auth      `Authorization: Bearer <token>`: one token for each connection (`scim_connections`), kept as a SHA-256 and
 *             shown once. A SCIM token is looked up here and nowhere else: it signs nothing in on the API, the sockets
 *             or MCP, and nothing else signs in here (no session, no API key).
 *   Users     GET (one, or a list with `filter=userName eq "…"`, `externalId eq "…"`, `emails.value eq "…"`), POST, PUT,
 *             PATCH, DELETE. `active: false` deactivates (lifecycle.ts: sessions, keys and grants end at once), and so
 *             does DELETE, which also hides the account from the provider: an account is never deleted from here, so
 *             what it holds can still be handed on by an admin. The super admin and the last enabled admin are never
 *             deactivated (409). An account an admin deactivated in Vigil is not brought back by the provider.
 *             A provisioned account has no password: its person signs in with single sign-on and is linked then.
 *             Only an account a connection made is linked that way, never one it took over (a provider that can
 *             set an existing account's email must not thereby be able to sign in as it).
 *   No groups Users only. Who is in which group, and what a group or a role may do, is decided in Vigil and nowhere
 *             else: there is no Groups endpoint, and nothing a provider sends changes a group, a role or a permission.
 *   Also      ServiceProviderConfig, ResourceTypes, Schemas; pagination by startIndex and count; a rate limit for
 *             each connection, and wrong tokens from an address wait as wrong passwords do.
 *
 * Every change is a `scim.*` event in the audit log with the connection as its actor.
 */
import { trimTrailing } from '@vigil/shared/trim';
import { Hono, type Context } from 'hono';
import { createHash, randomBytes } from 'node:crypto';
import type { ResourceTarget, ScimConnection, User } from '@vigil/shared';
import { isScimManaged, scimManaged } from '@vigil/shared';
import { read, write } from './api.ts';
import { audit, cutText, type AuditInput } from './audit.ts';
import { core } from './core.ts';
import { json, newId } from './db.ts';
import { refuseLimitedKey } from './key-scope.ts';
import { deactivateUser, mustStay, reactivateUser } from './lifecycle.ts';
import { failed, throttle } from './lockout.ts';
import { requireAdmin } from './permissions.ts';
import { clientIp } from './server.ts';
import { recordWrite } from './updates.ts';
import {
  createUser,
  getUser,
  HttpError,
  rowToUser,
  storedData,
  updateStored,
  usernameTaken,
  type StoredUser,
  type UserRow,
} from './users.ts';
import { log } from './log.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const PATCH_OP = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const PAGE_DEFAULT = 100;
const PAGE_MAX = 200;
/** requests a connection may make a minute (a first import of a large directory comes in bursts) */
const RATE_PER_MINUTE = 1200;
/** wrong tokens from one address before it waits */
const BAD_TOKEN_TRIES = 10;

// ------------------------------------------------------------------ connections
interface ConnectionRow {
  id: string;
  name: string;
  token_hash: string;
  token_hint: string;
  manage_all: number;
  created_at: number;
  created_by: string;
  last_used_at: number | null;
}
const tokenHash = (token: string) => createHash('sha256').update(`vigil-scim:${token}`).digest('hex');
const managedCount = (id: string) =>
  core.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM users WHERE json_extract(data, '$.managed_by') = ?`, scimManaged(id))!.n;
const rowToConnection = (r: ConnectionRow): ScimConnection => ({
  id: r.id,
  name: r.name,
  created_at: r.created_at,
  created_by: core.db.get<{ username: string }>('SELECT username FROM users WHERE id = ?', r.created_by)?.username ?? r.created_by,
  ...(r.last_used_at ? { last_used_at: r.last_used_at } : {}),
  token_hint: r.token_hint,
  users: managedCount(r.id),
  manage_all: !!r.manage_all,
});
const scimBaseUrl = () => `${trimTrailing(core.config.public_url, '/')}/scim/v2`;

export function registerScim() {
  read(
    'ListScimConnections',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      return {
        base_url: scimBaseUrl(),
        connections: core.db.all<ConnectionRow>('SELECT * FROM scim_connections ORDER BY created_at').map(rowToConnection),
      };
    },
    { summary: 'The provisioning (SCIM) connections and the address an identity provider is given (admins). Never a token.' },
  );
  write(
    'CreateScimConnection',
    (p: { name: string; manage_all?: boolean }, ctx) => {
      requireAdmin(ctx.user);
      refuseLimitedKey(ctx.user, 'it makes no provisioning connection');
      const name = String(p.name ?? '').trim();
      if (!name || name.length > 64) throw new HttpError(400, { code: 'err.scim.nameTheConnection' });
      if (core.db.get('SELECT 1 FROM scim_connections WHERE name = ?', name))
        throw new HttpError(409, { code: 'err.usersAdmin.nameExists', params: { name } });
      const token = `vscim_${randomBytes(32).toString('base64url')}`;
      const id = newId();
      const all = p.manage_all === true;
      core.db.run(
        'INSERT INTO scim_connections (id, name, token_hash, token_hint, created_at, created_by, manage_all) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id,
        name,
        tokenHash(token),
        token.slice(0, 10),
        Date.now(),
        ctx.user.id,
        all ? 1 : 0,
      );
      recordWrite(
        'CreateScimConnection',
        SYS,
        ctx.user,
        `Made the provisioning connection ${name}${all ? ': it manages every account' : ''}`,
        {},
        { target: { type: 'ScimConnection', id, name }, details: { connection: name, scope: all ? 'every account' : 'accounts it made' } },
      );
      // the token is shown this once: Core keeps only its hash
      return {
        connection: rowToConnection(core.db.get<ConnectionRow>('SELECT * FROM scim_connections WHERE id = ?', id)!),
        token,
        base_url: scimBaseUrl(),
      };
    },
    {
      summary:
        "Make a provisioning (SCIM) connection for an identity provider. Its bearer token is returned once and never again. The token works at /scim/v2 only. It lists and changes the accounts it makes; `manage_all` lets it reach every person's account (off unless said).",
      params: { name: 'string', manage_all: 'boolean?' },
    },
  );
  write(
    'UpdateScimConnection',
    (p: { id: string; manage_all?: boolean }, ctx) => {
      requireAdmin(ctx.user);
      refuseLimitedKey(ctx.user, 'it changes no provisioning connection');
      const r = core.db.get<ConnectionRow>(
        'SELECT * FROM scim_connections WHERE id = ? OR name = ?',
        String(p.id ?? ''),
        String(p.id ?? ''),
      );
      if (!r) throw new HttpError(404, { code: 'err.scim.noSuchConnection' });
      if (typeof p.manage_all !== 'boolean') throw new HttpError(400, { code: 'err.scim.manageAllIsYesOrNo' });
      if (!!r.manage_all !== p.manage_all) {
        core.db.run('UPDATE scim_connections SET manage_all = ? WHERE id = ?', p.manage_all ? 1 : 0, r.id);
        const scope = p.manage_all ? 'every account' : 'accounts it made';
        recordWrite(
          'UpdateScimConnection',
          SYS,
          ctx.user,
          `The provisioning connection ${r.name} now manages ${p.manage_all ? 'every account' : 'only the accounts it made'}`,
          {},
          {
            target: { type: 'ScimConnection', id: r.id, name: r.name },
            details: { policy: 'scim', connection: r.name, scope, was: r.manage_all ? 'every account' : 'accounts it made' },
          },
        );
      }
      return rowToConnection(core.db.get<ConnectionRow>('SELECT * FROM scim_connections WHERE id = ?', r.id)!);
    },
    {
      summary:
        "Say which accounts a provisioning connection reaches. `manage_all: false` (as it is made): only the accounts it made itself; every other account is not there for it (404), and it takes none over. `manage_all: true`: it lists, changes, renames and deactivates every person's account. Admins only.",
      params: { id: 'string', manage_all: 'boolean' },
    },
  );
  write(
    'DeleteScimConnection',
    (p: { id: string }, ctx) => {
      requireAdmin(ctx.user);
      const r = core.db.get<ConnectionRow>(
        'SELECT * FROM scim_connections WHERE id = ? OR name = ?',
        String(p.id ?? ''),
        String(p.id ?? ''),
      );
      if (!r) throw new HttpError(404, { code: 'err.scim.noSuchConnection' });
      const mark = scimManaged(r.id);
      let users = 0;
      core.db.tx(() => {
        core.db.run('DELETE FROM scim_connections WHERE id = ?', r.id);
        // what it provisioned stays, and is Vigil's own from now: an admin changes it here
        for (const u of core.db.all<{ id: string }>(`SELECT id FROM users WHERE json_extract(data, '$.managed_by') = ?`, mark)) {
          updateStored(u.id, (d) => void delete d.managed_by);
          users++;
        }
      });
      recordWrite(
        'DeleteScimConnection',
        SYS,
        ctx.user,
        `Deleted the provisioning connection ${r.name}: its token no longer works; ${users} ${users === 1 ? 'account' : 'accounts'} it managed ${users === 1 ? 'is' : 'are'} changed here from now`,
        {},
        { target: { type: 'ScimConnection', id: r.id, name: r.name }, details: { connection: r.name, count: users } },
      );
      return { ok: true, users };
    },
    {
      summary:
        'Delete a provisioning connection: its token stops working at once. The accounts it managed stay and are changed in Vigil from then.',
      params: { id: 'string' },
    },
  );
}

// ------------------------------------------------------------------ answers
class ScimError extends Error {
  status: number;
  scimType?: string;
  constructor(status: number, detail: string, scimType?: string) {
    super(detail);
    this.status = status;
    this.scimType = scimType;
  }
}
const scim = (c: Context, body: unknown, status = 200) => {
  c.header('Content-Type', 'application/scim+json; charset=utf-8');
  return c.body(JSON.stringify(body), status as 200);
};
const scimError = (c: Context, status: number, detail: string, scimType?: string) =>
  scim(c, { schemas: [ERROR], status: String(status), ...(scimType ? { scimType } : {}), detail }, status);

// ------------------------------------------------------------------ who is asking
const saidDenied = new Map<string, number>();
function auditDenied(ip: string, reason: string) {
  const now = Date.now();
  if (now - (saidDenied.get(ip) ?? 0) < 60_000) return;
  if (saidDenied.size > 5000) saidDenied.clear();
  saidDenied.set(ip, now);
  audit({ action: 'scim.request.denied', outcome: 'denied', actor: null, reason, details: { reason } });
}
const windows = new Map<string, { start: number; n: number }>();
/** Whether the connection is within its rate; otherwise how long until its window ends (seconds). */
function overRate(id: string, now = Date.now()): number {
  const w = windows.get(id);
  if (!w || now - w.start >= 60_000) {
    windows.set(id, { start: now, n: 1 });
    return 0;
  }
  w.n++;
  return w.n > RATE_PER_MINUTE ? Math.max(1, Math.ceil((w.start + 60_000 - now) / 1000)) : 0;
}

type Conn = ConnectionRow;
const actorOf = (conn: Conn): AuditInput['actor'] => ({ type: 'scim', id: conn.id, name: conn.name });

// ------------------------------------------------------------------ filters and paging
interface Filter {
  attr: string;
  value: string;
}
/**
 * The filters providers send: `<attribute> eq "<value>"`. The attribute may be written with its schema's URN in front
 * and, for emails, as `emails[type eq "work"].value`. Anything else is not a filter Vigil answers (400 invalidFilter).
 */
function parseScimFilter(raw: string | undefined): Filter | undefined {
  const s = (raw ?? '').trim();
  if (!s) return undefined;
  const m = /^(\S(?:.*?\S)?)\s+eq\s+("(?:[^"\\]|\\.)*"|true|false)$/i.exec(s);
  if (!m) throw new ScimError(400, 'This filter is not supported: use <attribute> eq "<value>"', 'invalidFilter');
  let attr = m[1]!.trim().replace(/^urn:ietf:params:scim:schemas:core:2\.0:(User|Group):/i, '');
  attr = attr.replace(/^emails\[[^\]]*\]\.value$/i, 'emails.value').toLowerCase();
  let value: string;
  try {
    value = m[2]!.startsWith('"') ? String(JSON.parse(m[2]!)) : m[2]!.toLowerCase();
  } catch {
    throw new ScimError(400, 'The value in this filter cannot be read', 'invalidFilter');
  }
  return { attr, value };
}
function page<T>(c: Context, all: T[], show: (x: T) => unknown) {
  const start = Math.max(1, Math.floor(Number(c.req.query('startIndex') ?? 1)) || 1);
  const asked = c.req.query('count');
  const count = asked === undefined ? PAGE_DEFAULT : Math.min(PAGE_MAX, Math.max(0, Math.floor(Number(asked)) || 0));
  const items = all.slice(start - 1, start - 1 + count);
  return scim(c, { schemas: [LIST], totalResults: all.length, startIndex: start, itemsPerPage: items.length, Resources: items.map(show) });
}

// ------------------------------------------------------------------ users
const meta = (type: 'User', id: string, created: number, modified: number) => ({
  resourceType: type,
  created: new Date(created || 0).toISOString(),
  lastModified: new Date(modified || created || 0).toISOString(),
  location: `${scimBaseUrl()}/${type}s/${id}`,
});
function userResource(u: User) {
  const d = storedData(u.id);
  const display = d.display_name || u.username;
  return {
    schemas: [USER_SCHEMA],
    id: u.id,
    ...(d.external_ids?.scim ? { externalId: d.external_ids.scim } : {}),
    userName: u.username,
    displayName: display,
    name: {
      formatted: display,
      ...(d.scim_name?.given ? { givenName: d.scim_name.given } : {}),
      ...(d.scim_name?.family ? { familyName: d.scim_name.family } : {}),
    },
    emails: d.email ? [{ value: d.email, type: 'work', primary: true }] : [],
    active: u.enabled,
    meta: meta('User', u.id, u.created_at, u.updated_at),
  };
}
/** The accounts a provider may see: people (never service users), and none it asked to delete. */
/**
 * The accounts a connection reaches. Unless an admin turned on "manage every account"
 * for it, only the ones it made itself and still manages: every other account (one made in Vigil, an admin's, another
 * connection's) is not there for it. It is neither listed nor found by its id, and so never changed, renamed,
 * deactivated or taken over.
 */
const reaches = (conn: Conn, d: Partial<StoredUser>): boolean =>
  !!conn.manage_all || (!!d.scim_created && d.managed_by === scimManaged(conn.id));
const visibleUsers = (conn: Conn): User[] =>
  core.db
    .all<UserRow>('SELECT * FROM users ORDER BY created_at, id')
    .filter((r) => {
      const d = json<Partial<StoredUser>>(r.data, {});
      return !d.service_user && !d.scim_deleted && reaches(conn, d);
    })
    .map(rowToUser);
function userOf(conn: Conn, id: string): User {
  const u = getUser(id);
  const d = u ? storedData(u.id) : undefined;
  if (!u || !d || u.service_user || d.scim_deleted || !reaches(conn, d)) throw new ScimError(404, `No user ${id}`);
  return u;
}

/** What a provider may set on an account, read from a resource (POST, PUT) or gathered from PATCH operations. */
interface UserFields {
  userName?: string;
  externalId?: string;
  displayName?: string;
  given?: string;
  family?: string;
  email?: string;
  active?: boolean;
}
const text = (v: unknown, max = 256): string | undefined => (typeof v === 'string' ? cutText(v.trim(), max) : undefined);
/**
 * What the provider finds an account by, or writes to it: kept whole, and refused when it is too long (`checkFields`).
 * Cut, it would name another account than the provider's, one it never finds again.
 */
const whole = (v: unknown): string | undefined => (typeof v === 'string' ? v.trim() : undefined);
const USER_NAME = /^[\w.@+-]{1,64}$/;
const EMAIL = /^[^\s@]+@[^\s@]+$/;
function checkFields(f: UserFields) {
  if (f.userName !== undefined && !USER_NAME.test(f.userName))
    throw new ScimError(400, 'userName is 1 to 64 characters: letters, digits and . _ @ + -', 'invalidValue');
  if (f.email && (f.email.length > 254 || !EMAIL.test(f.email))) throw new ScimError(400, 'That is no email address', 'invalidValue');
  if ((f.externalId ?? '').length > 1024) throw new ScimError(400, 'externalId is at most 1024 characters', 'invalidValue');
}
/** `true`, `false`, and what Entra sends for them: "True" and "False". */
function bool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string' && /^(true|false)$/i.test(v.trim())) return v.trim().toLowerCase() === 'true';
  return undefined;
}
function primaryEmail(v: unknown): string | undefined {
  if (!Array.isArray(v)) return undefined;
  const list = v.filter((e): e is { value?: unknown; primary?: unknown; type?: unknown } => !!e && typeof e === 'object');
  const pick = list.find((e) => bool(e.primary) === true) ?? list.find((e) => e.type === 'work') ?? list[0];
  return pick ? (whole(pick.value) ?? '') : '';
}
/** `emails[type eq "work"].value` */
const ONE_EMAIL = /^emails\[[^\]]*\]\.value$/i;
function fieldsOf(body: Record<string, unknown>): UserFields {
  const f: UserFields = {};
  const name = (body.name ?? {}) as Record<string, unknown>;
  if (body.userName !== undefined) f.userName = whole(body.userName);
  if (body.externalId !== undefined) f.externalId = whole(body.externalId) ?? '';
  if (body.displayName !== undefined) f.displayName = text(body.displayName) ?? '';
  else if (name.formatted !== undefined) f.displayName = text(name.formatted) ?? '';
  if (name.givenName !== undefined) f.given = text(name.givenName) ?? '';
  if (name.familyName !== undefined) f.family = text(name.familyName) ?? '';
  if (body.emails !== undefined) f.email = primaryEmail(body.emails);
  // (one email addressed by a filter, as the key of a PATCH with no path)
  for (const [k, v] of Object.entries(body)) if (ONE_EMAIL.test(k)) f.email = whole(v) ?? '';
  if (body.active !== undefined) f.active = bool(body.active);
  return f;
}
/** One PATCH operation on a user, as fields. Attributes Vigil does not keep (a title, a department) are passed over. */
function userPatch(ops: unknown): UserFields {
  if (!Array.isArray(ops)) throw new ScimError(400, 'Operations is a list', 'invalidSyntax');
  const f: UserFields = {};
  for (const raw of ops) {
    const o = (raw ?? {}) as { op?: unknown; path?: unknown; value?: unknown };
    const op = String(o.op ?? '').toLowerCase();
    if (!['add', 'replace', 'remove'].includes(op))
      throw new ScimError(400, `Unknown operation ${String(o.op).slice(0, 20)}`, 'invalidSyntax');
    const path = typeof o.path === 'string' ? o.path.trim().replace(/^urn:ietf:params:scim:schemas:core:2\.0:User:/i, '') : '';
    if (!path) {
      // no path: the value is a set of attributes (Okta: {"active": false}), some keyed by their path ("name.givenName")
      if (!o.value || typeof o.value !== 'object' || Array.isArray(o.value))
        throw new ScimError(400, 'An operation with no path needs an object as its value', 'invalidValue');
      const v = o.value as Record<string, unknown>;
      const nested: Record<string, unknown> = { ...v };
      const name: Record<string, unknown> = { ...((v.name ?? {}) as object) };
      for (const [k, val] of Object.entries(v)) if (/^name\./i.test(k)) name[k.slice(5)] = val;
      if (Object.keys(name).length) nested.name = name;
      Object.assign(f, fieldsOf(nested));
      continue;
    }
    const p = path.toLowerCase();
    const v = op === 'remove' ? '' : o.value;
    if (p === 'active') {
      const b = op === 'remove' ? false : bool(v);
      if (b === undefined) throw new ScimError(400, 'active is true or false', 'invalidValue');
      f.active = b;
    } else if (p === 'username') f.userName = whole(v);
    else if (p === 'externalid') f.externalId = whole(v) ?? '';
    else if (p === 'displayname' || p === 'name.formatted') f.displayName = text(v) ?? '';
    else if (p === 'name.givenname') f.given = text(v) ?? '';
    else if (p === 'name.familyname') f.family = text(v) ?? '';
    else if (p === 'name' && v && typeof v === 'object') Object.assign(f, fieldsOf({ name: v }));
    else if (p === 'emails') f.email = op === 'remove' ? '' : primaryEmail(v);
    else if (ONE_EMAIL.test(p)) f.email = whole(v) ?? '';
  }
  return f;
}

/**
 * Set what the provider sent on an account. `active` going false is a deactivation (refused for the super admin and
 * the last admin); going true brings back only an account the provider itself turned off, or one that never was on:
 * an account an admin deactivated in Vigil stays off, and `explicit` (a PATCH that names `active`) is told so.
 */
function applyToUser(conn: Conn, u: User, f: UserFields, o: { explicit: boolean }): { user: User; changed: string[] } {
  const changed: string[] = [];
  const d0 = storedData(u.id);
  // everything that can refuse the request is asked before anything of it is written: a provider told no has changed
  // nothing, and nothing changed is missing from the audit log
  checkFields(f);
  const renames = f.userName !== undefined && f.userName !== u.username;
  if (renames) {
    if (usernameTaken(f.userName!, u.id)) throw new ScimError(409, `The userName ${f.userName} is taken`, 'uniqueness');
    if (core.config.locked_logins.includes(u.username))
      throw new ScimError(409, `The credentials of ${u.username} are locked on this Core`, 'mutability');
    // the super admin's name is theirs to change: a provider (or whoever holds its token) does not rename the one
    // account every recovery leans on
    if (u.super_admin) throw new ScimError(409, 'The super admin is not renamed from the directory', 'mutability');
  }
  const offBy = d0.deactivated_by ?? '';
  // an account that was never on is the provider's to turn on only when a connection made it (inactive);
  // one that waits for an admin (a sign-up, an account an admin made disabled) is the admin's, also once a
  // connection has taken it over
  const theProviders = offBy.startsWith('scim:') || (!d0.deactivated_at && !!d0.scim_created && isScimManaged(d0.managed_by));
  if (f.active === true && !u.enabled && !theProviders && o.explicit)
    throw new ScimError(
      409,
      `${u.username} was deactivated in Vigil by an admin: it is enabled there, not from the directory`,
      'mutability',
    );
  if (f.active === false && u.enabled) {
    // lifecycle.ts refuses the super admin and the last enabled admin (409, with the reason), before anything else of
    // the request is written
    const stay = mustStay(u);
    if (stay) throw stay;
    deactivateUser(u, { actor: actorOf(conn), reason: `provisioning connection ${conn.name}` });
    changed.push('active');
  }
  if (renames) {
    core.db.run('UPDATE users SET username = ?, updated_at = ? WHERE id = ?', f.userName, Date.now(), u.id);
    changed.push('userName');
  }
  updateStored(u.id, (d) => {
    if (d.managed_by !== scimManaged(conn.id)) {
      d.managed_by = scimManaged(conn.id);
      changed.push('managed');
    }
    if (f.externalId !== undefined && (d.external_ids?.scim ?? '') !== f.externalId) {
      d.external_ids = { ...(d.external_ids ?? {}) };
      if (f.externalId) d.external_ids.scim = f.externalId;
      else delete d.external_ids.scim;
      changed.push('externalId');
    }
    if (f.displayName !== undefined && (d.display_name ?? '') !== f.displayName) {
      d.display_name = f.displayName || undefined;
      changed.push('displayName');
    }
    if (f.given !== undefined || f.family !== undefined) {
      const n = { given: f.given ?? d.scim_name?.given, family: f.family ?? d.scim_name?.family };
      if (n.given !== d.scim_name?.given || n.family !== d.scim_name?.family) changed.push('name');
      d.scim_name = n;
    }
    if (f.email !== undefined && (d.email ?? '') !== f.email) {
      d.email = f.email || undefined;
      changed.push('emails');
    }
  });
  if (f.active === true && !u.enabled && theProviders) {
    reactivateUser(getUser(u.id)!, { actor: actorOf(conn) });
    changed.push('active');
  }
  return { user: getUser(u.id)!, changed };
}

function httpToScim(e: unknown): ScimError {
  if (e instanceof ScimError) return e;
  if (e instanceof HttpError)
    return new ScimError(e.status, e.message, e.status === 409 ? 'mutability' : e.status === 400 ? 'invalidValue' : undefined);
  throw e;
}

// ------------------------------------------------------------------ discovery
const SERVICE_PROVIDER_CONFIG = () => ({
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
  documentationUri: `${trimTrailing(core.config.public_url, '/')}/docs/security/scim`,
  patch: { supported: true },
  bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
  filter: { supported: true, maxResults: PAGE_MAX },
  changePassword: { supported: false },
  sort: { supported: false },
  etag: { supported: false },
  authenticationSchemes: [
    {
      type: 'oauthbearertoken',
      name: 'Bearer token',
      description: 'The token of a provisioning connection (Settings › Sign-in › Directory sign-in › Provisioning)',
      primary: true,
    },
  ],
  meta: { resourceType: 'ServiceProviderConfig', location: `${scimBaseUrl()}/ServiceProviderConfig` },
});
const RESOURCE_TYPES = () => [
  {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
    id: 'User',
    name: 'User',
    endpoint: '/Users',
    description: 'An account',
    schema: USER_SCHEMA,
    meta: { resourceType: 'ResourceType', location: `${scimBaseUrl()}/ResourceTypes/User` },
  },
];
const attr = (name: string, type: string, o: Record<string, unknown> = {}) => ({
  name,
  type,
  multiValued: false,
  required: false,
  caseExact: false,
  mutability: 'readWrite',
  returned: 'default',
  uniqueness: 'none',
  ...o,
});
const SCHEMAS = () => [
  {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'],
    id: USER_SCHEMA,
    name: 'User',
    description: 'An account',
    attributes: [
      attr('userName', 'string', { required: true, uniqueness: 'server' }),
      attr('externalId', 'string', { caseExact: true }),
      attr('displayName', 'string'),
      attr('name', 'complex', { subAttributes: [attr('formatted', 'string'), attr('givenName', 'string'), attr('familyName', 'string')] }),
      attr('emails', 'complex', {
        multiValued: true,
        subAttributes: [attr('value', 'string'), attr('type', 'string'), attr('primary', 'boolean')],
      }),
      attr('active', 'boolean'),
    ],
    meta: { resourceType: 'Schema', location: `${scimBaseUrl()}/Schemas/${USER_SCHEMA}` },
  },
];

// ------------------------------------------------------------------ routes
export function scimRoutes() {
  const r = new Hono<{ Variables: { conn: Conn } }>();

  r.onError((e, c) => {
    if (e instanceof ScimError) return scimError(c, e.status, e.message, e.scimType);
    if (e instanceof HttpError) return scimError(c, e.status, e.message);
    log.error('scim', e);
    return scimError(c, 500, 'Something went wrong');
  });

  // the connection's token, and nothing else: a session cookie or an API key is nobody here
  r.use('*', async (c, next) => {
    const ip = clientIp(c);
    const guesses = `scim:${ip}`;
    const token = c.req
      .header('authorization')
      ?.match(/^Bearer (.+)$/)?.[1]
      ?.trim();
    const conn =
      token && token.startsWith('vscim_') && token.length <= 128
        ? core.db.get<Conn>('SELECT * FROM scim_connections WHERE token_hash = ?', tokenHash(token))
        : undefined;
    if (!conn) {
      // wrong tokens from an address wait as wrong passwords do. A right token is never held up by them: someone
      // guessing from the provider's address (or from behind the same proxy) must not stop a deprovisioning
      try {
        throttle(guesses);
      } catch {
        c.header('Retry-After', '60');
        return scimError(c, 429, 'Too many wrong tokens from this address');
      }
      failed(guesses, { threshold: BAD_TOKEN_TRIES });
      auditDenied(ip, token ? 'unknown_token' : 'no_token');
      c.header('WWW-Authenticate', 'Bearer realm="vigil-scim"');
      return scimError(c, 401, "A provisioning connection's token is needed: Authorization: Bearer <token>");
    }
    const wait = overRate(conn.id);
    if (wait) {
      c.header('Retry-After', String(wait));
      return scimError(c, 429, 'Too many requests: slow down');
    }
    if (Date.now() - (conn.last_used_at ?? 0) > 60_000)
      core.db.run('UPDATE scim_connections SET last_used_at = ? WHERE id = ?', Date.now(), conn.id);
    c.set('conn', conn);
    await next();
  });
  const body = async (c: Context): Promise<Record<string, unknown>> => {
    // a body that is not JSON is refused by the caller below
    const b = await c.req.json().catch(() => null);
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new ScimError(400, 'The body is not a JSON object', 'invalidSyntax');
    return b as Record<string, unknown>;
  };
  const said = (
    conn: Conn,
    action: AuditInput['action'],
    target: { type: string; id: string; name: string },
    details: AuditInput['details'] = {},
  ) => void audit({ action, actor: actorOf(conn), target, details: { connection: conn.name, ...details } });

  // ---------------------------------------------------------------- discovery
  r.get('/ServiceProviderConfig', (c) => scim(c, SERVICE_PROVIDER_CONFIG()));
  r.get('/ResourceTypes', (c) => page(c, RESOURCE_TYPES(), (x) => x));
  r.get('/ResourceTypes/:id', (c) => {
    const t = RESOURCE_TYPES().find((x) => x.id === c.req.param('id'));
    return t ? scim(c, t) : scimError(c, 404, 'No such resource type');
  });
  r.get('/Schemas', (c) => page(c, SCHEMAS(), (x) => x));
  r.get('/Schemas/:id', (c) => {
    const s = SCHEMAS().find((x) => x.id === c.req.param('id'));
    return s ? scim(c, s) : scimError(c, 404, 'No such schema');
  });

  // ---------------------------------------------------------------- users
  r.get('/Users', (c) => {
    const f = parseScimFilter(c.req.query('filter'));
    let all = visibleUsers(c.get('conn'));
    if (f) {
      const v = f.value.toLowerCase();
      if (f.attr === 'username') all = all.filter((u) => u.username.toLowerCase() === v);
      else if (f.attr === 'externalid') all = all.filter((u) => storedData(u.id).external_ids?.scim === f.value);
      else if (f.attr === 'emails.value' || f.attr === 'emails')
        all = all.filter((u) => (storedData(u.id).email ?? '').toLowerCase() === v);
      else if (f.attr === 'id') all = all.filter((u) => u.id === f.value);
      else if (f.attr === 'active') all = all.filter((u) => String(u.enabled) === v);
      else throw new ScimError(400, `Users are not filtered by ${f.attr}`, 'invalidFilter');
    }
    return page(c, all, userResource);
  });
  r.get('/Users/:id', (c) => scim(c, userResource(userOf(c.get('conn'), c.req.param('id')))));
  r.post('/Users', async (c) => {
    const conn = c.get('conn');
    const b = await body(c);
    const f = fieldsOf(b);
    if (!f.userName) throw new ScimError(400, 'userName is needed', 'invalidValue');
    checkFields(f);
    try {
      const existing = core.db.get<UserRow>('SELECT * FROM users WHERE username = ?', f.userName);
      if (existing) {
        // an account this provider asked to delete comes back as the same account (what it held is still its own)
        const d = json<Partial<StoredUser>>(existing.data, {});
        // (only one this connection reaches: another's account, or one made in Vigil, is a taken name and nothing more)
        if (!d.scim_deleted || d.service_user || !reaches(conn, d))
          throw new ScimError(409, `The userName ${f.userName} is taken`, 'uniqueness');
        updateStored(existing.id, (x) => void delete x.scim_deleted);
        const back = applyToUser(conn, rowToUser(existing), { ...f, active: f.active ?? true }, { explicit: false });
        said(
          conn,
          'scim.user.created',
          { type: 'User', id: back.user.id, name: back.user.username },
          { external_id: f.externalId ?? '', reason: 'restored' },
        );
        return scim(c, userResource(back.user), 201);
      }
      if (usernameTaken(f.userName)) throw new ScimError(409, `The userName ${f.userName} is taken`, 'uniqueness');
      // made as the directory says: enabled unless it says inactive, with no password (single sign-on is how they come in)
      const u = createUser({
        username: f.userName,
        login: 'Oidc',
        enabled: f.active !== false,
        managed_by: scimManaged(conn.id),
        email: f.email || undefined,
        display_name: f.displayName || undefined,
      });
      updateStored(u.id, (d) => {
        // made here: the one kind of account its person's first single sign-on is linked to (auth-extra.ts)
        d.scim_created = true;
        if (f.externalId) d.external_ids = { ...(d.external_ids ?? {}), scim: f.externalId };
        if (f.given !== undefined || f.family !== undefined) d.scim_name = { given: f.given, family: f.family };
      });
      said(
        conn,
        'scim.user.created',
        { type: 'User', id: u.id, name: u.username },
        { external_id: f.externalId ?? '', to: String(f.active !== false) },
      );
      return scim(c, userResource(getUser(u.id)!), 201);
    } catch (e) {
      throw httpToScim(e);
    }
  });
  const change = (c: Context, f: UserFields, explicit: boolean) => {
    const conn = c.get('conn') as Conn;
    const u = userOf(conn, c.req.param('id')!);
    try {
      const { user, changed } = applyToUser(conn, u, f, { explicit });
      const fields = changed.filter((x) => x !== 'active');
      if (changed.includes('active'))
        said(
          conn,
          user.enabled ? 'scim.user.updated' : 'scim.user.deactivated',
          { type: 'User', id: user.id, name: user.username },
          { to: String(user.enabled), was: String(u.enabled) },
        );
      if (fields.length) said(conn, 'scim.user.updated', { type: 'User', id: user.id, name: user.username }, { changes: fields });
      return scim(c, userResource(user));
    } catch (e) {
      throw httpToScim(e);
    }
  };
  r.put('/Users/:id', async (c) => {
    const b = await body(c);
    const f = fieldsOf(b);
    // a PUT says the whole resource: what it leaves out is empty (but never the name, and `active` only when it says)
    return change(
      c,
      {
        externalId: f.externalId ?? '',
        displayName: f.displayName ?? '',
        given: f.given ?? '',
        family: f.family ?? '',
        email: f.email ?? '',
        ...(f.userName ? { userName: f.userName } : {}),
        ...(f.active !== undefined ? { active: f.active } : {}),
      },
      false,
    );
  });
  r.patch('/Users/:id', async (c) => {
    const b = await body(c);
    if (Array.isArray(b.schemas) && !b.schemas.includes(PATCH_OP)) throw new ScimError(400, `A PATCH is a ${PATCH_OP}`, 'invalidSyntax');
    return change(c, userPatch(b.Operations), true);
  });
  r.delete('/Users/:id', (c) => {
    const conn = c.get('conn');
    const u = userOf(conn, c.req.param('id'));
    try {
      // never a hard delete: the account is deactivated and hidden from the provider; an admin hands on what it held
      if (u.enabled) deactivateUser(u, { actor: actorOf(conn), reason: `deleted by the provisioning connection ${conn.name}` });
      else if (u.super_admin) throw new ScimError(409, 'The super admin is not deleted from the directory', 'mutability');
      updateStored(u.id, (d) => {
        d.scim_deleted = Date.now();
        d.managed_by = scimManaged(conn.id);
      });
      said(conn, 'scim.user.deleted', { type: 'User', id: u.id, name: u.username }, { was: String(u.enabled) });
      return c.body(null, 204);
    } catch (e) {
      throw httpToScim(e);
    }
  });

  // no Groups: who is in which group is Vigil's to say (a provider that asks is told there is no such endpoint)
  r.all('*', (c) => scimError(c, 404, 'No such SCIM endpoint'));
  return r;
}
