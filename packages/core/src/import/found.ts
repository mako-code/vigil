/**
 * What a compose-shaped source holds (compose folders on a server, Portainer, Arcane), in one shape, and how it becomes
 * Vigil's: the preview's rows (`planFound`) and each app's config (`appOfFound`). Each source reads itself into a
 * `Found` (import/folders.ts, import/portainer.ts, import/arcane.ts); the import (modules/importer.ts) makes what the
 * rows chose. Pure: nothing here reads the store, the network or the clock.
 *
 *   FoundServer  → a Vigil server (matched by name or address, or made ahead of its agent); the folder source's
 *                  server is Vigil's already (no row)
 *   FoundApp     → an App: compose written in Vigil (what the source's API holds), files on its server in place
 *                  (a folder), a git repository, or one image (a standalone container)
 *   FoundShared  → the values every app of a folder shares (Dockge's global.env, Arcane's .env.global): secrets in
 *                  a shared folder, named by each app's environment
 *   FoundAccount → a git or registry account; the source never returns its token, so the preview asks for it
 *
 * Every value of an environment becomes a secret: the config that is created names it (`${{ secrets.NAME }}`) and
 * holds no value.
 *
 * For these sources too: a row whose text from the source names a secret as Vigil writes one
 * (`foreignRefs`) can only be left out; none of these tools has a variable syntax of its own, so nothing becomes a
 * reference but the app's own values (no `RefRules` but none); a thing's values go to a folder no other secret is in
 * (`folderFor`, the row's `folder`); nothing comes over turned on (auto update off, no trigger).
 */
import { SECRET_NAME, secretKey, secretRef, slugify, type ImportDetail, type ImportRow, type ImportWarning } from '@vigil/shared';
import { readComposeEnv, secretEnvLine } from '@vigil/shared/compose-env';
import { appFolder, foreignRefs, hostOf, type VigilView } from './komodo-plan.ts';

/** what a value may be at most (the secret store's limit) */
const VALUE_MAX = 64 * 1024;

export interface FoundEnv {
  key: string;
  value: string;
}
export interface FoundServer {
  id: string;
  name: string;
  /** where the source reaches it (for matching and for the person to recognise it) */
  address: string;
  /** the source's word for it (Environment, Agent) */
  kind: string;
  /** a kind Vigil does not run (Edge, Kubernetes…): not imported */
  unsupported?: string;
  /** the folder source: the Vigil server it is already */
  vigil?: { id: string; name: string };
}
interface FoundGit {
  provider: string;
  https: boolean;
  /** owner/name */
  repo: string;
  branch: string;
  /** the folder of the compose file in the repository ('' for its root) and the file */
  directory: string;
  files: string[];
  /** the account it signs in with (a FoundAccount id) */
  account?: string;
  /**
   * the source checks the repository for new commits by itself, every this many seconds: Vigil's Check for new commits
   * takes over at the hand-over (deploy_on.poll, at this interval)
   */
  poll_s?: number;
}
interface FoundService {
  name: string;
  image: string;
  container_name: string;
  ports: string;
  volumes: string;
  networks: string;
  restart: string;
  command: string;
  labels: string;
}
export interface FoundApp {
  /** the source's id (unique among the source's apps) */
  id: string;
  /** the source's word for it (Stack, Container, Project, Folder) */
  kind: string;
  name: string;
  /** a FoundServer id ('' when it has none) */
  server: string;
  /** the compose project it runs as */
  project: string;
  source: 'vigil' | 'host' | 'git' | 'image';
  compose?: string;
  directory?: string;
  files?: string[];
  /** its own environment, as the source layers it (a later key wins) */
  env: FoundEnv[];
  /** names whose value cannot be told (readComposeEnv): left out, and said */
  env_unread?: string[];
  /** a FoundShared id: values every app of its folder reads first */
  shared?: string;
  git?: FoundGit;
  service?: FoundService;
  /** the container it runs as (an image app: replaced at its first deploy) */
  container?: string;
  /** the old tool keeps doing something to it on its own (auto update, polling, webhooks): it can be told to stop */
  hand_over: boolean;
  /** it can only be left out (a folder whose project runs from another folder), its warnings say why */
  skip_only?: boolean;
  warnings: ImportWarning[];
}
export interface FoundShared {
  id: string;
  /** the file, as the person knows it (/opt/stacks/global.env) */
  name: string;
  /** the secret folder its values go to */
  folder: string;
  values: FoundEnv[];
  /** names whose value the source did not return */
  masked: string[];
  /** names whose value cannot be told (readComposeEnv) */
  unread?: string[];
}
export interface FoundAccount {
  id: string;
  kind: 'git' | 'registry';
  domain: string;
  username: string;
  https: boolean;
}
export interface Found {
  version: string;
  /** the key reads everything (an administrator's) */
  admin: boolean;
  servers: FoundServer[];
  apps: FoundApp[];
  shared: FoundShared[];
  accounts: FoundAccount[];
  /** people and teams: counted, never imported */
  people: number;
  teams: number;
  notes: ImportWarning[];
}

/** How the import names what it made, while it makes it (and the plan, before: no ids yet). */
export interface FoundResolver {
  server(foundId: string): { id: string; name: string } | undefined;
  /** the shared folder, when its row comes over (else the app does not name its values) */
  shared(foundId: string): string | undefined;
  /** an account's username in Vigil, when it came over or was there */
  account(foundId: string): string | undefined;
}
/** where an app's values go and what it is called in Vigil */
export interface FoundInto {
  name: string;
  /** its folder, as the plan chose it (default: /apps/<name>) */
  folder?: string;
}

// ------------------------------------------------------------------ names
const MAX_NAME = 120;
/** a name not taken: the name, else name-<suffix>, name-<suffix>-2… */
function freeName(name: string, taken: Set<string>, suffix: string): string {
  const base = name.trim().slice(0, MAX_NAME - 14) || 'imported';
  if (!taken.has(base)) return base;
  for (let i = 1; i < 1000; i++) {
    const n = i === 1 ? `${base}-${suffix}` : `${base}-${suffix}-${i}`;
    if (!taken.has(n)) return n;
  }
  return `${base}-${taken.size}`;
}
/** the secret folder of a shared env file: /shared/<what it is> */
export const sharedFolder = (what: string) => `/shared/${slugify(what).replace(/^\.+/, '').slice(0, 100) || 'imported'}`;

// ------------------------------------------------------------------ git addresses
/**
 * A repository's address as Vigil keeps a git source: the provider (host[:port]), https or not, owner/name. Takes
 * https://host/owner/name(.git), http://…, ssh://git@host/owner/name and git@host:owner/name. The userinfo of an
 * address is dropped (a token in it is never kept). Pure.
 */
export function gitOf(url: string): { provider: string; https: boolean; repo: string } | undefined {
  const text = String(url ?? '').trim();
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(.+?)(?:\.git)?\/?$/.exec(text);
  if (scp) return { provider: scp[1]!.toLowerCase(), https: true, repo: scp[2]! };
  try {
    const u = new URL(text);
    const repo = u.pathname.replace(/^\/+|(?<!\/)\/+$/g, '').replace(/\.git$/, '');
    if (!repo || !/^(https?|ssh|git):$/.test(u.protocol)) return undefined;
    return { provider: u.host.toLowerCase(), https: u.protocol !== 'http:', repo };
  } catch {
    return undefined;
  }
}
/**
 * A Go duration as Portainer writes an interval ("5m", "1h30m", "90s") in seconds, rounded; 0 when it is none or not
 * one. Pure.
 */
export function durationSeconds(text: string): number {
  const t = String(text ?? '').trim();
  if (!/^(\d+(\.\d+)?(h|m|s|ms|us|µs|ns))+$/.test(t)) return 0;
  const per: Record<string, number> = { h: 3600, m: 60, s: 1, ms: 1e-3, us: 1e-6, µs: 1e-6, ns: 1e-9 };
  let n = 0;
  for (const m of t.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)(h|ms|m|s|us|µs|ns)/g)) n += Number(m[1]) * per[m[2]!]!;
  return Math.round(n);
}
/** How often Vigil checks a repository the source polled: the source's interval, a minute at the least, a day at most. */
export const pollIntervalOf = (s: number) => Math.min(86_400, Math.max(60, Math.round(s)));

/** refs/heads/main → main (a tag or a commit stays as it is) */
export const branchOf = (ref: string) =>
  String(ref ?? '')
    .replace(/^refs\/heads\//, '')
    .trim() || 'main';
/** a compose path in a repository: its folder and file */
export function pathParts(p: string): { directory: string; file: string } {
  const clean =
    String(p ?? '')
      .replace(/^\.?\/+/, '')
      .trim() || 'compose.yaml';
  const i = clean.lastIndexOf('/');
  return i < 0 ? { directory: '', file: clean } : { directory: clean.slice(0, i), file: clean.slice(i + 1) };
}

// ------------------------------------------------------------------ environments
/**
 * Env files as the values their containers have now: read by compose's own rules (quotes, several lines, comments,
 * `${NAME}` from the lines above and from `known`), a later file winning. What cannot be told is named, never guessed. Pure.
 */
export function envOfFiles(texts: string[], known: FoundEnv[] = []): { env: FoundEnv[]; unread: string[] } {
  const r = readComposeEnv(texts, new Map(known.map((x) => [x.key, x.value])));
  return { env: [...r.values].map(([key, value]) => ({ key, value })), unread: r.unread };
}

export interface EnvLines {
  environment: string;
  values: { path: string; name: string; value: string }[];
  warnings: ImportWarning[];
}
/**
 * An app's environment as Vigil keeps it: each shared key it does not set itself names the shared folder's secret,
 * each of its own a secret in its folder (`KEY=${{ secrets.KEY }}`, in quotes where compose would cut the value), an
 * empty value stays empty; one no line can hold, and those of `unread`, are left out and said. Pure.
 */
export function envLines(
  own: FoundEnv[],
  folder: string,
  shared?: { folder: string; values: { name: string; value: string }[] },
  unread: string[] = [],
): EnvLines {
  const lines: string[] = [];
  const values: EnvLines['values'] = [];
  const warnings: ImportWarning[] = unread.map((name) => ({ code: 'envUnresolved', params: { name: name.slice(0, 80) } }));
  // the shared value stands for none of its own, one left out included: that would be another value under its name
  const mine = new Set([...own.map((e) => e.key), ...unread]);
  for (const x of shared?.values ?? []) {
    const line = mine.has(x.name) ? undefined : secretEnvLine(x.name, secretRef(secretKey(shared!.folder, x.name)), x.value);
    if (line) lines.push(line);
  }
  for (const { key, value } of own) {
    if (!value) {
      lines.push(`${key}=`);
      continue;
    }
    if (!SECRET_NAME.test(key)) {
      warnings.push({ code: 'nameUnread', params: { name: key.slice(0, 80) } });
      continue;
    }
    if (value.length > VALUE_MAX) {
      warnings.push({ code: 'valueTooLong', params: { name: key } });
      continue;
    }
    const line = secretEnvLine(key, secretRef(key), value);
    if (line === undefined) {
      warnings.push({ code: 'envNotHeld', params: { name: key } });
      continue;
    }
    values.push({ path: folder, name: key, value });
    lines.push(line);
  }
  return { environment: lines.join('\n'), values, warnings };
}

const holdable = (v: FoundEnv) => secretEnvLine(v.key, secretRef(v.key), v.value) !== undefined;
/** a shared file's values as secrets in its folder (masked ones, unreadable names and what no line holds left out). Pure. */
export function sharedValues(s: FoundShared) {
  return s.values
    .filter((v) => v.value && SECRET_NAME.test(v.key) && v.value.length <= VALUE_MAX && !s.masked.includes(v.key) && holdable(v))
    .map((v) => ({ path: s.folder, name: v.key, value: v.value }));
}

// ------------------------------------------------------------------ the plan
export interface Plan {
  rows: ImportRow[];
  notes: ImportWarning[];
}

const dedupe = (ws: ImportWarning[]) => {
  const seen = new Set<string>();
  return ws.filter((w) => {
    const k = `${w.code}:${JSON.stringify(w.params ?? {})}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};
const RESTARTS = new Set(['no', 'on-failure', 'always', 'unless-stopped']);

/** The preview of a Found: every thing in it, what it becomes, the choice suggested. `suffix` names a clash. Pure. */
export function planFound(f: Found, v: VigilView, suffix: string): Plan {
  const rows: ImportRow[] = [];
  const notes: ImportWarning[] = [...f.notes];
  if (!f.admin) notes.push({ code: 'notAdmin' });
  const taken = { Server: new Set(v.names.Server), App: new Set(v.names.App) };
  const earlier = (row: ImportRow): ImportRow => {
    const was = v.imported.get(row.id);
    if (!was) return row;
    if (was.present)
      return {
        ...row,
        target_name: was.name,
        done: { type: was.type, id: was.id, name: was.name },
        choices: ['skip'],
        choice: 'skip',
        warnings: [{ code: 'alreadyImported' }],
      };
    return { ...row, warnings: [{ code: 'importedThenRemoved' }, ...row.warnings] };
  };
  const name = (type: 'Server' | 'App', wanted: string, warnings: ImportWarning[], id: string) => {
    const was = v.imported.get(id);
    if (was?.present) return was.name;
    const n = freeName(wanted, taken[type], suffix);
    taken[type].add(n);
    if (n !== wanted.trim()) warnings.push({ code: 'nameTaken', params: { name: n } });
    return n;
  };
  /** `from`: what the source returned for the row; naming a secret of Vigil's, the row can only be left out */
  const push = (r: ImportRow, from?: unknown) => {
    const n = from === undefined ? 0 : foreignRefs(from);
    const row: ImportRow = n
      ? { ...r, choices: ['skip'], choice: 'skip', warnings: [{ code: 'foreignReference', params: { n } }, ...r.warnings] }
      : r;
    if (n) delete row.merge_options;
    rows.push(earlier({ ...row, warnings: dedupe(row.warnings) }));
  };
  // a value from the source never replaces or shadows a secret this tool's imports did not make: a thing's
  // values go to a folder that holds none of those and that nothing else reads its own from
  const foreign = v.foreign ?? v.secrets;
  const foreignFolders = new Set([...foreign].map((key) => key.slice(0, key.lastIndexOf('/')) || '/'));
  const folders = new Set(v.folders ?? []);
  const folderFor = (base: string, id: string, warnings: ImportWarning[]): string | undefined => {
    if (v.imported.get(id)?.present) return undefined;
    const free = (x: string) => !folders.has(x) && !foreignFolders.has(x);
    let folder = base;
    for (let i = 1; !free(folder) && i < 1000; i++) folder = i === 1 ? `${base}-${suffix}` : `${base}-${suffix}-${i}`;
    folders.add(folder);
    if (folder !== base) warnings.push({ code: 'folderTaken', params: { folder } });
    return folder;
  };

  // servers: the folder's own is Vigil's; the others matched by name or address, else made ahead of their agents
  const landsIn = new Map<string, string>();
  for (const k of f.servers) {
    if (k.vigil) {
      landsIn.set(k.id, k.vigil.id);
      continue;
    }
    const id = `Server:${k.id}`;
    const warnings: ImportWarning[] = [];
    if (k.unsupported) {
      push({
        id,
        group: 'servers',
        kind: k.kind,
        name: k.name,
        target: 'none',
        target_name: '',
        choices: ['skip'],
        choice: 'skip',
        warnings: [{ code: 'endpointUnsupported', params: { type: k.unsupported } }],
      });
      continue;
    }
    const byName = v.servers.find((x) => x.name === k.name);
    const host = hostOf(k.address);
    const local = !host || host === 'localhost' || host.startsWith('127.') || host === '::1';
    const byHost = !local ? v.servers.find((x) => hostOf(x.address) === host) : undefined;
    const match = byName ?? byHost;
    const options = [...(match ? [match] : []), ...v.servers.filter((x) => x !== match)].map((x) => ({ id: x.id, name: x.name }));
    const target_name = match ? match.name : name('Server', k.name, warnings, id);
    if (match) landsIn.set(k.id, match.id);
    const was = v.imported.get(id);
    if (was?.present) landsIn.set(k.id, was.id);
    push(
      {
        id,
        group: 'servers',
        kind: k.kind,
        name: k.name,
        target: 'Server',
        target_name,
        detail: match ? { code: 'serverMatch', params: { name: match.name } } : { code: 'serverAhead' },
        choices: options.length ? ['import', 'merge', 'skip'] : ['import', 'skip'],
        choice: match ? 'merge' : 'import',
        ...(options.length ? { merge_options: options } : {}),
        warnings,
      },
      [k.name, k.address],
    );
  }
  const serverRow = (sid: string) => (f.servers.some((x) => x.id === sid && !x.vigil && !x.unsupported) ? `Server:${sid}` : undefined);

  // accounts: the source never returns their tokens, so the preview asks for each
  for (const a of f.accounts) {
    const have = a.kind === 'git' ? v.git : v.registries;
    const exists = have.has(`${a.domain}|${a.username}`);
    push(
      {
        id: `${a.kind === 'git' ? 'GitAccount' : 'RegistryAccount'}:${a.id}`,
        group: a.kind === 'git' ? 'git' : 'registries',
        kind: a.kind === 'git' ? 'Git account' : 'Registry account',
        name: `${a.username} @ ${a.domain}`,
        target: a.kind === 'git' ? 'GitAccount' : 'RegistryAccount',
        target_name: `${a.username} @ ${a.domain}`,
        detail: { code: 'account', params: { domain: a.domain } },
        choices: ['import', 'skip'],
        choice: exists ? 'skip' : 'import',
        warnings: exists ? [{ code: 'accountExists' }] : [{ code: 'tokenAsked' }],
        ask_token: true,
      },
      [a.domain, a.username],
    );
  }

  // shared env files: secrets in their folder
  const sharedAt = new Map<string, string>();
  for (const s of f.shared) {
    const id = `SharedEnv:${s.id}`;
    const warnings: ImportWarning[] = [
      ...s.masked.map((n) => ({ code: 'valueMasked' as const, params: { name: n } })),
      ...(s.unread ?? []).map((n) => ({ code: 'envUnresolved' as const, params: { name: n.slice(0, 80) } })),
    ];
    const folder = folderFor(s.folder, id, warnings) ?? s.folder;
    sharedAt.set(s.id, folder);
    for (const x of s.values) {
      if (!SECRET_NAME.test(x.key)) warnings.push({ code: 'nameUnread', params: { name: x.key.slice(0, 80) } });
      else if (x.value.length > VALUE_MAX) warnings.push({ code: 'valueTooLong', params: { name: x.key } });
      else if (!holdable(x)) warnings.push({ code: 'envNotHeld', params: { name: x.key } });
    }
    const n = sharedValues(s).length;
    push(
      {
        id,
        group: 'secrets',
        kind: 'Env file',
        name: s.name,
        target: 'Secret',
        target_name: folder,
        detail: { code: 'sharedEnv', params: { n, folder } },
        choices: n ? ['import', 'skip'] : ['skip'],
        choice: n ? 'import' : 'skip',
        warnings,
        folder,
      },
      s.values,
    );
  }
  // planning: no ids yet; a shared folder and an account are named as the plan suggests them
  const planning: FoundResolver = {
    server: () => undefined,
    shared: (sid) => sharedAt.get(sid),
    account: (aid) => f.accounts.find((x) => x.id === aid)?.username,
  };

  // apps: one in Vigil already under its name, or running its project on the server it lands on, can be merged
  for (const a of f.apps) {
    const id = `App:${a.id}`;
    const warnings: ImportWarning[] = [...a.warnings];
    const server = serverRow(a.server);
    const lands = landsIn.get(a.server);
    if (!server && !lands && !warnings.some((w) => w.code === 'swarmNotImported')) warnings.push({ code: 'noServer' });
    const shared = a.shared ? f.shared.find((x) => x.id === a.shared) : undefined;
    const target_name = name('App', a.name, warnings, id);
    const folder = folderFor(appFolder(target_name), id, warnings);
    const out = appOfFound(f, a, planning, { name: target_name, folder });
    warnings.push(...out.warnings);
    if (out.secrets.length) warnings.push({ code: 'valuesToSecrets', params: { n: out.secrets.length } });
    if (shared && sharedValues(shared).length)
      warnings.push({
        code: 'sharedValues',
        params: { n: sharedValues(shared).length, file: shared.name, folder: sharedAt.get(shared.id) ?? shared.folder },
      });
    // an app on the server it lands on that runs its compose project already is it: merged into, by default
    const same = lands && a.project ? v.apps.find((x) => x.server_id === lands && x.project === a.project) : undefined;
    const merge = [...(same ? [same] : []), ...v.apps.filter((x) => x !== same && x.name === a.name)];
    const detail: ImportDetail =
      a.source === 'git'
        ? { code: 'gitApp', params: { repo: a.git?.repo ?? '-' } }
        : a.source === 'host'
          ? { code: 'hostApp', params: { directory: a.directory ?? '' } }
          : a.source === 'image'
            ? { code: 'imageApp', params: { image: a.service?.image || '-' } }
            : { code: 'composeApp' };
    push(
      {
        id,
        group: 'apps',
        kind: a.kind,
        name: a.name,
        target: 'App',
        target_name,
        detail,
        choices: a.skip_only ? ['skip'] : merge.length ? ['import', 'merge', 'skip'] : ['import', 'skip'],
        choice: a.skip_only ? 'skip' : same ? 'merge' : 'import',
        ...(merge.length && !a.skip_only ? { merge_options: merge.map((x) => ({ id: x.id, name: x.name })) } : {}),
        warnings,
        ...(a.hand_over ? { hand_over: true } : {}),
        ...(server ? { server_row: server } : {}),
        ...(folder ? { folder } : {}),
      },
      [a.compose, a.env, a.directory, a.files, a.git, a.service, a.container, a.project, a.name],
    );
  }

  if (f.people)
    push({
      id: 'People:all',
      group: 'people',
      kind: 'User',
      name: String(f.people),
      target: 'none',
      target_name: '',
      detail: { code: 'people', params: { n: f.people } },
      choices: ['skip'],
      choice: 'skip',
      warnings: [
        { code: 'peopleNotImported', params: { n: f.people } },
        ...(f.teams ? [{ code: 'teamsNotImported' as const, params: { n: f.teams } }] : []),
      ],
    });
  return { rows, notes: dedupe(notes) };
}

export interface FoundAppOut {
  config: Record<string, any>;
  secrets: { path: string; name: string; value: string }[];
  warnings: ImportWarning[];
}

/** A found app as a Vigil app's config: its name in Vigil and the folder its values go to (`into`). Pure. */
export function appOfFound(f: Found, a: FoundApp, r: FoundResolver, into: FoundInto = { name: a.name }): FoundAppOut {
  const folder = into.folder ?? appFolder(into.name);
  const shared = a.shared ? f.shared.find((x) => x.id === a.shared) : undefined;
  const sharedAt = shared ? r.shared(shared.id) : undefined;
  const env = envLines(a.env, folder, shared && sharedAt ? { folder: sharedAt, values: sharedValues(shared) } : undefined, a.env_unread);
  const found = f.servers.find((x) => x.id === a.server);
  const server = found?.vigil ?? r.server(a.server);
  const base = {
    source: a.source,
    server_id: server?.id ?? '',
    project_name: a.project,
    environment: env.environment,
    secret_path: folder,
    // off until the old tool no longer updates it (the hand-over), so the two never update it at once
    auto_update: false,
    repo: '',
    directory: '',
  };
  let config: Record<string, any>;
  if (a.source === 'vigil') config = { ...base, compose: a.compose ?? '' };
  else if (a.source === 'host') config = { ...base, directory: a.directory ?? '', files: a.files ?? [], env_file: '.env' };
  else if (a.source === 'git' && a.git) {
    const account = a.git.account ? r.account(a.git.account) : undefined;
    config = {
      ...base,
      git_provider: a.git.provider,
      git_https: a.git.https,
      git_account: account ?? '',
      repo: a.git.repo,
      branch: a.git.branch,
      commit: '',
      directory: a.git.directory,
      files: a.git.files,
      // the source's polling interval, kept for the hand-over, which turns Check for new commits on (nothing comes over on)
      ...(a.git.poll_s !== undefined ? { deploy_on: { poll: false, poll_interval_s: pollIntervalOf(a.git.poll_s) } } : {}),
    };
  } else {
    const s = a.service;
    config = {
      ...base,
      source: 'image',
      project_name: '',
      service: {
        name: slugify(s?.name || a.name).replace(/^[^a-z0-9]+/, '') || 'app',
        image: s?.image ?? '',
        container_name: s?.container_name ?? '',
        ports: s?.ports ?? '',
        volumes: s?.volumes ?? '',
        networks: s?.networks || 'bridge',
        restart: RESTARTS.has(s?.restart ?? '') ? s!.restart : 'unless-stopped',
        command: s?.command ?? '',
        labels: s?.labels ?? '',
      },
    };
  }
  return { config, secrets: env.values, warnings: env.warnings };
}
