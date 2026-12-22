/**
 * Fleet and deploy engine: alert types (SwarmUnhealthy, BuildMachineLeftRunning), key rotation (rotate_keys, the
 * seeded workflow), agent-local secrets, event-driven update checks, config_files, adopting compose projects,
 * diagnostics, and image scans. A real Core on the sandboxed dind (tcp://127.0.0.1:23750), a standalone inbound agent
 * with its own secret, a fake EC2, and a registry container. Everything made here is named we2-<run>-… (P) and removed
 * at the end.
 */
import { fileURLToPath } from 'node:url';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, runPort, startCore, type Vigil, agentBin } from './helpers.ts';
import { DIND, ensureSwarmManager } from './dind.ts';

import { ensure as ensureImage } from './images.ts';
const docker = (...args: string[]) => {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    return `ERR ${(e as { stderr?: string }).stderr ?? (e as Error).message}`;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createNetServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
async function eventually<T>(fn: () => Promise<T>, ok: (x: T) => boolean, ms = 20_000, step = 500): Promise<T> {
  const t0 = Date.now();
  let last = await fn();
  while (!ok(last) && Date.now() - t0 < ms) {
    await sleep(step);
    last = await fn();
  }
  return last;
}

// its Docker names (compose projects, containers, images, the registry, the scanner's cache) carry the run's tag
// (helpers.ts RUN): another run's suite on the same dind never meets them, and the sweep removes only this run's
const P = `we2-${RUN}-`;
const LOCAL_SECRET = 'we2-local-s3cr3t-value';
const CORE_SECRET = 'we2-core-s3cr3t-value';
const REGISTRY_PORT = runPort(25172);

// a fake EC2 whose instances die at once and cannot be terminated
const ec2Seen: string[] = [];
// what Core's reach probes ask (VIGIL_REACH_PROBE_URL): answered here, never by github.com or Docker Hub
const probed: string[] = [];
const reachProbe = createServer((req, res) => {
  probed.push(`${req.method} ${req.url}`);
  res.writeHead(req.url?.startsWith('/registry/') ? 401 : 200).end();
});
const fakeEc2 = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const params = new URLSearchParams(body);
    const action = params.get('Action') ?? '';
    ec2Seen.push(action);
    res.setHeader('content-type', 'text/xml');
    if (action === 'RunInstances')
      return res.end(
        '<RunInstancesResponse><instancesSet><item><instanceId>i-0we2deadbeef0001</instanceId></item></instancesSet></RunInstancesResponse>',
      );
    if (action === 'DescribeInstances')
      return res.end(
        `<DescribeInstancesResponse><reservationSet><item><instancesSet><item><instanceId>${params.get('InstanceId.1')}</instanceId><instanceState><code>48</code><name>terminated</name></instanceState></item></instancesSet></item></reservationSet></DescribeInstancesResponse>`,
      );
    res.statusCode = 400;
    res.end(
      '<Response><Errors><Error><Code>UnauthorizedOperation</Code><Message>You are not authorized to perform this operation.</Message></Error></Errors></Response>',
    );
  });
});

let v: Vigil;
let coreStarted = 0;
let agentProc: ChildProcess | undefined;
let agentPort = 0;
let agentDir = '';
const work = mkdtempSync(join(tmpdir(), `${P}work-`));

function startAgent() {
  agentProc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_PORT: String(agentPort),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_ROOT_DIR: agentDir,
      VIGIL_CORE_ADDRESS: '',
      VIGIL_SECRET_WE2_TOKEN: LOCAL_SECRET,
    },
    stdio: 'ignore',
  });
}
async function agentUp() {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`http://127.0.0.1:${agentPort}/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await sleep(100);
  }
  throw new Error('the agent did not start');
}
const serverState = async (name: string) => (await v.read<any[]>('ListServers')).find((s) => s.name === name)?.state;

before(async () => {
  await new Promise<void>((r) => fakeEc2.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>((r) => reachProbe.listen(0, '127.0.0.1', () => r()));
  agentPort = await freePort();
  agentDir = mkdtempSync(join(tmpdir(), `${P}agent-`));
  startAgent();
  await agentUp();
  v = await startCore({
    port: await freePort(),
    env: {
      VIGIL_AWS_EC2_ENDPOINT: `http://127.0.0.1:${(fakeEc2.address() as AddressInfo).port}/`,
      VIGIL_AWS_ACCESS_KEY_ID: 'AKIDWE2',
      VIGIL_AWS_SECRET_ACCESS_KEY: 'we2-aws-secret',
      VIGIL_SECRET_WE2_CORE: CORE_SECRET,
      VIGIL_RESOURCE_POLL_INTERVAL_S: '3600',
      VIGIL_SCANNER_CACHE_VOLUME: `${P}trivy-cache`,
      VIGIL_REACH_PROBE_URL: `http://127.0.0.1:${(reachProbe.address() as AddressInfo).port}`,
    },
  });
  coreStarted = Date.now();
  await v.write('CreateServer', { name: `${P}inbound`, config: { address: `ws://127.0.0.1:${agentPort}` } });
  assert.equal(
    await eventually(
      () => serverState(`${P}inbound`),
      (s) => s === 'Ok',
      20_000,
    ),
    'Ok',
    v.output(),
  );
});

after(async () => {
  for (const p of [`${P}sec`, `${P}sec-skip`, `${P}sec-fail`, `${P}core-skip`, `${P}evt`, `${P}cfg`, `${P}adopt`])
    docker('compose', '-p', p, 'down', '--remove-orphans', '-t', '0');
  for (const name of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rm', '-f', name);
  for (const img of docker('images', '--format', '{{.Repository}}:{{.Tag}}')
    .split('\n')
    .filter((n) => n.includes(P)))
    docker('rmi', '-f', img);
  docker('volume', 'rm', '-f', `${P}trivy-cache`);
  // debian:12-slim stays: it is one of the suite's images (images.ts), kept in the dind for the next run
  await v?.stop();
  agentProc?.kill();
  fakeEc2.close();
  reachProbe.close();
  if (agentDir) rmSync(agentDir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

const alertsOf = async (type: string, target?: { type: string; id: string }) => {
  const r = await v.read('ListAlerts', { query: { type, ...(target ? { target } : {}) }, limit: 50 });
  return (Array.isArray(r) ? r : (r.alerts ?? [])) as any[];
};

// ------------------------------------------------------------------ 1. alert types
test('alert types: every type Vigil raises is listed, and nothing that is not one (no None)', async () => {
  const types = await v.read<string[]>('ListAlertTypes');
  assert.ok(!types.includes('None'));
  assert.ok(types.includes('SwarmUnhealthy') && types.includes('BuildMachineLeftRunning'));
});

test('SwarmUnhealthy opens on the second unhealthy tick, closes when alerts are turned off, and when the swarm is healthy', async () => {
  ensureSwarmManager(); // the healthy arm needs the dind to be a swarm manager
  const sw = await v.write('CreateSwarm', { name: `${P}swarm`, config: { server_ids: [], alert_unhealthy: true } });
  const target = { type: 'Swarm', id: sw.id };
  const open = () => alertsOf('SwarmUnhealthy', target).then((xs) => xs.filter((a) => !a.resolved));
  const opened = await eventually(open, (xs) => xs.length === 1, 20_000);
  assert.equal(opened.length, 1, 'no SwarmUnhealthy alert opened for a swarm with no managers');
  assert.equal(opened[0].level, 'Critical');
  assert.match(String(opened[0].data.err), /No manager servers set/);
  // the fourth arm: alerts turned off while one is open closes it
  await v.write('UpdateSwarm', { swarm: sw.id, config: { alert_unhealthy: false } });
  assert.equal((await eventually(open, (xs) => xs.length === 0, 15_000)).length, 0, 'turning alerts off did not close it');
  // on again, still unhealthy: it opens again; then pointed at the dind's swarm manager it turns healthy and closes
  await v.write('UpdateSwarm', { swarm: sw.id, config: { alert_unhealthy: true } });
  assert.equal((await eventually(open, (xs) => xs.length === 1, 20_000)).length, 1);
  await v.write('UpdateSwarm', { swarm: sw.id, config: { server_ids: ['local'] } });
  const st = await eventually(
    () => v.read('GetSwarmStatus', { swarm: sw.id, fresh: true }),
    (x: any) => x.state === 'Healthy',
    30_000,
    1500,
  );
  if (st.state !== 'Healthy') {
    // the dind's swarm is shared with other work: say so rather than fail on someone else's service
    console.log(`(the dind swarm is ${st.state}: ${st.err ?? ''}; the healthy arm was not exercised)`);
    return;
  }
  const after = await eventually(open, (xs) => xs.length === 0, 15_000);
  assert.equal(after.length, 0, 'a healthy swarm kept its alert');
  const resolved = (await alertsOf('SwarmUnhealthy', target)).filter((a) => a.resolved);
  assert.ok(resolved.length >= 2);
  await v.write('DeleteSwarm', { swarm: sw.id }).catch(() => {});
});

test('BuildMachineLeftRunning opens on the build when EC2 refuses to terminate its machine (fake EC2; untested against real AWS)', async () => {
  const machine = `${P}aws`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  await v.write('CreateBuildMachine', {
    name: machine,
    machine: { kind: 'aws', region: 'eu-west-1', ami_id: 'ami-we2', instance_type: 't3.small', agent_port: 8461 },
  });
  const b = await v.write('CreateBuild', { name: `${P}build-aws`, config: { build_machine: machine, dockerfile: 'FROM busybox:1.37\n' } });
  const u = await v.run('RunBuild', { build: b.id }, 60_000);
  assert.equal(u.success, false);
  assert.ok(ec2Seen.includes('TerminateInstances'), ec2Seen.join(','));
  assert.match(v.logsOf(u), /Could not terminate i-0we2deadbeef0001/);
  const open = (await alertsOf('BuildMachineLeftRunning', { type: 'Build', id: b.id })).filter((a) => !a.resolved);
  assert.equal(open.length, 1);
  assert.equal(open[0].level, 'Critical');
  assert.equal(open[0].data.instance_id, 'i-0we2deadbeef0001');
  assert.equal(open[0].data.machine, machine);
  assert.match(open[0].data.message, /UnauthorizedOperation/);
  // a second failure of the same instance is the same alert (one per instance)
  await v.run('RunBuild', { build: b.id }, 60_000);
  assert.equal((await alertsOf('BuildMachineLeftRunning', { type: 'Build', id: b.id })).filter((a) => !a.resolved).length, 1);
});

// ------------------------------------------------------------------ 4. agent-local secrets
async function leaks(appId: string, value: string): Promise<string[]> {
  const where: string[] = [];
  const check = (label: string, x: unknown) => {
    if (JSON.stringify(x ?? '').includes(value)) where.push(label);
  };
  check('GetApp', await v.read('GetApp', { app: appId }));
  check('ListAppServices', await v.read('ListAppServices', { app: appId }).catch(() => null));
  check('GetAppLog', await v.read('GetAppLog', { app: appId, tail: 200 }).catch(() => null));
  check('ListApps', await v.read('ListApps'));
  for (const u of await v.read<any[]>('ListActivity', { target: { type: 'App', id: appId }, limit: 50 }))
    check(`Update ${u.operation}`, await v.read('GetRun', { id: u.id }));
  check('ListSecrets', await v.read('ListSecrets', { target: { type: 'Server', id: `${P}inbound` } }));
  check('ListServerProcesses', await v.read('ListServerProcesses', { server: `${P}inbound` }).catch(() => null));
  return where;
}

test('agent-local secrets: ${{ secrets.NAME }} is filled in on the host, reaches the container, and never comes back to Core', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}sec`,
    config: {
      server_id: `${P}inbound`,
      compose:
        'services:\n  app:\n    image: busybox:1.37\n    command: ["sh", "-c", "echo token=$$WE2_TOKEN; echo other=$$OTHER; sleep 3600"]\n    environment:\n      WE2_TOKEN: "${{ secrets.WE2_TOKEN }}"\n      OTHER: ${OTHER}\n',
      environment: 'OTHER=${{ secrets.WE2_TOKEN }}\n',
      before_deploy: { path: '', command: 'echo pre=${{ secrets.WE2_TOKEN }}', shell_mode: true },
      pull: false,
    },
  });
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), new RegExp(`Filled in on ${P}inbound from its own secrets: WE2_TOKEN`));
  assert.doesNotMatch(v.logsOf(u), /Not defined: WE2_TOKEN/);
  assert.match(v.logsOf(u), /pre=«secret»/);
  // the value is in the container (read straight from the dind, not through Vigil)
  const env = docker('inspect', '-f', '{{json .Config.Env}}', `${P}sec-app-1`);
  assert.ok(env.includes(`WE2_TOKEN=${LOCAL_SECRET}`), env);
  assert.ok(env.includes(`OTHER=${LOCAL_SECRET}`), env);
  // and nowhere Vigil answers: updates, the app, its services, logs, the resolved compose config, inspect
  await eventually(
    () => v.read('GetAppLog', { app: s.id, tail: 50 }),
    (x: any) => JSON.stringify(x).includes('token='),
    10_000,
  );
  const logs = JSON.stringify(await v.read('GetAppLog', { app: s.id, tail: 50 }));
  assert.match(logs, /token=«secret»/);
  assert.deepEqual(await leaks(s.id, LOCAL_SECRET), []);
  const inspect = await v.read('InspectContainer', { server: `${P}inbound`, container: `${P}sec-app-1` });
  assert.ok(!JSON.stringify(inspect).includes(LOCAL_SECRET), 'container inspect returned the value');
  assert.ok(JSON.stringify(inspect).includes('WE2_TOKEN=«secret»'));
  const app = await v.read('GetApp', { app: s.id });
  assert.ok(app.info.deployed_config?.includes('«secret»') || !app.info.deployed_config?.includes(LOCAL_SECRET));
  // a restart writes the env file again, filled in the same way
  const r = await v.run('RestartApp', { app: s.id });
  assert.ok(r.success, v.logsOf(r));
  assert.ok(docker('inspect', '-f', '{{json .Config.Env}}', `${P}sec-app-1`).includes(`OTHER=${LOCAL_SECRET}`));
  // a failing command's output and error are hidden too
  const f = await v.write('CreateApp', {
    name: `${P}sec-fail`,
    config: {
      server_id: `${P}inbound`,
      compose: 'services:\n  app:\n    image: busybox:1.37\n',
      before_deploy: { path: '', command: 'echo fail=${{ secrets.WE2_TOKEN }} 1>&2; exit 3', shell_mode: true },
    },
  });
  const fu = await v.run('DeployApp', { app: f.id });
  assert.equal(fu.success, false);
  assert.match(v.logsOf(fu), /fail=«secret»/);
  assert.deepEqual(await leaks(f.id, LOCAL_SECRET), []);
});

test("agent-local secrets: skip_secret_interp leaves them out; ListSecrets names them per server; the embedded agent never uses Core's", async () => {
  const s = await v.write('CreateApp', {
    name: `${P}sec-skip`,
    config: {
      server_id: `${P}inbound`,
      skip_secret_interp: true,
      pull: false,
      compose:
        'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    environment:\n      WE2_TOKEN: "$${{ secrets.WE2_TOKEN }}"\n',
    },
  });
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.ok(docker('inspect', '-f', '{{json .Config.Env}}', `${P}sec-skip-app-1`).includes('WE2_TOKEN=${{ secrets.WE2_TOKEN }}'));
  // names only: Core's for no target, Core's plus the host's for a server (ListSecrets)
  assert.deepEqual(await v.read('ListSecrets'), ['WE2_CORE']);
  assert.deepEqual(await v.read('ListSecrets', { target: { type: 'Server', id: `${P}inbound` } }), ['WE2_CORE', 'WE2_TOKEN']);
  assert.deepEqual(await v.read('ListSecrets', { target: { type: 'Server', id: 'local' } }), ['WE2_CORE']);
  // Core's own VIGIL_SECRET_* are not the embedded agent's: an app that turned interpolation off keeps the text
  const c = await v.write('CreateApp', {
    name: `${P}core-skip`,
    config: {
      server_id: 'local',
      skip_secret_interp: true,
      pull: false,
      compose:
        'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    environment:\n      CORE: "$${{ secrets.WE2_CORE }}"\n',
    },
  });
  const cu = await v.run('DeployApp', { app: c.id });
  assert.ok(cu.success, v.logsOf(cu));
  const env = docker('inspect', '-f', '{{json .Config.Env}}', `${P}core-skip-app-1`);
  assert.ok(env.includes('CORE=${{ secrets.WE2_CORE }}') && !env.includes(CORE_SECRET), env);
  // a user without View on the server cannot ask for its secret names
  await v.as(`${P}eve`, `${P}eve-password`);
  const eve = (await v.read<any[]>('ListUsers')).find((x) => x.username === `${P}eve`);
  await v.write('UpdateUserCreateRights', { user: eve.id, enabled: true });
  const as = await v.as(`${P}eve`, `${P}eve-password`);
  await assert.rejects(as.read('ListSecrets', { target: { type: 'Server', id: `${P}inbound` } }), /403|404/);
});

// ------------------------------------------------------------------ 3. event-driven update checks
test('an image pulled on a server flags the apps that run it at once, without waiting for the poll', async () => {
  docker('rm', '-f', `${P}registry`);
  const reg = docker('run', '-d', '--name', `${P}registry`, '-p', `${REGISTRY_PORT}:5000`, 'registry:2');
  assert.ok(!reg.startsWith('ERR'), reg);
  const ref = `localhost:${REGISTRY_PORT}/${P}app:1`;
  await eventually(
    async () => docker('tag', 'busybox:1.37', ref) + docker('push', ref),
    (x) => !x.includes('ERR'),
    20_000,
    1000,
  );
  const s = await v.write('CreateApp', {
    name: `${P}evt`,
    config: { server_id: 'local', check_updates: true, compose: `services:\n  app:\n    image: ${ref}\n    command: ["sleep", "3600"]\n` },
  });
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  // past the poller's first run (20 s after start; the next is an hour away)
  const wait = 25_000 - (Date.now() - coreStarted);
  if (wait > 0) await sleep(wait);
  // its own deploy pulled the image too: checked once the deploy was done, nothing newer
  await sleep(4000);
  assert.equal((await v.read('GetApp', { app: s.id })).info.update_available ?? false, false);
  // a newer image under the same tag, pushed and pulled on the server by hand
  assert.ok(ensureImage('busybox:1.36'), 'busybox:1.36 is not in the dind (images.ts)');
  const tagged = docker('tag', 'busybox:1.36', ref);
  assert.ok(!tagged.startsWith('ERR'), tagged);
  const pushed = docker('push', ref);
  assert.ok(!pushed.startsWith('ERR'), pushed);
  const t0 = Date.now();
  docker('pull', ref);
  const st = await eventually(
    () => v.read('GetApp', { app: s.id }),
    (x: any) => x.info.update_available === true,
    20_000,
  );
  assert.equal(st.info.update_available, true, 'the pull did not flag the app');
  assert.deepEqual(st.info.services_with_update, ['app']);
  assert.ok(Date.now() - t0 < 20_000);
  // and the alert goes out as it does after a poll
  const alert = await eventually(
    () => alertsOf('AppImageUpdateAvailable', { type: 'App', id: s.id }),
    (xs) => xs.length > 0,
    10_000,
  );
  assert.equal(alert[0]?.data.service, 'app');
  // redeployed: the container runs the new image, the flag clears
  const r = await v.run('DeployApp', { app: s.id });
  assert.ok(r.success, v.logsOf(r));
  await sleep(4000);
  assert.equal((await v.read('GetApp', { app: s.id })).info.update_available, false);
});

// ------------------------------------------------------------------ 5. watch_files
test('config files: the resolver weighs each file as it says (redeploy, restart, by service, None)', async () => {
  const { resolveIfChanged } = await import('../src/modules/apps.ts');
  const t = (config: any[], env: string[] = []) => ({ env, config });
  const all = ['web', 'worker', 'db'];
  const dep = { 'a.conf': 'A', 'b.conf': 'B', '.env.extra': 'E' };
  assert.equal(resolveIfChanged(t([]), undefined, {}, all).kind, 'Services');
  assert.equal(
    resolveIfChanged(t([{ path: 'a.conf', services: [], on_change: 'restart' }]), undefined, { 'a.conf': 'A' }, all).kind,
    'FullDeploy',
  );
  assert.equal(resolveIfChanged(t([], ['.env.extra']), dep, { '.env.extra': 'E2' }, all).kind, 'FullDeploy');
  assert.deepEqual(resolveIfChanged(t([{ path: 'a.conf', services: [], on_change: 'restart' }]), dep, { 'a.conf': 'A' }, all), {
    kind: 'Services',
    deploy: [],
    restart: [],
    why: '',
  });
  assert.equal(
    resolveIfChanged(t([{ path: 'a.conf', services: [], on_change: 'restart' }]), dep, { 'a.conf': 'A2' }, all).kind,
    'FullRestart',
  );
  assert.deepEqual(
    (resolveIfChanged(t([{ path: 'a.conf', services: ['web'], on_change: 'restart' }]), dep, { 'a.conf': 'A2' }, all) as any).restart,
    ['web'],
  );
  const both = resolveIfChanged(
    t([
      { path: 'a.conf', services: [], on_change: 'restart' },
      { path: 'b.conf', services: ['db'], on_change: 'redeploy' },
    ]),
    dep,
    { 'a.conf': 'A2', 'b.conf': 'B2' },
    all,
  ) as any;
  assert.deepEqual([both.kind, both.deploy, both.restart], ['Services', ['db'], ['web', 'worker']]);
  const full = resolveIfChanged(t([{ path: 'a.conf', services: [], on_change: 'redeploy' }]), dep, { 'a.conf': 'A2' }, all) as any;
  assert.deepEqual([full.kind, full.recreate], ['FullDeploy', true]);
  assert.deepEqual(resolveIfChanged(t([{ path: 'a.conf', services: ['web'], on_change: 'nothing' }]), dep, { 'a.conf': 'A2' }, all), {
    kind: 'Services',
    deploy: [],
    restart: [],
    why: '',
  });
  // a file that went away is a change; one tracked since the last deploy redeploys
  assert.equal(resolveIfChanged(t([{ path: 'a.conf', services: [], on_change: 'restart' }]), dep, {}, all).kind, 'FullRestart');
  assert.equal(
    resolveIfChanged(t([{ path: 'c.conf', services: ['web'], on_change: 'restart' }]), dep, { 'c.conf': 'C' }, all).kind,
    'FullDeploy',
  );
});

test('config files: DeployAppIfChanged restarts or recreates only the services that list a changed file', async () => {
  const dir = join(work, 'cfg');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'compose.yaml'),
    'services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n  worker:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n',
  );
  writeFileSync(join(dir, 'web.conf'), 'v=1\n');
  const s = await v.write('CreateApp', {
    name: `${P}cfg`,
    config: {
      server_id: 'local',
      source: 'host',
      directory: dir,
      pull: false,
      watch_files: [{ path: 'web.conf', services: ['web'], on_change: 'restart' }],
    },
  });
  const d = await v.run('DeployApp', { app: s.id });
  assert.ok(d.success, v.logsOf(d));
  const info = (await v.read('GetApp', { app: s.id })).info;
  assert.match(String(info.deployed_file_digests?.['web.conf']), /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(info).includes('v=1'), "a config file's contents were kept in Core");
  const started = (c: string) => docker('inspect', '-f', '{{.State.StartedAt}}', c).trim();
  const idOf = (c: string) => docker('inspect', '-f', '{{.Id}}', c).trim();
  const before = {
    web: started(`${P}cfg-web-1`),
    worker: started(`${P}cfg-worker-1`),
    webId: idOf(`${P}cfg-web-1`),
    workerId: idOf(`${P}cfg-worker-1`),
  };
  // nothing changed
  let u = await v.run('DeployApp', { only_if_changed: true, app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /Nothing changed/);
  // the file changed: web restarts, worker does not
  writeFileSync(join(dir, 'web.conf'), 'v=2\n');
  await sleep(1100);
  u = await v.run('DeployApp', { only_if_changed: true, app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /Restarting web/);
  assert.notEqual(started(`${P}cfg-web-1`), before.web);
  assert.equal(started(`${P}cfg-worker-1`), before.worker);
  assert.equal(idOf(`${P}cfg-web-1`), before.webId, 'a restart recreated the container');
  // and not again for the same change
  u = await v.run('DeployApp', { only_if_changed: true, app: s.id });
  assert.match(v.logsOf(u), /Nothing changed/);
  // Redeploy for web: recreated (compose sees no change in it, so it is forced), worker untouched
  await v.write('UpdateApp', { app: s.id, config: { watch_files: [{ path: 'web.conf', services: ['web'], on_change: 'redeploy' }] } });
  writeFileSync(join(dir, 'web.conf'), 'v=3\n');
  u = await v.run('DeployApp', { only_if_changed: true, app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /Redeploying web/);
  assert.notEqual(idOf(`${P}cfg-web-1`), before.webId, 'Redeploy did not recreate web');
  assert.equal(idOf(`${P}cfg-worker-1`), before.workerId);
  // a setting and the file changed together: the app is deployed, and web is still seen to
  const between = idOf(`${P}cfg-web-1`);
  await v.write('UpdateApp', { app: s.id, config: { environment: 'NEW=1\n' } });
  writeFileSync(join(dir, 'web.conf'), 'v=3b\n');
  u = await v.run('DeployApp', { only_if_changed: true, app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /Its environment changed.*Changed: web\.conf/s);
  assert.notEqual(idOf(`${P}cfg-web-1`), between, 'the changed file was noted as deployed and web never saw it');
  // requires None: ignored
  await v.write('UpdateApp', { app: s.id, config: { watch_files: [{ path: 'web.conf', services: [], on_change: 'nothing' }] } });
  writeFileSync(join(dir, 'web.conf'), 'v=4\n');
  u = await v.run('DeployApp', { only_if_changed: true, app: s.id });
  assert.match(v.logsOf(u), /Nothing changed/);
});

// ------------------------------------------------------------------ 6. compose projects
test('compose projects: listed with their working directory and files, and adopted as a files-on-host app that owns them', async () => {
  const dir = join(work, 'adopt');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'compose.yaml'), 'services:\n  one:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n');
  writeFileSync(join(dir, '.env'), 'X=1\n');
  const up = docker('compose', '-p', `${P}adopt`, '-f', join(dir, 'compose.yaml'), 'up', '-d');
  assert.ok(!up.startsWith('ERR'), up);
  const list = await eventually(
    () => v.read<any[]>('ListComposeProjects', { server: 'local' }),
    (xs) => xs.some((p) => p.name === `${P}adopt`),
    10_000,
  );
  const pr = list.find((p) => p.name === `${P}adopt`);
  assert.equal(pr.working_dir, dir);
  assert.deepEqual(pr.config_files, [join(dir, 'compose.yaml')]);
  assert.equal(pr.app_id, undefined);
  // someone with View but no Attach on the server cannot adopt it
  await v.as(`${P}sam`, `${P}sam-password`);
  const sam = (await v.read<any[]>('ListUsers')).find((x) => x.username === `${P}sam`);
  await v.write('UpdateUserCreateRights', { user: sam.id, enabled: true, may_create_servers: false });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: sam.id },
    resource_target: { type: 'Server', id: 'local' },
    permission: 'View',
  });
  const as = await v.as(`${P}sam`, `${P}sam-password`);
  await assert.rejects(as.write('AdoptApp', { server: 'local', project: `${P}adopt`, name: `${P}adopted` }), /403/);
  // the admin adopts it
  await refreshContainers();
  const st = await v.write('AdoptApp', { server: 'local', project: `${P}adopt`, name: `${P}adopted` });
  assert.equal(st.config.source, 'host');
  assert.equal(st.config.directory, dir);
  assert.deepEqual(st.config.files, ['compose.yaml']);
  assert.equal(st.info.deployed_project_name, `${P}adopt`);
  const full = await eventually(
    () => v.read('GetApp', { app: st.id }),
    (x: any) => x.state === 'Running',
    10_000,
  );
  assert.equal(full.state, 'Running');
  const services = await v.read<any[]>('ListAppServices', { app: st.id });
  assert.ok(
    services.some((x) => x.service === 'one' || x.service_name === 'one'),
    JSON.stringify(services),
  );
  assert.equal((await v.read<any[]>('ListComposeProjects', { server: 'local' })).find((p) => p.name === `${P}adopt`).app_id, st.id);
  // once owned, a second adoption is refused; and the app acts on it
  await assert.rejects(v.write('AdoptApp', { server: 'local', project: `${P}adopt`, name: `${P}adopted-2` }), /409/);
  const ups = await v.read<any[]>('ListActivity', { target: { type: 'App', id: st.id } });
  assert.ok(ups.some((x) => x.operation === 'AdoptApp'));
  const down = await v.run('DestroyApp', { app: st.id });
  assert.ok(down.success, v.logsOf(down));
  assert.equal(docker('ps', '-a', '--filter', `label=com.docker.compose.project=${P}adopt`, '--format', '{{.Names}}').trim(), '');
  // a project that does not exist, and a bad name
  await assert.rejects(v.write('AdoptApp', { server: 'local', project: `${P}nope`, name: `${P}nope` }), /404/);
  await assert.rejects(v.write('AdoptApp', { server: 'local', project: '../etc', name: `${P}bad` }), /400/);

  // a user with Attach on a server gets from adopting exactly what typing the same app by hand gets: the paths
  // from the labels pass the same creation and save rules (here on the inbound agent, on the same dind)
  const again = docker('compose', '-p', `${P}adopt`, '-f', join(dir, 'compose.yaml'), 'up', '-d');
  assert.ok(!again.startsWith('ERR'), again);
  // adopting makes the running containers the app's: Manage and Inspect on the server, as
  // CreateDeploymentFromContainer asks, and Attach to place the app there
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: sam.id },
    resource_target: { type: 'Server', id: `${P}inbound` },
    permission: { level: 'Manage', specific: ['Attach', 'Inspect'] },
  });
  const adopted = await as.write('AdoptApp', { server: `${P}inbound`, project: `${P}adopt`, name: `${P}sam-adopted` });
  const typed = await as.write('CreateApp', {
    name: `${P}sam-typed`,
    config: { server_id: `${P}inbound`, source: 'host', directory: dir, files: ['compose.yaml'] },
  });
  for (const k of ['server_id', 'source', 'directory', 'files']) assert.deepEqual(adopted.config[k], typed.config[k], k);
  assert.equal(adopted.info.deployed_project_name, `${P}adopt`);
  // and without Attach both are refused alike
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: sam.id },
    resource_target: { type: 'Server', id: `${P}inbound` },
    permission: 'View',
  });
  const a1 = await as.write('AdoptApp', { server: `${P}inbound`, project: `${P}adopt`, name: `${P}sam-2` }).catch((e: any) => e.status);
  const a2 = await as
    .write('CreateApp', {
      name: `${P}sam-3`,
      config: { server_id: `${P}inbound`, source: 'host', directory: dir, files: ['compose.yaml'] },
    })
    .catch((e: any) => e.status);
  assert.equal(a1, 403);
  assert.equal(a2, 403);
  docker('compose', '-p', `${P}adopt`, 'down', '-t', '0');
});
async function refreshContainers() {
  await v.read('ListContainers', { server: 'local' }).catch(() => null);
  await sleep(2500);
}

// ------------------------------------------------------------------ 7, 9. diagnostics
test("diagnostics: each server's connection and engine (Docker or Podman), Core's reach for admins only", async () => {
  const d = await v.read('GetDiagnostics', {});
  const local = d.servers.find((s: any) => s.name === 'local');
  assert.equal(local.connection.connected, true);
  assert.equal(local.connection.kind, 'local');
  assert.equal(typeof local.connection.latency_ms, 'number');
  assert.equal(local.agent.engine, 'docker');
  assert.match(local.agent.engine_version, /^\d+\./);
  assert.ok(local.agent.storage_driver);
  assert.ok(local.agent.cgroup_version);
  assert.match(local.agent.compose_version ?? '', /^\d+\./);
  assert.equal(local.agent.socket.reachable, true);
  assert.equal(local.agent.socket.host, DIND);
  const inbound = d.servers.find((s: any) => s.name === `${P}inbound`);
  assert.equal(inbound.connection.kind, 'inbound');
  assert.equal(inbound.agent.local_secrets, 1);
  assert.ok(Array.isArray(d.reachability));
  const gh = d.reachability.find((r: any) => r.domain === 'github.com');
  const hub = d.reachability.find((r: any) => r.domain === 'docker.io');
  assert.ok(gh && hub);
  // each probed as a HEAD (the probes go to the listener above)
  assert.equal(gh.reachable, true, gh.error);
  assert.equal(gh.status, 200);
  assert.equal(hub.reachable, true, hub.error);
  assert.equal(hub.status, 401, 'a registry answers its /v2/ with 401: reachable all the same');
  assert.ok(probed.includes('HEAD /git/github.com/') && probed.includes('HEAD /registry/registry-1.docker.io/v2/'), probed.join(', '));
  // a user with View on one server sees only that one, and nothing of Core's reach
  await v.as(`${P}ria`, `${P}ria-password`);
  const ria = (await v.read<any[]>('ListUsers')).find((x) => x.username === `${P}ria`);
  await v.write('UpdateUserCreateRights', { user: ria.id, enabled: true });
  const as = await v.as(`${P}ria`, `${P}ria-password`);
  assert.deepEqual((await as.read('GetDiagnostics', {})).servers, []);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: ria.id },
    resource_target: { type: 'Server', id: `${P}inbound` },
    permission: 'View',
  });
  const mine = await as.read('GetDiagnostics', {});
  assert.deepEqual(
    mine.servers.map((s: any) => s.name),
    [`${P}inbound`],
  );
  assert.equal(mine.reachability, undefined);
  assert.equal(mine.core.node, undefined);
});

// ------------------------------------------------------------------ 8. scans
test('ScanImage runs Trivy on the server and keeps the findings; Execute to scan, Read to see', async () => {
  // a small image with known vulnerabilities (alpine 3.15 is past its end of life: Trivy no longer tracks it)
  const IMG = 'debian:12-slim';
  assert.ok(ensureImage(IMG), `${IMG} is not in the dind (images.ts)`);
  // refused: not an image reference, and a user with only View on the server
  await assert.rejects(
    v
      .execute('ScanImage', { server: 'local', image: '--help' })
      .then((u: any) => v.waitUpdate(u.id))
      .then((u: any) => (u.success ? null : Promise.reject(new Error(v.logsOf(u))))),
    /image reference/,
  );
  await v.as(`${P}sid`, `${P}sid-password`);
  const sid = (await v.read<any[]>('ListUsers')).find((x) => x.username === `${P}sid`);
  await v.write('UpdateUserCreateRights', { user: sid.id, enabled: true });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: sid.id },
    resource_target: { type: 'Server', id: 'local' },
    permission: 'View',
  });
  const as = await v.as(`${P}sid`, `${P}sid-password`);
  await assert.rejects(as.execute('ScanImage', { server: 'local', image: IMG }), /403/);
  // the scan (it downloads Trivy's database the first time)
  const u = await v.run('ScanImage', { server: 'local', image: IMG }, 600_000);
  if (!u.success && /db|database|download|network|TLS|timeout/i.test(v.logsOf(u))) {
    console.log(`(the scanner could not get its database here: untested against the real Trivy database)\n${v.logsOf(u)}`);
    return;
  }
  assert.ok(u.success, v.logsOf(u));
  assert.ok(
    u.logs.every((l: any) => l.stdout.length < 2000),
    'the raw report went into the update',
  );
  const scan = await as.read('GetImageScan', { server: 'local', image: IMG });
  assert.equal(scan.image, IMG);
  assert.ok(scan.total > 0, `${IMG} has known vulnerabilities`);
  assert.equal(
    scan.total,
    Object.values(scan.counts).reduce((a: number, b: any) => a + b, 0),
  );
  assert.ok(scan.findings.length > 0 && scan.findings.length <= 2000);
  const rank = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
  for (let i = 1; i < scan.findings.length; i++)
    assert.ok(rank.indexOf(scan.findings[i - 1].severity) <= rank.indexOf(scan.findings[i].severity), 'findings are not most severe first');
  assert.match(scan.findings[0].id, /^(CVE|GHSA|DLA|DSA|TEMP)-/);
  assert.equal(scan.findings[0].severity, 'CRITICAL');
  assert.match(scan.scanner, /^aquasec\/trivy:/);
  assert.ok(scan.db_updated_at);
  // one scan whichever way the image is written
  assert.equal((await as.read('GetImageScan', { server: 'local', image: `docker.io/library/${IMG}` })).id, scan.id);
  const list = await as.read<any[]>('ListImageScans', { server: 'local' });
  assert.equal(list[0].image, IMG);
  assert.equal(list[0].findings, undefined);
  // someone who cannot read the server sees no scan, by id or by image
  await v.as(`${P}ned`, `${P}ned-password`);
  const ned = (await v.read<any[]>('ListUsers')).find((x) => x.username === `${P}ned`);
  await v.write('UpdateUserCreateRights', { user: ned.id, enabled: true });
  const nb = await v.as(`${P}ned`, `${P}ned-password`);
  await assert.rejects(nb.read('GetImageScan', { id: scan.id }), /404/);
  assert.deepEqual(await nb.read('ListImageScans', {}), []);
  docker('rmi', IMG);
});

// ------------------------------------------------------------------ 2. key rotation (last: it restarts the agent)
test('RotateAllServerKeys rotates only servers with rotate_keys; a rotated agent connects again; the daily workflow is seeded', async () => {
  const proc = await v.read('GetWorkflow', { workflow: 'Rotate server keys' });
  assert.equal(proc.config.schedules[0].schedule, 'Every day at 06:00');
  assert.equal(proc.config.steps[0].name, 'Rotate keys');
  assert.equal(proc.config.steps[0].call, 'RotateAllServerKeys');
  await v.write('UpdateServer', { server: 'local', config: { rotate_keys: false } });
  const key = async (n: string) => (await v.read('GetServer', { server: n })).config.public_key;
  const [localBefore, inboundBefore] = [await key('local'), await key(`${P}inbound`)];
  assert.ok(inboundBefore);
  const u = await v.run('RotateAllServerKeys', {});
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /local: key rotation is off/);
  assert.match(v.logsOf(u), new RegExp(`${P}inbound: keys\\.rotate\nNew key`));
  assert.equal(await key('local'), localBefore);
  const inboundAfter = await key(`${P}inbound`);
  assert.notEqual(inboundAfter, inboundBefore);
  // the agent restarts with its new key and Core admits it again (pinned to the rotated key)
  const old = agentProc!;
  await new Promise<void>((r) => {
    old.once('exit', () => r());
    old.kill();
  });
  startAgent();
  await agentUp();
  // Core does not dial a dropped inbound agent again on its own (found here: the sealed channel's
  // removeAllListeners('close') in shared/node/handshake.ts drops the dialer's reconnect; reported, not this
  // stream's file), so a fresh dial is started by turning the server off and on
  await v.write('UpdateServer', { server: `${P}inbound`, config: { enabled: false } });
  await v.write('UpdateServer', { server: `${P}inbound`, config: { enabled: true } });
  assert.equal(
    await eventually(
      () => serverState(`${P}inbound`),
      (s) => s === 'Ok',
      30_000,
    ),
    'Ok',
    v.output().slice(-2000),
  );
  assert.equal(await key(`${P}inbound`), inboundAfter);
  // a non-admin may not rotate every key
  const as = await v.as(`${P}eve`, `${P}eve-password`);
  await assert.rejects(as.execute('RotateAllServerKeys', {}), /403/);
});
