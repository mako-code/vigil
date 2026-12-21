// perf: a realistic store for the performance measurements (e2e/README.md › Performance). Two halves:
//
//   node e2e/perf-seed.mjs api <core> [agents]       Core running: N inbound agents on the dind as servers perf-srv-NN
//                                                  (ports PERF_AGENT_PORT…, default 9766), ~400 resources through the
//                                                  API, 12 small apps deployed (busybox) so servers have containers
//   node e2e/perf-seed.mjs store <data dir>         Core stopped: 20 000 runs over 90 days (logs from 1 KB to 60 KB),
//                                                  14 days of stats per server (one every 15 s), 2 000 alerts (20 open)
//   node e2e/perf-seed.mjs clean <core>             destroy the deployed perf- apps (run before stopping Core)
//   node e2e/perf-seed.mjs stop                     stop the agents `api` started (after the measurements: perf-core
//                                                  connects to them), each by the pid it wrote, once its command line
//                                                  is checked to be this checkout's agent
//
// Every name that reaches Docker starts with `perf-`.
import { DIND } from '../packages/core/test/dind.ts';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vigil } from './api.mjs';

const [mode, arg, n] = process.argv.slice(2);
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const seededDeployment = (app) => /^perf-app-(?:[0-9]|1[01])$/.test(app.name);

if (mode === 'api') {
  const CORE = arg ?? 'http://localhost:9760';
  const AGENTS = Number(n ?? 10);
  const v = await vigil(CORE, 'admin', 'vigil-admin-pw');
  const core = await v.read('GetCoreInfo');
  const have = async (t) => new Set((await v.read(`List${t}`)).map((r) => r.name));
  // the agents: detached, so they outlive this script; each writes its pid (`node e2e/perf-seed.mjs stop` stops them)
  const base = Number(process.env.PERF_AGENT_PORT ?? 9766);
  const servers = await have('Servers');
  for (let i = 1; i <= AGENTS; i++) {
    const name = `perf-srv-${String(i).padStart(2, '0')}`;
    if (servers.has(name)) continue;
    const dir = `/tmp/perf-agent-${i}`;
    mkdirSync(dir, { recursive: true });
    const p = spawn(join(ROOT, 'agent/bin/vigil-agent'), [], {
      cwd: ROOT,
      env: {
        ...process.env,
        DOCKER_HOST: DIND,
        VIGIL_ROOT_DIR: dir,
        VIGIL_PORT: String(base + i - 1),
        VIGIL_BIND: '127.0.0.1',
        VIGIL_CORE_PUBLIC_KEYS: core.public_key,
      },
      stdio: 'ignore',
      detached: true,
    });
    writeFileSync(join(dir, 'agent.pid'), String(p.pid));
    p.unref();
    await new Promise((r) => setTimeout(r, 600));
    await v.write('CreateServer', { name, config: { address: `ws://127.0.0.1:${base + i - 1}` } });
  }
  const all = await v.read('ListServers');
  const ids = all.map((s) => s.id);
  const make = async (type, count, cfg) => {
    const names = await have(type + 's');
    const todo = Array.from({ length: count }, (_, i) => i).filter((i) => !names.has(`perf-${type.toLowerCase()}-${i}`));
    for (let i = 0; i < todo.length; i += 16)
      await Promise.all(
        todo
          .slice(i, i + 16)
          .map((k) =>
            v
              .write(`Create${type}`, { name: `perf-${type.toLowerCase()}-${k}`, description: `perf seed ${type} ${k}`, config: cfg(k) })
              .catch((e) => console.log(type, k, e.message.slice(0, 160))),
          ),
      );
    console.log(`${type}: ${todo.length} made`);
  };
  const compose = (k) => `services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "86400"]\n    labels:\n      perf: "${k}"\n`;
  await make('App', 150, (k) => ({ server_id: ids[k % ids.length], compose: compose(k) }));
  // image apps: one container each (named perf-image-<k>)
  const images = await have('Apps');
  const todoImg = Array.from({ length: 60 }, (_, i) => i).filter((i) => !images.has(`perf-image-${i}`));
  for (let i = 0; i < todoImg.length; i += 16)
    await Promise.all(
      todoImg.slice(i, i + 16).map((k) =>
        v
          .write('CreateApp', {
            name: `perf-image-${k}`,
            description: `perf seed image app ${k}`,
            config: {
              server_id: ids[k % ids.length],
              source: 'image',
              service: { name: 'app', image: 'busybox:1.37', command: 'sleep 86400' },
            },
          })
          .catch((e) => console.log('image app', k, e.message.slice(0, 160))),
      ),
    );
  console.log(`image apps: ${todoImg.length} made`);
  await make('Workflow', 130, (k) => ({ steps: k % 4 === 0 ? [{ kind: 'script', name: 'Hello', source: 'log("hello")' }] : [] }));
  await make('Build', 20, () => ({ image_name: 'perf/build' }));
  await make('NotificationChannel', 10, () => ({
    enabled: false,
    endpoint: { type: 'Custom', params: { url: 'http://127.0.0.1:9/hook' } },
  }));
  // a dozen deployed, so the servers' container lists and the apps' states are real
  const apps = (await v.read('ListApps')).filter(seededDeployment);
  // The next command can be clean. Finish every deployment before allowing it to start.
  await Promise.all(
    apps.map(async (app) => {
      if (app.info?.state === 'Running' || app.state === 'Running') return;
      const run = await v.run('DeployApp', { app: app.id });
      if (!run.success) throw new Error(`DeployApp failed for ${app.name}`);
    }),
  );
  console.log(`servers ${all.length}, apps deployed ${apps.length}`);
  process.exit(0);
}

if (mode === 'stop') {
  // only the agents `api` started: the pid each wrote, and only while that pid is still this checkout's agent
  const AGENT = join(ROOT, 'agent/bin/vigil-agent');
  for (const d of readdirSync('/tmp').filter((x) => /^perf-agent-\d+$/.test(x))) {
    const file = join('/tmp', d, 'agent.pid');
    if (!existsSync(file)) continue;
    const pid = Number(readFileSync(file, 'utf8'));
    let command = '';
    try {
      command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    } catch {
      // not running any more
    }
    if (command === AGENT) {
      process.kill(pid, 'SIGTERM');
      console.log(`stopped ${d} (pid ${pid})`);
    }
    rmSync(file);
  }
  process.exit(0);
}

if (mode === 'clean') {
  const v = await vigil(arg ?? 'http://localhost:9760', 'admin', 'vigil-admin-pw');
  // Core may still report Unknown immediately after deployment. Wait for each removal before stopping Core.
  const apps = (await v.read('ListApps')).filter(
    (app) => seededDeployment(app) || (/^perf-(app|image)-\d+$/.test(app.name) && app.state === 'Running'),
  );
  let failed = 0;
  for (const app of apps) {
    try {
      const result = await v.run('DestroyApp', { app: app.id }, 120_000);
      if (!result.success) throw new Error('DestroyApp did not succeed');
    } catch (error) {
      console.error('destroy', app.name, error.message);
      failed++;
    }
  }
  console.log(`destroyed ${apps.length - failed} of ${apps.length} apps`);
  process.exit(failed ? 1 : 0);
}

if (mode === 'store') {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(arg, 'vigil.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF');
  const res = db.prepare("SELECT id, type, name FROM resources WHERE type != 'Server'").all();
  const srv = db.prepare("SELECT id, name FROM resources WHERE type = 'Server'").all();
  const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
  // a fixed sequence: two runs seed the same store
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const line = (i) =>
    `#${i} [stage] step ${i}: pulling layer sha256:${((i * 2654435761) >>> 0).toString(16).padStart(8, '0')}… done in ${(rnd() * 900) | 0} ms`;
  const text = (bytes) => {
    let s = '';
    for (let i = 0; s.length < bytes; i++) s += line(i) + '\n';
    return s;
  };
  const OPS = {
    App: ['DeployApp', 'UpdateApp', 'PullApp', 'RestartApp'],
    Workflow: ['RunWorkflow'],
    Build: ['RunBuild'],
    NotificationChannel: ['TestNotificationChannel'],
    Server: ['PruneImages', 'UpdateServer'],
  };
  const now = Date.now();
  const N = Number(n ?? 20000);
  const ins = db.prepare(
    'INSERT INTO runs (id, operation, start_ts, end_ts, success, status, operator, target_type, target_id, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  db.exec('BEGIN');
  let bytes = 0;
  for (let i = 0; i < N; i++) {
    const r = rnd() < 0.15 ? { ...pick(srv), type: 'Server' } : pick(res);
    const op = pick(OPS[r.type] ?? ['Update' + r.type]);
    const start = now - Math.floor(rnd() * 90 * 86_400_000);
    const end = start + Math.floor(rnd() * 120_000);
    const size = rnd() < 0.05 ? 60_000 : rnd() < 0.3 ? 8_000 : 1_200;
    const ok = rnd() > 0.08;
    const logs = [
      { stage: 'Prepare', command: 'git pull', stdout: text(size / 4), stderr: '', success: true, start_ts: start, end_ts: start + 500 },
      {
        stage: 'Compose up',
        command: `docker compose -p ${r.name} up -d`,
        stdout: text((size * 3) / 4),
        stderr: ok ? '' : 'Error: something failed\n',
        success: ok,
        start_ts: start + 500,
        end_ts: end,
      },
    ];
    const data = JSON.stringify({ operator_name: 'admin', target_name: r.name, logs, version: '0.1.0' });
    bytes += data.length;
    ins.run(`perfu${String(i).padStart(19, '0')}`, op, start, end, ok ? 1 : 0, 'Complete', admin.id, r.type, r.id, data);
  }
  db.exec('COMMIT');
  console.log(`runs: ${N}, ${(bytes / 1e6).toFixed(1)} MB of data`);
  // stats: 14 days, one every 15 s, per server
  const st = db.prepare('INSERT INTO stats (server_id, ts, data) VALUES (?, ?, ?)');
  db.exec('BEGIN');
  let rows = 0;
  for (const s of srv) {
    for (let ts = now - 14 * 86_400_000; ts < now; ts += 15_000) {
      const cpu = 5 + rnd() * 40;
      st.run(
        s.id,
        ts,
        JSON.stringify({
          ts,
          cpu_perc: cpu,
          load_average: { one: cpu / 25, five: cpu / 30, fifteen: cpu / 35 },
          mem_used_gb: 3 + rnd(),
          mem_total_gb: 16,
          mem_buff_cache_gb: 4,
          disks: [{ mount: '/', used_gb: 80, total_gb: 250 }],
          disk_read_bps: rnd() * 1e6,
          disk_write_bps: rnd() * 1e6,
          network_ingress_bps: rnd() * 1e5,
          network_egress_bps: rnd() * 1e5,
        }),
      );
      rows++;
    }
  }
  db.exec('COMMIT');
  console.log(`stats: ${rows} rows`);
  const al = db.prepare(
    'INSERT INTO alerts (id, ts, resolved, resolved_ts, level, target_type, target_id, type, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  db.exec('BEGIN');
  for (let i = 0; i < 2000; i++) {
    const s = pick(srv);
    const ts = now - Math.floor(rnd() * 90 * 86_400_000);
    const open = i < 20;
    al.run(
      `perfa${String(i).padStart(19, '0')}`,
      ts,
      open ? 0 : 1,
      open ? null : ts + 60_000,
      pick(['Warning', 'Critical']),
      'Server',
      s.id,
      'ServerCpu',
      JSON.stringify({ type: 'ServerCpu', data: { name: s.name, percentage: 91 } }),
    );
  }
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  console.log('alerts: 2000 (20 open)');
  process.exit(0);
}
console.log('usage: perf-seed.mjs api <core> [agents] | store <data dir> [runs] | clean <core> | stop');
