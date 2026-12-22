/**
 * Docker beyond the basics, across the fleet:
 *
 *   ListDockerEvents       recent events (a bounded read between since and until), one server or every one
 *   ListNetworkTopology    each network on a server with the containers on it, their addresses and owners (a swarm
 *                          task's is its app or swarm), and Docker's own endpoints apart
 *   ListPorts              every published port on every server: host port, container, protocol, owner, and
 *                          which ones collide; swarm services' routing-mesh ports too
 *   ListContainerStats     live CPU, memory, network and disk rates of a server's running containers
 *   ListAllContainerStats  the same across servers (cached a moment, for live tables)
 *   GetVolumeUsage         which containers mount a volume, where, and how big it is
 *
 * BrowseVolume, ReadVolumeFile, InspectNetwork and CountContainers live in servers.ts.
 */
import type {
  ContainerListItem,
  ContainerStats,
  FleetContainer,
  FleetContainerStats,
  Resource,
  ResourceType,
  User,
  VolumeListItem,
} from '@vigil/shared';
import { read } from '../api.ts';
import { agent, connectionSummary, dockerOff, isConnected } from '../agents.ts';
import { containersOn } from '../monitor.ts';
import { can, require_ } from '../permissions.ts';
import { allResources, findResource } from '../resources.ts';
import { HttpError } from '../users.ts';
import { owner, ownerOn, swarmTaskOf } from './servers.ts';
import { cachedSwarmStatus } from './swarm.ts';

/** a key in a network's Containers that is a container (Docker's own endpoints are keyed by name: "ingress-sbox", "lb-net") */
const CONTAINER_ID = /^[0-9a-f]{12,64}$/i;

function serverFor(p: Record<string, unknown>, user: User, specific?: 'Inspect' | 'Logs'): Resource<'Server'> {
  const ref = String(p.server ?? '');
  const s = findResource('Server', ref);
  if (!s) throw new HttpError(404, { code: 'err.upgrades.noServerNamedRef', params: { ref: ref || '(none given)' } });
  require_(user, { type: 'Server', id: s.id }, 'View', specific);
  return s;
}

/** The resource something belongs to, for someone who may see that resource. */
const ownerFor = <T extends { type: string; id: string }>(user: User, o: T | undefined): T | undefined =>
  o && can(user, { type: o.type as ResourceType, id: o.id }, 'View') ? o : undefined;

/** Connected servers the person may read, optionally only those named. */
function readableServers(user: User, only?: string[]): Resource<'Server'>[] {
  return allResources('Server').filter((s) => {
    if (only?.length && !only.includes(s.id) && !only.includes(s.name)) return false;
    // an agent with Docker off has no containers, events or stats to read
    return isConnected(s.id) && !dockerOff(s.id) && can(user, { type: 'Server', id: s.id }, 'View');
  });
}

// ---------------------------------------------------------------- ports
export interface PortRow {
  /** server id, or swarm id for a routing-mesh port */
  server_id?: string;
  server_name?: string;
  swarm_id?: string;
  swarm_name?: string;
  host_ips: string[];
  host_port: number;
  container_port: number;
  protocol: string;
  container?: string;
  container_state?: string;
  service?: string;
  image?: string;
  owner?: { type: string; id: string; name: string };
  /** other holders of the same host port and protocol on the same host */
  conflicts_with: string[];
}

const WILD = new Set(['', '0.0.0.0', '::']);
const overlap = (a: string[], b: string[]) => a.some((x) => WILD.has(x)) || b.some((x) => WILD.has(x)) || a.some((x) => b.includes(x));

/**
 * Published ports on one server's containers, with the ones that collide marked.
 * @public fleet.test.ts calls it from code it runs in a child process
 */
export function portsOf(server: Resource<'Server'>, containers: ContainerListItem[]): PortRow[] {
  const rows: PortRow[] = [];
  for (const c of containers) {
    const by = new Map<string, PortRow>();
    for (const p of c.ports) {
      if (!p.public_port) continue;
      // the same host port on two addresses can reach two of its ports: a row each
      const k = `${p.public_port}/${p.type}/${p.private_port}`;
      const cur = by.get(k);
      if (cur) {
        if (!cur.host_ips.includes(p.ip ?? '')) cur.host_ips.push(p.ip ?? '');
        continue;
      }
      by.set(k, {
        server_id: server.id,
        server_name: server.name,
        host_ips: [p.ip ?? ''],
        host_port: p.public_port,
        container_port: p.private_port,
        protocol: p.type,
        container: c.name,
        container_state: c.state,
        service: c.service,
        image: c.image,
        owner: ownerOn(c, server.id),
        conflicts_with: [],
      });
    }
    rows.push(...by.values());
  }
  for (const a of rows) {
    a.conflicts_with = rows
      .filter(
        (b) =>
          b !== a &&
          b.host_port === a.host_port &&
          b.protocol === a.protocol &&
          b.container !== a.container &&
          overlap(a.host_ips, b.host_ips),
      )
      .map((b) => b.container!);
  }
  return rows;
}

// ---------------------------------------------------------------- stats cache
const statsCache = new Map<string, { at: number; p: Promise<ContainerStats[]> }>();
/**
 * The readings of a server's containers Core took in the last minutes (whenever a page asked for them), CPU and
 * memory by container name: the list pages draw an app's last minutes from them at once.
 */
export interface KeptSample {
  ts: number;
  /** container name → [cpu %, memory MB] */
  by: Record<string, [number, number]>;
}
const statsKept = new Map<string, KeptSample[]>();
const KEEP_MS = 10 * 60_000;
const KEEP_MAX = 150;
function keepSample(server_id: string, xs: ContainerStats[]) {
  const ts = Date.now();
  const kept = (statsKept.get(server_id) ?? []).filter((s) => ts - s.ts < KEEP_MS);
  kept.push({ ts, by: Object.fromEntries(xs.map((x) => [x.name, [x.cpu_perc, x.mem_used_mb] as [number, number]])) });
  statsKept.set(server_id, kept.slice(-KEEP_MAX));
}
/** The samples kept for a server, oldest first (none older than ten minutes). */
export const keptStats = (server_id: string): KeptSample[] => (statsKept.get(server_id) ?? []).filter((s) => Date.now() - s.ts < KEEP_MS);

export function statsOf(server_id: string, maxAge = 2500): Promise<ContainerStats[]> {
  const c = statsCache.get(server_id);
  if (c && Date.now() - c.at < maxAge) return c.p;
  const p = agent(server_id)
    .call('docker.container.stats', {}, { timeout: 20_000 })
    .then((xs) => (keepSample(server_id, xs), xs))
    .catch((e) => {
      statsCache.delete(server_id);
      throw e;
    });
  statsCache.set(server_id, { at: Date.now(), p });
  return p;
}

export function registerDockerExtra() {
  read(
    'ListDockerEvents',
    async (p: { server?: string; servers?: string[]; since?: number; until?: number; limit?: number; types?: string[] }, ctx) => {
      const servers = p.server ? [serverFor(p, ctx.user)] : readableServers(ctx.user, p.servers);
      const since = p.since ?? Date.now() - 3_600_000;
      const until = p.until ?? Date.now();
      if (until < since) throw new HttpError(400, { code: 'err.dockerExtra.untilComesBeforeSince' });
      const limit = Math.min(Math.max(Number(p.limit ?? 300), 1), 5000);
      const lists = await Promise.all(
        servers.map(async (s) => {
          if (!isConnected(s.id)) return [];
          const evs = await agent(s.id)
            .call('fleet.events', { since, until, limit, types: p.types }, { timeout: 30_000 })
            // a server that cannot be asked adds no events (its connection says why)
            .catch(() => []);
          return evs.map((e) => ({ ...e, server_id: s.id, server_name: s.name }));
        }),
      );
      return lists
        .flat()
        .sort((a, b) => b.ts - a.ts)
        .slice(0, limit);
    },
  );

  // every container across the fleet (or on the servers named) with its server and owner, labels left out (the
  // containers tables). `vigil`: the container the server's agent runs in (its `self`, agent/internal/self) is Vigil
  // itself: Core, when the agent is the one embedded in Core (a local connection), else that server's agent.
  // `swarm_task`: a swarm service's task (its owner is the service's app or swarm)
  read('ListAllContainers', (p: { servers?: string[] }, ctx) => {
    const out: FleetContainer[] = [];
    for (const s of allResources('Server')) {
      if (p.servers?.length && !p.servers.includes(s.id) && !p.servers.includes(s.name)) continue;
      if (!can(ctx.user, { type: 'Server', id: s.id }, 'View')) continue;
      const local = connectionSummary(s.id).kind === 'local';
      for (const c of containersOn(s.id)) {
        const { labels, ...rest } = c;
        // a swarm task's container belongs to its service: its app, else the swarm ("swarm · service")
        const task = swarmTaskOf(c, s.id);
        const t = task?.owner;
        const own = owner(c, s.id) ?? (t?.type === 'Swarm' ? { ...t, name: `${t.name} · ${task!.swarm_service}` } : t);
        out.push({
          ...rest,
          image: rest.image.split('@')[0]!,
          service: rest.service ?? task?.swarm_service,
          server_id: s.id,
          server_name: s.name,
          owner: own && can(ctx.user, { type: own.type, id: own.id }, 'View') ? own : undefined,
          ...(c.self ? { vigil: local ? 'core' : 'agent' } : {}),
          ...(task ? { swarm_task: true } : {}),
        });
      }
    }
    return out;
  });

  read('ListNetworkTopology', async (p: { server: string }, ctx) => {
    const s = serverFor(p, ctx.user, 'Inspect');
    if (dockerOff(s.id)) return [];
    const nets = await agent(s.id).call('fleet.network.topology', {}, { timeout: 30_000 });
    const cs = containersOn(s.id);
    const readable = (o: ReturnType<typeof ownerOn>) => (o && can(ctx.user, { type: o.type, id: o.id }, 'View') ? o : undefined);
    return nets.map((n) => {
      // Docker's own plumbing on a network (the ingress and overlay load balancers "lb-*" / "*-endpoint", the gateway
      // bridge's "gateway_*", sandboxes "*-sbox") is keyed by a name, never a container id: listed apart, not as a container
      const plumbing = n.containers.filter((c) => !CONTAINER_ID.test(c.id));
      return {
        ...n,
        containers: n.containers
          .filter((c) => CONTAINER_ID.test(c.id))
          .map((c) => {
            const item = cs.find((x) => x.id === c.id || x.name === c.name);
            const task = item ? swarmTaskOf(item, s.id) : undefined;
            return {
              ...c,
              state: item?.state,
              service: item?.service ?? task?.service,
              swarm_service: task?.swarm_service,
              owner: readable(item ? ownerOn(item, s.id) : undefined),
            };
          }),
        endpoints: plumbing.map((c) => ({
          ...c,
          kind: c.name.startsWith('gateway_')
            ? 'gateway'
            : c.id.startsWith('lb-') || c.name.endsWith('-endpoint')
              ? 'load-balancer'
              : 'sandbox',
        })),
      };
    });
  });

  read('ListPorts', (p: { servers?: string[]; conflicts_only?: boolean }, ctx) => {
    const rows: PortRow[] = [];
    // the servers asked for, by id or name (none named: every one)
    const only = p.servers?.length
      ? new Set(p.servers.map((r) => findResource('Server', r)?.id).filter((x): x is string => !!x))
      : undefined;
    for (const s of allResources('Server')) {
      if (only && !only.has(s.id)) continue;
      if (!can(ctx.user, { type: 'Server', id: s.id }, 'View')) continue;
      rows.push(...portsOf(s, containersOn(s.id)).map((r) => ({ ...r, owner: ownerFor(ctx.user, r.owner) })));
    }
    // a swarm publishes its services' ports on every node of the routing mesh: listed when one of its servers is asked for
    for (const sw of allResources('Swarm')) {
      if (!can(ctx.user, { type: 'Swarm', id: sw.id }, 'View')) continue;
      const hosts = new Set(sw.config.server_ids.map((r) => findResource('Server', r)?.id).filter((x): x is string => !!x));
      if (only && ![...hosts].some((h) => only.has(h))) continue;
      const st = cachedSwarmStatus(sw.id);
      for (const pt of st?.ports ?? []) {
        if (!pt.public_port) continue;
        const clash = rows
          .filter((r) => r.server_id && hosts.has(r.server_id) && r.host_port === pt.public_port && r.protocol === pt.type)
          .map((r) => `${r.container} on ${r.server_name}`);
        rows.push({
          swarm_id: sw.id,
          swarm_name: sw.name,
          host_ips: [''],
          host_port: pt.public_port,
          container_port: pt.private_port,
          protocol: pt.type,
          service: pt.service,
          owner: { type: 'Swarm', id: sw.id, name: sw.name },
          conflicts_with: clash,
        });
      }
    }
    rows.sort(
      (a, b) =>
        a.host_port - b.host_port ||
        (a.server_name ?? a.swarm_name ?? '').localeCompare(b.server_name ?? b.swarm_name ?? '') ||
        a.protocol.localeCompare(b.protocol),
    );
    return p.conflicts_only ? rows.filter((r) => r.conflicts_with.length) : rows;
  });

  read('ListContainerStats', async (p: { server: string; containers?: string[] }, ctx) => {
    const s = serverFor(p, ctx.user);
    if (!isConnected(s.id)) throw new HttpError(503, { code: 'err.upgrades.nameIsNotConnected', params: { name: s.name } });
    if (dockerOff(s.id)) return [];
    const all = await statsOf(s.id);
    return p.containers?.length ? all.filter((x) => p.containers!.includes(x.name) || p.containers!.includes(x.id)) : all;
  });
  read('ListAllContainerStats', async (p: { servers?: string[] }, ctx): Promise<FleetContainerStats[]> => {
    const lists = await Promise.all(
      readableServers(ctx.user, p.servers).map(async (s) => {
        const xs = await statsOf(s.id).catch(() => [] as ContainerStats[]);
        return xs.map((x) => ({ ...x, server_id: s.id }));
      }),
    );
    return lists.flat();
  });

  read('GetVolumeUsage', async (p: { server: string; volume: string }, ctx) => {
    const s = serverFor(p, ctx.user);
    if (!p.volume) throw new HttpError(400, { code: 'err.dockerExtra.nameTheVolume' });
    const [users, vols] = await Promise.all([
      agent(s.id).call('fleet.volume.users', { name: p.volume }, { timeout: 20_000 }),
      agent(s.id)
        .call('docker.volumes', { sizes: true }, { timeout: 60_000 })
        .catch(() => null as VolumeListItem[] | null),
    ]);
    const cs = containersOn(s.id);
    const v = vols?.find((x) => x.name === p.volume);
    // a volume the server does not have is not found (when the list could be read at all)
    if (vols && !v)
      throw new HttpError(404, { code: 'err.dockerExtra.noVolumeNamedVolumeOnName', params: { volume: p.volume, name: s.name } });
    return {
      volume: v ?? null,
      containers: users.map((u) => {
        const item = cs.find((x) => x.id === u.id || x.name === u.name);
        return { ...u, owner: ownerFor(ctx.user, item && ownerOn(item, s.id)) };
      }),
    };
  });
}
