// perf: Core's numbers against a seeded store (e2e/perf-seed.mjs). Starts Core itself on the data dir, then prints:
//   startup (spawn to /health answering, and to every server connected), memory and CPU at rest, the hot reads' p50 and
//   p95 (as the admin and as a reader with a few grants), the hot queries' plans, and the live socket's fan-out cost
//   with many browsers. JSON of everything to the out file.
//   node e2e/perf-core.mjs <data dir> <port> <out.json> [--rest-s 60] [--sockets 50]
import { DIND } from '../packages/core/test/dind.ts';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vigil } from './api.mjs';

const [DIR, PORT, OUT] = process.argv.slice(2);
const opt = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const REST_S = opt('--rest-s', 60);
const SOCKETS = opt('--sockets', 50);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASE = `http://127.0.0.1:${PORT}`;
const out = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** rss (KB) and cumulative CPU seconds of a pid */
const ps = (pid) => {
  const [rss, time] = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(pid)], { encoding: 'utf8' })
    .trim()
    .split(/\s+/);
  const parts = time.split(':').map(Number);
  const cpu = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
  return { rss_mb: Number(rss) / 1024, cpu_s: cpu };
};

const t0 = performance.now();
const core = spawn(process.execPath, [join(ROOT, 'packages/core/src/main.ts')], {
  cwd: ROOT,
  env: {
    ...process.env,
    DOCKER_HOST: DIND,
    VIGIL_DATA_DIR: DIR,
    VIGIL_PORT: PORT,
    VIGIL_BIND: '127.0.0.1',
    VIGIL_UPDATE_CHECK: 'false',
    VIGIL_CARE_ONLY: 'perf-',
    VIGIL_IMAGE_SCAN_EVERY_S: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
core.stdout.on('data', (d) => (log += d));
core.stderr.on('data', (d) => (log += d));
process.on('exit', () => core.kill());
for (;;) {
  const ok = await fetch(`${BASE}/health`)
    .then((r) => r.ok)
    .catch(() => false);
  if (ok) break;
  if (performance.now() - t0 > 60_000) throw new Error(`Core did not start:\n${log}`);
  await sleep(10);
}
out.startup_health_ms = Math.round(performance.now() - t0);
const admin = await vigil(BASE, 'admin', 'vigil-admin-pw');
for (;;) {
  const s = await admin.read('ListServers');
  if (s.every((x) => x.state === 'Ok')) {
    out.servers = s.length;
    break;
  }
  if (performance.now() - t0 > 90_000) break;
  await sleep(50);
}
out.startup_all_connected_ms = Math.round(performance.now() - t0);
console.log(`startup: /health ${out.startup_health_ms} ms, ${out.servers} servers connected ${out.startup_all_connected_ms} ms`);

// a reader: View on a third of the apps and on two servers (permission checks cost on every list)
// a password that does not hold the username (Core's password policy refuses one that does)
const READER_PW = 'lantern-gauge-7731';
await admin
  .write('CreateLocalUser', { username: 'perf-reader', password: READER_PW })
  .catch((e) => /exists|taken/i.test(e.message) || console.log(`perf-reader: ${e.message}`));
const readerId = (await admin.read('ListUsers')).find((u) => u.username === 'perf-reader').id;
const apps = await admin.read('ListApps');
const servers = await admin.read('ListServers');
for (const s of apps.filter((_, i) => i % 3 === 0))
  await admin.write('GrantOnResource', {
    user_target: { type: 'User', id: readerId },
    resource_target: { type: 'App', id: s.id },
    permission: 'View',
  });
for (const s of servers.slice(0, 2))
  await admin.write('GrantOnResource', {
    user_target: { type: 'User', id: readerId },
    resource_target: { type: 'Server', id: s.id },
    permission: 'View',
  });
const reader = await vigil(BASE, 'perf-reader', READER_PW);

// at rest: nobody signed in reads anything; the monitor and agents run
await sleep(5000);
const a = ps(core.pid);
await sleep(REST_S * 1000);
const b = ps(core.pid);
out.rest = {
  seconds: REST_S,
  rss_mb: Math.round(b.rss_mb),
  cpu_pct: +(((b.cpu_s - a.cpu_s) / REST_S) * 100).toFixed(2),
  cpu_ms_per_server_per_tick: +(((b.cpu_s - a.cpu_s) * 1000) / (REST_S / 5) / out.servers).toFixed(2),
};
console.log(
  `at rest (${REST_S}s): rss ${out.rest.rss_mb} MB, cpu ${out.rest.cpu_pct}%, ${out.rest.cpu_ms_per_server_per_tick} ms CPU per server per 5 s tick`,
);

// the hot reads
const bigRun = { id: 'perfu0000000000000000166' };
const app0 = apps[0];
const srv0 = servers.find((s) => s.name === 'perf-srv-01') ?? servers[0];
const midnight = new Date().setHours(0, 0, 0, 0);
const READS = [
  ['ListAllResources', {}],
  ['ListApps', {}],
  ['ListServers', {}],
  ['ListWorkflows', {}],
  ['ListActivity', { limit: 60 }],
  ['ListActivity', { limit: 50, outcome: 'failed' }],
  ['ListActivity', { limit: 50, target: { type: 'App', id: app0.id } }],
  ['ListActivity', { limit: 50, types: ['App'] }],
  ['GetRun', { id: bigRun.id }],
  ['GetActivityCounts', { from: Date.now() - 7 * 86_400_000, to: Date.now() }],
  ['GetActivityTimeline', { hours: 24, buckets: 24 }],
  ['GetActivityTimeline', { hours: 168, buckets: 168 }],
  ['GetUnseenActivityCount', {}],
  ['GetListActivity', { type: 'App', ids: apps.slice(0, 40).map((s) => s.id), per: 8, since: midnight, recent: 12 }],
  ['GetListLoad', { type: 'App', ids: apps.slice(0, 40).map((s) => s.id), since: Date.now() - 600_000 }],
  ['ListAlerts', { query: { resolved: false } }],
  ['ListAlerts', {}],
  ['GetServerState', { server: srv0.id }],
  ['GetServerStats', { server: srv0.id }],
  ['GetServerStatsHistory', { server: srv0.id, since: Date.now() - 3_600_000, points: 240 }],
  ['GetServerStatsHistory', { server: srv0.id, since: Date.now() - 86_400_000, points: 240 }],
  ['GetServerStatsHistory', { server: srv0.id, since: Date.now() - 14 * 86_400_000, points: 240 }],
  ['ListAllContainers', {}],
  ['GetCoreInfo', {}],
  ['ListTags', {}],
];
const pct = (xs, p) => {
  const s = [...xs].sort((x, y) => x - y);
  return +s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))].toFixed(1);
};
async function timeRead(who, type, params, n = 40) {
  const ms = [];
  let bytes = 0;
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    // one address for every call: POST /api/v1/<Name>, its params as the body
    const res = await fetch(`${BASE}/api/v1/${type}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: who.cookie, origin: BASE, 'accept-encoding': 'identity' },
      body: JSON.stringify(params),
    });
    const body = await res.arrayBuffer();
    ms.push(performance.now() - t);
    bytes = body.byteLength;
    if (!res.ok) return { type, error: res.status };
  }
  return { type, params: JSON.stringify(params).slice(0, 70), p50: pct(ms, 50), p95: pct(ms, 95), kb: +(bytes / 1024).toFixed(1) };
}
out.reads = { admin: [], reader: [] };
for (const [who, v] of [
  ['admin', admin],
  ['reader', reader],
]) {
  for (const [type, params] of READS) {
    // one warm-up read (prepared statements, JIT), then the measured ones
    await timeRead(v, type, params, 2);
    const r = await timeRead(v, type, params);
    out.reads[who].push(r);
  }
}
console.log(
  '\nread                           params                                                               admin p50/p95 ms   reader p50/p95 ms   KB',
);
for (let i = 0; i < READS.length; i++) {
  const x = out.reads.admin[i];
  const y = out.reads.reader[i];
  const f = (r) => (r.error ? `HTTP ${r.error}`.padStart(16) : `${String(r.p50).padStart(7)} / ${String(r.p95).padStart(6)}`);
  console.log(`${x.type.padEnd(30)} ${(x.params ?? '').padEnd(70)} ${f(x)}   ${f(y)}   ${x.kb ?? ''}`);
}

// the hot queries' plans
const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(join(DIR, 'vigil.db'), { readOnly: true });
const QUERIES = {
  'ListActivity (all, newest)': 'SELECT * FROM runs ORDER BY start_ts DESC, rowid DESC LIMIT 180',
  'ListActivity (failed)':
    "SELECT * FROM runs WHERE status = 'Complete' AND success = 0 AND IFNULL(json_extract(data, '$.cancelled'), 0) = 0 ORDER BY start_ts DESC, rowid DESC LIMIT 150",
  'ListActivity (running)': "SELECT * FROM runs WHERE status != 'Complete' ORDER BY start_ts DESC, rowid DESC LIMIT 150",
  'ListActivity (target)': "SELECT * FROM runs WHERE target_type = 'App' AND target_id = 'x' ORDER BY start_ts DESC, rowid DESC LIMIT 150",
  'ListActivity (types)': "SELECT * FROM runs WHERE target_type IN ('App') ORDER BY start_ts DESC, rowid DESC LIMIT 150",
  'ListActivity (operator)': "SELECT * FROM runs WHERE operator = 'x' ORDER BY start_ts DESC, rowid DESC LIMIT 150",
  'interrupted runs (startup)': "SELECT * FROM runs WHERE status != 'Complete'",
  GetActivityCounts:
    "SELECT operation, success, status, target_type, target_id, json_extract(data, '$.cancelled') AS cancelled FROM runs WHERE start_ts >= 0 AND start_ts <= 1",
  'GetListActivity (latest per target)':
    "SELECT id FROM runs WHERE target_type = 'App' AND target_id = 'x' AND operation IN (SELECT value FROM json_each('[\"DeployApp\"]')) ORDER BY start_ts DESC LIMIT 8",
  'GetListActivity (recent of a type)':
    "SELECT id FROM runs WHERE target_type = 'App' AND operation IN (SELECT value FROM json_each('[\"DeployApp\"]')) ORDER BY start_ts DESC LIMIT 12",
  'targetName fallback':
    "SELECT json_extract(data, '$.target_name') AS name FROM runs WHERE target_type = 'App' AND target_id = 'x' AND json_extract(data, '$.target_name') IS NOT NULL ORDER BY start_ts DESC LIMIT 1",
  'historical stats': "SELECT ts, data FROM stats WHERE server_id = 'x' AND ts >= 0 ORDER BY ts ASC",
  'stats prune': 'DELETE FROM stats WHERE ts < 0',
  'runs prune': "DELETE FROM runs WHERE start_ts < 0 AND status = 'Complete'",
  'open alerts': 'SELECT * FROM alerts WHERE resolved = 0 ORDER BY ts DESC',
  'alerts of a target': "SELECT * FROM alerts WHERE target_type = 'Server' AND target_id = 'x' ORDER BY ts DESC",
  'resources of a type': "SELECT * FROM resources WHERE type = 'App'",
  'permissions of a user': "SELECT * FROM permissions WHERE user_type = 'User' AND user_id = 'x'",
  'deploy history': "SELECT * FROM deploy_history WHERE target_type = 'App' AND target_id = 'x' ORDER BY ts DESC LIMIT 20",
};
out.plans = {};
for (const [k, q] of Object.entries(QUERIES)) {
  try {
    out.plans[k] = db
      .prepare(`EXPLAIN QUERY PLAN ${q}`)
      .all()
      .map((r) => r.detail)
      .join('; ');
  } catch (e) {
    out.plans[k] = `(${e.message})`;
  }
}
out.pragmas = Object.fromEntries(
  ['journal_mode', 'synchronous', 'page_size', 'cache_size', 'mmap_size', 'temp_store', 'auto_vacuum', 'freelist_count', 'page_count'].map(
    (p) => [p, Object.values(db.prepare(`PRAGMA ${p}`).get() ?? {})[0]],
  ),
);
db.close();
console.log('\nplans:');
for (const [k, v] of Object.entries(out.plans)) console.log(`  ${k.padEnd(38)} ${v}`);
console.log('pragmas (a fresh connection; Core sets its own):', JSON.stringify(out.pragmas));

// the live socket's fan-out: SOCKETS browsers signed in as the admin, each holding /ws for 30 s
const cookies = [];
for (let i = 0; i < SOCKETS; i++) cookies.push(i % 2 ? admin.cookie : reader.cookie);
const sockets = [];
let messages = 0;
let bytes = 0;
const kinds = {};
for (const c of cookies) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: c, origin: BASE } });
  ws.onmessage = (m) => {
    messages++;
    bytes += m.data.length ?? 0;
    try {
      const j = JSON.parse(m.data);
      const t = j.e?.type ?? j.t ?? '?';
      kinds[t] = (kinds[t] ?? 0) + 1;
    } catch {}
  };
  sockets.push(ws);
}
await sleep(3000);
const c0 = ps(core.pid);
messages = 0;
bytes = 0;
for (const k in kinds) delete kinds[k];
await sleep(30_000);
const c1 = ps(core.pid);
const open = sockets.filter((s) => s.readyState === 1).length;
out.fanout = {
  sockets: open,
  seconds: 30,
  cpu_pct: +(((c1.cpu_s - c0.cpu_s) / 30) * 100).toFixed(2),
  rss_mb: Math.round(c1.rss_mb),
  messages_per_s_per_socket: +(messages / 30 / Math.max(1, open)).toFixed(2),
  kb_per_s_per_socket: +(bytes / 1024 / 30 / Math.max(1, open)).toFixed(2),
  kinds,
};
console.log(
  `\nfan-out: ${open} sockets for 30 s: cpu ${out.fanout.cpu_pct}% (at rest ${out.rest.cpu_pct}%), rss ${out.fanout.rss_mb} MB, ${out.fanout.messages_per_s_per_socket} msg/s and ${out.fanout.kb_per_s_per_socket} KB/s per socket`,
  JSON.stringify(kinds),
);
for (const s of sockets) s.close();
writeFileSync(OUT, JSON.stringify(out, null, 2));
core.kill();
process.exit(0);
