/**
 * An app moved to another server: the copy it leaves is known, said in the run that deploys it on the new one, taken
 * down when asked (its files stay) and with the app when it is deleted; and nothing on the new server is taken for the
 * app's before it deploys there. A second agent on the same dind stands for the other server (its engine says it is
 * another one), so the project it gets there has a name of its own. A third is what it is: this machine once more.
 *
 *   node --test packages/core/test/app-moves.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIND, ensureSwarmManager, SWARM_VERIFY_S } from './dind.ts';
import { agentBin, RUN, startCore, type Vigil } from './helpers.ts';

const P = `amo-${RUN}-`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let v: Vigil;
const agents: ChildProcess[] = [];
let root = '';
const apps: string[] = [];
const blueprints: string[] = [];
const ok = (u: any) => assert.ok(u.success, v.logsOf(u));
const compose = 'services:\n  web:\n    image: busybox:1.37\n    command: sleep 3600\n    network_mode: none\n    stop_grace_period: 0s\n';
const up = (project: string) =>
  execFileSync('docker', ['-H', DIND, 'ps', '-q', '--filter', `label=com.docker.compose.project=${P}${project}`], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean).length;
const local = (name: string, ...more: string[]) => join(v.dataDir, 'agent/apps', `${P}${name}`, ...more);
const other = (name: string, ...more: string[]) => join(root, 'apps', `${P}${name}`, ...more);
const get = (id: string) => v.read('GetApp', { app: id });
const row = async (id: string) => (await v.read<any[]>('ListApps')).find((x) => x.id === id);
async function app(name: string, config: Record<string, unknown> = {}): Promise<string> {
  const s = await v.write('CreateApp', {
    name: `${P}${name}`,
    config: {
      server_id: 'local',
      source: 'vigil',
      pull: false,
      verify_s: 2,
      compose,
      environment: 'PW=hunter2',
      project_name: `${P}${name}`,
      ...config,
    },
  });
  apps.push(s.id);
  return s.id;
}
const move = (id: string, name: string, server_id = 'edge') =>
  v.write('UpdateApp', { app: id, config: { server_id, project_name: `${P}${name}` } });
/** the run's exit is what counts: a call Core refuses throws */
const refused = (p: Promise<unknown>, status: number) => assert.rejects(p, (e: any) => e.status === status);

before(async () => {
  v = await startCore({ approveSignUps: true });
  root = mkdtempSync(join(tmpdir(), 'vigil-amo-'));
  // another machine's engine has another ID
  const real = execFileSync('sh', ['-c', 'command -v docker'], { encoding: 'utf8' }).trim();
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin/docker'), `#!/bin/sh\nif [ "$1" = info ]; then echo 'ANOTHER:ENGINE '; else exec '${real}' "$@"; fi\n`, {
    mode: 0o755,
  });
  await connect('edge', root, { PATH: `${join(root, 'bin')}:${process.env.PATH}` });
  await connect('again', join(root, 'again'));
});
/** a second agent for this Core, and until it is connected */
async function connect(name: string, dir: string, env: Record<string, string> = {}) {
  const core = await v.read('GetCoreInfo');
  const key = await v.write('CreateOnboardingKey', { name, tags: [] });
  mkdirSync(dir, { recursive: true });
  agents.push(
    spawn(agentBin(), [], {
      env: {
        ...process.env,
        DOCKER_HOST: DIND,
        VIGIL_ROOT_DIR: dir,
        VIGIL_PORT: '0',
        VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
        VIGIL_ONBOARDING_KEY: key.key,
        VIGIL_CONNECT_AS: name,
        VIGIL_CORE_PUBLIC_KEYS: core.public_key,
        ...env,
      },
      stdio: 'ignore',
    }),
  );
  for (let i = 0; i < 100; i++) {
    if ((await v.read<any[]>('ListServers')).some((s) => s.name === name && s.state === 'Ok')) return;
    await sleep(300);
  }
  throw new Error(`the agent ${name} did not connect`);
}
after(async () => {
  for (const id of blueprints) await v?.write('DeleteBlueprint', { blueprint: id }).catch(() => {});
  for (const id of apps) await v?.write('DeleteApp', { app: id }).catch(() => {});
  for (const x of agents) x.kill('SIGTERM');
  await v?.stop();
  rmSync(root, { recursive: true, force: true });
});

test('the old copy is said to run, is taken down when asked, and its files stay until the app goes', { timeout: 240_000 }, async () => {
  const id = await app('a');
  ok(await v.run('DeployApp', { app: id }));
  const [here, there] = await Promise.all(['local', 'edge'].map(async (s) => (await v.read('GetServer', { server: s })).id));
  await move(id, 'a-two');
  assert.deepEqual(
    (await row(id)).info.left_on,
    [{ type: 'Server', id: here, containers: 1, running: 1 }],
    'known before the first deploy there',
  );
  assert.equal((await get(id)).state, 'Down');
  const u = await v.run('DeployApp', { app: id });
  ok(u);
  assert.match(v.logsOf(u), /still runs on local too \(1 container\)/);
  assert.deepEqual([up('a'), up('a-two')], [1, 1]);
  assert.equal((await get(id)).state, 'Running');
  // not the copy that runs, nor one that is nowhere
  await refused(v.execute('DestroyApp', { app: id, left_on: 'edge' }), 409);
  const down = await v.run('DestroyApp', { app: id, left_on: 'local' });
  ok(down);
  assert.deepEqual([up('a'), up('a-two')], [0, 1]);
  assert.ok(existsSync(local('a', '.env')), 'its files stay');
  assert.deepEqual((await row(id)).info.left_on, []);
  assert.equal((await get(id)).state, 'Running');
  await refused(v.execute('DestroyApp', { app: id, left_on: here }), 409);
  assert.ok(there);
  const next = await v.run('DeployApp', { app: id });
  assert.doesNotMatch(v.logsOf(next), /still runs on/);
  await v.write('DeleteApp', { app: id });
  assert.equal(up('a-two'), 0);
  assert.deepEqual([existsSync(local('a')), existsSync(other('a'))], [false, false]);
});

test('deleting a moved app takes the old copy with it, deployed on the new server or not', { timeout: 240_000 }, async () => {
  const id = await app('b');
  ok(await v.run('DeployApp', { app: id }));
  await move(id, 'b-two');
  ok(await v.run('DeployApp', { app: id }));
  await v.write('DeleteApp', { app: id });
  assert.deepEqual([up('b'), up('b-two')], [0, 0]);
  assert.deepEqual([existsSync(local('b')), existsSync(other('b'))], [false, false]);
  const saved = await app('c');
  ok(await v.run('DeployApp', { app: saved }));
  await move(saved, 'c-two');
  await v.write('DeleteApp', { app: saved });
  assert.equal(up('c'), 0);
  assert.equal(existsSync(local('c')), false);
});

test('moved back, the copy there is the app again; its name there is kept from others', { timeout: 240_000 }, async () => {
  const id = await app('d');
  ok(await v.run('DeployApp', { app: id }));
  await move(id, 'd-two');
  // a project of the app's name that somebody else runs on the new server is not the app's
  await refused(v.write('CreateApp', { name: `${P}d-taker`, config: { server_id: 'local', compose, project_name: `${P}d` } }), 409);
  await v.write('UpdateApp', { app: id, config: { server_id: 'local' } });
  assert.deepEqual((await row(id)).info.left_on, []);
  assert.equal((await get(id)).state, 'Running');
  ok(await v.run('StopApp', { app: id }));
  assert.equal(up('d'), 0);
});

test('a project on the new server is not taken for the app before it deploys there', { timeout: 240_000 }, async () => {
  const id = await app('e');
  ok(await v.run('DeployApp', { app: id }));
  // (the same dind: what the old server runs under this project the other one sees too)
  await v.write('UpdateApp', { app: id, config: { server_id: 'edge' } });
  assert.equal((await get(id)).state, 'Down');
  assert.deepEqual(
    (await v.read<any[]>('ListAppServices', { app: id })).filter((x) => x.container),
    [],
  );
});

test(
  'who may: Operate on the app, and Attach where the old copy runs, theirs or that of whoever saved it',
  { timeout: 240_000 },
  async () => {
    const id = await app('f');
    ok(await v.run('DeployApp', { app: id }));
    const viewer = await v.as(`${P}viewer`, 'a-long-password-1');
    const mover = await v.as(`${P}mover`, 'a-long-password-2');
    const grant = (user: string, target: object, permission: object) =>
      v.write('GrantOnResource', { user_target: { type: 'User', id: user }, resource_target: target, permission });
    const users = await v.read<any[]>('ListUsers');
    const idOf = (n: string) => users.find((x) => x.username === n).id;
    const server = (await v.read('GetServer', { server: 'edge' })).id;
    await grant(idOf(`${P}viewer`), { type: 'App', id }, { level: 'View', specific: [] });
    await grant(idOf(`${P}mover`), { type: 'App', id }, { level: 'Manage', specific: [] });
    await grant(idOf(`${P}mover`), { type: 'Server', id: server }, { level: 'View', specific: ['Attach'] });
    await mover.write('UpdateApp', { app: id, config: { server_id: 'edge', project_name: `${P}f-two` } });
    await refused(viewer.execute('DestroyApp', { app: id, left_on: 'local' }), 403);
    await refused(mover.execute('DestroyApp', { app: id, left_on: 'local' }), 403);
    assert.equal(up('f'), 1);
    // someone who may deploy there takes it down
    ok(await v.run('DestroyApp', { app: id, left_on: 'local' }));
    assert.equal(up('f'), 0);
  },
);

test('a blueprint that moves an app leaves the same', { timeout: 240_000 }, async () => {
  const file = (server: string, project: string) =>
    `kind: App\nname: ${P}g\nconfig:\n  server: ${server}\n  source: vigil\n  pull: false\n  verify_s: 2\n  project_name: ${P}${project}\n  compose: |\n${compose
      .split('\n')
      .map((l) => `    ${l}`)
      .join('\n')}\n`;
  const b = await v.write('CreateBlueprint', { name: `${P}bp`, config: { file_contents: file('local', 'g'), script_steps: true } });
  blueprints.push(b.id);
  ok(await v.run('ApplyBlueprint', { blueprint: b.id }));
  const id = (await get(`${P}g`)).id;
  apps.push(id);
  ok(await v.run('DeployApp', { app: id }));
  await v.write('UpdateBlueprint', { blueprint: b.id, config: { file_contents: file('edge', 'g-two') } });
  ok(await v.run('ApplyBlueprint', { blueprint: b.id }));
  assert.equal((await row(id)).info.left_on.length, 1);
  assert.match(v.logsOf(await v.run('DeployApp', { app: id })), /still runs on local too/);
});

test('from a server to a swarm on the same host: the old containers go, the folder both use stays', { timeout: 400_000 }, async (t) => {
  if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
  const swarm = await v.write('CreateSwarm', { name: `${P}swarm`, config: { server_ids: ['local'] } });
  const id = await app('h', { source: 'image', compose: '', service: { image: 'busybox:1.37', command: 'sleep 3600', stop_timeout_s: 0 } });
  ok(await v.run('DeployApp', { app: id }));
  await v.write('UpdateApp', { app: id, config: { server_id: '', swarm_id: swarm.id, verify_s: SWARM_VERIFY_S } });
  const u = await v.run('DeployApp', { app: id });
  ok(u);
  assert.match(v.logsOf(u), /still runs on local too/);
  const pull = v.logsOf(await v.run('PullApp', { app: id }));
  assert.match(pull, /each node pulls its own images: deploy it/);
  assert.doesNotMatch(pull, /replicas/);
  ok(await v.run('DestroyApp', { app: id, left_on: 'local' }));
  assert.equal(up('h'), 0);
  assert.equal((await get(id)).state, 'Running');
  // and back: what the swarm runs is the old copy now
  await v.write('UpdateApp', { app: id, config: { server_id: 'local', swarm_id: '', verify_s: 2 } });
  ok(await v.run('DeployApp', { app: id }));
  const stacks = () => execFileSync('docker', ['-H', DIND, 'stack', 'ls', '--format', '{{.Name}}'], { encoding: 'utf8' });
  assert.match(stacks(), new RegExp(`${P}h`));
  await v.write('DeleteApp', { app: id });
  assert.doesNotMatch(stacks(), new RegExp(`${P}h`));
  assert.equal(up('h'), 0);
});

const names = (project: string) =>
  execFileSync('docker', ['-H', DIND, 'ps', '-a', '--filter', `name=^${P}${project}`, '--format', '{{.Names}}'], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .sort();

test(
  'another record of the same machine is no move: a renamed app goes on as it is, its volume with it',
  { timeout: 240_000 },
  async () => {
    const id = await app('same', {
      project_name: '',
      compose: `${compose}    volumes: [data:/d]\nvolumes: { data: {} }\n`,
    });
    ok(await v.run('DeployApp', { app: id }));
    await v.write('RenameApp', { app: id, name: `${P}same-new-name` });
    await v.write('UpdateApp', { app: id, config: { server_id: 'again' } });
    assert.deepEqual((await row(id)).info.left_on, []);
    assert.equal((await get(id)).state, 'Running');
    const u = await v.run('DeployApp', { app: id });
    ok(u);
    assert.doesNotMatch(v.logsOf(u), /from before it was moved/);
    assert.deepEqual(names('same'), [`${P}same-web-1`]);
    await refused(v.execute('DestroyApp', { app: id, left_on: 'local' }), 409);
    await v.write('DeleteApp', { app: id });
    execFileSync('docker', ['-H', DIND, 'volume', 'rm', `${P}same_data`]);
  },
);

test(
  'where nobody can say whether it is the same machine, what the app runs is not offered for taking down',
  { timeout: 240_000 },
  async () => {
    const id = await app('unknown', { project_name: '' });
    ok(await v.run('DeployApp', { app: id }));
    // a server that never connected has not said which engine it has
    const nobody = await v.write('CreateServer', { name: `${P}nobody`, config: { address: 'ws://127.0.0.1:1', enabled: false } });
    await v.write('UpdateApp', { app: id, config: { server_id: nobody.id } });
    assert.deepEqual((await row(id)).info.left_on, []);
    await refused(v.execute('DestroyApp', { app: id, left_on: 'local' }), 409);
    assert.equal(up('unknown'), 1);
    // on to one that is known to be another: the copy is found again
    await v.write('UpdateApp', { app: id, config: { server_id: 'edge', project_name: `${P}unknown-two` } });
    assert.deepEqual(
      (await row(id)).info.left_on.map((x: any) => x.running),
      [1],
    );
    await v.write('DeleteApp', { app: id });
    assert.equal(up('unknown'), 0);
    await v.write('DeleteServer', { server: nobody.id });
  },
);

test('an app that was stopped before it was moved is not said to run there', { timeout: 240_000 }, async () => {
  const id = await app('stopped');
  ok(await v.run('DeployApp', { app: id }));
  ok(await v.run('StopApp', { app: id }));
  await move(id, 'stopped-two');
  const [copy] = (await row(id)).info.left_on;
  assert.deepEqual([copy.containers, copy.running], [1, 0]);
  const u = await v.run('DeployApp', { app: id });
  ok(u);
  assert.match(v.logsOf(u), /left 1 stopped container on local, from before it was moved/);
  assert.doesNotMatch(v.logsOf(u), /still runs/);
});
