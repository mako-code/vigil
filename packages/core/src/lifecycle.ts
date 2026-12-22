/**
 * An account's life: how it comes in (an invitation), how its access ends (deactivation), and what it leaves behind
 * (holdings, handed to someone else before it is deleted).
 *
 *   Invitations   a single-use link (`/invite/<token>`) that makes one account, with the name, groups and (from a super
 *                 admin) the admin role its sender chose. It works while sign-ups are closed: that is the point. Only
 *                 the token's SHA-256 is kept; the token is 256 random bits and is shown once.
 *   Deactivation  one step that ends everything the person can act through: the account is disabled, every session is
 *                 revoked (their sockets and streams close), every API key is turned off (and stays off when the
 *                 account comes back), reveal grants go, the invitations they sent are withdrawn, and whoever
 *                 registered with `onDeactivated` withdraws what else waits on them (approval requests, share links nobody opened).
 *   Holdings      what would be left without an owner: the resources that run as the person, their tags, the service
 *                 users they made. `transferHoldings` hands them to someone who may hold them.
 *
 * The super admin and the last enabled admin are never deactivated, by anyone: an admin, the policy, or SCIM.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Invitation, ResourceType, User, UserHoldings } from '@vigil/shared';
import { audit, type AuditInput } from './audit.ts';
import { bus } from './bus.ts';
import { core } from './core.ts';
import { unlockAccount } from './lockout.ts';
import { json, newId } from './db.ts';
import { can } from './permissions.ts';
import { forgetSubject } from './roles.ts';
import { revokeGrantsOf } from './secrets-lock.ts';
import { createUser, getUser, HttpError, revokeSessionsOf, updateStored, usernameTaken } from './users.ts';

const HOUR = 3_600_000;
const INVITE_MAX_HOURS = 168;
const INVITE_DEFAULT_HOURS = 72;

// ------------------------------------------------------------------ admins that must stay
/** Enabled admins who are people (a service user is no one to hand Vigil to). */
function enabledAdminCount(): number {
  return core.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM users WHERE (json_extract(data, '$.admin') = 1 OR json_extract(data, '$.super_admin') = 1)
       AND json_extract(data, '$.enabled') = 1 AND json_extract(data, '$.service_user') IS NOT 1`,
  )!.n;
}
/**
 * Why this account may not be deactivated, deleted or demoted by anything automatic (and, for the super admin, by
 * anyone but themselves handing the role on): the refusal, or undefined when it may.
 */
export function mustStay(u: User): HttpError | undefined {
  if (u.super_admin) return new HttpError(409, { code: 'err.lifecycle.theSuperAdminStays', params: { username: u.username } });
  if (u.admin && u.enabled && enabledAdminCount() <= 1)
    return new HttpError(409, { code: 'err.lifecycle.theLastAdminStays', params: { username: u.username } });
  return undefined;
}

// ------------------------------------------------------------------ invitations
interface InvitationRow {
  id: string;
  token_hash: string;
  username: string;
  email: string;
  groups: string;
  admin: number;
  created_by: string;
  created_at: number;
  expires_at: number;
  accepted_at: number | null;
  accepted_user: string | null;
  revoked_at: number | null;
  revoked_by: string | null;
}
const tokenHash = (token: string) => createHash('sha256').update(`vigil-invitation:${token}`).digest('hex');
const stateOf = (r: InvitationRow, now = Date.now()): Invitation['state'] =>
  r.accepted_at ? 'accepted' : r.revoked_at ? 'revoked' : r.expires_at <= now ? 'expired' : 'open';
const rowToInvitation = (r: InvitationRow): Invitation => ({
  id: r.id,
  username: r.username,
  email: r.email,
  groups: json<string[]>(r.groups, []),
  admin: !!r.admin,
  created_by: r.created_by,
  created_by_name: core.db.get<{ username: string }>('SELECT username FROM users WHERE id = ?', r.created_by)?.username,
  created_at: r.created_at,
  expires_at: r.expires_at,
  ...(r.accepted_at ? { accepted_at: r.accepted_at, accepted_user: r.accepted_user ?? undefined } : {}),
  ...(r.revoked_at ? { revoked_at: r.revoked_at } : {}),
  state: stateOf(r),
});

/** The newest first; those that ended more than 30 days ago are left out (the audit log keeps them). */
export function listInvitations(now = Date.now()): Invitation[] {
  return core.db
    .all<InvitationRow>('SELECT * FROM invitations ORDER BY created_at DESC')
    .filter((r) => stateOf(r, now) === 'open' || Math.max(r.accepted_at ?? 0, r.revoked_at ?? 0, r.expires_at) > now - 30 * 24 * HOUR)
    .map(rowToInvitation);
}

export function createInvitation(
  p: { username?: unknown; email?: unknown; groups?: unknown; admin?: unknown; expires_hours?: unknown },
  by: User,
): { invitation: Invitation; token: string } {
  const username = String(p.username ?? '').trim();
  if (!/^[\w.@+-]{1,64}$/.test(username)) throw new HttpError(400, { code: 'err.users.usernamesAre164CharactersA' });
  if (usernameTaken(username)) throw new HttpError(409, { code: 'err.users.usernameIsTaken', params: { username } });
  const now = Date.now();
  const open = core.db.all<InvitationRow>('SELECT * FROM invitations WHERE username = ?', username).find((r) => stateOf(r, now) === 'open');
  if (open) throw new HttpError(409, { code: 'err.lifecycle.alreadyInvited', params: { username } });
  const email = String(p.email ?? '').trim();
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)))
    throw new HttpError(400, { code: 'err.lifecycle.thatIsNoEmailAddress' });
  const hours =
    p.expires_hours === undefined || p.expires_hours === null || p.expires_hours === '' ? INVITE_DEFAULT_HOURS : Number(p.expires_hours);
  if (!Number.isFinite(hours) || hours < 1 || hours > INVITE_MAX_HOURS)
    throw new HttpError(400, { code: 'err.lifecycle.anInvitationLastsUpTo', params: { max: INVITE_MAX_HOURS } });
  // only a super admin makes admins, by an invitation as by any other way
  const admin = p.admin === true;
  if (admin && !by.super_admin) throw new HttpError(403, { code: 'err.usersAdmin.onlyASuperAdminCanMake' });
  const groups: string[] = [];
  for (const g of Array.isArray(p.groups) ? p.groups : []) {
    const row = core.db.get<{ id: string; name: string; data: string }>(
      'SELECT * FROM user_groups WHERE id = ? OR name = ?',
      String(g ?? ''),
      String(g ?? ''),
    );
    if (!row) throw new HttpError(404, { code: 'err.usersAdmin.noGroupIdent', params: { ident: String(g ?? '') } });
    if (!groups.includes(row.id)) groups.push(row.id);
  }
  const token = randomBytes(32).toString('base64url');
  const id = newId();
  core.db.run(
    'INSERT INTO invitations (id, token_hash, username, email, groups, admin, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    tokenHash(token),
    username,
    email,
    JSON.stringify(groups),
    admin ? 1 : 0,
    by.id,
    now,
    now + Math.round(hours * HOUR),
  );
  const invitation = rowToInvitation(core.db.get<InvitationRow>('SELECT * FROM invitations WHERE id = ?', id)!);
  audit({
    action: 'user.invited',
    actor: by,
    target: { type: 'Invitation', id, name: username },
    details: { username, groups: groupNames(groups), expires: invitation.expires_at, ...(admin ? { to: 'admin' } : {}) },
  });
  return { invitation, token };
}
const groupNames = (ids: string[]) =>
  ids.map((g) => core.db.get<{ name: string }>('SELECT name FROM user_groups WHERE id = ?', g)?.name ?? g);

/** The invitation a token names while it can still be used: not accepted, not revoked, not run out. */
export function openInvitation(token: unknown, now = Date.now()): Invitation | undefined {
  if (typeof token !== 'string' || token.length < 20 || token.length > 128) return undefined;
  const r = core.db.get<InvitationRow>('SELECT * FROM invitations WHERE token_hash = ?', tokenHash(token));
  return r && stateOf(r, now) === 'open' ? rowToInvitation(r) : undefined;
}

/**
 * Use an invitation: it is claimed first (one UPDATE that only an open invitation passes, so a link used twice, or by
 * two people at once, makes one account), then `make` creates the account, which joins the invitation's groups and
 * gets its admin role. All in one transaction: an account that cannot be made (the name was taken meanwhile) leaves
 * the invitation open.
 */
export function acceptInvitation(token: string, make: (inv: Invitation) => User, how: { method: string }): User {
  const now = Date.now();
  const user = core.db.tx(() => {
    const hash = tokenHash(String(token ?? ''));
    const claimed = core.db.run(
      'UPDATE invitations SET accepted_at = ? WHERE token_hash = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?',
      now,
      hash,
      now,
    ).changes;
    if (!claimed) throw new HttpError(410, { code: 'err.lifecycle.thisInvitationIsOver' });
    const inv = rowToInvitation(core.db.get<InvitationRow>('SELECT * FROM invitations WHERE token_hash = ?', hash)!);
    // whoever sent it must still be someone who may: an admin who has since been deactivated or demoted invites nobody
    const sender = getUser(inv.created_by);
    if (!sender?.enabled || !(sender.admin || sender.super_admin)) throw new HttpError(410, { code: 'err.lifecycle.thisInvitationIsOver' });
    const made = make(inv);
    updateStored(made.id, (d) => {
      d.enabled = true;
      d.created_by = inv.created_by;
      if (inv.email && !d.email) d.email = inv.email;
      if (inv.admin && sender.super_admin) d.admin = true;
    });
    for (const g of inv.groups) {
      const row = core.db.get<{ data: string }>('SELECT data FROM user_groups WHERE id = ?', g);
      if (!row) continue;
      const d = json<{ users?: string[]; updated_at?: number }>(row.data, {});
      if ((d.users ?? []).includes(made.id)) continue;
      d.users = [...(d.users ?? []), made.id];
      d.updated_at = now;
      core.db.run('UPDATE user_groups SET data = ? WHERE id = ?', JSON.stringify(d), g);
    }
    core.db.run('UPDATE invitations SET accepted_user = ? WHERE id = ?', made.id, inv.id);
    return { user: getUser(made.id)!, inv };
  });
  audit({
    action: 'user.invitation_accepted',
    actor: user.user,
    target: { type: 'User', id: user.user.id, name: user.user.username },
    details: { method: how.method, by: user.inv.created_by_name ?? user.inv.created_by, groups: groupNames(user.inv.groups) },
  });
  audit({
    action: 'user.created',
    actor: user.user,
    target: { type: 'User', id: user.user.id, name: user.user.username },
    details: { method: how.method, reason: 'invitation' },
  });
  return user.user;
}

export function revokeInvitation(id: string, by: User | null, reason = 'revoked'): boolean {
  const now = Date.now();
  const r = core.db.get<InvitationRow>('SELECT * FROM invitations WHERE id = ?', String(id ?? ''));
  if (!r || stateOf(r, now) !== 'open') return false;
  core.db.run(
    'UPDATE invitations SET revoked_at = ?, revoked_by = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL',
    now,
    by?.id ?? 'System',
    r.id,
  );
  audit({
    action: 'user.invitation_revoked',
    actor: by ?? undefined,
    target: { type: 'Invitation', id: r.id, name: r.username },
    details: { username: r.username, reason },
  });
  return true;
}
/** Invitations that ended more than 90 days ago go (the daily job). */
export function sweepInvitations(now = Date.now()) {
  const before = now - 90 * 24 * HOUR;
  core.db.run(
    'DELETE FROM invitations WHERE expires_at < ? OR (accepted_at IS NOT NULL AND accepted_at < ?) OR (revoked_at IS NOT NULL AND revoked_at < ?)',
    before,
    before,
    before,
  );
}

// ------------------------------------------------------------------ deactivation
/** how the person's access ended: the account was turned off, or deleted */
type Ending = 'deactivated' | 'deleted';
type Deactivated = (user: User, by: AuditInput['actor'], how: Ending) => void;
const deactivatedHooks: Deactivated[] = [];
/**
 * Called inside the deactivation, after the account is disabled: whatever else waits on the person is withdrawn here
 * (the approvals module withdraws the requests they made). A hook that throws stops the deactivation. Deleting an
 * account runs the same ones (`withdrawAllOf`).
 */
export const onDeactivated = (f: Deactivated) => void deactivatedHooks.push(f);

/**
 * Withdraws what the person left waiting on others: the invitations they sent (how many), and whatever registered with
 * `onDeactivated`. Called in the transaction that turns the account off or deletes it, while it still has its row.
 */
export function withdrawAllOf(u: User, o: { by?: User | null; actor?: AuditInput['actor']; how: Ending }): number {
  let invitations = 0;
  for (const r of core.db.all<InvitationRow>('SELECT * FROM invitations WHERE created_by = ?', u.id))
    if (revokeInvitation(r.id, o.by ?? null, `sender_${o.how}`)) invitations++;
  for (const h of deactivatedHooks) h(u, o.actor ?? o.by ?? undefined, o.how);
  return invitations;
}

export interface DeactivationResult {
  sessions: number;
  keys: number;
  invitations: number;
}

/**
 * End everything the person can act through, at once. `by` is who did it for the record (an admin, a SCIM connection,
 * or Core itself when left out). Refused for the super admin and the last enabled admin (`mustStay`).
 */
export function deactivateUser(
  u: User,
  o: { by?: User | null; actor?: AuditInput['actor']; reason?: string; run_id?: string } = {},
): DeactivationResult {
  const stay = mustStay(u);
  if (stay) throw stay;
  const actor: AuditInput['actor'] = o.actor ?? o.by ?? undefined;
  const reason = String(o.reason ?? '')
    .trim()
    .slice(0, 200);
  const now = Date.now();
  const result = core.db.tx(() => {
    updateStored(u.id, (d) => {
      d.enabled = false;
      d.deactivated_at = now;
      d.deactivated_by = o.by?.id ?? (actor && 'type' in actor && !('username' in actor) ? `${actor.type}:${actor.id ?? ''}` : 'System');
      d.deactivated_reason = reason;
    });
    // every API key is turned off, and stays off when the account comes back (each is turned on again by hand)
    const keys = core.db.run(
      "UPDATE api_keys SET disabled_at = ?, disabled_reason = 'account_deactivated' WHERE user_id = ? AND disabled_at IS NULL",
      now,
      u.id,
    ).changes as number;
    // every session ends: its sockets and streams close, its reveal grant goes (users.ts endRow)
    const sessions = revokeSessionsOf(u.id, { by: o.by ?? null, reason: 'disabled' });
    revokeGrantsOf(u.id);
    // an invitation they sent makes no account once they are out
    const invitations = withdrawAllOf(u, { by: o.by, actor, how: 'deactivated' });
    return { sessions, keys, invitations };
  });
  // sockets opened with an API key (no session to revoke) close now too
  bus.emit({ type: 'user_deactivated', user_id: u.id });
  audit({
    action: 'user.disabled',
    actor,
    target: { type: 'User', id: u.id, name: u.username },
    details: {
      operation: 'DeactivateUser',
      ...(reason ? { reason } : {}),
      count: result.sessions,
      keys: result.keys,
      was: 'true',
      to: 'false',
    },
    run_id: o.run_id,
  });
  return result;
}

/** The account may sign in again. Its API keys stay off: each is turned on by hand (EnableApiKey). */
export function reactivateUser(u: User, o: { by?: User | null; actor?: AuditInput['actor']; run_id?: string } = {}): User {
  updateStored(u.id, (d) => {
    d.enabled = true;
    delete d.deactivated_at;
    delete d.deactivated_by;
    delete d.deactivated_reason;
  });
  audit({
    action: 'user.enabled',
    actor: o.actor ?? o.by ?? undefined,
    target: { type: 'User', id: u.id, name: u.username },
    details: { operation: 'ReactivateUser', was: 'false', to: 'true' },
    run_id: o.run_id,
  });
  return getUser(u.id)!;
}

// ------------------------------------------------------------------ holdings
interface HeldRow {
  type: ResourceType;
  id: string;
  name: string;
  saved_by: string | null;
  saved_key: string | null;
  last_saved_by: string | null;
}
const heldResources = (user_id: string) =>
  core.db.all<HeldRow>(
    `SELECT type, id, name, json_extract(info, '$.saved_by') AS saved_by, json_extract(info, '$.saved_key') AS saved_key, json_extract(info, '$.last_saved_by') AS last_saved_by
       FROM resources WHERE json_extract(info, '$.saved_by') = ? ORDER BY type, name COLLATE NOCASE`,
    user_id,
  );

/**
 * What the person holds. A resource is theirs when it runs as them (`info.saved_by`, resources.ts `runnerFor`): its
 * webhooks, schedules and auto updates stop when they are disabled or gone.
 */
export function holdingsOf(u: Pick<User, 'id' | 'username'>): UserHoldings {
  const resources = heldResources(u.id).map((r) => ({ type: r.type, id: r.id, name: r.name, limited_key: !!r.saved_key }));
  const tags = core.db.all<{ id: string; name: string }>('SELECT id, name FROM tags WHERE owner = ? ORDER BY name COLLATE NOCASE', u.id);
  const service_users = core.db.all<{ id: string; username: string }>(
    `SELECT id, username FROM users WHERE json_extract(data, '$.service_user') = 1 AND json_extract(data, '$.created_by') = ? ORDER BY username COLLATE NOCASE`,
    u.id,
  );
  const now = Date.now();
  const invitations = core.db
    .all<InvitationRow>('SELECT * FROM invitations WHERE created_by = ?', u.id)
    .filter((r) => stateOf(r, now) === 'open')
    .map((r) => ({ id: r.id, username: r.username }));
  const api_keys = core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ?', u.id)!.n;
  return {
    user: { id: u.id, username: u.username },
    resources,
    tags,
    service_users,
    invitations,
    api_keys,
    total: resources.length + tags.length + service_users.length,
  };
}

export interface TransferResult {
  transferred: { type: ResourceType; id: string; name: string }[];
  /** resources the new owner may not change (no Manage there): they stay, and are listed back */
  left: { type: ResourceType; id: string; name: string }[];
  tags: number;
  service_users: number;
}

/**
 * Hand what `from` holds to `to`. A resource moves only where `to` has Manage on it (it will run as them, with their
 * permissions as they are then; as an admin's, it runs as the platform, exactly as when an admin saves it); the rest
 * are listed back, never forced. A resource a limited API key of `from` saved runs as `to` afterwards, not as a key.
 * Who saved a resource last (`last_saved_by`, which decides whether the GitHub App reads for it) moves with it only
 * when that does not make a non-admin's save look like an admin's.
 */
export function transferHoldings(from: User, to: User, by: User): TransferResult {
  if (from.id === to.id) throw new HttpError(400, { code: 'err.lifecycle.transferToSomeoneElse' });
  if (!to.enabled) throw new HttpError(400, { code: 'err.usersAdmin.usernameIsNotEnabledEnableThem', params: { username: to.username } });
  const toAdmin = !!(to.admin || to.super_admin);
  const fromAdmin = !!(from.admin || from.super_admin);
  const out: TransferResult = { transferred: [], left: [], tags: 0, service_users: 0 };
  core.db.tx(() => {
    for (const r of heldResources(from.id)) {
      const item = { type: r.type, id: r.id, name: r.name };
      if (!can(to, { type: r.type, id: r.id }, 'Manage')) {
        out.left.push(item);
        continue;
      }
      core.db.run("UPDATE resources SET info = json_set(info, '$.saved_by', ?, '$.saved_key', NULL) WHERE id = ?", to.id, r.id);
      if (r.last_saved_by === from.id && (fromAdmin || !toAdmin))
        core.db.run("UPDATE resources SET info = json_set(info, '$.last_saved_by', ?, '$.last_saved_key', NULL) WHERE id = ?", to.id, r.id);
      out.transferred.push(item);
    }
    out.tags = core.db.run('UPDATE tags SET owner = ? WHERE owner = ?', to.id, from.id).changes as number;
    for (const s of holdingsOf(from).service_users) {
      updateStored(s.id, (d) => (d.created_by = to.id));
      out.service_users++;
    }
  });
  // one event for each resource that changed hands, and one for the rest
  for (const r of out.transferred)
    audit({
      action: 'user.transferred',
      actor: by,
      target: { type: r.type, id: r.id, name: r.name },
      details: { from: from.username, to: to.username, resource: `${r.type} ${r.name}` },
    });
  if (out.tags || out.service_users || out.left.length || !out.transferred.length) {
    audit({
      action: 'user.transferred',
      actor: by,
      target: { type: 'User', id: from.id, name: from.username },
      details: {
        from: from.username,
        to: to.username,
        transferred: out.transferred.length,
        left: out.left.length,
        count: out.tags + out.service_users,
      },
    });
  }
  return out;
}

/** Everything that names a deleted account goes: its bindings, its lockout rows, what `storedData` no longer finds. */
export function forgetUser(user_id: string) {
  forgetSubject({ type: 'User', id: user_id });
  unlockAccount(user_id);
}

/**
 * For an invitation's page: make the account with a password (the policy is checked by the caller, and the password
 * hashed by it before the invitation is claimed: `await hashPassword(…)`, so the claim and the account stay one step).
 */
export const makeInvitedLocal = (password_hash: string) => (inv: Invitation) =>
  createUser({ username: inv.username, password_hash, enabled: true, email: inv.email || undefined, created_by: inv.created_by });
