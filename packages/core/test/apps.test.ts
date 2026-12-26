import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Reads } from '@vigil/shared/api-calls';
import { RUN, startCore } from './helpers.ts';
import { DIND, ensureSwarmManager, SWARM_VERIFY_S } from './dind.ts';

// GitHub's API for one large repository, on loopback (Core reads it through VIGIL_GITHUB_API_URL; never the real one):
// 131 branches, read 100 a page, and 31 compose files
const BIG_BRANCHES = ['main', ...Array.from({ length: 130 }, (_, i) => `b${String(i + 1).padStart(3, '0')}`)];
const BIG_COMPOSE = [
  ...Array.from({ length: 30 }, (_, i) => `app-${String(i + 1).padStart(2, '0')}/compose.yaml`),
  'prometheus-grafana/compose.yaml',
];
const ghApi = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const path = url.pathname;
  if (path === '/repos/t-big/compose')
    return send(200, {
      default_branch: 'main',
      description: 'many compose files',
      private: false,
      stargazers_count: 0,
      html_url: 'http://127.0.0.1/t-big/compose',
    });
  if (path === '/repos/t-big/compose/branches') {
    const per = Number(url.searchParams.get('per_page') ?? 30);
    const page = Number(url.searchParams.get('page') ?? 1);
    return send(
      200,
      BIG_BRANCHES.slice((page - 1) * per, page * per).map((name) => ({ name })),
    );
  }
  if (path === '/repos/t-big/compose/git/trees/main')
    return send(200, {
      truncated: false,
      tree: [{ path: 'README.md', type: 'blob' }, ...BIG_COMPOSE.map((p) => ({ path: p, type: 'blob' }))],
    });
  const file = path.match(/^\/repos\/t-big\/compose\/contents\/(.+)$/);
  if (file && BIG_COMPOSE.includes(decodeURIComponent(file[1]!)))
    return res.writeHead(200, { 'content-type': 'text/plain' }).end('services:\n  web:\n    image: busybox:1.37\n');
  send(404, { message: 'Not Found' });
});
await new Promise<void>((r) => ghApi.listen(0, '127.0.0.1', r));

// its Docker names carry the run's tag (helpers.ts RUN): another run's suite on the same dind never meets them
const P = `t-${RUN}-`;
const v = await startCore({
  port: 9201,
  approveSignUps: true,
  env: { VIGIL_GITHUB_API_URL: `http://127.0.0.1:${(ghApi.address() as AddressInfo).port}` },
});
after(async () => {
  await v.stop();
  ghApi.close();
});

test('a UI app deploys, reports its services, stops, starts and is destroyed', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}app-ui`,
    config: {
      server_id: 'local',
      compose: 'services:\n  web:\n    image: busybox:1.37\n    command: ["sh","-c","echo up; sleep 3600"]\n',
      environment: 'GREETING=${{ secrets.GREETING }}',
    },
  });
  await v.write('CreateSecret', { name: 'GREETING', value: 'hello-secret-value', is_secret: true });
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.ok(!JSON.stringify(u).includes('hello-secret-value'), 'secret leaked into the update');
  const full = await v.read('GetApp', { app: s.id });
  assert.ok(!JSON.stringify(full).includes('hello-secret-value'), 'secret leaked into app info');
  await new Promise((r) => setTimeout(r, 2500));
  const services = await v.read('ListAppServices', { app: s.id });
  assert.equal(services[0].service, 'web');
  assert.equal(services[0].container.state, 'running');
  assert.ok((await v.run('StopApp', { app: s.id })).success);
  assert.ok((await v.run('StartApp', { app: s.id })).success);
  const hist = await v.read('ListAppDeployHistory', { app: s.id });
  assert.equal(hist.length, 1);
  assert.ok((await v.run('DestroyApp', { app: s.id })).success);
});

test('a reader sees only the app they were granted', async (t) => {
  const app = await v.write('CreateApp', { name: `${P}granted`, config: { server_id: 'local', compose: 'services: {}\n' } });
  t.after(() => v.write('DeleteApp', { app: app.id }));
  const other = await v.as('reader', 'reader-password');
  assert.deepEqual(await other.read('ListApps'), []);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: (await other.read('GetUser')).id },
    resource_target: { type: 'App', id: app.id },
    permission: { level: 'View', specific: [] },
  });
  assert.deepEqual(
    (await other.read<{ id: string }[]>('ListApps')).map((a) => a.id),
    [app.id],
  );
});

test('an app on a swarm deploys with docker stack deploy, and its services and tasks can be inspected', async (t) => {
  const manager = ensureSwarmManager();
  if (!manager) return t.skip('dind is not a swarm manager');
  const swarm = await v.write('CreateSwarm', { name: `${P}app-swarm`, config: { server_ids: ['local'] } });
  const s = await v.write('CreateApp', {
    name: `${P}app-sw`,
    config: {
      server_id: 'local',
      swarm_id: swarm.id,
      verify_s: SWARM_VERIFY_S,
      compose: 'services:\n  web:\n    image: busybox:1.37\n    command: ["sh","-c","echo ${{ secrets.SW_TOKEN }}; sleep 3600"]\n',
    },
  });
  await v.write('CreateSecret', { name: 'SW_TOKEN', value: 'swarm-secret-value', is_secret: true });
  try {
    const u = await v.run('DeployApp', { app: s.id });
    assert.ok(u.success, v.logsOf(u));
    const sw = await v.read('InspectAppSwarm', { app: s.id });
    assert.ok(
      sw.services.some((x: any) => x.name === `${P}app-sw_web`),
      JSON.stringify(sw),
    );
    const svc = await v.read('InspectAppSwarmService', { app: s.id, service: 'web' });
    assert.equal(svc.Spec.Name, `${P}app-sw_web`);
    assert.ok(!JSON.stringify(svc).includes('swarm-secret-value'), 'the secret reached the inspect');
    await assert.rejects(v.read('InspectAppSwarmService', { app: s.id, service: '../x' }), /400/);
    // its state comes from the swarm's tasks, restart re-rolls the services, stop is not a swarm thing
    let state = '';
    for (let i = 0; i < 40 && state !== 'Running'; i++) {
      await new Promise((r) => setTimeout(r, 500));
      state = (await v.read('GetApp', { app: s.id })).state;
    }
    assert.equal(state, 'Running');
    const restarted = await v.run('RestartApp', { app: s.id });
    assert.ok(restarted.success, v.logsOf(restarted));
    const stopped = await v.run('StopApp', { app: s.id });
    assert.ok(!stopped.success && /runs on a swarm/.test(v.logsOf(stopped) + JSON.stringify(stopped)), v.logsOf(stopped));
    const destroyed = await v.run('DestroyApp', { app: s.id });
    assert.ok(destroyed.success, v.logsOf(destroyed));
    const left = execFileSync('docker', ['service', 'ls', '--format', '{{.Name}}'], {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
    });
    assert.ok(!left.includes(`${P}app-sw_web`), `the swarm service outlived DestroyApp: ${left}`);
    // destroy waits until the app's network is gone too: a deploy straight after works (it failed with "network
    // t-app-sw_default not found" while the swarm was still removing it)
    const nets = execFileSync('docker', ['network', 'ls', '--format', '{{.Name}}'], {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
    });
    assert.ok(!nets.includes(`${P}app-sw_default`), `the app's network outlived DestroyApp: ${nets}`);
    const again = await v.run('DeployApp', { app: s.id });
    assert.ok(again.success, v.logsOf(again));
    // a swarm deploy that fails says why
    const bad = await v.write('CreateApp', {
      name: `${P}app-sw-bad`,
      config: {
        server_id: 'local',
        swarm_id: swarm.id,
        compose:
          'services:\n  web:\n    image: busybox:1.37\n    networks: [nowhere]\nnetworks:\n  nowhere:\n    external: true\n    name: t-app-no-such-net\n',
      },
    });
    try {
      const failed = await v.run('DeployApp', { app: bad.id });
      assert.ok(!failed.success, v.logsOf(failed));
      assert.match(v.logsOf(failed), /t-app-no-such-net/, `the failure names no reason: ${JSON.stringify(failed.logs)}`);
    } finally {
      await v.write('DeleteApp', { app: bad.id }).catch(() => {});
    }
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
    await v.write('DeleteSwarm', { swarm: swarm.id }).catch(() => {});
  }
});

test('ClearGitCache empties the clones on every connected server, and is for admins only', async () => {
  const u = await v.run('ClearGitCache', {});
  assert.ok(u.success, v.logsOf(u));
  assert.ok(
    u.logs.some((l: any) => l.stage === 'Clear local'),
    v.logsOf(u),
  );
  const other = await v.as('cache-reader', 'cache-reader-password');
  await assert.rejects(other.execute('ClearGitCache', {}), { status: 403 });
});

test('the deploy wizard reads every branch and compose file of a large repository (not the first 100 and 24)', async () => {
  const r = await v.read('InspectGitRepo', { repo: 't-big/compose' });
  assert.ok(r.branches.includes(r.default_branch), `the default branch ${r.default_branch} is not offered`);
  assert.equal(r.branches.length, BIG_BRANCHES.length, `${r.branches.length} branches`);
  assert.equal(r.compose_files.length, BIG_COMPOSE.length, `${r.compose_files.length} compose files`);
  assert.ok(
    r.compose_files.some((f: any) => f.path.startsWith('prometheus-grafana/')),
    'prometheus-grafana cannot be picked',
  );
  assert.ok(
    r.compose_files.every((f: any) => f.summary.services?.length === 1),
    'each compose file was read',
  );
});

test('deleting an app removes the folder Vigil made for it, a name that would share it is refused, and its updates keep its name', async () => {
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const folder = join(v.dataDir, 'agent', 'apps', `${P}del-folder`);
  const a = await v.write('CreateApp', {
    name: `${P}del-folder`,
    config: { server_id: 'local', compose: 'services:\n  a:\n    image: busybox:1.37\n    command: ["sleep","3600"]\n' },
  });
  // another app whose name comes to the same folder is refused (it would share the folder and project)
  await assert.rejects(
    v.write('CreateApp', {
      name: `${P.toUpperCase()}Del Folder`,
      config: { server_id: 'local', compose: 'services:\n  b:\n    image: busybox:1.37\n' },
    }),
    new RegExp(`409.*${P}del-folder`),
  );
  try {
    const u = await v.run('DeployApp', { app: a.id });
    assert.ok(u.success, v.logsOf(u));
    assert.ok(existsSync(folder), 'the deploy wrote no folder');
    await v.run('DestroyApp', { app: a.id });
    await v.write('DeleteApp', { app: a.id });
    assert.ok(!existsSync(folder), 'the deleted app left its folder');
    // the Delete update (recorded after the app is gone) still names it
    const ups = await v.read<any[]>('ListActivity', { target: { type: 'App', id: a.id } });
    const del = ups.find((x) => x.operation === 'DeleteApp');
    assert.equal(del?.target_name, `${P}del-folder`, JSON.stringify(del));
  } finally {
    await v.run('DestroyApp', { app: a.id }).catch(() => {});
    await v.write('DeleteApp', { app: a.id }).catch(() => {});
  }
});

test('an app counts its running services as services: one service with two replicas is one service, two containers', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}replicas`,
    config: {
      server_id: 'local',
      compose: 'services:\n  a:\n    image: busybox:1.37\n    command: ["sleep","3600"]\n    deploy:\n      replicas: 2\n',
    },
  });
  try {
    const u = await v.run('DeployApp', { app: s.id });
    assert.ok(u.success, v.logsOf(u));
    let info: any = {};
    for (let i = 0; i < 40 && info.running !== 2; i++) {
      await new Promise((r) => setTimeout(r, 500));
      info = (await v.read<any[]>('ListApps')).find((x) => x.id === s.id)?.info ?? {};
    }
    assert.deepEqual(
      [info.services_running, (info.services ?? []).length, info.running, info.containers],
      [1, 1, 2, 2],
      JSON.stringify(info),
    );
    const services = await v.read<Reads['ListAppServices']['result']>('ListAppServices', { app: s.id });
    assert.equal(services.length, 1);
    const [service] = services;
    assert.equal(service.service, 'a');
    assert.ok(service.container);
    const names = [service.container, ...(service.additional_containers ?? [])].map((c) => c.name);
    assert.equal(new Set(names).size, 2, 'the row must carry both replicas exactly once');
    assert.equal(names.length, 2);
    const all = await v.read<Reads['ListAllAppServices']['result']>('ListAllAppServices');
    assert.deepEqual(
      names.sort(),
      all
        .filter((x) => x.app_id === s.id)
        .map((x) => x.container.name)
        .sort(),
    );
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
});

test("when a deploy ends, the browsers hear the app's new state at once (not at its next container change)", async () => {
  const WebSocket = (await import('ws')).default;
  const s = await v.write('CreateApp', {
    name: `${P}state-after`,
    config: { server_id: 'local', compose: 'services:\n  a:\n    image: busybox:1.37\n    command: ["sleep","3600"]\n' },
  });
  const states: string[] = [];
  const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: v.cookie } });
  await new Promise((r) => ws.once('open', r));
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.t === 'event' && m.e?.type === 'resource' && m.e.target?.id === s.id && m.e.state) states.push(m.e.state);
  });
  try {
    const u = await v.run('DeployApp', { app: s.id });
    assert.ok(u.success, v.logsOf(u));
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(states.includes('Deploying'), `no Deploying heard: ${states.join(', ')}`);
    assert.equal(states[states.length - 1], 'Running', `the last state heard: ${states.join(', ')}`);
  } finally {
    ws.close();
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
});

test("a swarm app's service logs are followed live through its manager (every node's tasks), secrets hidden, Logs required", async (t) => {
  const manager = ensureSwarmManager();
  if (!manager) return t.skip('dind is not a swarm manager');
  const WebSocket = (await import('ws')).default;
  const swarm = await v.write('CreateSwarm', { name: `${P}svclog-swarm`, config: { server_ids: ['local'] } });
  await v.write('CreateSecret', { name: 'SVCLOG_TOKEN', value: 'svclog-secret-value', is_secret: true });
  const s = await v.write('CreateApp', {
    name: `${P}svclog`,
    config: {
      server_id: 'local',
      swarm_id: swarm.id,
      verify_s: SWARM_VERIFY_S,
      compose:
        'services:\n  talker:\n    image: busybox:1.37\n    command: ["sh","-c","i=0; while true; do i=$$((i+1)); echo talker line $$i token ${{ secrets.SVCLOG_TOKEN }}; sleep 1; done"]\n',
    },
  });
  const plain = await v.write('CreateApp', {
    name: `${P}svclog-compose`,
    config: { server_id: 'local', compose: 'services:\n  a:\n    image: busybox:1.37\n    command: ["sleep","3600"]\n' },
  });
  const follow = (cookie: string, params: Record<string, string>, want = 3) =>
    new Promise<{ lines: string[]; error?: string }>((resolve) => {
      const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie } });
      const lines: string[] = [];
      const done = (error?: string) => {
        clearTimeout(timer);
        ws.close();
        resolve({ lines, error });
      };
      const timer = setTimeout(() => done('no lines in time'), 25_000);
      ws.on('open', () => ws.send(JSON.stringify({ t: 'stream', id: 'f1', kind: 'service_logs', params: { tail: '20', ...params } })));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.id !== 'f1') return;
        if (m.t === 'end') return done(m.error ?? 'ended');
        if (m.t === 'data') {
          lines.push(String(m.d?.text ?? ''));
          if (lines.length >= want) done();
        }
      });
    });
  try {
    const u = await v.run('DeployApp', { app: s.id });
    assert.ok(u.success, v.logsOf(u));
    let state = '';
    for (let i = 0; i < 60 && state !== 'Running'; i++) {
      await new Promise((r) => setTimeout(r, 500));
      state = (await v.read('GetApp', { app: s.id })).state;
    }
    assert.equal(state, 'Running');
    const live = await follow(v.cookie, { app: s.id, service: 'talker' });
    assert.ok(live.lines.length >= 3, `no live lines: ${live.error}`);
    assert.ok(
      live.lines.every((l) => /talker line \d+ token/.test(l)),
      JSON.stringify(live.lines.slice(0, 3)),
    );
    assert.ok(!live.lines.join('\n').includes('svclog-secret-value'), 'the secret reached the stream');
    assert.ok(live.lines.some((l) => l.includes('«secret»')));
    // refusals: no Logs, an unknown service, a compose app
    const reader = await v.as('svclog-reader', 'svclog-reader-password');
    const rid = (await reader.read('GetUser')).id;
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: rid },
      resource_target: { type: 'App', id: s.id },
      permission: { level: 'View', specific: [] },
    });
    assert.match((await follow(reader.cookie, { app: s.id, service: 'talker' })).error ?? '', /Logs/);
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: rid },
      resource_target: { type: 'App', id: s.id },
      permission: { level: 'View', specific: ['Logs'] },
    });
    assert.ok((await follow(reader.cookie, { app: s.id, service: 'talker' }, 1)).lines.length >= 1, 'a reader with Logs gets no lines');
    assert.match((await follow(v.cookie, { app: s.id, service: 'nobody' })).error ?? '', /no service nobody/);
    assert.match((await follow(v.cookie, { app: plain.id, service: 'a' })).error ?? '', /not deployed to a swarm/);
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    for (const id of [s.id, plain.id]) await v.write('DeleteApp', { app: id }).catch(() => {});
    await v.write('DeleteSwarm', { swarm: swarm.id }).catch(() => {});
    await v.write('DeleteSecret', { name: 'SVCLOG_TOKEN' }).catch(() => {});
  }
});
