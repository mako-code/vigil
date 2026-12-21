/**
 * GET /metrics: Prometheus's text format (0.0.4), for a scraper that holds VIGIL_METRICS_TOKEN (or the file
 * VIGIL_METRICS_TOKEN_FILE names). Off (404) without one; a request without `Authorization: Bearer <token>`, or with
 * another token, gets 401 (tokens compared as SHA-256 digests in constant time, so neither length nor content leaks).
 * The token is at least 24 characters (a shorter one stops Core at start), and an address that sends
 * five wrong ones is slowed down by the sign-in limiter (429).
 *
 * Everything comes from what Core already holds (the monitor's last poll of each server, the store): a scrape never
 * calls an agent. Names, states and counts only: no secret, environment value, config or credential is ever read
 * here. Label values are escaped as the format says (\\, \", \n).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { ALERT_TYPES, RESOURCE_TYPES, SEVERITY_LEVELS } from '@vigil/shared';
import { isConnected } from './agents.ts';
import { core } from './core.ts';
import { snapshot } from './monitor.ts';
import { allResources, stateOf } from './resources.ts';
import { secretAttempts } from './auth-routes.ts';
import { clientIp } from './server.ts';

/** Docker's container states (docker ps --filter status=…) */
const CONTAINER_STATES = ['created', 'running', 'paused', 'restarting', 'removing', 'exited', 'dead'];

const GB = 1024 ** 3;

/** A label value as the format writes it. */
export const escapeLabel = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

type Labels = Record<string, string>;
class Out {
  lines: string[] = [];
  family(name: string, type: 'gauge' | 'counter', help: string) {
    this.lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
  }
  sample(name: string, labels: Labels, value: number) {
    const l = Object.entries(labels)
      .map(([k, v]) => `${k}="${escapeLabel(v)}"`)
      .join(',');
    this.lines.push(`${name}${l ? `{${l}}` : ''} ${Number.isFinite(value) ? value : 'NaN'}`);
  }
}

function metricsText(): string {
  const o = new Out();
  o.family('vigil_build_info', 'gauge', "Vigil Core's version.");
  o.sample('vigil_build_info', { version: core.config.version }, 1);

  const servers = allResources('Server');
  o.family('vigil_server_up', 'gauge', 'Whether Core is connected to the server (1) or not (0).');
  for (const s of servers) o.sample('vigil_server_up', { server: s.name }, isConnected(s.id) ? 1 : 0);
  const stats = servers.map((s) => ({ s, st: snapshot(s.id)?.stats })).filter((x) => x.st && isConnected(x.s.id));
  o.family('vigil_server_cpu_percent', 'gauge', 'CPU in use, percent, at the last poll.');
  for (const { s, st } of stats) o.sample('vigil_server_cpu_percent', { server: s.name }, st!.cpu_perc);
  o.family('vigil_server_memory_used_bytes', 'gauge', 'Memory in use at the last poll.');
  for (const { s, st } of stats) o.sample('vigil_server_memory_used_bytes', { server: s.name }, Math.round(st!.mem_used_gb * GB));
  o.family('vigil_server_memory_total_bytes', 'gauge', 'Memory in all.');
  for (const { s, st } of stats) o.sample('vigil_server_memory_total_bytes', { server: s.name }, Math.round(st!.mem_total_gb * GB));
  o.family('vigil_server_disk_used_bytes', 'gauge', 'Disk in use per mount at the last poll.');
  for (const { s, st } of stats)
    for (const d of st!.disks) o.sample('vigil_server_disk_used_bytes', { server: s.name, mount: d.mount }, Math.round(d.used_gb * GB));
  o.family('vigil_server_disk_total_bytes', 'gauge', 'Disk in all per mount.');
  for (const { s, st } of stats)
    for (const d of st!.disks) o.sample('vigil_server_disk_total_bytes', { server: s.name, mount: d.mount }, Math.round(d.total_gb * GB));
  for (const [k, word] of [
    ['one', '1'],
    ['five', '5'],
    ['fifteen', '15'],
  ] as const) {
    o.family(`vigil_server_load${word}`, 'gauge', `Load average over ${word} minute${word === '1' ? '' : 's'}.`);
    for (const { s, st } of stats) o.sample(`vigil_server_load${word}`, { server: s.name }, st!.load_average[k]);
  }

  o.family('vigil_containers', 'gauge', 'Containers per server and state, at the last poll.');
  for (const s of servers) {
    if (!isConnected(s.id)) continue;
    // every Docker state, 0 when none is in it: a server with no containers keeps its series (a sum by server would
    // otherwise lose it), and a state that empties reads 0 rather than vanishing
    const by = new Map<string, number>(CONTAINER_STATES.map((x) => [x, 0]));
    for (const c of snapshot(s.id)?.containers ?? []) by.set(String(c.state), (by.get(String(c.state)) ?? 0) + 1);
    for (const [state, n] of [...by].sort()) o.sample('vigil_containers', { server: s.name, state }, n);
  }

  o.family('vigil_resources', 'gauge', 'Resources per type and state.');
  for (const type of RESOURCE_TYPES) {
    const by = new Map<string, number>();
    for (const r of allResources(type)) {
      let state = 'Unknown';
      try {
        state = stateOf(r);
      } catch {
        // a resource whose state cannot be read is Unknown
      }
      by.set(state, (by.get(state) ?? 0) + 1);
    }
    for (const [state, n] of [...by].sort()) o.sample('vigil_resources', { type, state }, n);
  }

  o.family('vigil_alerts_open', 'gauge', 'Open alerts per level.');
  const open = new Map(
    core.db
      .all<{ level: string; n: number }>('SELECT level, COUNT(*) AS n FROM alerts WHERE resolved = 0 GROUP BY level')
      .map((r) => [r.level, r.n]),
  );
  for (const level of SEVERITY_LEVELS) o.sample('vigil_alerts_open', { level }, open.get(level) ?? 0);
  // every alert type Vigil raises, by its name only (never its data)
  o.family('vigil_alerts_open_by_type', 'gauge', 'Open alerts per alert type.');
  const byType = new Map(
    core.db
      .all<{ type: string; n: number }>('SELECT type, COUNT(*) AS n FROM alerts WHERE resolved = 0 GROUP BY type')
      .map((r) => [r.type, r.n]),
  );
  for (const type of ALERT_TYPES) o.sample('vigil_alerts_open_by_type', { type }, byType.get(type) ?? 0);

  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  o.family('process_cpu_seconds_total', 'counter', "Core's CPU time, user and system.");
  o.sample('process_cpu_seconds_total', {}, (cpu.user + cpu.system) / 1e6);
  o.family('process_resident_memory_bytes', 'gauge', "Core's resident memory.");
  o.sample('process_resident_memory_bytes', {}, mem.rss);
  o.family('process_heap_used_bytes', 'gauge', "Core's JavaScript heap in use.");
  o.sample('process_heap_used_bytes', {}, mem.heapUsed);
  o.family('process_start_time_seconds', 'gauge', 'When Core started, seconds since the epoch.');
  o.sample('process_start_time_seconds', {}, Math.floor(core.started_at / 1000));
  return `${o.lines.join('\n')}\n`;
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Whether the request carries the metrics token (constant time over digests). */
export function metricsAllowed(authorization: string | undefined, token = core.config.metrics_token): boolean {
  if (!token) return false;
  const given = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1] ?? '';
  return timingSafeEqual(digest(given), digest(token)) && given.length > 0;
}

export function metricsHandler(c: Context) {
  if (!core.config.metrics_token) return c.json({ error: 'Metrics are off: set VIGIL_METRICS_TOKEN' }, 404);
  // wrong tokens from an address are slowed down as wrong passwords are (the sign-in limiter)
  const key = `${clientIp(c)}:\u0000metrics`;
  try {
    secretAttempts.throttle(key);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 429);
  }
  if (!metricsAllowed(c.req.header('authorization'))) {
    secretAttempts.failed(key);
    c.header('WWW-Authenticate', 'Bearer realm="vigil-metrics"');
    return c.json({ error: 'Send the metrics token: Authorization: Bearer <token>' }, 401);
  }
  secretAttempts.passed(key);
  c.header('Cache-Control', 'no-store');
  return c.body(metricsText(), 200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
}
