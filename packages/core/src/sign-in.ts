/**
 * Sign-in providers (Settings › Access › Sign-in): who they are, the identities linked to accounts, what a first
 * sign-in does, and whether people may still sign in with a password. The protocol is sso-protocol.ts, the browser's
 * round trip sso-routes.ts, the admin's calls modules/sign-in.ts.
 *
 * Authentication only. A provider says who someone is; nothing it says (groups, roles, an email address) ever
 * changes what an account may do or which account it is:
 *
 *   - an identity is (provider id, subject): `sub` for OIDC, the stable id field for OAuth 2.0. An account is found
 *     by that pair and by nothing else. An email address or a username from a provider never finds an existing
 *     account: it fills a new account's profile, and a taken username gets a number;
 *   - permissions and groups are Vigil's. The one thing an admin may choose is which Vigil groups a NEW account joins;
 *   - two things vouch for an account apart from a provider's rule: an invitation (found by its own token, lifecycle.ts)
 *     and, for a provider an admin marked as the directory that provisions, an account SCIM made that has no way in yet.
 *
 * A client secret is sealed with the vault key (at-rest.ts), bound to its provider, never returned. It does not
 * follow the provider to another address unless it is typed again (as a directory's bind password: an admin who may
 * not see secrets must not read it by pointing the token address at a server of their own).
 */
import { trimTrailing } from '@vigil/shared/trim';
import { createHash, timingSafeEqual } from 'node:crypto';
import type {
  FirstSignIn,
  LinkedIdentity,
  PublicSignInProvider,
  ResourceTarget,
  SignInIcon,
  SignInProvider,
  SignInProviderKind,
  User,
} from '@vigil/shared';
import { FIRST_SIGN_IN, SIGN_IN_ICONS, SIGN_IN_PROVIDER_KINDS } from '@vigil/shared';
import { core } from './core.ts';
import { json } from './db.ts';
import { openValue, sealValue } from './at-rest.ts';
import { audit } from './audit.ts';
import { isScimManaged } from '@vigil/shared';
import { createUser, getUser, HttpError, updateStored, usernameTaken, userCount, type StoredUser } from './users.ts';
import { reservedByBlueprint } from './blueprint-usernames.ts';
import { amrSaysSecondFactor, securityPolicy } from './policy.ts';
import { acceptInvitation } from './lifecycle.ts';
import { recordWrite } from './updates.ts';
import { providerUrl } from './sso-http.ts';
import { forgetProvider, randomToken, type ProtocolProvider, type ProviderIdentity } from './sso-protocol.ts';
import { raiseAlert, resolveAlert } from './modules/alerts.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
export const MAX_PROVIDERS = 20;
const ID = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
/** ids that would read as something else in a path or a method */
const RESERVED = new Set(['link', 'test', 'start', 'callback', 'providers', 'password', 'ldap', 'passkey', 'local']);

// ------------------------------------------------------------------ providers
interface ProviderRow {
  id: string;
  name: string;
  icon: string;
  kind: string;
  enabled: number;
  client_id: string;
  client_secret: string;
  config: string;
  first_sign_in: string;
  groups: string;
  tested_at: number | null;
  tested_by: string;
  test: string;
  created_at: number;
  updated_at: number;
}
interface ProviderConfig {
  scopes: string;
  issuer: string;
  authorize_url: string;
  token_url: string;
  userinfo_url: string;
  field_id: string;
  field_username: string;
  field_email: string;
  field_name: string;
}
/** What the last test sign-in saw. */
export interface TestResult {
  ok: boolean;
  at: number;
  by: string;
  subject?: string;
  username?: string;
  email?: string;
  name?: string;
  error?: string;
}
/** A provider as Core holds it (the secret still sealed). */
export interface StoredProvider extends ProviderConfig {
  id: string;
  name: string;
  icon: SignInIcon;
  kind: SignInProviderKind;
  enabled: boolean;
  client_id: string;
  sealed_secret: string;
  first_sign_in: FirstSignIn;
  groups: string[];
  /** OIDC: this provider is the directory that provisions accounts here (SCIM): such an account is linked at its first sign-in */
  link_provisioned: boolean;
  tested_at: number | null;
  tested_by: string;
  test: TestResult | null;
  created_at: number;
  updated_at: number;
}

const secretPurpose = (id: string) => `sign-in:${id}:client_secret`;
const CONFIG_DEFAULTS: ProviderConfig = {
  scopes: '',
  issuer: '',
  authorize_url: '',
  token_url: '',
  userinfo_url: '',
  field_id: '',
  field_username: '',
  field_email: '',
  field_name: '',
};

const fromRow = (r: ProviderRow): StoredProvider => ({
  ...CONFIG_DEFAULTS,
  link_provisioned: false,
  ...json<Partial<ProviderConfig> & { link_provisioned?: boolean }>(r.config, {}),
  id: r.id,
  name: r.name,
  icon: (SIGN_IN_ICONS as readonly string[]).includes(r.icon) ? (r.icon as SignInIcon) : 'key',
  kind: r.kind === 'oauth2' ? 'oauth2' : 'oidc',
  enabled: !!r.enabled,
  client_id: r.client_id,
  sealed_secret: r.client_secret,
  first_sign_in: (FIRST_SIGN_IN as string[]).includes(r.first_sign_in) ? (r.first_sign_in as FirstSignIn) : 'pending',
  groups: json<string[]>(r.groups, []),
  tested_at: r.tested_at,
  tested_by: r.tested_by,
  test: json<TestResult | null>(r.test, null),
  created_at: r.created_at,
  updated_at: r.updated_at,
});

export const listProviders = (): StoredProvider[] =>
  core.db.all<ProviderRow>('SELECT * FROM sign_in_providers ORDER BY name COLLATE NOCASE, id').map(fromRow);
export function getProvider(id: string): StoredProvider | undefined {
  if (typeof id !== 'string' || !ID.test(id)) return undefined;
  const r = core.db.get<ProviderRow>('SELECT * FROM sign_in_providers WHERE id = ?', id);
  return r ? fromRow(r) : undefined;
}
export function needProvider(id: unknown): StoredProvider {
  const p = typeof id === 'string' ? getProvider(id) : undefined;
  if (!p) throw new HttpError(404, { code: 'err.sso.noSuchProvider' });
  return p;
}

/** The address a provider sends people back to: one per provider, registered there exactly. */
export const redirectUri = (id: string) => `${trimTrailing(core.config.public_url, '/')}/auth/sso/${id}/callback`;

const identityCount = (id: string) =>
  core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sign_in_identities WHERE provider_id = ?', id)?.n ?? 0;

/** A provider for an admin: everything but the secret. */
export function presentProvider(p: StoredProvider): SignInProvider & { test: TestResult | null } {
  const { sealed_secret, ...rest } = p;
  return { ...rest, has_client_secret: !!sealed_secret, identities: identityCount(p.id), redirect_uri: redirectUri(p.id) };
}
/** The enabled providers, for the sign-in page: a name and an icon, nothing else. */
export const publicProviders = (): PublicSignInProvider[] =>
  listProviders()
    .filter((p) => p.enabled)
    .map((p) => ({ id: p.id, name: p.name, icon: p.icon, kind: p.kind }));

/** The provider as the protocol needs it: the secret opened for this one use. */
export function protocolProvider(p: StoredProvider): ProtocolProvider {
  return {
    id: p.id,
    kind: p.kind,
    client_id: p.client_id,
    client_secret: p.sealed_secret ? openValue(p.sealed_secret, secretPurpose(p.id)) : '',
    scopes: p.scopes,
    issuer: p.issuer,
    authorize_url: p.authorize_url,
    token_url: p.token_url,
    userinfo_url: p.userinfo_url,
    field_id: p.field_id,
    field_username: p.field_username,
    field_email: p.field_email,
    field_name: p.field_name,
  };
}

/** A provider id from a name: "Entra ID" → "entra-id". */
export function slug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|(?<!-)-+$/g, '')
    .slice(0, 32)
    .replace(/(?<!-)-+$/, '');
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const address = (v: unknown, what: string) => {
  try {
    return providerUrl(v, what).href;
  } catch (e) {
    throw new HttpError(400, { code: 'err.sso.address', params: { why: (e as Error).message } });
  }
};
const FIELD = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
function field(v: unknown, what: string, required = false): string {
  const s = text(v, 100);
  if (!s && !required) return '';
  if (!FIELD.test(s) || s.split('.').some((x) => !x || x === '__proto__' || x === 'constructor' || x === 'prototype'))
    throw new HttpError(400, { code: 'err.sso.fieldName', params: { what } });
  return s;
}
function scopes(v: unknown, kind: SignInProviderKind): string {
  const list = [
    ...new Set(
      text(v, 500)
        .split(/[\s,]+/)
        .filter(Boolean),
    ),
  ];
  if (list.some((s) => !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(s))) throw new HttpError(400, { code: 'err.sso.scopes' });
  // the ID token is only issued with `openid`
  if (kind === 'oidc' && !list.includes('openid')) list.unshift('openid');
  // offline_access asks for a refresh token: Vigil never uses one
  return list.filter((s) => s !== 'offline_access').join(' ');
}
function groupIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    const r = core.db.get<{ id: string; data: string }>('SELECT id, data FROM user_groups WHERE id = ? OR name = ?', String(x), String(x));
    if (!r) throw new HttpError(400, { code: 'err.sso.noSuchGroup', params: { group: String(x).slice(0, 80) } });
    if (!out.includes(r.id)) out.push(r.id);
  }
  return out;
}

export interface ProviderInput {
  id?: unknown;
  name?: unknown;
  icon?: unknown;
  kind?: unknown;
  enabled?: unknown;
  client_id?: unknown;
  client_secret?: unknown;
  remove_client_secret?: unknown;
  scopes?: unknown;
  issuer?: unknown;
  authorize_url?: unknown;
  token_url?: unknown;
  userinfo_url?: unknown;
  field_id?: unknown;
  field_username?: unknown;
  field_email?: unknown;
  field_name?: unknown;
  first_sign_in?: unknown;
  groups?: unknown;
  link_provisioned?: unknown;
}

/** The parts of a provider that decide where a sign-in goes and who it says signed in: a change makes it untested. */
const PROTOCOL_FIELDS = [
  'kind',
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
] as const;
/** The addresses the client secret is sent to. */
const secretGoesTo = (p: Pick<StoredProvider, 'kind' | 'issuer' | 'token_url'>) =>
  p.kind === 'oidc' ? p.issuer.replace(/(?<!\/)\/+$/, '') : p.token_url;

/** A provider as it would be saved: every field checked, `prev` filling what was not sent. Nothing is written. */
export function cleanProvider(p: ProviderInput, prev?: StoredProvider): StoredProvider {
  const has = (k: keyof ProviderInput) => p[k] !== undefined;
  const name = has('name') ? text(p.name, 60) : (prev?.name ?? '');
  if (!name) throw new HttpError(400, { code: 'err.sso.giveItAName' });
  const id = prev?.id ?? (text(p.id, 40) || slug(name));
  if (!ID.test(id) || RESERVED.has(id)) throw new HttpError(400, { code: 'err.sso.idShape' });
  const kind = (has('kind') ? p.kind : (prev?.kind ?? 'oidc')) as SignInProviderKind;
  if (!SIGN_IN_PROVIDER_KINDS.includes(kind)) throw new HttpError(400, { code: 'err.sso.kindIs' });
  const icon = (has('icon') ? p.icon : (prev?.icon ?? 'key')) as SignInIcon;
  if (!(SIGN_IN_ICONS as readonly string[]).includes(icon)) throw new HttpError(400, { code: 'err.sso.iconIs' });
  const first_sign_in = (has('first_sign_in') ? p.first_sign_in : (prev?.first_sign_in ?? 'pending')) as FirstSignIn;
  if (!FIRST_SIGN_IN.includes(first_sign_in)) throw new HttpError(400, { code: 'err.sso.firstSignInIs' });
  const client_id = has('client_id') ? text(p.client_id, 500) : (prev?.client_id ?? '');
  if (!client_id) throw new HttpError(400, { code: 'err.sso.clientIdNeeded' });
  const groups = has('groups') ? groupIds(p.groups) : (prev?.groups ?? []);
  if (first_sign_in === 'groups' && !groups.length) throw new HttpError(400, { code: 'err.sso.chooseAGroup' });
  const pick = (k: keyof ProviderConfig) => (has(k) ? text(p[k], 2000) : (prev?.[k] ?? ''));
  const out: StoredProvider = {
    id,
    name,
    icon,
    kind,
    enabled: has('enabled') ? p.enabled === true : (prev?.enabled ?? false),
    client_id,
    sealed_secret: prev?.sealed_secret ?? '',
    first_sign_in,
    groups,
    // only the directory that provisions (an OpenID Connect one) links what it provisioned
    link_provisioned: kind === 'oidc' && (has('link_provisioned') ? p.link_provisioned === true : (prev?.link_provisioned ?? false)),
    scopes: scopes(has('scopes') ? p.scopes : (prev?.scopes ?? ''), kind),
    // only the fields of its kind are kept: an OIDC provider has no endpoints of its own, an OAuth one no issuer
    issuer: kind === 'oidc' ? address(pick('issuer'), 'The issuer') : '',
    authorize_url: kind === 'oauth2' ? address(pick('authorize_url'), 'The authorization address') : '',
    token_url: kind === 'oauth2' ? address(pick('token_url'), 'The token address') : '',
    userinfo_url: kind === 'oauth2' ? address(pick('userinfo_url'), 'The userinfo address') : '',
    field_id: kind === 'oauth2' ? field(has('field_id') ? p.field_id : prev?.field_id, 'stable id', true) : '',
    field_username: kind === 'oauth2' ? field(has('field_username') ? p.field_username : prev?.field_username, 'username') : '',
    field_email: kind === 'oauth2' ? field(has('field_email') ? p.field_email : prev?.field_email, 'email') : '',
    field_name: kind === 'oauth2' ? field(has('field_name') ? p.field_name : prev?.field_name, 'display name') : '',
    tested_at: prev?.tested_at ?? null,
    tested_by: prev?.tested_by ?? '',
    test: prev?.test ?? null,
    created_at: prev?.created_at ?? Date.now(),
    updated_at: Date.now(),
  };
  if (prev && PROTOCOL_FIELDS.some((k) => out[k] !== prev[k])) {
    out.tested_at = null;
    out.tested_by = '';
    out.test = null;
  }
  return out;
}

/**
 * Saves a provider. `secret` (when given) replaces the stored one; `removeSecret` takes it away (a public client).
 * A stored secret never follows the provider to another place without being typed again.
 */
export function saveProvider(
  next: StoredProvider,
  prev: StoredProvider | undefined,
  o: { secret?: string; removeSecret?: boolean },
): StoredProvider {
  if (prev?.sealed_secret && !o.secret && !o.removeSecret && secretGoesTo(prev) !== secretGoesTo(next))
    throw new HttpError(400, { code: 'err.sso.typeTheSecretAgain' });
  const sealed = o.removeSecret ? '' : o.secret ? sealValue(o.secret, secretPurpose(next.id)) : (prev?.sealed_secret ?? '');
  if (o.secret !== undefined || o.removeSecret) {
    if ((o.secret ?? '') !== '' || o.removeSecret) {
      next.tested_at = null;
      next.tested_by = '';
      next.test = null;
    }
  }
  const config: ProviderConfig & { link_provisioned: boolean } = {
    link_provisioned: next.link_provisioned,
    scopes: next.scopes,
    issuer: next.issuer,
    authorize_url: next.authorize_url,
    token_url: next.token_url,
    userinfo_url: next.userinfo_url,
    field_id: next.field_id,
    field_username: next.field_username,
    field_email: next.field_email,
    field_name: next.field_name,
  };
  core.db.run(
    `INSERT INTO sign_in_providers (id, name, icon, kind, enabled, client_id, client_secret, config, first_sign_in, groups, tested_at, tested_by, test, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, kind = excluded.kind, enabled = excluded.enabled, client_id = excluded.client_id,
       client_secret = excluded.client_secret, config = excluded.config, first_sign_in = excluded.first_sign_in, groups = excluded.groups,
       tested_at = excluded.tested_at, tested_by = excluded.tested_by, test = excluded.test, updated_at = excluded.updated_at`,
    next.id,
    next.name,
    next.icon,
    next.kind,
    next.enabled ? 1 : 0,
    next.client_id,
    sealed,
    JSON.stringify(config),
    next.first_sign_in,
    JSON.stringify(next.groups),
    next.tested_at,
    next.tested_by,
    JSON.stringify(next.test),
    next.created_at,
    next.updated_at,
  );
  forgetProvider(next.id);
  return getProvider(next.id)!;
}

export function deleteProvider(id: string) {
  core.db.tx(() => {
    core.db.run('DELETE FROM sign_in_identities WHERE provider_id = ?', id);
    core.db.run('DELETE FROM sign_in_providers WHERE id = ?', id);
  });
  forgetProvider(id);
  dropFlowsOf(id);
}

/** What a test sign-in saw, kept on the provider. A real sign-in that works counts as a test that passed. */
export function recordTest(id: string, r: TestResult) {
  core.db.run(
    'UPDATE sign_in_providers SET test = ?, tested_at = ?, tested_by = ? WHERE id = ?',
    JSON.stringify(r),
    r.ok ? r.at : null,
    r.ok ? r.by : '',
    id,
  );
}
function noteWorked(p: StoredProvider) {
  if (!p.tested_at) core.db.run('UPDATE sign_in_providers SET tested_at = ? WHERE id = ? AND tested_at IS NULL', Date.now(), p.id);
}

/** Vault key rotation: every client secret sealed again (modules/vault-rotate.ts). */
export function resealSignInProviders(re: (stored: string, purpose: string) => string) {
  for (const r of core.db.all<{ id: string; client_secret: string }>(
    "SELECT id, client_secret FROM sign_in_providers WHERE client_secret != ''",
  )) {
    const next = re(r.client_secret, secretPurpose(r.id));
    if (next !== r.client_secret) core.db.run('UPDATE sign_in_providers SET client_secret = ? WHERE id = ?', next, r.id);
  }
}

// ------------------------------------------------------------------ password sign-in
const SETTINGS_KV = 'sign_in_settings';
/** Whether people may sign in with a username and a password (and the directory, and a passkey alone). On unless an admin turned it off. */
export const passwordSignIn = (): boolean => core.db.kvGet<{ password_sign_in?: boolean }>(SETTINGS_KV)?.password_sign_in !== false;
export function setPasswordSignIn(on: boolean) {
  core.db.kvSet(SETTINGS_KV, { password_sign_in: on, changed_at: Date.now() });
}
/** Refuses what only works with a password while password sign-in is off. */
export function requirePasswordSignIn() {
  if (!passwordSignIn()) throw new HttpError(403, { code: 'err.sso.passwordSignInIsOff' });
}

/** The enabled providers that passed a test and where this account has an identity: its ways in without a password. */
function waysInWithoutPassword(user_id: string): StoredProvider[] {
  const mine = new Set(
    core.db.all<{ provider_id: string }>('SELECT provider_id FROM sign_in_identities WHERE user_id = ?', user_id).map((r) => r.provider_id),
  );
  return listProviders().filter((p) => p.enabled && p.tested_at && mine.has(p.id));
}

/**
 * Why password sign-in cannot be turned off by this admin now, or nothing. Two guards against a lockout: a provider
 * that is on and has passed a test sign-in, and this admin's own identity at such a provider.
 */
export function whyNotPasswordOff(admin: User): { code: string } | undefined {
  if (!listProviders().some((p) => p.enabled && p.tested_at)) return { code: 'err.sso.noTestedProvider' };
  if (!waysInWithoutPassword(admin.id).length) return { code: 'err.sso.linkYourAccountFirst' };
  return undefined;
}

/**
 * While password sign-in is off, a change to the providers must leave the admin who makes it a way in: `after` is the
 * providers as they would be.
 */
export function refuseLockout(admin: User, after: Pick<StoredProvider, 'id' | 'enabled' | 'tested_at'>[]) {
  if (passwordSignIn()) return;
  const mine = new Set(
    core.db
      .all<{ provider_id: string }>('SELECT provider_id FROM sign_in_identities WHERE user_id = ?', admin.id)
      .map((r) => r.provider_id),
  );
  if (!after.some((p) => p.enabled && mine.has(p.id))) throw new HttpError(400, { code: 'err.sso.thatWouldLockYouOut' });
}

// ------------------------------------------------------------------ identities
interface IdentityRow {
  provider_id: string;
  subject: string;
  user_id: string;
  username: string;
  email: string;
  linked_at: number;
  last_sign_in_at: number | null;
}

/** The account an identity belongs to: found by provider and subject, and by nothing else. */
export function userOfIdentity(provider_id: string, subject: string): User | undefined {
  const r = core.db.get<IdentityRow>('SELECT * FROM sign_in_identities WHERE provider_id = ? AND subject = ?', provider_id, subject);
  if (!r) return undefined;
  const u = getUser(r.user_id);
  // an identity whose account is gone is nobody's
  if (!u) core.db.run('DELETE FROM sign_in_identities WHERE provider_id = ? AND subject = ?', provider_id, subject);
  return u;
}
export function linkIdentity(user_id: string, provider_id: string, who: ProviderIdentity) {
  core.db.run(
    'INSERT INTO sign_in_identities (provider_id, subject, user_id, username, email, linked_at, last_sign_in_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
    provider_id,
    who.subject,
    user_id,
    who.username.slice(0, 200),
    who.email.slice(0, 320),
    Date.now(),
  );
}
function touchIdentity(provider_id: string, who: ProviderIdentity) {
  core.db.run(
    'UPDATE sign_in_identities SET last_sign_in_at = ?, username = ?, email = ? WHERE provider_id = ? AND subject = ?',
    Date.now(),
    who.username.slice(0, 200),
    who.email.slice(0, 320),
    provider_id,
    who.subject,
  );
}
/** An account's identities, for its owner and for admins. */
export function identitiesOf(user_id: string): LinkedIdentity[] {
  const providers = new Map(listProviders().map((p) => [p.id, p]));
  return core.db
    .all<IdentityRow>('SELECT * FROM sign_in_identities WHERE user_id = ? ORDER BY linked_at', user_id)
    .filter((r) => providers.has(r.provider_id))
    .map((r) => {
      const p = providers.get(r.provider_id)!;
      return {
        provider_id: p.id,
        provider_name: p.name,
        icon: p.icon,
        provider_kind: p.kind,
        provider_enabled: p.enabled,
        username: r.username,
        email: r.email,
        linked_at: r.linked_at,
        last_sign_in_at: r.last_sign_in_at,
      };
    });
}
export function unlinkIdentity(user_id: string, provider_id: string): boolean {
  return core.db.run('DELETE FROM sign_in_identities WHERE user_id = ? AND provider_id = ?', user_id, provider_id).changes > 0;
}
/** An account went: its identities go with it. */
export function forgetIdentitiesOf(user_id: string) {
  core.db.run('DELETE FROM sign_in_identities WHERE user_id = ?', user_id);
}

// ------------------------------------------------------------------ flows (state and nonce: single use, ten minutes)
export type FlowPurpose = 'sign_in' | 'link' | 'test';
export interface Flow {
  provider_id: string;
  purpose: FlowPurpose;
  /** who links or tests */
  user_id?: string;
  nonce: string;
  verifier: string;
  /** a hash of the cookie the browser that started the flow holds */
  binder: string;
  /** where to go once signed in: a path on Vigil */
  next: string;
  /** an invitation's token this sign-in accepts (lifecycle.ts): the account is made with the invitation's name */
  invite?: string;
  exp: number;
}
export const FLOW_TTL_S = 600;
const FLOWS_MAX = 5000;
const flows = new Map<string, Flow>();
const hash = (s: string) => createHash('sha256').update(s).digest('base64url');

function sweepFlows(now = Date.now()) {
  for (const [k, f] of flows) if (f.exp < now) flows.delete(k);
  // a flood of started sign-ins drops the oldest, never grows without bound
  while (flows.size >= FLOWS_MAX) flows.delete(flows.keys().next().value!);
}
function dropFlowsOf(provider_id: string) {
  for (const [k, f] of flows) if (f.provider_id === provider_id) flows.delete(k);
}

/** Starts a round trip: the state to send, kept (hashed) with what the way back needs. */
export function startFlow(o: Omit<Flow, 'nonce' | 'verifier' | 'exp' | 'binder'> & { binder: string }): {
  state: string;
  nonce: string;
  verifier: string;
} {
  sweepFlows();
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken(48);
  flows.set(hash(state), { ...o, binder: hash(o.binder), nonce, verifier, exp: Date.now() + FLOW_TTL_S * 1000 });
  return { state, nonce, verifier };
}

/**
 * The flow a state belongs to, taken: a state is good once, whatever comes of it. Undefined when it is unknown, used
 * or run out.
 */
export function takeFlow(state: string | undefined): Flow | undefined {
  if (!state || state.length > 200) return undefined;
  const k = hash(state);
  const f = flows.get(k);
  if (!f) return undefined;
  flows.delete(k);
  return f.exp < Date.now() ? undefined : f;
}
/** Whether the browser on the way back is the one that started the flow. */
export function sameBrowser(f: Flow, binder: string | undefined): boolean {
  if (!binder) return false;
  const a = Buffer.from(f.binder);
  const b = Buffer.from(hash(binder));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Where to go after a sign-in: a path on Vigil and nothing else (never another site, never the auth routes). */
export function safeNext(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 1000) return '/';
  // one leading slash, then no slash or backslash (//host and /\host leave the site), no control characters
  if (!/^\/(?![/\\])/.test(raw) || /[\u0000-\u001f\u007f\\]/.test(raw)) return '/';
  let u: URL;
  try {
    u = new URL(raw, 'http://vigil.invalid');
  } catch {
    return '/';
  }
  if (u.origin !== 'http://vigil.invalid' || /^\/(auth|api|listener)(\/|$)/.test(u.pathname)) return '/';
  return `${u.pathname}${u.search}${u.hash}`;
}

// ------------------------------------------------------------------ a first sign-in
function uniqueUsername(raw: string): string {
  let base =
    raw
      .normalize('NFKC')
      .replace(/[^\w.@+-]+/g, '-')
      .replace(/^-+|(?<!-)-+$/g, '')
      .slice(0, 56) || 'user';
  if (!/^[\w.@+-]{1,64}$/.test(base)) base = 'user';
  let name = base;
  // a name a blueprint gives access to is an admin's to give (blueprint-usernames.ts), never a provider's word
  for (let i = 2; usernameTaken(name) || reservedByBlueprint(name); i++) name = `${base}-${i}`;
  return name;
}

/**
 * Whether the provider's own second step stands in for Vigil's: the security policy says to take the provider's word
 * (`two_step.trust_provider_mfa`) and this sign-in's ID token says it asked for one (`amr`: policy.ts). An OAuth 2.0
 * provider has no ID token and says nothing. The organisation's choice, never the person's.
 */
export const providerSecondStepTrusted = (provider: StoredProvider, who: ProviderIdentity): boolean =>
  provider.kind === 'oidc' && securityPolicy().two_step.trust_provider_mfa && amrSaysSecondFactor(who.amr);

/**
 * The account a provisioning connection (SCIM) made for this person, when the provider is the directory that
 * provisions (`link_provisioned`, an admin's choice per provider, off unless set). This is the one place a name finds
 * an account, so it is narrow: only an account a connection made itself (`scim_created`) and still manages, that has
 * no way in yet (no password, no identity, no passkey, not a directory account) and is no admin, whose name is the
 * provider's username or email or whose email is the provider's; and only when exactly one fits. An account that
 * existed before a connection took it over is never linked this way.
 */
function provisionedAccountFor(provider: StoredProvider, who: ProviderIdentity): User | undefined {
  if (!provider.link_provisioned || provider.kind !== 'oidc') return undefined;
  // an address the provider says it never verified is whatever the person typed there: it names nobody
  const email = who.email_unverified ? '' : who.email;
  const names = [...new Set([email, who.username].filter(Boolean).map((x) => x.toLowerCase()))];
  if (!names.length) return undefined;
  const rows = core.db.all<{ id: string; username: string; password_hash: string | null; data: string }>(
    `SELECT id, username, password_hash, data FROM users WHERE json_extract(data, '$.managed_by') LIKE 'scim:%'`,
  );
  const hits = rows.filter((r) => {
    const d = json<Partial<StoredUser>>(r.data, {});
    if (!isScimManaged(d.managed_by) || !d.scim_created || d.service_user || d.admin || d.super_admin) return false;
    if (r.password_hash || d.webauthn?.length || Object.keys(d.linked_logins ?? {}).length) return false;
    if (core.db.get('SELECT 1 FROM sign_in_identities WHERE user_id = ?', r.id)) return false;
    return names.includes(r.username.toLowerCase()) || (!!d.email && !!email && d.email.toLowerCase() === email.toLowerCase());
  });
  // two accounts that could be meant are nobody's: an admin links the right one
  return hits.length === 1 ? getUser(hits[0]!.id) : undefined;
}

export type Arrival = { user: User; created: boolean } | { pending: User; created: boolean };

/** The account a sign-in through a provider arrives at: the linked one, or what the provider's first sign-in rule makes. */
export function arrive(provider: StoredProvider, who: ProviderIdentity, o: { invite?: string } = {}): Arrival {
  const known = userOfIdentity(provider.id, who.subject);
  if (known) {
    touchIdentity(provider.id, who);
    noteWorked(provider);
    if (!known.enabled && pendingOf(known)) return { pending: known, created: false };
    return { user: known, created: false };
  }
  noteWorked(provider);
  const method = `${provider.kind}:${provider.id}`;
  if (o.invite) {
    // an invitation accepted through this provider: its account, with its name and groups, linked to this identity.
    // It is found by the invitation's own token, never by what the provider says
    const user = acceptInvitation(
      o.invite,
      (inv) => {
        const u = createUser({
          username: inv.username,
          login: `sso:${provider.id}`,
          email: who.email || inv.email || undefined,
          enabled: true,
          created_by: inv.created_by,
          display_name: who.name || undefined,
        });
        linkIdentity(u.id, provider.id, who);
        touchIdentity(provider.id, who);
        return u;
      },
      { method },
    );
    audit({
      action: 'auth.login.linked',
      actor: user,
      target: { type: 'User', id: user.id, name: user.username },
      details: { provider: provider.id, method, reason: 'invitation' },
    });
    return { user, created: true };
  }
  const provisioned = provisionedAccountFor(provider, who);
  if (provisioned) {
    linkIdentity(provisioned.id, provider.id, who);
    touchIdentity(provider.id, who);
    recordWrite(
      'LinkLogin',
      SYS,
      provisioned,
      `Linked ${provider.name} (${who.username}) to the provisioned account ${provisioned.username}`,
      {},
      {
        target: { type: 'User', id: provisioned.id, name: provisioned.username },
        details: { provider: provider.id, reason: 'provisioned' },
      },
    );
    return { user: getUser(provisioned.id)!, created: false };
  }
  // VIGIL_DISABLE_USER_REGISTRATION: nobody makes an account for themselves, whatever a provider's rule says
  // (an invitation and a provisioned account, above, are vouched for)
  if (provider.first_sign_in === 'refuse' || core.config.disable_user_registration)
    throw new HttpError(403, { code: 'err.sso.noAccountIsLinked', params: { provider: provider.name } });
  // Core makes the first admin itself (bootstrap.ts): a provider never makes one
  if (userCount() === 0) throw new HttpError(403, { code: 'err.sso.setUpVigilFirst' });
  const pending = provider.first_sign_in === 'pending';
  const user = core.db.tx(() => {
    const u = createUser({
      username: uniqueUsername(who.username),
      login: `sso:${provider.id}`,
      email: who.email || undefined,
      enabled: !pending,
      display_name: who.name ? who.name.slice(0, 200) : undefined,
    });
    // the provider's name and email fill the new profile; nothing of the provider's decides what the account may do
    updateStored(u.id, (d) => {
      const x = d as typeof d & { pending_approval?: { provider: string; at: number } };
      if (pending) x.pending_approval = { provider: provider.id, at: Date.now() };
    });
    linkIdentity(u.id, provider.id, who);
    touchIdentity(provider.id, who);
    if (provider.first_sign_in === 'groups') addToGroups(u.id, provider.groups);
    return getUser(u.id)!;
  });
  audit({
    action: 'user.created',
    actor: user,
    target: { type: 'User', id: user.id, name: user.username },
    details: {
      method: `${provider.kind}:${provider.id}`,
      provider: provider.id,
      reason: pending ? 'first_sign_in_pending' : provider.first_sign_in === 'groups' ? 'first_sign_in_groups' : 'first_sign_in',
      ...(provider.first_sign_in === 'groups' ? { names: groupNames(provider.groups) } : {}),
    },
  });
  if (pending) {
    raiseAlert(
      SYS,
      'AccountWaitingForApproval',
      'Warning',
      { user: user.username, user_id: user.id, provider: provider.name },
      { key: user.id },
    );
    return { pending: user, created: true };
  }
  return { user, created: true };
}

/** The Vigil groups an admin chose, by id: those that still exist. */
function addToGroups(user_id: string, ids: string[]) {
  for (const id of ids) {
    const r = core.db.get<{ id: string; data: string }>('SELECT id, data FROM user_groups WHERE id = ?', id);
    if (!r) continue;
    const d = json<{ users?: string[]; updated_at?: number }>(r.data, {});
    if ((d.users ?? []).includes(user_id)) continue;
    d.users = [...(d.users ?? []), user_id];
    d.updated_at = Date.now();
    core.db.run('UPDATE user_groups SET data = ? WHERE id = ?', JSON.stringify(d), r.id);
  }
}
const groupNames = (ids: string[]) =>
  ids.map((id) => core.db.get<{ name: string }>('SELECT name FROM user_groups WHERE id = ?', id)?.name).filter((x): x is string => !!x);

// ------------------------------------------------------------------ waiting for approval
export const pendingOf = (u: User) => (u as User & { pending_approval?: { provider: string; at: number } }).pending_approval;

/** An admin lets a waiting account in. */
export function approvePending(u: User): User {
  if (!pendingOf(u)) throw new HttpError(400, { code: 'err.sso.notWaiting', params: { username: u.username } });
  const out = updateStored(u.id, (d) => {
    d.enabled = true;
    delete (d as typeof d & { pending_approval?: unknown }).pending_approval;
  });
  resolveAlert(SYS, 'AccountWaitingForApproval', u.id);
  return out;
}
/** An admin turns a waiting account down: the account and its identity go (the person may ask again). */
export function denyPending(u: User) {
  if (!pendingOf(u)) throw new HttpError(400, { code: 'err.sso.notWaiting', params: { username: u.username } });
  core.db.tx(() => {
    forgetIdentitiesOf(u.id);
    core.db.run('DELETE FROM users WHERE id = ?', u.id);
    core.db.run("DELETE FROM permissions WHERE user_type = 'User' AND user_id = ?", u.id);
  });
  resolveAlert(SYS, 'AccountWaitingForApproval', u.id);
}
/** A waiting account was enabled, deactivated or deleted another way: it waits no longer. */
export function noLongerWaiting(user_id: string) {
  const u = getUser(user_id);
  if (u && pendingOf(u)) updateStored(user_id, (d) => void delete (d as typeof d & { pending_approval?: unknown }).pending_approval);
  resolveAlert(SYS, 'AccountWaitingForApproval', user_id);
}
