/**
 * Sign-in providers: what Core, the UI and the docs agree on. A provider only says who someone is. What they may do
 * is set in Vigil: nothing from a provider (groups, roles, claims) ever changes a permission.
 */

import type { ResourceType } from './common.ts';
import type { User } from './entities.ts';
import type { TwoStepStatusResult } from './policy.ts';

/** Public facts used to choose the first sign-in step. */
export interface SignInInfo {
  title: string;
  logo_url: string;
  version: string;
  first_run: boolean;
  initial_admin?: { username: string; file: string };
  local: boolean;
  registration: boolean;
  password_min_length: number;
  password_max_length: number;
  secure_cookie: boolean;
  default_language: 'en' | 'de';
  ldap: boolean;
  providers: PublicSignInProvider[];
}

export interface SessionUser extends User {
  has_password: boolean;
  password_sign_in: boolean;
  may_create: ResourceType[];
  may_deploy_app: boolean;
  last_activity_view: number;
  unseen_activity: number;
  unseen_activity_as_of: number;
  /**
   * Where the person stands with the policy's two-step requirement, when it covers them: whether they have a second
   * step that counts (`enrolled`, the status's `ok`), by when they must, what counts (`counts`: any second step, a
   * passkey or security key, or a key bound to one device), and the rest of the one status (`twoStepStatus`: what
   * they have, what a sign-in asks for).
   */
  two_step?: TwoStepStatusResult & { enrolled: boolean };
}

export type EnrollingUser = Pick<
  SessionUser,
  'id' | 'username' | 'enabled' | 'language' | 'appearance' | 'totp_enabled' | 'passkeys' | 'linked_logins' | 'has_password' | 'two_step'
> & { restricted: string };

export type Account = SessionUser | EnrollingUser;

export type SignInProviderKind = 'oidc' | 'oauth2';
export const SIGN_IN_PROVIDER_KINDS: SignInProviderKind[] = ['oidc', 'oauth2'];

/**
 * What happens when someone signs in through a provider and no account is linked to them yet:
 *   refuse     nobody new: only accounts already linked (or invited) sign in
 *   pending    an account is made, off, and waits for an admin to approve it (the default)
 *   no_access  an account is made, on, with no permissions of its own
 *   groups     an account is made, on, in the Vigil groups the admin chose
 */
export type FirstSignIn = 'refuse' | 'pending' | 'no_access' | 'groups';
export const FIRST_SIGN_IN: FirstSignIn[] = ['refuse', 'pending', 'no_access', 'groups'];

/** The icons a provider can wear (names of the UI's icon set). */
export const SIGN_IN_ICONS = ['key', 'shield', 'badge', 'lock', 'fingerprint', 'cloud', 'public', 'v-github', 'v-google'] as const;
export type SignInIcon = (typeof SIGN_IN_ICONS)[number];

/** A provider as an admin sees it: never its client secret. */
export interface SignInProvider {
  /** a short stable id: part of the redirect URI and of a session's method (`oidc:<id>`) */
  id: string;
  name: string;
  icon: SignInIcon;
  kind: SignInProviderKind;
  enabled: boolean;
  client_id: string;
  has_client_secret: boolean;
  /** space separated */
  scopes: string;
  /** oidc: the issuer; its discovery document gives the rest */
  issuer: string;
  /** oauth2: the three endpoints, entered by hand */
  authorize_url: string;
  token_url: string;
  userinfo_url: string;
  /** oauth2: the userinfo fields (dots reach inside objects: `data.id`) */
  field_id: string;
  field_username: string;
  field_email: string;
  field_name: string;
  first_sign_in: FirstSignIn;
  /** the Vigil groups a new account joins (first_sign_in = groups): ids */
  groups: string[];
  /** oidc: this provider is the directory that provisions accounts here (SCIM): an account it made is linked at its first sign-in */
  link_provisioned: boolean;
  /** when a sign-in through it last worked (a test, or a real one), and who tested it */
  tested_at: number | null;
  tested_by: string;
  /** how many accounts have an identity here */
  identities: number;
  /** the address to register at the provider */
  redirect_uri: string;
  created_at: number;
  updated_at: number;
}

/** A provider as the sign-in page sees it. */
export interface PublicSignInProvider {
  id: string;
  name: string;
  icon: SignInIcon;
  kind: SignInProviderKind;
}

/** An identity linked to an account. */
export interface LinkedIdentity {
  provider_id: string;
  provider_name: string;
  icon: SignInIcon;
  provider_kind: SignInProviderKind;
  provider_enabled: boolean;
  /** the name the provider gave for them (shown so they recognise it), never used to find an account */
  username: string;
  email: string;
  linked_at: number;
  last_sign_in_at: number | null;
}

/** What a preset fills in. `{…}` parts are for the admin to replace. */
export interface SignInPreset {
  id: string;
  name: string;
  icon: SignInIcon;
  kind: SignInProviderKind;
  scopes: string;
  issuer?: string;
  authorize_url?: string;
  token_url?: string;
  userinfo_url?: string;
  field_id?: string;
  field_username?: string;
  field_email?: string;
  field_name?: string;
}

export const SIGN_IN_PRESETS: SignInPreset[] = [
  {
    id: 'authentik',
    name: 'Authentik',
    icon: 'shield',
    kind: 'oidc',
    scopes: 'openid email profile',
    issuer: 'https://authentik.example.com/application/o/vigil/',
  },
  {
    id: 'keycloak',
    name: 'Keycloak',
    icon: 'key',
    kind: 'oidc',
    scopes: 'openid email profile',
    issuer: 'https://keycloak.example.com/realms/main',
  },
  {
    id: 'entra',
    name: 'Entra ID',
    icon: 'cloud',
    kind: 'oidc',
    scopes: 'openid email profile',
    issuer: 'https://login.microsoftonline.com/{tenant-id}/v2.0',
  },
  { id: 'google', name: 'Google', icon: 'v-google', kind: 'oidc', scopes: 'openid email profile', issuer: 'https://accounts.google.com' },
  {
    id: 'github',
    name: 'GitHub',
    icon: 'v-github',
    kind: 'oauth2',
    scopes: 'read:user user:email',
    authorize_url: 'https://github.com/login/oauth/authorize',
    token_url: 'https://github.com/login/oauth/access_token',
    userinfo_url: 'https://api.github.com/user',
    field_id: 'id',
    field_username: 'login',
    field_email: 'email',
    field_name: 'name',
  },
];

/** A session's method for a sign-in through a provider: `oidc:<id>` or `oauth2:<id>`. */
export const signInMethod = (p: { kind: SignInProviderKind; id: string }) => `${p.kind}:${p.id}`;
/** The provider a session's method names, when it is one. */
export function providerOfMethod(method: string): { kind: SignInProviderKind; id: string } | undefined {
  const m = /^(oidc|oauth2):([a-z0-9][a-z0-9-]*)$/.exec(method ?? '');
  return m ? { kind: m[1] as SignInProviderKind, id: m[2]! } : undefined;
}
