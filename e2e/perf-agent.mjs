// perf: what an agent costs at rest. Starts a real agent whose Docker is reached through a counting proxy here (every
// HTTP request to the Docker API, by method and path), adds it to a running Core as a server (Core's monitor then
// polls it as it polls every server), and after a settle prints over the window: Docker API calls per minute by
// endpoint, the agent's CPU and memory. The Core's monitoring interval is its own (VIGIL_MONITORING_INTERVAL_S).
//   npm run agent:go && node e2e/perf-agent.mjs <core> <proxy port> <agent port> <seconds> [out.json]
import { DIND, dind } from '../packages/core/test/dind.ts';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import net from 'node:net';
import { join } from 'node:path';
import { vigil } from './api.mjs';

const [CORE, PROXY, PORT, SECS, OUT] = process.argv.slice(2);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const endpoint = new URL(DIND);
if (endpoint.protocol !== 'tcp:' || !endpoint.port || !['localhost', '127.0.0.1'].includes(endpoint.hostname))
  throw new Error('The idle-agent benchmark needs a disposable loopback TCP Docker daemon.');
if (!Number.isFinite(Number(SECS)) || Number(SECS) <= 0) throw new Error('Choose a positive duration in seconds.');

let counting = false;
const calls = new Map();
const proxy = net.createServer((client) => {
  const up = net.connect(Number(endpoint.port), endpoint.hostname);
  client.on('data', (b) => {
    if (counting)
      for (const m of b.toString('latin1').matchAll(/(?:^|\r\n)(GET|POST|DELETE|HEAD|PUT) (\S+) HTTP\/1\.[01]/g)) {
        const k = `${m[1]} ${m[2]
          .split('?')[0]
          .replace(/\/v[\d.]+\//, '/')
          .replace(/[0-9a-f]{12,64}/g, ':id')}`;
        calls.set(k, (calls.get(k) ?? 0) + 1);
      }
    up.write(b);
  });
  up.pipe(client);
  up.on('error', () => client.destroy());
  client.on('error', () => up.destroy());
  client.on('close', () => up.destroy());
});
const v = await vigil(CORE, 'admin', 'vigil-admin-pw');
const core = await v.read('GetCoreInfo');
proxy.listen(Number(PROXY), '127.0.0.1');
await once(proxy, 'listening');
const dir = mkdtempSync(join(tmpdir(), 'vigil-perf-agent-'));
const agent = spawn(join(ROOT, 'agent/bin/vigil-agent'), [], {
  cwd: ROOT,
  env: {
    ...process.env,
    DOCKER_HOST: `tcp://127.0.0.1:${proxy.address().port}`,
    VIGIL_ROOT_DIR: dir,
    VIGIL_PORT: PORT,
    VIGIL_BIND: '127.0.0.1',
    VIGIL_CORE_PUBLIC_KEYS: core.public_key,
  },
  stdio: 'ignore',
});
let server;
try {
  await once(agent, 'spawn');
  const name = `perf-measure-${PORT}-${process.pid}`;
  server = await v.write('CreateServer', { name, config: { address: `ws://127.0.0.1:${PORT}` } });
  const readyBy = Date.now() + 30_000;
  while ((await v.read('ListServers')).find((s) => s.id === server.id)?.state !== 'Ok') {
    if (agent.exitCode !== null || agent.signalCode !== null) throw new Error('The benchmark agent exited before connecting.');
    if (Date.now() >= readyBy) throw new Error('Core did not see the benchmark agent within 30 seconds.');
    await sleep(500);
  }
  await sleep(15_000);
  const ps = () => {
    const [rss, time] = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(agent.pid)], { encoding: 'utf8' })
      .trim()
      .split(/\s+/);
    const p = time.split(':').map(Number);
    return { rss: Number(rss) / 1024, cpu: p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1] };
  };
  const a = ps();
  counting = true;
  await sleep(Number(SECS) * 1000);
  counting = false;
  const b = ps();
  const containers = dind('ps', '-aq').trim().split('\n').filter(Boolean).length;
  const perMin = Object.fromEntries([...calls].sort((x, y) => y[1] - x[1]).map(([k, n]) => [k, +((n * 60) / Number(SECS)).toFixed(1)]));
  const total = +(([...calls.values()].reduce((x, y) => x + y, 0) * 60) / Number(SECS)).toFixed(1);
  const out = {
    seconds: Number(SECS),
    containers_on_docker: containers,
    docker_calls_per_min: total,
    by_endpoint: perMin,
    agent_cpu_pct: +(((b.cpu - a.cpu) / Number(SECS)) * 100).toFixed(2),
    agent_rss_mb: Math.round(b.rss),
  };
  console.log(JSON.stringify(out, null, 2));
  if (OUT) writeFileSync(OUT, JSON.stringify(out, null, 2));
} finally {
  try {
    if (server) await v.write('DeleteServer', { server: server.id });
  } finally {
    if (agent.pid && agent.exitCode === null && agent.signalCode === null) {
      const stopped = once(agent, 'exit');
      agent.kill();
      await stopped;
    }
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
