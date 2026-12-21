/**
 * A sign-in through a provider, as the browser makes it (mounted at /auth/sso):
 *
 *   GET  /auth/sso/<id>/start?next=/path   to the provider, to sign in (`&invite=<token>` accepts an invitation with it)
 *   GET  /auth/sso/<id>/callback           the way back: one path per provider (RFC 9207's mix-up defence, with `iss`)
 *   POST /auth/sso/link {provider, password?, code?}     a signed-in person links an identity to their own account
 *   POST /auth/sso/unlink {provider, password?, code?}   …and takes one away, while another way in is left
 *   POST /auth/sso/test {provider}         an admin's test sign-in: the whole round trip, no session, no account
 *   GET  /auth/sso/identities              your identities, and the providers you could link
 *
 * A round trip is a flow (sign-in.ts): its `state` is random, kept hashed in Core's memory with the nonce, the PKCE
 * verifier, what it is for and who started it, good once and for ten minutes; a cookie ties it to the browser that
 * started it, so a callback address made by someone else (their own code, their own state) signs nobody in here.
 *
 * The tokens a provider gives are used inside one request and dropped. While that request runs they are told to the
 * Activity' scrubber, so nothing written meanwhile could hold one; nothing here writes one anywhere.
 */
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { ResourceTarget, User } from '@vigil/shared';
import { signInMethod } from '@vigil/shared';
import { core } from './core.ts';
import { audit } from './audit.ts';
import { authenticate, sessionIdOfRequest } from './server.ts';
import { addLogScrubber, recordWrite } from './updates.ts';
import { getUserRow, HttpError } from './users.ts';
import { firstStepPassed, hasReauthSecret, passkeyCount, reauth } from './auth-extra.ts';
import { openInvitation } from './lifecycle.ts';
import { securityPolicy } from './policy.ts';
import { isLdapUser } from './ldap.ts';
import { refuseLimitedKey } from './key-scope.ts';
import { requireAdmin } from './permissions.ts';
import { authorizationUrl, endpointsOf, ProviderError, randomToken, redeemCode } from './sso-protocol.ts';
import {
  arrive,
  FLOW_TTL_S,
  getProvider,
  identitiesOf,
  linkIdentity,
  needProvider,
  passwordSignIn,
  protocolProvider,
  providerSecondStepTrusted,
  publicProviders,
  recordTest,
  redirectUri,
  safeNext,
  sameBrowser,
  startFlow,
  takeFlow,
  unlinkIdentity,
  userOfIdentity,
  type Flow,
  type FlowPurpose,
  type StoredProvider,
} from './sign-in.ts';
import { log } from './log.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const BINDER_COOKIE = 'vigil_sso';

// ------------------------------------------------------------------ tokens are never written
const liveTokens = new Set<string>();
addLogScrubber((s) => {
  let out = s;
  for (const t of liveTokens) if (out.includes(t)) out = out.split(t).join('[token]');
  return out;
});

// ------------------------------------------------------------------ where the browser goes with a refusal
const asHttpError = (e: unknown): HttpError => {
  if (e instanceof HttpError) return e;
  if (e instanceof ProviderError)
    return new HttpError(e.kind === 'address' ? 400 : 502, { code: 'err.sso.theSignInFailed', params: { why: e.message } });
  log.error('sign-in through a provider failed', (e as Error)?.message ?? e);
  return new HttpError(500, { code: 'err.sso.theSignInFailedInside' });
};
function refusalQuery(prefix: string, e: HttpError): string {
  const q = new URLSearchParams({ [`${prefix}_error`]: e.message });
  if (e.code) q.set(`${prefix}_code`, e.code);
  if (e.params) q.set(`${prefix}_params`, JSON.stringify(e.params));
  return q.toString();
}
const backTo = (purpose: FlowPurpose, provider_id: string, e?: HttpError) =>
  purpose === 'test'
    ? `/settings/sign-in?tested=${encodeURIComponent(provider_id)}`
    : purpose === 'link'
      ? `/profile?section=sign-in&${e ? refusalQuery('link', e) : `linked=${encodeURIComponent(provider_id)}`}`
      : `/?${e ? refusalQuery('login', e) : ''}`;

/** A sign-in through a provider that did not end in a session. */
function auditFailed(provider: StoredProvider | undefined, provider_id: string, e: unknown, user?: User) {
  const h = asHttpError(e);
  audit({
    action: 'auth.sign_in.failed',
    outcome: h.status === 403 ? 'denied' : 'failure',
    actor: null,
    target: user ? { type: 'User', id: user.id, name: user.username } : undefined,
    reason: h,
    details: {
      method: provider ? signInMethod(provider) : 'provider',
      provider: provider_id.slice(0, 40),
      ...(e instanceof ProviderError ? { error: e.kind } : {}),
    },
  });
}

/** The cookie that ties a round trip to this browser: one value for every flow it has open. */
function binderOf(c: Context): string {
  const had = getCookie(c, BINDER_COOKIE);
  const value = had && /^[\w-]{20,100}$/.test(had) ? had : randomToken(24);
  setCookie(c, BINDER_COOKIE, value, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: core.config.public_url.startsWith('https://'),
    path: '/auth/sso',
    maxAge: FLOW_TTL_S,
  });
  return value;
}

/** The provider's address for a new round trip. */
async function begin(
  c: Context,
  provider: StoredProvider,
  o: { purpose: FlowPurpose; user_id?: string; next?: string; invite?: string },
): Promise<string> {
  const p = protocolProvider(provider);
  const ep = await endpointsOf(p);
  const { state, nonce, verifier } = startFlow({
    provider_id: provider.id,
    purpose: o.purpose,
    user_id: o.user_id,
    next: safeNext(o.next),
    invite: o.invite,
    binder: binderOf(c),
  });
  return authorizationUrl(p, ep, { redirect_uri: redirectUri(provider.id), state, nonce, verifier });
}

const me = (c: Context): User => {
  const u = authenticate(c);
  if (!u) throw new HttpError(401, { code: 'err.authRoutes.signInFirst' });
  if (u.service_user) throw new HttpError(403, { code: 'err.authExtra.serviceUsersHaveNoSignIn' });
  refuseLimitedKey(u, 'it cannot change how its person signs in');
  return u;
};
const body = async <T>(c: Context) => (await c.req.json().catch(() => ({}))) as T;

/** The other ways into an account than its identity at `except`. */
function otherWaysIn(u: User, except: string): number {
  const local = passwordSignIn();
  const password = local && (!!getUserRow(u.id)?.password_hash || isLdapUser(u)) ? 1 : 0;
  const passkeys = local ? passkeyCount(u.id) : 0;
  return password + passkeys + identitiesOf(u.id).filter((i) => i.provider_id !== except && i.provider_enabled).length;
}

export function ssoRoutes() {
  const r = new Hono();

  // ---------------------------------------------------------------- your identities
  r.get('/identities', (c) => {
    const u = me(c);
    const mine = identitiesOf(u.id);
    return c.json({
      has_password: !!getUserRow(u.id)?.password_hash,
      directory: isLdapUser(u),
      password_sign_in: passwordSignIn(),
      /** whether linking asks for a password or a code first */
      asks_proof: hasReauthSecret(u),
      // the policy takes the provider's word for a second factor (two_step.trust_provider_mfa): said, so the page can
      trust_provider_mfa: securityPolicy().two_step.trust_provider_mfa,
      identities: mine,
      available: publicProviders().filter((p) => !mine.some((i) => i.provider_id === p.id)),
    });
  });

  // ---------------------------------------------------------------- link and unlink
  r.post('/link', async (c) => {
    const u = me(c);
    const p = await body<{ provider?: string; password?: string; code?: string; assertion?: unknown }>(c);
    const provider = needProvider(p.provider);
    if (!provider.enabled) throw new HttpError(400, { code: 'err.sso.providerIsOff', params: { provider: provider.name } });
    if (identitiesOf(u.id).some((i) => i.provider_id === provider.id))
      throw new HttpError(409, { code: 'err.sso.youAlreadyHaveOneHere', params: { provider: provider.name } });
    // still the account holder: the password or a code; an account with neither, a sign-in of the last ten minutes
    await reauth(u, p, { session: sessionIdOfRequest(c) });
    try {
      return c.json({ url: await begin(c, provider, { purpose: 'link', user_id: u.id }) });
    } catch (e) {
      throw asHttpError(e);
    }
  });
  r.post('/unlink', async (c) => {
    const u = me(c);
    const p = await body<{ provider?: string; password?: string; code?: string; assertion?: unknown }>(c);
    const provider = needProvider(p.provider);
    if (!identitiesOf(u.id).some((i) => i.provider_id === provider.id))
      throw new HttpError(404, { code: 'err.sso.notLinked', params: { provider: provider.name } });
    await reauth(u, p, { session: sessionIdOfRequest(c) });
    if (otherWaysIn(u, provider.id) < 1) throw new HttpError(400, { code: 'err.sso.yourOnlyWayIn', params: { provider: provider.name } });
    unlinkIdentity(u.id, provider.id);
    recordWrite(
      'UnlinkLogin',
      SYS,
      u,
      `${u.username} unlinked ${provider.name}`,
      {},
      { target: { type: 'User', id: u.id, name: u.username }, details: { provider: provider.id } },
    );
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- an admin's test sign-in
  r.post('/test', async (c) => {
    const u = me(c);
    requireAdmin(u);
    const p = await body<{ provider?: string }>(c);
    const provider = needProvider(p.provider);
    try {
      return c.json({ url: await begin(c, provider, { purpose: 'test', user_id: u.id }) });
    } catch (e) {
      // the provider could not even be asked: that is the test's result
      const h = asHttpError(e);
      recordTest(provider.id, { ok: false, at: Date.now(), by: u.username, error: h.message });
      audit({
        action: 'auth.provider.tested',
        outcome: 'failure',
        actor: u,
        target: { type: 'System', id: provider.id, name: provider.name },
        reason: h,
        details: { provider: provider.id, kind: provider.kind, ...(e instanceof ProviderError ? { error: e.kind } : {}) },
      });
      return c.json({ failed: true, error: h.message, code: h.code, params: h.params });
    }
  });

  // ---------------------------------------------------------------- to the provider
  r.get('/:id/start', async (c) => {
    const id = c.req.param('id');
    const provider = getProvider(id);
    try {
      if (!provider) throw new HttpError(404, { code: 'err.sso.noSuchProvider' });
      if (!provider.enabled) throw new HttpError(403, { code: 'err.sso.providerIsOff', params: { provider: provider.name } });
      // an invitation this sign-in accepts (`?invite=<token>`): it must be one that can still be used
      const invite = c.req.query('invite');
      if (invite !== undefined && !openInvitation(invite)) throw new HttpError(410, { code: 'err.lifecycle.thisInvitationIsOver' });
      return c.redirect(await begin(c, provider, { purpose: 'sign_in', next: c.req.query('next'), invite }));
    } catch (e) {
      auditFailed(provider, id, e);
      return c.redirect(backTo('sign_in', id, asHttpError(e)));
    }
  });

  // ---------------------------------------------------------------- the way back
  r.get('/:id/callback', async (c) => {
    const id = c.req.param('id');
    // the state is spent first, whatever comes of it: a callback address works once
    const flow: Flow | undefined = takeFlow(c.req.query('state'));
    const purpose: FlowPurpose = flow?.purpose ?? 'sign_in';
    let provider: StoredProvider | undefined;
    let arrived: User | undefined;
    const tokens: string[] = [];
    try {
      if (!flow) throw new HttpError(400, { code: 'err.sso.thatSignInTookTooLong' });
      // mix-up: the answer came to another provider's address than the one this flow went to
      if (flow.provider_id !== id) throw new HttpError(400, { code: 'err.sso.cameBackFromAnotherProvider' });
      if (!sameBrowser(flow, getCookie(c, BINDER_COOKIE))) throw new HttpError(400, { code: 'err.sso.startedInAnotherBrowser' });
      provider = getProvider(id);
      if (!provider) throw new HttpError(404, { code: 'err.sso.noSuchProvider' });
      // a provider that is off signs nobody in and links nothing, even for a flow started while it was on
      if (!provider.enabled && purpose !== 'test')
        throw new HttpError(403, { code: 'err.sso.providerIsOff', params: { provider: provider.name } });
      const p = protocolProvider(provider);
      const ep = await endpointsOf(p);
      // RFC 9207: the issuer the answer names is this provider's; a provider that says it sends one must send it
      const iss = c.req.query('iss');
      if (p.kind === 'oidc' && ((iss !== undefined && iss !== ep.issuer) || (iss === undefined && ep.iss_in_response)))
        throw new HttpError(400, { code: 'err.sso.cameBackFromAnotherProvider' });
      const said = c.req.query('error');
      if (said)
        throw new HttpError(400, {
          code: 'err.sso.theProviderSaid',
          params: {
            provider: provider.name,
            why: `${said}${c.req.query('error_description') ? `: ${c.req.query('error_description')}` : ''}`
              .replace(/[^\x20-\x7e]/g, ' ')
              .slice(0, 200),
          },
        });
      const code = c.req.query('code');
      if (!code || code.length > 4096) throw new HttpError(400, { code: 'err.sso.noCodeCameBack' });
      const who = await redeemCode(p, ep, {
        code,
        redirect_uri: redirectUri(provider.id),
        verifier: flow.verifier,
        nonce: flow.nonce,
        seen: (t) => {
          tokens.push(t);
          liveTokens.add(t);
        },
      });

      if (purpose === 'test') {
        const by = authenticate(c);
        if (!by || by.id !== flow.user_id) throw new HttpError(401, { code: 'err.sso.signInAgainToTest' });
        requireAdmin(by);
        recordTest(provider.id, {
          ok: true,
          at: Date.now(),
          by: by.username,
          subject: who.subject.slice(0, 255),
          username: who.username.slice(0, 200),
          email: who.email.slice(0, 320),
          name: who.name.slice(0, 200),
        });
        audit({
          action: 'auth.provider.tested',
          actor: by,
          target: { type: 'System', id: provider.id, name: provider.name },
          details: { provider: provider.id, kind: provider.kind },
        });
        return c.redirect(backTo('test', provider.id));
      }

      if (purpose === 'link') {
        const u = authenticate(c);
        if (!u || u.id !== flow.user_id) throw new HttpError(401, { code: 'err.sso.signInAgainToLink' });
        const other = userOfIdentity(provider.id, who.subject);
        if (other && other.id !== u.id)
          throw new HttpError(409, { code: 'err.sso.linkedToSomeoneElse', params: { provider: provider.name } });
        if (identitiesOf(u.id).some((i) => i.provider_id === provider!.id))
          throw new HttpError(409, { code: 'err.sso.youAlreadyHaveOneHere', params: { provider: provider.name } });
        linkIdentity(u.id, provider.id, who);
        recordWrite(
          'LinkLogin',
          SYS,
          u,
          `${u.username} linked ${provider.name} (${who.username})`,
          {},
          { target: { type: 'User', id: u.id, name: u.username }, details: { provider: provider.id } },
        );
        return c.redirect(backTo('link', provider.id));
      }

      const a = arrive(provider, who, { invite: flow.invite });
      if ('pending' in a) {
        arrived = a.pending;
        // not a failure of the provider: the account waits, and the page says so
        audit({
          action: 'auth.sign_in.failed',
          outcome: 'denied',
          actor: null,
          target: { type: 'User', id: a.pending.id, name: a.pending.username },
          reason: new HttpError(403, { code: 'err.authRoutes.yourAccountWaitsForAnAdmin' }),
          details: { method: signInMethod(provider), provider: provider.id, reason: 'pending_approval' },
        });
        return c.redirect(`/?waiting=${encodeURIComponent(provider.id)}`);
      }
      arrived = a.user;
      const where = firstStepPassed(c, a.user, signInMethod(provider), {
        provider_mfa: providerSecondStepTrusted(provider, who),
        next: flow.next,
      });
      return c.redirect(where);
    } catch (e) {
      const h = asHttpError(e);
      if (purpose === 'test' && provider) {
        const by = authenticate(c);
        recordTest(provider.id, { ok: false, at: Date.now(), by: by?.username ?? '', error: h.message });
        audit({
          action: 'auth.provider.tested',
          outcome: 'failure',
          actor: by ?? null,
          target: { type: 'System', id: provider.id, name: provider.name },
          reason: h,
          details: { provider: provider.id, kind: provider.kind, ...(e instanceof ProviderError ? { error: e.kind } : {}) },
        });
      } else if (purpose === 'sign_in' && !(e as { audited?: boolean })?.audited) auditFailed(provider, id, e, arrived);
      return c.redirect(backTo(purpose, id, h));
    } finally {
      for (const t of tokens) liveTokens.delete(t);
    }
  });

  return r;
}
