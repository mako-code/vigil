/**
 * Vigil's GitHub App: install it on an account and Vigil reads, clones and hears pushes from that account's
 * repositories, with no token to paste and no webhook to set up per repository.
 *
 * Making it (admins only):
 *   - One click: GitHub's manifest flow. StartGithubAppManifest keeps the manifest under a state (signed, 10
 *     minutes, once, bound to the admin's session) and answers a page of Core's own (GET /auth/github-app/new: the
 *     hand-over, own-pages.ts) that posts the manifest to <github>/settings/apps/new (or an organisation's). GitHub sends the browser back to
 *     /auth/github-app/created with a code, which Core trades (POST /app-manifests/{code}/conversions) for the app's
 *     id, slug, private key, webhook secret and client secret. The three secrets are sealed (vault.ts) at once and
 *     never leave Core: no read returns them.
 *   - Or by hand (RegisterGithubApp): an existing app's id, private key and webhook secret, checked with GitHub
 *     (GET /app) before they are kept. GitHub Enterprise Server: its address, and the API under /api/v3.
 *
 * Installing: StartGithubAppInstall answers <github>/apps/<slug>/installations/new with a state. GitHub's setup
 * redirect (/auth/github-app/installed) is believed only with that state, and only after GitHub, asked with the
 * app's JWT, says the installation is this app's. The installation and installation_repositories events keep the
 * list current (created, deleted, suspended, repositories added and removed).
 *
 * Tokens: the app's JWT (RS256, iat -60 s, exp +9 min, iss the app id), and installation tokens (POST
 * /app/installations/{id}/access_tokens), each for the least it needs: one repository with Contents read to clone
 * it, Metadata read to list repositories, Statuses write to report a deploy. Kept in memory until 5 minutes before
 * they expire, never stored, and taken out of every log (addLogScrubber). An app, build, repo or sync with no git
 * account whose repository an installation covers gets one when its spec leaves Core (RpcPeer.prepare), as the
 * agent's usual Authorization header (GIT_CONFIG_*): never in a URL, argv or .git/config.
 *
 * Webhooks: POST /listener/github-app, X-Hub-Signature-256 checked in constant time against the app's secret, each
 * delivery once (by its id and by its body, for 30 days), a push only when GitHub made it within a day. A push or a
 * release is read as its own signed webhook's would be (webhooks.ts parseGitEvent) and runs, on every app, build
 * and repo on that repository that takes the app's deliveries (deploy_on.github_app, off by default; the
 * deploy wizard turns it on) and whose webhooks are on, what that webhook runs (webhooks.ts runHook: its deploy_on,
 * through triggerFor, on the ref it chooses); a sync that takes them refreshes its pending changes for review. Each
 * run is reported back to the commit as a status when the installation granted Statuses. Every delivery is kept with
 * what it did (the last 500); Settings › GitHub lists what a push runs (ListGithubAppPushTargets).
 *
 * Checking instead (SetGithubAppPolling): when GitHub cannot reach Core, everything that takes the app's pushes can have
 * its repository asked for new commits instead (modules/commit-poll.ts), through the API with an installation token
 * for that one repository (Contents: read): its branches and tags (GET /repos/:o/:r/git/matching-refs/…) and releases
 * (GET /repos/:o/:r/releases). What moved runs as the app's push would, its commit marked the same way.
 */
import { trimTrailing } from '@vigil/shared/trim';
import { createHash, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Run, User } from '@vigil/shared';
import { RpcPeer, redactionForms } from '@vigil/shared';
import { read, write, type ApiContext } from '../api.ts';
import { core } from '../core.ts';
import { addImageSources, imageSourcesChanged } from '../csp.ts';
import { answerOwnPage } from '../own-pages.ts';
import { open, seal } from '../vault.ts';
import { isAdmin, requireAdmin } from '../permissions.ts';
import { allResources, findResource, savedLastByAdmin } from '../resources.ts';
import { APP_MARK, peerMayHoldCoreTokens, setGithubAppCover, type AppCover, type MarkedGitSource } from '../secrets.ts';
import { addLogScrubber, onInterrupted, recordWrite } from '../updates.ts';
import { HttpError, userFromSession } from '../users.ts';
import { clientIp, SESSION_COOKIE } from '../server.ts';
import {
  parseGitEvent,
  runHook,
  safeEqual,
  setGithubAppPushCheck,
  setGithubAppReceiver,
  triggerSummary,
  triggersInEffect,
  type GitEvent,
  type Hookable,
  type Slug,
} from '../webhooks.ts';
import { log } from '../log.ts';
import { coded } from '../said.ts';
import type { Coded } from '@vigil/shared/i18n/core';
import type { StartedExecution } from '../api.ts';
import { setQueueReporter, type CommitReport } from '../work-queue.ts';

const KEY = 'github_app';
/** Settings › GitHub App's "Check for new commits instead": on for everything that takes the app's pushes */
const POLL_KEY = 'github_app_poll';
const SYS = { type: 'System' as const, id: '' };
const now = () => Math.floor(Date.now() / 1000);
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const b64u = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
const trimUrl = (u: string) => trimTrailing(u.trim(), '/');

/** What the app asks of every account that installs it, and why. Nothing more: it never writes code. */
export const APP_PERMISSIONS = { contents: 'read', metadata: 'read', statuses: 'write' } as const;
const PERMISSION_REASONS: Record<string, string> = {
  contents: 'Read: clone the repositories you choose, and read their compose files and branches.',
  metadata: 'Read: list the repositories an installation covers (GitHub gives every app this one).',
  statuses: 'Write: mark each pushed commit with how its deploy or build went. Nothing else is written.',
};
/**
 * The events it subscribes to: pushes (branches and tags) and releases (Contents read covers both). installation and
 * installation_repositories reach every app without subscribing.
 */
const APP_EVENTS = ['push', 'release'] as const;
const ALWAYS_EVENTS = ['installation', 'installation_repositories'] as const;

// ------------------------------------------------------------------ where GitHub is
/** github.com unless set (VIGIL_GITHUB_URL, VIGIL_GITHUB_API_URL: a GitHub Enterprise Server, or a test's fake). */
const defaultWeb = () => trimUrl(process.env.VIGIL_GITHUB_URL || 'https://github.com');
export const defaultApi = () =>
  trimUrl(process.env.VIGIL_GITHUB_API_URL || (process.env.VIGIL_GITHUB_URL ? `${defaultWeb()}/api/v3` : 'https://api.github.com'));

/** A GitHub Enterprise Server's address (or github.com) and its API; both http(s) URLs. */
function serverUrls(server_url?: string, api_url?: string): { web_url: string; api_url: string } {
  const web = trimUrl(server_url || '') || defaultWeb();
  const api =
    trimUrl(api_url || '') ||
    (server_url ? (new URL(web).host === 'github.com' ? 'https://api.github.com' : `${web}/api/v3`) : defaultApi());
  for (const u of [web, api]) {
    let p: URL;
    try {
      p = new URL(u);
    } catch {
      throw new HttpError(400, { code: 'err.githubApp.uIsNotAnAddress', params: { u } });
    }
    if (p.protocol !== 'https:' && p.protocol !== 'http:') throw new HttpError(400, { code: 'err.githubApp.uIsNotAnHttpS', params: { u } });
  }
  return { web_url: web, api_url: api };
}

const publicUrl = () => trimUrl(core.config.public_url);
const webhookUrl = () => `${publicUrl()}/listener/github-app`;
const createdUrl = () => `${publicUrl()}/auth/github-app/created`;
const setupUrl = () => `${publicUrl()}/auth/github-app/installed`;
const callbackUrl = () => `${publicUrl()}/auth/github-app/callback`;

/** Whether GitHub can reach Core's public URL: not when it is unset, a loopback or a private name. */
export function publicReach(url = core.config.public_url): { reachable: boolean; reason?: string } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { reachable: false, reason: 'Core has no public URL' };
  }
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const local =
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h === '0.0.0.0' ||
    h === '::1' ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    !h.includes('.');
  return local ? { reachable: false, reason: `${u.origin} is an address only this network knows` } : { reachable: true };
}

// ------------------------------------------------------------------ the app, as kept
interface StoredApp {
  id: number;
  slug: string;
  name: string;
  owner: string;
  owner_type: 'User' | 'Organization';
  html_url: string;
  client_id: string;
  web_url: string;
  api_url: string;
  permissions: Record<string, string>;
  events: string[];
  created_at: number;
  created_by: string;
  source: 'manifest' | 'manual';
  /** sealed (vault.ts); never returned */
  pem: string;
  client_secret: string;
  webhook_secret: string;
}
type Secret = 'pem' | 'client_secret' | 'webhook_secret';
const stored = () => core.db.kvGet<StoredApp | null>(KEY) ?? null;
const reveal = (a: StoredApp, k: Secret) => (a[k] ? open(a[k], `github-app.${k}`) : '');
export const appConfigured = () => !!stored();
function need(): StoredApp {
  const a = stored();
  if (!a) throw new HttpError(409, { code: 'err.githubApp.thereIsNoGithubAppYet' });
  return a;
}
/** The host repositories are cloned from: github.com, or the Enterprise Server's. */
export const appHost = (a: Pick<StoredApp, 'web_url'> | null = stored()) => (a ? new URL(a.web_url).host.toLowerCase() : '');
const settingsUrlOf = (a: StoredApp) =>
  a.owner_type === 'Organization'
    ? `${a.web_url}/organizations/${encodeURIComponent(a.owner)}/settings/apps/${a.slug}`
    : `${a.web_url}/settings/apps/${a.slug}`;
const installUrlOf = (a: StoredApp) => `${a.web_url}/apps/${a.slug}/installations/new`;

/** The app as a read shows it: never its key or secrets. */
function appView(a: StoredApp) {
  return {
    id: a.id,
    slug: a.slug,
    name: a.name,
    owner: a.owner,
    owner_type: a.owner_type,
    html_url: a.html_url,
    settings_url: settingsUrlOf(a),
    install_url: installUrlOf(a),
    client_id: a.client_id,
    web_url: a.web_url,
    api_url: a.api_url,
    host: appHost(a),
    permissions: a.permissions,
    events: a.events,
    created_at: a.created_at,
    created_by: a.created_by,
    source: a.source,
    has_client_secret: !!a.client_secret,
  };
}

// ------------------------------------------------------------------ talking to GitHub
interface GhAnswer<T> {
  status: number;
  json: T | null;
}
async function gh<T = Record<string, unknown>>(
  api: string,
  path: string,
  o: { method?: string; auth?: string; body?: unknown; timeout?: number } = {},
): Promise<GhAnswer<T>> {
  let r: Response;
  try {
    r = await fetch(`${api}${path}`, {
      method: o.method ?? 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'vigil',
        'x-github-api-version': '2022-11-28',
        ...(o.auth ? { authorization: `Bearer ${o.auth}` } : {}),
        ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      signal: AbortSignal.timeout(o.timeout ?? 15_000),
    });
  } catch (e) {
    throw new HttpError(503, { code: 'err.githubApp.githubDidNotAnswerApiError', params: { api, error: (e as Error).message } });
  }
  const text = await r.text();
  let json: T | null = null;
  try {
    json = text ? (JSON.parse(text) as T) : null;
  } catch {
    // an answer that is not JSON is read as none (its status says what happened)
  }
  return { status: r.status, json };
}
const ghMessage = (j: unknown) => String((j as { message?: unknown } | null)?.message ?? '');

// ------------------------------------------------------------------ the app's JWT
/** RS256 over {iat: now - 60 s, exp: now + 9 min, iss: the app id}. Pure but for the key: tested. */
export function appJwtWith(pem: string, appId: number | string, at = now()): string {
  const head = b64u({ alg: 'RS256', typ: 'JWT' });
  const body = b64u({ iat: at - 60, exp: at + 9 * 60, iss: String(appId) });
  const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), pem).toString('base64url');
  return `${head}.${body}.${sig}`;
}
let jwtCache: { app: number; jwt: string; exp: number } | null = null;
function appJwt(a: StoredApp): string {
  const at = now();
  if (jwtCache && jwtCache.app === a.id && jwtCache.exp - at > 60) return jwtCache.jwt;
  const jwt = appJwtWith(reveal(a, 'pem'), a.id, at);
  jwtCache = { app: a.id, jwt, exp: at + 9 * 60 };
  return jwt;
}

// ------------------------------------------------------------------ installation tokens (memory only)
const tokens = new Map<string, { token: string; expires: number }>();
/** every token handed out and not yet expired, to take out of logs */
const live = new Map<string, number>();
function forgetTokens(installation?: number) {
  if (installation === undefined) jwtCache = null;
  for (const k of [...tokens.keys()]) if (installation === undefined || k.startsWith(`${installation}|`)) tokens.delete(k);
}
const OWNER_NAME = /^[\w.-]+\/[\w.-]+$/;
/**
 * A token for one installation now, for one repository (owner/name, of the installation's own account), with the
 * permissions asked. Cached until 5 minutes before it expires; never written anywhere. never one for the
 * whole installation (only the repository listing asks for that, listingToken).
 * @public security.test.ts calls it on the module it loads in process
 */
export async function installationToken(installation: number, o: { repo: string; permissions: Record<string, string> }): Promise<string> {
  const repo = typeof o.repo === 'string' ? o.repo.trim() : '';
  if (!OWNER_NAME.test(repo)) throw new HttpError(400, { code: 'err.githubApp.aGithubAppTokenIsFor', params: { repo: repo || 'none' } });
  const row = installationRow(installation);
  if (!row) throw new HttpError(404, { code: 'err.githubApp.theGithubAppHasNoInstallation', params: { installation } });
  if (repo.split('/')[0].toLowerCase() !== row.account.toLowerCase())
    throw new HttpError(403, {
      code: 'err.githubApp.theGithubAppSInstallationInstallation',
      params: { installation, account: row.account, repo },
    });
  return mintToken(installation, { repo, permissions: o.permissions });
}
/** The whole installation's token, Metadata read, for listing what it covers (installationRepos) and nothing else. */
const listingToken = (installation: number) => mintToken(installation, { permissions: { metadata: 'read' } });

async function mintToken(installation: number, o: { repo?: string; permissions: Record<string, string> }): Promise<string> {
  const a = need();
  const name = o.repo?.split('/')[1]?.toLowerCase();
  const perms = Object.entries(o.permissions)
    .sort()
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
  const key = `${installation}|${name ?? '*'}|${perms}`;
  const have = tokens.get(key);
  if (have && have.expires - 300 > now()) return have.token;
  const body: Record<string, unknown> = { permissions: o.permissions };
  if (name) body.repositories = [name];
  const r = await gh<{ token?: string; expires_at?: string }>(a.api_url, `/app/installations/${installation}/access_tokens`, {
    method: 'POST',
    auth: appJwt(a),
    body,
  });
  if (r.status === 404) throw new HttpError(404, { code: 'err.githubApp.theGithubAppIsNoLonger', params: { installation } });
  if (r.status === 403 && /suspend/i.test(ghMessage(r.json)))
    throw new HttpError(409, { code: 'err.githubApp.theGithubAppSInstallationInstallation2', params: { installation } });
  if (r.status === 422 && name && !/permission/i.test(ghMessage(r.json)))
    throw new HttpError(404, { code: 'err.githubApp.theGithubAppSInstallationDoes', params: { repo: o.repo } });
  if (r.status === 422)
    throw new HttpError(409, { code: 'err.githubApp.theInstallationHasNotGrantedPerms', params: { perms, ghMessage: ghMessage(r.json) } });
  if (r.status === 401) throw new HttpError(502, { code: 'err.githubApp.githubRefusedTheGithubAppS' });
  if (r.status !== 201 || typeof r.json?.token !== 'string')
    throw new HttpError(502, { code: 'err.githubApp.githubAnsweredStatusForAnInstallation', params: { status: r.status } });
  const parsed = r.json.expires_at ? Math.floor(Date.parse(r.json.expires_at) / 1000) : NaN;
  const expires = Number.isFinite(parsed) ? parsed : now() + 3600;
  tokens.set(key, { token: r.json.token, expires });
  live.set(r.json.token, expires + 3600);
  return r.json.token;
}

/**
 * Installation tokens out of any text:
 *   - every token handed out and not expired, in each form it travels in (shared/text.ts redactionForms: as is,
 *     URL-encoded, JSON-escaped, base64 and base64url whole and at every byte alignment, so the Basic header of
 *     `x-access-token:<token>` goes too);
 *   - any of GitHub's token shapes wherever it sits (no word boundary: `x-access-token%3Aghs_…` has a letter before
 *     it), and a GitHub Enterprise Server `v1.<40 hex>` token;
 *   - URL credentials for x-access-token, plain or URL-encoded.
 * A token a stream cuts in two is seen whole: a run's streamed lines reach this only once they end (updates.ts).
 */
export function scrubTokens(s: string): string {
  if (!s) return s;
  let out = s;
  if (live.size) {
    const t = now();
    for (const [tok, until] of live) if (until < t) live.delete(tok);
    for (const f of redactionForms([...live.keys()])) if (out.includes(f)) out = out.split(f).join('•••');
  }
  return out
    .replace(/gh[pousr]_[A-Za-z0-9_]{16,}/g, '•••')
    .replace(/v1\.[0-9a-f]{40}/g, '•••')
    .replace(/x-access-token(:|%3A)[^@\s/]+@/gi, 'x-access-token$1•••@');
}

// ------------------------------------------------------------------ installations
interface InstallationRow {
  id: number;
  account: string;
  account_type: string;
  account_id: number;
  avatar_url: string;
  selection: 'all' | 'selected';
  repos: string;
  repo_count: number;
  permissions: string;
  events: string;
  suspended: number;
  html_url: string;
  created_at: number;
  updated_at: number;
}
type GhInstallation = {
  id: number;
  app_id?: number;
  account?: { login?: string; type?: string; id?: number; avatar_url?: string } | null;
  repository_selection?: string;
  permissions?: Record<string, string>;
  events?: string[];
  suspended_at?: string | null;
  html_url?: string;
};
const installations = () => core.db.all<InstallationRow>('SELECT * FROM github_app_installations ORDER BY lower(account)');
const installationRow = (id: number) => core.db.get<InstallationRow>('SELECT * FROM github_app_installations WHERE id = ?', id);
const reposOf = (r: Pick<InstallationRow, 'repos'>) => JSON.parse(r.repos || '[]') as string[];
const json = <T>(s: string, d: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

function upsertInstallation(i: GhInstallation, repos?: string[]) {
  const cur = installationRow(i.id);
  const selection =
    i.repository_selection === 'selected' ? 'selected' : i.repository_selection === 'all' ? 'all' : (cur?.selection ?? 'all');
  const list = repos ?? (cur ? reposOf(cur) : []);
  core.db.run(
    `INSERT INTO github_app_installations (id, account, account_type, account_id, avatar_url, selection, repos, repo_count, permissions, events, suspended, html_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET account = excluded.account, account_type = excluded.account_type, account_id = excluded.account_id, avatar_url = excluded.avatar_url,
       selection = excluded.selection, repos = excluded.repos, repo_count = excluded.repo_count, permissions = excluded.permissions, events = excluded.events,
       suspended = excluded.suspended, html_url = excluded.html_url, updated_at = excluded.updated_at`,
    i.id,
    i.account?.login ?? cur?.account ?? '',
    i.account?.type ?? cur?.account_type ?? 'User',
    i.account?.id ?? cur?.account_id ?? 0,
    i.account?.avatar_url ?? cur?.avatar_url ?? '',
    selection,
    JSON.stringify(list),
    list.length,
    JSON.stringify(i.permissions ?? json(cur?.permissions ?? '{}', {})),
    JSON.stringify(i.events ?? json(cur?.events ?? '[]', [])),
    i.suspended_at ? 1 : 0,
    i.html_url ?? cur?.html_url ?? '',
    cur?.created_at ?? Date.now(),
    Date.now(),
  );
  repoCache.clear();
  // its avatar may come from a host the page's policy does not name yet (csp.ts)
  imageSourcesChanged();
}

/** Where to configure an installation on GitHub. */
function manageUrl(a: StoredApp, r: InstallationRow) {
  return (
    r.html_url ||
    (r.account_type === 'Organization'
      ? `${a.web_url}/organizations/${encodeURIComponent(r.account)}/settings/installations/${r.id}`
      : `${a.web_url}/settings/installations/${r.id}`)
  );
}
function installationView(a: StoredApp, r: InstallationRow) {
  return {
    id: r.id,
    account: r.account,
    account_type: r.account_type,
    avatar_url: r.avatar_url,
    selection: r.selection,
    repos: r.selection === 'selected' ? reposOf(r) : [],
    repo_count: r.selection === 'selected' ? r.repo_count : null,
    permissions: json<Record<string, string>>(r.permissions, {}),
    suspended: !!r.suspended,
    manage_url: manageUrl(a, r),
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/** The repositories one installation reaches (GET /installation/repositories, every page up to 1,000). */
export type GhRepo = {
  full_name: string;
  description: string | null;
  private: boolean;
  default_branch: string;
  pushed_at: string | null;
  stargazers_count: number;
  language: string | null;
  html_url: string;
};

export interface RepositorySummary {
  repo: string;
  description: string;
  private: boolean;
  default_branch: string;
  pushed_at: number;
  stars: number;
  language: string | null;
  url: string;
  provider?: string;
  https?: boolean;
  via?: 'app';
  installation?: string;
}

export function repoSummary(x: GhRepo): RepositorySummary {
  return {
    repo: x.full_name,
    description: x.description ?? '',
    private: x.private,
    default_branch: x.default_branch,
    pushed_at: x.pushed_at ? Date.parse(x.pushed_at) || 0 : 0,
    stars: x.stargazers_count ?? 0,
    language: x.language,
    url: x.html_url,
  };
}

async function installationRepos(id: number): Promise<GhRepo[]> {
  const a = need();
  const token = await listingToken(id);
  const out: GhRepo[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await gh<{ repositories?: GhRepo[] }>(a.api_url, `/installation/repositories?per_page=100&page=${page}`, { auth: token });
    if (r.status !== 200 || !Array.isArray(r.json?.repositories)) {
      if (page === 1)
        throw new HttpError(502, { code: 'err.githubApp.githubAnsweredStatusForTheInstallation', params: { status: r.status } });
      break;
    }
    out.push(...r.json.repositories);
    if (r.json.repositories.length < 100) break;
  }
  return out;
}
const repoCache = new Map<number, { at: number; repos: GhRepo[] }>();
async function cachedRepos(id: number): Promise<GhRepo[]> {
  const c = repoCache.get(id);
  if (c && Date.now() - c.at < 60_000) return c.repos;
  const repos = await installationRepos(id);
  repoCache.set(id, { at: Date.now(), repos });
  // a selected installation's list, kept so Core knows which repositories it covers without asking
  const row = installationRow(id);
  if (row?.selection === 'selected')
    core.db.run(
      'UPDATE github_app_installations SET repos = ?, repo_count = ? WHERE id = ?',
      JSON.stringify(repos.map((r) => r.full_name)),
      repos.length,
      id,
    );
  return repos;
}

/** Every repository the app's installations reach, for the deploy wizard. */
export async function appRepos(query?: string) {
  const a = stored();
  if (!a) return [];
  const rows = installations().filter((r) => !r.suspended);
  // an installation whose repositories cannot be read now lists none
  const lists = await Promise.all(
    rows.map((r) =>
      cachedRepos(r.id)
        .then((repos) => repos.map((x) => ({ x, r })))
        .catch(() => []),
    ),
  );
  const https = a.web_url.startsWith('https:');
  const q = query?.trim().toLowerCase();
  return lists
    .flat()
    .filter(({ x }) => !q || x.full_name.toLowerCase().includes(q) || (x.description ?? '').toLowerCase().includes(q))
    .map(({ x, r }) => ({
      ...repoSummary(x),
      provider: appHost(a),
      https,
      via: 'app' as const,
      installation: r.account,
    }))
    .sort((p, q2) => q2.pushed_at - p.pushed_at);
}

/**
 * owner/name of a repository on the app's host, from what a config holds: owner/name, or a plain URL on that host.
 * The provider must be the app's host (an address never stands in for it), and an address is read the
 * way the agent and git read it (WHATWG URL), with no login, query, fragment or backslash: anything that could read
 * as two hosts is not the app's.
 */
function repoOnHost(a: StoredApp, provider: string, repo: string): string | undefined {
  const host = appHost(a);
  if ((provider || 'github.com').trim().toLowerCase() !== host) return undefined;
  let path = repo.trim();
  const scp = path.match(/^git@([^:/\\?#@\s]+):([^\\?#@\s]+)$/);
  if (scp) {
    if (scp[1].toLowerCase() !== host) return undefined;
    path = scp[2];
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
    if (/[\\?#@\s]/.test(path)) return undefined;
    let u: URL;
    try {
      u = new URL(path);
    } catch {
      return undefined;
    }
    if (!['http:', 'https:', 'ssh:', 'git:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return undefined;
    if (u.host.toLowerCase() !== host) return undefined;
    path = u.pathname;
  } else if (/[\\?#@\s:]/.test(path)) {
    return undefined;
  }
  path = path.replace(/\.git$/, '').replace(/^\/+|(?<!\/)\/+$/g, '');
  return OWNER_NAME.test(path) ? path : undefined;
}

/** The installation that covers a repository, decided from what Core knows (no call to GitHub). */
export function coverFor(provider: string, repo: string): AppCover | undefined {
  const a = stored();
  if (!a) return undefined;
  const full = repoOnHost(a, provider, repo);
  if (!full) return undefined;
  const [owner] = full.split('/');
  const lower = full.toLowerCase();
  for (const r of installations()) {
    if (r.suspended || r.account.toLowerCase() !== owner.toLowerCase()) continue;
    if (r.selection === 'all' || reposOf(r).some((x) => x.toLowerCase() === lower))
      return { installation: r.id, repo: full, host: appHost(a), https: a.web_url.startsWith('https:') };
  }
  return undefined;
}

/** A token to read one repository with now (the wizard's browsing), when an installation covers it. */
export async function repoReadToken(provider: string, repo: string): Promise<{ token: string; https: boolean } | undefined> {
  const c = coverFor(provider, repo);
  if (!c) return undefined;
  return {
    token: await installationToken(c.installation, { repo: c.repo, permissions: { contents: 'read', metadata: 'read' } }),
    https: need().web_url.startsWith('https:'),
  };
}

/**
 * Secret syncs (secret-sync.ts): one request to a repository's Actions secrets, with a token for that repository alone
 * that holds only the permissions the sync needs (`secrets: write`, or `environments: write`). These permissions are
 * not the app's by default (`APP_PERMISSIONS` never names them): nothing asks for them until a sync is made, and then
 * only this function does. Undefined when no installation covers the repository.
 */
export async function appSecretsRequest<T = Record<string, unknown>>(
  repo: string,
  permissions: Record<string, string>,
  path: string,
  o: { method?: string; body?: unknown } = {},
): Promise<{ status: number; json: T | null } | undefined> {
  const a = stored();
  const c = a ? coverFor(appHost(a), repo) : undefined;
  if (!a || !c) return undefined;
  const token = await installationToken(c.installation, { repo: c.repo, permissions });
  return gh<T>(a.api_url, `/repos/${c.repo}${path}`, { method: o.method, auth: token, body: o.body });
}
/** Whether the installation that covers a repository holds these permissions, as Core last heard (no call to GitHub). */
export function appGrants(
  repo: string,
  permissions: Record<string, string>,
): { covered: boolean; missing: string[]; settings_url: string; app: boolean } {
  const a = stored();
  if (!a) return { covered: false, missing: Object.keys(permissions), settings_url: '', app: false };
  const c = coverFor(appHost(a), repo);
  const row = c ? installationRow(c.installation) : undefined;
  const has = row ? json<Record<string, string>>(row.permissions, {}) : {};
  const missing = Object.entries(permissions)
    .filter(([k, v]) => !has[k] || (v === 'write' && has[k] !== 'write'))
    .map(([k]) => k);
  return { covered: !!c, missing: c ? missing : Object.keys(permissions), settings_url: `${settingsUrlOf(a)}/permissions`, app: true };
}
/** What Core knows of the app's installations is read again from GitHub (a permission accepted a moment ago). */
export const refreshAppInstallations = () => refreshInstallations();

/**
 * A repository's id and its owner's id, read with the installation that covers it (Metadata read): what a CI trust
 * rule is matched by. Undefined when no installation covers it.
 */
export async function appRepoIds(repo: string): Promise<{ repository: string; repository_id: string; owner_id: string } | undefined> {
  const a = stored();
  const c = a ? coverFor(appHost(a), repo) : undefined;
  if (!a || !c) return undefined;
  const token = await installationToken(c.installation, { repo: c.repo, permissions: { metadata: 'read' } });
  const r = await gh<{ id?: number; full_name?: string; owner?: { id?: number } }>(a.api_url, `/repos/${c.repo}`, { auth: token });
  if (r.status !== 200 || typeof r.json?.id !== 'number' || typeof r.json.owner?.id !== 'number') return undefined;
  return { repository: r.json.full_name ?? c.repo, repository_id: String(r.json.id), owner_id: String(r.json.owner.id) };
}

/**
 * Before any call leaves Core (RpcPeer.prepare):
 *   - a GitSource Core marked itself (gitSource sets APP_MARK, a Symbol no JSON can carry) gets its installation's
 *     token, as the agent's usual Authorization header (username x-access-token), and only when the peer the call
 *     leaves on may hold Core's tokens now (a server an admin set up, Core's own host, an admin's builder);
 *   - every `github_app` key, at any depth, is dropped: whoever wrote one (a container's labels, any spec a person
 *     sends to an agent) gets nothing for it, and the agent never sees it.
 */
const MAX_DEPTH = 512;
function needsPrep(p: unknown, depth = 0): boolean {
  if (!p || typeof p !== 'object' || ArrayBuffer.isView(p)) return false;
  if (depth > MAX_DEPTH) throw new HttpError(400, { code: 'err.githubApp.theRequestIsNestedTooDeeply' });
  if (Array.isArray(p)) return p.some((x) => needsPrep(x, depth + 1));
  if (APP_MARK in p || Object.hasOwn(p, 'github_app')) return true;
  for (const v of Object.values(p)) if (v && typeof v === 'object' && needsPrep(v, depth + 1)) return true;
  return false;
}
async function prep(p: unknown, peer: object, depth = 0): Promise<unknown> {
  if (!p || typeof p !== 'object' || ArrayBuffer.isView(p)) return p;
  if (Array.isArray(p)) {
    const out = await Promise.all(p.map((x) => prep(x, peer, depth + 1)));
    return out.some((x, i) => x !== p[i]) ? out : p;
  }
  const o = p as MarkedGitSource & Record<string, unknown>;
  let out: Record<string | symbol, unknown> | null = null;
  const cover = o[APP_MARK];
  if (cover || Object.hasOwn(o, 'github_app')) {
    out = { ...o };
    delete out.github_app;
    delete out[APP_MARK];
    if (cover && !o.token) {
      if (peerMayHoldCoreTokens(peer)) {
        out.token = await installationToken(cover.installation, { repo: cover.repo, permissions: { contents: 'read', metadata: 'read' } });
        out.username = 'x-access-token';
      } else {
        log.warn(`GitHub App: the token for ${cover.repo} was not sent: the call went to a server no admin set up`);
      }
    }
  }
  for (const [k, v] of Object.entries(o)) {
    if (k === 'github_app' || !v || typeof v !== 'object') continue;
    const f = await prep(v, peer, depth + 1);
    if (f !== v) (out ??= { ...o })[k] = f;
  }
  return out ?? p;
}

// ------------------------------------------------------------------ states (signed, 10 minutes, once, this session)
const STATE_TTL = 600;
type Purpose = 'manifest' | 'install';
interface StateRow {
  purpose: Purpose;
  user: string;
  exp: number;
  data?: Record<string, unknown>;
}
const macOf = (purpose: Purpose, nonce: string, exp: number, user: string, session: string) =>
  createHmac('sha256', core.jwt_secret)
    .update(`github-app|${purpose}|${nonce}|${exp}|${user}|${sha(session)}`)
    .digest('base64url');

function makeState(purpose: Purpose, ctx: { user: User; session?: string }, data?: Record<string, unknown>): string {
  if (!ctx.session) throw new HttpError(400, { code: 'err.githubApp.startThisFromVigilInA' });
  const nonce = randomBytes(18).toString('base64url');
  const exp = now() + STATE_TTL;
  core.db.run("DELETE FROM kv WHERE key LIKE 'github_app_state:%' AND CAST(json_extract(value, '$.exp') AS INTEGER) < ?", now());
  core.db.kvSet(`github_app_state:${nonce}`, { purpose, user: ctx.user.id, exp, data } satisfies StateRow);
  return `${nonce}.${exp}.${macOf(purpose, nonce, exp, ctx.user.id, ctx.session)}`;
}

/** The state checked against this user and session (its MAC, expiry and purpose); `spend` uses it up. */
function checkState(state: string | undefined, purpose: Purpose, user: User, session: string | undefined, spend: boolean): StateRow {
  const bad = () => new HttpError(400, { code: 'err.githubApp.thatLinkHasExpiredOrWas' });
  const [nonce, expS, mac] = (state ?? '').split('.');
  const exp = Number(expS);
  if (!nonce || !mac || !session || !Number.isInteger(exp) || exp < now()) throw bad();
  const row = core.db.kvGet<StateRow>(`github_app_state:${nonce}`);
  if (!row || row.purpose !== purpose || row.user !== user.id || row.exp !== exp) throw bad();
  if (!safeEqual(mac, macOf(purpose, nonce, exp, user.id, session))) throw bad();
  if (spend) core.db.run('DELETE FROM kv WHERE key = ?', `github_app_state:${nonce}`);
  return row;
}

// ------------------------------------------------------------------ the manifest
const suggestedName = () => {
  let host = 'Vigil';
  try {
    host = new URL(core.config.public_url).hostname;
  } catch {
    // no public URL yet: the default name
  }
  return `Vigil ${host}`.slice(0, 34).trim();
};

/** The manifest GitHub registers the app from. Pure but for Core's public URL: tested. */
function manifestOf(name: string) {
  const base = publicUrl();
  return {
    name,
    url: base,
    description:
      'Deploys the repositories you choose with Vigil: clones them, hears their pushes, and marks each commit with how its deploy went.',
    hook_attributes: { url: webhookUrl(), active: true },
    redirect_url: createdUrl(),
    callback_urls: [callbackUrl()],
    setup_url: setupUrl(),
    setup_on_update: true,
    request_oauth_on_install: false,
    public: false,
    default_permissions: { ...APP_PERMISSIONS },
    default_events: [...APP_EVENTS],
  };
}

/** The app's secrets checked: the key is an RSA private key, the rest present. */
function sealApp(
  o: Omit<StoredApp, 'pem' | 'client_secret' | 'webhook_secret'>,
  secrets: { pem: string; client_secret: string; webhook_secret: string },
): StoredApp {
  try {
    createPrivateKey(secrets.pem);
  } catch {
    throw new HttpError(400, { code: 'err.githubApp.thePrivateKeyIsNotA' });
  }
  if (!secrets.webhook_secret) throw new HttpError(400, { code: 'err.githubApp.aWebhookSecretIsRequiredWithout' });
  return {
    ...o,
    pem: seal(secrets.pem, 'github-app.pem'),
    client_secret: secrets.client_secret ? seal(secrets.client_secret, 'github-app.client_secret') : '',
    webhook_secret: seal(secrets.webhook_secret, 'github-app.webhook_secret'),
  };
}

/** Rotation (modules/vault-rotate.ts): the app's sealed key and secrets sealed again with the current vault key. */
export function resealGithubApp(re: (sealed: string, purpose: string) => string) {
  const a = stored();
  if (!a) return;
  const next: StoredApp = { ...a };
  for (const k of ['pem', 'client_secret', 'webhook_secret'] as const) if (a[k]) next[k] = re(a[k], `github-app.${k}`);
  if (next.pem !== a.pem || next.client_secret !== a.client_secret || next.webhook_secret !== a.webhook_secret) core.db.kvSet(KEY, next);
}

function save(a: StoredApp | null) {
  if (a) core.db.kvSet(KEY, a);
  else core.db.run('DELETE FROM kv WHERE key = ?', KEY);
  forgetTokens();
  statusCache = null;
  publicCache = null;
}

async function convert(code: string, data: { web_url: string; api_url: string }, user: User): Promise<StoredApp> {
  if (stored()) throw new HttpError(409, { code: 'err.githubApp.thereIsAGithubAppAlready' });
  if (!/^[\w-]{1,200}$/.test(code)) throw new HttpError(400, { code: 'err.githubApp.githubSentNoCodeBack' });
  const r = await gh<Record<string, unknown>>(data.api_url, `/app-manifests/${encodeURIComponent(code)}/conversions`, { method: 'POST' });
  const j = r.json;
  if (r.status !== 201 || !j || typeof j.pem !== 'string' || typeof j.webhook_secret !== 'string' || typeof j.id !== 'number') {
    throw new HttpError(502, {
      code: 'err.githubApp.githubDidNotHandTheApp',
      params: { status: r.status, v: ghMessage(j) ? `: ${ghMessage(j)}` : '' },
    });
  }
  const owner = (j.owner ?? {}) as { login?: string; type?: string };
  const a = sealApp(
    {
      id: j.id,
      slug: String(j.slug ?? ''),
      name: String(j.name ?? j.slug ?? ''),
      owner: String(owner.login ?? ''),
      owner_type: owner.type === 'Organization' ? 'Organization' : 'User',
      html_url: String(j.html_url ?? `${data.web_url}/apps/${String(j.slug ?? '')}`),
      client_id: String(j.client_id ?? ''),
      web_url: data.web_url,
      api_url: data.api_url,
      permissions: (j.permissions as Record<string, string>) ?? { ...APP_PERMISSIONS },
      events: Array.isArray(j.events) ? (j.events as string[]) : [...APP_EVENTS],
      created_at: Date.now(),
      created_by: user.username,
      source: 'manifest',
    },
    { pem: j.pem, client_secret: typeof j.client_secret === 'string' ? j.client_secret : '', webhook_secret: j.webhook_secret },
  );
  save(a);
  recordWrite('CreateGithubApp', SYS, user, `Created the GitHub App ${a.name} (${a.slug}, app ${a.id}) on ${a.owner}`);
  return a;
}

/** Ask GitHub which installations the app has now, and keep that list (selected ones with their repositories). */
async function refreshInstallations(): Promise<number> {
  const a = need();
  const seen: number[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await gh<GhInstallation[]>(a.api_url, `/app/installations?per_page=100&page=${page}`, { auth: appJwt(a) });
    if (r.status === 401) throw new HttpError(502, { code: 'err.githubApp.githubRefusedTheGithubAppS2' });
    if (r.status !== 200 || !Array.isArray(r.json))
      throw new HttpError(502, { code: 'err.githubApp.githubAnsweredStatusForTheApp', params: { status: r.status } });
    for (const i of r.json) {
      upsertInstallation(i);
      seen.push(i.id);
    }
    if (r.json.length < 100) break;
  }
  for (const r of installations()) if (!seen.includes(r.id)) core.db.run('DELETE FROM github_app_installations WHERE id = ?', r.id);
  repoCache.clear();
  imageSourcesChanged();
  // what the selected ones cover, so pushes and clones know without asking
  await Promise.all(
    installations()
      .filter((r) => r.selection === 'selected' && !r.suspended)
      .map((r) => cachedRepos(r.id).catch(() => [])),
  );
  return seen.length;
}

// ------------------------------------------------------------------ status (GET /app, asked at most once in five minutes)
type KeyCheck = { key_ok: boolean | null; installations_count: number | null; public: boolean | null };
/**
 * What GitHub said about the app: one answer (a promise, so callers at the same moment share one request) kept for
 * five minutes, or 30 seconds when GitHub did not answer. Saving or removing the app, an installation event and
 * RefreshGithubAppInstallations forget it. A read that must not ask GitHub (the dashboard's) uses it only while fresh.
 */
const KEY_CHECK_MS = 5 * 60_000;
const KEY_UNKNOWN_MS = 30_000;
let statusCache: { at: number; ttl: number; p: Promise<KeyCheck> } | null = null;
const freshCheck = () => (statusCache && Date.now() - statusCache.at < statusCache.ttl ? statusCache.p : null);
/**
 * Whether the app is public (any account can install it, and Vigil then hears that account's events and
 * lists its repositories to admins). GET /app says so when it carries `public`; otherwise the app's page asked
 * with no login (GET /apps/{slug}) answers only for a public app. Asked at most every 10 minutes, or on a refresh.
 */
let publicCache: { at: number; slug: string; public: boolean | null } | null = null;
async function publicCheck(a: StoredApp, fromApp: unknown): Promise<boolean | null> {
  if (typeof fromApp === 'boolean') return (publicCache = { at: Date.now(), slug: a.slug, public: fromApp }).public;
  if (publicCache && publicCache.slug === a.slug && Date.now() - publicCache.at < 600_000) return publicCache.public;
  if (!a.slug) return null;
  let pub: boolean | null = null;
  try {
    const r = await gh(a.api_url, `/apps/${encodeURIComponent(a.slug)}`, { timeout: 5000 });
    pub = r.status === 200 ? true : r.status === 404 ? false : null;
  } catch {
    // GitHub not answering: unknown
  }
  publicCache = { at: Date.now(), slug: a.slug, public: pub };
  return pub;
}
function keyCheck(a: StoredApp): Promise<KeyCheck> {
  const have = freshCheck();
  if (have) return have;
  const entry = { at: Date.now(), ttl: KEY_CHECK_MS, p: askGithub(a) };
  statusCache = entry;
  void entry.p.then((c) => {
    if (c.key_ok === null) entry.ttl = KEY_UNKNOWN_MS;
  });
  return entry.p;
}
async function askGithub(a: StoredApp): Promise<KeyCheck> {
  const check: KeyCheck = { key_ok: null, installations_count: null, public: null };
  try {
    const r = await gh<{ installations_count?: number; permissions?: Record<string, string>; events?: string[]; public?: unknown }>(
      a.api_url,
      '/app',
      { auth: appJwt(a), timeout: 5000 },
    );
    check.key_ok = r.status === 200 ? true : r.status === 401 ? false : null;
    if (typeof r.json?.installations_count === 'number') check.installations_count = r.json.installations_count;
    if (r.status === 200) check.public = await publicCheck(a, r.json?.public);
    // what the owner gave it on GitHub since
    if (r.status === 200 && r.json?.permissions && Array.isArray(r.json.events)) {
      const cur = stored();
      if (
        cur &&
        (JSON.stringify(cur.permissions) !== JSON.stringify(r.json.permissions) ||
          JSON.stringify(cur.events) !== JSON.stringify(r.json.events))
      ) {
        core.db.kvSet(KEY, { ...cur, permissions: r.json.permissions, events: r.json.events });
      }
    }
  } catch {
    // GitHub not answering: unknown
  }
  return check;
}

/** The app's state; `ask_github: false` never calls GitHub (what it said lately, if anything: the dashboard's check). */
async function status(o: { ask_github?: boolean } = {}) {
  const a = stored();
  const reach = publicReach();
  const rows = installations();
  const base = {
    configured: !!a,
    public_url: publicUrl(),
    reachable: reach.reachable,
    unreachable_reason: reach.reason,
    webhook_url: webhookUrl(),
    redirect_url: createdUrl(),
    setup_url: setupUrl(),
    callback_url: callbackUrl(),
    server_url: defaultWeb(),
    api_url: defaultApi(),
    suggested_name: suggestedName(),
    permissions: Object.entries(APP_PERMISSIONS).map(([name, level]) => ({ name, level, why: PERMISSION_REASONS[name] })),
    events: [...APP_EVENTS],
    always_events: [...ALWAYS_EVENTS],
    installations: rows.length,
    repositories: rows.every((r) => r.selection === 'selected') ? rows.reduce((n, r) => n + r.repo_count, 0) : null,
    deliveries: core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM github_app_deliveries')?.n ?? 0,
    /** everything that takes the app's pushes has its repository checked for new commits */
    poll: appPolls(),
  };
  if (!a) return { ...base, app: null };
  let check: KeyCheck | null = null;
  let error: string | undefined;
  try {
    check = o.ask_github === false ? await (freshCheck() ?? null) : await keyCheck(a);
  } catch (e) {
    error = (e as Error).message;
  }
  return {
    ...base,
    app: {
      ...appView(stored() ?? a),
      key_ok: check?.key_ok ?? null,
      key_error: error,
      installations_on_github: check?.installations_count ?? null,
      public: check?.public ?? null,
    },
  };
}

// ------------------------------------------------------------------ deliveries
interface Triggered {
  type: string;
  id: string;
  name: string;
  operation?: string;
  run_id?: string;
  queued?: boolean;
  ignored?: string;
  error?: string;
  /** why it did not run, by its code (Core's catalog), for the UI to say in the reader's language */
  say?: Coded;
}
/** the deliveries Settings › GitHub lists */
const KEEP_DELIVERIES = 500;
/**
 * What makes a delivery once (its id and its body's hash), kept apart from that list and far longer: 30
 * days or 100,000 deliveries. A push older than a day is refused besides, so a signed body kept past that is no use.
 */
const SEEN_DAYS = 30;
const KEEP_SEEN = 100_000;
const STALE_PUSH_MS = 86_400_000;
let seenSincePrune = 0;

/** When GitHub was pushed to: repository.pushed_at (Unix seconds in a push event). A commit's own time says nothing of it. */
function pushedAt(p: Record<string, unknown>): number | undefined {
  const at = (p.repository as { pushed_at?: unknown } | undefined)?.pushed_at;
  if (typeof at === 'number' && Number.isFinite(at)) return at * 1000;
  if (typeof at === 'string' && Number.isFinite(Date.parse(at))) return Date.parse(at);
  return undefined;
}

/** Over the bytes GitHub sent, as GitHub signed them (a BOM or a bad byte is not dropped first). */
function verifySignature(secret: string, raw: Buffer, header: string | undefined): boolean {
  const want = createHmac('sha256', secret).update(raw).digest('hex');
  const given = (header ?? '')
    .trim()
    .replace(/^sha256=/i, '')
    .toLowerCase();
  // the comparison costs the same whatever was sent (webhooks.ts safeEqual hashes both sides first)
  return safeEqual(given, want) && given.length === 64;
}
const STAND_IN = randomBytes(32).toString('hex');

/** The git source an app, build or blueprint deploys from. */
function sourceOf(r: Hookable): { provider: string; repo: string } | undefined {
  const c = r.config as unknown as { git_provider?: string; repo?: string; files_on_host?: boolean; source?: string };
  // an app takes its git source only when it deploys from git
  if (r.type === 'App' && c.source !== 'git') return undefined;
  if (c.files_on_host || !c.repo) return undefined;
  return { provider: c.git_provider || 'github.com', repo: c.repo };
}

const KINDS: [Slug, 'App' | 'Build' | 'Blueprint', string][] = [
  ['app', 'App', 'deploy'],
  ['build', 'Build', 'build'],
  // a sync the app's push reaches refreshes its pending changes (its pending alert says so); applying
  // them stays a person's step, as before the app (ApplyBlueprint applies at once, as whoever saved the sync)
  ['blueprint', 'Blueprint', 'refresh'],
];

/** Every app, build and blueprint whose source is a repository on the app's host (owner/name), with what a push makes it do. */
function onAppHost(a: StoredApp): { slug: Slug; action: string; r: Hookable; repo: string }[] {
  const out: { slug: Slug; action: string; r: Hookable; repo: string }[] = [];
  for (const [slug, type, action] of KINDS) {
    for (const r of allResources(type) as Hookable[]) {
      const s = sourceOf(r);
      const repo = s && repoOnHost(a, s.provider, s.repo);
      if (!repo) continue;
      out.push({ slug, action, r, repo });
    }
  }
  return out;
}

/**
 * Why the app does nothing for a resource, or undefined when it may: the resource (as stored now) must
 * have been saved last by an admin or by Vigil, as for reading with the app.
 * A non-admin's resource is neither run nor reported on by the app; an admin's save approves it.
 */
function notAdminSaved(r: Hookable): { reason: string; say: Coded } | undefined {
  const now = (findResource(r.type, r.id) as Hookable | undefined) ?? r;
  const s = savedLastByAdmin(now);
  if (!s.ok)
    return {
      reason: `Not run from the GitHub App: ${now.name} was last saved by ${s.by ?? 'someone'}, who is not an admin. An admin's save approves it.`,
      say: coded('gh.notAdminSaved', { name: now.name, by: s.by ?? '', known: s.by ? 'yes' : 'no' }),
    };
  return undefined;
}

/** Every resource a push to this repository reaches (whether it runs is triggerFor's: it must opt in). */
function onRepo(a: StoredApp, full: string): { slug: Slug; action: string; r: Hookable }[] {
  const lower = full.toLowerCase();
  return onAppHost(a).filter((x) => x.repo.toLowerCase() === lower);
}

/**
 * What a push or release from the app runs, for Settings › GitHub: every app, build and blueprint on
 * a repository an installation covers, and whether it takes the app's deliveries (it opted in, its webhooks are on,
 * and it is not manual only), with its triggers in a sentence. Runs first.
 */
function pushTargets(a: StoredApp) {
  return onAppHost(a)
    .filter((x) => coverFor(appHost(a), x.repo))
    .map(({ r, repo }) => {
      const c = r.config as unknown as { webhook_enabled?: boolean; deploy_on?: { github_app?: boolean; manual?: boolean } };
      const on = c.webhook_enabled !== false;
      const unsaved = notAdminSaved(r);
      const why = !on ? coded('hook.webhooksOff', { name: r.name }) : unsaved && c.deploy_on?.github_app ? unsaved.say : undefined;
      return {
        type: r.type,
        id: r.id,
        name: r.name,
        repo,
        runs: on && !unsaved && !!c.deploy_on?.github_app && !c.deploy_on?.manual,
        summary: !on ? `Webhooks are turned off for ${r.name}.` : unsaved && c.deploy_on?.github_app ? unsaved.reason : triggerSummary(r),
        // the UI's words: why it does not run, by its code, else its triggers as they are in effect (said by the UI)
        ...(why ? { say: why } : { triggers: triggersInEffect(r) }),
      };
    })
    .sort((x, y) => Number(y.runs) - Number(x.runs) || x.name.localeCompare(y.name));
}

/** Whether a push from the GitHub App would run this resource now (the same rule as pushTargets' `runs`). */
export function appTakesPushes(r: Hookable): boolean {
  const a = stored();
  if (!a) return false;
  return pushTargets(a).some((x) => x.type === r.type && x.id === r.id && x.runs);
}

/** Whether everything that takes the app's pushes has its repository checked for new commits (SetGithubAppPolling). */
export const appPolls = () => !!stored() && core.db.kvGet<boolean>(POLL_KEY) === true;
/** Everything a push from the app would run now, as `Type:id` (appTakesPushes for many at once: one pass over them). */
export function appPushTakers(): Set<string> {
  const a = stored();
  return new Set(a ? pushTargets(a).flatMap((x) => (x.runs ? [`${x.type}:${x.id}`] : [])) : []);
}

/** A release as a check reads it from GitHub. */
export interface PolledRelease {
  id: number;
  tag: string;
  prerelease: boolean;
  draft: boolean;
  /** when it was published (ms) */
  at?: number;
  commit?: string;
}
/**
 * Whether the app reads a resource's repository for it, and through which installation: one covers the repository and
 * an admin (or Vigil) saved the resource last (as for cloning with the app). Asked for each resource by
 * itself: what the app read for one is never another's because they name the same repository.
 */
export function appReadsFor(r: Hookable): { app: StoredApp; cover: AppCover } | undefined {
  const a = stored();
  const src = a ? sourceOf(r) : undefined;
  const full = a && src ? repoOnHost(a, src.provider, src.repo) : undefined;
  const cover = a && full ? coverFor(appHost(a), full) : undefined;
  if (!a || !cover || notAdminSaved(r)) return undefined;
  return { app: a, cover };
}

/**
 * A resource's repository read through the app's API, when an installation covers it and an admin (or Vigil) saved it
 * last (as for cloning with the app): each branch's commit, each tag's (the tag object's for an annotated tag: a moved
 * tag is a new object), and the latest releases. Undefined when the app does not cover it (the agent asks with git
 * instead). The token is for that one repository and goes in a header only.
 */
export async function appPollRefs(
  r: Hookable,
  want: { tags: boolean; releases: boolean },
): Promise<
  | {
      repo: string;
      installation: number;
      heads: Record<string, string>;
      tags: Record<string, string>;
      releases?: PolledRelease[];
    }
  | undefined
> {
  const reads = appReadsFor(r);
  if (!reads) return undefined;
  const { app: a, cover: c } = reads;
  const token = await installationToken(c.installation, { repo: c.repo, permissions: { contents: 'read', metadata: 'read' } });
  const refs = async (kind: 'heads' | 'tags') => {
    const x = await gh<{ ref?: unknown; object?: { sha?: unknown } }[]>(a.api_url, `/repos/${c.repo}/git/matching-refs/${kind}`, {
      auth: token,
      timeout: 30_000,
    });
    if (x.status === 404) throw new HttpError(404, { code: 'err.poll.githubRepoUnread', params: { repo: c.repo } });
    if (x.status !== 200 || !Array.isArray(x.json))
      throw new HttpError(502, { code: 'err.poll.githubAnswered', params: { status: x.status, repo: c.repo } });
    const out: Record<string, string> = {};
    const prefix = `refs/${kind}/`;
    for (const y of x.json)
      if (typeof y?.ref === 'string' && y.ref.startsWith(prefix) && typeof y.object?.sha === 'string')
        out[y.ref.slice(prefix.length)] = y.object.sha;
    return out;
  };
  const heads = await refs('heads');
  const tags = want.tags ? await refs('tags') : {};
  let releases: PolledRelease[] | undefined;
  if (want.releases) {
    const x = await gh<
      { id?: unknown; tag_name?: unknown; prerelease?: unknown; draft?: unknown; published_at?: unknown; target_commitish?: unknown }[]
    >(a.api_url, `/repos/${c.repo}/releases?per_page=20`, { auth: token, timeout: 30_000 });
    if (x.status !== 200 || !Array.isArray(x.json))
      throw new HttpError(502, { code: 'err.poll.githubAnswered', params: { status: x.status, repo: c.repo } });
    releases = x.json
      .filter((y) => typeof y?.id === 'number' && typeof y.tag_name === 'string')
      .map((y) => ({
        id: y.id as number,
        tag: y.tag_name as string,
        prerelease: y.prerelease === true,
        draft: y.draft === true,
        at: typeof y.published_at === 'string' && Number.isFinite(Date.parse(y.published_at)) ? Date.parse(y.published_at) : undefined,
        commit: typeof y.target_commitish === 'string' && /^[0-9a-f]{40}$/.test(y.target_commitish) ? y.target_commitish : undefined,
      }));
  }
  return { repo: c.repo, installation: c.installation, heads, tags, releases };
}

/**
 * The commit of a push the app ran marked with how it goes: pending while it waits for the resource to be free
 * (work-queue.ts says when it starts) and while it runs, then how it went.
 */
export function reportRun(c: CommitReport, r: Hookable, slug: Slug, out: { started?: StartedExecution; waits?: boolean }) {
  if (!/^[0-9a-f]{40}$/.test(c.sha) || !VERB[slug]) return;
  const { installation, repo, sha } = c;
  const [working, done, failed] = VERB[slug];
  if (out.waits) return void reportStatus(installation, repo, sha, r, slug, 'pending', '', `${r.name} is busy: this runs next`);
  const run = out.started;
  if (!run) return;
  // written down until its end is reported: a stop of Core in between ends the run without this one's `done`
  const key = `${OPEN_STATUS}${run.update.id}:${sha}`;
  kept(() => core.db.kvSet(key, { report: c, id: r.id, type: r.type, slug } satisfies OpenStatus));
  // one after the other: GitHub keeps the status it got last
  const first = reportStatus(installation, repo, sha, r, slug, 'pending', run.update.id, `${working} ${r.name}`);
  void run.done.then(async (u) => {
    await first;
    await reportStatus(
      installation,
      repo,
      sha,
      r,
      slug,
      u.success ? 'success' : 'failure',
      u.id,
      u.success ? `${done} ${r.name}` : `${failed}: ${r.name}`,
    );
    kept(() => core.db.run('DELETE FROM kv WHERE key = ?', key));
  });
}
/** A store that cannot be written now (a full disk) stops no report, and never Core. */
function kept(write: () => void) {
  try {
    write();
  } catch (e) {
    log.error('GitHub App: a commit status under way was not written down', e);
  }
}
/** A commit marked as pending on GitHub, while its run goes (kv, by run and commit). */
const OPEN_STATUS = 'commit_status:';
interface OpenStatus {
  report: CommitReport;
  type: Hookable['type'];
  id: string;
  slug: Slug;
}
/** A run a stop of Core cut off: its commits, still pending on GitHub, are marked as failed. */
function reportInterrupted(u: Run) {
  const from = `${OPEN_STATUS}${u.id}:`;
  for (const { key, value } of core.db.all<{ key: string; value: string }>(
    'SELECT key, value FROM kv WHERE key >= ? AND key < ?',
    from,
    `${from}~`,
  )) {
    core.db.run('DELETE FROM kv WHERE key = ?', key);
    const o = json<OpenStatus | undefined>(value, undefined);
    const r = o && (findResource(o.type, o.id) as Hookable | undefined);
    if (!o || !r) continue;
    const { installation, repo, sha } = o.report;
    void reportStatus(installation, repo, sha, r, o.slug, 'failure', u.id, `${VERB[o.slug]![2]}: ${r.name}`);
  }
}
/** Work that waited: its commits marked with its run, or with an error when it never started. */
function reportQueued(target: { type: string; id: string }, reports: CommitReport[], run: StartedExecution | undefined) {
  const kind = KINDS.find(([, type]) => type === target.type);
  const r = kind && (findResource(kind[1], target.id) as Hookable | undefined);
  if (!r) return;
  for (const c of reports)
    if (run) reportRun(c, r, kind[0], { started: run });
    else void reportStatus(c.installation, c.repo, c.sha, r, kind[0], 'error', '', `${r.name} did not start`);
}

/** A commit marked with how its run went (Statuses: write), when the installation granted it. Never throws. */
async function reportStatus(
  installation: number,
  repo: string,
  sha: string,
  r: Hookable,
  slug: Slug,
  state: 'pending' | 'success' | 'failure' | 'error',
  run_id: string,
  description: string,
) {
  try {
    const row = installationRow(installation);
    if (!row || json<Record<string, string>>(row.permissions, {}).statuses !== 'write') return;
    // only for what an admin saved last, asked again when the run ends
    if (notAdminSaved(r)) return;
    const a = need();
    const token = await installationToken(installation, { repo, permissions: { statuses: 'write' } });
    await gh(a.api_url, `/repos/${repo}/statuses/${sha}`, {
      method: 'POST',
      auth: token,
      body: {
        state,
        target_url: run_id ? `${publicUrl()}/activity/${run_id}` : `${publicUrl()}/activity`,
        description: description.slice(0, 140),
        context: `vigil/${slug}/${r.name}`.slice(0, 100),
      },
    });
  } catch (e) {
    log.error(`GitHub App: the commit status for ${r.name} was not sent: ${(e as Error).message}`);
  }
}

const VERB: Record<string, [string, string, string]> = {
  app: ['Deploying', 'Deployed', 'The deploy failed'],
  build: ['Building', 'Built', 'The build failed'],
  repo: ['Pulling', 'Pulled', 'The pull failed'],
  sync: ['Applying', 'Applied', 'The blueprint failed'],
};

/**
 * A push or a release, read as every signed webhook's is (parseGitEvent) and handed whole to the path they all take
 * (webhooks.ts runHook) for each resource on the repository: triggerFor alone decides what runs (which branches, tags
 * and releases) and on which ref, so the app never matches refs of its own, and a tag or a release deploys exactly
 * that tag. receive() took the delivery already, so it is handed on with no delivery key (taken once, not twice).
 */
function routeEvent(
  a: StoredApp,
  ev: GitEvent,
  p: Record<string, unknown>,
  installation: number,
): { outcome: string; triggered: Triggered[]; repo: string; ref?: string } {
  const repo = String((p.repository as { full_name?: unknown } | undefined)?.full_name ?? '');
  const ref = ev.ref;
  if (!repo) return { outcome: `No repository in the ${ev.event}`, triggered: [], repo, ref };
  const sha = ev.commit && /^[0-9a-f]{40}$/.test(ev.commit) && !/^0+$/.test(ev.commit) ? ev.commit : undefined;
  const triggered: Triggered[] = [];
  for (const { slug, action, r } of onRepo(a, repo)) {
    const t: Triggered = { type: r.type, id: r.id, name: r.name };
    // the app runs, and reports on, only what an admin (or Vigil) saved last
    const unsaved = notAdminSaved(r);
    if (unsaved) {
      triggered.push({ ...t, ignored: unsaved.reason, say: unsaved.say });
      continue;
    }
    const report = sha && installation ? { installation, repo, sha } : undefined;
    const out = runHook(slug, r, action, ev, p, { parent: 'github-app', ...(report ? { report } : {}) });
    if (out.body.ignored) {
      t.ignored = out.body.reason;
      if (out.say) t.say = out.say;
    } else if (out.body.error) t.error = out.body.error;
    else {
      t.operation = out.body.operation;
      t.run_id = out.body.run_id;
      t.queued = out.body.queued;
    }
    triggered.push(t);
    if (report) reportRun(report, r, slug, out);
  }
  const ran = triggered.filter((t) => t.operation);
  const outcome = !triggered.length
    ? `Nothing in Vigil deploys ${repo}`
    : ran.length
      ? ran.map((t) => `${t.operation}${t.queued ? ' (queued)' : ''} on ${t.name}`).join('; ')
      : triggered.map((t) => t.ignored ?? `${t.name}: ${t.error}`).join('; ');
  return { outcome, triggered, repo, ref };
}

function applyInstallationEvent(event: string, p: Record<string, unknown>, installation: number): string {
  const action = String(p.action ?? '');
  const inst = (p.installation ?? {}) as GhInstallation;
  forgetTokens(installation);
  repoCache.delete(installation);
  statusCache = null;
  const names = (k: string) =>
    Array.isArray(p[k]) ? (p[k] as { full_name?: unknown }[]).map((x) => String(x.full_name ?? '')).filter(Boolean) : [];
  if (event === 'installation') {
    const who = inst.account?.login ?? installationRow(installation)?.account ?? `installation ${installation}`;
    if (action === 'deleted') {
      core.db.run('DELETE FROM github_app_installations WHERE id = ?', installation);
      imageSourcesChanged();
      return `Removed from ${who}`;
    }
    if (action === 'created') {
      upsertInstallation(inst, inst.repository_selection === 'selected' ? names('repositories') : []);
      return `Installed on ${who}`;
    }
    if (action === 'suspend' || action === 'unsuspend') {
      if (installationRow(installation))
        core.db.run(
          'UPDATE github_app_installations SET suspended = ?, updated_at = ? WHERE id = ?',
          action === 'suspend' ? 1 : 0,
          Date.now(),
          installation,
        );
      else upsertInstallation({ ...inst, suspended_at: action === 'suspend' ? new Date().toISOString() : null });
      return action === 'suspend' ? `Suspended on ${who}` : `Resumed on ${who}`;
    }
    if (installationRow(installation) || inst.account) upsertInstallation(inst);
    return action === 'new_permissions_accepted' ? `${who} accepted the app's new permissions` : `Installation ${action} on ${who}`;
  }
  // installation_repositories: added, removed, and the selection
  const row = installationRow(installation);
  if (!row) {
    if (inst.account) upsertInstallation(inst, names('repositories_added'));
    return `Repositories changed on ${inst.account?.login ?? `installation ${installation}`}`;
  }
  const selection = p.repository_selection === 'all' ? 'all' : p.repository_selection === 'selected' ? 'selected' : row.selection;
  const removed = new Set(names('repositories_removed').map((x) => x.toLowerCase()));
  const list = [...reposOf(row).filter((x) => !removed.has(x.toLowerCase())), ...names('repositories_added')];
  const unique = [...new Map(list.map((x) => [x.toLowerCase(), x])).values()];
  core.db.run(
    'UPDATE github_app_installations SET selection = ?, repos = ?, repo_count = ?, updated_at = ? WHERE id = ?',
    selection,
    JSON.stringify(selection === 'all' ? [] : unique),
    selection === 'all' ? 0 : unique.length,
    Date.now(),
    installation,
  );
  const added = names('repositories_added').length;
  return `${row.account}: ${added} added, ${removed.size} removed${selection === 'all' ? ' (all repositories)' : ''}`;
}

/** One delivery from GitHub: verified, once only, recorded, then applied. */
async function receive(raw: Buffer, h: { event?: string; delivery?: string; signature?: string }) {
  const a = stored();
  let secret = STAND_IN;
  try {
    if (a) secret = reveal(a, 'webhook_secret');
  } catch {
    // no secret to open yet: deliveries are checked against a stand-in that matches nothing
  }
  const signed = verifySignature(secret, raw, h.signature);
  if (!a || !signed)
    return { status: 401 as const, body: { error: "No X-Hub-Signature-256, or it does not match the GitHub App's webhook secret" } };
  const delivery = h.delivery ?? '';
  if (!/^[\w-]{1,100}$/.test(delivery)) return { status: 400 as const, body: { error: 'No X-GitHub-Delivery id' } };
  const event = (h.event ?? '').slice(0, 60);
  let p: Record<string, unknown>;
  try {
    p = raw.length ? (JSON.parse(raw.toString('utf8')) as Record<string, unknown>) : {};
  } catch {
    return { status: 400 as const, body: { error: 'The body is not JSON' } };
  }
  const installation = Number((p.installation as { id?: unknown } | undefined)?.id ?? 0) || 0;
  // a push GitHub made over a day ago is a replay of a kept body, whatever its delivery id
  const at = event === 'push' ? pushedAt(p) : undefined;
  if (at !== undefined && Date.now() - at > STALE_PUSH_MS)
    return {
      status: 400 as const,
      body: { error: `This push was made ${new Date(at).toISOString()}, over a day ago: Vigil runs a push only when it is new` },
    };
  // each delivery once, and each signed body once (the signature does not cover the delivery id), for 30 days
  const now = Date.now();
  const body_sha = sha(raw);
  const fresh = core.db.run('INSERT OR IGNORE INTO github_app_seen (id, body_sha, ts) VALUES (?, ?, ?)', delivery, body_sha, now);
  if (!Number(fresh.changes)) return { status: 409 as const, body: { error: 'This delivery was received already' } };
  core.db.run('DELETE FROM github_app_seen WHERE ts < ?', now - SEEN_DAYS * 86_400_000);
  if (++seenSincePrune >= 1000) {
    seenSincePrune = 0;
    core.db.run('DELETE FROM github_app_seen WHERE ts < (SELECT ts FROM github_app_seen ORDER BY ts DESC LIMIT 1 OFFSET ?)', KEEP_SEEN - 1);
  }
  // the list Settings › GitHub shows (the last 500): a row of the same id or body from beyond 30 days gives way
  core.db.run(
    'INSERT OR REPLACE INTO github_app_deliveries (id, body_sha, ts, event, action, installation, repo, ref, ok, outcome, triggered) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
    delivery,
    body_sha,
    now,
    event,
    String(p.action ?? ''),
    installation,
    String((p.repository as { full_name?: unknown } | undefined)?.full_name ?? ''),
    '',
    'Received',
    '[]',
  );
  core.db.run(
    'DELETE FROM github_app_deliveries WHERE id NOT IN (SELECT id FROM github_app_deliveries ORDER BY ts DESC LIMIT ?)',
    KEEP_DELIVERIES,
  );
  const done = (outcome: string, triggered: Triggered[] = [], extra: { repo?: string; ref?: string; ok?: boolean } = {}) => {
    core.db.run(
      'UPDATE github_app_deliveries SET outcome = ?, triggered = ?, ok = ?, repo = COALESCE(?, repo), ref = COALESCE(?, ref) WHERE id = ?',
      outcome.slice(0, 2000),
      JSON.stringify(triggered),
      extra.ok === false ? 0 : 1,
      extra.repo ?? null,
      extra.ref ?? null,
      delivery,
    );
    return { status: 202 as const, body: { ok: true, outcome, triggered } };
  };
  try {
    if (event === 'ping') return { ...done('Pong: GitHub reaches Vigil'), status: 200 as const };
    if (event === 'installation' || event === 'installation_repositories') return done(applyInstallationEvent(event, p, installation));
    if (event === 'push' || event === 'release') {
      // read as a resource's own webhook's would be, and marked as the app's: triggerFor runs only what opted in
      const ev: GitEvent = {
        ...parseGitEvent('github', (n) => (n.toLowerCase() === 'x-github-event' ? event : undefined), p),
        via: 'github-app',
      };
      const r = routeEvent(a, ev, p, installation);
      const refused = r.triggered.some((t) => t.error);
      // refused without running anything (the saver can no longer run it, a start error): not applied,
      // so not seen, as for a throw: GitHub's redelivery is taken once what stopped it is fixed. One
      // that ran something stays seen, so a redelivery never runs that again.
      if (refused && !r.triggered.some((t) => t.operation)) core.db.run('DELETE FROM github_app_seen WHERE id = ?', delivery);
      return done(r.outcome, r.triggered, { repo: r.repo, ref: r.ref, ok: !refused });
    }
    return done(`Nothing to do for ${event || 'an unnamed event'}`);
  } catch (e) {
    done(`Failed: ${(e as Error).message}`, [], { ok: false });
    // not applied, so not seen: GitHub's redelivery of it (the same id and body) is taken and tried again.
    // The list keeps the failure until the redelivery's row replaces it.
    core.db.run('DELETE FROM github_app_seen WHERE id = ?', delivery);
    return { status: 503 as const, body: { error: (e as Error).message } };
  }
}

// ------------------------------------------------------------------ browser routes (GET, the admin's session)
/** The admin the browser is signed in as, with the session the state is bound to. */
function adminOf(c: Context): { user: User; session: string } {
  const session = getCookie(c, SESSION_COOKIE);
  const user = userFromSession(session, { ip: clientIp(c) });
  if (!user || !session) throw new HttpError(401, { code: 'err.githubApp.signInToVigilFirstAt' });
  if (!isAdmin(user)) throw new HttpError(403, { code: 'err.githubApp.onlyAdminsSetUpTheGithub' });
  return { user, session };
}
/**
 * What a browser route tells the page (created, installed, requested, error) goes as a one-time flash:
 * kept here for 2 minutes, bound to the browser's session cookie, and read once (GET /auth/github-app/flash). The
 * address carries only its id, so a link someone makes up shows nothing.
 */
const FLASH_TTL = 120;
const flashKey = (id: string) => `github_app_flash:${id}`;
interface Flash {
  s: string;
  exp: number;
  said: Record<string, string>;
}
const back = (c: Context, q: Record<string, string>) => {
  if (!Object.keys(q).length) return c.redirect('/settings/github', 302);
  const id = randomBytes(18).toString('base64url');
  core.db.run("DELETE FROM kv WHERE key LIKE 'github_app_flash:%' AND CAST(json_extract(value, '$.exp') AS INTEGER) < ?", now());
  core.db.kvSet(flashKey(id), { s: sha(getCookie(c, SESSION_COOKIE) ?? ''), exp: now() + FLASH_TTL, said: q } satisfies Flash);
  return c.redirect(`/settings/github?flash=${id}`, 302);
};
/** The flash, once, to the browser it was made for (nothing for anyone else, or after 2 minutes). */
function takeFlash(c: Context): Record<string, string> {
  const id = c.req.query('f') ?? '';
  if (!/^[\w-]{1,64}$/.test(id)) return {};
  const f = core.db.kvGet<Flash>(flashKey(id));
  if (!f || f.exp < now() || !safeEqual(f.s, sha(getCookie(c, SESSION_COOKIE) ?? ''))) return {};
  core.db.run('DELETE FROM kv WHERE key = ?', flashKey(id));
  return f.said;
}
const failBack = (c: Context, e: unknown) =>
  back(c, { error: e instanceof HttpError ? e.message : `Something went wrong: ${(e as Error).message}` });

export function githubAppRoutes() {
  const r = new Hono();
  // the hand-over: one of Core's own pages (own-pages.ts), which posts the manifest to GitHub. Its policy lets the
  // form go there and nowhere else
  r.get('/new', (c) => {
    try {
      const { user, session } = adminOf(c);
      const state = c.req.query('state');
      const row = checkState(state, 'manifest', user, session, false);
      const d = row.data as { action: string; manifest: string };
      // form-action covers the redirects after the post too: GitHub's, and its redirect back to Core's public URL
      let back = "'self'";
      try {
        back += ` ${new URL(publicUrl()).origin}`;
      } catch {
        // no public URL yet: only Core itself
      }
      const page = answerOwnPage(c, 'github-app.html', {
        policy: { 'form-action': `${new URL(d.action).origin} ${back}` },
        fill: { action: d.action, manifest: d.manifest },
      });
      // (no built web app: nobody pressed a button to get here; a script posts the manifest it was given itself)
      if (!page) throw new HttpError(503, { code: 'err.githubApp.theWebAppIsNotBuilt' });
      return page;
    } catch (e) {
      return failBack(c, e);
    }
  });
  // GitHub's redirect after the app is made: ?code&state
  r.get('/created', async (c) => {
    try {
      const { user, session } = adminOf(c);
      const row = checkState(c.req.query('state'), 'manifest', user, session, true);
      const d = row.data as { web_url: string; api_url: string };
      const a = await convert(c.req.query('code') ?? '', { web_url: d.web_url, api_url: d.api_url }, user);
      return back(c, { created: a.name });
    } catch (e) {
      return failBack(c, e);
    }
  });
  // GitHub's setup redirect after an install: ?installation_id&setup_action&state
  r.get('/installed', async (c) => {
    try {
      const { user, session } = adminOf(c);
      // installed from GitHub's own page (no state of ours): the installation event tells Vigil, or Refresh does
      if (!c.req.query('state'))
        return back(c, {
          error:
            'GitHub sent this back without a state Vigil gave, so Vigil did not take it from the link. It learns of the installation from GitHub’s own event; Refresh reads it now.',
        });
      checkState(c.req.query('state'), 'install', user, session, true);
      const a = need();
      if (c.req.query('setup_action') === 'request') return back(c, { requested: '1' });
      const id = Number(c.req.query('installation_id'));
      if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, { code: 'err.githubApp.githubSentNoInstallation' });
      // anyone can type an installation id: GitHub, asked as the app, says whose it is
      const g = await gh<GhInstallation>(a.api_url, `/app/installations/${id}`, { auth: appJwt(a) });
      if (g.status === 404) throw new HttpError(404, { code: 'err.githubApp.githubDoesNotKnowThatInstallation' });
      if (g.status !== 200 || !g.json || (g.json.app_id !== undefined && g.json.app_id !== a.id))
        throw new HttpError(502, { code: 'err.githubApp.githubAnsweredStatusForThatInstallation', params: { status: g.status } });
      upsertInstallation(g.json);
      // the repositories are read again at the next refresh
      if (g.json.repository_selection === 'selected') await cachedRepos(id).catch(() => []);
      recordWrite(
        'InstallGithubApp',
        SYS,
        user,
        `Installed the GitHub App on ${g.json.account?.login ?? id} (${g.json.repository_selection === 'selected' ? 'selected repositories' : 'all repositories'})`,
      );
      return back(c, { installed: g.json.account?.login ?? String(id) });
    } catch (e) {
      return failBack(c, e);
    }
  });
  // the app asks for no user sign-in; GitHub may still send someone here
  r.get('/callback', (c) => back(c, {}));
  // what the last of these routes told this browser, once (Settings › GitHub shows it as a toast)
  r.get('/flash', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(takeFlash(c));
  });
  return r;
}

// ------------------------------------------------------------------ the API
function adminCtx(ctx: ApiContext) {
  requireAdmin(ctx.user);
  return ctx;
}

export function registerGithubApp() {
  onInterrupted(reportInterrupted);
  core.db.sql.exec(`
    CREATE TABLE IF NOT EXISTS github_app_installations (
      id INTEGER PRIMARY KEY, account TEXT NOT NULL, account_type TEXT NOT NULL DEFAULT 'User', account_id INTEGER NOT NULL DEFAULT 0,
      avatar_url TEXT NOT NULL DEFAULT '', selection TEXT NOT NULL DEFAULT 'all', repos TEXT NOT NULL DEFAULT '[]', repo_count INTEGER NOT NULL DEFAULT 0,
      permissions TEXT NOT NULL DEFAULT '{}', events TEXT NOT NULL DEFAULT '[]', suspended INTEGER NOT NULL DEFAULT 0, html_url TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS github_app_deliveries (
      id TEXT PRIMARY KEY, body_sha TEXT NOT NULL UNIQUE, ts INTEGER NOT NULL, event TEXT NOT NULL, action TEXT NOT NULL DEFAULT '',
      installation INTEGER NOT NULL DEFAULT 0, repo TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '', ok INTEGER NOT NULL DEFAULT 1,
      outcome TEXT NOT NULL DEFAULT '', triggered TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS github_app_deliveries_ts ON github_app_deliveries(ts DESC);
    CREATE TABLE IF NOT EXISTS github_app_seen (id TEXT PRIMARY KEY, body_sha TEXT NOT NULL UNIQUE, ts INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS github_app_seen_ts ON github_app_seen(ts);
    INSERT OR IGNORE INTO github_app_seen (id, body_sha, ts) SELECT id, body_sha, ts FROM github_app_deliveries;
  `);
  // the avatars of the accounts the app is installed on are the one image this module shows from another host: the
  // page's policy names the hosts GitHub gave for them, and no other (csp.ts)
  addImageSources(() => installations().map((r) => r.avatar_url));
  setGithubAppCover(coverFor);
  setGithubAppReceiver(receive);
  setGithubAppPushCheck(appTakesPushes);
  setQueueReporter(reportQueued);
  addLogScrubber(scrubTokens);
  // every call, app or not: a github_app key someone wrote is dropped even when there is no app
  RpcPeer.prepare = (_m, p, peer) => {
    try {
      return needsPrep(p) ? prep(p, peer) : null;
    } catch (e) {
      // the call fails as a promise, as every caller expects
      return Promise.reject(e);
    }
  };

  read('GetGithubApp', (p: { ask_github?: boolean }, ctx) => (adminCtx(ctx), status({ ask_github: p?.ask_github })), {
    summary:
      "The GitHub App: whether there is one, its name and links, what it asks for, and whether GitHub can reach Core. Never its key or secrets. What GitHub says of the app is asked at most once in five minutes; ask_github: false never asks (the dashboard's check).",
  });
  read(
    'ListGithubAppInstallations',
    (_p, ctx) => {
      adminCtx(ctx);
      const a = stored();
      return a ? installations().map((r) => installationView(a, r)) : [];
    },
    { summary: 'The accounts the GitHub App is installed on, with their repositories (all, or the ones chosen)' },
  );
  read(
    'ListGithubAppRepos',
    async (p: { installation?: number; query?: string }, ctx) => {
      adminCtx(ctx);
      const all = await appRepos(p.query);
      if (!p.installation) return all;
      const row = installationRow(Number(p.installation));
      return row ? all.filter((r) => r.installation === row.account) : [];
    },
    { summary: "Every repository the GitHub App's installations reach (GET /installation/repositories, every page)" },
  );
  read(
    'ListGithubAppDeliveries',
    (p: { limit?: number }, ctx) => {
      adminCtx(ctx);
      const limit = Math.min(Math.max(Number(p.limit) || 50, 1), KEEP_DELIVERIES);
      return core.db
        .all<{
          id: string;
          ts: number;
          event: string;
          action: string;
          installation: number;
          repo: string;
          ref: string;
          ok: number;
          outcome: string;
          triggered: string;
        }>(
          'SELECT id, ts, event, action, installation, repo, ref, ok, outcome, triggered FROM github_app_deliveries ORDER BY ts DESC LIMIT ?',
          limit,
        )
        .map((d) => ({ ...d, ok: !!d.ok, triggered: json<Triggered[]>(d.triggered, []) }));
    },
    { summary: 'What GitHub sent the app lately: time, event, repository, and what each delivery ran' },
  );
  read(
    'ListGithubAppPushTargets',
    (_p, ctx) => {
      adminCtx(ctx);
      const a = stored();
      return a ? pushTargets(a) : [];
    },
    {
      summary:
        "What a push or release from the GitHub App runs: every app, build, repo and blueprint on a repository it covers, and whether each takes the app's deliveries (deploy_on.github_app)",
    },
  );

  write(
    'StartGithubAppManifest',
    (p: { name?: string; org?: string; server_url?: string; api_url?: string }, ctx) => {
      adminCtx(ctx);
      if (stored()) throw new HttpError(409, { code: 'err.githubApp.thereIsAGithubAppAlready' });
      const name = (p.name ?? '').trim() || suggestedName();
      if (name.length > 34) throw new HttpError(400, { code: 'err.githubApp.githubAllowsAppNamesOfUp' });
      const org = (p.org ?? '').trim();
      if (org && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(org))
        throw new HttpError(400, { code: 'err.githubApp.orgIsNotAGithubOrganisation', params: { org } });
      const urls = serverUrls(p.server_url, p.api_url);
      const manifest = manifestOf(name);
      const target = org
        ? `${urls.web_url}/organizations/${encodeURIComponent(org)}/settings/apps/new`
        : `${urls.web_url}/settings/apps/new`;
      // the state goes to GitHub in the form's address and comes back with the code
      const nonceState = makeState('manifest', ctx, { ...urls, manifest: JSON.stringify(manifest), action: '' });
      const action = `${target}?state=${encodeURIComponent(nonceState)}`;
      const nonce = nonceState.split('.')[0];
      const row = core.db.kvGet<StateRow>(`github_app_state:${nonce}`)!;
      core.db.kvSet(`github_app_state:${nonce}`, { ...row, data: { ...row.data, action } });
      return { url: `/auth/github-app/new?state=${encodeURIComponent(nonceState)}`, action, manifest };
    },
    { summary: "Begins GitHub's manifest flow: answers the page that posts the app's manifest to GitHub (admins, from a browser)" },
  );
  write(
    'StartGithubAppInstall',
    (_p, ctx) => {
      adminCtx(ctx);
      const a = need();
      return { url: `${installUrlOf(a)}?state=${encodeURIComponent(makeState('install', ctx))}` };
    },
    { summary: "The GitHub App's install page, with a state its setup redirect is checked against" },
  );
  write(
    'RegisterGithubApp',
    async (
      p: {
        app_id?: number | string;
        private_key?: string;
        webhook_secret?: string;
        client_id?: string;
        client_secret?: string;
        server_url?: string;
        api_url?: string;
      },
      ctx,
    ) => {
      adminCtx(ctx);
      if (stored()) throw new HttpError(409, { code: 'err.githubApp.thereIsAGithubAppAlready2' });
      const id = Number(p.app_id);
      if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, { code: 'err.githubApp.theAppIdIsTheNumber' });
      const pem = (p.private_key ?? '').trim();
      const urls = serverUrls(p.server_url, p.api_url);
      const draft = sealApp(
        {
          id,
          slug: '',
          name: '',
          owner: '',
          owner_type: 'User',
          html_url: '',
          client_id: p.client_id?.trim() ?? '',
          ...urls,
          permissions: {},
          events: [],
          created_at: Date.now(),
          created_by: ctx.user.username,
          source: 'manual',
        },
        { pem, client_secret: p.client_secret?.trim() ?? '', webhook_secret: (p.webhook_secret ?? '').trim() },
      );
      // the key must sign a request GitHub accepts for this app before it is kept
      const r = await gh<{
        slug?: string;
        name?: string;
        owner?: { login?: string; type?: string };
        html_url?: string;
        client_id?: string;
        permissions?: Record<string, string>;
        events?: string[];
      }>(urls.api_url, '/app', { auth: appJwtWith(pem, id) });
      if (r.status === 401 || r.status === 404)
        throw new HttpError(400, {
          code: 'err.githubApp.githubDidNotAcceptThatKey',
          params: { id, ghMessage: ghMessage(r.json) || r.status },
        });
      if (r.status !== 200 || !r.json?.slug)
        throw new HttpError(502, { code: 'err.githubApp.githubAnsweredStatus', params: { status: r.status } });
      const a: StoredApp = {
        ...draft,
        slug: r.json.slug,
        name: r.json.name ?? r.json.slug,
        owner: r.json.owner?.login ?? '',
        owner_type: r.json.owner?.type === 'Organization' ? 'Organization' : 'User',
        html_url: r.json.html_url ?? `${urls.web_url}/apps/${r.json.slug}`,
        client_id: draft.client_id || r.json.client_id || '',
        permissions: r.json.permissions ?? {},
        events: r.json.events ?? [],
      };
      save(a);
      recordWrite('RegisterGithubApp', SYS, ctx.user, `Added the GitHub App ${a.name} (${a.slug}, app ${a.id}) by hand`);
      // the installations are read again at the next refresh
      await refreshInstallations().catch(() => 0);
      return { ok: true, app: appView(a) };
    },
    {
      summary:
        'Keeps an existing GitHub App (its id, private key and webhook secret), checked with GitHub first. GitHub Enterprise Server: server_url (and api_url when it is not <server>/api/v3)',
    },
  );
  write(
    'RefreshGithubAppInstallations',
    async (_p, ctx) => {
      adminCtx(ctx);
      const n = await refreshInstallations();
      statusCache = null;
      publicCache = null;
      return { installations: n };
    },
    { summary: 'Asks GitHub which accounts the app is installed on now, and which repositories each covers' },
  );
  write(
    'SetGithubAppPolling',
    (p: { on: boolean }, ctx) => {
      adminCtx(ctx);
      const a = need();
      if (typeof p?.on !== 'boolean') throw new HttpError(400, { code: 'err.poll.onIsTrueOrFalse' });
      const was = core.db.kvGet<boolean>(POLL_KEY) === true;
      core.db.kvSet(POLL_KEY, p.on);
      statusCache = null;
      if (was !== p.on) {
        const n = pushTargets(a).filter((x) => x.runs).length;
        recordWrite(
          'SetGithubAppPolling',
          SYS,
          ctx.user,
          p.on
            ? `Check for new commits is on for the GitHub App ${a.name}: the repository of everything that takes its pushes (${n} now) is asked on its schedule, and what moved runs as its push would`
            : `Check for new commits is off for the GitHub App ${a.name}: only its deliveries run what takes its pushes`,
        );
      }
      return { ok: true, poll: p.on };
    },
    {
      summary:
        "Turns on (or off) checking for new commits for everything that takes the GitHub App's pushes: for a Vigil GitHub cannot reach. Their repositories are asked through the app's API on their schedule, and what moved runs as the app's push would (admins)",
    },
  );
  write(
    'RemoveGithubApp',
    (_p, ctx) => {
      adminCtx(ctx);
      const a = need();
      save(null);
      core.db.kvSet(POLL_KEY, false);
      core.db.run('DELETE FROM github_app_installations');
      core.db.run('DELETE FROM github_app_deliveries');
      repoCache.clear();
      imageSourcesChanged();
      recordWrite(
        'RemoveGithubApp',
        SYS,
        ctx.user,
        `Removed the GitHub App ${a.name} (${a.slug}) from Vigil. It still exists on GitHub until it is deleted there: ${settingsUrlOf(a)}/advanced`,
      );
      return { ok: true, settings_url: settingsUrlOf(a) };
    },
    { summary: "Forgets the GitHub App's key and secrets, its installations and deliveries. The app itself is deleted on GitHub." },
  );
}
