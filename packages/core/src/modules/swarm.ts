/**
 * Swarms: a set of manager servers; every read and execution goes to the first one
 * that answers as a manager. The state is kept in a cache refreshed on each monitor poll of a manager, when the
 * swarm's config changes, and after every swarm execution, so lists and headers read it at once:
 *
 *   Unknown    no manager servers set, or none reachable
 *   Down       a manager answers but is not in a swarm, or every node is down
 *   Unhealthy  a node is not ready, or a service runs fewer tasks than it wants
 *   Healthy    every node ready, every service at its replicas
 *
 * Reads: InspectSwarm, ListSwarmNodes, InspectSwarmNode, ListSwarmServices, InspectSwarmService,
 * GetSwarmServiceLog, SearchSwarmServiceLog, ListSwarmTasks, InspectSwarmTask, ListSwarmStacks, InspectSwarmStack,
 * ListSwarmConfigs, InspectSwarmConfig, ListSwarmSecrets, InspectSwarmSecret, ListSwarmNetworks; Vigil's
 * GetSwarmJoinCommand. Executions: RemoveSwarmNodes, UpdateSwarmNode, RemoveSwarmStacks, RemoveSwarmServices,
 * Create/Rotate/RemoveSwarmConfig(s), Create/Rotate/RemoveSwarmSecret(s); Vigil's InitSwarm and LeaveSwarm on a
 * server.
 */
import { redact as redactText } from '@vigil/shared';
import { redactDeep, searchRedacted } from '../secrets.ts';
import { swarmServiceSecrets } from './apps.ts';
import type { AgentMethod, AgentMethods, Log, Resource, SwarmNode, SwarmService, User } from '@vigil/shared';
import { execute, read, type ExecuteContext } from '../api.ts';
import { agent, isConnected } from '../agents.ts';
import { audit } from '../audit.ts';
import { bus } from '../bus.ts';
import { core } from '../core.ts';
import { onPoll, onTick } from '../monitor.ts';
import { openAlert, raiseAlert, resolveAlert } from './alerts.ts';
import { require_ } from '../permissions.ts';
import { allResources, defineResourceType, findResource, getResource } from '../resources.ts';
import { HttpError } from '../users.ts';

type Swarm = Resource<'Swarm'>;
type SwarmHealth = 'Healthy' | 'Unhealthy' | 'Down' | 'Unknown';

export interface SwarmStatus {
  state: SwarmHealth;
  ts: number;
  /** the manager server that answered */
  server_id?: string;
  server_name?: string;
  cluster_id?: string;
  nodes: number;
  nodes_ready: number;
  managers: number;
  services: number;
  services_healthy: number;
  stacks: number;
  err?: string;
  /** ports services publish on the swarm's routing mesh */
  ports?: { service: string; public_port?: number; private_port: number; type: string }[];
}

const cache = new Map<string, SwarmStatus>();
const inflight = new Map<string, Promise<SwarmStatus>>();
/** the manager that answered last, tried first next time */
const lastManager = new Map<string, string>();

const unknown = (err: string): SwarmStatus => ({
  state: 'Unknown',
  ts: Date.now(),
  nodes: 0,
  nodes_ready: 0,
  managers: 0,
  services: 0,
  services_healthy: 0,
  stacks: 0,
  err,
});

/** The connected manager servers of a swarm, in the order to try them. */
function candidates(sw: Swarm): Resource<'Server'>[] {
  const out: Resource<'Server'>[] = [];
  for (const ref of sw.config.server_ids) {
    const s = findResource('Server', ref);
    if (s && !out.some((x) => x.id === s.id)) out.push(s);
  }
  const last = lastManager.get(sw.id);
  if (last) out.sort((a, b) => Number(b.id === last) - Number(a.id === last));
  return out;
}

/** The first server that answers as a manager of this swarm. */
async function managerOf(sw: Swarm): Promise<Resource<'Server'>> {
  const servers = candidates(sw);
  if (!servers.length) throw new HttpError(409, { code: 'err.swarm.nameHasNoManagerServersAdd', params: { name: sw.name } });
  const why: string[] = [];
  for (const s of servers) {
    if (!isConnected(s.id)) {
      why.push(`${s.name} is not connected`);
      continue;
    }
    try {
      const info = await agent(s.id).call('fleet.swarm.info', {}, { timeout: 10_000 });
      if (info.state !== 'active') {
        why.push(`${s.name} is not in a swarm`);
        continue;
      }
      if (!info.manager) {
        why.push(`${s.name} is a worker, not a manager`);
        continue;
      }
      lastManager.set(sw.id, s.id);
      return s;
    } catch (e) {
      why.push(`${s.name}: ${(e as Error).message}`);
    }
  }
  throw new HttpError(503, { code: 'err.swarm.noManagerOfNameAnswersWhy', params: { name: sw.name, why: why.join('; ') } });
}

/**
 * The manager a swarm's work goes to now, without asking it: the server that last answered as its manager while it is
 * still connected, else the first connected one of its servers (they are its managers). For stacks that name no server.
 */
export function swarmManagerId(swarm_id: string): string | undefined {
  const sw = findResource('Swarm', swarm_id);
  return sw ? candidates(sw).find((s) => isConnected(s.id))?.id : undefined;
}

/** Call an agent method on the swarm's manager. */
async function onManager<M extends AgentMethod>(
  sw: Swarm,
  method: M,
  params: AgentMethods[M]['p'],
  timeout = 60_000,
): Promise<AgentMethods[M]['r']> {
  const s = await managerOf(sw);
  return agent(s.id).call(method, params, { timeout });
}

function stateOf(nodes: SwarmNode[], services: SwarmService[]): SwarmHealth {
  if (!nodes.length || nodes.every((n) => n.state === 'down')) return 'Down';
  if (nodes.some((n) => n.state !== 'ready')) return 'Unhealthy';
  if (services.some((s) => !healthy(s))) return 'Unhealthy';
  return 'Healthy';
}
const healthy = (s: SwarmService) => (s.mode.endsWith('job') ? true : s.replicas_running >= s.replicas_desired);

async function poll(sw: Swarm): Promise<SwarmStatus> {
  if (!sw.config.server_ids.length) return unknown('No manager servers set');
  const servers = candidates(sw);
  if (!servers.length) return unknown('None of its servers exist');
  let notInSwarm: string | undefined;
  const why: string[] = [];
  for (const s of servers) {
    if (!isConnected(s.id)) {
      why.push(`${s.name} is not connected`);
      continue;
    }
    try {
      const info = await agent(s.id).call('fleet.swarm.info', {}, { timeout: 10_000 });
      if (info.state !== 'active') {
        notInSwarm ??= `${s.name} is not in a swarm${info.error ? ` (${info.error})` : ''}`;
        continue;
      }
      if (!info.manager) {
        why.push(`${s.name} is a worker, not a manager`);
        continue;
      }
      const [nodes, services] = await Promise.all([
        agent(s.id).call('swarm.nodes', {}, { timeout: 20_000 }),
        agent(s.id).call('swarm.services', {}, { timeout: 20_000 }),
      ]);
      lastManager.set(sw.id, s.id);
      return {
        state: stateOf(nodes, services),
        ts: Date.now(),
        server_id: s.id,
        server_name: s.name,
        cluster_id: info.cluster_id,
        nodes: nodes.length,
        nodes_ready: nodes.filter((n) => n.state === 'ready').length,
        managers: nodes.filter((n) => n.role === 'manager').length,
        services: services.length,
        services_healthy: services.filter(healthy).length,
        stacks: new Set(services.map((x) => x.stack).filter(Boolean)).size,
        ports: services.flatMap((x) =>
          x.ports.map((pt) => ({ service: x.name, public_port: pt.public_port, private_port: pt.private_port, type: pt.type })),
        ),
      };
    } catch (e) {
      why.push(`${s.name}: ${(e as Error).message}`);
    }
  }
  if (notInSwarm) return { ...unknown(notInSwarm), state: 'Down' };
  return unknown(why.join('; ') || 'No manager answers');
}

/** Read the swarm's state again (deduplicated while one read runs) and tell the browsers when it changed. */
function refreshSwarm(id: string): Promise<SwarmStatus> {
  const running = inflight.get(id);
  if (running) return running;
  const p = (async () => {
    const sw = findResource('Swarm', id);
    if (!sw) {
      cache.delete(id);
      return unknown('Deleted');
    }
    const prev = cache.get(id);
    const next = await poll(sw).catch((e) => unknown((e as Error).message));
    cache.set(id, next);
    const strip = ({ ts: _ts, ...rest }: SwarmStatus) => JSON.stringify(rest);
    if (!prev || strip(prev) !== strip(next))
      bus.emit({ type: 'resource', target: { type: 'Swarm', id }, state: next.state, info: listInfo(sw) });
    return next;
  })().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

// ------------------------------------------------------------------ SwarmUnhealthy
/** The alert buffer: an unhealthy swarm opens its alert on the second monitor tick in a row, not the first. */
const unhealthySeen = new Set<string>();
/**
 * How long after Core's start a swarm none of whose servers is connected yet is not weighed: an agent that dials Core
 * tries again every 30 s at most, so until then nobody has said anything about the swarm.
 */
const CONNECT_GRACE_MS = 45_000;
const nobodyConnectedYet = (sw: Swarm) => {
  const servers = candidates(sw);
  return Date.now() - core.started_at < CONNECT_GRACE_MS && servers.length > 0 && !servers.some((s) => isConnected(s.id));
};

/** In plain words, why a swarm is not healthy (its status error, or what Vigil counted). */
function unhealthyReason(st: SwarmStatus): string {
  if (st.err) return st.err;
  const parts: string[] = [];
  if (st.nodes_ready < st.nodes) parts.push(`${st.nodes_ready} of ${st.nodes} nodes ready`);
  if (st.services_healthy < st.services) parts.push(`${st.services_healthy} of ${st.services} services at their replicas`);
  return parts.join(', ') || `The swarm is ${st.state.toLowerCase()}`;
}

/**
 * One monitor tick for one swarm, four arms: unhealthy (Unhealthy, Down or Unknown) with alerts on opens
 * the alert on the second tick in a row and refreshes its reason after; unhealthy with alerts turned off closes an
 * open one quietly; healthy closes it (sent when alerts are on) and resets the buffer. Sending is held, not
 * recording, while the swarm is in a maintenance window (raiseAlert's rule for every alert).
 */
function swarmAlertTick(sw: Swarm, st: SwarmStatus) {
  const target = { type: 'Swarm' as const, id: sw.id };
  const open = openAlert(target, 'SwarmUnhealthy');
  const on = sw.config.alert_unhealthy;
  if (st.state === 'Healthy') {
    unhealthySeen.delete(sw.id);
    if (open) resolveAlert(target, 'SwarmUnhealthy', undefined, { send: on });
    return;
  }
  if (!on) {
    if (open) resolveAlert(target, 'SwarmUnhealthy', undefined, { send: false });
    return;
  }
  if (nobodyConnectedYet(sw)) return;
  const data = {
    err: unhealthyReason(st),
    state: st.state,
    nodes: st.nodes,
    nodes_ready: st.nodes_ready,
    services: st.services,
    services_healthy: st.services_healthy,
  };
  if (open) {
    raiseAlert(target, 'SwarmUnhealthy', 'Critical', data, { send: false });
    return;
  }
  if (!unhealthySeen.has(sw.id)) {
    unhealthySeen.add(sw.id);
    return;
  }
  unhealthySeen.delete(sw.id);
  raiseAlert(target, 'SwarmUnhealthy', 'Critical', data);
}

/** The cached status without reading (undefined until the first poll). */
export const cachedSwarmStatus = (id: string) => cache.get(id);

/** The cached status, read now if there is none yet (for tests and the first page view). */
async function swarmStatus(id: string, maxAgeMs = 0): Promise<SwarmStatus> {
  const c = cache.get(id);
  if (c && (!maxAgeMs || Date.now() - c.ts < maxAgeMs)) return c;
  return refreshSwarm(id);
}

function listInfo(sw: Swarm) {
  const c = cache.get(sw.id);
  return {
    server_ids: sw.config.server_ids,
    manager_server_id: c?.server_id,
    manager_server: c?.server_name,
    cluster_id: c?.cluster_id,
    nodes: c?.nodes ?? 0,
    nodes_ready: c?.nodes_ready ?? 0,
    managers: c?.managers ?? 0,
    services: c?.services ?? 0,
    services_healthy: c?.services_healthy ?? 0,
    stacks: c?.stacks ?? 0,
    err: c?.err,
    checked_at: c?.ts,
  };
}

defineResourceType('Swarm', {
  state: (sw) => cache.get(sw.id)?.state ?? 'Unknown',
  listInfo,
  normalize: (c) => ({ ...c, server_ids: [...new Set((c.server_ids ?? []).map((x: string) => findResource('Server', x)?.id ?? x))] }),
  created: (sw) => void refreshSwarm(sw.id),
  updated: (sw) => {
    lastManager.delete(sw.id);
    void refreshSwarm(sw.id);
  },
  deleting: (sw) => {
    setTimeout(() => {
      cache.delete(sw.id);
      lastManager.delete(sw.id);
    }, 0);
  },
});

// ---------------------------------------------------------------- helpers for calls
type Specific = 'Inspect' | 'Logs';
function swarmFor(p: Record<string, unknown>, user: User, level: 'View' | 'Operate' | 'Manage' = 'View', specific?: Specific): Swarm {
  const ref = String(p.swarm ?? '');
  const sw = findResource('Swarm', ref);
  if (!sw) throw new HttpError(404, { code: 'err.swarm.noSwarmNamedRef', params: { ref: ref || '(none given)' } });
  require_(user, { type: 'Swarm', id: sw.id }, level, specific);
  return sw;
}
const need = (v: unknown, what: string) => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, { code: 'err.swarm.nameThe', params: { what } });
  return v.trim();
};
const list = (v: unknown, what: string): string[] => {
  const xs = (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).map(String).filter(Boolean);
  if (!xs.length) throw new HttpError(400, { code: 'err.swarm.nameAtLeastOne', params: { what } });
  return xs;
};
/** 'key=value' strings (the labels as written) into a map */
const labelMap = (xs: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const l of Array.isArray(xs) ? xs : []) {
    const s = String(l);
    const i = s.indexOf('=');
    if (i < 0) out[s.trim()] = '';
    else out[s.slice(0, i).trim()] = s.slice(i + 1);
  }
  delete out[''];
  return out;
};
/** hide the data of a config or secret wherever a log might repeat it */
const redact = (l: Log, data: string): Log => {
  if (!data || data.length < 4) return l;
  const hide = (t: string) => t.split(data).join('********');
  return { ...l, stdout: hide(l.stdout), stderr: hide(l.stderr), command: hide(l.command) };
};

/** An execution on the swarm's manager: the agent's Log into the run, then the state read again. */
async function onSwarm(
  ctx: ExecuteContext,
  sw: Swarm,
  method: string,
  params: object,
  o: { timeout?: number; data?: string; stdout?: string } = {},
) {
  const mgr = await managerOf(sw);
  const mark = ctx.update.mark();
  let log = (await agent(mgr.id).call(method, params, {
    timeout: o.timeout ?? 300_000,
    signal: ctx.signal,
    onEvent: ctx.update.onStream,
  })) as Log;
  if (o.data) log = redact(log, o.data);
  if (o.stdout && log.success) log = { ...log, stdout: o.stdout };
  ctx.update.settle(mark, [{ ...log, stage: log.stage || method, command: log.command || method }]);
  void refreshSwarm(sw.id);
  return log;
}

/** The four-step rotation, each step its own log as it happens (the UI draws them as they land). */
async function rotate(ctx: ExecuteContext, sw: Swarm, kind: 'config' | 'secret', name: string, data: string) {
  const mgr = await managerOf(sw);
  const mark = ctx.update.mark();
  const logs = await agent(mgr.id).call(
    'fleet.swarm.rotate',
    { kind, name, data },
    // the agent ends by itself: it waits for each of the two moves of a service ten minutes at most (swarm.go settleMax)
    { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream },
  );
  ctx.update.settle(
    mark,
    logs.map((l) => redact(l, data)),
  );
  void refreshSwarm(sw.id);
}

export function startSwarmMonitoring() {
  // refresh a swarm whenever one of its managers is polled (at most every few seconds per swarm)
  onPoll((server) => {
    for (const sw of allResources('Swarm')) {
      if (!sw.config.server_ids.includes(server.id) && !sw.config.server_ids.includes(server.name)) continue;
      const c = cache.get(sw.id);
      if (c && Date.now() - c.ts < 4_000) continue;
      void refreshSwarm(sw.id);
    }
  });
  // health alerts once per monitor tick over every swarm, also those no connected manager polls (read again when
  // the cache is older than a tick, so a swarm whose managers are all gone still turns Unknown and alerts)
  // Never awaited: a manager whose daemon hangs must not hold up the monitor's tick for every other server. A swarm
  // whose read is still under way is weighed on a later tick, once (refreshSwarm deduplicates the read itself).
  const weighing = new Set<string>();
  onTick(() => {
    const stale = Math.max(1, core.config.monitoring_interval_s) * 1000 - 250;
    for (const sw of allResources('Swarm')) {
      if (weighing.has(sw.id)) continue;
      const c = cache.get(sw.id);
      const weigh = (st: SwarmStatus) => {
        const fresh = findResource('Swarm', sw.id);
        if (fresh) swarmAlertTick(fresh, st);
      };
      if (c && Date.now() - c.ts < stale) {
        weigh(c);
        continue;
      }
      weighing.add(sw.id);
      void refreshSwarm(sw.id)
        .then(weigh, () => {})
        .finally(() => weighing.delete(sw.id));
    }
  });
  // a first read once Core is up
  setTimeout(() => allResources('Swarm').forEach((sw) => void refreshSwarm(sw.id)), 1500).unref?.();
}

/** A swarm config's text travels as base64: hidden as the text it is, or what comes back is neither. */
function configHidden<T>(r: T, secrets: string[]): T {
  const spec = (r as { Spec?: { Data?: string } } | undefined)?.Spec;
  const raw = Buffer.from(spec?.Data ?? '', 'base64');
  const text = raw.toString('utf8');
  // bytes that are no text are hidden as they come
  if (!spec?.Data || !Buffer.from(text, 'utf8').equals(raw)) return redactDeep(r, secrets);
  const hidden = redactDeep({ ...r, Spec: { ...spec, Data: '' } }, secrets);
  return { ...hidden, Spec: { ...hidden.Spec, Data: Buffer.from(redactText(text, secrets)).toString('base64') } };
}

/** What docker shows of one thing on a swarm, with the secrets its apps were started with hidden, as its logs hide them. */
async function inspected(sw: Resource<'Swarm'>, method: Parameters<typeof onManager>[1], params: object, hide = redactDeep) {
  return hide(await onManager(sw, method as 'swarm.service.inspect', params as { id: string }), swarmServiceSecrets(sw.id));
}

export function registerSwarm() {
  // ---------------------------------------------------------------- reads
  read('GetSwarmStatus', async (p: { swarm: string; fresh?: boolean }, ctx) => {
    const sw = swarmFor(p, ctx.user);
    return p.fresh ? refreshSwarm(sw.id) : swarmStatus(sw.id, 30_000);
  });
  read('InspectSwarm', async (p: { swarm: string }, ctx) => {
    const sw = swarmFor(p, ctx.user, 'View', 'Inspect');
    const raw = (await onManager(sw, 'swarm.inspect', {})) ?? {};
    // join tokens are a credential: GetSwarmJoinCommand gives them to those who may add nodes
    const { JoinTokens: _t, ...rest } = raw;
    return rest;
  });
  read('ListSwarmNodes', (p: { swarm: string }, ctx) => onManager(swarmFor(p, ctx.user), 'swarm.nodes', {}));
  read('InspectSwarmNode', (p: { swarm: string; node: string }, ctx) =>
    inspected(swarmFor(p, ctx.user, 'View', 'Inspect'), 'swarm.node.inspect', { id: need(p.node, 'node') }),
  );
  read('ListSwarmServices', (p: { swarm: string }, ctx) => onManager(swarmFor(p, ctx.user), 'swarm.services', {}));
  read('InspectSwarmService', (p: { swarm: string; service: string }, ctx) =>
    inspected(swarmFor(p, ctx.user, 'View', 'Inspect'), 'swarm.service.inspect', { id: need(p.service, 'service') }),
  );
  // a service's log read through its swarm hides secrets as an app's own log does, and is searched
  // after they are hidden
  read('GetSwarmServiceLog', async (p: { swarm: string; service: string; tail?: number; timestamps?: boolean }, ctx) => {
    const sw = swarmFor(p, ctx.user, 'View', 'Logs');
    const lines = await onManager(
      sw,
      'swarm.service.logs',
      { id: need(p.service, 'service'), tail: Math.min(Math.max(Number(p.tail ?? 200), 1), 20_000), timestamps: p.timestamps ?? true },
      120_000,
    );
    return redactDeep(lines, swarmServiceSecrets(sw.id));
  });
  read(
    'SearchSwarmServiceLog',
    async (
      p: { swarm: string; service: string; terms: string[]; combinator?: 'And' | 'Or'; invert?: boolean; timestamps?: boolean },
      ctx,
    ) => {
      const sw = swarmFor(p, ctx.user, 'View', 'Logs');
      const lines = await onManager(
        sw,
        'swarm.service.logs',
        { id: need(p.service, 'service'), tail: 20_000, timestamps: p.timestamps ?? true },
        120_000,
      );
      return searchRedacted(lines, swarmServiceSecrets(sw.id), p.terms, p.combinator, p.invert);
    },
  );
  read('ListSwarmTasks', (p: { swarm: string; service?: string }, ctx) =>
    onManager(swarmFor(p, ctx.user), 'swarm.tasks', { service: p.service }),
  );
  read('InspectSwarmTask', (p: { swarm: string; task: string }, ctx) =>
    inspected(swarmFor(p, ctx.user, 'View', 'Inspect'), 'swarm.task.inspect', { id: need(p.task, 'task') }),
  );
  read('ListSwarmStacks', (p: { swarm: string }, ctx) => onManager(swarmFor(p, ctx.user), 'swarm.stacks', {}));
  read('InspectSwarmStack', (p: { swarm: string; stack: string }, ctx) =>
    inspected(swarmFor(p, ctx.user, 'View', 'Inspect'), 'swarm.stack.inspect', { name: need(p.stack, 'stack') }),
  );
  read('ListSwarmConfigs', (p: { swarm: string }, ctx) => onManager(swarmFor(p, ctx.user), 'swarm.configs', {}));
  read('InspectSwarmConfig', (p: { swarm: string; config: string }, ctx) =>
    inspected(swarmFor(p, ctx.user, 'View', 'Inspect'), 'swarm.config.inspect', { id: need(p.config, 'config') }, configHidden),
  );
  read('ListSwarmSecrets', (p: { swarm: string }, ctx) => onManager(swarmFor(p, ctx.user), 'swarm.secrets', {}));
  read('InspectSwarmSecret', (p: { swarm: string; secret: string }, ctx) =>
    inspected(swarmFor(p, ctx.user, 'View', 'Inspect'), 'swarm.secret.inspect', { id: need(p.secret, 'secret') }),
  );
  read('ListSwarmNetworks', (p: { swarm: string }, ctx) => onManager(swarmFor(p, ctx.user), 'swarm.networks', {}));
  // Vigil: the command a new node runs to join. Workers need Operate on the swarm; managers need Manage.
  read('GetSwarmJoinCommand', async (p: { swarm: string; role?: 'worker' | 'manager' }, ctx) => {
    const role = p.role === 'manager' ? 'manager' : 'worker';
    const sw = swarmFor(p, ctx.user, role === 'manager' ? 'Manage' : 'Operate');
    const t = await onManager(sw, 'swarm.join_tokens', {});
    const token = role === 'manager' ? t.manager : t.worker;
    // the token is a credential (whoever holds it adds a node to the swarm): reading it is said in the
    // audit log, as reading any other secret is. Which token, never the token
    audit({
      action: 'secret.revealed',
      actor: ctx.user,
      target: { type: 'Swarm', id: sw.id, name: sw.name },
      details: { kind: 'swarm_join_token', scope: role },
    });
    return { role, addr: t.addr, token, command: `docker swarm join --token ${token} ${t.addr}` };
  });

  // ---------------------------------------------------------------- executions on a swarm
  const swarmOf = (p: { swarm?: string }) => getResource('Swarm', String(p.swarm ?? ''));

  execute('RemoveSwarmNodes', async (p: { swarm: string; nodes: string[]; force?: boolean }, ctx) => {
    await onSwarm(ctx, swarmOf(p), 'swarm.node.remove', { ids: list(p.nodes, 'node'), force: !!p.force });
  });
  execute(
    'UpdateSwarmNode',
    async (
      p: {
        swarm: string;
        node: string;
        availability?: 'active' | 'pause' | 'drain';
        role?: 'manager' | 'worker';
        label_add?: string[];
        label_rm?: string[];
      },
      ctx,
    ) => {
      const sw = swarmOf(p);
      const node = need(p.node, 'node');
      const lower = (x?: string) => (x ? x.toLowerCase() : undefined);
      let labels: Record<string, string> | undefined;
      if (p.label_add?.length || p.label_rm?.length) {
        const cur = (await onManager(sw, 'swarm.node.inspect', { id: node })).Spec?.Labels ?? {};
        labels = { ...cur, ...labelMap(p.label_add) };
        for (const k of p.label_rm ?? []) delete labels[String(k).split('=')[0]!.trim()];
      }
      const availability = lower(p.availability) as 'active' | 'pause' | 'drain' | undefined;
      const role = lower(p.role) as 'manager' | 'worker' | undefined;
      if (!availability && !role && !labels) throw new HttpError(400, { code: 'err.swarm.nothingToChangeGiveAvailabilityRole' });
      await onSwarm(ctx, sw, 'swarm.node.update', { id: node, availability, role, labels });
    },
  );
  execute('RemoveSwarmStacks', async (p: { swarm: string; stacks: string[]; detach?: boolean }, ctx) => {
    await onSwarm(ctx, swarmOf(p), 'swarm.stack.remove', { names: list(p.stacks, 'stack') });
  });
  execute('RemoveSwarmServices', async (p: { swarm: string; services: string[] }, ctx) => {
    await onSwarm(ctx, swarmOf(p), 'swarm.service.remove', { ids: list(p.services, 'service') });
  });
  execute(
    'CreateSwarmConfig',
    async (p: { swarm: string; name: string; data: string; labels?: string[]; template_driver?: string }, ctx) => {
      const name = need(p.name, 'config');
      await onSwarm(
        ctx,
        swarmOf(p),
        'swarm.config.create',
        { name, data: String(p.data ?? ''), labels: labelMap(p.labels), template_driver: p.template_driver || undefined },
        { data: String(p.data ?? ''), stdout: `Created config ${name}` },
      );
    },
  );
  execute('RotateSwarmConfig', async (p: { swarm: string; config: string; data: string }, ctx) => {
    await rotate(ctx, swarmOf(p), 'config', need(p.config, 'config'), String(p.data ?? ''));
  });
  execute('RemoveSwarmConfigs', async (p: { swarm: string; configs: string[] }, ctx) => {
    await onSwarm(ctx, swarmOf(p), 'swarm.config.remove', { ids: list(p.configs, 'config') });
  });
  execute(
    'CreateSwarmSecret',
    async (p: { swarm: string; name: string; data: string; driver?: string; labels?: string[]; template_driver?: string }, ctx) => {
      const name = need(p.name, 'secret');
      if (p.driver)
        ctx.update.push({
          stage: 'Driver',
          command: '',
          stdout: `Secret drivers are not supported yet; ${name} is stored by the swarm itself`,
          stderr: '',
          success: true,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
      await onSwarm(
        ctx,
        swarmOf(p),
        'swarm.secret.create',
        { name, data: String(p.data ?? ''), labels: labelMap(p.labels), template_driver: p.template_driver || undefined },
        { data: String(p.data ?? ''), stdout: `Created secret ${name}` },
      );
    },
  );
  execute('RotateSwarmSecret', async (p: { swarm: string; secret: string; data: string }, ctx) => {
    await rotate(ctx, swarmOf(p), 'secret', need(p.secret, 'secret'), String(p.data ?? ''));
  });
  execute('RemoveSwarmSecrets', async (p: { swarm: string; secrets: string[] }, ctx) => {
    await onSwarm(ctx, swarmOf(p), 'swarm.secret.remove', { ids: list(p.secrets, 'secret') });
  });

  // ---------------------------------------------------------------- Vigil: a server starts or leaves a swarm
  const serverTarget = (p: { server?: string }) => ({ type: 'Server' as const, id: getResource('Server', String(p.server ?? '')).id });
  const swarmsWith = (serverId: string) => allResources('Swarm').filter((sw) => sw.config.server_ids.includes(serverId));
  execute(
    'InitSwarm',
    async (p: { server: string; advertise_addr?: string }, ctx) => {
      const s = getResource('Server', p.server);
      require_(ctx.user, { type: 'Server', id: s.id }, 'Manage');
      const info = await agent(s.id).call('fleet.swarm.info', {});
      if (info.state === 'active') {
        ctx.update.push({
          stage: 'Initialize swarm',
          command: 'docker swarm init',
          stdout: `${s.name} is already ${info.manager ? 'a manager' : 'a worker'} in a swarm`,
          stderr: '',
          success: true,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
      } else {
        ctx.update.push(await agent(s.id).call('swarm.init', { advertise_addr: p.advertise_addr || undefined }, { timeout: 120_000 }));
      }
      for (const sw of swarmsWith(s.id)) void refreshSwarm(sw.id);
    },
    { target: serverTarget },
  );
  execute(
    'LeaveSwarm',
    async (p: { server: string; force?: boolean }, ctx) => {
      const s = getResource('Server', p.server);
      require_(ctx.user, { type: 'Server', id: s.id }, 'Manage');
      ctx.update.push(await agent(s.id).call('fleet.swarm.leave', { force: !!p.force }, { timeout: 120_000 }));
      for (const sw of swarmsWith(s.id)) void refreshSwarm(sw.id);
    },
    { target: serverTarget },
  );
  read('GetServerSwarmInfo', async (p: { server: string }, ctx) => {
    const s = getResource('Server', String(p.server ?? ''));
    require_(ctx.user, { type: 'Server', id: s.id }, 'View');
    if (!isConnected(s.id)) throw new HttpError(503, { code: 'err.upgrades.nameIsNotConnected', params: { name: s.name } });
    return agent(s.id).call('fleet.swarm.info', {});
  });
}
