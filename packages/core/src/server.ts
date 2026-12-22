/**
 * The HTTP server: auth, the API, webhooks, the browser socket, the agent socket, and the web app itself.
 */
import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { serveStatic } from '@hono/node-server/serve-static';
import { createAdaptorServer } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { existsSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { join, relative } from 'node:path';
import type { User } from '@vigil/shared';
import { ipBytes, ipInCidrs, normalIp } from '@vigil/shared';
import { asRefusal } from './faults.ts';
import { log } from './log.ts';
import { listen as listenHandshake, plainWords, type Session } from '@vigil/shared/node/handshake';
import { core } from './core.ts';
import { contentSecurityPolicy } from './csp.ts';
import { ApprovalPending, callKind, dispatch, type ApiContext } from './api.ts';
import { acceptOutbound, admitAgent } from './agents.ts';
import {
  HttpError,
  sessionIdOf,
  sessionInfo,
  sessionRestriction,
  sessionToken,
  signedInAt,
  userFromApiKey,
  userFromSession,
} from './users.ts';
import { scimRoutes } from './scim.ts';
import { audit, auditRequest } from './audit.ts';
import { auditRoutes } from './modules/audit.ts';
import { authRoutes } from './auth-routes.ts';
import { handleBrowserSocket } from './ws.ts';
import { webhookRoutes } from './webhooks.ts';
import { githubAppRoutes } from './modules/github-app.ts';
import { ciAuthRoutes } from './modules/ci-trust.ts';
import { serveEntry, serveOpenApi, serveTypeScriptClient } from './public-http.ts';
import { terminalRoutes } from './modules/terminals.ts';
import { volumeRoutes } from './modules/volumes.ts';
import { metricsHandler } from './metrics.ts';
import { vigilSchema } from '@vigil/shared/vigil-schema';
import { markReveal } from './secrets-lock.ts';
import { holdsRevealSomewhere } from './permissions.ts';
import { shareRoutes } from './modules/secret-shares.ts';
import { ownPageRoutes } from './own-pages.ts';
import { docsRoutes } from './docs.ts';
import { mcpRoutes } from './mcp/server.ts';

export const SESSION_COOKIE = 'vigil_session';

/**
 * The proxies Core trusts to name a client's address: the ones it was told (VIGIL_TRUSTED_PROXIES: addresses, CIDR
 * ranges, or `loopback`, comma separated), and loopback whenever Core starts Tailscale Serve in front of itself
 * (VIGIL_TAILSCALE_SERVE=<port>). Serve reaches Core from 127.0.0.1 and sets X-Forwarded-For to the one address it
 * took the connection from (whatever the client sent in that header is dropped), so without it every person on the
 * tailnet is one address: one lockout, one admin network, one line in the audit log.
 */
export const trustedProxies = (): string[] => {
  const named = (process.env.VIGIL_TRUSTED_PROXIES ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  return typeof core?.config.tailscale_serve === 'number' && !named.includes('loopback') ? [...named, 'loopback'] : named;
};
function isTrustedProxy(ip: string, trusted: string[]): boolean {
  if (!ipBytes(ip)) return false;
  const n = normalIp(ip);
  for (const t of trusted) {
    if (t === 'loopback' ? n === '::1' || /^127\./.test(n) : ipInCidrs(n, [t])) return true;
  }
  return false;
}
/**
 * The client's address, from the socket's and the X-Forwarded-For header. The socket's, unless it is a proxy Core was
 * told to trust: then the header's last hop that is not such a proxy, read from the right. A proxy appends the address
 * it saw to whatever the client sent, so only the right end of the list is anyone's word but the client's; the first
 * hop (what Core took before) is whatever a client typed. A hop that is no address ends the walk at the hop after it.
 */
export function clientAddress(socketAddress: string | undefined, forwardedFor: string | undefined): string {
  const sock = normalIp((socketAddress ?? 'unknown').replace(/^::ffff:/, ''));
  const trusted = trustedProxies();
  if (!trusted.length || !isTrustedProxy(sock, trusted)) return sock;
  const hops = (forwardedFor ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  let seen = sock;
  for (let i = hops.length - 1; i >= 0; i--) {
    if (!ipBytes(hops[i]!)) break;
    seen = normalIp(hops[i]!);
    if (!isTrustedProxy(seen, trusted)) break;
  }
  return seen;
}
/**
 * Addresses Core does not trust that named a client in X-Forwarded-For: most often a reverse proxy nobody told Core
 * about, and then everyone behind it is one address to the rate limits, the networks and the audit log. Each is said
 * once in the log and kept for Settings › Diagnostics; a few at most, as anyone who reaches Core can send the header.
 */
const untrusted = new Set<string>();
export const untrustedForwarders = (): string[] => [...untrusted];
function noteForwarder(socketAddress: string | undefined, forwardedFor: string | undefined) {
  if (!forwardedFor || untrusted.size >= 5) return;
  const sock = normalIp((socketAddress ?? '').replace(/^::ffff:/, ''));
  if (!ipBytes(sock) || untrusted.has(sock) || isTrustedProxy(sock, trustedProxies())) return;
  untrusted.add(sock);
  log.warn(
    `${sock} names clients in X-Forwarded-For and Core does not trust it, so everyone who comes through it counts as ${sock}: rate limits lock them out together. If it is your reverse proxy, set VIGIL_TRUSTED_PROXIES=${[...trustedProxies(), sock].join(',')}`,
  );
}
export function clientIp(c: Context): string {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const sock = env?.incoming?.socket?.remoteAddress;
  noteForwarder(sock, c.req.header('x-forwarded-for'));
  return clientAddress(sock, c.req.header('x-forwarded-for'));
}

/**
 * A request carried by the session cookie must come from Vigil's own pages: its Origin (when sent) is the host it
 * was sent to (directly, or through a proxy that says so in X-Forwarded-Host, a header a cross-site page cannot
 * set), the public URL's, or one listed in VIGIL_ALLOWED_ORIGINS.
 */
export function sameOrigin(origin: string | undefined, host: string | undefined, forwardedHost?: string | string[]): boolean {
  if (!origin) return true;
  try {
    const o = new URL(origin);
    const pub = new URL(core.config.public_url);
    const fwd = (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost)?.split(',')[0]?.trim();
    const allowed = (process.env.VIGIL_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    return o.host === host || o.host === fwd || o.host === pub.host || allowed.includes(o.origin);
  } catch {
    return false;
  }
}

/** The bearer token a request carries, if its Authorization header is one (`Basic …` and the like are not). */
export const bearerOf = (c: Context): string | undefined => c.req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];

/**
 * Whether the session cookie is what signs this request in: no API key and no bearer token. Only then is
 * the credential ambient (the browser adds it by itself), so only then must the request come from Vigil's own pages.
 * An Authorization header of another kind (a proxy's Basic sign-in, which a browser also adds by itself) proves
 * nothing to Vigil: the cookie still carries the request, and the origin check still applies.
 */
const carriedByCookie = (c: Context): boolean => !c.req.header('x-api-key') && !bearerOf(c);

/**
 * Who the request is. `restricted: true` also answers for a session that may only enrol a second factor (the policy
 * asks its person for one): only who-am-I, the enrolment routes and signing out say so. Everything else gets nobody.
 */
export function authenticate(c: Context, o: { restricted?: boolean; ci?: boolean } = {}): User | null {
  const key = c.req.header('x-api-key');
  const secret = c.req.header('x-api-secret');
  const ip = clientIp(c);
  if (key) return userFromApiKey(key, secret, ip);
  // `ci`: a CI job's 15-minute credential answers too, and only as a bearer (never from a cookie)
  if (o.ci && bearerOf(c)) return userFromSession(bearerOf(c), { ip, ci: true });
  return userFromSession(bearerOf(c) ?? getCookie(c, SESSION_COOKIE), { ip, restricted: o.restricted });
}

/**
 * A request's body as text, read while it streams and never past `max` bytes: null when it is larger,
 * whether it says so (Content-Length) or not (a chunked body says nothing, and was read whole before).
 */
export async function readBodyText(c: Context, max: number): Promise<string | null> {
  if (Number(c.req.header('content-length') ?? '0') > max) return null;
  const body = c.req.raw.body;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
/** 413, and the connection closed: what is left of the body is not read. */
function tooLarge(c: Context) {
  c.header('Connection', 'close');
  return errorResponse(c, new HttpError(413, { code: 'err.api.tooLarge' }));
}
/** The same bound for routes that read their body themselves (`c.req.json()`): nothing larger reaches them. */
const bodyAtMost = (maxSize: number) => bodyLimit({ maxSize, onError: tooLarge });
/** the largest JSON call (a compose file, a blueprint's YAML, a restore's parameters) */
const API_BODY_MAX = 16 * 1024 * 1024;

/**
 * One cookie of a Cookie header, or undefined. A value that is not valid percent-encoding is no cookie
 * (decodeURIComponent throws on `%%`; in the upgrade handler that stopped Core).
 */
function cookieOf(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** What a request says of itself, for the audit log: its address, its user agent, and how it came. */
export function requestFacts(c: Context): { ip: string; user_agent: string; via: 'ui' | 'api' | 'cli' } {
  const ua = c.req.header('user-agent') ?? '';
  return { ip: clientIp(c), user_agent: ua, via: /^vigil-cli\b/i.test(ua) ? 'cli' : carriedByCookie(c) ? 'ui' : 'api' };
}

/**
 * A new session in this browser. `sign_in` says someone just signed in (the audit log says so); without it the session
 * replaces one the browser already had (a password change ends every session and this browser carries on).
 */
export function issueSession(
  c: Context,
  user: User,
  meta: { method: string; second_factor?: string; sign_in?: boolean; reason?: string; signed_in_at?: number },
) {
  const { ip, user_agent } = requestFacts(c);
  const token = sessionToken(user, {
    method: meta.method,
    second_factor: meta.second_factor,
    ip,
    user_agent,
    reason: meta.reason,
    // only a session that carries another on keeps that one's sign-in time: a sign-in is signed in now
    ...(meta.sign_in ? {} : { signed_in_at: meta.signed_in_at }),
  });
  if (meta.sign_in)
    audit({
      action: 'auth.sign_in.succeeded',
      actor: user,
      credential: sessionIdOf(token),
      target: { type: 'User', id: user.id, name: user.username },
      details: { method: meta.method, second_factor: meta.second_factor ?? '' },
    });
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: core.config.public_url.startsWith('https://'),
    path: '/',
    maxAge: core.config.jwt_ttl_s,
  });
  return token;
}
/** The same person carries on in this browser after every session of theirs ended: a new session, signed in as before. */
/**
 * The same person carries on in this browser after every session of theirs ended: a new session, signed in as before
 * and since when it was before (`signedInAt`: the new session is no fresh sign-in). `before` is what the request's
 * session was, read before it was ended (`sessionBefore`).
 */
export function reissueSession(c: Context, user: User, before: SessionBefore, reason = 'credentials_changed') {
  return issueSession(c, user, {
    method: before.method ?? 'password',
    second_factor: before.second_factor,
    reason,
    // with nothing to carry on from, the new session is as old as a session can be: it proves no recent sign-in
    signed_in_at: before.signed_in_at ?? 1,
  });
}
/**
 * The id of the session the request is signed in with (a cookie or a bearer token of Core's own). None for a request
 * an API key carries: a cookie sent beside a key is not what signed the request in, and proves nothing about it.
 */
export const sessionIdOfRequest = (c: Context): string | undefined =>
  c.req.header('x-api-key') ? undefined : sessionIdOf(bearerOf(c) ?? getCookie(c, SESSION_COOKIE));
/** How a session signed in, and when: what the one that carries on from it keeps. */
export interface SessionBefore {
  method?: string;
  second_factor?: string;
  signed_in_at?: number;
}
/**
 * What the request's session of `user` is now: read before every session of theirs is ended, for the one that will
 * carry on (`reissueSession`). Afterwards the row is over, and says nothing of when its person signed in.
 */
export function sessionBefore(c: Context, user: User): SessionBefore {
  const id = sessionIdOfRequest(c);
  const was = id ? sessionInfo(id) : undefined;
  if (!was || was.user_id !== user.id) return {};
  return { method: was.method, second_factor: was.second_factor, signed_in_at: signedInAt(id, user.id) };
}
export function clearSession(c: Context) {
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

/** What a call that failed answers: its refusal, as faults.ts says any failure (a fault in Core: a fixed message and an id). */
function errorResponse(c: Context, e: unknown) {
  const r = asRefusal(e, c.req.path);
  return c.json(
    r.code ? { error: r.message, code: r.code, ...(r.params ? { params: r.params } : {}) } : { error: r.message },
    r.status as 400,
  );
}

function createApp() {
  const app = new Hono();

  app.onError((e, c) => errorResponse(c, e));

  // every response says what it is and stays out of frames, but those of the origins VIGIL_FRAME_ANCESTORS lists
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    // Only public resources opt into storage. This also covers errors and new API routes.
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
    if (!c.res.headers.has('Referrer-Policy')) c.header('Referrer-Policy', 'same-origin');
    if (!core.config.frame_ancestors.length) c.header('X-Frame-Options', 'DENY');
    // a page that sets its own (Core's own pages: own-pages.ts) keeps it
    // (csp.ts: Core's own origin for scripts, calls and sockets; images from Core and the few hosts it names)
    if (!c.res.headers.get('Content-Security-Policy')) c.header('Content-Security-Policy', contentSecurityPolicy());
    if (core.config.public_url.startsWith('https://')) c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  });

  app.get('/health', (c) => c.json({ ok: true, version: core.config.version }));
  // what signs people in reads small bodies, before anyone is known; a one-off command's is a command
  app.use('/auth/*', bodyAtMost(256 * 1024));
  app.use('/terminal/*', bodyAtMost(1024 * 1024));
  app.use('/auth/*', (c, next) => auditRequest(requestFacts(c), next));
  app.route('/auth/github-app', githubAppRoutes());
  // a CI job's OIDC token for a 15-minute credential, and the key its values are sealed to (modules/ci-trust.ts)
  app.route('/auth/ci', ciAuthRoutes());
  app.route('/auth', authRoutes());
  app.route('/listener', webhookRoutes());
  app.route('/terminal', terminalRoutes());
  app.route('/volume-data', volumeRoutes());
  // an audit export's file, for the admin or auditor who made it (modules/audit.ts)
  app.route('/audit-export', auditRoutes());
  // a share link's one view, and the page that asks for it (modules/secret-shares.ts)
  app.route('/share', shareRoutes());
  // the files Core's own pages are made of (own-pages.ts: the share page, the GitHub App hand-over)
  app.route('/own-pages', ownPageRoutes());
  // SCIM 2.0 for an identity provider's provisioning (scim.ts): its own bearer tokens, good for nothing else
  app.use('/scim/*', bodyAtMost(1024 * 1024));
  app.route('/scim/v2', scimRoutes());
  app.get('/openapi.json', serveOpenApi());
  app.get('/vigil-client.ts', serveTypeScriptClient(join(core.config.web_dir, 'vigil-client.ts')));
  // shapes only (no data): public, kept by browsers and editors for an hour
  app.get('/schema/vigil.json', (c) => {
    c.header('Cache-Control', 'public, max-age=3600');
    c.header('Access-Control-Allow-Origin', '*');
    return c.json(vigilSchema());
  });
  // Prometheus text for a bearer of VIGIL_METRICS_TOKEN; off without one (metrics.ts)
  app.get('/metrics', (c) => metricsHandler(c));
  // the user documentation, built from docs/site (docs.ts)
  docsRoutes(app, core.config.docs_dir);
  // the MCP server (Streamable HTTP) for AI clients, with an API key (mcp/server.ts)
  app.route('/mcp', mcpRoutes());

  // one route for every call: POST /api/v1/<Name>, the body its params; the kind (read, write, execute) is the call's
  const api = async (c: Context, name: string) => {
    // the one route a CI job's credential is somebody on (api.ts then lets it make only a CI job's calls)
    const user = authenticate(c, { ci: true });
    if (!user) {
      // a session that may only set up two-step sign-in is told so (the page then shows only that)
      if (!c.req.header('x-api-key') && sessionRestriction(bearerOf(c) ?? getCookie(c, SESSION_COOKIE)))
        return errorResponse(c, new HttpError(403, { code: 'err.policy.setUpTwoStepFirst' }));
      return errorResponse(c, new HttpError(401, { code: 'err.authRoutes.signInFirst' }));
    }
    // cookie-carried calls from another site are refused (API keys and bearer tokens are not ambient)
    const viaCookie = carriedByCookie(c);
    if (viaCookie && !sameOrigin(c.req.header('origin'), c.req.header('host'), c.req.header('x-forwarded-host'))) {
      return errorResponse(c, new HttpError(403, { code: 'err.api.crossSite' }));
    }
    const kind = callKind(name);
    if (!kind) return errorResponse(c, new HttpError(404, { code: 'err.api.unknownCall', params: { name } }));
    // a person's own marks (the updates they have seen, what they opened last, the colours they wear) are not config:
    // never blocked
    const personal =
      kind === 'write' &&
      (name === 'SetLastSeenActivity' || name === 'NoteRecentlyViewed' || name === 'SetUserAppearance' || name === 'SetUserLanguage');
    if (kind !== 'read' && core.config.read_only_ui && !c.req.header('x-api-key') && !user.admin && !personal)
      return errorResponse(c, new HttpError(403, { code: 'err.api.readOnlyUi' }));
    const text = await readBodyText(c, API_BODY_MAX);
    if (text === null) return tooLarge(c);
    // cookie-carried calls must be JSON (a form post from another page is not), whatever the body says of its length
    if (!c.req.header('x-api-key') && !(c.req.header('content-type') ?? '').includes('application/json') && text.length > 0) {
      return errorResponse(c, new HttpError(415, { code: 'err.api.sendJson' }));
    }
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      return errorResponse(c, new HttpError(400, { code: 'err.api.bodyNotJson' }));
    }
    // `null`, a number or a list is no call
    if (body === null || typeof body !== 'object' || Array.isArray(body))
      return errorResponse(c, new HttpError(400, { code: 'err.api.bodyNotObject' }));
    const params = body;
    const apiKey = c.req.header('x-api-key');
    const credential = apiKey ? `key:${apiKey}` : (bearerOf(c) ?? getCookie(c, SESSION_COOKIE));
    const ctx: ApiContext = { user, ip: clientIp(c), session: viaCookie ? getCookie(c, SESSION_COOKIE) : undefined, credential };
    // an admin who proved the secrets password with this credential sees secrets until the grant runs out
    markReveal(user, credential, () => holdsRevealSomewhere(user));
    try {
      // what the call writes to the audit log says where it came from, and with which session or key (never a token)
      const facts = requestFacts(c);
      const r = await auditRequest({ ...facts, credential: apiKey ?? sessionIdOf(credential) }, () => dispatch(kind, name, params, ctx));
      return c.json((r ?? null) as object);
    } catch (e) {
      // approvals: nothing ran, a request waits (202 Accepted, with the request; never a run)
      if (e instanceof ApprovalPending)
        return c.json({ approval_request: e.request, message: e.message, code: e.code, params: e.params }, 202);
      return errorResponse(c, e);
    }
  };
  app.post('/api/v1/:name', (c) => api(c, c.req.param('name')));

  // the web app: hashed assets cached for ever, index.html never
  const web = core.config.web_dir;
  if (existsSync(join(web, 'index.html'))) {
    const root = relative(process.cwd(), web) || '.';
    app.use('/assets/*', async (c, next) => {
      await next();
      if (c.res.status === 200) c.header('Cache-Control', 'public, max-age=31536000, immutable');
    });
    // the app as an installable app (docs: Installing Vigil as an app): the service worker is checked on every visit
    // (never cached: a new build's worker must be seen at once), the manifest and the icons for a day
    app.use('/sw.js', async (c, next) => {
      await next();
      if (c.res.status !== 200) return;
      c.header('Content-Type', 'text/javascript; charset=utf-8');
      c.header('Cache-Control', 'no-cache, no-store, must-revalidate');
      c.header('Service-Worker-Allowed', '/');
    });
    app.use('/manifest.webmanifest', async (c, next) => {
      await next();
      if (c.res.status !== 200) return;
      c.header('Content-Type', 'application/manifest+json; charset=utf-8');
      c.header('Cache-Control', 'public, max-age=86400');
    });
    app.use('/icons/*', async (c, next) => {
      await next();
      if (c.res.status === 200) c.header('Cache-Control', 'public, max-age=86400');
    });
    const index = serveEntry(join(web, 'index.html'), 'text/html');
    app.get('/', index);
    app.get('/index.html', index);
    app.get('/boot.js', serveEntry(join(web, 'boot.js'), 'text/javascript'));
    app.use('/*', serveStatic({ root, precompressed: true }));
    // A reference to an old build must never become an immutable copy of the app shell.
    app.get('/assets/*', (c) => c.notFound());
    app.get('*', index);
  } else {
    app.get('/', (c) => c.text(`Vigil Core ${core.config.version}. The web app is not built (looked in ${web}).`));
  }
  return app;
}

/** Agent sockets that have not proven a key Core knows (or an onboarding key), at once. */
const UNPROVEN_AGENT_SOCKETS = 64;
let unproven = 0;

export function startServer() {
  const app = createApp();
  const server = createAdaptorServer({ fetch: app.fetch });
  const browser = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  const agents = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });

  // nothing a client sends in an upgrade request may throw here: an exception in this handler is nobody's
  // to catch, and stopped Core (a cookie that is not valid percent-encoding, the path `//`)
  server.on('upgrade', (req, socket, head) => {
    try {
      upgrade(req, socket, head);
    } catch {
      socket.destroy();
    }
  });
  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = { pathname: (req.url ?? '/').split(/[?#]/)[0] };
    if (url.pathname === '/ws') {
      const header = (h: string | string[] | undefined) => (Array.isArray(h) ? h[0] : h);
      const key = header(req.headers['x-api-key']);
      const viaKey = !!key;
      const session = viaKey ? undefined : cookieOf(req.headers.cookie, SESSION_COOKIE);
      const forwardedFor = header(req.headers['x-forwarded-for']);
      noteForwarder(req.socket.remoteAddress, forwardedFor);
      const ip = clientAddress(req.socket.remoteAddress, forwardedFor);
      const user = viaKey ? userFromApiKey(key, header(req.headers['x-api-secret']), ip) : userFromSession(session, { ip });
      if (!viaKey && !sameOrigin(req.headers.origin, req.headers.host, req.headers['x-forwarded-host'])) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!user) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      browser.handleUpgrade(req, socket, head, (ws) => handleBrowserSocket(ws, user, session, ip));
      return;
    }
    if (url.pathname === '/agent/ws') {
      // an agent is no browser; a request that names an Origin is a page, refused before the handshake (as
      // an agent's own listener refuses one)
      if (req.headers.origin !== undefined) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      // sockets that have proven nothing are few at a time; the rest are told to come back
      if (unproven >= UNPROVEN_AGENT_SOCKETS) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      agents.handleUpgrade(req, socket, head, async (ws) => {
        // a frame that is not WebSocket makes ws emit 'error'; unheard, that ended Core
        ws.on('error', () => {});
        let counted = true;
        unproven++;
        const proven = () => {
          if (counted) unproven--;
          counted = false;
        };
        ws.on('close', proven);
        try {
          let admitted: Awaited<ReturnType<typeof admitAgent>> | null = null;
          const opened = Promise.withResolvers<Session>();
          // awaited below; a handshake that fails is answered there
          opened.promise.catch(() => {});
          let enrolTimer: ReturnType<typeof setTimeout> | undefined;
          let asked = false;
          const session = await listenHandshake(ws as never, core.identity, {
            role: 'core',
            version: core.config.version,
            admit: async (hello) => {
              if (hello.role !== 'agent') return { ok: false, reason: 'Only agents connect here' };
              admitted = await admitAgent(hello);
              if (admitted.ok) return { ok: true, server_id: admitted.server.name, handlers: {} };
              if (!admitted.enroll) return admitted;
              // its key is proven and unknown, and it says it holds an onboarding key: it sends that key now,
              // sealed, to a Core that has proven its own. One try, a few seconds, small messages; nothing else is served.
              enrolTimer = setTimeout(() => ws.close(4003, 'no onboarding key came'), 15_000);
              return {
                ok: true,
                enroll: true,
                handlers: {
                  'agent.enroll': async (p: { onboarding_key?: unknown }) => {
                    if (asked) throw new Error('One onboarding key a connection');
                    asked = true;
                    clearTimeout(enrolTimer);
                    const key = typeof p?.onboarding_key === 'string' && p.onboarding_key.length <= 512 ? p.onboarding_key : '';
                    const a = key
                      ? await admitAgent({ ...hello, enroll: false }, key)
                      : { ok: false as const, reason: 'The onboarding key is not valid' };
                    if (!a.ok) {
                      log.info(`Refused an agent: ${plainWords(a.reason)}`);
                      // after the answer has gone
                      setTimeout(() => ws.close(4003, 'refused'), 100);
                      throw new Error(a.reason);
                    }
                    const s = await opened.promise;
                    s.peer.setHandlers({});
                    // admitted: its messages may now be a deploy's size
                    s.lift();
                    proven();
                    acceptOutbound(a.server, s, ws);
                    log.info(`Agent ${a.server.name} connected (outbound, enrolled)`);
                    return { server_id: a.server.name };
                  },
                },
              };
            },
          });
          opened.resolve(session);
          const a = admitted as Awaited<ReturnType<typeof admitAgent>> | null;
          if (a?.ok) {
            proven();
            acceptOutbound(a.server, session, ws);
            log.info(`Agent ${a.server.name} connected (outbound)`);
          }
          ws.on('close', () => clearTimeout(enrolTimer));
        } catch (e) {
          log.info(`Refused an agent: ${plainWords((e as Error).message)}`);
          try {
            ws.close(4003, 'refused');
          } catch {
            // the socket is already gone
          }
          // a peer that never answers the close is not waited for
          setTimeout(() => ws.terminate(), 2000).unref();
        }
      });
      return;
    }
    socket.destroy();
  };

  const failed = (e: Error) => {
    log.error(`Core did not start: it cannot listen on VIGIL_BIND ${core.config.bind}, VIGIL_PORT ${core.config.port}: ${e.message}`);
    process.exit(1);
  };
  server.once('error', failed);
  server.listen(core.config.port, core.config.bind, () => {
    server.off('error', failed);
    log.info(`Vigil Core ${core.config.version} on http://${core.config.bind}:${core.config.port}`);
  });
  return server;
}
