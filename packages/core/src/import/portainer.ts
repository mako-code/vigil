/**
 * Portainer CE's API (2.39 and 2.45 LTS), as the importer reads it: the key in `X-API-Key` (an access token: My
 * account › Access tokens), every call under `<address>/api`. Only reads, then the hand-over's two writes.
 *
 *   GET /api/status                       (public) the version: is this Portainer
 *   GET /api/users/me                     the first call with the key: a wrong key stops here; Role 1 is an admin
 *   GET /api/endpoints                    environments → servers (Docker ones; Edge, Kubernetes, Azure are said, not imported)
 *   GET /api/stacks                       stacks (compose; swarm ones said) with Env in clear and GitConfig (no password)
 *   GET /api/stacks/{id}/file             a stack written in Portainer: its compose
 *   GET /api/endpoints/{id}/docker/containers/json?all=1 (+ inspect, + its image)   standalone containers → image apps
 *   GET /api/registries                   registry accounts (Portainer blanks the password: asked for)
 *   GET /api/gitops/sources               2.45: the GitOps sources (their polling interval); 404 on 2.39
 *   GET /api/users, /api/teams            counted only
 *
 * The hand-over: `GET /api/stacks/{id}` (the stack as it is now), then `POST /api/stacks/{id}/git?endpointId=N` with
 * AutoUpdate null, the stack's Env, Prune, reference, compose path and files sent back as they are (the call replaces
 * them), its credentials kept (2.45: by its Source; 2.39: the username again and an empty password, which Portainer
 * reads as "keep it"); on 2.45, once nothing but handed-over stacks deploys from a Source (`GET /api/stacks`,
 * `GET /api/gitops/sources/{id}/workflows`, asked then), `PUT /api/gitops/sources/{id}` with an empty interval.
 *
 * Portainer bans an address for an hour above 10 sign-ins a second (/api/auth): the importer never signs in (the key
 * goes on each read), makes one request at a time, and stops at the first refusal of the key (no retry).
 * Bounded: one answer MAX_ANSWER, everything MAX_TOTAL, MAX_PER_KIND of a kind, each request REQUEST_TIMEOUT.
 */
import type { ImportListKind, ImportWarning } from '@vigil/shared';
import {
  branchOf,
  durationSeconds,
  envOfFiles,
  gitOf,
  pathParts,
  type Found,
  type FoundAccount,
  type FoundApp,
  type FoundServer,
} from './found.ts';
import { CertificateNotTrusted, SourceError, sourceJson, type SourceAddress } from './source-http.ts';
import { plainName, READ_DEADLINE } from './komodo.ts';

const MAX_ANSWER = 16 * 1024 * 1024;
const MAX_TOTAL = 96 * 1024 * 1024;
const MAX_PER_KIND = 2000;
const REQUEST_TIMEOUT = 20_000;

/** What the hand-over needs of a stack, as Portainer returned it. */
interface PortainerStack {
  id: number;
  name: string;
  endpoint: number;
  git: boolean;
  env: { name: string; value: string }[];
  prune: boolean;
  config_file: string;
  ref: string;
  additional: string[];
  auto_update: boolean;
  source_id: number;
  username: string;
  tls_skip: boolean;
}
export interface PortainerSnapshot {
  version: string;
  /** 2.45 and later: GitOps sources */
  sources: { id: number; interval: string }[];
  stacks: PortainerStack[];
}

const str = (v: unknown, max = 100_000) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

class PortainerClient {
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
  async call(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, o: { keyless?: boolean } = {}): Promise<any> {
    if (this.total > MAX_TOTAL) throw new SourceError('too_large', `Portainer answered more than ${MAX_TOTAL / 1024 / 1024} MB in all`);
    const left = this.until - Date.now();
    if (left <= 0) throw new SourceError('timeout', `Portainer did not answer everything in time`);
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
}

/** a refusal that is the source's own (a status), not the connection's */
const said = (e: unknown) => e instanceof SourceError && e.kind === 'status';
const fatal = (e: unknown) => e instanceof CertificateNotTrusted || (e instanceof SourceError && e.kind !== 'status');

/** Portainer's environment types (EndpointType), by number: the Docker ones are 1 and 2 */
const ENDPOINT_TYPES: Record<number, string> = {
  1: 'Docker',
  2: 'Agent',
  3: 'Azure',
  4: 'Edge agent',
  5: 'Kubernetes',
  6: 'Kubernetes agent',
  7: 'Kubernetes edge agent',
};
/** Portainer's registry types: Docker Hub (6) has no address of its own */
const registryDomain = (r: any) => {
  if (num(r?.Type) === 6) return 'docker.io';
  const url = str(r?.URL, 500).trim();
  try {
    return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).host.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
};

/** a container's port bindings as compose port lines ([ip:]host:container[/udp]). Pure. */
export function portLines(bindings: unknown): string {
  const out: string[] = [];
  for (const [port, list] of Object.entries(bindings && typeof bindings === 'object' ? (bindings as Record<string, unknown>) : {})) {
    const [p, proto] = port.split('/');
    for (const b of arr(list)) {
      const ip = str(b?.HostIp);
      const host = str(b?.HostPort);
      out.push(
        `${ip && ip !== '0.0.0.0' && ip !== '::' ? `${ip}:` : ''}${host ? `${host}:` : ''}${p}${proto && proto !== 'tcp' ? `/${proto}` : ''}`,
      );
    }
  }
  return [...new Set(out)].join('\n');
}
/** a container's mounts as compose volume lines (volume:path, /host:path, :ro). Pure. */
export function volumeLines(mounts: unknown): string {
  return arr(mounts)
    .flatMap((m) => {
      const from = str(m?.Type) === 'volume' ? str(m?.Name) : str(m?.Source);
      const to = str(m?.Destination);
      return from && to && (str(m?.Type) === 'volume' || str(m?.Type) === 'bind') ? [`${from}:${to}${m?.RW === false ? ':ro' : ''}`] : [];
    })
    .join('\n');
}
/** the entries of `list` not in `base` (a container's env or labels less its image's). Pure. */
const less = (list: string[], base: string[]) => list.filter((x) => !base.includes(x));

/**
 * Everything the importer reads from a Portainer, as a Found (and what the hand-over needs). Throws SourceError (the
 * key refused, unreachable, not Portainer…) or CertificateNotTrusted.
 */
export async function readPortainer(address: SourceAddress, key: string): Promise<{ found: Found; raw: PortainerSnapshot }> {
  const c = new PortainerClient(address, key);
  // public: is this Portainer at all (no key sent)
  let version = '';
  try {
    version = str((await c.call('GET', '/status', undefined, { keyless: true }))?.Version, 40);
  } catch (e) {
    if (said(e)) throw new SourceError('status', 'this does not answer as Portainer does', 404);
    throw e;
  }
  // the first call with the key: a wrong one stops here, and nothing more is sent (Portainer bans on repeated failures)
  let me: any;
  try {
    me = await c.call('GET', '/users/me');
  } catch (e) {
    if (said(e) && ((e as SourceError).status === 401 || (e as SourceError).status === 403))
      throw new SourceError('status', 'Portainer refused the key', 401);
    throw e;
  }
  const admin = num(me?.Role) === 1;
  const optional = async <T>(f: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (fatal(e)) throw e;
      return fallback;
    }
  };
  const notes: ImportWarning[] = [];
  const cap = <T>(kind: ImportListKind, list: T[]) => {
    if (list.length > MAX_PER_KIND) notes.push({ code: 'truncated', params: { kind, n: MAX_PER_KIND } });
    return list.slice(0, MAX_PER_KIND);
  };

  const endpoints = cap('environments', arr(await optional(() => c.call('GET', '/endpoints'), [])));
  const servers: FoundServer[] = endpoints.map((e) => {
    const type = num(e?.Type);
    const url = str(e?.URL, 500);
    return {
      id: String(num(e?.Id)),
      name: plainName(e?.Name, 200).trim() || `environment-${num(e?.Id)}`,
      // a socket is this host; an agent's tcp://host:9001 names its host
      address: url.startsWith('unix://') || url.startsWith('npipe://') ? '' : url.replace(/^tcp:\/\//, 'https://'),
      kind: 'Environment',
      ...(type === 1 || type === 2 ? {} : { unsupported: ENDPOINT_TYPES[type] ?? `type ${type}` }),
    };
  });
  const dockerEnvs = new Set(servers.filter((s) => !s.unsupported).map((s) => s.id));

  // 2.45: GitOps sources (404 on 2.39)
  const sources = arr(await optional(() => c.call('GET', '/gitops/sources'), [])).map((s) => ({
    id: num(s?.id),
    interval: str(s?.interval, 40),
    url: str(s?.url, 1000),
  }));

  const stacksRaw = cap('stacks', arr(await optional(() => c.call('GET', '/stacks'), [])));
  const accounts = new Map<string, FoundAccount>();
  const apps: FoundApp[] = [];
  const raw: PortainerStack[] = [];
  for (const k of stacksRaw) {
    const type = num(k?.Type);
    const id = num(k?.Id);
    const name = plainName(k?.Name, 200).trim();
    if (!id || type === 3 || !name) continue;
    const endpoint = String(num(k?.EndpointId));
    const g = k?.GitConfig && typeof k.GitConfig === 'object' ? k.GitConfig : undefined;
    const warnings: ImportWarning[] = [];
    // Portainer writes them into an env file for compose, a NAME=value line each: what compose reads there is the value
    const { env, unread } = envOfFiles(
      arr(k?.Env)
        .filter((p) => str(p?.name, 200))
        .map((p) => `${str(p?.name, 200)}=${str(p?.value)}`),
    );
    const autoUpdate = !!(k?.AutoUpdate && (str(k.AutoUpdate.Interval) || str(k.AutoUpdate.Webhook)));
    const sourceId = num(k?.GitSourceId);
    const polled = sources.find((s) => s.id === sourceId && s.interval);
    raw.push({
      id,
      name,
      endpoint: num(k?.EndpointId),
      git: !!g,
      env: arr(k?.Env).map((p) => ({ name: str(p?.name, 200), value: str(p?.value) })),
      prune: k?.Option?.Prune === true,
      config_file: str(g?.ConfigFilePath, 4096),
      ref: str(g?.ReferenceName, 500),
      additional: arr(k?.AdditionalFiles)
        .map((x) => str(x, 4096))
        .filter(Boolean),
      auto_update: autoUpdate,
      source_id: sourceId,
      username: str(g?.Authentication?.Username, 200),
      tls_skip: g?.TLSSkipVerify === true,
    });
    if (type === 1) warnings.push({ code: 'swarmNotImported' });
    // a git stack's own polling (2.39: its AutoUpdate interval; 2.45: its GitOps source's) becomes Check for new commits
    // at the hand-over; anything else it updates by itself (a webhook) comes over off, as before
    const pollS = g ? durationSeconds(str(k?.AutoUpdate?.Interval, 40)) || (polled ? durationSeconds(polled.interval) : 0) : 0;
    if (pollS) warnings.push({ code: 'pollAtHandOver', params: { minutes: Math.max(1, Math.round(pollS / 60)) } });
    else if (autoUpdate || polled) warnings.push({ code: 'autoUpdateOff' });
    const additional = arr(k?.AdditionalFiles).length;
    let app: FoundApp;
    if (g) {
      const repo = gitOf(str(g.URL, 1000));
      const { directory, file } = pathParts(str(g.ConfigFilePath, 4096) || str(k?.EntryPoint, 4096));
      const extra: string[] = [];
      for (const f of arr(k?.AdditionalFiles)) {
        const pp = pathParts(str(f, 4096));
        if (pp.directory === directory) extra.push(pp.file);
        else warnings.push({ code: 'extraFilesLeft', params: { n: 1 } });
      }
      const username = plainName(g?.Authentication?.Username, 200).trim();
      const accountId = repo && username ? `${repo.provider}|${username}` : '';
      if (accountId && !accounts.has(accountId))
        accounts.set(accountId, { id: accountId, kind: 'git', domain: repo!.provider, username, https: repo!.https });
      if (g.TLSSkipVerify === true) warnings.push({ code: 'settingLeft', params: { setting: 'TLSSkipVerify' } });
      if (polled) {
        const n = stacksRaw.filter((x) => num(x?.GitSourceId) === sourceId).length;
        if (n > 1) warnings.push({ code: 'sharedPolling', params: { n } });
      }
      app = {
        id: String(id),
        kind: 'Stack',
        name,
        server: type === 1 ? '' : endpoint,
        project: name.toLowerCase(),
        source: 'git',
        git: {
          provider: repo?.provider ?? 'github.com',
          https: repo?.https ?? true,
          repo: repo?.repo ?? '',
          branch: branchOf(str(g.ReferenceName, 500)),
          directory,
          files: [file, ...extra],
          ...(accountId ? { account: accountId } : {}),
          ...(pollS ? { poll_s: pollS } : {}),
        },
        env,
        env_unread: unread,
        hand_over: autoUpdate || !!polled,
        warnings,
      };
    } else {
      // written in Portainer: its compose comes over as Vigil's own (Portainer keeps its files in its own volume)
      const file = await optional(() => c.call('GET', `/stacks/${id}/file`), null);
      const compose = str(file?.StackFileContent, 4 * 1024 * 1024);
      if (!compose)
        warnings.push({
          code: 'fileUnread',
          params: { file: str(k?.EntryPoint, 300) || 'docker-compose.yml', why: 'Portainer did not give it' },
        });
      if (additional) warnings.push({ code: 'extraFilesLeft', params: { n: additional } });
      app = {
        id: String(id),
        kind: 'Stack',
        name,
        server: type === 1 ? '' : endpoint,
        project: name.toLowerCase(),
        source: 'vigil',
        compose,
        env,
        env_unread: unread,
        hand_over: false,
        warnings,
      };
    }
    apps.push(app);
  }

  // standalone containers on each Docker environment: not of a compose project or a swarm service, not Portainer's own
  let containers = 0;
  for (const env of [...dockerEnvs]) {
    const list = arr(await optional(() => c.call('GET', `/endpoints/${env}/docker/containers/json?all=1`), []));
    for (const x of list) {
      const labels = x?.Labels && typeof x.Labels === 'object' ? (x.Labels as Record<string, string>) : {};
      const image = str(x?.Image, 1000);
      if (
        labels['com.docker.compose.project'] ||
        labels['com.docker.swarm.service.name'] ||
        labels['io.portainer.edge_stack_id'] ||
        /(^|\/)portainer\/(portainer|agent)/.test(image)
      )
        continue;
      if (++containers > MAX_PER_KIND) {
        notes.push({ code: 'truncated', params: { kind: 'containers', n: MAX_PER_KIND } });
        break;
      }
      const cid = str(x?.Id, 100);
      const info = await optional(() => c.call('GET', `/endpoints/${env}/docker/containers/${encodeURIComponent(cid)}/json`), null);
      if (!info) continue;
      const img = await optional(
        () => c.call('GET', `/endpoints/${env}/docker/images/${encodeURIComponent(str(info?.Image, 200))}/json`),
        null,
      );
      const cname = plainName(info?.Name, 300).replace(/^\//, '').trim() || cid.slice(0, 12);
      const envList = less(
        arr(info?.Config?.Env).map((e) => str(e)),
        arr(img?.Config?.Env).map((e) => str(e)),
      );
      const ownLabels = Object.entries(info?.Config?.Labels ?? {})
        .filter(([k, v]) => !/^(com\.docker\.|org\.opencontainers\.)/.test(k) && img?.Config?.Labels?.[k] !== v)
        .map(([k, v]) => `${k}=${str(v, 2000)}`);
      const cmd = arr(info?.Config?.Cmd).map((p) => str(p, 4000));
      const imageCmd = arr(img?.Config?.Cmd).map((p) => str(p, 4000));
      const net = str(info?.HostConfig?.NetworkMode, 200);
      apps.push({
        id: `${env}/${cid}`,
        kind: 'Container',
        name: cname,
        server: env,
        project: '',
        source: 'image',
        // the engine's own list: each entry a name, `=`, and the value as it is
        env: envList
          .filter((e) => e.indexOf('=') > 0)
          .map((e) => ({ key: e.slice(0, e.indexOf('=')), value: e.slice(e.indexOf('=') + 1) })),
        service: {
          name: cname,
          image: str(info?.Config?.Image, 1000) || image,
          container_name: cname,
          ports: portLines(info?.HostConfig?.PortBindings),
          volumes: volumeLines(info?.Mounts),
          networks: !net || net === 'default' ? 'bridge' : net,
          restart: str(info?.HostConfig?.RestartPolicy?.Name, 40),
          command: cmd.length && JSON.stringify(cmd) !== JSON.stringify(imageCmd) ? JSON.stringify(cmd) : '',
          labels: ownLabels.join('\n'),
        },
        container: cname,
        hand_over: false,
        warnings: [],
      });
    }
  }

  // registries: Portainer blanks their passwords, so the preview asks for each
  for (const r of cap('registries', arr(await optional(() => c.call('GET', '/registries'), [])))) {
    const username = plainName(r?.Username, 200).trim();
    if (!r?.Authentication || !username) continue;
    const domain = registryDomain(r);
    const id = `${domain}|${username}`;
    if (domain && !accounts.has(`r:${id}`)) accounts.set(`r:${id}`, { id: `r:${id}`, kind: 'registry', domain, username, https: true });
  }

  const people = admin ? arr(await optional(() => c.call('GET', '/users'), [])).length : 0;
  const teams = admin ? arr(await optional(() => c.call('GET', '/teams'), [])).length : 0;
  return {
    found: { version, admin, servers, apps, shared: [], accounts: [...accounts.values()], people, teams, notes },
    raw: { version, sources: sources.map((s) => ({ id: s.id, interval: s.interval })), stacks: raw },
  };
}

/**
 * Tell Portainer to stop updating one imported stack by itself (its source id), and on 2.45 its GitOps source's
 * polling once nothing but handed-over stacks deploys from it (`handed`: the stack ids handed over in this run or
 * before). The words for the run's log. Throws SourceError.
 *
 * The call replaces the stack's environment, branch and files, so they are sent back as Portainer has
 * them at this moment (read again here), never as the preview read them: a session lives as long as it is used, and
 * a value rotated in Portainer since would be the old one again. A stack that is gone, or no git stack any more, is
 * not written to.
 * The polling interval is the Source's, shared by everything deployed from it. It is turned off only when
 * Portainer itself, asked now, lists nothing from the source but stacks that were handed over: every stack of it
 * (`/stacks`, of any type) and everything else (`/gitops/sources/{id}/workflows`: edge stacks are no stacks). When
 * that cannot be told (a key that is not an admin's sees only its own stacks; the list does not answer), it stays on.
 */
export async function portainerHandOver(
  address: SourceAddress,
  key: string,
  raw: PortainerSnapshot,
  appId: string,
  handed: Set<string>,
  until?: number,
): Promise<string> {
  const k = raw.stacks.find((x) => String(x.id) === appId);
  if (!k || !k.git) throw new Error('not a git stack: nothing of it runs by itself');
  const c = new PortainerClient(address, key, until);
  let now: any;
  try {
    now = await c.call('GET', `/stacks/${k.id}`);
  } catch (e) {
    if (said(e) && (e as SourceError).status === 404)
      throw new SourceError('status', 'it is gone from Portainer: nothing was changed there', 409);
    throw e;
  }
  const g = now?.GitConfig && typeof now.GitConfig === 'object' ? now.GitConfig : undefined;
  if (num(now?.Id) !== k.id || !g)
    throw new SourceError('status', 'it is no git stack in Portainer any more: nothing was changed there', 409);
  const sourceId = num(now?.GitSourceId);
  const username = typeof g?.Authentication?.Username === 'string' ? g.Authentication.Username : '';
  const body: Record<string, unknown> = {
    AutoUpdate: null,
    // the call replaces these: sent back as they are (whole: nothing cut, nothing of the preview's)
    Env: arr(now?.Env)
      .filter((p) => p && typeof p.name === 'string' && typeof p.value === 'string')
      .map((p) => ({ name: p.name, value: p.value })),
    Prune: now?.Option?.Prune === true,
    ConfigFilePath: typeof g.ConfigFilePath === 'string' ? g.ConfigFilePath : '',
    RepositoryReferenceName: typeof g.ReferenceName === 'string' ? g.ReferenceName : '',
    AdditionalFiles: arr(now?.AdditionalFiles).filter((x) => typeof x === 'string' && x),
    ...(sourceId
      ? { SourceID: sourceId }
      : // 2.39: no credentials sent would remove them; the username again with an empty password keeps the stored one
        {
          RepositoryAuthentication: !!username,
          RepositoryUsername: username,
          RepositoryPassword: '',
          TLSSkipVerify: g.TLSSkipVerify === true,
        }),
  };
  await c.call('POST', `/stacks/${k.id}/git?endpointId=${num(now?.EndpointId)}`, body);
  const words = ['its auto update off (its environment sent back as it is)'];
  if (!sourceId) return words.join('; ');
  const optional = async (path: string): Promise<any> => {
    try {
      return await c.call('GET', path);
    } catch (e) {
      if (fatal(e)) throw e;
      return undefined;
    }
  };
  const src = arr(await optional('/gitops/sources')).find((s) => num(s?.id) === sourceId);
  if (!str(src?.interval, 40)) return words.join('; ');
  const me = await optional('/users/me');
  const stacks = await optional('/stacks');
  const others = await optional(`/gitops/sources/${sourceId}/workflows`);
  const of = arr(stacks).filter((x) => num(x?.GitSourceId) === sourceId);
  const left = of.filter((x) => !handed.has(String(num(x?.Id))));
  // everything deployed from the source, less its stacks: what the importer never reads (edge stacks)
  const more = Array.isArray(others) ? Math.max(0, others.length - of.length) : -1;
  if (num(me?.Role) === 1 && Array.isArray(stacks) && of.length && !left.length && more === 0) {
    await c.call('PUT', `/gitops/sources/${sourceId}`, { interval: '' });
    const known = raw.sources.find((s) => s.id === sourceId);
    if (known) known.interval = '';
    words.push('its GitOps source no longer polls the repository');
  } else {
    const n = left.length + Math.max(0, more);
    words.push(
      n
        ? `its GitOps source still polls the repository for ${n} other${n === 1 ? '' : 's'} deployed from it: turn its polling off in Portainer once none is`
        : 'its GitOps source still polls the repository (Portainer did not say what else is deployed from it: turn its polling off there once nothing is)',
    );
  }
  return words.join('; ');
}
