/**
 * The monitor: every few seconds, each connected server's stats and containers. Kept in memory for states and
 * lists (apps read their containers from here), stats written to history every 15 s and
 * pruned by age. Other modules hook in (alerts, auto update) with onPoll.
 */
import type { ContainerListItem, DockerEvent, Resource, SeverityLevel, AppInfo, SystemStats } from '@vigil/shared';
import { coalesce } from '@vigil/shared';
import type { ServerHistoryPoint } from './openapi-results.ts';
import { busyFor } from './api.ts';
import { bus } from './bus.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { core } from './core.ts';
import { agent, dockerOff, isConnected, isDockerOff, noteDocker } from './agents.ts';
import { allResources, findResource, resourcesWhere } from './resources.ts';
import { log } from './log.ts';

export interface ServerSnapshot {
  stats?: SystemStats;
  containers: ContainerListItem[];
  containers_at: number;
  stats_at: number;
  error?: string;
}

const snapshots = new Map<string, ServerSnapshot>();
const lastStored = new Map<string, number>();
const containerHash = new Map<string, string>();
type PollHook = (server: Resource<'Server'>, snap: ServerSnapshot) => void | Promise<void>;
const hooks: PollHook[] = [];
const containerHooks: ((server_id: string, before: ContainerListItem[], after: ContainerListItem[]) => void)[] = [];

export const onPoll = (h: PollHook) => hooks.push(h);
const tickHooks: (() => void | Promise<void>)[] = [];
/** called once per monitor tick, after every server was polled (connected or not): swarm health alerts */
export const onTick = (h: () => void | Promise<void>) => tickHooks.push(h);
/** called when a server's container list changes (state changes, new or gone containers) */
export const onContainersChanged = (h: (server_id: string, before: ContainerListItem[], after: ContainerListItem[]) => void) =>
  containerHooks.push(h);

export const snapshot = (server_id: string) => snapshots.get(server_id);
export const containersOn = (server_id: string) => snapshots.get(server_id)?.containers ?? [];

function level(v: number, warn: number, crit: number): SeverityLevel {
  return v >= crit ? 'Critical' : v >= warn ? 'Warning' : 'Ok';
}

export function serverLevels(s: Resource<'Server'>, st?: SystemStats) {
  if (!st) return undefined;
  const mem = st.mem_total_gb ? (st.mem_used_gb / st.mem_total_gb) * 100 : 0;
  const disk = Math.max(0, ...st.disks.map((d) => (d.total_gb ? (d.used_gb / d.total_gb) * 100 : 0)));
  return {
    cpu: level(st.cpu_perc, s.config.cpu_warn_at, s.config.cpu_critical_at),
    mem: level(mem, s.config.memory_warn_at, s.config.memory_critical_at),
    disk: level(disk, s.config.disk_warn_at, s.config.disk_critical_at),
    mem_perc: mem,
    disk_perc: disk,
  };
}

/** Refresh one server's containers now (after an execution changed them). */
export async function refreshContainers(server_id: string) {
  if (!isConnected(server_id) || dockerOff(server_id)) return;
  try {
    const list = await agent(server_id).call('docker.containers', { all: true }, { timeout: 20_000 });
    setContainers(server_id, list);
  } catch {
    // best effort: the next tick (every few seconds) reads them again, and says when it cannot (pollServer)
  }
}

function setContainers(server_id: string, list: ContainerListItem[]) {
  const server = findResource('Server', server_id);
  const named = list.map((c) => ({ ...c, server_id, server_name: server?.name }));
  const snap = snapshots.get(server_id) ?? { containers: [], containers_at: 0, stats_at: 0 };
  const before = snap.containers;
  snap.containers = named;
  snap.containers_at = Date.now();
  snapshots.set(server_id, snap);
  const hash = named.map((c) => `${c.id}:${c.state}:${c.health}:${c.image_id}`).join('|');
  if (containerHash.get(server_id) !== hash) {
    containerHash.set(server_id, hash);
    bus.emit({ type: 'containers', server_id });
    for (const h of containerHooks) {
      try {
        h(server_id, before, named);
      } catch (e) {
        log.error('container hook failed', e);
      }
    }
  }
}

// ------------------------------------------------------------------ image events → update checks
/**
 * Event-driven checks: Core follows each connected agent's Docker events, and when an image is pulled or
 * tagged on a server, the apps there that run it (and poll for updates or update themselves)
 * are checked at once, so their badge appears without waiting for the poll. Checks are debounced per resource
 * (a compose pull is many events) and wait while the resource is busy (its own deploy pulls too).
 */
const eventStreams = new Map<string, { token: object; stop: () => void }>();
const pendingChecks = new Map<string, { type: 'App'; id: string; due: number; since: number }>();
const CHECK_DEBOUNCE_MS = 2_500;
let checkTimer: ReturnType<typeof setInterval> | null = null;
let checking = false;

/** An image reference as the registry knows it: docker.io/library/busybox:latest for busybox. Digests stay. */
export function normalizeImage(ref: string): string {
  let r = ref.trim();
  if (!r) return '';
  let digest = '';
  const at = r.indexOf('@');
  if (at >= 0) {
    digest = r.slice(at);
    r = r.slice(0, at);
  }
  const parts = r.split('/');
  const first = parts[0];
  if (parts.length === 1 || !(first.includes('.') || first.includes(':') || first === 'localhost')) parts.unshift('docker.io');
  if (parts[0] === 'index.docker.io') parts[0] = 'docker.io';
  if (parts[0] === 'docker.io' && parts.length === 2) parts.splice(1, 0, 'library');
  const last = parts[parts.length - 1];
  if (!digest && !last.includes(':')) parts[parts.length - 1] = `${last}:latest`;
  return parts.join('/').toLowerCase() + digest;
}

/** The reference an image event is about: a pull names it as the actor, a tag in its attributes. */
function imageOfEvent(e: Pick<DockerEvent, 'type' | 'action' | 'actor_id' | 'attributes'>): string | undefined {
  if (e.type !== 'image' || (e.action !== 'pull' && e.action !== 'tag')) return undefined;
  const ref = e.action === 'pull' ? e.actor_id : e.attributes?.name;
  if (!ref || ref.startsWith('sha256:')) return undefined;
  return normalizeImage(ref);
}

const sameServer = (ref: string, server_id: string) => !!ref && findResource('Server', ref)?.id === server_id;

/** The apps on a server that run an image and want update checks. */
function usersOfImage(server_id: string, image: string): { type: 'App'; id: string }[] {
  const out: { type: 'App'; id: string }[] = [];
  // perf: only the apps that want checks are looked at further (read, not copied: resourcesWhere)
  for (const s of resourcesWhere('App', (x) => !!(x.config.check_updates || x.config.auto_update))) {
    // a swarm app that names no server runs on its swarm's servers
    const here = s.config.server_id
      ? sameServer(s.config.server_id, server_id)
      : !!s.config.swarm_id && (findResource('Swarm', s.config.swarm_id)?.config.server_ids ?? []).some((r) => sameServer(r, server_id));
    if (!here) continue;
    const services = (s.info as AppInfo).deployed_services ?? [];
    if (services.some((x) => x.image && !s.config.untracked_services.includes(x.service_name) && normalizeImage(x.image) === image))
      out.push({ type: 'App', id: s.id });
  }
  return out;
}

function queueCheck(t: { type: 'App'; id: string }) {
  const k = `${t.type}:${t.id}`;
  const now = Date.now();
  pendingChecks.set(k, { ...t, due: now + CHECK_DEBOUNCE_MS, since: pendingChecks.get(k)?.since ?? now });
  checkTimer ??= setInterval(() => void runDueChecks(), 500);
  checkTimer.unref?.();
}

async function runDueChecks() {
  if (checking) return;
  checking = true;
  try {
    const now = Date.now();
    for (const [k, c] of [...pendingChecks]) {
      if (c.due > now) continue;
      // its own deploy or pull is under way: check once it is done (gives up after 15 minutes)
      if (Object.keys(busyFor(c)).length && now - c.since < 15 * 60_000) {
        c.due = now + 1_000;
        continue;
      }
      pendingChecks.delete(k);
      try {
        const { checkAppForUpdate } = await import('./modules/apps.ts');
        const s = findResource('App', c.id);
        if (s) await checkAppForUpdate(s);
      } catch (e) {
        log.error(`update check after an image event failed (${k})`, e);
      }
    }
    if (!pendingChecks.size && checkTimer) {
      clearInterval(checkTimer);
      checkTimer = null;
    }
  } finally {
    checking = false;
  }
}

/**
 * The apps an image event concerns are looked up once per server and image a second,
 * not once per event (a chatty or hostile agent would cost two table reads each, on the event loop).
 */
const lookups = new Map<string, (image: string) => void>();
function lookUpImage(server_id: string, image: string) {
  let f = lookups.get(server_id);
  // per server: a flood of distinct images from one agent never crowds out another server's events
  if (!f) lookups.set(server_id, (f = coalesce<string>(1_000, (img) => void usersOfImage(server_id, img).forEach(queueCheck), 200)));
  f(image);
}

/** Called for every Docker event a server's agent streams. */
function onDockerEvent(server_id: string, e: DockerEvent) {
  const image = imageOfEvent(e);
  if (!image) return;
  lookUpImage(server_id, image);
}

/** Follow a connected server's Docker events (one stream per server; started again on the next poll if it ends). */
function followEvents(server_id: string) {
  if (eventStreams.has(server_id)) return;
  const ac = new AbortController();
  const token = {};
  eventStreams.set(server_id, { token, stop: () => ac.abort() });
  const done = () => {
    if (eventStreams.get(server_id)?.token === token) eventStreams.delete(server_id);
  };
  try {
    agent(server_id)
      .call('docker.events', {}, { timeout: 0, signal: ac.signal, onEvent: (e: DockerEvent) => onDockerEvent(server_id, e) })
      // the event stream ended: the next tick follows it again
      .catch(() => {})
      .finally(done);
  } catch {
    done();
  }
}

function stopEvents(server_id: string) {
  eventStreams.get(server_id)?.stop();
  eventStreams.delete(server_id);
}

async function pollServer(s: Resource<'Server'>) {
  if (!s.config.enabled || !isConnected(s.id)) {
    snapshots.delete(s.id);
    stopEvents(s.id);
    return;
  }
  // an agent with Docker off (VIGIL_DOCKER=off) has no containers and no events: only its stats are read
  const noDocker = dockerOff(s.id);
  if (noDocker) stopEvents(s.id);
  else followEvents(s.id);
  const peer = agent(s.id);
  const snap = snapshots.get(s.id) ?? { containers: [], containers_at: 0, stats_at: 0 };
  snapshots.set(s.id, snap);
  const beforePoll = snap.containers;
  try {
    const [stats, list] = await Promise.all([
      s.config.collect_stats ? peer.call('system.stats', {}, { timeout: 15_000 }) : Promise.resolve(undefined),
      noDocker
        ? Promise.resolve([] as ContainerListItem[])
        : peer.call('docker.containers', { all: true }, { timeout: 15_000 }).catch((e: unknown) => {
            // it says so before Core asked system.info: no containers, and no error
            if (!isDockerOff(e)) throw e;
            noteDocker(s.id, false);
            stopEvents(s.id);
            return [] as ContainerListItem[];
          }),
    ]);
    if (snap.error) log.info(`${s.name}'s stats and containers are read again`);
    snap.error = undefined;
    if (!s.config.collect_stats) snap.stats = undefined;
    if (stats) {
      // the time it was read here: a server whose clock is wrong would have its history where nobody looks for it
      stats.ts = Date.now();
      snap.stats = stats;
      snap.stats_at = Date.now();
      bus.emit({ type: 'server_stats', server_id: s.id, stats });
      // (a clock set back leaves no gap as long as the step)
      if (Math.abs(Date.now() - (lastStored.get(s.id) ?? 0)) >= 15_000) {
        lastStored.set(s.id, Date.now());
        core.db.run('INSERT INTO stats (server_id, ts, data) VALUES (?, ?, ?)', s.id, stats.ts, JSON.stringify(compact(stats)));
      }
    }
    // Stats can arrive after a deploy or destroy refreshed the container list. Keep that newer snapshot.
    if (snap.containers === beforePoll) setContainers(s.id, list);
  } catch (e) {
    // said once when it starts failing (Diagnostics shows it while it lasts), and once when it is read again
    if (!snap.error) log.warn(`Could not read ${s.name}'s stats and containers`, e);
    snap.error = (e as Error).message;
  }
  for (const h of hooks) {
    try {
      await h(s, snap);
    } catch (e) {
      log.error('monitor hook failed', e);
    }
  }
}

/** what history keeps of a sample (the per-core array and per-interface detail are dropped) */
function compact(s: SystemStats): ServerHistoryPoint {
  return {
    ts: s.ts,
    cpu_perc: s.cpu_perc,
    load_average: s.load_average,
    mem_used_gb: s.mem_used_gb,
    mem_total_gb: s.mem_total_gb,
    mem_buff_cache_gb: s.mem_buff_cache_gb,
    disks: s.disks.map((d) => ({ mount: d.mount, used_gb: d.used_gb, total_gb: d.total_gb })),
    disk_read_bps: s.disk_read_bps,
    disk_write_bps: s.disk_write_bps,
    network_ingress_bps: s.network_ingress_bps,
    network_egress_bps: s.network_egress_bps,
  };
}

export function historicalStats(server_id: string, since: number, maxPoints = 600): ServerHistoryPoint[] {
  const limit = Number.isSafeInteger(maxPoints) && maxPoints > 0 ? maxPoints : 600;
  const range = 'FROM stats WHERE server_id = ? AND ts >= ?';
  if (limit === 1) {
    const row = core.db.get<{ data: string }>(`SELECT data ${range} ORDER BY ts DESC LIMIT 1`, server_id, since);
    return row ? [JSON.parse(row.data)] : [];
  }
  // Inspect at most limit + 1 entries of stats_server before deciding whether to sample.
  if (!core.db.get(`SELECT 1 ${range} LIMIT 1 OFFSET ?`, server_id, since, limit)) {
    return core.db.all<{ data: string }>(`SELECT data ${range} ORDER BY ts`, server_id, since).map((r) => JSON.parse(r.data));
  }

  // Seek to evenly spaced times including both endpoints. IN collapses duplicate hits across a gap in monitoring.
  const first = core.db.get<{ ts: number }>(`SELECT ts ${range} ORDER BY ts LIMIT 1`, server_id, since)!.ts;
  const last = core.db.get<{ ts: number }>('SELECT ts FROM stats WHERE server_id = ? ORDER BY ts DESC LIMIT 1', server_id)!.ts;
  const rows = core.db.all<{ data: string }>(
    `WITH RECURSIVE ticks(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM ticks WHERE i + 1 < ?)
     SELECT data FROM stats WHERE rowid IN (
       SELECT (SELECT rowid FROM stats WHERE server_id = ? AND ts >= ? + i * ? / ? ORDER BY ts LIMIT 1)
       FROM ticks
     ) ORDER BY ts`,
    limit,
    server_id,
    first,
    last - first,
    limit - 1,
  );
  return rows.map((r) => JSON.parse(r.data));
}

let running = false;
export function startMonitor() {
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await Promise.all(allResources('Server').map((s) => pollServer(s)));
      for (const h of tickHooks) {
        try {
          await h();
        } catch (e) {
          log.error('monitor tick hook failed', e);
        }
      }
    } finally {
      running = false;
    }
  };
  void tick();
  setInterval(tick, Math.max(1, core.config.monitoring_interval_s) * 1000);
  // prune old stats and runs hourly
  setInterval(() => void prune(), 3_600_000).unref();
}

/**
 * Deletes what is past its time, a few rows and a pause at a time: the first time after a retention was set that may be
 * years of runs, and each deleted byte is zeroed (secure_delete). Core answers in between.
 */
async function deleteOld(from: string, before: number) {
  for (let batch = 50; ;) {
    const t = performance.now();
    const { changes } = core.db.run(
      `DELETE FROM ${from.split(' ')[0]} WHERE rowid IN (SELECT rowid FROM ${from} < ? LIMIT ?)`,
      before,
      batch,
    );
    if (Number(changes) < batch) return;
    const ms = performance.now() - t;
    batch = ms > 30 ? Math.max(1, batch >> 1) : ms < 10 ? Math.min(1000, batch * 2) : batch;
    await sleep(Math.max(10, ms));
  }
}
let pruning = false;
export async function prune() {
  if (pruning) return;
  pruning = true;
  const daysAgo = (n: number) => Date.now() - n * 86_400_000;
  try {
    await deleteOld('stats WHERE ts', daysAgo(core.config.keep_stats_for_days));
    if (core.config.keep_runs_for_days > 0)
      await deleteOld("runs WHERE status = 'Complete' AND start_ts", daysAgo(core.config.keep_runs_for_days));
  } catch (e) {
    // tried again in an hour; a database that cannot be written (a full disk) does not end Core here
    log.error('Old stats and runs were not removed', e);
  } finally {
    pruning = false;
  }
}
