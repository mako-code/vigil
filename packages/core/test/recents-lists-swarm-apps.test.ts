/**
 * Recently viewed with times, numeric list sort, processes without /proc, ListPorts' filter, the network topology's
 * plumbing and swarm task owners, git provider domains from config, commit messages, swarm apps (logs, run, manager
 * resolution, deploy with services, state after a restart), tracked env files, and the engine stream's items
 * (skip_secret_interp to the agent, the update check's container, one ListSecrets).
 *
 * A real Core on the sandboxed dind (tcp://127.0.0.1:23750, a swarm manager), a standalone inbound agent with its own
 * secret, and a smart-HTTP git server (git http-backend) on 127.0.0.1. Everything made here is named wx3-… and removed
 * at the end.
 */
import { fileURLToPath } from 'node:url';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCore, type Vigil, agentBin } from './helpers.ts';
import { DIND, ensureSwarmManager, RUN, SWARM_VERIFY_S } from './dind.ts';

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
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'wx3',
      GIT_AUTHOR_EMAIL: 'wx3@localhost',
      GIT_COMMITTER_NAME: 'wx3',
      GIT_COMMITTER_EMAIL: 'wx3@localhost',
    },
  });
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
async function eventually<T>(fn: () => Promise<T>, ok: (x: T) => boolean, ms = 30_000, step = 500): Promise<T> {
  const t0 = Date.now();
  let last = await fn();
  while (!ok(last) && Date.now() - t0 < ms) {
    await sleep(step);
    last = await fn();
  }
  return last;
}
const swarmManager = ensureSwarmManager;

// what it makes on the shared dind (containers, apps' projects and networks, images, swarm services) carries the
// run's tag (dind.ts RUN), and the sweep takes only this run's; names that stay in its own Core keep wx3-
const P = `wx3-${RUN}-`;
const LOCAL_SECRET = 'wx3-agent-local-s3cr3t';
const CORE_SECRET = 'wx3-core-s3cr3t';
const SW_SECRET = 'wx3-swarm-variable-s3cr3t';

let v: Vigil;
let agentProc: ChildProcess | undefined;
let agentPort = 0;
let agentDir = '';
let gitRoot = '';
let gitPort = 0;
let gitHttp: Server | undefined;
let scratch = '';
let repoUrl = '';

/** A smart-HTTP git server (clone and push) over `git http-backend`, the CGI git ships with. */
function gitServer(root: string): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const child = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'wx3',
        REMOTE_ADDR: '127.0.0.1',
        REQUEST_METHOD: req.method ?? 'GET',
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: String(req.headers['content-type'] ?? ''),
        HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let started = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (started) return void res.write(chunk);
      head = Buffer.concat([head, chunk]);
      const crlf = head.indexOf('\r\n\r\n');
      const lf = head.indexOf('\n\n');
      const at = crlf >= 0 ? crlf : lf;
      if (at < 0) return;
      for (const line of head.subarray(0, at).toString().split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const k = line.slice(0, i).trim();
        const val = line.slice(i + 1).trim();
        if (k.toLowerCase() === 'status') res.statusCode = parseInt(val, 10);
        else res.setHeader(k, val);
      }
      started = true;
      res.write(head.subarray(at + (crlf >= 0 ? 4 : 2)));
    });
    child.stdout.on('end', () => res.end());
    child.on('error', () => res.end());
  });
}

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'wx3-scratch-'));
  // a bare repo with a compose file, served over smart HTTP
  gitRoot = mkdtempSync(join(tmpdir(), 'wx3-git-'));
  execFileSync('git', ['init', '--bare', '-b', 'main', join(gitRoot, 'wx3', 'app.git')]);
  const work = join(scratch, 'work');
  execFileSync('git', ['init', '-b', 'main', work]);
  writeFileSync(join(work, 'compose.yaml'), 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n');
  git(work, 'add', '.');
  git(work, 'commit', '-m', 'first');
  git(work, 'push', join(gitRoot, 'wx3', 'app.git'), 'main');
  gitPort = await freePort();
  gitHttp = gitServer(gitRoot);
  await new Promise<void>((r) => gitHttp!.listen(gitPort, '127.0.0.1', () => r()));
  repoUrl = `http://127.0.0.1:${gitPort}/wx3/app.git`;

  // a standalone agent holding its own secret (never sent to Core)
  agentPort = await freePort();
  agentDir = mkdtempSync(join(tmpdir(), 'wx3-agent-'));
  agentProc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_PORT: String(agentPort),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_ROOT_DIR: agentDir,
      VIGIL_CORE_ADDRESS: '',
      VIGIL_SECRET_WX3_TOKEN: LOCAL_SECRET,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    if (
      await fetch(`http://127.0.0.1:${agentPort}/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await sleep(250);
  }
  v = await startCore({
    port: 9181,
    env: {
      VIGIL_SECRET_WX3_CORE: CORE_SECRET,
      VIGIL_RESOURCE_POLL_INTERVAL_S: '3600',
      VIGIL_GIT_PROVIDERS: JSON.stringify([{ domain: 'Git.WX3.example', accounts: [] }]),
    },
  });
  await v.write('CreateServer', { name: 'wx3-inbound', config: { address: `ws://127.0.0.1:${agentPort}` } });
  await eventually(
    () => v.read('GetServerState', { server: 'wx3-inbound' }),
    (s: any) => s?.status === 'Ok' || s?.state === 'Ok' || s === 'Ok',
    20_000,
  );
});

after(async () => {
  await v?.stop();
  agentProc?.kill();
  await new Promise<void>((r) => (gitHttp ? gitHttp.close(() => r()) : r()));
  // only this run's (their names start with P): another run's on the same dind and swarm are not ours to remove
  for (const svc of docker('service', 'ls', '--format', '{{.Name}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('service', 'rm', svc);
  await sleep(1000);
  for (const c of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rm', '-f', c);
  for (const n of docker('network', 'ls', '--format', '{{.Name}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('network', 'rm', n);
  for (const img of docker('images', '--format', '{{.Repository}}:{{.Tag}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rmi', '-f', img);
  for (const d of [agentDir, gitRoot, scratch]) if (d) rmSync(d, { recursive: true, force: true });
});

// ------------------------------------------------------------------ 1. recently viewed
test('NoteRecentlyViewed keeps when each was opened: recents stays ids per type, recently_viewed orders across types', async () => {
  const { recentsOf } = await import('../src/users.ts');
  const r = recentsOf({ App: [['old', 100], ['new', 300], 'junk', ['new', 50]], Server: [['srv', 500]], Build: 'junk' } as never);
  assert.deepEqual(r.recents, { App: ['old', 'new'], Server: ['srv'] });
  assert.deepEqual(
    r.recently_viewed!.map((x) => `${x.type}:${x.id}:${x.ts}`),
    ['Server:srv:500', 'App:new:300', 'App:old:100'],
  );

  // real resources (Core keeps only resources that exist and the caller can read)
  const oldA = (await v.write('CreateApp', { name: 'wx3-old-a', config: { server_id: 'local', compose: 'services: {}\n' } })).id;
  const oldB = (await v.write('CreateApp', { name: 'wx3-old-b', config: { server_id: 'local', compose: 'services: {}\n' } })).id;
  const dep = (
    await v.write('CreateApp', { name: 'wx3-dep', config: { server_id: 'local', source: 'image', service: { image: 'busybox:1.37' } } })
  ).id;
  const srv = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local').id;
  await v.write('NoteRecentlyViewed', { target: { type: 'App', id: oldA } });
  await sleep(5);
  await v.write('NoteRecentlyViewed', { target: { type: 'Server', id: srv } });
  await sleep(5);
  const pushed = await v.write('NoteRecentlyViewed', { target: { type: 'App', id: oldB } });
  assert.ok(pushed.ts > 0);
  await sleep(5);
  await v.write('NoteRecentlyViewed', { target: { type: 'App', id: dep } });
  const me = await v.read('GetUser');
  // the API's shape: ids per type, newest first
  assert.deepEqual(me.recents.App, [dep, oldB, oldA]);
  assert.deepEqual(me.recents.Server, [srv]);
  // across types, newest first
  assert.deepEqual(
    me.recently_viewed.map((x: any) => `${x.type}:${x.id}`),
    [`App:${dep}`, `App:${oldB}`, `Server:${srv}`, `App:${oldA}`],
  );
  assert.ok(me.recently_viewed[0].ts >= me.recently_viewed[1].ts && me.recently_viewed[1].ts > 0);
  // /auth/me says the same
  const auth = (await (await v.fetch('/auth/me')).json()) as {
    user: { recents: Record<string, string[]>; recently_viewed: { id: string }[] };
  };
  assert.deepEqual(auth.user.recents.App, [dep, oldB, oldA]);
  assert.equal(auth.user.recently_viewed[0].id, dep);
  // a resource that does not exist is not kept
  await assert.rejects(v.write('NoteRecentlyViewed', { target: { type: 'App', id: 'wx3-no-such-app' } }), /404/);
  for (const id of [oldA, oldB]) await v.write('DeleteApp', { app: id });
  await v.write('DeleteApp', { app: dep });
  await assert.rejects(v.write('NoteRecentlyViewed', { target: { type: 'Nope', id: 'x' } }), /400/);
});

// ------------------------------------------------------------------ 2. list sort
test('List<Plural> sort orders numbers as numbers and names as people read them; nothing last either way', async () => {
  const { compareByField } = await import('../src/modules/resources-api.ts');
  const xs = [
    { name: 'a', info: { n: 9 } },
    { name: 'b', info: { n: 100 } },
    { name: 'c', info: {} },
    { name: 'd', info: { n: 10 } },
  ];
  assert.deepEqual(
    [...xs].sort(compareByField('n')).map((x) => x.name),
    ['a', 'd', 'b', 'c'],
  );
  assert.deepEqual(
    [...xs].sort(compareByField('n', true)).map((x) => x.name),
    ['b', 'd', 'a', 'c'],
  );
  for (const name of ['wx3-sort-10', 'wx3-sort-9', 'wx3-sort-1'])
    await v.write('CreateApp', { name, config: { server_id: 'local', compose: 'services: {}\n' } });
  const names = async (desc: boolean) =>
    ((await v.read('ListApps', { sort: 'name', sort_desc: desc })) as any[]).map((x) => x.name).filter((n) => n.startsWith('wx3-sort-'));
  assert.deepEqual(await names(false), ['wx3-sort-1', 'wx3-sort-9', 'wx3-sort-10']);
  assert.deepEqual(await names(true), ['wx3-sort-10', 'wx3-sort-9', 'wx3-sort-1']);
  for (const name of ['wx3-sort-10', 'wx3-sort-9', 'wx3-sort-1']) await v.write('DeleteApp', { app: name });
});

// ------------------------------------------------------------------ 3. processes
test("ListServerProcesses answers on a host without /proc (ps), with each process's user", async () => {
  const ps = (await v.read('ListServerProcesses', { server: 'local' })) as any[];
  assert.ok(ps.length > 5, `only ${ps.length} processes`);
  assert.ok(
    ps.some((p) => p.pid === 1),
    'no pid 1',
  );
  assert.ok(ps.every((p) => typeof p.mem_mb === 'number' && typeof p.cpu_perc === 'number' && p.name));
  if (process.platform !== 'linux')
    assert.ok(
      ps.some((p) => p.pid === 1 && p.user === 'root'),
      JSON.stringify(ps.find((p) => p.pid === 1)),
    );
});

// ------------------------------------------------------------------ 6. git provider domains from config
test("a git provider domain set up in Core's config is a host non-admins may browse; others stay refused", async () => {
  await v.as('wx3-eve', 'wx3-eve-password-1');
  const eve = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'wx3-eve');
  await v.write('UpdateUserCreateRights', { user: eve.id, enabled: true });
  const as = await v.as('wx3-eve', 'wx3-eve-password-1');
  // only GitHub is listed today, so a known other host answers [] (no network), an unknown one is refused
  assert.deepEqual(await as.read('ListGitRepos', { provider: 'git.wx3.example' }), []);
  await assert.rejects(as.read('ListGitRepos', { provider: 'evil.wx3.example' }), /403/);
});

// ------------------------------------------------------------------ 7. commit messages
test('WriteAppFile commits with the message given (sanitised), or the default', async () => {
  const s = await v.write('CreateApp', {
    name: 'wx3-gitapp',
    config: { server_id: 'local', repo: repoUrl, branch: 'main', files: ['compose.yaml'] },
  });
  try {
    const one = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "60"]\n';
    await v.write('WriteAppFile', {
      app: s.id,
      file_path: 'compose.yaml',
      contents: one,
      message: '  wx3: shorter sleep\u001b[31m  \r\n\r\n\r\n\r\nWhy: a test\u0000   ',
    });
    const bare = join(gitRoot, 'wx3', 'app.git');
    assert.equal(git(bare, 'log', '-1', '--format=%B', 'main').trim(), 'wx3: shorter sleep[31m\n\nWhy: a test');
    assert.equal(git(bare, 'show', 'main:compose.yaml'), one);
    await v.write('WriteAppFile', { app: s.id, file_path: 'compose.yaml', contents: one.replace('60', '61'), message: ' \n\t ' });
    assert.equal(git(bare, 'log', '-1', '--format=%s', 'main').trim(), 'Vigil: update compose.yaml');
    await v.write('WriteAppFile', { app: s.id, file_path: 'compose.yaml', contents: one.replace('60', '62') });
    assert.equal(git(bare, 'log', '-1', '--format=%s', 'main').trim(), 'Vigil: update compose.yaml');
  } finally {
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
});

// ------------------------------------------------------------------ 9. tracked env files
test('additional env files: a tracked one is read, shown and weighed by DeployAppIfChanged; an untracked one only goes to compose', async () => {
  const dir = mkdtempSync(join(scratch, 'env-'));
  await v.write('CreateSecret', { name: 'WX3_ENV_SECRET', value: 'wx3-env-s3cr3t-value', is_secret: true });
  writeFileSync(
    join(dir, 'compose.yaml'),
    'services:\n  app:\n    image: busybox:1.37\n    command: ["sh", "-c", "echo wx3-env-up $$S; sleep 3600"]\n    environment:\n      A: "${A}"\n      U: "${U}"\n      S: "${S}"\n',
  );
  writeFileSync(join(dir, '.env.tracked'), 'A=one\n');
  writeFileSync(join(dir, '.env.untracked'), 'U=wx3-untracked-value\n');
  const s = await v.write('CreateApp', {
    name: `${P}env`,
    config: {
      server_id: 'local',
      source: 'host',
      directory: dir,
      pull: false,
      environment: 'S=${{ secrets.WX3_ENV_SECRET }}',
      env_files: [
        { path: '.env.tracked', track: true },
        { path: '.env.untracked', track: false },
        { path: '.env.missing', track: true },
      ],
    },
  });
  try {
    await v.write('RefreshApp', { app: s.id });
    const got = await v.read('GetApp', { app: s.id });
    const paths = (got.info.repo_files ?? []).map((f: any) => f.path).sort();
    assert.deepEqual(paths, ['.env.tracked', 'compose.yaml']);
    assert.ok(!JSON.stringify(got).includes('wx3-untracked-value'), "an untracked env file's contents reached Core");
    assert.deepEqual(got.info.missing_files, ['.env.missing']);

    const u = await v.run('DeployApp', { app: s.id });
    assert.ok(u.success, v.logsOf(u));
    // the untracked file still reaches compose (--env-file)
    const env = docker('inspect', '-f', '{{json .Config.Env}}', `${P}env-app-1`);
    assert.ok(env.includes('U=wx3-untracked-value') && env.includes('A=one'), env);
    // a compose app's logs: secrets hidden, also from a search (a term cannot find one out); services are names
    const logs = (await eventually(
      () => v.read('GetAppLog', { app: s.id, tail: 20 }),
      (ls: any[]) => ls.some((l) => l.text.includes('wx3-env-up')),
      20_000,
    )) as any[];
    assert.ok(
      logs.some((l) => l.text.includes('wx3-env-up')),
      JSON.stringify(logs),
    );
    assert.ok(!JSON.stringify(logs).includes('wx3-env-s3cr3t-value'), 'the secret reached the logs');
    assert.equal(((await v.read('SearchAppLog', { app: s.id, terms: ['wx3-env-up'] })) as any[]).length, 1);
    assert.deepEqual(await v.read('SearchAppLog', { app: s.id, terms: ['wx3-env-s3cr3t-value'] }), []);
    await assert.rejects(v.read('GetAppLog', { app: s.id, services: ['--since=1h'] }), /400/);

    writeFileSync(join(dir, '.env.untracked'), 'U=wx3-untracked-changed\n');
    const same = await v.run('DeployApp', { only_if_changed: true, app: s.id });
    assert.ok(same.success && /Nothing changed/.test(v.logsOf(same)), v.logsOf(same));

    writeFileSync(join(dir, '.env.tracked'), 'A=two\n');
    const changed = await v.run('DeployApp', { only_if_changed: true, app: s.id });
    assert.ok(changed.success && /\.env\.tracked changed/.test(v.logsOf(changed)), v.logsOf(changed));
    const env2 = docker('inspect', '-f', '{{json .Config.Env}}', `${P}env-app-1`);
    assert.ok(env2.includes('A=two'), env2);
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
    await v.write('DeleteSecret', { name: 'WX3_ENV_SECRET' }).catch(() => {});
  }
});

// ------------------------------------------------------------------ 10. the engine stream's items
test('skip_secret_interp reaches the agent for image apps, builds and repos; ListSecrets has one answer', async () => {
  // image apps: with interpolation off the agent leaves ${{ secrets.WX3_TOKEN }} as written (compose reads $$ as a $);
  // on, it fills its own secret
  const mk = (name: string, skip: boolean) =>
    v.write('CreateApp', {
      name,
      config: {
        server_id: 'wx3-inbound',
        skip_secret_interp: skip,
        source: 'image',
        service: {
          image: 'busybox:1.37',
          container_name: name,
          networks: 'bridge',
          command: 'sleep 3600',
          restart: 'no',
          stop_timeout_s: 1,
        },
        environment: skip ? 'T=$${{ secrets.WX3_TOKEN }}' : 'T=${{ secrets.WX3_TOKEN }}',
      },
    });
  const skip = await mk(`${P}dep-skip`, true);
  const fill = await mk(`${P}dep-fill`, false);
  try {
    for (const d of [skip, fill]) {
      const u = await v.run('DeployApp', { app: d.id });
      assert.ok(u.success, v.logsOf(u));
      assert.ok(!JSON.stringify(u).includes(LOCAL_SECRET), 'the agent-local secret reached Core');
    }
    assert.match(docker('inspect', '-f', '{{json .Config.Env}}', `${P}dep-skip`), /T=\$\{\{ secrets\.WX3_TOKEN \}\}/);
    assert.ok(docker('inspect', '-f', '{{json .Config.Env}}', `${P}dep-fill`).includes(`T=${LOCAL_SECRET}`));
  } finally {
    for (const d of [skip, fill]) {
      await v.run('DestroyApp', { app: d.id }).catch(() => {});
      await v.write('DeleteApp', { app: d.id }).catch(() => {});
    }
  }

  // builds: the build args stay as written. The build runs on wx3-inbound's own agent (Runs on: the server; one agent
  // is one server or build machine: an agent machine at that agent's address is refused)
  const inbound = await v.read('GetServer', { server: 'wx3-inbound' });
  const b = await v.write('CreateBuild', {
    name: `${P}skip-build`,
    config: {
      server_id: inbound.id,
      skip_secret_interp: true,
      image_tag: 'wx3',
      dockerfile: 'FROM busybox:1.37\nARG T\nRUN echo "T=$T" > /t.txt\n',
      build_args: 'T=${{ secrets.WX3_TOKEN }}',
    },
  });
  try {
    const u = await v.run('RunBuild', { build: b.id }, 180_000);
    assert.ok(u.success, v.logsOf(u));
    assert.equal(docker('run', '--rm', `${P}skip-build:wx3`, 'cat', '/t.txt').trim(), 'T=${{ secrets.WX3_TOKEN }}');
  } finally {
    await v.write('DeleteBuild', { build: b.id }).catch(() => {});
  }

  // ListSecrets: diagnostics.ts's (Core's names, plus the agent's with a target)
  assert.deepEqual(await v.read('ListSecrets'), ['WX3_CORE']);
  assert.deepEqual(await v.read('ListSecrets', { target: { type: 'Server', id: 'wx3-inbound' } }), ['WX3_CORE', 'WX3_TOKEN']);
});

// ------------------------------------------------------------------ 4, 5, 8. swarm: ports, topology, swarm apps
test('swarm apps: manager resolved from the swarm, deploy with services says so, logs per service, run refused, Running after a restart; ports honour the filter; topology owners', async (t) => {
  if (!swarmManager()) return t.skip('dind is not a swarm manager');
  const swarm = await v.write('CreateSwarm', { name: 'wx3-swarm', config: { server_ids: ['local'] } });
  await v.write('CreateSecret', { name: 'WX3_SW_SECRET', value: SW_SECRET, is_secret: true });
  const compose = [
    'services:',
    '  web:',
    '    image: busybox:1.37',
    '    command: ["sh", "-c", "while true; do echo wx3-hello ${{ secrets.WX3_SW_SECRET }}; sleep 1; done"]',
    '    ports: ["25181:80"]',
    '  side:',
    '    image: busybox:1.37',
    '    command: ["sh", "-c", "while true; do echo wx3-side; sleep 1; done"]',
    '',
  ].join('\n');
  // no server: the swarm's manager is resolved
  const s = await v.write('CreateApp', { name: `${P}sw`, config: { swarm_id: swarm.id, verify_s: SWARM_VERIFY_S, compose: compose } });
  const dep = await v.write('CreateApp', {
    name: `${P}swdep`,
    config: {
      swarm_id: swarm.id,
      verify_s: SWARM_VERIFY_S,
      source: 'image',
      service: { image: 'busybox:1.37', networks: 'bridge', command: 'sleep 3600', stop_timeout_s: 1, replicas: 1 },
    },
  });
  const local = await v.read('GetServer', { server: 'local' });
  try {
    assert.equal(s.config.server_id, '');
    const u = await v.run('DeployApp', { app: s.id, services: ['web'] });
    assert.ok(u.success, v.logsOf(u));
    assert.match(v.logsOf(u), /deploys as a whole: deploying every service \(asked for web\)/);
    const listed = ((await v.read('ListApps')) as any[]).find((x) => x.id === s.id);
    assert.equal(listed.info.server_id, local.id);

    const state = async () => (await v.read('GetApp', { app: s.id })).state;
    assert.equal(await eventually(state, (x) => x === 'Running', 60_000), 'Running');

    // logs: each service's, merged, secrets hidden
    const logs = (await eventually(
      () => v.read('GetAppLog', { app: s.id, tail: 50 }),
      (ls: any[]) => ls.some((l) => l.source === 'web') && ls.some((l) => l.source === 'side'),
      30_000,
    )) as any[];
    assert.ok(
      logs.some((l) => l.source === 'web' && l.text.includes('wx3-hello')),
      JSON.stringify(logs.slice(0, 5)),
    );
    assert.ok(!JSON.stringify(logs).includes(SW_SECRET), 'the secret reached the logs');
    const found = (await v.read('SearchAppLog', { app: s.id, terms: ['wx3-hello'] })) as any[];
    assert.ok(
      found.length > 0 && found.every((l) => l.source === 'web' && l.text.includes('wx3-hello')),
      JSON.stringify(found.slice(0, 3)),
    );
    assert.ok(!JSON.stringify(found).includes(SW_SECRET));
    // a search term cannot find the secret
    assert.deepEqual(await v.read('SearchAppLog', { app: s.id, terms: [SW_SECRET] }), []);
    const onlySide = (await v.read('GetAppLog', { app: s.id, services: ['side'], tail: 20 })) as any[];
    assert.ok(onlySide.length > 0 && onlySide.every((l) => l.source === 'side'));
    await assert.rejects(v.read('GetAppLog', { app: s.id, services: ['--since=1h'] }), /400/);

    // a one-off run is refused plainly
    const ran = await v.run('RunAppService', { app: s.id, service: 'web', command: 'echo hi' });
    assert.ok(!ran.success && /runs on a swarm/.test(v.logsOf(ran) + JSON.stringify(ran)), v.logsOf(ran));

    // ports: a swarm's routing-mesh ports belong to its servers
    await v.read('GetSwarmStatus', { swarm: swarm.id, fresh: true });
    const meshOn = async (servers?: string[]) =>
      ((await v.read('ListPorts', servers ? { servers } : {})) as any[]).filter((r) => r.swarm_id === swarm.id && r.host_port === 25181);
    assert.equal((await meshOn()).length, 1);
    assert.equal((await meshOn(['local'])).length, 1);
    assert.equal((await meshOn([local.id])).length, 1);
    assert.equal((await meshOn(['wx3-inbound'])).length, 0, 'a swarm port listed for a server outside the swarm');

    // topology: Docker's plumbing apart, a task's container owned by its app
    const topo = (await v.read('ListNetworkTopology', { server: 'local' })) as any[];
    for (const n of topo) for (const c of n.containers) assert.match(c.id, /^[0-9a-f]{12,64}$/, `${n.name}: ${c.name} is not a container`);
    const ingress = topo.find((n) => n.name === 'ingress');
    assert.ok(
      ingress?.endpoints.some((e: any) => e.kind === 'load-balancer' && e.name === 'ingress-endpoint'),
      JSON.stringify(ingress?.endpoints),
    );
    const gw = topo.find((n) => n.name === 'docker_gwbridge');
    assert.ok(
      gw?.endpoints.some((e: any) => e.kind === 'gateway' && e.name.startsWith('gateway_')),
      JSON.stringify(gw?.endpoints),
    );
    const net = topo.find((n) => n.name === `${P}sw_default`);
    const task = net?.containers.find((c: any) => c.name.startsWith(`${P}sw_web.`));
    assert.ok(task, JSON.stringify(net));
    assert.deepEqual(task.owner, { type: 'App', id: s.id, name: `${P}sw` });
    assert.equal(task.service, 'web');
    assert.equal(task.swarm_service, `${P}sw_web`);

    // an image app's task container on the swarm is the app's
    const du = await v.run('DeployApp', { app: dep.id });
    assert.ok(du.success, v.logsOf(du));
    const fleet = (await eventually(
      () => v.read('ListAllContainers', { servers: ['local'] }),
      (xs: any[]) => xs.some((c) => c.name.startsWith(`${P}swdep_`)),
      30_000,
    )) as any[];
    const depTask = fleet.find((c) => c.name.startsWith(`${P}swdep_`));
    assert.equal(depTask?.owner?.type, 'App', JSON.stringify(depTask));
    assert.equal(depTask?.owner?.id, dep.id);

    // a restart leaves the replaced tasks behind, exited: the app still reads Running
    const restarted = await v.run('RestartApp', { app: s.id });
    assert.ok(restarted.success, v.logsOf(restarted));
    const exitedTasks = () =>
      docker('ps', '-a', '-q', '--filter', `label=com.docker.stack.namespace=${P}sw`, '--filter', 'status=exited').trim();
    const both = await eventually(
      async () => ({ exited: exitedTasks(), state: await state() }),
      (x) => !!x.exited && x.state === 'Running',
      60_000,
    );
    assert.ok(both.exited, 'the restart left no exited task behind (nothing to prove)');
    assert.equal(both.state, 'Running');
    const item = ((await v.read('ListApps')) as any[]).find((x) => x.id === s.id);
    assert.equal(item.info.running, item.info.containers, JSON.stringify(item.info));
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
    await v.run('DestroyApp', { app: dep.id }).catch(() => {});
    await v.write('DeleteApp', { app: dep.id }).catch(() => {});
    await v.write('DeleteSwarm', { swarm: swarm.id }).catch(() => {});
    await v.write('DeleteSecret', { name: 'WX3_SW_SECRET' }).catch(() => {});
  }
  const left = docker('service', 'ls', '--format', '{{.Name}}');
  assert.ok(!new RegExp(`${P}sw_|${P}swdep`).test(left), `swarm services outlived their apps: ${left}`);
});

test('a swarm app that names no server needs its saver to hold Attach on the manager it resolves to (no way onto a host through the swarm)', async (t) => {
  if (!swarmManager()) return t.skip('dind is not a swarm manager');
  await v.as('wx3-mal', 'wx3-mal-password-1');
  const malId = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'wx3-mal').id;
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true });
  const mal = await v.as('wx3-mal', 'wx3-mal-password-1');
  const grant = (type: string, id: string, level: string, specific: string[] = []) =>
    v.write('GrantOnResource', {
      user_target: { type: 'User', id: malId },
      resource_target: { type, id },
      permission: { level, specific },
    });
  const swarm = await v.write('CreateSwarm', { name: 'wx3-swarm-mal', config: { server_ids: ['local'] } });
  const marker = join(scratch, 'mal-marker');
  const s = await v.write('CreateApp', {
    name: `${P}sw-mal`,
    config: {
      swarm_id: swarm.id,
      verify_s: SWARM_VERIFY_S,
      compose: 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n',
    },
  });
  try {
    await grant('App', s.id, 'Manage');
    await grant('Swarm', swarm.id, 'View', ['Attach']);
    // mal takes the app over (its saver now) with a pre-deploy command for the manager's host
    await mal.write('UpdateApp', { app: s.id, config: { before_deploy: { path: '', command: `touch ${marker}` } } });
    const u = await mal.execute('DeployApp', { app: s.id }).then((x: any) => v.waitUpdate(x.id));
    assert.equal(u.success, false);
    assert.match(v.logsOf(u) + JSON.stringify(u), /no Attach on that server/);
    assert.ok(!existsSync(marker), "the pre-deploy command ran on the manager's host");

    // nor are the manager's files read or written through it: point it at a folder on the host
    const hostDir = mkdtempSync(join(scratch, 'mal-host-'));
    writeFileSync(join(hostDir, 'compose.yaml'), 'services: {}\n# wx3-host-only-contents\n');
    await mal.write('UpdateApp', { app: s.id, config: { source: 'host', directory: hostDir } });
    await mal.write('RefreshApp', { app: s.id });
    const read = await mal.read('GetApp', { app: s.id });
    assert.ok(!JSON.stringify(read).includes('wx3-host-only-contents'), 'a host file was read through the swarm');
    assert.match(JSON.stringify(read.info.repo_errors), /no Attach on that server/);
    await assert.rejects(mal.write('WriteAppFile', { app: s.id, file_path: 'planted.txt', contents: 'x' }), /403/);
    assert.ok(!existsSync(join(hostDir, 'planted.txt')), "a file was written on the manager's host");
    await assert.rejects(mal.read('GetAppCompose', { app: s.id }), /403/);

    // with Attach on the manager it works (as an app that names the server)
    await grant('Server', (await v.read('GetServer', { server: 'local' })).id, 'View', ['Attach']);
    await mal.write('RefreshApp', { app: s.id });
    assert.ok(JSON.stringify(await mal.read('GetApp', { app: s.id })).includes('wx3-host-only-contents'));
  } finally {
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
    await v.write('DeleteSwarm', { swarm: swarm.id }).catch(() => {});
  }
});
