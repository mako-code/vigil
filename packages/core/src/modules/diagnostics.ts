/**
 * Diagnostics (the connectivity page): per server the connection (kind, agent version, last error, round
 * trip), what its agent says about the engine (Docker or Podman, version, storage driver, cgroups, compose, the
 * socket), and for admins Core's own reach to the git providers and registries it has accounts for.
 *
 * Also ListSecrets with a target (Core's secrets plus the server's agent-local ones, names only), and the
 * image scans (scans.ts). This is the only ListSecrets.
 */
import type { AgentDiagnostics, Resource } from '@vigil/shared';
import { read } from '../api.ts';
import { agent, connectionSummary, isConnected, localServerId } from '../agents.ts';
import { ignoredSettings } from '../config.ts';
import { core } from '../core.ts';
import { GuardRefused, guardedRequest } from '../guarded-request.ts';
import { snapshot } from '../monitor.ts';
import { can, isAdmin, require_ } from '../permissions.ts';
import { allResources, findResource } from '../resources.ts';
import { HttpError } from '../users.ts';
import { secretNamesHidden } from '../key-scope.ts';
import { unopened } from '../lost-keys.ts';
import { agentSecretNames } from './servers.ts';
import { registerScans } from './scans.ts';
import { untrustedForwarders } from '../server.ts';

interface ServerDiagnostics {
  id: string;
  name: string;
  enabled: boolean;
  local: boolean;
  connection: { connected: boolean; kind?: string; since?: number; agent_version?: string; error?: string; latency_ms?: number };
  agent?: AgentDiagnostics;
  /** why the agent's own report is missing (not connected, too old, timed out) */
  agent_error?: string;
  /** the last stats sample and container read (from the monitor) */
  monitor?: { stats_at?: number; containers_at?: number; error?: string };
}

export interface Reach {
  kind: 'git' | 'registry';
  domain: string;
  url: string;
  reachable: boolean;
  status?: number;
  ms?: number;
  error?: string;
  /** the accounts Core holds there (usernames) */
  accounts: string[];
}

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i;

async function serverDiagnostics(s: Resource<'Server'>): Promise<ServerDiagnostics> {
  const c = connectionSummary(s.id) as { connected: boolean; kind?: string; since?: number; version?: string; error?: string };
  const snap = snapshot(s.id);
  const out: ServerDiagnostics = {
    id: s.id,
    name: s.name,
    enabled: s.config.enabled,
    local: s.id === localServerId(),
    connection: { connected: c.connected, kind: c.kind, since: c.since, agent_version: c.version, error: c.error },
    monitor: snap ? { stats_at: snap.stats_at || undefined, containers_at: snap.containers_at || undefined, error: snap.error } : undefined,
  };
  if (!s.config.enabled) {
    out.agent_error = 'Disabled';
    return out;
  }
  if (!isConnected(s.id)) {
    out.agent_error = c.error ? `Not connected: ${c.error}` : 'Not connected';
    return out;
  }
  try {
    const peer = agent(s.id);
    const t0 = performance.now();
    await peer.call('agent.version', {}, { timeout: 10_000 });
    out.connection.latency_ms = Math.round((performance.now() - t0) * 10) / 10;
    out.agent = await peer.call('system.diagnostics', {}, { timeout: 20_000 });
  } catch (e) {
    const msg = (e as Error).message;
    out.agent_error = msg;
    // what its system info says (Docker and compose versions) is shown even when the full report failed
    try {
      const info = await agent(s.id).call('system.info', {}, { timeout: 10_000 });
      out.agent ??= {
        engine: 'unknown',
        engine_version: info.docker_version,
        compose_version: info.compose_version,
        os: info.os,
        kernel: info.kernel,
        arch: info.arch,
        socket: { host: '', reachable: !!info.docker_version },
        agent_version: c.version ?? '',
        local_secrets: 0,
      };
    } catch {
      // an agent that does not answer is said by its connection line
    }
  }
  // View on a server shows where its engine is, never who logs in there (an old or hostile agent included)
  if (out.agent?.socket)
    out.agent.socket = {
      ...out.agent.socket,
      host: socketShown(out.agent.socket.host ?? ''),
      error: out.agent.socket.error ? withoutUserinfo(out.agent.socket.error) : undefined,
    };
  return out;
}

/** A URL's `user:password@` taken out, wherever one appears in a text. */
const withoutUserinfo = (t: string) => t.replace(/:\/\/[^\s/@]*@/g, '://');

/** DOCKER_HOST as a Read user may see it: the scheme and host (a unix socket's path), no user, password, query. */
function socketShown(h: string): string {
  if (!h) return h;
  try {
    const u = new URL(h);
    if (u.protocol === 'unix:' || u.protocol === 'npipe:') return `${u.protocol}//${u.pathname}`;
    return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}`;
  } catch {
    return withoutUserinfo(h).split(/[?#]/)[0];
  }
}

let reachCache: { at: number; list: Reach[] } | null = null;

/** VIGIL_REACH_PROBE_URL (tests): every probe goes there instead, its path naming what it stands for (/git/github.com/) */
const probeBase = () => (process.env.VIGIL_REACH_PROBE_URL ?? '').replace(/(?<!\/)\/+$/, '');

async function probe(kind: Reach['kind'], domain: string, accounts: string[], https: boolean): Promise<Reach> {
  const host = domain === 'docker.io' || domain === 'index.docker.io' ? 'registry-1.docker.io' : domain;
  const base = probeBase() ? `${probeBase()}/${kind}/${host}` : `${https ? 'https' : 'http'}://${host}`;
  const url = kind === 'registry' ? `${base}/v2/` : `${base}/`;
  const t0 = performance.now();
  try {
    // a HEAD, never following a redirect, answered within 5 s: only the status and the time are kept. the
    // host is an account's, so it is checked like every address Core fetches (guardHost: a private or loopback address
    // is fine, a git host on the LAN is common; never a link-local or metadata one), and the connection goes to the
    // address that was checked
    const res = await guardedRequest(url, { method: 'HEAD', timeoutMs: 5_000 });
    return { kind, domain, url, reachable: true, status: res.status, ms: Math.round(performance.now() - t0), accounts };
  } catch (e) {
    const err = e as Error & { code?: string; cause?: { code?: string; message?: string } };
    const why =
      e instanceof GuardRefused
        ? `${new URL(url).hostname} is ${err.message}: Vigil sends nothing there`
        : err.name === 'TimeoutError'
          ? 'No answer in 5 s'
          : (err.code ?? err.cause?.code ?? err.cause?.message ?? err.message);
    return { kind, domain, url, reachable: false, ms: Math.round(performance.now() - t0), error: String(why).slice(0, 200), accounts };
  }
}

/** Core's reach to the git providers and registries it holds accounts for (plus github.com and docker.io). */
async function reachability(fresh = false): Promise<Reach[]> {
  if (!fresh && reachCache && Date.now() - reachCache.at < 30_000) return reachCache.list;
  const git = new Map<string, { https: boolean; accounts: string[] }>([['github.com', { https: true, accounts: [] }]]);
  for (const a of core.db.all<{ domain: string; https: number; username: string }>('SELECT domain, https, username FROM git_accounts')) {
    const d = (a.domain || 'github.com').toLowerCase();
    if (!DOMAIN.test(d)) continue;
    const g = git.get(d) ?? { https: !!a.https, accounts: [] };
    g.accounts.push(a.username);
    git.set(d, g);
  }
  const reg = new Map<string, string[]>([['docker.io', []]]);
  for (const a of core.db.all<{ domain: string; username: string }>('SELECT domain, username FROM registry_accounts')) {
    const d = (a.domain || 'docker.io').toLowerCase();
    if (!DOMAIN.test(d)) continue;
    reg.set(d, [...(reg.get(d) ?? []), a.username]);
  }
  const list = await Promise.all([
    ...[...git].map(([d, g]) => probe('git', d, g.accounts, g.https)),
    ...[...reg].map(([d, accounts]) => probe('registry', d, accounts, true)),
  ]);
  reachCache = { at: Date.now(), list };
  return list;
}

export function registerDiagnostics() {
  read('GetDiagnostics', async (p: { server?: string; fresh?: boolean }, ctx) => {
    let servers = allResources('Server').filter((s) => can(ctx.user, { type: 'Server', id: s.id }, 'View'));
    if (p.server) {
      const one = findResource('Server', p.server);
      if (!one || !servers.some((s) => s.id === one.id))
        throw new HttpError(404, { code: 'err.apps.noServerNamedServer', params: { server: p.server } });
      servers = [one];
    }
    const admin = isAdmin(ctx.user);
    const [rows, reach] = await Promise.all([
      Promise.all(servers.map(serverDiagnostics)),
      admin && !p.server ? reachability(!!p.fresh) : Promise.resolve(undefined),
    ]);
    return {
      ts: Date.now(),
      core: {
        version: core.config.version,
        uptime_s: Math.round((Date.now() - core.started_at) / 1000),
        ...(admin
          ? {
              node: process.version,
              platform: `${process.platform} ${process.arch}`,
              secrets: Object.keys(core.config.secrets).length,
              // what no vault key here opens, by name (nobody is told which secrets exist whom a key hides them from)
              unopened: secretNamesHidden(ctx.user) ? undefined : unopened(),
              // addresses that name clients in X-Forwarded-For and are not among VIGIL_TRUSTED_PROXIES
              untrusted_forwarders: untrustedForwarders(),
              // settings whose value Core could not use, and what it goes by
              ignored_settings: ignoredSettings(),
            }
          : {}),
      },
      servers: rows.sort((a, b) => Number(b.connection.connected) - Number(a.connection.connected) || a.name.localeCompare(b.name)),
      ...(reach ? { reachability: reach } : {}),
    };
  });

  // ListSecrets: Core's secret names, and with a target (a server, or a build machine's first server)
  // that server's agent-local ones too. Names only, never values; the target needs View. A key that is not told which
  // secrets exist gets none.
  read('ListSecrets', async (p: { target?: { type: string; id: string }; server?: string }, ctx) => {
    if (secretNamesHidden(ctx.user)) return [];
    const names = new Set(Object.keys(core.config.secrets));
    const t = p?.target ?? (p?.server ? { type: 'Server', id: p.server } : undefined);
    if (t) {
      let server_id: string | undefined;
      if (t.type === 'Server') {
        const s = findResource('Server', String(t.id ?? ''));
        if (!s) throw new HttpError(404, { code: 'err.diagnostics.noServerNamedId', params: { id: t.id } });
        require_(ctx.user, { type: 'Server', id: s.id }, 'View');
        server_id = s.id;
      } else throw new HttpError(400, { code: 'err.diagnostics.theTargetMustBeAServer' });
      if (server_id) for (const n of await agentSecretNames(server_id)) names.add(n);
    }
    return [...names].sort();
  });

  registerScans();
}
