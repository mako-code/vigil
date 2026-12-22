/**
 * Browsing git for the deploy wizard: your repositories (GitHub's API with an account's token, or a public
 * search), a repository's branches and compose files with what each file runs and asks for, and the raw file.
 * Any other git host is read through a shallow clone on Core's own agent, so Gitea, GitLab and Forgejo work too.
 * Also a curated library of app templates.
 */
import { createHash } from 'node:crypto';
import { DOC_KINDS, documentsOf } from '@vigil/shared/sync-format';
import { COMPOSE_FILE, looksLikeGitAddress, readCompose, type ComposeSummary, type GitSource } from '@vigil/shared';
import { read } from '../api.ts';
import { agent, coreHostServer } from '../agents.ts';
import { core } from '../core.ts';
import { findResource, resourcesWhere } from '../resources.ts';
import { ADMIN_PEER, gitToken } from '../secrets.ts';
import { HttpError } from '../users.ts';
import type { Resource, User } from '@vigil/shared';
import { can, isAdmin } from '../permissions.ts';
import { TEMPLATES, type AppTemplate } from './templates.ts';
import { sourceTemplate, sourceTemplates } from './template-sources.ts';
import {
  appConfigured,
  appRepos,
  coverFor,
  defaultApi,
  repoReadToken,
  type GhRepo,
  type RepositorySummary,
  repoSummary,
} from './github-app.ts';
import { composeText } from './apps.ts';

interface RepoRef {
  provider?: string;
  account?: string;
  repo: string;
  branch?: string;
  /** false: the host is plain http (a git server on the LAN); unset, the host's own setting or an http:// address says */
  https?: boolean;
  /** also list the repository's sync files (YAML) and what each declares (the sync wizard) */
  sync_files?: boolean;
}

/** a Dockerfile by any of its usual names: `Dockerfile`, `Dockerfile.prod`, `api.Dockerfile`, `Containerfile` */
const DOCKERFILE = /(^|\/)([\w.-]+\.)?(Dockerfile|Containerfile)(\.[\w-]+)*$/i;
const MAX_DOCKERFILES = 100;
const notVendored = (f: string) => !/(^|\/)(node_modules|vendor|\.github)\//.test(f);

/** Whether a git host is reached over https: as asked, as its address says, or as its account or Core's config has it. */
function httpsFor(provider: string, asked?: boolean, fromAddress?: boolean): boolean {
  if (asked !== undefined) return asked;
  if (fromAddress !== undefined) return fromAddress;
  const conf = core.config.git_providers.find((g) => g.domain.toLowerCase() === provider.toLowerCase());
  if (conf && conf.https === false) return false;
  const stored = core.db.get<{ https: number }>('SELECT https FROM git_accounts WHERE domain = ? ORDER BY https LIMIT 1', provider);
  return stored ? stored.https !== 0 : true;
}

const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const c = cache.get(key);
  if (c && Date.now() - c.at < ms) return c.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** owner/name from anything a person pastes: a URL, an SSH remote, owner/name. */
function normalizeRepo(input: string): { provider: string; repo: string; https?: boolean } {
  const s = input
    .trim()
    .replace(/\.git$/, '')
    .replace(/(?<!\/)\/+$/, '');
  // for browsing too: an address is read the way git and the agent read it (WHATWG URL), and one with a
  // login, query, fragment, backslash or space (anything that could read as a second host) is refused, not guessed
  if (/[\\\s]/.test(s) || ((/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('git@')) && /[?#]/.test(s)))
    throw new HttpError(400, { code: 'err.github.giveTheRepositorySPlainAddress' });
  const ssh = s.match(/^git@([^:/@]+):([^@]+)$/);
  if (ssh) return { provider: plainHost(ssh[1]), repo: ssh[2] };
  if (/^https?:\/\//i.test(s)) {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      throw new HttpError(400, { code: 'err.github.sIsNotAnAddressGit', params: { s } });
    }
    if (u.username || u.password) throw new HttpError(400, { code: 'err.github.leaveTheLoginOutOfThe' });
    return {
      provider: plainHost(u.host),
      repo: u.pathname.replace(/^\/+/, '').replace(/\/(tree|blob)\/.*$/, ''),
      https: u.protocol === 'https:',
    };
  }
  if (/[@:]/.test(s)) throw new HttpError(400, { code: 'err.github.giveTheRepositorySPlainAddress' });
  return { provider: 'github.com', repo: s };
}
/**
 * Where a read goes, as one host. With no provider, the address (or owner/name on GitHub). With a
 * provider, `repo` is its path; an address there (anything with a scheme, a login, `:`, a backslash or white space)
 * is parsed as git reads it and refused unless its host is that provider, so a known provider never carries a read to
 * another host.
 */
function repoTarget(p: { provider?: string; repo?: string }): { provider: string; repo: string; https?: boolean } {
  const repo = String(p.repo ?? '');
  if (!p.provider) return normalizeRepo(repo);
  const provider = plainHost(p.provider);
  if (/[@:\\\s]/.test(repo)) {
    const n = normalizeRepo(repo);
    if (n.provider.toLowerCase() !== provider.toLowerCase())
      throw new HttpError(400, { code: 'err.github.theGitHostIsProviderAnd', params: { provider, provider2: n.provider } });
    return n;
  }
  return { provider, repo };
}

/** A git host as Vigil sends it to the agent: a name or address with an optional port, nothing else. */
function plainHost(h: string): string {
  const host = h.trim();
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(host) && !/^\[[0-9a-f:.]+\](:\d{1,5})?$/i.test(host))
    throw new HttpError(400, { code: 'err.github.hostIsNotAGitHost', params: { host: host || 'none' } });
  return host;
}

/** GitHub's API: api.github.com unless VIGIL_GITHUB_API_URL (or VIGIL_GITHUB_URL) names another, as for the app. */
async function gh<T>(path: string, token?: string): Promise<T> {
  const r = await fetch(`${defaultApi()}${path}`, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'vigil',
      'x-github-api-version': '2022-11-28',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (r.status === 404) throw new HttpError(404, { code: 'err.github.githubHasNoSuchRepositoryOr' });
  if (r.status === 401) throw new HttpError(502, { code: 'err.github.githubRefusedTheAccountSToken' });
  if (r.status === 403)
    throw new HttpError(429, {
      code: 'err.github.githubSRateLimitWasReached',
      params: { v: token ? '' : '. Add a GitHub account in Settings for a higher limit' },
    });
  if (!r.ok) throw new HttpError(502, { code: 'err.githubApp.githubAnsweredStatus', params: { status: r.status } });
  return (await r.json()) as T;
}

async function ghRaw(repo: string, ref: string, path: string, token?: string): Promise<string> {
  const file = path.split('/').map(encodeURIComponent).join('/');
  const api = defaultApi();
  // raw.githubusercontent.com does not count against the API's hourly quota; another GitHub (an Enterprise Server, a
  // test's fake) serves the file through its API's contents call
  const r =
    api === 'https://api.github.com'
      ? await fetch(`https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/${file}`, {
          headers: { 'user-agent': 'vigil', ...(token ? { authorization: `token ${token}` } : {}) },
          signal: AbortSignal.timeout(15_000),
        })
      : await fetch(`${api}/repos/${repo}/contents/${file}?ref=${encodeURIComponent(ref)}`, {
          headers: { accept: 'application/vnd.github.raw', 'user-agent': 'vigil', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          signal: AbortSignal.timeout(15_000),
        });
  if (!r.ok)
    throw new HttpError(r.status === 404 ? 404 : 502, { code: 'err.github.couldnTReadPathStatus', params: { path, status: r.status } });
  return r.text();
}

/** Core's own host only: never "any connected server", which may be anyone's agent. */
function localServer() {
  const s = coreHostServer();
  if (!s) throw new HttpError(503, { code: 'err.github.repositoriesOnThisHostAreRead' });
  return s;
}

export interface RepoInspection {
  provider: string;
  repo: string;
  description?: string;
  private?: boolean;
  default_branch: string;
  branch: string;
  branches: string[];
  head?: string;
  compose_files: { path: string; dir: string; file: string; summary: ComposeSummary }[];
  /** the Dockerfiles on the branch (`Dockerfile`, `docker/api.Dockerfile`…), shallowest first: what a build picks */
  dockerfiles: string[];
  env_examples: string[];
  stars?: number;
  url: string;
  /** cloned over https (false: a plain http host, as asked or as the GitHub App's host is) */
  https?: boolean;
  /** read with the GitHub App's installation token */
  via?: 'app';
  /** asked for with `sync_files`: each YAML file that declares something for a blueprint, and what ({ App: 2, Workflow: 1 }) */
  sync_files?: { path: string; declares: Record<string, number> }[];
}

/** The documents a blueprint reads (kind: App, kind: Secret…), counted by kind; a file of anything else declares nothing. */
function syncDeclares(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  try {
    for (const d of documentsOf(text))
      if (d.kind && (DOC_KINDS as readonly string[]).includes(d.kind)) out[d.kind] = (out[d.kind] ?? 0) + 1;
  } catch {
    // a file that does not read declares nothing
  }
  return out;
}
/** YAML files a blueprint could read: not a compose file, not vendored, not a workflow, up to MAX_SYNC_FILES */
const MAX_SYNC_FILES = 60;
const syncCandidates = (files: string[]) =>
  files
    .filter(
      (f) =>
        /\.(ya?ml|json)$/i.test(f) &&
        !COMPOSE_FILE.test(f) &&
        !/(^|\/)(package(-lock)?|tsconfig|composer|\.?eslintrc|renovate)\.json$/i.test(f) &&
        !/(^|\/)(node_modules|vendor|target|\.github)\//.test(f),
    )
    .sort(composeOrder)
    .slice(0, MAX_SYNC_FILES);

/** `app`: may read with the GitHub App's installation token (admins only, as with stored accounts). */
async function inspect(ref: RepoRef, app: boolean): Promise<RepoInspection> {
  const n = repoTarget(ref);
  const { provider, repo } = n;
  let token = ref.account ? gitToken(provider, ref.account, { server: ADMIN_PEER }) : undefined;
  const viaApp = !ref.account && app ? await repoReadToken(provider, repo) : undefined;
  if (viaApp) token = viaApp.token;
  const mark = (r: RepoInspection): RepoInspection => (viaApp ? { ...r, https: viaApp.https, via: 'app' } : r);
  if (provider === 'github.com') {
    try {
      return mark(await inspectGithub(provider, repo, ref, token));
    } catch (e) {
      // the API's quota ran out or GitHub is slow: read the repository through a shallow clone instead
      if (!(e instanceof HttpError) || ![429, 502].includes(e.status)) throw e;
    }
  }
  // the scheme: the app's host's own, or a stored account's (Core never takes a token off https because the address or
  // the caller asked for plain http); with no token, as asked, as the address says, or as the host is set up
  const https = viaApp ? viaApp.https : token ? httpsFor(provider) : httpsFor(provider, ref.https, n.https);
  return mark(await inspectByClone(provider, repo, ref, token, viaApp ? { https: viaApp.https, username: 'x-access-token' } : { https }));
}

/** every compose file a repository offers, up to this many (each one is read for its services) */
const MAX_COMPOSE_FILES = 200;
/** branches read from GitHub, a page of 100 at a time, up to this many */
const MAX_BRANCHES = 1000;

/** A repository's branches, every page up to MAX_BRANCHES, its default and the one asked for always among them. */
async function githubBranches(repo: string, token: string | undefined, keep: string[]): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; out.length < MAX_BRANCHES; page++) {
    const batch = await gh<{ name: string }[]>(`/repos/${repo}/branches?per_page=100&page=${page}`, token);
    out.push(...batch.map((b) => b.name));
    if (batch.length < 100) break;
  }
  return [...new Set([...keep.filter(Boolean), ...out])];
}

const composeOrder = (a: string, b: string) => a.split('/').length - b.split('/').length || a.localeCompare(b);

async function inspectGithub(provider: string, repo: string, ref: RepoRef, token?: string): Promise<RepoInspection> {
  {
    const meta = await gh<{ default_branch: string; description: string; private: boolean; stargazers_count: number; html_url: string }>(
      `/repos/${repo}`,
      token,
    );
    const branch = ref.branch || meta.default_branch;
    const [branches, tree] = await Promise.all([
      githubBranches(repo, token, [meta.default_branch, branch]),
      gh<{ tree: { path: string; type: string }[]; truncated: boolean }>(
        `/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
        token,
      ),
    ]);
    const files = tree.tree.filter((t) => t.type === 'blob').map((t) => t.path);
    const composePaths = files
      .filter((f) => COMPOSE_FILE.test(f) && !/(^|\/)(node_modules|vendor|\.github)\//.test(f))
      .sort(composeOrder)
      .slice(0, MAX_COMPOSE_FILES);
    const sync_files = ref.sync_files
      ? // a file that cannot be read declares nothing
        (
          await Promise.all(
            syncCandidates(files).map(async (path) => ({
              path,
              declares: syncDeclares(await ghRaw(repo, branch, path, token).catch(() => '')),
            })),
          )
        ).filter((f) => Object.keys(f.declares).length)
      : undefined;
    const compose_files = await Promise.all(
      composePaths.map(async (path) => {
        // a compose file that cannot be read is listed empty
        const text = await ghRaw(repo, branch, path, token).catch(() => '');
        const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
        return { path, dir, file: path.slice(dir ? dir.length + 1 : 0), summary: readCompose(text) };
      }),
    );
    return {
      provider,
      repo,
      description: meta.description,
      private: meta.private,
      default_branch: meta.default_branch,
      branch,
      branches,
      compose_files,
      dockerfiles: files
        .filter((f) => DOCKERFILE.test(f) && notVendored(f))
        .sort(composeOrder)
        .slice(0, MAX_DOCKERFILES),
      env_examples: files.filter((f) => /(^|\/)\.env(\.example|\.sample|\.template|\.dist)?$/.test(f)),
      sync_files,
      stars: meta.stargazers_count,
      url: meta.html_url,
      https: true,
    };
  }
}

/**
 * what git said, as a person's answer: the status that fits (404 for no such repository or branch, 403 for a
 * sign-in, 502 for a host that cannot be reached) and plain words, never git's raw text with the agent's folders in it.
 * These are a person's typos, not Core's faults: nothing goes to Core's log.
 */
function gitFailure(text: string, provider: string, repo: string): HttpError {
  const t = text ?? '';
  const b = /Remote branch (\S+) not found/i.exec(t)?.[1] ?? /couldn't find remote ref (?:refs\/heads\/)?(\S+)/i.exec(t)?.[1];
  if (b) return new HttpError(404, { code: 'err.github.repoOnProviderHasNoBranch', params: { repo, provider, b } });
  if (
    /repository .* not found|Repository not found|not found: .*repository|returned error: 404|does not appear to be a git repository/i.test(
      t,
    )
  )
    return new HttpError(404, { code: 'err.github.noRepositoryRepoOnProviderOr', params: { repo, provider } });
  if (/Authentication failed|could not read Username|terminal prompts disabled|returned error: 40[13]|Permission denied/i.test(t))
    return new HttpError(403, { code: 'err.github.providerWantsASignInFor', params: { provider, repo } });
  if (/Could not resolve host|Connection refused|timed out|Failed to connect|SSL|certificate|unable to access/i.test(t))
    return new HttpError(502, {
      code: 'err.github.cannotReachProviderV',
      params: { provider, v: /SSL|certificate|wrong version number/i.test(t) ? ' over https (is it plain http?)' : '' },
    });
  // anything else: git's last fatal line, without the paths it names on the agent
  const line = (
    t
      .split('\n')
      .reverse()
      .find((l) => /fatal|error/i.test(l)) ??
    t.split('\n').find(Boolean) ??
    'Reading it failed'
  )
    .replace(/^(fatal|error):\s*/i, '')
    .replace(/'(\/[^']*)'/g, '')
    .trim();
  return new HttpError(502, { code: 'err.github.gitCouldNotReadRepoOn', params: { repo, provider, line } });
}

async function inspectByClone(
  provider: string,
  repo: string,
  ref: RepoRef,
  token?: string,
  how?: { https: boolean; username?: string },
): Promise<RepoInspection> {
  // any other host (or GitHub without API quota): ls-remote for branches, then a shallow clone on Core's agent
  const server = localServer();
  const git: GitSource = {
    provider,
    https: how?.https ?? true,
    repo,
    branch: ref.branch || 'main',
    username: how?.username ?? (ref.account || undefined),
    token,
  };
  const remote = await agent(server.id)
    .call('git.ls_remote', { git }, { timeout: 60_000 })
    .catch((e) => {
      throw gitFailure((e as Error).message, provider, repo);
    });
  // a branch the host does not have is said as such, before any clone
  if (ref.branch && remote.branches.length && !remote.branches.includes(ref.branch))
    throw new HttpError(404, { code: 'err.github.repoOnProviderHasNoBranch2', params: { repo, provider, branch: ref.branch } });
  const branch = ref.branch || remote.head || remote.branches[0] || 'main';
  const dir = `.cache/browse/${createHash('sha1').update(`${provider}/${repo}@${branch}`).digest('hex').slice(0, 16)}`;
  // never its submodules: their addresses are whatever the repository says, past guardBrowse, and nothing here reads them
  const g = await agent(server.id).call('git.ensure', { dir, git: { ...git, branch }, no_submodules: true }, { timeout: 180_000 });
  if (!g.logs.every((l) => l.success)) throw gitFailure(g.logs.find((l) => !l.success)?.stderr ?? '', provider, repo);
  const pattern = `(^|/)((docker-)?compose|app)([.][a-z0-9._-]+)?[.]ya?ml$|(^|/)[.]env([.](example|sample|template|dist))?$|(^|/)([a-z0-9._-]+[.])?(dockerfile|containerfile)([.][a-z0-9_-]+)*$${ref.sync_files ? '|[.](ya?ml|json)$' : ''}`;
  const listing = await agent(server.id).call(
    'command.run',
    {
      cwd: dir,
      command: `git ls-files | grep -iE '${pattern}' | head -${MAX_COMPOSE_FILES * 3 + MAX_DOCKERFILES + (ref.sync_files ? MAX_SYNC_FILES * 3 : 0)}`,
    },
    { timeout: 30_000 },
  );
  const listed = listing.stdout
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);
  const files = listed.filter((f) => COMPOSE_FILE.test(f) || DOCKERFILE.test(f) || /(^|\/)\.env/.test(f));
  const syncPaths = ref.sync_files ? syncCandidates(listed) : [];
  const syncs = syncPaths.length ? (await agent(server.id).call('files.read', { dir, paths: syncPaths })).files : [];
  const composePaths = files
    .filter((f) => COMPOSE_FILE.test(f) && notVendored(f))
    .sort(composeOrder)
    .slice(0, MAX_COMPOSE_FILES);
  const read = await agent(server.id).call('files.read', { dir, paths: composePaths });
  return {
    provider,
    repo,
    default_branch: remote.head ?? branch,
    branch,
    branches: [...new Set([remote.head ?? '', branch, ...remote.branches].filter(Boolean))],
    head: g.hash,
    compose_files: read.files.map((f) => {
      const d = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
      return { path: f.path, dir: d, file: f.path.slice(d ? d.length + 1 : 0), summary: readCompose(f.contents) };
    }),
    dockerfiles: files
      .filter((f) => DOCKERFILE.test(f) && notVendored(f))
      .sort(composeOrder)
      .slice(0, MAX_DOCKERFILES),
    env_examples: files.filter((f) => !COMPOSE_FILE.test(f) && !DOCKERFILE.test(f)),
    sync_files: ref.sync_files
      ? syncs.map((f) => ({ path: f.path, declares: syncDeclares(f.contents) })).filter((f) => Object.keys(f.declares).length)
      : undefined,
    url: `${git.https === false ? 'http' : 'https'}://${provider}/${repo}`,
    https: git.https !== false,
  };
}

const KNOWN_HOSTS = ['github.com', 'gitlab.com', 'codeberg.org', 'bitbucket.org', 'gitea.com'];
/** The git hosts Vigil knows: the public ones, those with an account in the store, those set up in Core's config (VIGIL_GIT_PROVIDERS). */
export function knownGitHosts(): Set<string> {
  return new Set(
    [
      ...KNOWN_HOSTS,
      ...core.db.all<{ domain: string }>('SELECT DISTINCT domain FROM git_accounts').map((r) => r.domain),
      ...core.config.git_providers.map((g) => g.domain),
    ]
      .filter(Boolean)
      .map((d) => d.toLowerCase()),
  );
}

/** Browsing with a stored account reads private repositories with its token: admins only. Other users may
 *  browse public repositories on the hosts Vigil knows, never an arbitrary address (SSRF). */
function guardBrowse(p: { provider?: string; account?: string; repo?: string }, user: User) {
  const admin = user.admin || user.super_admin;
  if (p.account && !admin) throw new HttpError(403, { code: 'err.github.onlyAdminsBrowseRepositoriesWithA' });
  // the host the read will reach (an address in repo included), never only the provider named
  const provider = p.repo ? repoTarget(p).provider : p.provider || 'github.com';
  if (admin) return;
  if (!knownGitHosts().has(provider.toLowerCase()))
    throw new HttpError(403, { code: 'err.github.providerIsNotAGitHost', params: { provider } });
}

function searchRepositories(query: string, token?: string) {
  const search = async () => {
    const path = `/search/repositories?per_page=20&q=${encodeURIComponent(`${query} in:name,description`)}`;
    const { items } = await gh<{ items: GhRepo[] }>(path, token);
    return items.map(repoSummary);
  };
  return token ? search() : cached(`search:${query}`, 60_000, search);
}

async function withSuggestions(mine: RepositorySummary[], query: string, token?: string) {
  if (mine.length >= 5) return mine;
  const more = await searchRepositories(query, token).catch(() => []);
  const known = new Set(mine.map((r) => r.repo));
  return [...mine, ...more.filter((r) => !known.has(r.repo))];
}

const fromLibrary = (t: AppTemplate) => ({ ...t, source: 'library' as const });
const ownTemplate = (s: Resource<'App'>) => ({
  id: s.id,
  name: s.name,
  description: s.description,
  category: 'Yours',
  compose: composeText(s),
  source: 'yours' as const,
});

export function registerGithub() {
  read(
    'ListGitRepos',
    async (p: { provider?: string; account?: string; query?: string }, ctx) => {
      guardBrowse(p, ctx.user);
      // an address pasted into the search box is chosen with Use: it never goes to GitHub's search
      if (p.query && looksLikeGitAddress(p.query)) throw new HttpError(400, { code: 'err.github.thatIsAnAddressNotA' });
      // no account chosen and a GitHub App installed: every repository it reaches, and a public search beside them
      if (!p.account && isAdmin(ctx.user) && appConfigured()) {
        const mine = await appRepos(p.query);
        if (mine.length) {
          if (!p.query?.trim() || (p.provider && p.provider !== 'github.com')) return mine;
          return withSuggestions(mine, p.query);
        }
      }
      const provider = p.provider || 'github.com';
      if (provider !== 'github.com') return [];
      const token = p.account ? gitToken(provider, p.account, { server: ADMIN_PEER }) : undefined;
      if (!token) return p.query?.trim() ? searchRepositories(p.query) : [];
      const mine = await cached(`mine:${p.account}`, 60_000, async () => {
        const path = '/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member';
        return (await gh<GhRepo[]>(path, token)).map(repoSummary);
      });
      if (!p.query) return mine;
      const q = p.query.toLowerCase();
      const hits = mine.filter((r) => r.repo.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));
      return withSuggestions(hits, p.query, token);
    },
    { summary: 'Repositories to deploy from: an account’s own, or a public search' },
  );

  read(
    'InspectGitRepo',
    (p: RepoRef, ctx) => {
      guardBrowse(p, ctx.user);
      // what the GitHub App can read is for admins only, and never served to anyone else from the cache
      const app = isAdmin(ctx.user) && appConfigured();
      return cached(`inspect:${p.provider}:${p.account}:${p.repo}:${p.branch}:${p.https}:${app}:${!!p.sync_files}`, 30_000, () =>
        inspect(p, app),
      );
    },
    {
      summary:
        'A repository’s branches, Dockerfiles and compose files, with the services and variables each compose file declares; with sync_files, its blueprint files (YAML) and what each declares. Plain-http hosts are read over http, never with a token an https account holds.',
    },
  );

  read('ReadGitFile', async (p: RepoRef & { path: string }, ctx) => {
    guardBrowse(p, ctx.user);
    const { provider, repo } = repoTarget(p);
    if (provider !== 'github.com') throw new HttpError(400, { code: 'err.github.readingSingleFilesIsAvailableFor' });
    const token = p.account
      ? gitToken(provider, p.account, { server: ADMIN_PEER })
      : isAdmin(ctx.user) && coverFor(provider, repo)
        ? (await repoReadToken(provider, repo))?.token
        : undefined;
    return { contents: await ghRaw(repo, p.branch || 'HEAD', p.path, token) };
  });

  read('ParseCompose', (p: { contents: string }) => readCompose(p.contents ?? ''));
  read(
    'ListAppTemplates',
    (p: { sources?: ('library' | 'yours' | 'remote')[] }, ctx) => {
      const { sources } = p;
      if (sources != null && (!Array.isArray(sources) || sources.some((s) => !['library', 'yours', 'remote'].includes(s)))) {
        throw new HttpError(400, { code: 'err.github.templateSources' });
      }
      return [
        ...(!sources || sources.includes('library') ? TEMPLATES.map(fromLibrary) : []),
        ...(!sources || sources.includes('yours')
          ? resourcesWhere('App', (s) => s.template && can(ctx.user, { type: 'App', id: s.id }, 'View')).map(ownTemplate)
          : []),
        ...(!sources || sources.includes('remote') ? sourceTemplates() : []),
      ];
    },
    {
      summary:
        'List app templates. Omit sources to include all three categories. Use GetAppTemplate to read a template with its Compose file.',
    },
  );
  // one template whole, for whoever may list them (the wizard reads a source's when it is chosen)
  read('GetAppTemplate', (p: { id?: string }, ctx) => {
    const id = String(p.id ?? '');
    const remote = sourceTemplate(id);
    if (remote) return remote;
    const lib = TEMPLATES.find((t) => t.id === id);
    if (lib) return fromLibrary(lib);
    const s = findResource('App', id);
    if (s?.template && can(ctx.user, { type: 'App', id: s.id }, 'View')) return ownTemplate(s);
    throw new HttpError(404, { code: 'err.github.noSuchTemplate' });
  });
}
