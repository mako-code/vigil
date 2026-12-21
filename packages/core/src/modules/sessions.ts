/**
 * Sessions, as their owner and an admin see them (users.ts holds the rows).
 *
 *   ListMySessions                       this person's live sessions; `current` marks the one asking
 *   RevokeMySession {id}                 end one of them (the current one too: that signs this browser out)
 *   RevokeMyOtherSessions                end all but the one asking
 *   SignOutEverywhere                    end them all, this one too
 *   ListUserSessions {user}              an admin's view of someone's sessions
 *   RevokeUserSessions {user, id?}       an admin ends one, or all; only a super admin ends an admin's or a super admin's
 *
 * A session that ends closes its sockets at once (ws.ts) and takes its reveal grant with it (secrets-lock.ts). Each
 * call is recorded in Activity and a `session.revoked` event in the audit log.
 */
import type { ResourceTarget } from '@vigil/shared';
import { read, write } from '../api.ts';
import { refuseLimitedKey } from '../key-scope.ts';
import { requireAdmin } from '../permissions.ts';
import { recordWrite } from '../updates.ts';
import { HttpError, listSessions, revokeSession, revokeSessionsOf, sessionIdOf } from '../users.ts';
import { findUser } from './users-admin.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const n = (count: number) => `${count} session${count === 1 ? '' : 's'}`;

export function registerSessions() {
  read('ListMySessions', (_p, ctx) => {
    refuseLimitedKey(ctx.user, "it does not read its person's sessions");
    return listSessions(ctx.user.id, sessionIdOf(ctx.credential));
  });
  write('RevokeMySession', (p: { id: string }, ctx) => {
    if (!revokeSession(ctx.user.id, String(p.id ?? ''), { by: ctx.user, reason: 'revoked' }))
      throw new HttpError(404, { code: 'err.sessions.noSuchSession' });
    recordWrite('RevokeMySession', SYS, ctx.user, `${ctx.user.username} signed one of their sessions out`);
    return { ok: true };
  });
  write('RevokeMyOtherSessions', (_p, ctx) => {
    const count = revokeSessionsOf(ctx.user.id, { by: ctx.user, reason: 'revoked', except: sessionIdOf(ctx.credential) });
    recordWrite('RevokeMyOtherSessions', SYS, ctx.user, `${ctx.user.username} signed out everywhere else (${n(count)})`);
    return { ok: true, revoked: count };
  });
  write('SignOutEverywhere', (_p, ctx) => {
    const count = revokeSessionsOf(ctx.user.id, { by: ctx.user, reason: 'revoked' });
    recordWrite('SignOutEverywhere', SYS, ctx.user, `${ctx.user.username} signed out everywhere (${n(count)})`);
    return { ok: true, revoked: count };
  });

  read('ListUserSessions', (p: { user: string }, ctx) => {
    requireAdmin(ctx.user);
    return listSessions(findUser(p.user).id);
  });
  write('RevokeUserSessions', (p: { user: string; id?: string }, ctx) => {
    requireAdmin(ctx.user);
    const u = findUser(p.user);
    // as every other change to an admin: a super admin's alone (an admin ends their own with the calls above)
    if ((u.admin || u.super_admin) && !ctx.user.super_admin && u.id !== ctx.user.id)
      throw new HttpError(403, {
        code: u.super_admin ? 'err.sessions.onlyASuperAdminEndsASuperAdmins' : 'err.sessions.onlyASuperAdminEndsAnAdmins',
      });
    let count: number;
    if (p.id) {
      if (!revokeSession(u.id, String(p.id), { by: ctx.user, reason: 'revoked_by_admin' }))
        throw new HttpError(404, { code: 'err.sessions.noSuchSession' });
      count = 1;
    } else count = revokeSessionsOf(u.id, { by: ctx.user, reason: 'revoked_by_admin' });
    recordWrite('RevokeUserSessions', SYS, ctx.user, `Signed ${u.username} out (${n(count)})`);
    return { ok: true, revoked: count };
  });
}
