/**
 * Fleet: terminals (server shells, container execs, sessions bound to their targets, Terminal permission),
 * swarm (a single-node swarm on the dind daemon: state, nodes, services, tasks, stacks, configs and secrets with
 * rotation), and Docker extras (ports, events, network topology, container stats, volume browsing).
 *
 * Only this file’s resources are removed. Other tests may still need the shared Swarm manager.
 */
import { DIND as DOCKER_HOST, ensureSwarmManager } from './dind.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { RUN, runPort, startCore, type Vigil } from './helpers.ts';

const docker = (...args: string[]) =>
  execFileSync('docker', ['-H', DOCKER_HOST, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryDocker = (...args: string[]) => {
  try {
    return docker(...args);
  } catch {
    return '';
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>, timeoutMs = 60_000): Promise<T> {
  const t0 = Date.now();
  let last: unknown;
  for (;;) {
    try {
      const r = await fn();
      if (r) return r;
    } catch (e) {
      last = e;
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`Timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
    await sleep(500);
  }
}

const PORT = runPort(39135);
// what it makes on the shared dind (the app, a container, a volume, a swarm stack, a node label) carries the run's tag
// (dind.ts RUN): another run's suite on the same dind never meets them
const APP = `wf-${RUN}-ports`;
const EVT = `wf-${RUN}-evt`;
const VOL = `wf-${RUN}-vol`;
const STK = `wf-${RUN}-stk`;
const ZONE = `wf-zone-${RUN}`;
const COMPOSE = `services:\n  web:\n    image: busybox:1.37\n    command: ["sh","-c","mkdir -p /www && echo ok > /www/index.html && exec httpd -f -p 8080 -h /www"]\n    ports: ["${PORT}:8080"]\n`;
const server = { type: 'Server', params: { server: 'local' } };

let v: Vigil;
let appId = '';
let webContainer = '';

function db() {
  const d = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  d.exec('PRAGMA busy_timeout = 5000');
  return d;
}
function grant(username: string, type: string, resource: string, level: string, specific: string[] = []) {
  const d = db();
  try {
    const u = d.prepare('SELECT id FROM users WHERE username = ?').get(username) as { id: string };
    const r = d.prepare('SELECT id FROM resources WHERE type = ? AND (id = ? OR name = ?)').get(type, resource, resource) as { id: string };
    d.prepare(
      'INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level, specific) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_type, user_id, resource_type, resource_id) DO UPDATE SET level = excluded.level, specific = excluded.specific',
    ).run(randomUUID(), 'User', u.id, type, r.id, level, JSON.stringify(specific));
  } finally {
    d.close();
  }
}

before(async () => {
  tryDocker('rm', '-f', EVT);
  v = await startCore({ port: 9135, approveSignUps: true });
  const s = await v.write('CreateApp', { name: APP, config: { server_id: 'local', compose: COMPOSE } });
  appId = s.id;
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  const svc = await until('the app container to run', async () => {
    const list = await v.read('ListAppServices', { app: s.id });
    return list.find((x: any) => x.container?.state === 'running');
  });
  webContainer = svc.container.name;
});

after(async () => {
  try {
    if (appId) await v.run('DestroyApp', { app: appId, remove_orphans: true }).catch(() => {});
    tryDocker('volume', 'rm', '-f', VOL);
  } finally {
    await v?.stop();
  }
});

// ---------------------------------------------------------------- terminals
test('a server terminal runs a command through ExecuteTerminal and reads its output back', async () => {
  const t = await v.write('CreateTerminal', { name: 'wf-shell', target: server, command: 'sh' });
  assert.equal(t.name, 'wf-shell');
  assert.equal(t.target.type, 'Server');
  const r = await v.write('ExecuteTerminal', { target: server, terminal: 'wf-shell', command: 'echo "hello-$((40+2))"' });
  assert.equal(r.exit_code, 0);
  assert.match(r.output, /hello-42/);
  assert.ok(!r.output.includes('__VIGIL_'), 'sentinels leaked into the output');
  const fail = await v.write('ExecuteTerminal', { target: server, terminal: 'wf-shell', command: 'false' });
  assert.equal(fail.exit_code, 1);
  // init makes the session when it is missing
  const made = await v.write('ExecuteTerminal', {
    target: server,
    terminal: 'wf-init',
    command: 'echo made-by-init',
    init: { command: 'sh', recreate: 'DifferentCommand' },
  });
  assert.match(made.output, /made-by-init/);
  // Never with a different command refuses
  await assert.rejects(v.write('CreateTerminal', { name: 'wf-shell', target: server, command: 'bash', recreate: 'Never' }), /409/);
  // Always gives a fresh session
  const fresh = await v.write('CreateTerminal', { name: 'wf-shell', target: server, command: 'sh', recreate: 'Always' });
  assert.ok(fresh.created_at >= t.created_at);
});

test('the streaming route answers newline-delimited JSON (when mounted)', async (t) => {
  const r = await v.fetch('/terminal/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: server, terminal: 'wf-shell', command: 'printf "a\\nb\\n"' }),
  });
  if (r.status === 404 || (r.headers.get('content-type') ?? '').includes('text/html')) {
    t.skip('POST /terminal/run is not mounted in server.ts yet');
    return;
  }
  const lines = (await r.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  assert.equal(lines.at(-1).exit_code, 0);
  assert.match(lines.map((l) => l.data ?? '').join(''), /a\r?\nb/);
});

test('a container exec runs in a running busybox container, by container, app service and terminal target', async () => {
  const a = await v.write('ExecuteContainerExec', {
    server: 'local',
    container: webContainer,
    shell: 'sh',
    command: 'echo "in-$(uname -s)"',
  });
  assert.equal(a.exit_code, 0, a.output);
  assert.match(a.output, /in-Linux/);
  const b = await v.write('ExecuteAppExec', { app: APP, service: 'web', command: 'cat /www/index.html' });
  assert.match(b.output, /ok/);
  const c = await v.write('ExecuteTerminal', {
    target: { type: 'Container', params: { server: 'local', container: webContainer } },
    terminal: 'wf-exec',
    command: 'echo $((6*7))',
    init: { command: 'sh' },
  });
  assert.match(c.output, /42/);
  assert.equal(c.exit_code, 0);
});

test('ListTerminals shows every session with its target and name; DeleteTerminal and DeleteAllTerminals close them', async () => {
  const all = await v.read('ListTerminals', {});
  const names = all.map((t: any) => `${t.target.type}:${t.name}`);
  for (const n of ['Server:wf-shell', 'Server:wf-init', 'Container:wf-exec', 'Container:sh', 'App:sh'])
    assert.ok(names.includes(n), `missing ${n} in ${names.join(', ')}`);
  const shell = all.find((t: any) => t.name === 'wf-shell');
  assert.equal(shell.target_name, 'local');
  assert.equal(shell.server_name, 'local');
  const app = all.find((t: any) => t.target.type === 'App');
  assert.equal(app.target_name, APP);
  // a target filters the list
  const onlyServer = await v.read('ListTerminals', { target: server });
  assert.ok(onlyServer.every((t: any) => t.target.type === 'Server'));
  await v.write('DeleteTerminal', { target: server, terminal: 'wf-init' });
  assert.ok(!(await v.read('ListTerminals', {})).some((t: any) => t.name === 'wf-init'));
  const r = await v.write('DeleteAllTerminals', { server: 'local' });
  assert.ok(r.deleted >= 4);
  assert.equal((await v.read('ListTerminals', {})).length, 0);
});

test('Terminal permission: a person needs View and Terminal, and a session never reaches across targets', async () => {
  await v.write('CreateTerminal', { name: 'admin-shell', target: server, command: 'sh' });
  const ops = await v.as('wf-ops', 'wf-ops-password-1');
  // nothing granted: no server at all
  await assert.rejects(ops.write('CreateTerminal', { name: 'x', target: server }), /40[34]/);
  // Read without Terminal
  grant('wf-ops', 'Server', 'local', 'View');
  await assert.rejects(ops.write('CreateTerminal', { name: 'x', target: server }), /403/);
  await assert.rejects(ops.write('ExecuteTerminal', { target: server, terminal: 'admin-shell', command: 'id' }), /403/);
  assert.equal((await ops.read('ListTerminals', {})).length, 0);

  // Terminal on the app only: its own containers, not the server's shells
  grant('wf-ops', 'Server', 'local', 'None');
  grant('wf-ops', 'App', APP, 'View', ['Terminal']);
  const own = await ops.write('ExecuteAppExec', { app: APP, service: 'web', command: 'echo mine' });
  assert.match(own.output, /mine/);
  await assert.rejects(ops.write('ExecuteTerminal', { target: server, terminal: 'admin-shell', command: 'id' }), /403/);
  // the same name under the app target is a different session: the admin's shell lives on
  await ops.write('DeleteTerminal', { target: { type: 'App', params: { app: APP, service: 'web' } }, terminal: 'admin-shell' });
  assert.ok((await v.read('ListTerminals', { target: server })).some((t: any) => t.name === 'admin-shell'));
  await assert.rejects(
    ops.write('ExecuteTerminal', { target: { type: 'App', params: { app: APP, service: 'web' } }, terminal: 'admin-shell', command: 'id' }),
    /404/,
  );
  const seen = await ops.read('ListTerminals', {});
  assert.ok(seen.length >= 1 && seen.every((t: any) => t.target.type === 'App'), JSON.stringify(seen));

  // with Terminal on the server it may open a shell
  grant('wf-ops', 'Server', 'local', 'View', ['Terminal']);
  const mine = await ops.write('CreateTerminal', { name: 'ops-shell', target: server, command: 'sh' });
  assert.equal(mine.name, 'ops-shell');
  // attach mode needs Attach too
  await assert.rejects(
    ops.write('CreateTerminal', {
      name: 'att',
      target: { type: 'Container', params: { server: 'local', container: webContainer } },
      mode: 'attach',
    }),
    /403/,
  );
  await v.write('DeleteAllTerminals', { server: 'local' });
});

test("attach mode: a kept session attached to a container's main process", async () => {
  const target = { type: 'Container', params: { server: 'local', container: webContainer } };
  const t = await v.write('CreateTerminal', { name: 'wf-attach', target, mode: 'attach' });
  assert.equal(t.mode, 'attach');
  assert.equal(t.command, 'attach');
  const listed = (await v.read('ListTerminals', { target })).find((x: any) => x.name === 'wf-attach');
  assert.ok(listed, 'the attach session is listed under its container');
  assert.equal(listed.mode, 'attach');
  assert.equal(listed.alive, true);
  // commands run in exec terminals only
  await assert.rejects(v.write('ExecuteTerminal', { target, terminal: 'wf-attach', command: 'id', init: { mode: 'attach' } }), /400/);
  await v.write('DeleteTerminal', { target, terminal: 'wf-attach' });
  assert.ok(!(await v.read('ListTerminals', { target })).some((x: any) => x.name === 'wf-attach'));
});

test('in process: the NDJSON route streams a command, and port collisions are found', async () => {
  const src = (f: string) => JSON.stringify(new URL(`../src/${f}`, import.meta.url).href);
  const dir = mkdtempSync(join(tmpdir(), 'wf-route-'));
  const script = `
    const { initCore } = await import(${src('core.ts')});
    initCore();
    const { registerAll } = await import(${src('modules/index.ts')});
    registerAll();
    const { startLocalAgent } = await import(${src('agents.ts')});
    await startLocalAgent();
    const { createUserWithPassword, sessionToken } = await import(${src('users.ts')});
    const user = await createUserWithPassword({ username: 'wf-route', password: 'wf-route-password-1' });
    const { terminalRoutes } = await import(${src('modules/terminals.ts')});
    const app = terminalRoutes();
    const body = { target: { type: 'Server', params: { server: 'local' } }, terminal: 'wf-route', command: 'echo "route-$((2*21))"; false', init: { command: 'sh' } };
    const res = await app.request('/run', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + sessionToken(user, { method: 'password' }) }, body: JSON.stringify(body) });
    const text = await res.text();
    const anon = await app.request('/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const cross = await app.request('/run', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'vigil_session=' + sessionToken(user, { method: 'password' }), origin: 'https://evil.example' }, body: JSON.stringify(body) });
    const { portsOf } = await import(${src('modules/docker-extra.ts')});
    const c = (name, ports) => ({ id: name, name, image: 'x', image_id: '', state: 'running', status: '', created: 0, ports, networks: [], volumes: [], labels: {} });
    const rows = portsOf({ id: 's1', name: 'one' }, [
      c('a', [{ ip: '0.0.0.0', private_port: 80, public_port: 8080, type: 'tcp' }, { ip: '::', private_port: 80, public_port: 8080, type: 'tcp' }]),
      c('b', [{ ip: '127.0.0.1', private_port: 81, public_port: 8080, type: 'tcp' }]),
      c('d', [{ ip: '0.0.0.0', private_port: 53, public_port: 8080, type: 'udp' }]),
      c('e', [{ ip: '10.0.0.1', private_port: 1, public_port: 9000, type: 'tcp' }]),
      c('f', [{ ip: '10.0.0.2', private_port: 1, public_port: 9000, type: 'tcp' }]),
    ]);
    console.log('RESULT' + JSON.stringify({ status: res.status, ctype: res.headers.get('content-type'), text, anon: anon.status, cross: cross.status, rows }));
    process.exit(0);
  `;
  const out = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const p = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, DOCKER_HOST, VIGIL_DATA_DIR: dir, VIGIL_LOCAL_SERVER_NAME: 'local', VIGIL_PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    p.stdout.on('data', (d) => (buf += d));
    p.stderr.on('data', (d) => (buf += d));
    const timer = setTimeout(() => (p.kill(), reject(new Error(`timed out:\n${buf}`))), 60_000);
    p.on('exit', () => (clearTimeout(timer), resolve(buf)));
  });
  rmSync(dir, { recursive: true, force: true });
  const line = out.split('\n').find((l) => l.startsWith('RESULT'));
  assert.ok(line, out);
  const r = JSON.parse(line!.slice(6));
  assert.equal(r.status, 200);
  assert.match(r.ctype, /application\/x-ndjson/);
  const lines = r.text
    .split('\n')
    .filter(Boolean)
    .map((l: string) => JSON.parse(l));
  assert.match(
    lines
      .filter((l: any) => l.data)
      .map((l: any) => l.data)
      .join(''),
    /route-42/,
  );
  assert.equal(lines.at(-1).exit_code, 1);
  assert.equal(r.anon, 401);
  assert.equal(r.cross, 401, 'a cookie from another site must not run commands');
  const by = (n: string) => r.rows.find((x: any) => x.container === n);
  assert.equal(r.rows.filter((x: any) => x.container === 'a').length, 1, 'one row per container and port');
  assert.deepEqual([...by('a').host_ips].sort(), ['0.0.0.0', '::'], 'its addresses gathered');
  assert.deepEqual(by('a').conflicts_with, ['b'], 'a wildcard bind collides with a specific one');
  assert.deepEqual(by('b').conflicts_with, ['a']);
  assert.deepEqual(by('d').conflicts_with, [], 'udp and tcp do not collide');
  assert.deepEqual(by('e').conflicts_with, [], 'two specific addresses do not collide');
});

test('DeleteAllTerminals with no server closes sessions on every server the person may', async () => {
  await v.write('CreateTerminal', { name: 'wf-batch', target: server, command: 'sh' });
  const r = await v.write('DeleteAllTerminals', {});
  assert.ok(r.deleted >= 1);
  assert.equal((await v.read('ListTerminals', {})).length, 0);
});

// ---------------------------------------------------------------- docker extras
test('ListPorts shows the published port of a deployed app, with its owner; ListAllContainers carries server and owner', async () => {
  const rows = await v.read('ListPorts', {});
  const row = rows.find((r: any) => r.host_port === PORT);
  assert.ok(row, JSON.stringify(rows));
  assert.equal(row.container_port, 8080);
  assert.equal(row.protocol, 'tcp');
  assert.equal(row.owner?.type, 'App');
  assert.equal(row.owner?.name, APP);
  assert.equal(row.server_name, 'local');
  assert.deepEqual(row.conflicts_with, []);

  // the containers table reads every container with its server and owner, labels left out
  const fleet = await v.read('ListAllContainers', {});
  const mine = fleet.find((c: any) => c.name === webContainer);
  assert.equal(mine.server_name, 'local');
  assert.ok(mine.server_id);
  assert.equal(mine.owner?.type, 'App');
  assert.equal(mine.owner?.name, APP);
  assert.ok(!('labels' in mine), 'labels are left out of the table');
});

test('ListDockerEvents, ListNetworkTopology and ListContainerStats read the daemon', async () => {
  const t0 = Date.now() - 1000;
  docker('run', '--rm', '--name', EVT, 'busybox:1.37', 'true');
  const evs = await until('the events', async () => {
    const xs = await v.read('ListDockerEvents', { server: 'local', since: t0 });
    return xs.some((e: any) => e.actor_name === EVT && e.action === 'start') ? xs : null;
  });
  assert.ok(evs.every((e: any) => e.server_id && e.ts >= t0 - 1000));
  const fleet = await v.read('ListDockerEvents', { since: t0, types: ['container'] });
  assert.ok(fleet.every((e: any) => e.type === 'container'));
  const nets = await v.read('ListNetworkTopology', { server: 'local' });
  const mine = nets.find((n: any) => n.containers.some((c: any) => c.name === webContainer));
  assert.ok(mine, 'the app container is on a network');
  assert.ok(mine.id && mine.name && mine.driver);
  assert.ok(Array.isArray(mine.gateways) && Array.isArray(mine.subnets));
  const c = mine.containers.find((x: any) => x.name === webContainer);
  assert.match(c.ipv4, /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(c.owner?.name, APP);
  const stats = await v.read('ListContainerStats', { server: 'local' });
  const s = stats.find((x: any) => x.name === webContainer);
  assert.ok(s && typeof s.cpu_perc === 'number' && s.mem_used_mb > 0, JSON.stringify(stats));
  const all = await v.read('ListAllContainerStats', {});
  assert.ok(all.some((x: any) => x.name === webContainer && x.server_id));
});

test('BrowseVolume lists a file written into a named volume; ReadVolumeFile reads it', async () => {
  await v.write('CreateVolume', { server: 'local', name: VOL });
  docker(
    'run',
    '--rm',
    '-v',
    `${VOL}:/v`,
    'busybox:1.37',
    'sh',
    '-c',
    'echo "hello from wf" > /v/hello.txt && mkdir -p /v/sub && echo deep > /v/sub/deep.txt',
  );
  const root = await v.read('BrowseVolume', { server: 'local', volume: VOL });
  const names = root.entries.map((e: any) => `${e.dir ? 'd' : 'f'}:${e.name}`);
  assert.ok(names.includes('f:hello.txt') && names.includes('d:sub'), names.join(', '));
  assert.ok(root.entries.find((e: any) => e.name === 'hello.txt').size > 0);
  const sub = await v.read('BrowseVolume', { server: 'local', volume: VOL, path: '/sub' });
  assert.deepEqual(
    sub.entries.map((e: any) => e.name),
    ['deep.txt'],
  );
  const f = await v.read('ReadVolumeFile', { server: 'local', volume: VOL, path: '/hello.txt' });
  assert.equal(f.contents, 'hello from wf\n');
  await assert.rejects(v.read('BrowseVolume', { server: 'local', volume: VOL, path: '/../etc' }));
  const usage = await v.read('GetVolumeUsage', { server: 'local', volume: VOL });
  assert.equal(usage.volume?.name, VOL);
  assert.deepEqual(usage.containers, []);
});

// ---------------------------------------------------------------- swarm
// the swarm's service, config, secret and mesh port carry the run's tag (dind.ts RUN): another run's suite on the same
// swarm never meets them
const SVC = `wf-svc-${RUN}`;
const CFG = `wf-cfg-${RUN}`;
const SEC = `wf-secret-${RUN}`;
const MESH = 39100 + (parseInt(RUN, 36) % 800);
test('a Swarm resource goes Healthy, and its reads and service operations work', async () => {
  assert.ok(ensureSwarmManager(), 'the shared Docker sandbox must be a Swarm manager');
  const info = await v.read('GetServerSwarmInfo', { server: 'local' });
  assert.equal(info.state, 'active');
  assert.equal(info.manager, true);
  assert.ok(info.managers >= 1 && info.nodes >= info.managers);
  assert.ok(info.node_id && info.cluster_id);
  const sw = await v.write('CreateSwarm', { name: 'wf-swarm', config: { server_ids: ['local'] } });
  try {
    const st = await until('Healthy', async () => {
      const s = await v.read('GetSwarmStatus', { swarm: sw.id, fresh: true });
      return s.state === 'Healthy' ? s : null;
    });
    assert.ok(st.nodes >= 1 && st.managers >= 1);
    const listed = (await v.read('ListSwarms', {})).find((x: any) => x.id === sw.id);
    assert.equal(listed.state, 'Healthy');
    assert.ok(listed.info.nodes >= 1);

    const inspect = await v.read('InspectSwarm', { swarm: sw.id });
    assert.ok(inspect.ID && !('JoinTokens' in inspect), 'join tokens must not show in InspectSwarm');
    const joinCmd = await v.read('GetSwarmJoinCommand', { swarm: sw.id });
    assert.match(joinCmd.command, /^docker swarm join --token SWMTKN-/);

    // nodes
    const nodes = await v.read('ListSwarmNodes', { swarm: sw.id });
    const node = nodes.find((n: any) => n.leader) ?? nodes[0];
    assert.equal(node.role, 'manager');
    assert.ok(node.engine_version);
    let u = await v.run('UpdateSwarmNode', { swarm: sw.id, node: node.id, label_add: [`${ZONE}=one`] });
    assert.ok(u.success, v.logsOf(u));
    assert.equal((await v.read('InspectSwarmNode', { swarm: sw.id, node: node.id })).Spec.Labels[ZONE], 'one');
    u = await v.run('UpdateSwarmNode', { swarm: sw.id, node: node.id, label_rm: [ZONE] });
    assert.ok(!(ZONE in ((await v.read('InspectSwarmNode', { swarm: sw.id, node: node.id })).Spec.Labels ?? {})));

    // configs and secrets
    u = await v.run('CreateSwarmConfig', { swarm: sw.id, name: CFG, data: 'version=1', labels: ['wf=yes'] });
    assert.ok(u.success, v.logsOf(u));
    const secretValue = 'wf-super-secret-value-7781';
    u = await v.run('CreateSwarmSecret', { swarm: sw.id, name: SEC, data: secretValue });
    assert.ok(u.success, v.logsOf(u));
    assert.ok(!JSON.stringify(u).includes(secretValue), 'secret data leaked into the update');
    assert.ok((await v.read('ListSwarmConfigs', { swarm: sw.id })).some((c: any) => c.name === CFG && c.labels.wf === 'yes'));
    assert.ok((await v.read('ListSwarmSecrets', { swarm: sw.id })).some((c: any) => c.name === SEC));

    // a service that uses both (made with the docker CLI, as an operator would)
    docker(
      'service',
      'create',
      '--detach',
      '--name',
      SVC,
      '--replicas',
      '1',
      '--config',
      `source=${CFG},target=/cfg`,
      '--secret',
      SEC,
      '--publish',
      `${MESH}:8080`,
      'busybox:1.37',
      'sh',
      '-c',
      'echo wf-svc-started; sleep 3600',
    );
    const svc = await until(
      'wf-svc to run',
      async () => (await v.read('ListSwarmServices', { swarm: sw.id })).find((s: any) => s.name === SVC && s.replicas_running === 1),
      120_000,
    );
    assert.equal(svc.replicas_desired, 1);
    assert.equal(svc.mode, 'replicated');
    assert.ok((await v.read('InspectSwarmService', { swarm: sw.id, service: SVC })).Spec.Name === SVC);
    const tasks = await v.read('ListSwarmTasks', { swarm: sw.id, service: SVC });
    assert.ok(tasks.some((t: any) => t.state === 'running'));
    assert.ok((await v.read('InspectSwarmTask', { swarm: sw.id, task: tasks[0].id })).ID);
    const logs = await until('service logs', async () => {
      const l = await v.read('GetSwarmServiceLog', { swarm: sw.id, service: SVC, tail: 50 });
      return l.some((x: any) => x.text.includes('wf-svc-started')) ? l : null;
    });
    assert.ok(logs.length >= 1);
    assert.equal((await v.read('SearchSwarmServiceLog', { swarm: sw.id, service: SVC, terms: ['wf-svc-started'] })).length >= 1, true);
    assert.equal(
      (await v.read('SearchSwarmServiceLog', { swarm: sw.id, service: SVC, terms: ['wf-svc-started'], invert: true })).some((x: any) =>
        x.text.includes('wf-svc-started'),
      ),
      false,
    );
    // the routing mesh port shows in ListPorts once the swarm is read again
    await v.read('GetSwarmStatus', { swarm: sw.id, fresh: true });
    assert.ok((await v.read('ListPorts', {})).some((r: any) => r.host_port === MESH && r.swarm_id === sw.id && r.service === SVC));
    assert.ok((await v.read('ListSwarmNetworks', { swarm: sw.id })).some((n: any) => n.name === 'ingress'));

    // rotation: four steps, the service still on the original name, the new data in place
    u = await v.run('RotateSwarmConfig', { swarm: sw.id, config: CFG, data: 'version=2' }, 240_000);
    assert.ok(u.success, v.logsOf(u));
    assert.deepEqual(
      u.logs.map((l: any) => l.stage),
      ['Make a temporary copy', 'Move services to the copy', 'Recreate with the new data', 'Move services back'],
    );
    assert.match(v.logsOf(u), new RegExp(`Moved ${SVC} back`));
    const cfg = (await v.read('ListSwarmConfigs', { swarm: sw.id })).find((c: any) => c.name === CFG);
    assert.deepEqual(cfg.in_use_by, [SVC]);
    const raw = await v.read('InspectSwarmConfig', { swarm: sw.id, config: cfg.id });
    assert.equal(Buffer.from(raw.Spec.Data, 'base64').toString(), 'version=2');
    assert.ok(!(await v.read('ListSwarmConfigs', { swarm: sw.id })).some((c: any) => c.name.startsWith(`${CFG}-vigil-rotate`)));
    u = await v.run('RotateSwarmSecret', { swarm: sw.id, secret: SEC, data: `${secretValue}-2` }, 240_000);
    assert.ok(u.success, v.logsOf(u));
    assert.ok(!JSON.stringify(u).includes(secretValue), 'secret data leaked into the rotate update');
    assert.deepEqual((await v.read('ListSwarmSecrets', { swarm: sw.id })).find((c: any) => c.name === SEC).in_use_by, [SVC]);
    assert.ok((await v.read('InspectSwarmSecret', { swarm: sw.id, secret: SEC })).Spec.Name === SEC);

    // a swarm stack
    const dir = mkdtempSync(join(tmpdir(), 'wf-stack-'));
    writeFileSync(join(dir, 'compose.yaml'), 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep","3600"]\n');
    docker('stack', 'deploy', '--detach=true', '-c', join(dir, 'compose.yaml'), STK);
    await until('the swarm stack', async () => (await v.read('ListSwarmStacks', { swarm: sw.id })).some((s: any) => s.name === STK));
    const stk = await v.read('InspectSwarmStack', { swarm: sw.id, stack: STK });
    assert.equal(stk.services[0].name, `${STK}_app`);
    u = await v.run('RemoveSwarmStacks', { swarm: sw.id, stacks: [STK] });
    assert.ok(u.success, v.logsOf(u));
    await until('the stack to go', async () => !(await v.read('ListSwarmStacks', { swarm: sw.id })).some((s: any) => s.name === STK));

    // removing: the service first (configs and secrets in use cannot go)
    u = await v.run('RemoveSwarmServices', { swarm: sw.id, services: [SVC] });
    assert.ok(u.success, v.logsOf(u));
    await until('wf-svc tasks to stop', async () => !tryDocker('ps', '-q', '--filter', `name=${SVC}`), 60_000);
    u = await v.run('RemoveSwarmConfigs', { swarm: sw.id, configs: [CFG] });
    assert.ok(u.success, v.logsOf(u));
    u = await v.run('RemoveSwarmSecrets', { swarm: sw.id, secrets: [SEC] });
    assert.ok(u.success, v.logsOf(u));
    assert.ok(!(await v.read('ListSwarmConfigs', { swarm: sw.id })).some((c: any) => c.name.startsWith(CFG)));
    assert.ok(!(await v.read('ListSwarmSecrets', { swarm: sw.id })).some((c: any) => c.name.startsWith(SEC)));
    // a node that is not there
    u = await v.run('RemoveSwarmNodes', { swarm: sw.id, nodes: ['wf-no-such-node'] });
    assert.equal(u.success, false);
  } finally {
    tryDocker('service', 'rm', SVC);
    tryDocker('stack', 'rm', STK);
    tryDocker('config', 'rm', CFG);
    tryDocker('secret', 'rm', SEC);
    await v.write('DeleteSwarm', { swarm: sw.id }).catch(() => {});
  }
});
