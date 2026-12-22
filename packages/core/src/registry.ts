/**
 * A repository's tags, read from its registry by Core (Docker Registry HTTP API v2, `GET /v2/<repo>/tags/list`), for
 * update rules that follow newer tags. Docker Hub, ghcr.io and any v2 registry: an anonymous or account token from
 * the realm the registry names (Bearer), or the account's login (Basic).
 *
 * Where it goes and what it sends:
 *   - every host (the registry, its token realm, each next page) passes the address guard (probe.ts
 *     guardHost) and the connection goes to the address that was checked (a DNS answer that changes in between never
 *     matters); redirects are never followed;
 *   - public addresses only (guardHost publicOnly: no loopback, private, CGNAT or metadata address in any
 *     form), unless an admin trusts the host: the host of a registry account (made by an admin, or in Core's config) may
 *     be private, over https; a host[:port] in VIGIL_REGISTRY_ALLOW may be private and plain http (a LAN registry);
 *   - https, except a host listed in VIGIL_REGISTRY_ALLOW;
 *   - a token realm is asked only on the registry's own host, a host in VIGIL_REGISTRY_ALLOW, or a public address,
 *     with a plain GET that carries `service` and `scope` only (whatever else the registry put in the address is
 *     dropped);
 *   - an account's login goes to a realm only on the registry's own host or a known pair (registry-1.docker.io and
 *     auth.docker.io, registry.gitlab.com and gitlab.com); elsewhere the token request is anonymous. A realm's token
 *     goes only to the registry that named it (and its own next pages);
 *   - a page is read up to 4 MB, at most MAX_PAGES pages and MAX_TAGS tags (`truncated` says so); each request has
 *     20 s in all, a whole tag list 60 s.
 * Nothing it reads leaves this function but tag names.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { createHash } from 'node:crypto';
import type { RegistryAuth } from '@vigil/shared';
import { splitImageRef } from '@vigil/shared';
import { guardHost } from './probe.ts';
import { PassedOn } from './passed-on.ts';

const PAGE_SIZE = 1000;
export const MAX_PAGES = 10;
const MAX_TAGS = 10_000;
const BODY_MAX = 4 * 1024 * 1024;
/** one request, start to end (an answer that drips counts as one that never came) */
const REQUEST_MS = 20_000;
/** a whole tag list, every page and token request in it */
const LIST_MS = 60_000;
/** how long a tag list is reused: 5 minutes (VIGIL_REGISTRY_CACHE_S for tests), half a minute for a check by hand */
const CACHE_MS = Math.max(1, Number(process.env.VIGIL_REGISTRY_CACHE_S) || 300) * 1000;
const FRESH_MS = Math.min(30_000, CACHE_MS);

export class RegistryError extends PassedOn {}

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/**
 * The registry hosts an admin trusts (Core fills these at start from its config and its registry
 * accounts; tests set them). Hosts are compared as an address writes them: `host[:port]`, lower case, the port left
 * out when it is the scheme's own.
 */
export const registryTrust = {
  /** VIGIL_REGISTRY_ALLOW: may be private, and may be asked over plain http */
  allow: [] as string[],
  /** the domains of the registry accounts (an admin makes them; Core's config names some): may be private, https only */
  accountHosts: (): string[] => [],
};
const hostKey = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/:443$|:80$/, '');
const allowListed = (host: string) => registryTrust.allow.some((x) => hostKey(x) === hostKey(host));
/** the registry host an account's domain names (docker.io's registry is registry-1.docker.io) */
const accountHost = (host: string) =>
  registryTrust
    .accountHosts()
    .some((d) => hostKey(d === 'docker.io' ? 'registry-1.docker.io' : d) === hostKey(host) || hostKey(d) === hostKey(host));
/** How far Core trusts a host: listed (private and http allowed), an account's (private allowed), or public only. */
export function trustOf(host: string): 'listed' | 'account' | 'public' {
  return allowListed(host) ? 'listed' : accountHost(host) ? 'account' : 'public';
}

/** One GET to a guarded address. Never follows a redirect; reads at most BODY_MAX; done by `deadline` or refused. */
async function get(
  url: URL,
  headers: Record<string, string>,
  o: { deadline: number; trust: 'listed' | 'account' | 'public' },
): Promise<Answer> {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new RegistryError(`Not an http(s) address: ${url.protocol}`);
  if (url.protocol === 'http:' && o.trust !== 'listed')
    throw new RegistryError(`${url.host} is asked over https only: list it in VIGIL_REGISTRY_ALLOW for plain http`);
  const left = Math.min(REQUEST_MS, o.deadline - Date.now());
  if (left <= 0) throw new RegistryError(`The tag list took over ${LIST_MS / 1000} s: Vigil stopped asking ${url.host}`);
  let target: { address: string; family: 4 | 6 };
  try {
    target = await guardHost(url.hostname, { publicOnly: o.trust === 'public' });
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code) throw new RegistryError(`${url.hostname} is not in DNS (${code})`);
    const why = (e as Error).message;
    // a private registry is the admin's to allow; metadata and link-local addresses never are
    const privateOne = o.trust === 'public' && !/link-local|metadata|multicast|unspecified|could not be read/i.test(why);
    throw new RegistryError(
      `${url.hostname} is ${why}: Vigil asks nothing there${privateOne ? `. To read a registry on your network, add a registry account for ${url.host} or list it in VIGIL_REGISTRY_ALLOW` : ''}`,
    );
  }
  const secure = url.protocol === 'https:';
  return new Promise<Answer>((resolve, reject) => {
    let done = false;
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      f();
    };
    const req = (secure ? https : http).request(
      {
        method: 'GET',
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        headers: { 'user-agent': 'vigil-registry/1', accept: 'application/json', ...headers },
        agent: false,
        lookup: ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          o?.all ? cb(null, [{ address: target.address, family: target.family }]) : cb(null, target.address, target.family)) as never,
        ...(secure ? { servername: net.isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > BODY_MAX) {
            req.destroy();
            finish(() => reject(new RegistryError(`${url.host} answered with more than ${BODY_MAX / 1024 / 1024} MB`)));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () =>
          finish(() => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })),
        );
        res.on('error', (e) => finish(() => reject(e instanceof RegistryError ? e : new RegistryError(`${url.host}: ${e.message}`))));
      },
    );
    // the whole request, not only the time between two bytes
    const timer = setTimeout(() => {
      req.destroy();
      finish(() => reject(new RegistryError(`${url.host} did not answer in ${Math.round(left / 1000)} s`)));
    }, left);
    req.on('error', (e) =>
      finish(() =>
        reject(
          e instanceof RegistryError
            ? e
            : new RegistryError(`Could not reach ${url.host}: ${(e as NodeJS.ErrnoException).code ?? e.message}`),
        ),
      ),
    );
    req.end();
  });
}

/** A WWW-Authenticate challenge: its scheme and its parameters. */
export function parseChallenge(h: string | string[] | undefined): { scheme: string; params: Record<string, string> } | null {
  const v = Array.isArray(h) ? h[0] : h;
  if (!v || v.length > 2000) return null;
  const m = /^\s*(\w+)\s*(.*)$/.exec(v);
  if (!m) return null;
  const params: Record<string, string> = {};
  for (const p of m[2]!.matchAll(/(?<!\w)(\w+)\s*=\s*(?:"([^"]*)"|([^,\s]*))/g)) params[p[1]!.toLowerCase()] = p[2] ?? p[3] ?? '';
  return { scheme: m[1]!.toLowerCase(), params };
}

/**
 * Registries whose token service lives on another host of the same operator. Nothing else is guessed
 * from a name (the "last two labels" rule took `x.co.uk` → `evil.co.uk` and one Azure tenant → another).
 */
const REALM_PAIRS: [string, string][] = [
  ['registry-1.docker.io', 'auth.docker.io'],
  ['registry.gitlab.com', 'gitlab.com'],
];
/** Whether a login for `registry` may go to `realm`: the same host (and port), or a known pair. */
export function realmMayHaveLogin(registryHost: string, realmHost: string): boolean {
  const a = hostKey(registryHost);
  const b = hostKey(realmHost);
  if (a === b) return true;
  return REALM_PAIRS.some(([r, t]) => a === r && b === t);
}

/** The next page a Link header names, on the same registry, or undefined. */
export function nextPage(link: string | string[] | undefined, at: URL): URL | undefined {
  const v = Array.isArray(link) ? link.join(',') : link;
  if (!v) return undefined;
  const m = /<([^<>]{1,2000})>\s*;\s*rel="?next"?/i.exec(v);
  if (!m) return undefined;
  let u: URL;
  try {
    u = new URL(m[1]!, at);
  } catch {
    return undefined;
  }
  if (u.origin !== at.origin || !u.pathname.startsWith('/v2/')) return undefined;
  return u;
}

const cache = new Map<string, { at: number; tags: string[]; truncated: boolean }>();
/** hosts in VIGIL_REGISTRY_ALLOW that answered only over plain http */
const plainHosts = new Set<string>();
export const clearTagCache = () => (cache.clear(), plainHosts.clear());

/**
 * Every tag of an image's repository (as many as the caps allow). `auth` is the registry account's login, when the
 * image names one; its token is used only as described above.
 */
export async function listTags(
  image: string,
  auth?: RegistryAuth,
  o: { fresh?: boolean } = {},
): Promise<{ tags: string[]; truncated: boolean }> {
  const ref = splitImageRef(image);
  if (!ref) throw new RegistryError(`${image} is not an image reference`);
  const host = ref.domain === 'docker.io' ? 'registry-1.docker.io' : ref.domain;
  const login = auth?.username && auth.token ? { user: auth.username, token: auth.token } : undefined;
  const key = `${host}/${ref.repository}|${login?.user ?? ''}`;
  const hit = cache.get(key);
  // a check asked by hand reads again unless the list is under half a minute old (a click never floods the registry)
  if (hit && Date.now() - hit.at < (o.fresh ? FRESH_MS : CACHE_MS)) return { tags: hit.tags, truncated: hit.truncated };
  const trust = trustOf(host);
  // a host in VIGIL_REGISTRY_ALLOW is asked over https first and over plain http when https cannot be spoken there
  // (as Docker treats an insecure registry); every other host over https only
  const scheme = trust === 'listed' && plainHosts.has(hostKey(host)) ? 'http' : 'https';
  let url: URL | undefined = new URL(`${scheme}://${host}/v2/${ref.repository}/tags/list?n=${PAGE_SIZE}`);
  const deadline = Date.now() + LIST_MS;
  let authz: string | undefined;
  const tags: string[] = [];
  let truncated = false;
  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES || tags.length >= MAX_TAGS) {
      truncated = true;
      break;
    }
    let a: Answer;
    try {
      a = await get(url, authz ? { authorization: authz } : {}, { deadline, trust });
    } catch (e) {
      if (!(page === 0 && trust === 'listed' && url.protocol === 'https:' && /^Could not reach/.test((e as Error).message))) throw e;
      plainHosts.add(hostKey(host));
      url = new URL(url.href.replace(/^https:/, 'http:'));
      a = await get(url, {}, { deadline, trust });
    }
    if (a.status === 401) {
      authz = await authorize(a, url, ref.repository, login, deadline);
      a = await get(url, { authorization: authz }, { deadline, trust });
    }
    if (a.status === 401 || a.status === 403)
      throw new RegistryError(
        `${ref.domain} refused to list the tags of ${ref.repository}${login ? ` with the account ${login.user}` : ' without an account: pick the registry account in its settings'}`,
      );
    if (a.status === 404) throw new RegistryError(`${ref.domain} has no repository ${ref.repository}`);
    if (a.status === 429) throw new RegistryError(`${ref.domain} asked Vigil to slow down (429): it checks again later`);
    if (a.status >= 300 && a.status < 400)
      throw new RegistryError(`${ref.domain} answered with a redirect (${a.status}), which Vigil does not follow`);
    if (a.status !== 200) throw new RegistryError(`${ref.domain} answered ${a.status} to the tag list of ${ref.repository}`);
    let body: { tags?: unknown };
    try {
      body = JSON.parse(a.body);
    } catch {
      throw new RegistryError(`${ref.domain}'s tag list of ${ref.repository} is not JSON`);
    }
    for (const t of Array.isArray(body.tags) ? body.tags : []) {
      if (typeof t !== 'string' || t.length > 128) continue;
      if (tags.length >= MAX_TAGS) {
        truncated = true;
        break;
      }
      tags.push(t);
    }
    url = nextPage(a.headers.link, url);
  }
  cache.set(key, { at: Date.now(), tags, truncated });
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return { tags, truncated };
}

/** The Authorization header a 401 asks for: a token from the realm (Bearer), or the login itself (Basic). */
async function authorize(
  a: Answer,
  at: URL,
  repository: string,
  login: { user: string; token: string } | undefined,
  deadline: number,
): Promise<string> {
  const host = at.host;
  const ch = parseChallenge(a.headers['www-authenticate']);
  const basic = login ? `Basic ${Buffer.from(`${login.user}:${login.token}`).toString('base64')}` : undefined;
  if (ch?.scheme === 'basic') {
    if (!basic) throw new RegistryError(`${host} asks for a login: pick the registry account in its settings`);
    return basic;
  }
  if (ch?.scheme !== 'bearer' || !ch.params.realm) throw new RegistryError(`${host} asked for a login Vigil does not speak`);
  let named: URL;
  try {
    named = new URL(ch.params.realm);
  } catch {
    throw new RegistryError(`${host} named a token address that is not one`);
  }
  if (named.username || named.password) throw new RegistryError(`${host} named a token address with a login in it`);
  // the path the registry named, with service and scope only (whatever else it put there is dropped)
  const realm = new URL(`${named.protocol}//${named.host}${named.pathname}`);
  if (ch.params.service) realm.searchParams.set('service', ch.params.service);
  // the scope is this repository's pull, whatever the challenge says
  realm.searchParams.set('scope', `repository:${repository}:pull`);
  // its own host is as trusted as the registry; another one only when an operator listed it, else a public address
  const trust = hostKey(realm.host) === hostKey(host) ? trustOf(host) : allowListed(realm.host) ? 'listed' : 'public';
  const send: Record<string, string> = basic && realmMayHaveLogin(host, realm.host) ? { authorization: basic } : {};
  const t = await get(realm, send, { deadline, trust });
  // too many requests, or a token service that is down, says nothing of the repository or the account
  if (t.status === 429) throw new RegistryError(`${realm.host} asked Vigil to slow down (429): it checks again later`);
  if (t.status >= 500) throw new RegistryError(`${realm.host} gave no token for ${repository}: it answered ${t.status}`);
  if (t.status !== 200)
    throw new RegistryError(
      `${realm.host} gave no token for ${repository} (${t.status})${login ? '' : ': the repository may be private, pick its registry account'}`,
    );
  let tok: { token?: unknown; access_token?: unknown };
  try {
    tok = JSON.parse(t.body);
  } catch {
    throw new RegistryError(`${realm.host}'s token answer is not JSON`);
  }
  const token = typeof tok.token === 'string' ? tok.token : typeof tok.access_token === 'string' ? tok.access_token : '';
  if (!token || token.length > 16_384 || /[\r\n]/.test(token)) throw new RegistryError(`${realm.host} gave no usable token`);
  return `Bearer ${token}`;
}

// ------------------------------------------------------------------ manifests and blobs (Vigil's own release channel)
const MANIFEST_ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

/**
 * One repository of a registry, read the way listTags reads one (the same guard, trust and token rules), for the
 * manifests and blobs a signature check needs. Used for Vigil's own release channel (modules/upgrades.ts).
 */
export function repositoryReader(image: string, auth?: RegistryAuth) {
  const ref = splitImageRef(image);
  if (!ref) throw new RegistryError(`${image} is not an image reference`);
  const host = ref.domain === 'docker.io' ? 'registry-1.docker.io' : ref.domain;
  const login = auth?.username && auth.token ? { user: auth.username, token: auth.token } : undefined;
  const trust = trustOf(host);
  let authz: string | undefined;
  const base = () => `${trust === 'listed' && plainHosts.has(hostKey(host)) ? 'http' : 'https'}://${host}/v2/${ref.repository}`;
  const ask = async (path: string, headers: Record<string, string> = {}): Promise<Answer> => {
    const deadline = Date.now() + LIST_MS;
    let url = new URL(`${base()}${path}`);
    let a: Answer;
    try {
      a = await get(url, { ...headers, ...(authz ? { authorization: authz } : {}) }, { deadline, trust });
    } catch (e) {
      if (!(trust === 'listed' && url.protocol === 'https:' && /^Could not reach/.test((e as Error).message))) throw e;
      plainHosts.add(hostKey(host));
      url = new URL(`${base()}${path}`);
      a = await get(url, headers, { deadline, trust });
    }
    if (a.status === 401) {
      authz = await authorize(a, url, ref.repository, login, deadline);
      a = await get(url, { ...headers, authorization: authz }, { deadline, trust });
    }
    // a blob is often served from the registry's storage elsewhere: one redirect, to a public https address, with no login
    if ((a.status === 307 || a.status === 302 || a.status === 303) && path.startsWith('/blobs/')) {
      const loc = a.headers.location;
      const to = typeof loc === 'string' ? new URL(loc, url) : undefined;
      if (!to || to.protocol !== 'https:') throw new RegistryError(`${ref.domain} sent a blob elsewhere, not over https`);
      a = await get(to, {}, { deadline, trust: 'public' });
    }
    if (a.status === 401 || a.status === 403)
      throw new RegistryError(
        `${ref.domain} refused to show ${ref.repository}${login ? ` to the account ${login.user}` : ' without an account'}`,
      );
    if (a.status === 429) throw new RegistryError(`${ref.domain} asked Vigil to slow down (429)`);
    return a;
  };
  const manifest = async (r: string): Promise<{ digest: string; body: any } | undefined> => {
    const a = await ask(`/manifests/${encodeURIComponent(r).replace(/%3A/g, ':')}`, { accept: MANIFEST_ACCEPT });
    if (a.status === 404) return undefined;
    if (a.status !== 200) throw new RegistryError(`${ref.domain} answered ${a.status} for ${ref.repository}:${r}`);
    // the digest is what Vigil computes of what it was given, never what the registry says it is
    const digest = `sha256:${createHash('sha256').update(a.body, 'utf8').digest('hex')}`;
    if (r.startsWith('sha256:') && r !== digest)
      throw new RegistryError(`${ref.domain} gave a manifest for ${r} whose digest is ${digest}`);
    try {
      return { digest, body: JSON.parse(a.body) };
    } catch {
      throw new RegistryError(`${ref.domain}'s manifest ${r} is not JSON`);
    }
  };
  return {
    image: `${ref.domain}/${ref.repository}`,
    tags: () => listTags(image, auth, { fresh: true }),
    manifest,
    async blob(digest: string): Promise<Buffer> {
      const a = await ask(`/blobs/${digest}`);
      if (a.status !== 200) throw new RegistryError(`${ref.domain} answered ${a.status} for the blob ${digest}`);
      const buf = Buffer.from(a.body, 'utf8');
      if (`sha256:${createHash('sha256').update(buf).digest('hex')}` !== digest)
        throw new RegistryError(`The blob ${digest} from ${ref.domain} is not what its digest says`);
      return buf;
    },
    /** what refers to a digest: the referrers API, else the `sha256-<hex>` tag cosign falls back to */
    async referrers(digest: string): Promise<{ digest: string; artifactType?: string }[]> {
      // no referrers API: the cosign tag below is the fallback
      const a = await ask(`/referrers/${digest}`, { accept: 'application/vnd.oci.image.index.v1+json' }).catch(() => undefined);
      let list: { digest: string; artifactType?: string }[] = [];
      if (a?.status === 200) {
        try {
          list = (JSON.parse(a.body).manifests ?? []) as typeof list;
        } catch {
          // an index that does not read lists nothing
        }
      }
      if (!list.length) {
        // no signature tag either: nothing refers to it
        const idx = await manifest(digest.replace(':', '-')).catch(() => undefined);
        list = (idx?.body?.manifests ?? []) as typeof list;
      }
      return list.filter((m) => typeof m?.digest === 'string');
    },
  };
}
