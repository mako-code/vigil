/**
 * Sign-in providers' calls (sign-in.ts holds the work), admins only:
 *
 *   ListSignInProviders                 every provider, never a client secret (has_client_secret says whether one is set)
 *   GetSignInSettings                   whether password sign-in is on, and why it could not be turned off now
 *   CreateSignInProvider {…}            a new provider (off until enabled); its id is fixed from then on
 *   UpdateSignInProvider {provider, …}        change any of it; client_secret only when sent (sealed; never returned)
 *   DeleteSignInProvider {provider}         the provider and every identity linked through it
 *   SetPasswordSignIn {enabled}         turn signing in with a password off or on (guarded against a lockout)
 *   ApproveUser {user, groups?}         let an account that waits for approval in
 *   DenyUser {user}                     turn one down: the account goes
 *
 * The browser's round trips (sign in, link, unlink, test) are routes: sso-routes.ts.
 */
import type { ResourceTarget } from '@vigil/shared';
import { core } from '../core.ts';
import { read, write } from '../api.ts';
import { requireAdmin } from '../permissions.ts';
import { recordWrite } from '../updates.ts';
import { getUser, getUserByName, HttpError, revokeSessionsOf } from '../users.ts';
import {
  approvePending,
  cleanProvider,
  deleteProvider,
  denyPending,
  getProvider,
  identitiesOf,
  listProviders,
  MAX_PROVIDERS,
  needProvider,
  passwordSignIn,
  pendingOf,
  presentProvider,
  refuseLockout,
  saveProvider,
  setPasswordSignIn,
  whyNotPasswordOff,
  type ProviderInput,
} from '../sign-in.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const CHANGED = [
  'name',
  'icon',
  'kind',
  'enabled',
  'client_id',
  'scopes',
  'issuer',
  'authorize_url',
  'token_url',
  'userinfo_url',
  'field_id',
  'field_username',
  'field_email',
  'field_name',
  'first_sign_in',
  'groups',
  'link_provisioned',
] as const;
const PARAMS = {
  name: 'text',
  icon: 'an icon name',
  kind: 'oidc or oauth2',
  enabled: 'true or false',
  client_id: 'text',
  client_secret: 'text (only when changing it; sealed, never returned)',
  remove_client_secret: 'true removes the stored client secret (a public client)',
  scopes: 'space separated',
  issuer: 'oidc: the issuer address',
  authorize_url: 'oauth2: the authorization address',
  token_url: 'oauth2: the token address',
  userinfo_url: 'oauth2: the userinfo address',
  field_id: 'oauth2: the userinfo field with the stable id',
  field_username: 'oauth2: the userinfo field with the username',
  field_email: 'oauth2: the userinfo field with the email',
  field_name: 'oauth2: the userinfo field with the display name',
  first_sign_in: 'refuse, pending, no_access or groups',
  groups: 'Vigil groups a new account joins (first_sign_in = groups)',
  link_provisioned:
    'oidc: true when this provider is the directory that provisions accounts (SCIM): an account it made, with no way in yet, is linked at its first sign-in',
};

function secretOf(p: ProviderInput): { secret?: string; removeSecret?: boolean } {
  const s = p.client_secret;
  if (s !== undefined && typeof s !== 'string') throw new HttpError(400, { code: 'err.sso.clientSecretText' });
  if (typeof s === 'string' && s.length > 4000) throw new HttpError(400, { code: 'err.sso.clientSecretText' });
  if (p.remove_client_secret === true && s) throw new HttpError(400, { code: 'err.sso.removeOrGiveSecret' });
  return { secret: s || undefined, removeSecret: p.remove_client_secret === true };
}

export function registerSignIn() {
  read(
    'ListSignInProviders',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      return listProviders().map(presentProvider);
    },
    { summary: 'The sign-in providers, never a client secret (admins)' },
  );

  read(
    'GetSignInSettings',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      const why = whyNotPasswordOff(ctx.user);
      return {
        password_sign_in: passwordSignIn(),
        /** why this admin cannot turn password sign-in off now (a refusal's code), when they cannot */
        password_off_blocked: why?.code ?? null,
        /** the providers where this admin has an identity */
        my_providers: identitiesOf(ctx.user.id).map((i) => i.provider_id),
        public_url: core.config.public_url,
      };
    },
    { summary: 'Whether password sign-in is on, and what stands in the way of turning it off (admins)' },
  );

  write(
    'CreateSignInProvider',
    (p: ProviderInput, ctx) => {
      requireAdmin(ctx.user);
      if (listProviders().length >= MAX_PROVIDERS)
        throw new HttpError(400, { code: 'err.sso.tooManyProviders', params: { n: MAX_PROVIDERS } });
      const next = cleanProvider(p);
      if (getProvider(next.id)) throw new HttpError(409, { code: 'err.sso.idTaken', params: { id: next.id } });
      const saved = saveProvider(next, undefined, secretOf(p));
      recordWrite(
        'CreateSignInProvider',
        SYS,
        ctx.user,
        `Added the sign-in provider ${saved.name} (${saved.kind === 'oidc' ? 'OpenID Connect' : 'OAuth 2.0'}, ${saved.enabled ? 'on' : 'off'})`,
        {},
        { target: { type: 'System', id: saved.id, name: saved.name }, details: { provider: saved.id, kind: saved.kind } },
      );
      return presentProvider(saved);
    },
    { summary: 'Add a sign-in provider (admins)', params: { id: 'a short id (optional: made from the name)', ...PARAMS } },
  );

  write(
    'UpdateSignInProvider',
    (p: ProviderInput & { provider: string }, ctx) => {
      requireAdmin(ctx.user);
      const prev = needProvider(p.provider);
      const next = cleanProvider(p, prev);
      const secret = secretOf(p);
      // while password sign-in is off, the admin keeps a way in
      refuseLockout(
        ctx.user,
        listProviders().map((x) => (x.id === next.id ? next : x)),
      );
      const saved = saveProvider(next, prev, secret);
      const changed: string[] = CHANGED.filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(saved[k]));
      if (secret.secret) changed.push('client_secret');
      if (secret.removeSecret && prev.sealed_secret) changed.push('client_secret_removed');
      const turned =
        prev.enabled !== saved.enabled
          ? saved.enabled
            ? `Turned the sign-in provider ${saved.name} on`
            : `Turned the sign-in provider ${saved.name} off`
          : `Changed the sign-in provider ${saved.name}`;
      const rest = changed.filter((k) => k !== 'enabled');
      recordWrite(
        'UpdateSignInProvider',
        SYS,
        ctx.user,
        `${turned}${rest.length ? `: ${rest.join(', ')}` : ''}`,
        {},
        { target: { type: 'System', id: saved.id, name: saved.name }, details: { provider: saved.id, kind: saved.kind, names: changed } },
      );
      return presentProvider(saved);
    },
    {
      summary: 'Change a sign-in provider (admins); client_secret is sealed and never returned',
      params: { provider: 'the provider', ...PARAMS },
    },
  );

  write(
    'DeleteSignInProvider',
    (p: { provider: string }, ctx) => {
      requireAdmin(ctx.user);
      const prev = needProvider(p.provider);
      refuseLockout(
        ctx.user,
        listProviders().filter((x) => x.id !== prev.id),
      );
      const n = presentProvider(prev).identities;
      deleteProvider(prev.id);
      recordWrite(
        'DeleteSignInProvider',
        SYS,
        ctx.user,
        `Removed the sign-in provider ${prev.name}${n ? ` and the ${n === 1 ? 'identity' : `${n} identities`} linked through it` : ''}`,
        {},
        { target: { type: 'System', id: prev.id, name: prev.name }, details: { provider: prev.id, kind: prev.kind, count: n } },
      );
      return { ok: true };
    },
    { summary: 'Remove a sign-in provider and the identities linked through it (admins)', params: { provider: 'the provider' } },
  );

  write(
    'SetPasswordSignIn',
    (p: { enabled: boolean }, ctx) => {
      requireAdmin(ctx.user);
      if (typeof p.enabled !== 'boolean') throw new HttpError(400, { code: 'err.sso.enabledIsTrueOrFalse' });
      const was = passwordSignIn();
      if (!p.enabled) {
        const why = whyNotPasswordOff(ctx.user);
        if (why) throw new HttpError(400, why);
      }
      if (was === p.enabled) return { password_sign_in: was };
      setPasswordSignIn(p.enabled);
      recordWrite(
        'SetPasswordSignIn',
        SYS,
        ctx.user,
        p.enabled ? 'Turned password sign-in on' : 'Turned password sign-in off: people sign in through a provider',
        {},
        { details: { was: was ? 'on' : 'off', to: p.enabled ? 'on' : 'off' } },
      );
      return { password_sign_in: p.enabled };
    },
    {
      summary: 'Turn signing in with a password off or on (admins). Off needs a tested provider and your own identity there',
      params: { enabled: 'true or false' },
    },
  );

  const waiting = (ident: unknown) => {
    const u = typeof ident === 'string' ? (getUser(ident) ?? getUserByName(ident)) : undefined;
    if (!u) throw new HttpError(404, { code: 'err.users.noSuchUser' });
    return u;
  };
  write(
    'ApproveUser',
    (p: { user: string }, ctx) => {
      requireAdmin(ctx.user);
      const u = waiting(p.user);
      const provider = pendingOf(u)?.provider ?? '';
      const out = approvePending(u);
      recordWrite(
        'ApproveUser',
        SYS,
        ctx.user,
        `Approved ${u.username}: they can sign in now`,
        {},
        { target: { type: 'User', id: u.id, name: u.username }, details: { provider } },
      );
      return out;
    },
    { summary: 'Let an account that waits for approval in (admins)', params: { user: 'a username or id' } },
  );

  write(
    'DenyUser',
    (p: { user: string }, ctx) => {
      requireAdmin(ctx.user);
      const u = waiting(p.user);
      const provider = pendingOf(u)?.provider ?? '';
      revokeSessionsOf(u.id, { by: ctx.user, reason: 'deleted' });
      denyPending(u);
      recordWrite(
        'DenyUser',
        SYS,
        ctx.user,
        `Denied ${u.username}: the account was removed`,
        {},
        { target: { type: 'User', id: u.id, name: u.username }, details: { provider } },
      );
      return { ok: true };
    },
    { summary: 'Turn down an account that waits for approval: it is removed (admins)', params: { user: 'a username or id' } },
  );
}
