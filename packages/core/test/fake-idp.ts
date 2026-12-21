/**
 * A stand-in identity provider on loopback, for the sign-in tests: OpenID Connect (discovery, keys with rotation,
 * authorize, token, userinfo) and a plain OAuth 2.0 trio in GitHub's shape (/oauth/authorize, /oauth/token,
 * /oauth/user). It behaves as a careful provider does (a code works once, PKCE is checked, the redirect address must
 * be the registered one, the client must prove itself) and can be told to misbehave in one way at a time (`mode`), so
 * a test can show Vigil refusing each forgery. No network.
 *
 * (The plain cookie-jar browser and TOTP for the other sign-in tests are fake-oidc.ts.)
 *
 *   const idp = await startFakeIdp({ client_id, client_secret, redirect_uris: () => [...] });
 *   idp.user = { sub: 'u1', email: 'ada@example.com', preferred_username: 'ada', name: 'Ada' };
 *   idp.mode = 'alg-none';
 */
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type IdpMode =
  | 'ok'
  | 'alg-none'
  | 'hs256-secret'
  | 'hs256-pub'
  | 'jwk-header'
  | 'jku-header'
  | 'bad-signature'
  | 'wrong-iss'
  | 'wrong-aud'
  | 'two-aud-no-azp'
  | 'two-aud-azp'
  | 'wrong-azp'
  | 'expired'
  | 'future'
  | 'old'
  | 'wrong-nonce'
  | 'no-nonce'
  | 'no-sub'
  | 'userinfo-other-sub'
  | 'no-id-token'
  | 'discovery-other-issuer'
  | 'token-error'
  | 'response-iss'
  | 'response-iss-wrong'
  | 'authorize-error'
  | 'redirect-token';

export interface IdpUser {
  sub: string;
  email?: string;
  preferred_username?: string;
  name?: string;
  groups?: unknown;
  /** whether the provider checked the address (left out: it says nothing) */
  email_verified?: unknown;
  /** the amr claim (how the provider says the person proved who they are), any shape */
  amr?: unknown;
  /** OAuth 2.0: GitHub's shape */
  id?: number | string;
  login?: string;
  [k: string]: unknown;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
/** A redirect's address as a person would read it (a query's + is a space). */
export const readable = (location: string | null) => decodeURIComponent((location ?? '').replace(/\+/g, ' '));

export class FakeIdp {
  server!: Server;
  base = '';
  client_id: string;
  client_secret: string;
  /** the redirect addresses registered here (exact) */
  redirect_uris: () => string[];
  mode: IdpMode = 'ok';
  user: IdpUser = { sub: 'nobody' };
  /** the signing keys, newest last; `kid` of the one in use */
  keys: { kid: string; privateKey: KeyObject; publicKey: KeyObject }[] = [];
  evil = generateKeyPairSync('rsa', { modulusLength: 2048 });
  codes = new Map<string, { nonce?: string; challenge?: string; method?: string; redirect_uri: string; user: IdpUser; scope: string }>();
  access = new Map<string, IdpUser>();
  /** every token this provider ever gave out (tests look for them where they must not be) */
  issued: string[] = [];
  /** what was asked of it */
  hits: Record<string, number> = {};
  lastAuthorize: URLSearchParams | null = null;
  lastToken: { form: URLSearchParams; authorization: string } | null = null;
  /** leave these profile claims out of the ID token (they come from userinfo then) */
  profileInUserinfoOnly = false;

  constructor(o: { client_id: string; client_secret: string; redirect_uris: () => string[] }) {
    this.client_id = o.client_id;
    this.client_secret = o.client_secret;
    this.redirect_uris = o.redirect_uris;
    this.rotate();
  }
  /** A new signing key; the one before stays published unless `drop`. */
  rotate(drop = false) {
    const k = generateKeyPairSync('rsa', { modulusLength: 2048 });
    if (drop) this.keys = [];
    this.keys.push({ kid: `k${randomBytes(4).toString('hex')}`, ...k });
  }
  get key() {
    return this.keys[this.keys.length - 1]!;
  }
  async start() {
    this.server = createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop() {
    this.server.closeAllConnections();
    return new Promise((r) => this.server.close(r));
  }

  idToken(u: IdpUser, nonce?: string): string {
    const now = Math.floor(Date.now() / 1000);
    const m = this.mode;
    const claims: Record<string, unknown> = {
      iss: m === 'wrong-iss' ? 'http://127.0.0.1:1' : this.base,
      sub: m === 'no-sub' ? undefined : u.sub,
      aud:
        m === 'wrong-aud'
          ? 'someone-else'
          : m === 'two-aud-no-azp' || m === 'two-aud-azp'
            ? [this.client_id, 'another-client']
            : this.client_id,
      ...(m === 'two-aud-azp' ? { azp: this.client_id } : m === 'wrong-azp' ? { azp: 'another-client' } : {}),
      iat: m === 'expired' ? now - 900 : m === 'future' ? now + 600 : m === 'old' ? now - 3600 : now,
      exp: m === 'expired' ? now - 600 : m === 'old' ? now + 3600 : now + 300,
      ...(m === 'future' ? { nbf: now + 600 } : {}),
      nonce: m === 'wrong-nonce' ? 'not-the-nonce' : m === 'no-nonce' ? undefined : nonce,
      ...(this.profileInUserinfoOnly ? {} : { email: u.email, preferred_username: u.preferred_username, name: u.name }),
      ...(u.email_verified !== undefined ? { email_verified: u.email_verified } : {}),
      ...(u.groups !== undefined ? { groups: u.groups, roles: ['admin'], is_admin: true } : {}),
      ...(u.amr !== undefined ? { amr: u.amr } : {}),
    };
    const evilJwk = this.evil.publicKey.export({ format: 'jwk' });
    const kid = this.key.kid;
    const header: Record<string, unknown> =
      m === 'alg-none'
        ? { alg: 'none', typ: 'JWT' }
        : m === 'hs256-secret' || m === 'hs256-pub'
          ? { alg: 'HS256', typ: 'JWT', kid }
          : m === 'jwk-header'
            ? { alg: 'RS256', typ: 'JWT', kid: 'evil', jwk: { ...evilJwk, kid: 'evil' } }
            : m === 'jku-header'
              ? { alg: 'RS256', typ: 'JWT', kid: 'evil', jku: `${this.base}/evil-jwks` }
              : { alg: 'RS256', typ: 'JWT', kid };
    const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
    let sig = '';
    if (m === 'hs256-secret') sig = b64u(createHmac('sha256', this.client_secret).update(input).digest());
    else if (m === 'hs256-pub')
      sig = b64u(
        createHmac('sha256', this.key.publicKey.export({ type: 'spki', format: 'pem' }) as string)
          .update(input)
          .digest(),
      );
    else if (m === 'jwk-header' || m === 'jku-header' || m === 'bad-signature')
      sig = b64u(sign('sha256', Buffer.from(input), this.evil.privateKey));
    else if (m !== 'alg-none') sig = b64u(sign('sha256', Buffer.from(input), this.key.privateKey));
    return `${input}.${sig}`;
  }

  private jwks(keys: { kid: string; publicKey: KeyObject }[]) {
    return { keys: keys.map((k) => ({ ...(k.publicKey.export({ format: 'jwk' }) as object), kid: k.kid, alg: 'RS256', use: 'sig' })) };
  }

  async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', this.base);
    this.hits[url.pathname] = (this.hits[url.pathname] ?? 0) + 1;
    const json = (status: number, body: unknown) => (
      res.writeHead(status, { 'content-type': 'application/json' }),
      res.end(JSON.stringify(body))
    );
    let raw = '';
    for await (const c of req) raw += c;
    const oauth = url.pathname.startsWith('/oauth/');
    switch (url.pathname) {
      case '/.well-known/openid-configuration':
        return json(200, {
          issuer: this.mode === 'discovery-other-issuer' ? 'https://elsewhere.example.com' : this.base,
          authorization_endpoint: `${this.base}/authorize`,
          token_endpoint: `${this.base}/token`,
          userinfo_endpoint: `${this.base}/userinfo`,
          jwks_uri: `${this.base}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          // it even says it signs with these: Vigil must still take only an asymmetric signature from the published keys
          id_token_signing_alg_values_supported: ['RS256', 'HS256', 'none'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
          ...(this.mode === 'response-iss' || this.mode === 'response-iss-wrong'
            ? { authorization_response_iss_parameter_supported: true }
            : {}),
        });
      case '/jwks':
        return json(200, this.jwks(this.keys));
      case '/evil-jwks':
        return json(200, this.jwks([{ kid: 'evil', publicKey: this.evil.publicKey }]));
      case '/authorize':
      case '/oauth/authorize': {
        const q = url.searchParams;
        this.lastAuthorize = q;
        const back = q.get('redirect_uri') ?? '';
        // a careful provider: only its client, only a registered address, exactly
        if (q.get('client_id') !== this.client_id || !this.redirect_uris().includes(back))
          return json(400, { error: 'invalid_request', error_description: 'redirect_uri is not registered' });
        const to = new URL(back);
        to.searchParams.set('state', q.get('state') ?? '');
        if (this.mode === 'authorize-error') {
          to.searchParams.set('error', 'access_denied');
          to.searchParams.set('error_description', 'The person said no');
        } else {
          const code = randomBytes(12).toString('hex');
          this.codes.set(code, {
            nonce: q.get('nonce') ?? undefined,
            challenge: q.get('code_challenge') ?? undefined,
            method: q.get('code_challenge_method') ?? undefined,
            redirect_uri: back,
            user: { ...this.user },
            scope: q.get('scope') ?? '',
          });
          to.searchParams.set('code', code);
        }
        if (this.mode === 'response-iss') to.searchParams.set('iss', this.base);
        if (this.mode === 'response-iss-wrong') to.searchParams.set('iss', 'https://attacker.example.com');
        res.writeHead(302, { location: to.href });
        return res.end();
      }
      case '/token':
      case '/oauth/token': {
        const f = new URLSearchParams(raw);
        const authorization = String(req.headers.authorization ?? '');
        this.lastToken = { form: f, authorization };
        if (this.mode === 'redirect-token') {
          res.writeHead(307, { location: `${this.base}/elsewhere` });
          return res.end();
        }
        if (this.mode === 'token-error') return json(400, { error: 'invalid_client', error_description: 'The client is not known here' });
        // the client proves itself: Basic, or id and secret in the form
        const basic = /^Basic (.+)$/.exec(authorization)?.[1];
        const [bid, bsecret] = basic
          ? Buffer.from(basic, 'base64')
              .toString()
              .split(':')
              .map((x) => decodeURIComponent(x.replace(/\+/g, ' ')))
          : [f.get('client_id'), f.get('client_secret')];
        if (bid !== this.client_id || bsecret !== this.client_secret) return json(401, { error: 'invalid_client' });
        const code = f.get('code') ?? '';
        const c = this.codes.get(code);
        // a code works once
        this.codes.delete(code);
        if (!c || f.get('grant_type') !== 'authorization_code') return json(400, { error: 'invalid_grant' });
        if (f.get('redirect_uri') !== c.redirect_uri)
          return json(400, { error: 'invalid_grant', error_description: 'redirect_uri differs' });
        if (
          c.method !== 'S256' ||
          !c.challenge ||
          b64u(
            createHash('sha256')
              .update(f.get('code_verifier') ?? '')
              .digest(),
          ) !== c.challenge
        )
          return json(400, { error: 'invalid_grant', error_description: 'PKCE failed' });
        const at = `at-${randomBytes(18).toString('hex')}`;
        const rt = `rt-${randomBytes(18).toString('hex')}`;
        this.access.set(at, c.user);
        this.issued.push(at, rt);
        if (oauth) return json(200, { access_token: at, token_type: 'bearer', scope: c.scope });
        const id = this.idToken(c.user, c.nonce);
        this.issued.push(id);
        return json(200, {
          access_token: at,
          refresh_token: rt,
          token_type: 'Bearer',
          expires_in: 300,
          ...(this.mode === 'no-id-token' ? {} : { id_token: id }),
        });
      }
      case '/userinfo': {
        const u = this.access.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
        if (!u) return json(401, { error: 'invalid_token' });
        return json(200, {
          sub: this.mode === 'userinfo-other-sub' ? 'someone-else' : u.sub,
          email: u.email,
          preferred_username: u.preferred_username,
          name: u.name,
        });
      }
      case '/oauth/user': {
        const u = this.access.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
        if (!u) return json(401, { message: 'Bad credentials' });
        return json(200, {
          id: u.id,
          login: u.login,
          email: u.email ?? null,
          name: u.name ?? null,
          data: { nested: u.sub },
          site_admin: true,
        });
      }
    }
    json(404, {});
  }
}

export const startFakeIdp = (o: ConstructorParameters<typeof FakeIdp>[0]) => new FakeIdp(o).start();

/** A browser for the tests: a cookie jar for one Vigil, redirects followed by hand. */
export class Browser {
  jar = new Map<string, string>();
  base: string;
  constructor(base: string) {
    this.base = base;
  }
  cookie = () => [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async fetch(path: string, init: RequestInit = {}) {
    const url = path.startsWith('http') ? path : `${this.base}${path}`;
    const mine = url.startsWith(this.base);
    const r = await fetch(url, {
      redirect: 'manual',
      ...init,
      headers: { ...(init.headers as Record<string, string>), ...(mine ? { cookie: this.cookie() } : {}) },
    });
    if (mine)
      for (const sc of r.headers.getSetCookie()) {
        const [kv, ...attrs] = sc.split(';');
        const i = kv!.indexOf('=');
        const k = kv!.slice(0, i).trim();
        const v = kv!.slice(i + 1).trim();
        if (!v || attrs.some((x) => /max-age=0\b/i.test(x.trim()))) this.jar.delete(k);
        else this.jar.set(k, v);
      }
    return r;
  }
  post(path: string, body: unknown) {
    return this.fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }
  async call<T = any>(kind: 'read' | 'write', name: string, params: object = {}): Promise<T> {
    const r = await this.post(`/api/v1/${name}`, params);
    const t = await r.text();
    const d = t ? JSON.parse(t) : null;
    if (!r.ok) throw Object.assign(new Error(`${kind}/${name} ${r.status}: ${d?.error ?? t}`), { status: r.status, code: d?.code });
    return d as T;
  }
  async signIn(username: string, password: string) {
    const r = await this.post('/auth/login', { username, password });
    return { status: r.status, body: (await r.json()) as any };
  }
  /**
   * A whole sign-in through a provider: Vigil's start, the provider, Vigil's callback. Answers where Vigil sent the
   * browser at the end (decoded), and the callback address it came back to.
   */
  async sso(id: string, o: { next?: string; invite?: string; via?: (callback: string) => string } = {}) {
    const q = new URLSearchParams({
      ...(o.next !== undefined ? { next: o.next } : {}),
      ...(o.invite !== undefined ? { invite: o.invite } : {}),
    }).toString();
    const r1 = await this.fetch(`/auth/sso/${id}/start${q ? `?${q}` : ''}`);
    const to = r1.headers.get('location') ?? '';
    if (!/^https?:/.test(to)) return { where: readable(to), callback: '', authorize: to };
    return this.roundTrip(to, o.via);
  }
  /** From the provider's authorize address back to Vigil. */
  async roundTrip(authorize: string, via?: (callback: string) => string) {
    const r2 = await fetch(authorize, { redirect: 'manual' });
    const callback = r2.headers.get('location') ?? '';
    if (!callback) return { where: `provider refused: ${await r2.text()}`, callback: '', authorize };
    const r3 = await this.fetch(via ? via(callback) : callback);
    return { where: readable(r3.headers.get('location')), callback, authorize };
  }
}
