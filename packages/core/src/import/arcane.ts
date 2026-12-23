/**
 * Arcane's API (2.17 and 3.x), as the importer reads it: the key in `X-Api-Key` (System › API keys, or Account › API
 * keys), every call under `<address>/api`, answers in `{ success, data, pagination? }`. Arcane 3.0 moved
 * `/api/environments/…` to `/api/agents/…` and its updates from PUT to PATCH: the version says which (`/api/app/version`,
 * else `/api/version`), and a 404 on the one tried tries the other.
 *
 *   GET {base}                                   agents (3.x) / environments (2.17) → servers to install Vigil's agent on
 *   GET {base}/{id}/projects (+ /{projectId})    projects: compose, `.env` in clear (Arcane layers .env.git and
 *                                                project.env into it), the override file
 *   GET {base}/{id}/gitops/syncs                 git syncs → apps of their repository (branch, compose path)
 *   GET {base}/{id}/webhooks                     webhooks (only to turn the ones of an imported project off)
 *   GET /api/gitops/repositories                 repositories → git accounts (Arcane never returns a token: asked for)
 *   GET /api/registries                          registries → registry accounts (asked for, too)
 *   GET /api/variables                           global variables (.env.global) → secrets in /shared/arcane (a secret
 *                                                one comes back blank: set by hand)
 *   GET /api/users                               counted only
 *
 * The hand-over: a project's sync `{ autoSync: false }` and each enabled webhook of the project or its sync
 * `{ enabled: false }`: PATCH on 3.x; on 2.17 PUT, which replaces the record, so each is read again first
 * (`GET {base}/{id}/gitops/syncs/{syncId}`, `GET {base}/{id}/webhooks`) and sent back as it is now with that one
 * field changed. Records stay; nothing is deleted.
 * Bounded as the other sources: one answer MAX_ANSWER, everything MAX_TOTAL, MAX_PER_KIND of a kind.
 */
import type { ImportListKind, ImportWarning } from '@vigil/shared';
import { envOfFiles, gitOf, pathParts, sharedFolder, type Found, type FoundAccount, type FoundApp, type FoundServer } from './found.ts';
import { CertificateNotTrusted, SourceError, sourceJson, type SourceAddress } from './source-http.ts';
import { plainName, READ_DEADLINE } from './komodo.ts';

const MAX_ANSWER = 16 * 1024 * 1024;
const MAX_TOTAL = 96 * 1024 * 1024;
const MAX_PER_KIND = 2000;
const REQUEST_TIMEOUT = 20_000;
const PAGE = 100;

export interface ArcaneSnapshot {
  version: string;
  /** 'agents' (3.x) or 'environments' (2.17) */
  base: 'agents' | 'environments';
  /** by app id (`<env>/<project>`): its sync and webhooks, for the hand-over */
  hand: Record<string, { env: string; sync?: Record<string, unknown> & { id: string }; webhooks: string[] }>;
}

const str = (v: unknown, max = 100_000) => (typeof v === 'string' ? v.slice(0, max) : '');
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
/** Arcane's answer's data (`{ success, data }`), or the answer when it has none */
const dataOf = (v: any) => (v && typeof v === 'object' && 'data' in v ? v.data : v);
const said = (e: unknown, ...codes: number[]) =>
  e instanceof SourceError && e.kind === 'status' && (!codes.length || codes.includes(e.status));
const fatal = (e: unknown) => e instanceof CertificateNotTrusted || (e instanceof SourceError && e.kind !== 'status');

class ArcaneClient {
  private total = 0;
  private address: SourceAddress;
  private key: string;
  /** when this client stops: everything it does is done by then (an overall deadline) */
  private until: number;
  constructor(address: SourceAddress, key: string, until = Date.now() + READ_DEADLINE) {
    this.address = address;
    this.key = key;
    this.until = until;
  }
  async call(method: 'GET' | 'PUT' | 'PATCH', path: string, body?: unknown, o: { keyless?: boolean } = {}): Promise<any> {
    if (this.total > MAX_TOTAL) throw new SourceError('too_large', `Arcane answered more than ${MAX_TOTAL / 1024 / 1024} MB in all`);
    const left = this.until - Date.now();
    if (left <= 0) throw new SourceError('timeout', `Arcane did not answer everything in time`);
    const out = await sourceJson(this.address, {
      method,
      path: `/api${path}`,
      headers: o.keyless ? {} : { 'x-api-key': this.key },
      ...(body === undefined ? {} : { body }),
      timeoutMs: Math.min(REQUEST_TIMEOUT, left),
      maxBytes: MAX_ANSWER,
    });
    this.total += out === null ? 0 : JSON.stringify(out).length;
    return out;
  }
  /** a paginated list, page by page (`start`/`limit`), up to MAX_PER_KIND */
  async list(path: string, truncated: (n: number) => void): Promise<any[]> {
    const out: any[] = [];
    for (let start = 0; ; start += PAGE) {
      const got = await this.call('GET', `${path}${path.includes('?') ? '&' : '?'}start=${start}&limit=${PAGE}`);
      const items = arr(dataOf(got));
      for (const x of items) {
        if (out.length >= MAX_PER_KIND) {
          truncated(out.length);
          return out;
        }
        out.push(x);
      }
      const more = got?.pagination?.hasNextPage;
      if (items.length < PAGE || more === false || (more === undefined && items.length === 0)) return out;
    }
  }
}

/** 3.x or later: the agents routes */
export const isV3 = (version: string) => {
  const m = /(?<!\d)(\d+)\.(\d+)/.exec(version);
  return !!m && Number(m[1]) >= 3;
};

/** Everything the importer reads from an Arcane, as a Found. Throws SourceError or CertificateNotTrusted. */
export async function readArcane(address: SourceAddress, key: string): Promise<{ found: Found; raw: ArcaneSnapshot }> {
  const c = new ArcaneClient(address, key);
  let version = '';
  for (const p of ['/app/version', '/version']) {
    try {
      const v = dataOf(await c.call('GET', p, undefined, { keyless: true }));
      version = str(v?.currentVersion ?? v?.version, 40).replace(/^v/, '');
      if (version) break;
    } catch (e) {
      if (fatal(e)) throw e;
    }
  }
  let base: ArcaneSnapshot['base'] = version && !isV3(version) ? 'environments' : 'agents';
  const notes: ImportWarning[] = [];
  const truncated = (kind: ImportListKind) => (n: number) => notes.push({ code: 'truncated', params: { kind, n } });
  // the first call with the key: a wrong one stops here; a 404 is the other generation's routes
  let envs: any[];
  try {
    envs = await c.list(`/${base}`, truncated(base));
  } catch (e) {
    if (said(e, 401, 403)) throw new SourceError('status', 'Arcane refused the key', 401);
    if (!said(e, 404)) throw e;
    base = base === 'agents' ? 'environments' : 'agents';
    try {
      envs = await c.list(`/${base}`, truncated(base));
    } catch (e2) {
      if (said(e2, 401, 403)) throw new SourceError('status', 'Arcane refused the key', 401);
      if (said(e2, 404)) throw new SourceError('status', 'this does not answer as Arcane does', 404);
      throw e2;
    }
  }
  let forbidden = false;
  const optional = async <T>(f: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (fatal(e)) throw e;
      if (said(e, 403)) forbidden = true;
      return fallback;
    }
  };

  const servers: FoundServer[] = envs
    .map((e) => ({
      id: str(e?.id, 100),
      name: plainName(e?.name, 200).trim() || `agent-${str(e?.id, 40)}`,
      address: str(e?.apiUrl, 500),
      kind: base === 'agents' ? 'Agent' : 'Environment',
    }))
    .filter((s) => s.id);

  // repositories and registries: Arcane never returns their tokens
  const accounts = new Map<string, FoundAccount>();
  const repos = new Map<string, { url: string; account?: string }>();
  for (const r of arr(dataOf(await optional(() => c.call('GET', '/gitops/repositories'), [])))) {
    const g = gitOf(str(r?.url, 1000));
    const username = plainName(r?.username, 200).trim();
    let account: string | undefined;
    if (g && str(r?.authType) === 'http' && username) {
      account = `${g.provider}|${username}`;
      accounts.set(account, { id: account, kind: 'git', domain: g.provider, username, https: g.https });
    }
    repos.set(str(r?.id, 100), { url: str(r?.url, 1000), ...(account ? { account } : {}) });
  }
  for (const r of arr(dataOf(await optional(() => c.call('GET', '/registries'), [])))) {
    const username = plainName(r?.username, 200).trim();
    const url = str(r?.url, 500);
    if (!username || !url) continue;
    let domain = url.toLowerCase();
    try {
      domain = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).host.toLowerCase();
    } catch {
      // not a URL: the address as written
    }
    accounts.set(`r:${domain}|${username}`, { id: `r:${domain}|${username}`, kind: 'registry', domain, username, https: true });
  }

  // global variables: every project reads them first (.env.global); a secret one comes back blank
  const globals = arr(dataOf(await optional(() => c.call('GET', '/variables'), [])));
  const shared = globals.length
    ? [
        {
          id: 'global',
          name: '.env.global',
          folder: sharedFolder('arcane'),
          values: globals.map((g) => ({ key: str(g?.key, 200), value: str(g?.value) })).filter((g) => g.key),
          masked: globals.filter((g) => g?.isSecret === true && !str(g?.value)).map((g) => str(g?.key, 200)),
        },
      ]
    : [];

  const apps: FoundApp[] = [];
  const hand: ArcaneSnapshot['hand'] = {};
  for (const env of servers) {
    const at = `/${base}/${encodeURIComponent(env.id)}`;
    const syncs = await optional(() => c.list(`${at}/gitops/syncs`, truncated('syncs')), [] as any[]);
    const hooks = arr(dataOf(await optional(() => c.call('GET', `${at}/webhooks`), [])));
    const projects = await optional(() => c.list(`${at}/projects`, truncated('projects')), [] as any[]);
    for (const p of projects) {
      const pid = str(p?.id, 100);
      if (!pid) continue;
      const d = dataOf(await optional(() => c.call('GET', `${at}/projects/${encodeURIComponent(pid)}`), null)) ?? p;
      const name = plainName(d?.name, 200).trim() || plainName(p?.name, 200).trim();
      if (!name) continue;
      const sync = syncs.find((s) => str(s?.projectId, 100) === pid && str(s?.targetType || 'project') === 'project');
      const warnings: ImportWarning[] = [];
      const envText = str(d?.envContent);
      const project = (str(d?.dirName, 200) || name).toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'app';
      const ownHooks = hooks.filter(
        (h) =>
          h?.enabled === true &&
          ((str(h?.targetType) === 'project' && str(h?.targetId) === pid) ||
            (sync && str(h?.targetType) === 'gitops' && str(h?.targetId) === str(sync?.id))),
      );
      const id = `${env.id}/${pid}`;
      if (str(d?.overrideContent)) warnings.push({ code: 'extraFilesLeft', params: { n: 1 } });
      const { env: envList, unread } = envOfFiles([envText], shared[0]?.values);
      let app: FoundApp;
      const repo = sync ? repos.get(str(sync.repositoryId, 100)) : undefined;
      const g = repo ? gitOf(repo.url) : undefined;
      // its auto sync (every syncInterval minutes, 5 when it says none) becomes Check for new commits at the hand-over
      const pollMin = sync?.autoSync === true && g ? Math.max(1, Math.round(Number(sync.syncInterval) || 5)) : 0;
      if (pollMin) warnings.push({ code: 'pollAtHandOver', params: { minutes: pollMin } });
      else if (sync?.autoSync === true) warnings.push({ code: 'autoUpdateOff' });
      if (sync && g) {
        const { directory, file } = pathParts(str(sync.composePath, 4096));
        app = {
          id,
          kind: 'Project',
          name,
          server: env.id,
          project,
          source: 'git',
          git: {
            provider: g.provider,
            https: g.https,
            repo: g.repo,
            branch: str(sync.branch, 200) || 'main',
            directory,
            files: [file],
            ...(repo?.account ? { account: repo.account } : {}),
            ...(pollMin ? { poll_s: pollMin * 60 } : {}),
          },
          env: envList,
          env_unread: unread,
          ...(shared.length ? { shared: 'global' } : {}),
          hand_over: sync.autoSync === true || ownHooks.length > 0,
          warnings,
        };
      } else {
        const compose = str(d?.composeContent, 4 * 1024 * 1024);
        if (!compose)
          warnings.push({
            code: 'fileUnread',
            params: { file: str(d?.composeFileName, 200) || 'compose.yaml', why: 'Arcane did not give it' },
          });
        app = {
          id,
          kind: 'Project',
          name,
          server: env.id,
          project,
          source: 'vigil',
          compose,
          env: envList,
          env_unread: unread,
          ...(shared.length ? { shared: 'global' } : {}),
          hand_over: ownHooks.length > 0,
          warnings,
        };
      }
      if (envList.length) warnings.push({ code: 'envLayered', params: { files: '.env.git, project.env → .env' } });
      apps.push(app);
      hand[id] = {
        env: env.id,
        ...(sync ? { sync: { ...sync, id: str(sync.id, 100) } } : {}),
        webhooks: ownHooks.map((h) => str(h?.id, 100)).filter(Boolean),
      };
    }
  }
  const people = arr(dataOf(await optional(() => c.call('GET', '/users'), []))).length;
  return {
    found: { version, admin: !forbidden, servers, apps, shared, accounts: [...accounts.values()], people, teams: 0, notes },
    raw: { version, base, hand },
  };
}

/** the fields of a sync Arcane fills in itself: never sent back */
const READ_ONLY = new Set([
  'id',
  'createdAt',
  'updatedAt',
  'environmentId',
  'environmentName',
  'repository',
  'lastSyncAt',
  'lastSyncCommit',
  'lastSyncError',
  'lastSyncStatus',
  'syncedFiles',
  'backupState',
  'backupFailureReason',
  'backupPending',
  'lastBackupAt',
  'preDeployLastRunOutput',
  'preDeployLastRunStatus',
  'preDeployLastRunAt',
]);
/** the same of a webhook */
const HOOK_READ_ONLY = new Set(['id', 'createdAt', 'updatedAt', 'lastTriggeredAt', 'tokenPrefix', 'targetName', 'environmentId']);
const less = (o: Record<string, unknown>, not: Set<string>) => Object.fromEntries(Object.entries(o).filter(([k]) => !not.has(k)));

/**
 * Tell Arcane to stop syncing an imported project by itself (auto sync off, its webhooks off). The run's words.
 *
 * 2.17's PUT replaces a record with what it is sent, so the sync and each webhook are read again here and
 * sent back as Arcane has them now with the one field changed: never as the preview read them (a branch or a value
 * changed since would be the old one again), and never the one field alone (a webhook would lose its name and its
 * target). A sync that deploys another project by now, and a webhook that is another thing's, are left alone.
 */
export async function arcaneHandOver(
  address: SourceAddress,
  key: string,
  raw: ArcaneSnapshot,
  appId: string,
  until?: number,
): Promise<string> {
  const h = raw.hand[appId];
  if (!h) throw new Error('nothing of it runs by itself');
  const c = new ArcaneClient(address, key, until);
  const at = `/${raw.base}/${encodeURIComponent(h.env)}`;
  const pid = appId.slice(h.env.length + 1);
  const words: string[] = [];
  if (h.sync && h.sync.autoSync === true) {
    const path = `${at}/gitops/syncs/${encodeURIComponent(h.sync.id)}`;
    const now = dataOf(await c.call('GET', path));
    if (!now || typeof now !== 'object' || str(now.id, 100) !== h.sync.id || str(now.projectId, 100) !== pid)
      throw new SourceError('status', "its git sync is another project's in Arcane by now: nothing was changed there", 409);
    if (now.autoSync === true) {
      if (raw.base === 'agents') await c.call('PATCH', path, { autoSync: false });
      else await c.call('PUT', path, { ...less(now, READ_ONLY), autoSync: false });
      words.push('its git sync no longer syncs by itself');
    }
    h.sync.autoSync = false;
  }
  if (h.webhooks.length) {
    const hooks = arr(dataOf(await c.call('GET', `${at}/webhooks`)));
    let n = 0;
    for (const w of h.webhooks) {
      const now = hooks.find((x) => str(x?.id, 100) === w);
      const mine =
        now &&
        ((str(now.targetType) === 'project' && str(now.targetId) === pid) ||
          (h.sync && str(now.targetType) === 'gitops' && str(now.targetId) === h.sync.id));
      if (!mine || now.enabled !== true) continue;
      const path = `${at}/webhooks/${encodeURIComponent(w)}`;
      if (raw.base === 'agents') await c.call('PATCH', path, { enabled: false });
      else await c.call('PUT', path, { ...less(now, HOOK_READ_ONLY), enabled: false });
      n++;
    }
    if (n) words.push(`${n} webhook${n === 1 ? '' : 's'} of it turned off`);
  }
  h.webhooks = [];
  return words.join('; ') || 'nothing left that Arcane does by itself';
}
