/**
 * Signing in and out. Local accounts (username and password, the first becomes the super admin); a second
 * factor when the account has one (auth-extra.ts adds TOTP and passkeys); sign-in providers (sso-routes.ts). With
 * password sign-in turned off (Settings › Sign-in) every way in here but a provider is refused.
 */
import { coreLanguage } from './modules/language.ts';
import { Hono, type Context } from 'hono';
import { core } from './core.ts';
import {
  clearSession,
  issueSession,
  authenticate,
  clientIp,
  reissueSession,
  sameOrigin,
  sessionBefore,
  sessionIdOfRequest,
  SESSION_COOKIE,
} from './server.ts';
import { getCookie } from 'hono/cookie';
import {
  checkNewPassword,
  createUserWithPassword,
  getUser,
  getUserByName,
  getUserRow,
  hashPassword,
  HttpError,
  presentRecents,
  revokeAllSessions,
  revokeToken,
  rowToUser,
  sessionIdOf,
  signToken,
  twoStepStatusOf,
  updateStored,
  userCount,
  verifyPassword,
  verifyToken,
  storedData,
} from './users.ts';
import { failed, passed, signInTries, throttle, type LockScope } from './lockout.ts';
import { securityPolicy } from './policy.ts';
import { capabilitiesOf } from './roles.ts';
import { acceptInvitation, makeInvitedLocal, openInvitation } from './lifecycle.ts';
import { raiseAlert } from './modules/alerts.ts';
import { audit, typedUsername } from './audit.ts';
import type { EnrollingUser, SessionUser, SignInInfo, User } from '@vigil/shared';
import { extraAuthRoutes, hasReauthSecret, holdUntilSecondFactor, requireRecentSignIn, secondFactorRequired } from './auth-extra.ts';
import { ssoRoutes } from './sso-routes.ts';
import { passwordSignIn, publicProviders, requirePasswordSignIn } from './sign-in.ts';
import {
  applyDirectoryGroups,
  DirectoryRefused,
  DirectoryUnreachable,
  isLdapUser,
  ldapOn,
  ldapSignIn,
  oneDirectorySignIn,
} from './ldap.ts';
import { can, canCreate, isAdmin } from './permissions.ts';
import { RESOURCE_TYPES } from '@vigil/shared';
import { unseenActivity } from './updates.ts';
import { initialAdmin, passwordChosen } from './bootstrap.ts';
import { reservedByBlueprint } from './blueprint-usernames.ts';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { refuseLimitedKey } from './key-scope.ts';
import { log } from './log.ts';

/** An invitation link guessed wrong from one address this often waits as wrong passwords do. */
const INVITE_TRIES = 10;

/**
 * The audit log's record of a sign-in that did not happen. The name typed is kept only when an account has it
 * (`typedUsername`); a refusal while the name or the address waits (429) is written at most once a minute for each, so
 * a flood of tries is not a flood of events.
 */
const saidLocked = new Map<string, number>();
function auditFailedSignIn(o: { username: unknown; found?: User; method: string; error: unknown; key: string }) {
  const status = (o.error as { status?: number })?.status;
  if (status === 429) {
    const last = saidLocked.get(o.key) ?? 0;
    if (Date.now() - last < 60_000) return;
    saidLocked.set(o.key, Date.now());
    if (saidLocked.size > 5000) saidLocked.clear();
  }
  audit({
    action: 'auth.sign_in.failed',
    outcome: status === 401 || status === 503 ? 'failure' : 'denied',
    actor: null,
    target: o.found ? { type: 'User', id: o.found.id, name: o.found.username } : undefined,
    reason: o.error,
    details: { method: o.method, ...typedUsername(o.username, !!o.found) },
  });
}
/**
 * An address at an account, an account, an address or an account's second factor now waits after too many wrong
 * tries: the audit log says so, and (for an account that exists, when the policy tells admins) an AccountLocked alert.
 */
export function noteLocked(o: {
  username?: unknown;
  found?: Pick<User, 'id' | 'username'>;
  scope: LockScope | 'second_factor';
  seconds: number;
  ip?: string;
}) {
  if (!o.seconds) return;
  audit({
    action: 'auth.locked',
    outcome: 'denied',
    actor: null,
    target: o.found ? { type: 'User', id: o.found.id, name: o.found.username } : undefined,
    details: { scope: o.scope, seconds: o.seconds, ...typedUsername(o.username, !!o.found) },
  });
  if (o.found && o.scope !== 'address' && securityPolicy().lockout.notify_admins) {
    raiseAlert(
      { type: 'System', id: '' },
      'AccountLocked',
      'Warning',
      { user: o.found.username, user_id: o.found.id, scope: o.scope, minutes: Math.max(1, Math.round(o.seconds / 60)), ip: o.ip ?? '' },
      { key: o.found.id },
    );
  }
}
/**
 * The same limiter for other secrets sent by a caller (the metrics token, the secrets password): `key`
 * names the address and what was tried; the policy's count of failures slows it down as wrong passwords do (429).
 */
export const secretAttempts = { throttle: (key: string) => throttle(key), failed: (key: string) => failed(key), passed };

/** Whether the sign-up form makes accounts: the first one always; after that only while the policy says so. */
function signUpOpen(): boolean {
  if (userCount() === 0) return true;
  // the form makes password accounts: with password sign-in off it makes none
  return passwordSignIn() && !core.config.disable_user_registration && securityPolicy().accounts.sign_up === 'approval';
}

export function authRoutes() {
  const r = new Hono();

  r.get('/info', (c) => {
    const first = userCount() === 0;
    return c.json({
      title: core.config.title,
      logo_url: core.config.logo_url,
      version: core.config.version,
      first_run: first,
      // a fresh install's admin, made by Core: the sign-in page says where its password is
      ...(() => {
        const a = initialAdmin();
        return a && existsSync(a.file) ? { initial_admin: a } : {};
      })(),
      // signing in with a username and a password (Settings › Sign-in can turn it off: providers only then)
      local: passwordSignIn(),
      // the sign-up form: the first account, and after that only while the security policy opens it (off unless set)
      registration: signUpOpen(),
      password_min_length: securityPolicy().password.min_length,
      password_max_length: securityPolicy().password.max_length,
      // the session cookie is https-only (VIGIL_PUBLIC_URL is https): the sign-in page warns when it is opened over http
      secure_cookie: core.config.public_url.startsWith('https://'),
      default_language: coreLanguage(),
      ldap: ldapOn(),
      // the sign-in providers that are on: a name and an icon each (never how they are set up)
      providers: publicProviders(),
    } satisfies SignInInfo);
  });

  r.use('*', async (c, next) => {
    if (c.req.method === 'POST' && !sameOrigin(c.req.header('origin'), c.req.header('host'), c.req.header('x-forwarded-host')))
      return c.json({ error: 'Cross-site request refused' }, 403);
    await next();
  });

  r.post('/signup', async (c) => {
    const { username, password } = (await c.req.json().catch(() => ({}))) as { username?: string; password?: string };
    if (!signUpOpen()) throw new HttpError(403, { code: 'err.authRoutes.signUpsAreClosedAskAn' });
    if (!username || !password) throw new HttpError(400, { code: 'err.authRoutes.aUsernameAndAPasswordAre' });
    checkNewPassword(password, { username });
    // a name a blueprint gives access to is an admin's to give (blueprint-usernames.ts); to a stranger it is taken
    if (reservedByBlueprint(username)) throw new HttpError(409, { code: 'err.users.usernameIsTaken', params: { username } });
    const user = await createUserWithPassword({ username, password });
    audit({
      action: 'user.created',
      actor: user,
      target: { type: 'User', id: user.id, name: user.username },
      details: { method: 'password', reason: 'sign_up' },
    });
    if (!user.enabled) return c.json({ user, pending: true, message: 'Your account waits for an admin to enable it.' });
    issueSession(c, user, { method: 'password', sign_in: true });
    return c.json({ user });
  });

  r.post('/login', async (c) => {
    const { username, password } = (await c.req.json().catch(() => ({}))) as { username?: string; password?: string };
    const ip = clientIp(c);
    const found = typeof username === 'string' && username ? getUserByName(username) : undefined;
    // wrong passwords are counted in the database (lockout.ts): for this address at this account, for the account from
    // anywhere, and for the address whatever it names. A name no account has is counted as a real one is, so the
    // answer does not say which names exist
    const tries = signInTries(username, found?.id, ip);
    let method = 'password';
    /** a wrong try: counted, and said for whatever now waits */
    const wrong = () => {
      for (const [scope, seconds] of Object.entries(tries.wrong()) as [LockScope, number][])
        noteLocked({ username, found, scope, seconds, ip });
    };
    try {
      tries.throttleAddress();
      // password sign-in turned off: refused for everyone, a directory account too, before any password is looked at
      requirePasswordSignIn();
      // directory sign-in (ldap.ts) when it is on and the name is not a Vigil account of its own (a local
      // account, an admin's above all, always signs in here, so a broken directory never locks the admins out)
      if (ldapOn() && typeof username === 'string' && username && (!found || isLdapUser(found))) {
        method = 'ldap';
        tries.throttle();
        // an empty password never reaches the directory (an empty bind is an anonymous one, RFC 4513 §5.1.2)
        if (typeof password !== 'string' || !password) {
          wrong();
          throw new HttpError(401, { code: 'err.authRoutes.thatUsernameAndPasswordDoNot' });
        }
        let got: Awaited<ReturnType<typeof ldapSignIn>>;
        try {
          got = await oneDirectorySignIn(() => ldapSignIn(username, password));
        } catch (e) {
          if (e instanceof DirectoryUnreachable) {
            log.error('directory sign-in: the directory cannot be reached', e.message);
            throw new HttpError(503, { code: 'err.authRoutes.theDirectoryCannotBeReachedSo' });
          }
          if (e instanceof DirectoryRefused) {
            wrong();
            throw new HttpError(e.status, e.message);
          }
          throw e;
        }
        tries.right();
        const user = got.user;
        if (!user.enabled) throw new HttpError(403, { code: 'err.authRoutes.yourAccountWaitsForAnAdmin' });
        const apply = () => applyDirectoryGroups(getUser(user.id)!, got.groups);
        const second = secondFactorRequired(user.id);
        if (second.length) {
          const ticket = signToken({ sub: user.id, kind: 'mfa', m: 'ldap', jti: randomBytes(12).toString('base64url') }, 300);
          holdUntilSecondFactor(ticket, user.id, apply);
          return c.json({ second_factor: second, ticket });
        }
        apply();
        issueSession(c, getUser(user.id)!, { method: 'ldap', sign_in: true });
        return c.json({ user: getUser(user.id) });
      }
      tries.throttle();
      const row = found ? getUserRow(found.id) : undefined;
      // the password is checked whoever was named (against nothing, at the same cost, for a name with no
      // account), so the time the answer takes does not say which usernames exist
      const right = await verifyPassword(typeof password === 'string' ? password : '', row?.password_hash ?? null);
      // the check ran off Core's thread, so tries sent together all passed the wait above: it is asked again, and a
      // try that finds the account or the address waiting by now is refused whatever it holds (the policy's count stays
      // the number of guesses, as it was when one check ran at a time)
      tries.throttleAddress();
      tries.throttle();
      if (!row || !password || !right) {
        wrong();
        throw new HttpError(401, { code: 'err.authRoutes.thatUsernameAndPasswordDoNot' });
      }
      tries.right();
      const user = rowToUser(row);
      if (!user.enabled) throw new HttpError(403, { code: 'err.authRoutes.thisAccountIsNotEnabledYet' });
      // a password Core made (the first admin's) gives no session: a new one is chosen first
      if (storedData(user.id).must_change_password) {
        return c.json({
          change_password: true,
          ticket: signToken({ sub: user.id, kind: 'pwchange', jti: randomBytes(12).toString('base64url') }, 900),
        });
      }
      const second = secondFactorRequired(user.id);
      if (second.length) {
        // a short-lived ticket the second step trades for a session
        return c.json({
          second_factor: second,
          ticket: signToken({ sub: user.id, kind: 'mfa', m: 'password', jti: randomBytes(12).toString('base64url') }, 300),
        });
      }
      issueSession(c, user, { method: 'password', sign_in: true });
      return c.json({ user });
    } catch (e) {
      // every way a sign-in ends without a session is in the audit log; the answer stays the same
      auditFailedSignIn({ username, found, method, error: e, key: tries.key });
      throw e;
    }
  });

  // the first sign-in with a password Core made: the new one, then a session (the ticket proves the old one)
  r.post('/initial-password', async (c) => {
    const { ticket, password } = (await c.req.json().catch(() => ({}))) as { ticket?: string; password?: string };
    requirePasswordSignIn();
    const t = ticket ? verifyToken<{ sub: string; kind?: string }>(ticket) : null;
    if (!t || t.kind !== 'pwchange') throw new HttpError(401, { code: 'err.authRoutes.thatSignInTookTooLong' });
    const row = getUserRow(t.sub);
    if (!row || !storedData(t.sub).must_change_password) throw new HttpError(400, { code: 'err.authRoutes.thisAccountHasItsOwnPassword' });
    checkNewPassword(password, { username: row.username });
    if (await verifyPassword(password, row.password_hash)) throw new HttpError(400, { code: 'err.authRoutes.chooseAPasswordOtherThanThe' });
    const hash = await hashPassword(password);
    // the hash took a moment: the account must still be waiting for its first password (two requests with one ticket)
    if (!storedData(t.sub).must_change_password) throw new HttpError(400, { code: 'err.authRoutes.thisAccountHasItsOwnPassword' });
    core.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, Date.now(), t.sub);
    updateStored(t.sub, (d) => (d.linked_logins.Local = { id: row.username, linked_at: Date.now() }));
    passwordChosen(t.sub);
    const user = getUser(t.sub)!;
    revokeAllSessions(t.sub, { by: user });
    audit({
      action: 'auth.password.changed',
      actor: user,
      target: { type: 'User', id: user.id, name: user.username },
      details: { reason: 'initial_password' },
    });
    if (!user.enabled) throw new HttpError(403, { code: 'err.authRoutes.thisAccountIsNotEnabledAsk' });
    const second = secondFactorRequired(user.id);
    if (second.length)
      return c.json({
        second_factor: second,
        ticket: signToken({ sub: user.id, kind: 'mfa', m: 'password', jti: randomBytes(12).toString('base64url') }, 300),
      });
    issueSession(c, user, { method: 'password', sign_in: true });
    return c.json({ user });
  });

  r.post('/logout', (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    const user = revokeToken(token);
    if (user)
      audit({
        action: 'auth.sign_out',
        actor: user,
        credential: sessionIdOf(token),
        target: { type: 'User', id: user.id, name: user.username },
      });
    clearSession(c);
    return c.json({ ok: true });
  });

  r.get('/me', (c) => {
    // a session that may only enrol a second factor learns who it is, and that this is all it may do (`restricted`)
    const user = authenticate(c, { restricted: true });
    // nobody signed in is an answer, not an error (the sign-in page asks before it shows)
    if (!user) return c.json({ user: null });
    const d = storedData(user.id);
    // where the person stands with the policy's two-step requirement: the page asks them to enrol before the deadline
    // (the one status: users.ts `twoStepStatusOf`)
    const ts = twoStepStatusOf(user);
    const two_step = ts.required ? { ...ts, enrolled: ts.ok } : undefined;
    if (user.restricted)
      return c.json({
        user: {
          id: user.id,
          username: user.username,
          enabled: true,
          restricted: user.restricted,
          language: user.language,
          appearance: user.appearance,
          totp_enabled: user.totp_enabled,
          passkeys: user.passkeys,
          linked_logins: user.linked_logins,
          has_password: !!getUserRow(user.id)?.password_hash,
          two_step,
        } satisfies EnrollingUser,
      });
    // what this person may add, by Core's own rule (the UI offers only these)
    const may_create = RESOURCE_TYPES.filter((t) => canCreate(user, t));
    // The deploy shortcut needs an eligible destination on the first frame. Use the same grants as the
    // server and swarm pickers, without contacting any agents or sending the fleet in the account response.
    const may_deploy_app =
      may_create.includes('App') &&
      (isAdmin(user) ||
        core.db
          .all<{ type: 'Server' | 'Swarm'; id: string }>("SELECT type, id FROM resources WHERE type IN ('Server', 'Swarm')")
          .some((target) => can(user, target, 'View', 'Attach')));
    // the updates badge: what happened since this person last opened the log (theirs not counted; 100 means 99+)
    const last_activity_view = d.last_activity_view ?? 0;
    const activity = unseenActivity(user, last_activity_view);
    return c.json({
      user: {
        ...user,
        ...presentRecents(user),
        capabilities: capabilitiesOf(user),
        email: d.email,
        avatar: d.avatar,
        has_password: !!getUserRow(user.id)?.password_hash,
        password_sign_in: passwordSignIn(),
        may_create,
        may_deploy_app,
        last_activity_view,
        unseen_activity: activity.count,
        unseen_activity_as_of: activity.as_of,
        ...(two_step ? { two_step } : {}),
      } satisfies SessionUser,
    });
  });

  // a password change ends every other session and keeps this one (a fresh cookie)
  r.post('/password', async (c) => {
    const user = authenticate(c);
    if (!user) throw new HttpError(401, { code: 'err.authRoutes.signInFirst' });
    refuseLimitedKey(user, 'it cannot change a password');
    // nobody signs in with a password while it is off: none is set or changed either
    requirePasswordSignIn();
    const { current, password } = (await c.req.json().catch(() => ({}))) as { current?: string; password?: string };
    if (core.config.locked_logins.includes(user.username))
      throw new HttpError(403, { code: 'err.authRoutes.thisAccountSCredentialsAreLocked' });
    if (isLdapUser(user)) throw new HttpError(400, { code: 'err.authRoutes.yourPasswordIsYourDirectoryAccount' });
    const row = getUserRow(user.id);
    const key = `pw:${user.id}`;
    throttle(key);
    const me = { type: 'User', id: user.id, name: user.username };
    // an account with no password and no code has nothing to give as `current`. Its first password is a
    // new way in, so it is set only just after a sign-in (auth-extra.ts `requireRecentSignIn`), never by a session alone
    if (!row?.password_hash && !hasReauthSecret(user)) {
      try {
        requireRecentSignIn(user, sessionIdOfRequest(c));
      } catch (e) {
        audit({ action: 'auth.password.changed', outcome: 'denied', actor: user, target: me, reason: e });
        throw e;
      }
    }
    const wrong = !!row?.password_hash && !(await verifyPassword(current ?? '', row.password_hash));
    // asked again after the check (it ran off Core's thread): tries sent together are not each a guess
    throttle(key);
    if (wrong) {
      failed(key);
      const e = new HttpError(403, { code: 'err.authRoutes.theCurrentPasswordIsNotRight' });
      audit({ action: 'auth.password.changed', outcome: 'failure', actor: user, target: me, reason: e });
      throw e;
    }
    checkNewPassword(password, { username: user.username });
    passed(key);
    core.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', await hashPassword(password), Date.now(), user.id);
    updateStored(user.id, (d) => (d.linked_logins.Local = { id: user.username, linked_at: Date.now() }));
    passwordChosen(user.id);
    audit({ action: 'auth.password.changed', actor: user, target: me });
    // every session ends; this browser carries on with a new one
    const fresh = getUser(user.id)!;
    const before = sessionBefore(c, user);
    revokeAllSessions(user.id, { by: user });
    reissueSession(c, fresh, before);
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- invitations (lifecycle.ts)
  // what the link's page shows: whose account it makes and what its password must be. A wrong link says nothing more
  // than that it is over, and many wrong ones from an address wait as wrong passwords do
  const inviteOf = (c: Context) => {
    const guesses = `invite:${clientIp(c)}`;
    const inv = openInvitation(c.req.param('token'));
    if (!inv) {
      // a good link is never held up by someone else's wrong ones from the same address (an office behind one)
      throttle(guesses);
      failed(guesses, { threshold: INVITE_TRIES });
      throw new HttpError(410, { code: 'err.lifecycle.thisInvitationIsOver' });
    }
    return inv;
  };
  r.get('/invite/:token', (c) => {
    const inv = inviteOf(c);
    const p = securityPolicy();
    return c.json({
      username: inv.username,
      email: inv.email,
      expires_at: inv.expires_at,
      invited_by: inv.created_by_name ?? '',
      // with a password (while password sign-in is on), or through a sign-in provider that is on
      local: passwordSignIn(),
      password_min_length: p.password.min_length,
      password_max_length: p.password.max_length,
      providers: publicProviders(),
    });
  });
  // accept with a password: the account is made (enabled, in the invitation's groups) and signed in. The link is spent
  r.post('/invite/:token', async (c) => {
    const { password } = (await c.req.json().catch(() => ({}))) as { password?: string };
    const inv = inviteOf(c);
    requirePasswordSignIn();
    checkNewPassword(password, { username: inv.username });
    const user = acceptInvitation(c.req.param('token'), makeInvitedLocal(await hashPassword(password)), { method: 'password' });
    issueSession(c, user, { method: 'password', sign_in: true });
    return c.json({ user: getUser(user.id) });
  });

  r.route('/sso', ssoRoutes());
  r.route('/', extraAuthRoutes());
  return r;
}
