/**
 * A server whose agent runs with Docker off (VIGIL_DOCKER=off), against a real Core: a standalone agent dials Core
 * with an onboarding key, with DOCKER_HOST pointing at a listener that counts connections and a stand-in msb
 * (packages/core/test/fake-msb.ts). The server connects and is Ok, Core knows its Docker is off, its Docker lists
 * are empty without errors, Docker work on it is refused before it starts (coded, in the reader's language), no
 * app or deployment can be put on it, its sandboxes still answer, no alert is raised for the missing Docker, and the
 * agent never opened the socket.
 *
 *   node --test packages/core/test/docker-off.test.ts
 */
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, startCore, type Vigil, agentBin } from './helpers.ts';
import { fakeMsb } from './fake-msb.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const NAME = `doff-${RUN}`;
const P = `t-doff-${RUN}-`;
let v: Vigil;
let agent: { proc: ChildProcess; dir: string; out: () => string };
let spy: Server;
let socketHits = 0;
let serverId = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const r = await fn().catch(() => undefined);
    if (r) return r;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${what}`);
    await sleep(250);
  }
}
/** a call's refusal as Core answers it: its status and code */
async function refusal(name: string, params: object) {
  const r = await v.fetch(`/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  });
  const body = (await r.json().catch(() => ({}))) as { code?: string; error?: string; params?: unknown };
  return { status: r.status, code: body.code as string | undefined, error: String(body.error ?? ''), params: body.params };
}

before(async () => {
  spy = createServer((s) => {
    socketHits++;
    s.destroy();
  });
  await new Promise<void>((r) => spy.listen(0, '127.0.0.1', r));
  v = await startCore({});
  const dir = mkdtempSync(join(tmpdir(), 'vigil-doff-agent-'));
  const fake = fakeMsb(join(dir, 'msb'));
  const core = await v.read('GetCoreInfo');
  const key = await v.write('CreateOnboardingKey', { name: `${P}key`, tags: [] });
  let out = '';
  const proc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      VIGIL_DOCKER: 'off',
      DOCKER_HOST: `tcp://127.0.0.1:${(spy.address() as { port: number }).port}`,
      VIGIL_ROOT_DIR: dir,
      VIGIL_PORT: '0',
      VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
      VIGIL_ONBOARDING_KEY: key.key,
      VIGIL_CONNECT_AS: NAME,
      VIGIL_CORE_PUBLIC_KEYS: core.public_key,
      VIGIL_MSB_BIN: fake.bin,
      VIGIL_MSB_HYPERVISOR: 'assume',
      MSB_HOME: join(dir, 'msb-home'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  agent = { proc, dir, out: () => out };
});
after(async () => {
  agent?.proc.kill('SIGTERM');
  if (agent) rmSync(agent.dir, { recursive: true, force: true });
  spy?.close();
  await v?.stop();
});

test('the server connects, is Ok, and Core knows its Docker is off', async () => {
  const s = await until(
    `${NAME} to connect with Docker off`,
    async () => (await v.read<any[]>('ListServers')).find((x) => x.name === NAME && x.state === 'Ok' && x.info.docker === false),
    30_000,
  ).catch((e) => {
    throw new Error(`${e.message}\n${agent.out()}`);
  });
  serverId = s.id;
  // This agent reports real host utilization, even with Docker off. A busy test
  // host must not generate a CPU alert during the check for Docker availability.
  await v.write('UpdateServer', { server: serverId, config: { alert_cpu: false } });
  assert.equal(s.info.connection, 'outbound');
  // no containers to count, not zero of them
  assert.equal(s.info.containers, undefined);
  assert.equal((await v.read('GetServerState', { server: NAME })).status, 'Ok');
  const sys = await v.read('GetServerSystem', { server: NAME });
  assert.equal(sys.docker, false);
  assert.equal(sys.docker_version, undefined);
});

test('its Docker lists are empty, without errors', async () => {
  for (const name of [
    'ListContainers',
    'ListContainers',
    'ListImages',
    'ListImages',
    'ListNetworks',
    'ListNetworks',
    'ListVolumes',
    'ListVolumes',
    'ListComposeProjects',
    'GetContainerStats',
    'ListNetworkTopology',
    'ListContainerStats',
  ]) {
    assert.deepEqual(await v.read(name, { server: NAME }), [], name);
  }
  assert.deepEqual(await v.read('ListAllContainers', { servers: [NAME] }), []);
  assert.deepEqual(await v.read('ListPorts', { servers: [NAME] }), []);
  assert.deepEqual((await v.read('GetDockerDiskUsage', { server: NAME })).Images, []);
  // one thing by name is refused, coded: there is no Docker to ask
  const r = await refusal('InspectImage', { server: NAME, image: 'busybox:1.37' });
  assert.equal(r.status, 409);
  assert.equal(r.code, 'err.servers.dockerOffHere');
});

test('an app cannot be put on it, and Docker work there is refused before it starts', async () => {
  const app = await refusal('CreateApp', {
    name: `${P}web`,
    config: { server_id: NAME, compose: 'services:\n  app:\n    image: busybox:1.37\n' },
  });
  assert.equal(app.status, 409);
  assert.equal(app.code, 'err.servers.dockerOffNoDeploy');
  assert.deepEqual(app.params, { name: NAME, what: `${P}web` });
  assert.equal(
    app.error,
    `The app ${P}web cannot run on ${NAME}: its agent runs with Docker off (VIGIL_DOCKER=off). Pick a server with Docker.`,
  );
  const dep = await refusal('CreateApp', {
    name: `${P}dep`,
    config: { server_id: NAME, source: 'image', service: { image: 'busybox:1.37' } },
  });
  assert.equal(dep.code, 'err.servers.dockerOffNoDeploy');
  // an app made elsewhere cannot be moved there; it may be saved where it is
  const s = await v.write('CreateApp', {
    name: `${P}moved`,
    config: { server_id: 'local', compose: 'services:\n  app:\n    image: busybox:1.37\n' },
  });
  const moved = await refusal('UpdateApp', { app: s.id, config: { server_id: NAME } });
  assert.equal(moved.code, 'err.servers.dockerOffNoDeploy');
  await v.write('UpdateApp', { app: s.id, config: { check_updates: false } });
  await v.write('DeleteApp', { app: s.id });

  const updatesBefore = (await v.read<any[]>('ListActivity', { target: { type: 'Server', id: serverId } })).length;
  for (const name of ['PruneImages', 'StartAllContainers', 'PruneSystem']) {
    const r = await refusal(name, { server: NAME });
    assert.equal(r.status, 409, name);
    assert.equal(r.code, 'err.servers.dockerOff', name);
    assert.deepEqual(r.params, { name: NAME });
  }
  const pull = await refusal('PullImage', { server: NAME, image: 'busybox:1.37' });
  assert.equal(pull.code, 'err.servers.dockerOff');
  // refused before a run started: nothing ran on it
  assert.equal((await v.read<any[]>('ListActivity', { target: { type: 'Server', id: serverId } })).length, updatesBefore);
});

test('its sandboxes still answer', async () => {
  const m = await v.read('GetServerMicrosandbox', { server: NAME, fresh: true });
  assert.equal(m.connected, true);
  assert.equal(m.capability.available, true, JSON.stringify(m.capability));
  assert.equal(m.capability.version, '0.7.16');
  const servers = await v.read<any[]>('ListMicrosandboxServers');
  assert.equal(servers.find((x) => x.name === NAME)?.available, true);
});

test('no alert for the missing Docker, and the agent never opened the Docker socket', async () => {
  // a few monitor ticks (every 2 s in tests)
  await sleep(5_000);
  const alerts = (await v.read<any[]>('ListAlerts', { query: { resolved: false } })).filter((a) => a.target?.id === serverId);
  assert.deepEqual(
    alerts.map((a) => a.type),
    [],
  );
  const s = (await v.read<any[]>('ListServers')).find((x) => x.id === serverId);
  assert.equal(s.state, 'Ok');
  assert.equal(socketHits, 0, agent.out());
});
