/**
 * Image apps end to end (an app whose `source` is `image`: one service from a form, its compose written by Vigil):
 * a real Core with its agent on the sandboxed dind (tcp://127.0.0.1:23750). Deploy, lifecycle, logs and history; a
 * secret in its environment; several apps in one call; on a swarm (docker stack deploy); adopting a lone container
 * (its first deploy recreates it under compose); an image app of a Build, redeployed when the build makes a new image,
 * pinned to a version, and auto updated; its memory and CPU limits and its own healthcheck, as the container gets them.
 * Everything is named ia-<run>-… (P) and removed at the end.
 */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { imageAppCompose, AppServiceSchema } from '@vigil/shared';
import { startCore, type Vigil } from './helpers.ts';
import { HELPER_IMAGE } from './images.ts';
import { serviceFromInspect } from '../src/modules/app-adopt.ts';
import { DIND, ensureSwarmManager, RUN, SWARM_VERIFY_S } from './dind.ts';

const P = `ia-${RUN}-`;
const docker = (...args: string[]) => {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return '';
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function eventually<T>(fn: () => Promise<T>, ok: (x: T) => boolean, ms = 20_000): Promise<T> {
  const t0 = Date.now();
  let last = await fn();
  while (!ok(last) && Date.now() - t0 < ms) {
    await sleep(400);
    last = await fn();
  }
  return last;
}

let v: Vigil;
before(async () => {
  v = await startCore({});
});
after(async () => {
  for (const name of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rm', '-f', name);
  for (const s of docker('stack', 'ls', '--format', '{{.Name}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('stack', 'rm', s);
  for (const n of docker('network', 'ls', '--format', '{{.Name}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('network', 'rm', n);
  for (const img of docker('images', '--format', '{{.Repository}}:{{.Tag}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rmi', '-f', img);
  for (const vol of docker('volume', 'ls', '--format', '{{.Name}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('volume', 'rm', vol);
  await v?.stop();
});

const state = async (id: string) => (await v.read('GetApp', { app: id })).state as string;
const services = (id: string) => v.read<any[]>('ListAppServices', { app: id });
const sleeper = (extra: object = {}) => ({
  source: 'image',
  server_id: 'local',
  pull: false,
  verify_s: 2,
  service: {
    name: 'web',
    image: 'busybox:1.37',
    command: 'sh -c "echo up and running; sleep 3600"',
    restart: 'no',
    stop_timeout_s: 1,
    ...extra,
  },
});

// ------------------------------------------------------------------ the compose Vigil writes
test('an image app is written as a one-service compose: named volumes keep their names, host is the network mode', () => {
  const svc = AppServiceSchema.parse({
    name: 'web',
    image: 'nginx:1.27',
    ports: '8080:80\n- "127.0.0.1:5353:53/udp"',
    volumes: 'pgdata:/var/lib/pg\n/srv/conf:/etc/x:ro',
    labels: 'a=1\nb="two"',
    restart: 'always',
    stop_signal: 'SIGQUIT',
    stop_timeout_s: 30,
    container_name: 'web',
  });
  const text = imageAppCompose(svc, { image: 'nginx:1.27', env_file: '.env' });
  assert.match(text, /^services:\n {2}web:\n {4}image: nginx:1\.27\n/);
  assert.match(text, /container_name: web/);
  assert.match(text, /- 8080:80/);
  assert.match(text, /- 127\.0\.0\.1:5353:53\/udp/);
  assert.match(text, /env_file:\n\s+- \.env/);
  assert.match(text, /stop_signal: SIGQUIT/);
  assert.match(text, /stop_grace_period: 30s/);
  assert.match(text, /restart: always/);
  assert.match(text, /\nvolumes:\n {2}pgdata:\n {4}name: pgdata\n/, text);
  assert.doesNotMatch(text.split('\nvolumes:\n')[1]!, /conf/, 'a host folder is no named volume');
  const host = imageAppCompose(AppServiceSchema.parse({ image: 'x', networks: 'host' }), { image: 'x' });
  assert.match(host, /network_mode: host/);
  // the default bridge, as docker run joins it: no network of the app's own
  const bridged = imageAppCompose(AppServiceSchema.parse({ image: 'x', networks: 'bridge' }), { image: 'x' });
  assert.match(bridged, /network_mode: bridge/);
  assert.doesNotMatch(bridged, /\nnetworks:/);
  const proxied = imageAppCompose(AppServiceSchema.parse({ image: 'x', networks: 'proxy' }), { image: 'x' });
  assert.match(proxied, /\nnetworks:\n {2}proxy:\n {4}external: true\n/);
  // on a swarm: no container name, the restart mode is the swarm's policy, the replicas always said
  const swarm = imageAppCompose(AppServiceSchema.parse({ image: 'x', container_name: 'c', restart: 'unless-stopped', replicas: 2 }), {
    image: 'x',
    swarm: true,
  });
  assert.doesNotMatch(swarm, /container_name/);
  assert.match(swarm, /deploy:\n {6}replicas: 2\n {6}restart_policy:\n {8}condition: any/);
});

test('its limits and healthcheck are written into the compose; out-of-range values are refused with what they take', () => {
  const svc = AppServiceSchema.parse({
    image: 'x',
    memory_mb: 512,
    cpus: 1.5,
    healthcheck: {
      command: 'wget -qO- http://localhost:8080/health || exit 1',
      interval_s: 10,
      timeout_s: 3,
      retries: 2,
      start_period_s: 5,
    },
  });
  const text = imageAppCompose(svc, { image: 'x' });
  assert.match(text, /deploy:\n {6}resources:\n {8}limits:\n {10}cpus: "1\.5"\n {10}memory: 512m\n/, text);
  assert.match(text, /healthcheck:\n {6}test:\n {8}- CMD-SHELL\n {8}- wget -qO- http:\/\/localhost:8080\/health \|\| exit 1\n/, text);
  assert.match(text, /interval: 10s\n {6}timeout: 3s\n {6}retries: 2\n {6}start_period: 5s/, text);
  // a $ in the command is the container's, never compose's
  assert.match(
    imageAppCompose(AppServiceSchema.parse({ image: 'x', healthcheck: { command: 'test -n "$PORT"' } }), { image: 'x' }),
    /\$\$PORT/,
  );
  // none set: nothing written (the image's own healthcheck, no limit)
  const plain = imageAppCompose(AppServiceSchema.parse({ image: 'x' }), { image: 'x' });
  assert.doesNotMatch(plain, /healthcheck|resources|limits/);
  // on a swarm, the limits are each task's
  assert.match(
    imageAppCompose(AppServiceSchema.parse({ image: 'x', memory_mb: 64 }), { image: 'x', swarm: true }),
    /resources:\n {8}limits:\n {10}memory: 64m/,
  );
  for (const [bad, why] of [
    [{ memory_mb: 3 }, /6 MiB or more/],
    [{ memory_mb: -1 }, /./],
    [{ cpus: 0.005 }, /0\.01 or more/],
    [{ cpus: 0.333 }, /two decimal places/],
    [{ cpus: 2000 }, /./],
    [{ healthcheck: { command: 'true', interval_s: 0 } }, /./],
    [{ healthcheck: { command: 'true', retries: 0 } }, /./],
  ] as const) {
    const r = AppServiceSchema.safeParse({ image: 'x', ...bad });
    assert.equal(r.success, false, JSON.stringify(bad));
    assert.match(JSON.stringify(r.error?.issues), why, JSON.stringify(bad));
  }
});

test('adopting a container keeps only what differs from its image', () => {
  const imageId = 'sha256:' + 'a'.repeat(64);
  const { service, environment } = serviceFromInspect(
    {
      Id: 'container-id',
      Image: imageId,
      Name: '/web',
      Config: {
        Image: 'nginx:1',
        Env: ['PATH=/usr/bin', 'A=1'],
        Cmd: ['nginx', '-g', 'daemon off;'],
        Labels: { keep: 'yes', 'com.docker.compose.project': 'x', img: 'same' },
        StopSignal: 'SIGQUIT',
      },
      HostConfig: {
        NetworkMode: 'bridge',
        RestartPolicy: { Name: 'always' },
        PortBindings: { '80/tcp': [{ HostIp: '', HostPort: '8080' }], '53/udp': [{ HostIp: '127.0.0.1', HostPort: '5353' }] },
        Binds: ['/srv:/data:ro'],
      },
      Mounts: [{ Type: 'volume', Name: 'named', Destination: '/v', RW: true }],
      NetworkSettings: { Networks: { bridge: {} } },
    },
    { Id: imageId, Config: { Env: ['PATH=/usr/bin'], Cmd: ['nginx', '-g', 'daemon off;'], Labels: { img: 'same' } } },
  );
  assert.equal(environment, 'A=1');
  assert.equal(service.command, '');
  assert.equal(service.labels, 'keep=yes');
  assert.equal(service.ports, '8080:80\n127.0.0.1:5353:53/udp');
  assert.equal(service.volumes, '/srv:/data:ro\nnamed:/v');
  assert.equal(service.restart, 'always');
  assert.equal(service.stop_signal, 'SIGQUIT');
  assert.equal(service.container_name, 'web');
  assert.equal(service.networks, 'bridge', 'the default bridge stays the bridge');
});

// ------------------------------------------------------------------ one image app
test('an image app deploys, restarts, stops, starts, reads its logs and history, rolls back and is destroyed', async () => {
  const a = await v.write('CreateApp', { name: `${P}life`, config: sleeper() });
  assert.equal(a.config.source, 'image');
  assert.equal(await state(a.id), 'Down');
  const u = await v.run('DeployApp', { app: a.id });
  assert.ok(u.success, v.logsOf(u));
  assert.equal(await state(a.id), 'Running');
  const [svc] = await services(a.id);
  assert.equal(svc.service, 'web');
  assert.equal(svc.container.labels['com.docker.compose.project'], `${P}life`, 'compose runs it');
  // the list says what it runs
  const listed = (await v.read<any[]>('ListApps', { query: { names: [`${P}life`] } }))[0];
  assert.equal(listed.info.source, 'image');
  assert.equal(listed.info.image, 'busybox:1.37');

  assert.ok((await v.run('RestartApp', { app: a.id })).success);
  assert.ok((await v.run('StopApp', { app: a.id, timeout_s: 1 })).success);
  assert.equal(await state(a.id), 'Stopped');
  assert.ok((await v.run('StartApp', { app: a.id })).success);
  assert.equal(await state(a.id), 'Running');

  const logs = await eventually(
    () => v.read<any[]>('GetAppLog', { app: a.id, tail: 50 }),
    (l) => l.some((x) => x.text.includes('up and running')),
  );
  assert.ok(
    logs.some((x) => x.text.includes('up and running')),
    JSON.stringify(logs),
  );
  assert.ok((await v.read<any[]>('SearchAppLog', { app: a.id, terms: ['running'] })).length >= 1);

  // a new image (another command) deploys over it; history keeps both, and a rollback puts the first back
  await v.write('UpdateApp', { app: a.id, config: { service: { ...a.config.service, command: 'sh -c "echo second; sleep 3600"' } } });
  assert.ok((await v.run('DeployApp', { app: a.id })).success);
  const hist = await v.read<any[]>('ListAppDeployHistory', { app: a.id });
  assert.equal(hist.length, 2);
  assert.equal(hist[0].image, 'busybox:1.37');
  assert.match(hist[1].files[0].contents, /up and running/);
  const back = await v.run('RollbackApp', { app: a.id, history_id: hist[1].id });
  assert.ok(back.success, v.logsOf(back));
  const again = await eventually(
    () => v.read<any[]>('GetAppLog', { app: a.id, tail: 5 }),
    (l) => l.some((x) => x.text.includes('up and running')),
  );
  assert.ok(again.some((x) => x.text.includes('up and running')));

  // Edit as compose: the app becomes one written in Vigil, from the same text
  const text = (await v.read('GetApp', { app: a.id })).info.repo_files?.[0]?.contents as string;
  assert.match(text, /image: busybox:1\.37/);
  const turned = await v.write('UpdateApp', { app: a.id, config: { source: 'vigil', compose: text } });
  assert.equal(turned.config.source, 'vigil');
  assert.ok((await v.run('DeployApp', { app: a.id })).success);

  assert.ok((await v.run('DestroyApp', { app: a.id })).success);
  assert.equal(await state(a.id), 'Down');
  await v.write('DeleteApp', { app: a.id });
});

test('its memory and CPU limits and its healthcheck reach the container; the watch after a deploy waits for healthy', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}limits`,
    config: sleeper({
      memory_mb: 64,
      cpus: 0.5,
      healthcheck: { command: 'test -f /tmp/ready || touch /tmp/ready', interval_s: 1, timeout_s: 2, retries: 3, start_period_s: 0 },
    }),
  });
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  const c = `${P}limits-web-1`;
  assert.equal(docker('inspect', '-f', '{{.HostConfig.Memory}}', c).trim(), String(64 * 1024 * 1024));
  assert.equal(docker('inspect', '-f', '{{.HostConfig.NanoCpus}}', c).trim(), '500000000');
  assert.equal(
    docker('inspect', '-f', '{{json .Config.Healthcheck.Test}}', c).trim(),
    JSON.stringify(['CMD-SHELL', 'test -f /tmp/ready || touch /tmp/ready']),
  );
  assert.equal(docker('inspect', '-f', '{{.Config.Healthcheck.Interval}}', c).trim(), '1s');
  const health = await eventually(
    async () => docker('inspect', '-f', '{{.State.Health.Status}}', c).trim(),
    (x) => x === 'healthy',
  );
  assert.equal(health, 'healthy');
  assert.ok(
    u.logs.some((l: any) => /healthy/.test(`${l.stdout}${l.stderr}`)),
    `the watch after the deploy saw it healthy: ${v.logsOf(u)}`,
  );
  // a limit taken away is taken off the container at the next deploy
  await v.write('UpdateApp', { app: s.id, config: { service: { memory_mb: 0, cpus: 0, healthcheck: { command: '' } } } });
  const again = await v.run('DeployApp', { app: s.id });
  assert.ok(again.success, v.logsOf(again));
  assert.equal(docker('inspect', '-f', '{{.HostConfig.Memory}}', c).trim(), '0');
  assert.equal(docker('inspect', '-f', '{{.HostConfig.NanoCpus}}', c).trim(), '0');
  await v.run('DestroyApp', { app: s.id });
});

test('a secret in an image app environment reaches the container and never a read or a run', async () => {
  const SECRET = 'ia-very-secret-value-4815';
  await v.write('CreateSecret', { name: 'IA_SECRET', value: SECRET, is_secret: true });
  const a = await v.write('CreateApp', {
    name: `${P}secret`,
    config: {
      ...sleeper({ command: `sh -c 'echo len=\${#SECRET_THING}; echo val=$SECRET_THING; sleep 3600'` }),
      environment: 'SECRET_THING=${{ secrets.IA_SECRET }}\nPLAIN=hello',
    },
  });
  const u = await v.run('DeployApp', { app: a.id });
  assert.ok(u.success, v.logsOf(u));
  const logs = await eventually(
    () => v.read<any[]>('GetAppLog', { app: a.id }),
    (l) => l.some((x) => x.text.includes('len=')),
  );
  const text = logs.map((x) => x.text).join('\n');
  assert.ok(text.includes(`len=${SECRET.length}`), text);
  assert.ok(!text.includes(SECRET), 'the secret in GetAppLog');
  const [svc] = await services(a.id);
  const inspect = await v.read('InspectAppContainer', { app: a.id, service: svc.service });
  assert.ok(!JSON.stringify(inspect).includes(SECRET), 'the secret in InspectAppContainer');
  for (const [name, params] of [
    ['GetApp', { app: a.id }],
    ['ListApps', {}],
    ['ListAppsWithConfig', {}],
    ['ListAppDeployHistory', { app: a.id }],
  ] as const) {
    assert.ok(!JSON.stringify(await v.read(name, params)).includes(SECRET), `the secret in ${name}`);
  }
  for (const x of await v.read<any[]>('ListActivity', { target: { type: 'App', id: a.id }, limit: 20 }))
    assert.ok(!JSON.stringify(await v.read('GetRun', { id: x.id })).includes(SECRET), `the secret in ${x.operation}`);
  assert.ok((await v.run('DestroyApp', { app: a.id })).success);
  await v.write('DeleteApp', { app: a.id });
});

test('a secret reaches the container exactly from every field, whatever characters it holds; one that cannot is refused before anything starts', async () => {
  const value = `it's #1 "$x"; \\`;
  await v.write('CreateSecret', { name: 'IMG_NASTY', value });
  await v.write('CreateSecret', { name: 'IMG_ZERO', value: '0123' });
  const seen = (name: string) => {
    const { Env, Cmd, Labels } = JSON.parse(docker('inspect', '-f', '{{json .Config}}', name));
    return {
      env: Object.fromEntries((Env as string[]).map((x) => [x.split('=')[0], x.slice(x.indexOf('=') + 1)])),
      cmd: Cmd,
      labels: Labels,
    };
  };
  const image = await v.write('CreateApp', {
    name: `${P}exact`,
    config: {
      ...sleeper({
        command: 'sleep 3600 "${{ secrets.IMG_NASTY }}"',
        labels: 'nasty=${{ secrets.IMG_NASTY }}\nzero=${{ secrets["IMG_ZERO"] }}',
      }),
      environment: 'A=${{ secrets.IMG_NASTY }}\nB="x ${{ secrets.IMG_NASTY }}"\nC=${{ secrets.IMG_ZERO }}\n',
    },
  });
  // busybox's sleep takes no such word: the container ends, and holds what it was given
  const u = await v.run('DeployApp', { app: image.id });
  assert.match(v.logsOf(u), /Container \S+\s+Started/);
  const a = seen(`${P}exact-web-1`);
  assert.deepEqual([a.env.A, a.env.B, a.env.C], [value, `x ${value}`, '0123']);
  assert.deepEqual(a.cmd, ['sleep', '3600', value]);
  assert.deepEqual([a.labels.nasty, a.labels.zero], [value, '0123']);

  const file = (more: string) =>
    `services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    network_mode: none\n    stop_grace_period: 0s\n${more}`;
  const own = await v.write('CreateApp', {
    name: `${P}exactc`,
    config: {
      server_id: 'local',
      source: 'vigil',
      pull: false,
      verify_s: 0,
      compose: file(
        '    environment:\n      A: ${{ secrets.IMG_NASTY }}\n      C: ${{ secrets.IMG_ZERO }}\n    labels:\n    - l=${{ secrets.IMG_NASTY }}\n',
      ),
    },
  });
  const deployed = await v.run('DeployApp', { app: own.id });
  assert.ok(deployed.success, v.logsOf(deployed));
  const c = seen(`${P}exactc-web-1`);
  assert.deepEqual([c.env.A, c.env.C, c.labels.l], [value, '0123', value]);
  const inside = (name: string) =>
    v.write('UpdateApp', { app: own.id, config: { compose: file(`    environment:\n      A: "\${NOPE:-\${{ secrets.${name} }}}"\n`) } });
  await inside('IMG_NASTY');
  const default_ = await v.run('DeployApp', { app: own.id });
  assert.ok(default_.success, v.logsOf(default_));
  assert.equal(seen(`${P}exactc-web-1`).env.A, value);
  const id = docker('inspect', '-f', '{{.Id}}', `${P}exactc-web-1`);
  // compose would end its own variable at this one's brace
  const brace = 'open}and{shut';
  await v.write('CreateSecret', { name: 'IMG_BRACE', value: brace });
  await inside('IMG_BRACE');
  const refused = await v
    .execute('DeployApp', { app: own.id })
    .then((x: any) => v.waitUpdate(x.id))
    .catch((e: Error) => e);
  const said = refused instanceof Error ? refused.message : v.logsOf(refused);
  assert.match(said, /The secret \$\{\{ secrets\.IMG_BRACE \}\} contains a brace/);
  assert.ok(!said.includes(brace));
  assert.equal(docker('inspect', '-f', '{{.Id}}', `${P}exactc-web-1`), id, 'nothing was touched');
  // it can still be stopped and taken down
  const down = await v.run('DestroyApp', { app: own.id });
  assert.ok(down.success, v.logsOf(down));
  for (const x of [image.id, own.id]) await v.write('DeleteApp', { app: x });
});

test('DeployApp, CheckAppForUpdate and DestroyApp take several apps: by a pattern or by name, a run each', async () => {
  // A pinned BusyBox has no newer tag to ask Docker Hub about. Both apps must still be checked.
  for (const n of ['many-a', 'many-b']) await v.write('CreateApp', { name: `${P}${n}`, config: sleeper({ image: HELPER_IMAGE }) });
  const u = await v.run('DeployApp', { pattern: `${P}many-*` });
  assert.ok(u.success, v.logsOf(u));
  assert.equal(u.target.type, 'System', 'the call for several is its own run');
  assert.equal(u.logs.filter((l: any) => l.stage.startsWith(`${P}many-`)).length, 2);
  assert.equal(await state(`${P}many-a`), 'Running');
  assert.equal(await state(`${P}many-b`), 'Running');
  const check = await v.write('CheckAppForUpdate', { pattern: `${P}many-*` });
  assert.deepEqual(check, { [`${P}many-a`]: [], [`${P}many-b`]: [] });
  // only what changed: nothing did, so nothing is deployed
  const quiet = await v.run('DeployApp', { apps: [`${P}many-a`], only_if_changed: true });
  assert.ok(quiet.success, v.logsOf(quiet));
  const destroyed = await v.run('DestroyApp', { apps: [`${P}many-a`, `${P}many-b`] });
  assert.ok(destroyed.success, v.logsOf(destroyed));
  for (const app of [`${P}many-a`, `${P}many-b`]) {
    assert.equal(
      await eventually(
        () => state(app),
        (x) => x === 'Down',
      ),
      'Down',
      app,
    );
  }
  await assert.rejects(v.execute('DeployApp', { apps: [`${P}nope`] }), /404/);
  for (const n of ['many-a', 'many-b']) await v.write('DeleteApp', { app: `${P}${n}` });
});

test("the image param: a new tag of an image app's own repository, never another repository", async () => {
  const a = await v.write('CreateApp', { name: `${P}tagged`, config: sleeper() });
  await assert.rejects(v.execute('DeployApp', { app: a.id, image: 'nginx:alpine' }), /400/);
  const u = await v.run('DeployApp', { app: a.id, image: '1.37' });
  assert.ok(u.success, v.logsOf(u));
  assert.equal((await v.read('GetApp', { app: a.id })).config.service.image, 'busybox:1.37');
  const other = await v.write('CreateApp', {
    name: `${P}composed`,
    config: { server_id: 'local', compose: 'services:\n  w:\n    image: busybox:1.37\n' },
  });
  await assert.rejects(v.execute('DeployApp', { app: other.id, image: '1.37' }), /400/);
  assert.ok((await v.run('DestroyApp', { app: a.id })).success);
  for (const x of [a, other]) await v.write('DeleteApp', { app: x.id });
});

// ------------------------------------------------------------------ on a swarm
test('an image app on a swarm deploys as a docker stack: deploy, scale, destroy', async (t) => {
  if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
  const swarm = await v.write('CreateSwarm', { name: `${P}swarm`, config: { server_ids: ['local'] } });
  const a = await v.write('CreateApp', {
    name: `${P}svc`,
    config: {
      source: 'image',
      swarm_id: swarm.id,
      verify_s: SWARM_VERIFY_S,
      pull: false,
      service: { name: 'beat', image: 'busybox:1.37', command: 'sh -c "echo service up; sleep 3600"', replicas: 1 },
    },
  });
  try {
    const u = await v.run('DeployApp', { app: a.id }, 240_000);
    assert.ok(u.success, v.logsOf(u));
    assert.match(v.logsOf(u), /docker stack deploy/);
    assert.ok(docker('stack', 'ls', '--format', '{{.Name}}').split('\n').includes(`${P}svc`), 'a stack of its project');
    await v.write('UpdateApp', { app: a.id, config: { service: { ...a.config.service, replicas: 2 } } });
    assert.ok((await v.run('DeployApp', { app: a.id }, 240_000)).success);
    const two = await eventually(
      async () => docker('service', 'ls', '--filter', `name=${P}svc_beat`, '--format', '{{.Replicas}}').trim(),
      (r) => r.startsWith('2/2'),
      60_000,
    );
    assert.match(two, /^2\/2/);
    assert.ok((await v.run('DestroyApp', { app: a.id }, 120_000)).success);
  } finally {
    docker('stack', 'rm', `${P}svc`);
    await v.write('DeleteApp', { app: a.id }).catch(() => {});
    await v.write('DeleteSwarm', { swarm: swarm.id }).catch(() => {});
  }
});

// ------------------------------------------------------------------ adopting a lone container
test('a lone container is adopted as an image app; its first deploy recreates it under compose', async () => {
  docker('rm', '-f', `${P}lone`);
  docker('run', '-d', '--name', `${P}lone`, '-e', 'LONE=1', '--label', 'mine=yes', 'busybox:1.37', 'sh', '-c', 'echo lonely; sleep 3600');
  const before = docker('inspect', '-f', '{{.Id}}', `${P}lone`).trim();
  assert.ok(before);
  // Manage on the server is what it takes: a person with View and Attach only may not
  await v.as(`${P}eve`, `${P}eve-password`);
  const eve = (await v.read<any[]>('ListUsers')).find((u) => u.username === `${P}eve`);
  await v.write('UpdateUserCreateRights', { user: eve.id, enabled: true });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: eve.id },
    resource_target: { type: 'Server', id: 'local' },
    permission: { level: 'View', specific: ['Attach'] },
  });
  const as = await v.as(`${P}eve`, `${P}eve-password`);
  await assert.rejects(as.write('AdoptApp', { server: 'local', container: `${P}lone` }), /403/);

  const a = await v.write('AdoptApp', { server: 'local', container: `${P}lone`, name: `${P}adopted` });
  assert.equal(a.config.source, 'image');
  assert.equal(a.config.service.image, 'busybox:1.37');
  assert.equal(a.config.service.container_name, `${P}lone`);
  assert.match(a.config.service.command, /lonely/);
  assert.equal(a.config.service.labels, 'mine=yes');
  assert.equal(a.config.environment, 'LONE=1');
  assert.equal(docker('inspect', '-f', '{{.Id}}', `${P}lone`).trim(), before, 'adopting changes nothing on the server');

  const u = await v.run('DeployApp', { app: a.id });
  assert.ok(u.success, v.logsOf(u));
  assert.ok(
    u.logs.some((l: any) => l.stage === 'Adopted container' && /runs under compose/.test(l.stdout)),
    v.logsOf(u),
  );
  const now = docker('inspect', '-f', '{{.Id}} {{index .Config.Labels "com.docker.compose.project"}}', `${P}lone`).trim();
  assert.notEqual(now.split(' ')[0], before, 'a new container');
  assert.equal(now.split(' ')[1], `${P}adopted`, 'compose made it');
  assert.equal(docker('ps', '-a', '--filter', `id=${before}`, '--format', '{{.ID}}').trim(), '', 'the old one is gone');
  assert.equal((await v.read('GetApp', { app: a.id })).info.adopted_container, undefined);
  // a container compose made is its project's: adopt the project instead
  await assert.rejects(v.write('AdoptApp', { server: 'local', container: `${P}lone` }), /409/);
  assert.ok((await v.run('DestroyApp', { app: a.id })).success);
  await v.write('DeleteApp', { app: a.id });
});

test('an adopted container comes back as it was when its first deploy fails', async () => {
  docker('rm', '-f', `${P}keep`);
  docker('run', '-d', '--name', `${P}keep`, 'busybox:1.37', 'sleep', '3600');
  const before = docker('inspect', '-f', '{{.Id}}', `${P}keep`).trim();
  const a = await v.write('AdoptApp', { server: 'local', container: `${P}keep`, name: `${P}keep-app` });
  // a command that exits at once: Verify fails the deploy
  await v.write('UpdateApp', {
    app: a.id,
    config: { pull: false, verify_s: 5, service: { ...a.config.service, command: 'sh -c "exit 3"', restart: 'no' } },
  });
  const u = await v.run('DeployApp', { app: a.id });
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /is back as it was/);
  assert.equal(
    docker('inspect', '-f', '{{.Id}} {{.State.Running}}', `${P}keep`).trim(),
    `${before} true`,
    'the old container, running, under its name',
  );
  assert.equal((await v.read('GetApp', { app: a.id })).info.adopted_container, before, 'the next deploy tries again');
  await v.write('DeleteApp', { app: a.id });
  docker('rm', '-f', `${P}keep`);
});

// ------------------------------------------------------------------ an image app of a Build
test('an image app of a build: deploys its latest version, is redeployed by the next build, and pins a version', async () => {
  const b = await v.write('CreateBuild', {
    name: `${P}build`,
    config: {
      server_id: 'local',
      dockerfile: 'FROM busybox:1.37\nARG N=0\nRUN date +%s%N > /built\nCMD ["sh", "-c", "echo built; sleep 3600"]\n',
      image_tag: '',
    },
  });
  assert.ok((await v.run('RunBuild', { build: b.id }, 300_000)).success);
  const a = await v.write('CreateApp', {
    name: `${P}of-build`,
    config: {
      source: 'image',
      server_id: 'local',
      pull: false,
      verify_s: 2,
      service: { build_id: b.id, redeploy_after_build: true, stop_timeout_s: 1 },
    },
  });
  const u = await v.run('DeployApp', { app: a.id });
  assert.ok(u.success, v.logsOf(u));
  const image = async () => (await services(a.id))[0]?.container?.image as string | undefined;
  assert.equal(await image(), `${P}build:0.0.1`);
  const listed = (await v.read<any[]>('ListApps', { query: { names: [`${P}of-build`] } }))[0];
  assert.equal(listed.info.build_id, b.id);
  assert.equal(listed.info.deployed_version, '0.0.1');

  // the next build deploys it again, at the new version
  const u2 = await v.run('RunBuild', { build: b.id }, 300_000);
  assert.ok(u2.success, v.logsOf(u2));
  const redeploy = u2.logs.find((l: any) => l.stage === 'Redeploy');
  assert.ok(redeploy, v.logsOf(u2));
  const redeployed = await v.waitUpdate(/\(update (\w+)\)/.exec(redeploy.stdout)![1]!);
  assert.ok(redeployed.success, v.logsOf(redeployed));
  assert.equal(redeployed.operation, 'DeployApp');
  assert.equal(await image(), `${P}build:0.0.2`);

  // a version, this once
  const pinned = await v.run('DeployApp', { app: a.id, version: '0.0.1' });
  assert.ok(pinned.success, v.logsOf(pinned));
  assert.equal(await image(), `${P}build:0.0.1`);
  assert.deepEqual(
    (await v.read('GetApp', { app: a.id })).config.service.build_version,
    { major: 0, minor: 0, patch: 0 },
    'the app keeps following the latest',
  );
  const composed = await v.write('CreateApp', { name: `${P}not-built`, config: sleeper() });
  await assert.rejects(v.execute('DeployApp', { app: composed.id, version: '0.0.1' }), /400/);

  // auto update: the build's newer version is its update, applied by the poller once its delay passed
  await v.write('UpdateApp', {
    app: a.id,
    config: { service: { ...a.config.service, redeploy_after_build: false }, auto_update: true, auto_update_delay_minutes: 60 },
  });
  assert.ok((await v.run('RunBuild', { build: b.id }, 300_000)).success);
  const check = await v.write('CheckAppForUpdate', { app: a.id });
  assert.equal(check.update_available, true);
  assert.ok((await v.run('RunAutoUpdates', {})).success);
  await sleep(1500);
  assert.equal(await image(), `${P}build:0.0.1`, 'within its delay nothing moves');
  await v.write('UpdateApp', { app: a.id, config: { auto_update_delay_minutes: 0 } });
  assert.ok((await v.run('RunAutoUpdates', {})).success);
  assert.equal(await eventually(image, (x) => x === `${P}build:0.0.3`, 90_000), `${P}build:0.0.3`);
  // the auto update's run ends (its Verify) before the app is taken down
  await eventually(
    () => state(a.id),
    (x) => x !== 'Deploying',
    60_000,
  );
  await sleep(500);

  assert.ok((await v.run('DestroyApp', { app: a.id })).success);
  for (const x of [a, composed]) await v.write('DeleteApp', { app: x.id });
  await v.write('DeleteBuild', { build: b.id });
});

test('a label reaches the container as it is written, also one YAML would read as a date or a number', () => {
  const labels = 'built=2024-01-01\nn=1_000\nb=0b11\non=yes\nr=1:30';
  for (const swarm of [false, true]) {
    const text = imageAppCompose(AppServiceSchema.parse({ image: 'x', labels }), { image: 'x', swarm });
    for (const line of labels.split('\n')) assert.ok(text.includes(`${line.replace('=', ': "')}"\n`), text);
  }
});
