/**
 * The resource list pages' batched reads: one of each per page, never one per card.
 *
 *   GetListActivity  one type: each listed resource's last runs (outcome, when, how long), the type's latest runs, and
 *                    its counts (runs since a moment the page names, fine and failed in the last 24 hours by the hour,
 *                    running now, the usual time); alerters add their deliveries of the last 24 hours, by the hour
 *   GetListLoad      apps or servers: each one's CPU and memory now and over its last minutes (from the readings
 *                    Core takes of its server's containers, kept ten minutes), totals over every one, and an app's
 *                    services in their states; servers: each one's CPU and memory over the last ten minutes (the
 *                    stats Core keeps) and the cores, memory and disk in use across them
 *
 * Both answer only about resources the person may Read: an id they may not read is left out, as one that is not there.
 */
import type { ContainerListItem, Resource, ResourceType, AppInfo, User } from '@vigil/shared';
import { EXECUTIONS, RESOURCE_TYPES } from '@vigil/shared';
import { read } from '../api.ts';
import { isConnected } from '../agents.ts';
import { core } from '../core.ts';
import { json } from '../db.ts';
import { readableIds } from '../permissions.ts';
import { allResources } from '../resources.ts';
import { historicalStats, snapshot } from '../monitor.ts';
import { HttpError } from '../users.ts';
import { keptStats, statsOf } from './docker-extra.ts';
import { containersOf, appServerId } from './apps.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** every execution's name: a run is one of these (a saved config makes an update too, and is not a run) */
const RUNS = JSON.stringify(Object.keys(EXECUTIONS));
/** the most ids one read answers for (a page shows 24) */
const MAX_IDS = 200;

interface ListRun {
  id: string;
  operation: string;
  start_ts: number;
  end_ts?: number;
  success: boolean;
  cancelled?: boolean;
  status: string;
  operator_name?: string;
  target_id?: string;
  target_name?: string;
}
interface RunRow {
  id: string;
  operation: string;
  start_ts: number;
  end_ts: number | null;
  success: number;
  cancelled: number | null;
  status: string;
  operator_name: string | null;
  target_id?: string;
  target_name?: string | null;
}
const toRun = (r: RunRow): ListRun => ({
  id: r.id,
  operation: r.operation,
  start_ts: r.start_ts,
  end_ts: r.end_ts ?? undefined,
  success: !!r.success,
  cancelled: r.cancelled ? true : undefined,
  status: r.status,
  operator_name: r.operator_name ?? undefined,
  ...(r.target_id !== undefined ? { target_id: r.target_id, target_name: r.target_name ?? undefined } : {}),
});

/** the ids of a type this person may read, in name order */
function readable(user: User, type: ResourceType) {
  const all = core.db.all<{ id: string }>('SELECT id FROM resources WHERE type = ? ORDER BY name COLLATE NOCASE', type).map((r) => r.id);
  const may = readableIds(user, type);
  const ids = may === 'all' ? all : all.filter((id) => may.has(id));
  const set = new Set(ids);
  return { ids, all: may === 'all', has: (id: string) => set.has(id) };
}

/** the ids asked for that this person may read (none asked: every one, up to MAX_IDS) */
function asked(ids: unknown, r: ReturnType<typeof readable>): string[] {
  if (!Array.isArray(ids)) return r.ids.slice(0, MAX_IDS);
  return [...new Set(ids.filter((x): x is string => typeof x === 'string'))].filter((id) => r.has(id)).slice(0, MAX_IDS);
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : Math.round((s[s.length / 2 - 1]! + s[s.length / 2]!) / 2);
};

function listActivity(user: User, p: { type: ResourceType; ids?: string[]; per?: number; since?: number; recent?: number; now?: number }) {
  if (!RESOURCE_TYPES.includes(p?.type))
    throw new HttpError(400, { code: 'err.lists.nameAResourceTypeResourceTypes', params: { RESOURCE_TYPES: RESOURCE_TYPES.join(', ') } });
  const type = p.type;
  const now = p.now ?? Date.now();
  const r = readable(user, type);
  const per = Math.min(24, Math.max(1, Math.round(Number(p.per) || 12)));
  const from = now - DAY;
  // "today": from the moment the page names (its own midnight), at most two days back
  const since = Number.isFinite(Number(p.since)) && p.since !== undefined ? Math.min(now, Math.max(now - 2 * DAY, Number(p.since))) : from;

  // each listed resource's last runs, newest first (one indexed read each)
  const runs: Record<string, ListRun[]> = {};
  for (const id of asked(p.ids, r)) {
    runs[id] = core.db
      .all<RunRow>(
        "SELECT id, operation, start_ts, end_ts, success, status, json_extract(data, '$.operator_name') AS operator_name, json_extract(data, '$.cancelled') AS cancelled FROM runs WHERE target_type = ? AND target_id = ? AND operation IN (SELECT value FROM json_each(?)) ORDER BY start_ts DESC LIMIT ?",
        type,
        id,
        RUNS,
        per,
      )
      .map(toRun);
  }

  // the type's counts, over what this person may read
  const rows = core.db.all<{
    target_id: string;
    start_ts: number;
    end_ts: number | null;
    success: number;
    status: string;
    cancelled: number | null;
  }>(
    `SELECT target_id, start_ts, end_ts, success, status,
      CASE WHEN success = 0 AND status = 'Complete' THEN json_extract(data, '$.cancelled') END AS cancelled
      FROM runs WHERE target_type = ? AND start_ts >= ? AND operation IN (SELECT value FROM json_each(?))`,
    type,
    Math.min(from, since),
    RUNS,
  );
  const hours = Array.from({ length: 24 }, (_, i) => ({ ts: from + i * HOUR, ok: 0, failed: 0, cancelled: 0 }));
  let today = 0;
  let ok = 0;
  let failed = 0;
  let cancelled = 0;
  let running = 0;
  const took: number[] = [];
  for (const x of rows) {
    // the same runs as the latest below: someone who reads every one of the type sees the runs of those since deleted
    // too (their latest runs list them), anyone else those they may read now
    if (!r.all && !r.has(x.target_id)) continue;
    if (x.start_ts >= since) today++;
    if (x.status !== 'Complete') {
      running++;
      continue;
    }
    if (x.start_ts < from) continue;
    const h = hours[Math.min(23, Math.floor((x.start_ts - from) / HOUR))]!;
    if (x.cancelled) {
      cancelled++;
      h.cancelled++;
      continue;
    }
    if (x.success) (ok++, h.ok++);
    else (failed++, h.failed++);
    if (x.end_ts && x.end_ts >= x.start_ts) took.push(x.end_ts - x.start_ts);
  }

  // the type's latest runs (the panel under the list)
  const n = Math.min(20, Math.max(1, Math.round(Number(p.recent) || 8)));
  const recentSql =
    "SELECT id, operation, start_ts, end_ts, success, status, target_id, json_extract(data, '$.operator_name') AS operator_name, json_extract(data, '$.cancelled') AS cancelled, json_extract(data, '$.target_name') AS target_name FROM runs WHERE target_type = ? AND operation IN (SELECT value FROM json_each(?))";
  const recent = (
    r.all
      ? core.db.all<RunRow>(`${recentSql} ORDER BY start_ts DESC LIMIT ?`, type, RUNS, n)
      : core.db.all<RunRow>(
          `${recentSql} AND target_id IN (SELECT value FROM json_each(?)) ORDER BY start_ts DESC LIMIT ?`,
          type,
          RUNS,
          JSON.stringify(r.ids),
          n,
        )
  ).map(toRun);

  const out = {
    type,
    from,
    to: now,
    since,
    runs,
    recent,
    counts: { resources: r.ids.length, today, ok, failed, cancelled, running, median_ms: median(took), hours },
  };
  return { ...out, ...(type === 'NotificationChannel' ? deliveries(r, asked(p.ids, r), from) : {}) };
}

/** alerters: what each sent in the last 24 hours, by the hour, and the latest sends across them */
function deliveries(r: ReturnType<typeof readable>, ids: string[], from: number) {
  const rows = core.db
    .all<{ id: string; alerter_id: string; ts: number; ok: number; error: string | null; ms: number; data: string }>(
      'SELECT id, alerter_id, ts, ok, error, ms, data FROM alert_deliveries WHERE ts >= ? ORDER BY ts DESC',
      from,
    )
    .filter((d) => r.has(d.alerter_id));
  const want = new Set(ids);
  const by: Record<string, { ok: number; failed: number; hours: { ok: number; failed: number }[] }> = {};
  for (const id of ids) by[id] = { ok: 0, failed: 0, hours: Array.from({ length: 24 }, () => ({ ok: 0, failed: 0 })) };
  let sent = 0;
  let failedSends = 0;
  for (const d of rows) {
    if (d.ok) sent++;
    else failedSends++;
    if (!want.has(d.alerter_id)) continue;
    const a = by[d.alerter_id]!;
    const h = a.hours[Math.min(23, Math.max(0, Math.floor((d.ts - from) / HOUR)))]!;
    if (d.ok) (a.ok++, h.ok++);
    else (a.failed++, h.failed++);
  }
  return {
    deliveries: by,
    recent_deliveries: rows.slice(0, 8).map((d) => {
      const x = json<{ title?: string; target_name?: string; type?: string; level?: string; resolved?: boolean }>(d.data, {});
      return {
        id: d.id,
        alerter_id: d.alerter_id,
        ts: d.ts,
        ok: !!d.ok,
        error: d.error ?? undefined,
        ms: d.ms,
        title: x.title,
        target_name: x.target_name,
        alert_type: x.type,
        level: x.level,
        resolved: x.resolved,
      };
    }),
    delivery_counts: { sent, failed: failedSends },
  };
}

// ---------------------------------------------------------------- live load
type LoadType = 'App';
interface ServiceState {
  name: string;
  state: string;
  containers: number;
  running: number;
}

/** a service's state from its containers: unhealthy over running over the rest; none at all is Down */
function serviceState(cs: ContainerListItem[]): string {
  if (!cs.length) return 'Down';
  if (cs.some((c) => c.state === 'running' && c.health === 'unhealthy')) return 'unhealthy';
  if (cs.some((c) => c.state === 'running')) return 'running';
  if (cs.some((c) => c.state === 'restarting')) return 'restarting';
  if (cs.some((c) => c.state === 'dead')) return 'dead';
  return cs[0]!.state;
}

function servicesOf(s: Resource<'App'>, cs: ContainerListItem[]): ServiceState[] {
  const by = new Map<string, ContainerListItem[]>();
  for (const c of cs) by.set(c.service ?? c.name, [...(by.get(c.service ?? c.name) ?? []), c]);
  // a service it deployed that has no container now is shown too (Down)
  const info = s.info as AppInfo;
  for (const x of info.deployed_services ?? info.latest_services ?? []) if (!by.has(x.service_name)) by.set(x.service_name, []);
  return [...by]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([name, xs]) => ({
      name,
      state: serviceState(xs),
      containers: xs.length,
      running: xs.filter((c) => c.state === 'running').length,
    }));
}

/** servers: the last ten minutes of each one asked ([ts, cpu %, memory %], at most 40 points) and the fleet's figures now */
function serverLoad(user: User, p: { ids?: string[] }) {
  const r = readable(user, 'Server');
  const now = Date.now();
  const items: Record<string, { points: [number, number, number][] }> = {};
  for (const id of asked(p.ids, r)) {
    const rows = historicalStats(id, now - 10 * 60_000, 40);
    items[id] = {
      points: rows.map((x) => [
        x.ts,
        Math.round(x.cpu_perc * 10) / 10,
        x.mem_total_gb ? Math.round((x.mem_used_gb / x.mem_total_gb) * 1000) / 10 : 0,
      ]),
    };
  }
  const total = {
    servers: r.ids.length,
    reachable: 0,
    cores: 0,
    cores_used: 0,
    mem_total_gb: 0,
    mem_used_gb: 0,
    disk_total_gb: 0,
    disk_used_gb: 0,
    containers: 0,
    containers_running: 0,
  };
  for (const id of r.ids) {
    if (!isConnected(id)) continue;
    total.reachable++;
    const snap = snapshot(id);
    const st = snap?.stats;
    if (snap) {
      total.containers += snap.containers.length;
      total.containers_running += snap.containers.filter((c) => c.state === 'running').length;
    }
    if (!st) continue;
    const cores = st.cpu_cores?.length || 1;
    total.cores += cores;
    total.cores_used += (st.cpu_perc / 100) * cores;
    total.mem_total_gb += st.mem_total_gb;
    total.mem_used_gb += st.mem_used_gb;
    for (const d of st.disks ?? []) {
      total.disk_total_gb += d.total_gb;
      total.disk_used_gb += d.used_gb;
    }
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    type: 'Server' as const,
    ts: now,
    items,
    total: {
      ...total,
      cores_used: r2(total.cores_used),
      mem_total_gb: r2(total.mem_total_gb),
      mem_used_gb: r2(total.mem_used_gb),
      disk_total_gb: r2(total.disk_total_gb),
      disk_used_gb: r2(total.disk_used_gb),
    },
  };
}

async function listLoad(user: User, p: { type: LoadType | 'Server'; ids?: string[]; since?: number }) {
  if (p?.type === 'Server') return serverLoad(user, p);
  if (p?.type !== 'App') throw new HttpError(400, { code: 'err.lists.getlistloadReadsAppsOrServers' });
  const r = readable(user, p.type);
  const want = new Set(asked(p.ids, r));
  // each readable one's server and its running containers
  const on: { id: string; server?: string; names: string[]; services?: ServiceState[] }[] = [];
  for (const s of allResources('App')) {
    if (!r.has(s.id)) continue;
    const cs = containersOf(s);
    on.push({
      id: s.id,
      server: appServerId(s),
      names: cs.filter((c) => c.state === 'running').map((c) => c.name),
      services: want.has(s.id) ? servicesOf(s, cs) : undefined,
    });
  }
  // one reading per server (shared with the containers table: a reading a moment old is used again). A server whose
  // last kept reading is fresh (under 30 s, as below) and has every asked container in it answers from it at once
  // and reads again behind the answer, for the page's next read: a reading takes the agent about two seconds, and a
  // list arriving with every CPU and memory "—" for those two seconds read as if Vigil had none
  const servers = [...new Set(on.filter((x) => x.server && x.names.length).map((x) => x.server!))].filter((s) => isConnected(s));
  const covers = (s: string) => {
    const last = keptStats(s).at(-1);
    return (
      !!last && Date.now() - last.ts < 30_000 && on.every((x) => x.server !== s || !want.has(x.id) || x.names.every((n) => n in last.by))
    );
  };
  // a server whose stats cannot be read shows none
  await Promise.all(servers.map((s) => (covers(s) ? (void statsOf(s).catch(() => []), null) : statsOf(s).catch(() => []))));

  const now = Date.now();
  const since = Number(p.since) || 0;
  const kept = new Map(servers.map((s) => [s, keptStats(s)]));
  const sum = (by: Record<string, [number, number]>, names: string[]) => {
    let cpu = 0;
    let mem = 0;
    let seen = 0;
    for (const n of names) {
      const v = by[n];
      if (!v) continue;
      seen++;
      cpu += v[0];
      mem += v[1];
    }
    return seen ? { cpu, mem } : null;
  };
  const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
  const items: Record<
    string,
    { cpu: number | null; mem_mb: number | null; containers: number; points: [number, number, number][]; services?: ServiceState[] }
  > = {};
  const total = { cpu: 0, mem_mb: 0, containers: 0, running: 0, resources: on.length };
  for (const x of on) {
    const samples = (x.server && kept.get(x.server)) || [];
    const last = samples.at(-1);
    // the latest reading, when it is fresh (a server that stopped answering says nothing, not its old figures)
    const nowAt = last && now - last.ts < 30_000 && x.names.length ? sum(last.by, x.names) : null;
    if (nowAt) {
      total.cpu += nowAt.cpu;
      total.mem_mb += nowAt.mem;
    }
    total.containers += x.names.length;
    if (x.names.length) total.running++;
    if (!want.has(x.id)) continue;
    const points: [number, number, number][] = [];
    if (x.names.length) {
      for (const s of samples) {
        if (s.ts <= since) continue;
        const v = sum(s.by, x.names);
        if (v) points.push([s.ts, round(v.cpu), round(v.mem, 1)]);
      }
    }
    items[x.id] = {
      cpu: nowAt ? round(nowAt.cpu) : null,
      mem_mb: nowAt ? round(nowAt.mem, 1) : null,
      containers: x.names.length,
      points,
      services: x.services,
    };
  }
  return { type: p.type, ts: now, items, total: { ...total, cpu: round(total.cpu), mem_mb: round(total.mem_mb, 1) } };
}

export function registerLists() {
  read(
    'GetListActivity',
    (p: { type: ResourceType; ids?: string[]; per?: number; since?: number; recent?: number }, ctx) =>
      listActivity(ctx.user, { ...p, now: undefined }),
    {
      summary:
        'For a list page of one type: the last runs of each id asked, the latest runs on the type and its counts (runs since `since`, fine and failed in 24 h by the hour); notification channels add their deliveries. Only what you may read.',
      params: {
        type: 'resource type',
        ids: 'ids (default: every one you may read)',
        per: 'runs per id (≤ 24, default 12)',
        since: 'ms: where "today" starts',
      },
    },
  );
  read('GetListLoad', (p: { type: 'App' | 'Server'; ids?: string[]; since?: number }, ctx) => listLoad(ctx.user, p), {
    summary:
      'CPU and memory of apps or servers now and over their last minutes, totals, and each app’s services in their states. Only what you may read.',
    params: { type: 'App or Server', ids: 'ids with their series (default: every one you may read)', since: 'ms: only points after it' },
  });
}
