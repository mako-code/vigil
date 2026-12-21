/**
 * Komodo's API, as the importer reads it (Komodo 1.19 and 2.x: the read calls are the same in both). Every call is
 * `POST <address>/read/<Request>` (or `/write/<Request>` for the hand-over) with the request's params as the JSON body
 * and the key in `X-Api-Key` / `X-Api-Secret`. The JSON reads (`ListFull*`, `ListVariables`, the provider accounts)
 * are used, never the TOML export.
 *
 * Bounded everywhere: one answer at most `MAX_ANSWER`, everything read at most `MAX_TOTAL`, `MAX_PER_KIND` of a kind
 * (the rest is said as truncated), each request `REQUEST_TIMEOUT`, one at a time (Komodo's reads are not rate limited;
 * one at a time keeps an import from loading the tool it reads).
 *
 * The key and secret are held by the caller's session only; nothing here keeps, logs or returns them.
 */
import type { ImportListKind } from '@vigil/shared';
import { CertificateNotTrusted, SourceError, sourceJson, type SourceAddress } from './source-http.ts';

const MAX_ANSWER = 16 * 1024 * 1024;
const MAX_TOTAL = 96 * 1024 * 1024;
const MAX_PER_KIND = 2000;
const REQUEST_TIMEOUT = 20_000;
/** everything one client reads, in all (a Komodo that answers each request just in time is given up on) */
export const READ_DEADLINE = 120_000;
const PAGE = 200;
/** each `ListFull*` read and the kind a `truncated` warning says it as */
const LISTS = {
  ListFullServers: 'servers',
  ListFullStacks: 'stacks',
  ListFullDeployments: 'deployments',
  ListFullBuilds: 'builds',
  ListFullBuilders: 'builders',
  ListFullRepos: 'repos',
  ListFullProcedures: 'procedures',
  ListFullActions: 'actions',
  ListFullResourceSyncs: 'syncs',
  ListFullAlerters: 'alerters',
} as const satisfies Record<string, ImportListKind>;

/**
 * A name as the tool gave it, without what would act in a terminal, a log or a page instead of being
 * read: control characters (escape sequences, line ends) and the marks that turn the direction of text.
 */
// eslint-disable-next-line no-control-regex
export const plainName = (v: unknown, max: number) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, max) : '';
/** a description: the same, its line ends kept as spaces */
// eslint-disable-next-line no-control-regex
const plainText = (v: unknown, max: number) => plainName(typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ') : '', max);

export interface KomodoKey {
  key: string;
  secret: string;
}

/** A Komodo resource as its JSON reads it: `_id` is `{ "$oid": "…" }` (or a plain string), the rest as named. */
export interface KResource {
  id: string;
  name: string;
  description: string;
  tags: string[];
  template: boolean;
  config: Record<string, any>;
  info: Record<string, any>;
}
export interface KVariable {
  name: string;
  value: string;
  description: string;
  is_secret: boolean;
}
export interface KAccount {
  id: string;
  domain: string;
  https?: boolean;
  username: string;
  token: string;
}
export interface KomodoSnapshot {
  version: string;
  /** the key is an admin's: secret variables in clear, the accounts readable */
  admin: boolean;
  servers: KResource[];
  stacks: KResource[];
  deployments: KResource[];
  builds: KResource[];
  builders: KResource[];
  repos: KResource[];
  procedures: KResource[];
  actions: KResource[];
  syncs: KResource[];
  alerters: KResource[];
  variables: KVariable[];
  git_accounts: KAccount[];
  registry_accounts: KAccount[];
  /** accounts set in Komodo's own config file: names only (Komodo never returns their tokens) */
  config_git: { domain: string; username: string }[];
  config_registries: { domain: string; username: string }[];
  tags: { id: string; name: string }[];
  /** people (not service users): counted, never imported */
  people: number;
  /** kinds read only up to MAX_PER_KIND */
  truncated: { kind: ImportListKind; read: number }[];
}

export class KomodoClient {
  private read_ = 0;
  private address: SourceAddress;
  private k: KomodoKey;
  private until: number;
  private deadlineMs: number;
  /** `deadlineMs`: how long this client may work in all */
  constructor(address: SourceAddress, k: KomodoKey, o: { deadlineMs?: number } = {}) {
    this.address = address;
    this.k = k;
    this.deadlineMs = o.deadlineMs ?? READ_DEADLINE;
    this.until = Date.now() + this.deadlineMs;
  }

  private async call(api: 'read' | 'write', type: string, params: unknown): Promise<unknown> {
    if (this.read_ > MAX_TOTAL) throw new SourceError('too_large', `Komodo answered more than ${MAX_TOTAL / 1024 / 1024} MB in all`);
    const left = this.until - Date.now();
    if (left <= 0) throw new SourceError('timeout', `Komodo did not answer everything in ${Math.round(this.deadlineMs / 1000)} s in all`);
    const out = await sourceJson(this.address, {
      method: 'POST',
      path: `/${api}/${type}`,
      headers: { 'x-api-key': this.k.key, 'x-api-secret': this.k.secret },
      body: params ?? {},
      timeoutMs: Math.min(REQUEST_TIMEOUT, left),
      maxBytes: MAX_ANSWER,
    });
    // a rough count of what came back (the answer's JSON size), for the total bound
    this.read_ += out === null ? 0 : JSON.stringify(out).length;
    return out;
  }
  read = (type: string, params: unknown = {}) => this.call('read', type, params);
  write = (type: string, params: unknown) => this.call('write', type, params);

  /** a `ListFull*` read, page by page (Komodo 2 pages; 1.19 answers everything at once and ignores the page) */
  async listAll(type: keyof typeof LISTS, truncated: KomodoSnapshot['truncated']): Promise<KResource[]> {
    const out: KResource[] = [];
    const seen = new Set<string>();
    for (let page = 0; ; page++) {
      const got = await this.read(type, { query: {}, page, limit: PAGE });
      const items = Array.isArray(got)
        ? got
        : Array.isArray((got as { items?: unknown })?.items)
          ? (got as { items: unknown[] }).items
          : [];
      let fresh = 0;
      for (const raw of items) {
        const r = resourceOf(raw);
        if (!r || seen.has(r.id)) continue;
        seen.add(r.id);
        fresh++;
        if (out.length >= MAX_PER_KIND) {
          truncated.push({ kind: LISTS[type], read: out.length });
          return out;
        }
        out.push(r);
      }
      // the last page, or a Komodo that answers every page with everything
      if (items.length < PAGE || !fresh) return out;
    }
  }
}

/** Komodo's id in its JSON: `{ "$oid": "…" }`, or a string (`_id` or `id`). Pure. */
export function idOf(raw: any): string {
  const v = raw?._id ?? raw?.id;
  if (typeof v === 'string') return v;
  if (v && typeof v.$oid === 'string') return v.$oid;
  return '';
}
const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** One resource from its JSON, or undefined when it is not one. Pure. */
export function resourceOf(raw: any): KResource | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const id = idOf(raw);
  const name = plainName(raw.name, 200).trim();
  if (!id || !name) return undefined;
  return {
    id,
    name,
    description: plainText(raw.description, 2000),
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t: unknown): t is string => typeof t === 'string').slice(0, 100) : [],
    template: raw.template === true,
    config: raw.config && typeof raw.config === 'object' ? raw.config : {},
    info: raw.info && typeof raw.info === 'object' ? raw.info : {},
  };
}

/** Is this refusal Komodo saying the key is wrong (as opposed to: this call needs an admin)? */
const refusedKey = (e: unknown) => e instanceof SourceError && (e.status === 401 || e.status === 403);

/**
 * Everything the importer reads from a Komodo, in one go. Throws SourceError (refused key, unreachable…) or
 * CertificateNotTrusted; a read that only an admin may make and that is refused is left empty (`admin: false`).
 */
export async function readKomodo(c: KomodoClient): Promise<KomodoSnapshot> {
  const truncated: KomodoSnapshot['truncated'] = [];
  const version = await c
    .read('GetVersion')
    .then((v) => str((v as { version?: unknown })?.version))
    .catch((e) => {
      if (e instanceof CertificateNotTrusted || (e instanceof SourceError && e.kind !== 'status')) throw e;
      return '';
    });
  // the first read that needs the key: a wrong key stops here
  let servers: KResource[];
  try {
    servers = await c.listAll('ListFullServers', truncated);
  } catch (e) {
    if (refusedKey(e)) throw new SourceError('status', 'Komodo refused the key', (e as SourceError).status);
    throw e;
  }
  // admin-only reads: refused for anyone else (their values are not read then)
  const users = await c.read('ListUsers', { service_users: 'Exclude' }).catch(() => undefined);
  const admin = Array.isArray(users);
  const optional = async <T>(f: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof CertificateNotTrusted || (e instanceof SourceError && e.kind !== 'status')) throw e;
      return fallback;
    }
  };
  const list = (type: keyof typeof LISTS) => optional(() => c.listAll(type, truncated), [] as KResource[]);
  const stacks = await list('ListFullStacks');
  const deployments = await list('ListFullDeployments');
  const builds = await list('ListFullBuilds');
  const builders = await list('ListFullBuilders');
  const repos = await list('ListFullRepos');
  const procedures = await list('ListFullProcedures');
  const actions = await list('ListFullActions');
  const syncs = await list('ListFullResourceSyncs');
  const alerters = await list('ListFullAlerters');
  const variables = await optional(async () => {
    const got = await c.read('ListVariables');
    return (Array.isArray(got) ? got : [])
      .slice(0, MAX_PER_KIND)
      .map((v: any): KVariable => ({
        name: plainName(v?.name, 200),
        value: str(v?.value),
        description: plainText(v?.description, 2000),
        is_secret: v?.is_secret === true,
      }))
      .filter((v) => v.name);
  }, [] as KVariable[]);
  const accounts = async (type: string) =>
    admin
      ? optional(async () => {
          const got = await c.read(type);
          return (Array.isArray(got) ? got : [])
            .slice(0, MAX_PER_KIND)
            .map((a: any): KAccount => ({
              id: idOf(a) || `${plainName(a?.domain, 253)}/${plainName(a?.username, 200)}`,
              domain: plainName(a?.domain, 253),
              https: a?.https !== false,
              username: plainName(a?.username, 200),
              token: str(a?.token),
            }))
            .filter((a) => a.domain && a.username);
        }, [] as KAccount[])
      : [];
  const git_accounts = await accounts('ListGitProviderAccounts');
  const registry_accounts = await accounts('ListImageRegistryAccounts');
  // accounts in Komodo's config file: [{ domain, accounts: [{ username }] }] (names only)
  const fromConfig = async (type: string) =>
    optional(
      async () => {
        const got = await c.read(type);
        const out: { domain: string; username: string }[] = [];
        for (const p of Array.isArray(got) ? got : [])
          for (const a of Array.isArray(p?.accounts) ? p.accounts : [])
            if (plainName(p?.domain, 253) && plainName(a?.username, 200))
              out.push({ domain: plainName(p.domain, 253), username: plainName(a.username, 200) });
        return out.slice(0, MAX_PER_KIND);
      },
      [] as { domain: string; username: string }[],
    );
  const config_git = await fromConfig('ListGitProvidersFromConfig');
  const config_registries = await fromConfig('ListImageRegistriesFromConfig');
  const tags = await optional(
    async () => {
      const got = await c.read('ListTags');
      return (Array.isArray(got) ? got : [])
        .slice(0, MAX_PER_KIND)
        .map((t: any) => ({ id: idOf(t), name: plainName(t?.name, 100) }))
        .filter((t) => t.id && t.name);
    },
    [] as { id: string; name: string }[],
  );
  const people = admin ? (users as any[]).filter((u) => u?.config?.type !== 'Service').length : 0;
  return {
    version,
    admin,
    servers,
    stacks,
    deployments,
    builds,
    builders,
    repos,
    procedures,
    actions,
    syncs,
    alerters,
    variables,
    git_accounts,
    registry_accounts,
    config_git,
    config_registries,
    tags,
    people,
    truncated,
  };
}

/**
 * What "stop Komodo managing it" sends, by kind: a partial config each (Komodo merges it over the resource's own), so
 * nothing else of the resource changes. Komodo's Global Auto Update procedure acts only on what has these on.
 */
export const KOMODO_HAND_OVER: Record<string, { call: string; config: Record<string, unknown> }> = {
  Stack: { call: 'UpdateStack', config: { auto_update: false, poll_for_updates: false, webhook_enabled: false } },
  Deployment: { call: 'UpdateDeployment', config: { auto_update: false, poll_for_updates: false, redeploy_on_build: false } },
  Build: { call: 'UpdateBuild', config: { webhook_enabled: false } },
  Repo: { call: 'UpdateRepo', config: { webhook_enabled: false } },
  Procedure: { call: 'UpdateProcedure', config: { schedule_enabled: false, webhook_enabled: false } },
  Action: { call: 'UpdateAction', config: { schedule_enabled: false, webhook_enabled: false, run_at_startup: false } },
  ResourceSync: { call: 'UpdateResourceSync', config: { webhook_enabled: false } },
};
