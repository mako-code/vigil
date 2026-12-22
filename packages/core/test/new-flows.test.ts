/**
 * The New flows: what each reads and tries before anything is made, and the one create call each sends.
 *   - New deployment, New build: the popular images they offer, a repository's branches and Dockerfiles on a
 *     plain-http git host, and each flow's create call with the whole config (then Deploy, RunBuild)
 *     against the sandboxed dind.
 *   - New workflow: ListWorkflowTemplates (every script parses, every call a template makes is a real API name, one runs).
 *   - New channel: TestNotificationEndpoint (an unsaved Custom endpoint gets a signed test, a dead one says why, nothing is
 *     recorded), and alert_levels (it holds back the levels it does not take).
 *   - New sync: InspectGitRepo with sync_files (a plain-http repository's YAML files that declare something and what
 *     each declares; a sync made from that answer reads its pending changes).
 */
import type { Reads } from '@vigil/shared/api-calls';
import { DIND } from './dind.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createHmac } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, runPort, startCore, type Vigil } from './helpers.ts';

// the port its deployment publishes on the dind, the run's own
const WEB_PORT = runPort(18431);
import { gitHost, type GitHost } from './git-http.ts';

let v: Vigil;
let host: GitHost;
// the image, container and volume the New build and deployment flows make on the shared dind carry the run's tag
const IMAGE = `uxb1t-${RUN}-site`;
const SITE = {
  main: {
    'docker/web.Dockerfile': 'FROM busybox:1.37\nCOPY site /www\nCMD ["httpd", "-f", "-p", "8080", "-h", "/www"]\n',
    'site/index.html': '<h1>uxb1t</h1>\n',
    'compose.yaml': 'services:\n  web:\n    image: busybox:1.37\n',
    Dockerfile: 'FROM busybox:1.37\n',
  },
  dev: { 'api/Containerfile': 'FROM busybox:1.37\n' },
};

/** what a test or a hook may take: past it, it fails and says which */
const LIMIT = { timeout: 120_000 };
before(async () => {
  host = await gitHost();
  host.repo('uxb1t/site', SITE);
  v = await startCore({ port: 9478 });
}, LIMIT);
after(async () => {
  try {
    await v?.stop();
  } finally {
    await host?.close();
  }
}, LIMIT);

// ------------------------------------------------------------------ New deployment, New build, New repo
test('ListPopularImages: each image comes with its tag, ports, variables and data folders', LIMIT, async () => {
  const xs = await v.read<any[]>('ListPopularImages');
  assert.ok(xs.length >= 6, `${xs.length} images`);
  assert.equal(new Set(xs.map((x) => x.id)).size, xs.length, 'ids are unique');
  for (const x of xs) {
    assert.match(x.image, /^[a-z0-9]+([._/-][a-z0-9]+)*$/, `${x.id}: ${x.image} is an image reference without a tag`);
    assert.match(x.tag, /^[\w][\w.-]*$/, `${x.id}: tag ${x.tag}`);
    assert.ok(x.name && x.description && x.icon, `${x.id} is described`);
    for (const p of x.ports)
      assert.ok(
        Number.isInteger(p.container) && Number.isInteger(p.host) && p.host > 0 && p.host < 65536,
        `${x.id}: port ${JSON.stringify(p)}`,
      );
    for (const m of x.volumes) assert.ok(m.target.startsWith('/') && /^[a-z0-9-]+$/.test(m.name), `${x.id}: volume ${JSON.stringify(m)}`);
  }
  const pg = xs.find((x) => x.id === 'postgres');
  assert.deepEqual(
    pg.env.find((e: any) => e.key === 'POSTGRES_PASSWORD'),
    { key: 'POSTGRES_PASSWORD', secret: true, required: true },
    'a password is a required secret',
  );
});

test('InspectGitRepo reads a plain-http git host: its branches and every Dockerfile, by address or with https: false', LIMIT, async () => {
  const byAddress = await v.read('InspectGitRepo', { repo: `http://127.0.0.1:${host.port}/uxb1t/site.git` });
  assert.equal(byAddress.provider, `127.0.0.1:${host.port}`);
  assert.equal(byAddress.repo, 'uxb1t/site');
  assert.equal(byAddress.https, false, 'an http:// address is read over http');
  assert.deepEqual(byAddress.branches.sort(), ['dev', 'main']);
  assert.equal(byAddress.branch, 'main');
  assert.deepEqual(byAddress.dockerfiles, ['Dockerfile', 'docker/web.Dockerfile'], 'shallowest first');
  assert.deepEqual(
    byAddress.compose_files.map((f: any) => f.path),
    ['compose.yaml'],
    'compose files are still read',
  );
  assert.ok(!byAddress.env_examples.some((f: string) => /dockerfile/i.test(f)), 'a Dockerfile is not an env example');

  const dev = await v.read('InspectGitRepo', { provider: `127.0.0.1:${host.port}`, https: false, repo: 'uxb1t/site', branch: 'dev' });
  assert.equal(dev.branch, 'dev');
  assert.ok(dev.dockerfiles.includes('api/Containerfile'), `${dev.dockerfiles} has the Containerfile`);

  // without saying so, an unknown host is https: it fails, and says why
  await assert.rejects(v.read('InspectGitRepo', { provider: `127.0.0.1:${host.port}`, repo: 'uxb1t/site' }), /502|ssl|https|SSL|TLS|tls/);

  // on this path too: an address that could read as two hosts, or carries a login, is refused, not guessed
  for (const repo of [
    `http://evil.invalid?@127.0.0.1:${host.port}/uxb1t/site`,
    `http://evil.invalid#@127.0.0.1:${host.port}/uxb1t/site`,
    `http://evil.invalid\\@127.0.0.1:${host.port}/uxb1t/site`,
    `http://x-access-token:t@127.0.0.1:${host.port}/uxb1t/site`,
  ]) {
    await assert.rejects(v.read('InspectGitRepo', { repo }), /400/, repo);
  }
  await assert.rejects(v.read('InspectGitRepo', { provider: 'evil.invalid/@github.com', repo: 'uxb1t/site' }), /400/);
  // a known provider with an address on another host names two hosts: refused, for admins too
  for (const [provider, repo] of [
    ['gitlab.com', `http://127.0.0.1:${host.port}/uxb1t/site.git`],
    ['github.com', `http://127.0.0.1:${host.port}/uxb1t/site`],
    ['gitlab.com', `git@127.0.0.1:uxb1t/site.git`],
    ['gitlab.com', `ssh://127.0.0.1:${host.port}/uxb1t/site`],
  ]) {
    await assert.rejects(v.read('InspectGitRepo', { provider, repo }), /400/, `${provider} + ${repo}`);
  }
  // the provider and an address on it are one host
  assert.deepEqual(
    (
      await v.read('InspectGitRepo', { provider: `127.0.0.1:${host.port}`, repo: `http://127.0.0.1:${host.port}/uxb1t/site.git` })
    ).branches.sort(),
    ['dev', 'main'],
  );
});

test(
  'the New build and New app (from an image) flows: one create call each with the whole config, then RunBuild and DeployApp',
  { timeout: 300_000 },
  async () => {
    const build = await v.write('CreateBuild', {
      name: 'uxb1t-site',
      config: {
        git_provider: `127.0.0.1:${host.port}`,
        git_https: false,
        repo: 'uxb1t/site',
        branch: 'main',
        dockerfile_path: 'docker/web.Dockerfile',
        build_path: '.',
        image_name: IMAGE,
        registries: [],
        version: { major: 0, minor: 1, patch: 0 },
        bump_version: true,
        tag_latest: true,
        tag_version: true,
        tag_commit: false,
      },
    });
    let dep: any;
    try {
      const b = await v.run('RunBuild', { build: build.id }, 240_000);
      assert.ok(b.success, v.logsOf(b));
      const after = await v.read('GetBuild', { build: build.id });
      assert.deepEqual(after.config.version, { major: 0, minor: 1, patch: 1 }, 'the first build is 0.1.1');

      dep = await v.write('CreateApp', {
        name: `${IMAGE}-web`,
        config: {
          server_id: 'local',
          source: 'image',
          service: {
            build_id: build.id,
            build_version: { major: 0, minor: 0, patch: 0 },
            restart: 'unless-stopped',
            ports: `${WEB_PORT}:8080`,
            volumes: `${IMAGE}-web-data:/data`,
          },
          environment: 'GREETING=hello',
          rollback_on_failure: true,
        },
      });
      const d = await v.run('DeployApp', { app: dep.id }, 120_000);
      assert.ok(d.success, v.logsOf(d));
      const ports = await v.read<any[]>('ListPorts', { servers: ['local'] });
      assert.ok(
        ports.some((p) => p.host_port === WEB_PORT && p.container_port === 8080),
        'the port the flow mapped is published',
      );
    } finally {
      if (dep) {
        await v.run('DestroyApp', { app: dep.id }).catch(() => {});
        await v.write('DeleteApp', { app: dep.id }).catch(() => {});
        // the named volume and the images it made, from the dind only
        const docker = (...args: string[]) => {
          try {
            execFileSync('docker', args, {
              env: { ...process.env, DOCKER_HOST: DIND },
              stdio: 'ignore',
              timeout: 60_000,
            });
          } catch {}
        };
        docker('volume', 'rm', `${IMAGE}-web-data`);
        for (const t of ['latest', '0.1.1', '0.1', '0']) docker('rmi', `${IMAGE}:${t}`);
      }
      await v.write('DeleteBuild', { build: build.id }).catch(() => {});
    }
  },
);

// ------------------------------------------------------------------ New workflow, sync, alerter
const AsyncFunction = (async () => {}).constructor as new (...args: string[]) => unknown;

test('workflow templates save as they are, name only real calls, and the fleet report runs as written', LIMIT, async () => {
  const templates = await v.read<any[]>('ListWorkflowTemplates');
  assert.ok(templates.length >= 8, 'blank, the call ones, the scripts');
  for (const id of [
    'blank',
    'deploy-in-order',
    'build-deploy',
    'prune',
    'deploy-changed',
    'webhook',
    'nightly-backup',
    'fleet-report',
    'on-failed-deploy',
  ])
    assert.ok(
      templates.some((t) => t.id === id),
      id,
    );
  const ref = await v.read<{ reads: string[]; writes: string[]; executes: string[] }>('GetScriptReference');
  const known = new Set([...ref.reads, ...ref.writes, ...ref.executes]);
  const executes = new Set(ref.executes);
  for (const t of templates) {
    assert.ok(t.de?.name && t.de?.description, `${t.id} has its German words`);
    const leaves = (t.config.steps ?? []).flatMap((s: any) => (s.kind === 'parallel' ? s.steps : [s]));
    for (const s of leaves) {
      if (s.kind === 'call') assert.ok(executes.has(s.call), `${t.id} calls ${s.call}, which is not an execution`);
      if (s.kind !== 'script') continue;
      assert.equal(t.shape, 'script', `${t.id} has a script: its shape says so`);
      assert.equal(t.admin, true, `${t.id} has a script: it is an admin's`);
      // the script's globals as the host gives them; top-level await is a module's, so it is read inside an async function
      assert.doesNotThrow(() => new AsyncFunction('vigil', 'inputs', 'trigger', 'YAML', 'log', s.source), `${t.id} parses`);
      const calls = [...s.source.matchAll(/vigil\.(?:read|write|execute|executeAndWait)\('(\w+)'/g)].map((m: RegExpMatchArray) => m[1]);
      for (const c of calls) assert.ok(known.has(c), `${t.id} calls ${c}, which is not an API name`);
    }
    // every template saves as it is (a workflow named for it, removed again)
    const w = await v.write<any>('CreateWorkflow', { name: `t-nf-tpl-${t.id}`, config: { ...t.config, schedules_enabled: false } });
    await v.write('DeleteWorkflow', { workflow: w.id });
  }
  const report = templates.find((t) => t.id === 'fleet-report');
  const a = await v.write<any>('CreateWorkflow', { name: 't-nf-report', config: report.config });
  const u = await v.run('RunWorkflow', { workflow: a.id }, 120_000);
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /\d+ servers, \d+ apps/);
  await v.write('DeleteWorkflow', { workflow: a.id });
});

test('an unsaved Custom endpoint gets a signed test; a dead one says why; nothing is recorded', LIMIT, async () => {
  const got: { headers: Record<string, any>; body: string }[] = [];
  const rec: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      got.push({ headers: req.headers, body });
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((r) => rec.listen(0, '127.0.0.1', () => r()));
  // a test that fails before it closes this one ends all the same
  rec.unref();
  const base = `http://127.0.0.1:${(rec.address() as { port: number }).port}`;
  const key = 'new-flows-signing-key';
  try {
    const before = await v.read<any[]>('ListNotificationChannels');
    const ok = await v.write<any>('TestNotificationEndpoint', {
      name: 't-nf-hook',
      endpoint: { type: 'Custom', params: { url: `${base}/hook`, secret: key } },
    });
    assert.equal(ok.ok, true, ok.message);
    assert.equal(ok.status, 200);
    assert.equal(got.length, 1);
    const sig = String(got[0].headers['x-vigil-signature']);
    const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sig);
    assert.ok(m, sig);
    assert.equal(m![2], createHmac('sha256', key).update(`${m![1]}.${got[0].body}`).digest('hex'), 'the signature verifies');
    assert.equal(JSON.parse(got[0].body).type, 'Test');
    assert.ok(!JSON.stringify(ok).includes(key), 'the key is not shown back');
    // nowhere to go: the answer says so, in words, and is not a thrown error
    const dead = await v.write<any>('TestNotificationEndpoint', {
      endpoint: { type: 'Custom', params: { url: 'http://127.0.0.1:9/nothing' } },
    });
    assert.equal(dead.ok, false);
    assert.ok(dead.message.length > 0);
    // a bad kind is refused before anything is sent
    await assert.rejects(v.write('TestNotificationEndpoint', { endpoint: { type: 'Pager', params: {} } }), /not valid/);
    // only admins try where alerts would go
    await v.as('t-nf-reader', 't-nf-reader-password');
    const readerId = (await v.read<any[]>('ListUsers')).find((u) => u.username === 't-nf-reader').id;
    // an enabled user who is not an admin: refused for being no admin, not for signing in
    await v.write('UpdateUserCreateRights', { user: readerId, enabled: true });
    const other = await v.as('t-nf-reader', 't-nf-reader-password');
    await assert.rejects(other.write('TestNotificationEndpoint', { endpoint: { type: 'Custom', params: { url: `${base}/hook` } } }), /403/);
    // net.probe's rule holds for Core's requests: no link-local or cloud metadata address, by address or by name
    for (const url of [
      'http://169.254.169.254/latest/meta-data/',
      'http://[fe80::1]/hook',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://100.100.100.200/',
    ]) {
      const r = await v.write<any>('TestNotificationEndpoint', { endpoint: { type: 'Custom', params: { url } } });
      assert.equal(r.ok, false, url);
      assert.match(r.message, /link-local|metadata/, `${url}: ${r.message}`);
      assert.match(r.message, /Vigil sends nothing there/);
    }
    assert.equal(got.length, 1, 'the refused tests sent nothing');
    assert.equal((await v.read<any[]>('ListNotificationChannels')).length, before.length, 'no alerter was made');
  } finally {
    rec.close();
  }
});

test("an alerter's levels hold back the levels it does not take", LIMIT, async () => {
  const got: string[] = [];
  const rec: Server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      got.push(req.url ?? '');
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((r) => rec.listen(0, '127.0.0.1', () => r()));
  // a test that fails before it closes this one ends all the same
  rec.unref();
  const base = `http://127.0.0.1:${(rec.address() as { port: number }).port}`;
  const all = await v.write('CreateNotificationChannel', {
    name: 't-nf-all',
    config: { endpoint: { type: 'Custom', params: { url: `${base}/all` } }, alert_types: ['Custom'] },
  });
  const critical = await v.write('CreateNotificationChannel', {
    name: 't-nf-critical',
    config: { endpoint: { type: 'Custom', params: { url: `${base}/critical` } }, alert_types: ['Custom'], alert_levels: ['Critical'] },
  });
  try {
    assert.deepEqual((await v.read('GetNotificationChannel', { channel: critical.id })).config.alert_levels, ['Critical'], 'stored');
    const channels = await v.read<Reads['ListNotificationChannels']['result']>('ListNotificationChannels');
    const listed = channels.find((c) => c.id === critical.id);
    assert.deepEqual(listed?.info.alert_levels, ['Critical'], 'the alert composer can count the matching channels');
    let u = await v.run('SendAlert', { level: 'Warning', message: 'nf warning', channels: [all.id, critical.id] });
    assert.ok(u.success, v.logsOf(u));
    assert.deepEqual(got.sort(), ['/all']);
    got.length = 0;
    u = await v.run('SendAlert', { level: 'Critical', message: 'nf critical', channels: [all.id, critical.id] });
    assert.ok(u.success, v.logsOf(u));
    assert.deepEqual(got.sort(), ['/all', '/critical']);
    got.length = 0;
    u = await v.run('SendAlert', { level: 'Critical', message: 'nf history only', channels: [critical.id], record_only: true });
    assert.ok(u.success, v.logsOf(u));
    const history = await v.read<Reads['ListAlerts']['result']>('ListAlerts');
    assert.ok(history.some((a) => a.type === 'Custom' && a.data.message === 'nf history only'));
    assert.deepEqual(got, [], 'record only never delivers, even if the channel is available');
    // a level that is not one is refused when saved
    await assert.rejects(v.write('UpdateNotificationChannel', { channel: critical.id, config: { alert_levels: ['Loud'] } }));
  } finally {
    await v.write('DeleteNotificationChannel', { channel: all.id });
    await v.write('DeleteNotificationChannel', { channel: critical.id });
    rec.close();
  }
});

/** Bare repositories under `root`, served over plain http the way a git server on the LAN does (git http-backend). */
function serveRepo(root: string): Promise<Server> {
  const srv = createServer((req, res) => {
    const [path, query = ''] = (req.url ?? '/').split('?');
    const h = (k: string) => String(req.headers[k] ?? '');
    const cgi = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: decodeURIComponent(path),
        QUERY_STRING: query,
        REQUEST_METHOD: req.method ?? 'GET',
        CONTENT_TYPE: h('content-type'),
        CONTENT_LENGTH: h('content-length'),
        HTTP_CONTENT_ENCODING: h('content-encoding'),
        GIT_PROTOCOL: h('git-protocol'),
        REMOTE_ADDR: '127.0.0.1',
      },
    });
    req.pipe(cgi.stdin);
    let head = Buffer.alloc(0);
    let started = false;
    cgi.stdout.on('data', (chunk: Buffer) => {
      if (started) return void res.write(chunk);
      head = Buffer.concat([head, chunk]);
      const at = head.indexOf('\r\n\r\n');
      if (at < 0) return;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.subarray(0, at).toString().split('\r\n')) {
        const i = line.indexOf(':');
        if (line.slice(0, i).toLowerCase() === 'status') status = parseInt(line.slice(i + 1), 10);
        else headers[line.slice(0, i)] = line.slice(i + 1).trim();
      }
      res.writeHead(status, headers);
      started = true;
      res.write(head.subarray(at + 4));
    });
    cgi.stdout.on('end', () => res.end());
  });
  srv.unref();
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

test(
  'InspectGitRepo with sync_files reads a plain-http repository: its sync files, what each declares; a sync made from it shows its pending changes',
  LIMIT,
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vigil-nf-git-'));
    const work = join(dir, 'work');
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        stdio: 'pipe',
        timeout: 60_000,
        env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' },
      });
    mkdirSync(join(work, 'vigil'), { recursive: true });
    writeFileSync(
      join(work, 'vigil', 'automation.yaml'),
      `kind: Workflow\nname: t-nf-synced\nconfig:\n  steps:\n    - { call: Sleep, params: { duration_ms: 1 } }\n---\nkind: Workflow\nname: t-nf-synced-2\n`,
    );
    // what declares nothing for Vigil: a compose file, someone else's YAML and JSON, and TOML (never read)
    writeFileSync(join(work, 'vigil', 'compose.yaml'), 'services:\n  web:\n    image: busybox:1.37\n');
    writeFileSync(join(work, 'package.json'), '{ "name": "x" }\n');
    writeFileSync(join(work, 'notes.yaml'), 'title: not for Vigil\n');
    writeFileSync(join(work, 'vigil', 'old.toml'), '${{ secrets.workflow }}\nname = "t-nf-toml"\n');
    git(dir, 'init', '-q', '-b', 'main', work);
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'resources');
    git(dir, 'clone', '-q', '--bare', work, join(dir, 'srv', 'ops', 't-nf-sync.git'));

    const srv = await serveRepo(join(dir, 'srv'));
    const host = `127.0.0.1:${(srv.address() as { port: number }).port}`;
    let sync: any;
    try {
      const i = await v.read<any>('InspectGitRepo', { repo: `http://${host}/ops/t-nf-sync.git`, sync_files: true });
      assert.equal(i.provider, host);
      assert.equal(i.repo, 'ops/t-nf-sync');
      assert.equal(i.https, false, 'cloned over http');
      assert.ok(i.branches.includes('main'), JSON.stringify(i.branches));
      // only files that declare something: the compose file, the other YAML and JSON and the TOML are left out
      assert.deepEqual(i.sync_files, [{ path: 'vigil/automation.yaml', declares: { Workflow: 2 } }]);
      // without sync_files, nothing changes for the app wizard
      assert.equal((await v.read<any>('InspectGitRepo', { repo: `http://${host}/ops/t-nf-sync.git` })).sync_files, undefined);
      // the sync the flow makes from that answer
      sync = await v.write('CreateBlueprint', {
        name: 't-nf-sync',
        config: { git_provider: i.provider, git_https: i.https !== false, repo: i.repo, branch: i.branch, paths: ['vigil'] },
      });
      await v.write('RefreshBlueprintPlan', { blueprint: sync.id });
      const s = await v.read<any>('GetBlueprint', { blueprint: sync.id });
      assert.ok(!s.info.plan_error, s.info.plan_error);
      const made = (s.info.resource_changes ?? []).map((d: any) => `${d.kind} ${d.target.type} ${d.name}`).sort();
      assert.deepEqual(made, ['Create Workflow t-nf-synced', 'Create Workflow t-nf-synced-2']);
      assert.equal(
        (await v.read<any[]>('ListWorkflows')).filter((a) => a.name === 't-nf-synced').length,
        0,
        'nothing is applied before the sync runs',
      );
    } finally {
      if (sync) await v.write('DeleteBlueprint', { blueprint: sync.id }).catch(() => {});
      srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
