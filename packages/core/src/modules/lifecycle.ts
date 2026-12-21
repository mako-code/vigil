/**
 * An account's life, as calls (lifecycle.ts holds what they do), for admins:
 *
 *   CreateInvitation {username, email?, groups?, admin?, expires_hours?}   a single-use link, shown once
 *   ListInvitations / RevokeInvitation {id}
 *   ListUserHoldings {user}                 what would be left without an owner
 *   TransferUserHoldings {from, to}         hand it to someone who may hold it; what they may not is listed back
 *   GetSuperAdminHandover                   what handing the role on asks of the super admin's account
 *   TransferSuperAdmin {to, password?, code?, assertion?}   the super admin hands the role on, proven with all they have
 *
 * DeactivateUser, ReactivateUser and DeleteUser are with the other user calls (users-admin.ts).
 */
import { trimTrailing } from '@vigil/shared/trim';
import type { ResourceTarget } from '@vigil/shared';
import { read, write } from '../api.ts';
import { audit } from '../audit.ts';
import { confirmItIsYou, strongProofAsks } from '../auth-extra.ts';
import { core } from '../core.ts';
import { refuseLimitedKey } from '../key-scope.ts';
import { createInvitation, holdingsOf, listInvitations, revokeInvitation, transferHoldings } from '../lifecycle.ts';
import { requireAdmin } from '../permissions.ts';
import { recordWrite } from '../updates.ts';
import { getUser, HttpError, twoStepStatusOf, updateStored } from '../users.ts';
import { revokeGrantsOf } from '../secrets-lock.ts';
import { raiseAlert } from './alerts.ts';
import { findUser, present } from './users-admin.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };

export function registerLifecycle() {
  // ---------------------------------------------------------------- invitations
  write(
    'CreateInvitation',
    (p: { username: string; email?: string; groups?: string[]; admin?: boolean; expires_hours?: number }, ctx) => {
      requireAdmin(ctx.user);
      refuseLimitedKey(ctx.user, 'it invites nobody');
      const { invitation, token } = createInvitation(p, ctx.user);
      recordWrite(
        'CreateInvitation',
        SYS,
        ctx.user,
        `Invited ${invitation.username}${invitation.admin ? ' as an admin' : ''}: the link works once, until ${new Date(invitation.expires_at).toISOString()}`,
      );
      // the link is shown this once: Core keeps only the token's hash
      return { invitation, token, link: `${trimTrailing(core.config.public_url, '/')}/invite/${token}` };
    },
    {
      summary:
        "Invite someone: a single-use link that makes their account (enabled, in the groups named), whether sign-ups are open or not. The link is returned once and never again; send it to them yourself. expires_hours: 1 to 168 (72 unless given). admin: a super admin's to give.",
      params: { username: 'string', email: 'string?', groups: 'string[]? (ids or names)', admin: 'boolean?', expires_hours: 'number?' },
    },
  );
  read(
    'ListInvitations',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      return listInvitations();
    },
    { summary: 'Invitations: open ones, and those accepted, revoked or run out in the last 30 days (admins). Never a link.' },
  );
  write(
    'RevokeInvitation',
    (p: { id: string }, ctx) => {
      requireAdmin(ctx.user);
      if (!revokeInvitation(p.id, ctx.user)) throw new HttpError(404, { code: 'err.lifecycle.noOpenInvitation' });
      recordWrite('RevokeInvitation', SYS, ctx.user, 'Revoked an invitation: its link no longer works');
      return { ok: true };
    },
    { summary: 'Withdraw an open invitation: its link stops working at once.', params: { id: 'string' } },
  );

  // ---------------------------------------------------------------- holdings
  read(
    'ListUserHoldings',
    (p: { user: string }, ctx) => {
      requireAdmin(ctx.user);
      return holdingsOf(findUser(p.user));
    },
    {
      summary:
        'What an account holds: the resources that run as it (their webhooks and schedules stop when it is gone), the tags it owns, the service users it made, the invitations it sent (admins).',
      params: { user: 'string' },
    },
  );
  write(
    'TransferUserHoldings',
    (p: { from: string; to: string }, ctx) => {
      requireAdmin(ctx.user);
      refuseLimitedKey(ctx.user, 'it hands nothing over');
      const from = findUser(p.from);
      const to = findUser(p.to);
      // as every other change to an admin: what an admin holds is a super admin's to hand on
      if ((from.admin || from.super_admin) && !ctx.user.super_admin && from.id !== ctx.user.id)
        throw new HttpError(403, { code: 'err.usersAdmin.onlyASuperAdminCanChange' });
      const r = transferHoldings(from, to, ctx.user);
      recordWrite(
        'TransferUserHoldings',
        SYS,
        ctx.user,
        `Handed what ${from.username} held to ${to.username}: ${r.transferred.length} ${r.transferred.length === 1 ? 'resource' : 'resources'}, ${r.tags} ${r.tags === 1 ? 'tag' : 'tags'}, ${r.service_users} service ${r.service_users === 1 ? 'user' : 'users'}${r.left.length ? `; ${r.left.length} stayed (${to.username} has no Manage there): ${r.left.map((x) => `${x.type} ${x.name}`).join(', ')}` : ''}`,
      );
      return r;
    },
    {
      summary:
        'Hand what one account holds to another. A resource moves only where the new owner has Manage (it then runs as them); the rest are returned in `left`, never forced.',
      params: { from: 'string', to: 'string' },
    },
  );

  // ---------------------------------------------------------------- the super admin hands the role on
  read(
    'GetSuperAdminHandover',
    (_p, ctx) => {
      if (!ctx.user.super_admin) throw new HttpError(403, { code: 'err.lifecycle.onlyTheSuperAdminHandsItOn' });
      // everything the account has (auth-extra.ts `strongProof`): the dialog shows these fields and no others
      return { asks: strongProofAsks(getUser(ctx.user.id)!) };
    },
    {
      summary:
        'What handing the super admin role on asks of your account (`asks`): `password`, a `code` from your authenticator or a touch of a `key` as the second step, or (`recent`) a sign-in of the last 10 minutes for an account with none of them. The super admin only.',
    },
  );
  write(
    'TransferSuperAdmin',
    async (p: { to: string; password?: string; code?: string; assertion?: object }, ctx) => {
      if (!ctx.user.super_admin) throw new HttpError(403, { code: 'err.lifecycle.onlyTheSuperAdminHandsItOn' });
      // the session or a whole key is not enough: who they are, proven again now
      if (ctx.user.key_scope) throw new HttpError(403, { code: 'err.lifecycle.handItOnSignedIn' });
      const to = findUser(p.to);
      if (to.id === ctx.user.id) throw new HttpError(400, { code: 'err.lifecycle.transferToSomeoneElse' });
      if (!to.enabled || to.service_user || !to.admin)
        throw new HttpError(400, { code: 'err.lifecycle.theNextSuperAdminIsAnAdmin', params: { username: to.username } });
      // (the one answer about an account's two-step sign-in: what they have must count for the security policy)
      if (!twoStepStatusOf(to).ok)
        throw new HttpError(400, { code: 'err.lifecycle.theNextSuperAdminHasTwoStep', params: { username: to.username } });
      // proven with everything the account has (auth-extra.ts `strongProof`): the password and a second step together
      // where it has both, never a recovery code
      await confirmItIsYou(p, ctx, { strong: true });
      core.db.tx(() => {
        updateStored(to.id, (d) => {
          d.super_admin = true;
          d.admin = true;
        });
        updateStored(ctx.user.id, (d) => {
          d.super_admin = false;
          d.admin = true;
        });
      });
      // a reveal grant given to the super admin does not stay with someone who no longer is one
      revokeGrantsOf(ctx.user.id);
      const update = recordWrite(
        'TransferSuperAdmin',
        SYS,
        ctx.user,
        `${ctx.user.username} handed the super admin role to ${to.username} and stays an admin`,
      );
      audit({
        action: 'user.super_admin_transferred',
        actor: ctx.user,
        target: { type: 'User', id: to.id, name: to.username },
        details: { operation: 'TransferSuperAdmin', from: ctx.user.username, to: to.username },
        run_id: update.id,
      });
      raiseAlert(SYS, 'SuperAdminTransferred', 'Warning', { from: ctx.user.username, to: to.username, ip: ctx.ip ?? '' });
      return { ok: true, super_admin: present(getUser(to.id)!) };
    },
    {
      summary:
        'The super admin hands the role to another admin and stays an admin. Proven with everything the account has (`GetSuperAdminHandover` says what): its `password`, and with a second step also a `code` from its authenticator or a touch of its passkey or security key (`assertion`, the answer to `/auth/proof/options` with `strong: true`). One of the two alone is refused, and so is a recovery code. An account with no password and no second step: a sign-in of the last 10 minutes. The next super admin must be an enabled admin with two-step sign-in. Raises an alert.',
      params: { to: 'string', password: 'string?', code: 'string?', assertion: 'object?' },
    },
  );
}
