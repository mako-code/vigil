/** The signed-in person's own account: what they viewed last, the colours they wear, their API keys and password. */
import type { ResourceTarget, ResourceType, UserAppearance } from '@vigil/shared';
import { RESOURCE_TYPES } from '@vigil/shared';
import { read, write } from '../api.ts';
import { core } from '../core.ts';
import { can } from '../permissions.ts';
import { audit } from '../audit.ts';
import { findResource } from '../resources.ts';
import { recordWrite } from '../updates.ts';
import {
  checkNewPassword,
  createApiKey,
  HttpError,
  listApiKeys,
  updateStored,
  hashPassword,
  verifyPassword,
  getUserRow,
  revokeAllSessions,
  sessionIdOf,
} from '../users.ts';
import { hasReauthSecret, requireRecentSignIn } from '../auth-extra.ts';
import { requirePasswordSignIn } from '../sign-in.ts';
import { keyExpiry, keyName, keyNetworks, newKeyScope, newRevealPaths } from './key-params.ts';
import type { KeyParams } from './key-params.ts';
import { keyLimitWords } from '../key-scope.ts';
import { passwordChosen } from '../bootstrap.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };

/**
 * A person's colours as SetUserAppearance keeps them (UserAppearance): the colour pair's id and a time, nothing else,
 * so nothing but an id ever reaches another browser's page.
 */
const SCHEME_ID = /^[a-z][a-z-]{0,23}$/;
function cleanAppearance(v: unknown): UserAppearance {
  const bad = (why: string): never => {
    throw new HttpError(400, { code: 'err.misc.appearanceShape', params: { why } });
  };
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad('an object');
  const a = v as Record<string, unknown>;
  if (typeof a.scheme !== 'string' || !SCHEME_ID.test(a.scheme)) bad('scheme is an id like "current"');
  if (typeof a.at !== 'number' || !Number.isFinite(a.at) || a.at < 0) bad('at is a time in milliseconds');
  return { scheme: a.scheme as string, at: Math.floor(a.at as number) };
}

export function registerAccount() {
  write('NoteRecentlyViewed', (p: { target: { type: ResourceType; id: string } }, ctx) => {
    if (!p.target?.id || typeof p.target.id !== 'string' || !RESOURCE_TYPES.includes(p.target.type))
      throw new HttpError(400, { code: 'err.misc.nameTheResourceTargetTypeId' });
    // only a resource that exists and the caller can read; the list keeps its id
    const r = findResource(p.target.type, p.target.id);
    if (!r || !can(ctx.user, { type: r.type, id: r.id }, 'View'))
      throw new HttpError(404, { code: 'err.noTypeId', params: { type: p.target.type, id: p.target.id.slice(0, 80) } });
    const ts = Date.now();
    // [id, when], newest first, ten per type
    updateStored(ctx.user.id, (d) => {
      const list = (d.recents[r.type] ?? []).filter((x) => x[0] !== r.id);
      d.recents[r.type] = [[r.id, ts] as [string, number], ...list].slice(0, 10);
    });
    return { ok: true, ts };
  });
  // the colours this person wears (Your account › Appearance), kept so they follow the person to any browser: their
  // own account only (no user is named: the caller's), checked to its shape, a few kilobytes at most; null forgets it
  write('SetUserAppearance', (p: { appearance: unknown }, ctx) => {
    if (ctx.user.service_user) throw new HttpError(400, { code: 'err.misc.serviceUsersWearNoColours' });
    const appearance = p.appearance === null ? undefined : cleanAppearance(p.appearance);
    updateStored(ctx.user.id, (d) => {
      if (appearance) d.appearance = appearance;
      else delete d.appearance;
    });
    return { ok: true, appearance: appearance ?? null };
  });

  // ---------------------------------------------------------------- your own account
  read('ListApiKeys', (_p, ctx) => listApiKeys(ctx.user.id));
  write(
    'CreateApiKey',
    (p: KeyParams, ctx) => {
      const scope = newKeyScope(p, ctx.user);
      const reveal_paths = newRevealPaths(p, ctx.user);
      const allowed_cidrs = keyNetworks(p.allowed_cidrs);
      const k = createApiKey(ctx.user.id, keyName(p.name), keyExpiry(p.expires), { ...scope, reveal_paths }, allowed_cidrs);
      recordWrite(
        'CreateApiKey',
        SYS,
        ctx.user,
        `Created API key ${p.name || 'API key'} (${keyLimitWords({ key: k.key, name: p.name, access: scope.access, where: scope.where, person_admin: false })}${reveal_paths.length ? `; it may read secrets as typed in ${reveal_paths.join(', ')}` : ''})`,
        {},
        {
          target: { type: 'ApiKey', id: k.key, name: p.name || 'API key' },
          details: {
            key_name: p.name || 'API key',
            access: scope.access,
            expires: keyExpiry(p.expires),
            ...(reveal_paths.length ? { scope: reveal_paths.join(', ') } : {}),
          },
        },
      );
      return { ...k, access: scope.access, where: scope.where, reveal_paths, allowed_cidrs };
    },
    {
      summary:
        'Make an API key for yourself. access: View | Operate | Manage (default Manage); resources: [{ type, id }] and tags: [name or id] limit where it reaches (none: everywhere); expires: ms since epoch (0 never; the security policy may require one, and caps it); allowed_cidrs: the networks requests with it may come from (left out: the default the policy sets; empty: anywhere). Its scope is never widened afterwards.',
      params: { name: 'string', access: "'View' | 'Operate' | 'Manage'", resources: '{ type, id }[]', tags: 'string[]', expires: 'number' },
    },
  );
  write('DeleteApiKey', (p: { key: string }, ctx) => {
    const r = core.db.get<{ user_id: string; name: string }>('SELECT user_id, name FROM api_keys WHERE key = ?', p.key);
    if (!r) throw new HttpError(404, { code: 'err.usersAdmin.noSuchKey' });
    if (r.user_id !== ctx.user.id && !ctx.user.admin) throw new HttpError(403, { code: 'err.misc.notYourKey' });
    core.db.run('DELETE FROM api_keys WHERE key = ?', p.key);
    audit({
      action: 'api_key.deleted',
      actor: ctx.user,
      target: { type: 'ApiKey', id: p.key, name: r.name },
      details: { operation: 'DeleteApiKey', key_name: r.name },
    });
    return { ok: true };
  });
  write('UpdateUserPassword', async (p: { current?: string; password: string }, ctx) => {
    requirePasswordSignIn();
    const row = getUserRow(ctx.user.id);
    if (core.config.locked_logins.includes(ctx.user.username))
      throw new HttpError(403, { code: 'err.authRoutes.thisAccountSCredentialsAreLocked' });
    const me = { type: 'User', id: ctx.user.id, name: ctx.user.username };
    // a first password for an account with no password and no code is a new way in: only just after a
    // sign-in, never by a session alone, and never by an API key (which is no session)
    if (!row?.password_hash && !hasReauthSecret(ctx.user)) {
      try {
        requireRecentSignIn(ctx.user, ctx.credential?.startsWith('key:') ? undefined : sessionIdOf(ctx.credential));
      } catch (e) {
        audit({ action: 'auth.password.changed', outcome: 'denied', actor: ctx.user, target: me, reason: e });
        throw e;
      }
    }
    if (row?.password_hash && !(await verifyPassword(p.current ?? '', row.password_hash))) {
      const e = new HttpError(403, { code: 'err.authRoutes.theCurrentPasswordIsNotRight' });
      audit({ action: 'auth.password.changed', outcome: 'failure', actor: ctx.user, target: me, reason: e });
      throw e;
    }
    checkNewPassword(p.password, { username: ctx.user.username });
    core.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', await hashPassword(p.password), Date.now(), ctx.user.id);
    updateStored(ctx.user.id, (d) => (d.linked_logins.Local = { id: ctx.user.username, linked_at: Date.now() }));
    passwordChosen(ctx.user.id);
    audit({ action: 'auth.password.changed', actor: ctx.user, target: me });
    // every session ends (the browser changes passwords through /auth/password, which keeps its own)
    revokeAllSessions(ctx.user.id, { by: ctx.user });
    return { ok: true };
  });

  read('GetVersion', () => ({ version: core.config.version }));
}
