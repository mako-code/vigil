/**
 * The protocol of a sign-in through a provider: the authorization code flow with PKCE (S256), for OpenID Connect
 * (discovery, an ID token checked against the provider's keys) and for plain OAuth 2.0 (three endpoints given by
 * hand, who it is read from the userinfo endpoint).
 *
 * What is checked, and where:
 *   - every address a provider gives (its endpoints, its keys) is https and goes through sso-http.ts (guardHost, the
 *     checked address pinned, no redirect followed);
 *   - the discovery document's `issuer` is the one the admin entered (RFC 8414 §3.3), and the ID token's `iss` is
 *     that issuer exactly;
 *   - the ID token's signature against the provider's JWKS only: never a key the token brings (`jwk`, `jku`, `x5u`),
 *     never `none`, never an HMAC (the "key" would be the client secret or, worse, a public key): ALGS is the list;
 *   - `aud` holds this client; with more than one audience `azp` must be there, and `azp` when there is this client;
 *   - `exp`, `iat` and `nbf` with CLOCK_SKEW_S, and a token no older than TOKEN_MAX_AGE_S;
 *   - `nonce` is the one this flow sent;
 *   - a userinfo answer for OIDC names the same `sub` as the ID token (OIDC Core §5.3.2).
 *
 * The keys are cached per provider; a `kid` that is not among them fetches them again, at most once a minute (a
 * provider that rotated its keys works at once, a flood of made-up `kid`s costs one request a minute).
 *
 * Nothing here keeps a token: the access token is used for the one userinfo request and dropped, the ID token is
 * verified and dropped, a refresh token is never asked for and never read.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createLocalJWKSet, decodeProtectedHeader, errors as joseErrors, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import { providerRequest, providerUrl, ProviderError } from './sso-http.ts';

export { ProviderError } from './sso-http.ts';

/** The signature algorithms an ID token may use: asymmetric only. */
export const ALGS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'];
const CLOCK_SKEW_S = 60;
const TOKEN_MAX_AGE_S = 600;
const JWKS_REFETCH_MS = 60_000;
const DISCOVERY_TTL_MS = 10 * 60_000;

/** What the protocol needs of a provider (sign-in.ts gives it, the client secret opened for this one use). */
export interface ProtocolProvider {
  id: string;
  kind: 'oidc' | 'oauth2';
  client_id: string;
  client_secret: string;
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

/** Who the provider says signed in. `subject` is the only part an account is found by. */
export interface ProviderIdentity {
  subject: string;
  username: string;
  email: string;
  /** the provider says it never checked that address (`email_verified: false`): it finds no account */
  email_unverified?: boolean;
  name: string;
  /** the ID token's authentication methods and context (RFC 8176), for a policy that trusts the provider's own second step */
  amr: string[];
  acr: string;
}

// ------------------------------------------------------------------ PKCE, state, nonce
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

// ------------------------------------------------------------------ discovery
interface Endpoints {
  issuer: string;
  authorize: string;
  token: string;
  userinfo: string;
  jwks: string;
  /** how the client proves itself at the token endpoint */
  token_auth: 'basic' | 'post';
  /** RFC 9207: the provider says it sends `iss` with the answer, so an answer without it is not its */
  iss_in_response: boolean;
}
const noSlash = (s: string) => s.replace(/(?<!\/)\/+$/, '');
const discovered = new Map<string, { at: number; issuer: string; value: Endpoints }>();

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** A provider's endpoints: from its discovery document (oidc), or as entered (oauth2). Each one is checked as an address. */
export async function endpointsOf(p: ProtocolProvider, o: { fresh?: boolean } = {}): Promise<Endpoints> {
  if (p.kind === 'oauth2') {
    return {
      issuer: '',
      authorize: providerUrl(p.authorize_url, 'The authorization address').href,
      token: providerUrl(p.token_url, 'The token address').href,
      userinfo: providerUrl(p.userinfo_url, 'The userinfo address').href,
      jwks: '',
      token_auth: 'post',
      iss_in_response: false,
    };
  }
  const issuer = providerUrl(p.issuer, 'The issuer').href;
  const hit = discovered.get(p.id);
  if (!o.fresh && hit && hit.issuer === issuer && Date.now() - hit.at < DISCOVERY_TTL_MS) return hit.value;
  const r = await providerRequest(`${noSlash(issuer)}/.well-known/openid-configuration`, { what: 'The discovery document' });
  if (r.status !== 200 || !r.json)
    throw new ProviderError(
      'answer',
      `The discovery document was not found at ${noSlash(issuer)}/.well-known/openid-configuration (it answered ${r.status}): check the issuer`,
    );
  const d = r.json;
  // RFC 8414 §3.3: the document must name the issuer it was asked for (one trailing slash apart: people leave it out)
  const said = str(d.issuer);
  if (!said || noSlash(said) !== noSlash(issuer))
    throw new ProviderError(
      'protocol',
      `The discovery document names another issuer (${said.slice(0, 200) || 'none'}) than the one entered`,
    );
  const methods = Array.isArray(d.token_endpoint_auth_methods_supported)
    ? d.token_endpoint_auth_methods_supported.map(String)
    : ['client_secret_basic'];
  const value: Endpoints = {
    issuer: said,
    authorize: providerUrl(d.authorization_endpoint, "The provider's authorization address").href,
    token: providerUrl(d.token_endpoint, "The provider's token address").href,
    userinfo: d.userinfo_endpoint ? providerUrl(d.userinfo_endpoint, "The provider's userinfo address").href : '',
    jwks: providerUrl(d.jwks_uri, "The provider's keys address").href,
    token_auth: methods.includes('client_secret_basic') ? 'basic' : 'post',
    iss_in_response: d.authorization_response_iss_parameter_supported === true,
  };
  discovered.set(p.id, { at: Date.now(), issuer, value });
  return value;
}

/** A provider changed or went: what was read from it is forgotten. */
export function forgetProvider(id: string) {
  discovered.delete(id);
  keySets.delete(id);
}

// ------------------------------------------------------------------ keys
const keySets = new Map<string, { uri: string; at: number; keys: JSONWebKeySet }>();
/** how often each provider's keys were fetched (tests) */
const jwksFetches = new Map<string, number>();

async function fetchKeys(id: string, uri: string): Promise<JSONWebKeySet> {
  const r = await providerRequest(uri, { what: "The provider's keys" });
  jwksFetches.set(id, (jwksFetches.get(id) ?? 0) + 1);
  const keys = r.json?.keys;
  if (r.status !== 200 || !Array.isArray(keys))
    throw new ProviderError('answer', `The provider's keys could not be read (it answered ${r.status})`);
  // only public keys meant for signatures: a symmetric key ("oct") in a key set is never used
  const set: JSONWebKeySet = {
    keys: keys.filter(
      (k) =>
        k &&
        typeof k === 'object' &&
        ['RSA', 'EC', 'OKP'].includes((k as { kty?: string }).kty ?? '') &&
        ((k as { use?: string }).use ?? 'sig') === 'sig' &&
        !(k as { d?: unknown }).d,
    ) as JSONWebKeySet['keys'],
  };
  keySets.set(id, { uri, at: Date.now(), keys: set });
  return set;
}

/** The provider's keys for a token's `kid`: the cached ones, fetched again (at most once a minute) when it is not among them. */
async function keysFor(id: string, uri: string, kid: string | undefined): Promise<JSONWebKeySet> {
  const hit = keySets.get(id);
  if (!hit || hit.uri !== uri) return fetchKeys(id, uri);
  const known = kid === undefined ? hit.keys.keys.length > 0 : hit.keys.keys.some((k) => k.kid === kid);
  if (known || Date.now() - hit.at < JWKS_REFETCH_MS) return hit.keys;
  return fetchKeys(id, uri);
}

// ------------------------------------------------------------------ the ID token
/** Why an ID token was refused, in words safe to show (never the token). */
function tokenRefusal(e: unknown): ProviderError {
  if (e instanceof ProviderError) return e;
  if (e instanceof joseErrors.JWTExpired)
    return new ProviderError('protocol', 'The ID token has expired (check the clocks of Vigil and the provider)');
  if (e instanceof joseErrors.JWTClaimValidationFailed)
    return new ProviderError('protocol', `The ID token's ${e.claim} is not what Vigil expects`);
  if (e instanceof joseErrors.JWKSNoMatchingKey || e instanceof joseErrors.JWKSMultipleMatchingKeys)
    return new ProviderError('protocol', "The ID token is signed with a key that is not among the provider's keys");
  if (e instanceof joseErrors.JOSEAlgNotAllowed)
    return new ProviderError('protocol', 'The ID token is signed with an algorithm Vigil does not take');
  if (e instanceof joseErrors.JWSSignatureVerificationFailed)
    return new ProviderError('protocol', "The ID token's signature is not the provider's");
  return new ProviderError('protocol', 'The ID token could not be read');
}

/** The claims of an ID token that is the provider's, for this client, for this flow, and current. Throws otherwise. */
async function verifyIdToken(p: ProtocolProvider, ep: Endpoints, idToken: string, nonce: string, now = Date.now()): Promise<JWTPayload> {
  try {
    const header = decodeProtectedHeader(idToken);
    // said first and plainly: the two classic forgeries (no signature; an HMAC made with something public)
    if (typeof header.alg !== 'string' || !ALGS.includes(header.alg))
      throw new ProviderError('protocol', 'The ID token is signed with an algorithm Vigil does not take');
    const keys = await keysFor(p.id, ep.jwks, typeof header.kid === 'string' ? header.kid : undefined);
    const { payload } = await jwtVerify(idToken, createLocalJWKSet(keys), {
      algorithms: ALGS,
      issuer: ep.issuer,
      audience: p.client_id,
      clockTolerance: CLOCK_SKEW_S,
      maxTokenAge: TOKEN_MAX_AGE_S,
      requiredClaims: ['sub', 'exp', 'iat'],
      currentDate: new Date(now),
    });
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const azp = payload.azp;
    // OIDC Core §3.1.3.7: several audiences need azp, and azp (when there) is this client
    if (aud.length > 1 && azp === undefined)
      throw new ProviderError('protocol', 'The ID token names several audiences and no authorized party');
    if (azp !== undefined && azp !== p.client_id) throw new ProviderError('protocol', "The ID token's authorized party is another client");
    if (typeof payload.nonce !== 'string' || payload.nonce !== nonce)
      throw new ProviderError('protocol', 'The ID token belongs to another sign-in (its nonce is not this one)');
    if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255)
      throw new ProviderError('protocol', 'The ID token does not say who signed in');
    return payload;
  } catch (e) {
    throw tokenRefusal(e);
  }
}

// ------------------------------------------------------------------ the two requests
/** The address the browser is sent to. */
export function authorizationUrl(
  p: ProtocolProvider,
  ep: Endpoints,
  o: { redirect_uri: string; state: string; nonce: string; verifier: string },
): string {
  const u = new URL(ep.authorize);
  const q = u.searchParams;
  q.set('response_type', 'code');
  q.set('client_id', p.client_id);
  q.set('redirect_uri', o.redirect_uri);
  q.set('scope', p.scopes);
  q.set('state', o.state);
  q.set('code_challenge', pkceChallenge(o.verifier));
  q.set('code_challenge_method', 'S256');
  if (p.kind === 'oidc') q.set('nonce', o.nonce);
  return u.href;
}

const providerSaid = (j: Record<string, unknown> | null) => {
  const words = [str(j?.error), str(j?.error_description)].filter(Boolean).join(': ');
  // a provider's own words, shortened and with nothing but plain text
  return words.replace(/[^\x20-\x7e]/g, ' ').slice(0, 200);
};

/** Trades the code for tokens and reads who signed in. `seen` is told each token as it arrives (so it is never written anywhere). */
export async function redeemCode(
  p: ProtocolProvider,
  ep: Endpoints,
  o: { code: string; redirect_uri: string; verifier: string; nonce: string; seen: (token: string) => void },
): Promise<ProviderIdentity> {
  const form: Record<string, string> = {
    grant_type: 'authorization_code',
    code: o.code,
    redirect_uri: o.redirect_uri,
    code_verifier: o.verifier,
  };
  const headers: Record<string, string> = {};
  if (p.client_secret && ep.token_auth === 'basic') {
    // RFC 6749 §2.3.1: id and secret form-encoded, then Basic
    const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, '+');
    headers.authorization = `Basic ${Buffer.from(`${enc(p.client_id)}:${enc(p.client_secret)}`).toString('base64')}`;
  } else {
    form.client_id = p.client_id;
    if (p.client_secret) form.client_secret = p.client_secret;
  }
  const r = await providerRequest(ep.token, { method: 'POST', form, headers, what: "The provider's token address" });
  const j = r.json;
  for (const k of ['access_token', 'id_token', 'refresh_token']) if (typeof j?.[k] === 'string' && j[k]) o.seen(j[k] as string);
  if (r.status !== 200 || !j || j.error)
    throw new ProviderError(
      'answer',
      `The provider did not accept the sign-in code${providerSaid(j) ? ` (${providerSaid(j)})` : ` (it answered ${r.status})`}`,
    );
  const access = str(j.access_token);
  if (j.token_type !== undefined && !/^bearer$/i.test(str(j.token_type)))
    throw new ProviderError('protocol', 'The provider gave a token of a kind Vigil does not use');

  if (p.kind === 'oidc') {
    const idToken = str(j.id_token);
    if (!idToken) throw new ProviderError('protocol', 'The provider sent no ID token (is the openid scope asked for?)');
    const claims = await verifyIdToken(p, ep, idToken, o.nonce);
    let profile: Record<string, unknown> = claims;
    // the profile from userinfo only when the ID token leaves it out; it must speak of the same person
    if (!str(claims.email) && !str(claims.preferred_username) && ep.userinfo && access) {
      const info = await userinfo(ep.userinfo, access);
      if (info.sub !== claims.sub) throw new ProviderError('protocol', "The provider's userinfo is about someone else than the ID token");
      profile = { ...info, sub: claims.sub };
    }
    const email = str(profile.email);
    return {
      subject: claims.sub!,
      username: str(profile.preferred_username) || email.split('@')[0] || str(profile.name) || claims.sub!,
      email,
      ...(profile.email_verified === false || profile.email_verified === 'false' ? { email_unverified: true } : {}),
      name: str(profile.name),
      amr: Array.isArray(claims.amr) ? claims.amr.filter((x): x is string => typeof x === 'string').slice(0, 20) : [],
      acr: str(claims.acr).slice(0, 200),
    };
  }

  if (!access) throw new ProviderError('answer', `The provider gave no access token${providerSaid(j) ? ` (${providerSaid(j)})` : ''}`);
  const info = await userinfo(ep.userinfo, access);
  const id = at(info, p.field_id);
  // the stable id is a string or a whole number, never something that prints as "[object Object]" or "undefined"
  const subject = typeof id === 'string' ? id : typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : '';
  if (!subject || subject.length > 255)
    throw new ProviderError('protocol', `The provider's userinfo has no "${p.field_id}" to know the person by`);
  const text = (field: string) => {
    const v = field ? at(info, field) : undefined;
    return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
  };
  const email = text(p.field_email);
  return { subject, username: text(p.field_username) || email.split('@')[0] || subject, email, name: text(p.field_name), amr: [], acr: '' };
}

async function userinfo(address: string, access: string): Promise<Record<string, unknown>> {
  const r = await providerRequest(address, { headers: { authorization: `Bearer ${access}` }, what: "The provider's userinfo address" });
  if (r.status !== 200 || !r.json)
    throw new ProviderError('answer', `The provider did not say who signed in (its userinfo answered ${r.status})`);
  return r.json;
}

/** A field of an answer by its path: `id`, or `data.user.id`. Own properties only. */
export function at(o: unknown, path: string): unknown {
  let v: unknown = o;
  for (const part of path.split('.')) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.hasOwn(v, part)) return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}
