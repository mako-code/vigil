/**
 * A Docker Registry v2 stand-in for tests (never a real registry): `GET /v2/<repo>/tags/list` with token auth from its
 * own realm, pages with Link headers, and private repositories behind a login. It records what it was asked (and with
 * which Authorization), so tests can say where a login went.
 *
 *   const r = await fakeRegistry({ repos: { 'g1/app': ['1.9.0', '1.10.0'] }, private: { 'g1/secret': ['1.0'] } });
 *   r.host            // 127.0.0.1:PORT
 *   r.seen            // [{ path, auth }]
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeRegistry {
  host: string;
  port: number;
  repos: Record<string, string[]>;
  seen: { path: string; auth?: string }[];
  /** tags per page (the registry's own cap, whatever n asks) */
  pageSize: number;
  /** what the 401 names as the token realm (default: this registry's /token) */
  realm?: string;
  /** 'bearer' (default), 'basic' (the login itself), or 'none' */
  scheme: 'bearer' | 'basic' | 'none';
  /** answer the tag list with a redirect instead */
  redirect?: string;
  /** a next page on another origin */
  foreignNext?: string;
  close(): Promise<void>;
}

const USER = 'g1-user';
const PASS = 'g1-token-not-a-secret';
export const FAKE_LOGIN = { username: USER, token: PASS };
const basic = `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`;

export async function fakeRegistry(
  o: { repos?: Record<string, string[]>; private?: Record<string, string[]>; pageSize?: number; port?: number } = {},
): Promise<FakeRegistry> {
  const priv = new Set(Object.keys(o.private ?? {}));
  const reg: FakeRegistry = {
    host: '',
    port: 0,
    repos: { ...(o.repos ?? {}), ...(o.private ?? {}) },
    seen: [],
    pageSize: o.pageSize ?? 1000,
    scheme: 'bearer',
    close: () => new Promise((r) => server.close(() => r())),
  };
  const tokens = new Map<string, string>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const auth = req.headers.authorization;
    reg.seen.push({ path: `${url.pathname}${url.search}`, auth });
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/token') {
      const scope = url.searchParams.get('scope') ?? '';
      const repo = /^repository:([^:]+):pull$/.exec(scope)?.[1] ?? '';
      if (priv.has(repo) && auth !== basic) return json(401, { errors: [{ code: 'UNAUTHORIZED' }] });
      const t = `tok-${Math.random().toString(36).slice(2)}`;
      tokens.set(t, repo);
      return json(200, { token: t });
    }
    const m = /^\/v2\/(.+)\/tags\/list$/.exec(url.pathname);
    if (!m) return json(404, { errors: [{ code: 'NOT_FOUND' }] });
    const repo = m[1]!;
    if (reg.scheme === 'bearer') {
      const t = auth?.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!t || tokens.get(t) !== repo) {
        return json(
          401,
          { errors: [{ code: 'UNAUTHORIZED' }] },
          {
            'www-authenticate': `Bearer realm="${reg.realm ?? `http://${reg.host}/token`}",service="fake-registry",scope="repository:${repo}:pull"`,
          },
        );
      }
    } else if (reg.scheme === 'basic' && auth !== basic) {
      return json(401, { errors: [{ code: 'UNAUTHORIZED' }] }, { 'www-authenticate': 'Basic realm="fake-registry"' });
    }
    if (reg.redirect) {
      res.writeHead(307, { location: reg.redirect });
      return res.end();
    }
    const all = reg.repos[repo];
    if (!all) return json(404, { errors: [{ code: 'NAME_UNKNOWN' }] });
    const sorted = [...all].sort();
    const last = url.searchParams.get('last');
    const from = last ? sorted.findIndex((t) => t > last) : 0;
    const n = Math.min(Number(url.searchParams.get('n')) || 100, reg.pageSize);
    const page = from < 0 ? [] : sorted.slice(from, from + n);
    const more = from >= 0 && from + n < sorted.length;
    const headers: Record<string, string> = {};
    if (more)
      headers.link = reg.foreignNext
        ? `<${reg.foreignNext}>; rel="next"`
        : `</v2/${repo}/tags/list?n=${n}&last=${encodeURIComponent(page[page.length - 1]!)}>; rel="next"`;
    return json(200, { name: repo, tags: page }, headers);
  });
  // a fixed port when a Core started elsewhere must list it (VIGIL_REGISTRY_ALLOW: a private registry is read only then)
  await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', () => r()));
  reg.port = (server.address() as AddressInfo).port;
  reg.host = `127.0.0.1:${reg.port}`;
  return reg;
}
