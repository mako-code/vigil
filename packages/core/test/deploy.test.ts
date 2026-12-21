/**
 * Builds and build machines end to end (image apps of a build: image-apps.test.ts): a real Core with its agent on the
 * sandboxed dind (tcp://127.0.0.1:23750). Everything this file creates is named wd-<run>-… (P) and removed at the end. Git
 * builds clone from a plain-http git host on loopback (git-http.ts), never a real one.
 */
import { fileURLToPath } from 'node:url';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCore, type Vigil, agentBin } from './helpers.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { imageTags, buildImageOf, splitWords } from '../src/modules/builds.ts';
import { sigv4, launchInstance, describeInstance, terminateInstance } from '../src/modules/build-machines.ts';
import { DIND, RUN, runPort } from './dind.ts';

// the registry this file runs on the dind, on a port of the run's own
const REG = runPort(5731);

// its Docker names (containers, images, the swarm service, the registry) carry the run's tag: another run's suite on
// the same dind never meets them, and the sweep below removes only this run's
const P = `wd-${RUN}-`;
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

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createNetServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

// A standalone agent (for the agent and aws build machines) and a fake EC2 that hands out 127.0.0.1 as the instance.
let agentProc: ChildProcess | undefined;
let agentPort = 0;
let agentDir = '';
const ec2Seen: { action: string; params: URLSearchParams; auth: string }[] = [];
const fakeEc2 = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const params = new URLSearchParams(body);
    const action = params.get('Action') ?? '';
    ec2Seen.push({ action, params, auth: String(req.headers.authorization ?? '') });
    res.setHeader('content-type', 'text/xml');
    if (action === 'RunInstances')
      return res.end(
        `<RunInstancesResponse><instancesSet><item><instanceId>i-0123456789abcdef${ec2Seen.length % 10}</instanceId></item></instancesSet></RunInstancesResponse>`,
      );
    if (action === 'DescribeInstances')
      return res.end(
        `<DescribeInstancesResponse><reservationSet><item><instancesSet><item><instanceId>${params.get('InstanceId.1')}</instanceId><instanceState><code>16</code><name>running</name></instanceState><privateIpAddress>127.0.0.1</privateIpAddress><ipAddress>3.3.3.3</ipAddress></item></instancesSet></item></reservationSet></DescribeInstancesResponse>`,
      );
    if (action === 'TerminateInstances' || action === 'DescribeRegions') return res.end(`<${action}Response></${action}Response>`);
    res.statusCode = 400;
    res.end('<Response><Errors><Error><Code>InvalidAction</Code><Message>nope</Message></Error></Errors></Response>');
  });
});
let ec2Endpoint = '';

let v: Vigil;
// the repositories the git builds and repos clone, served on loopback
let git: GitHost;
const gitAt = () => ({ git_provider: `127.0.0.1:${git.port}`, git_https: false });
before(async () => {
  git = await gitHost();
  git.repo('wd/welcome', { main: { Dockerfile: 'FROM busybox:1.37\nCOPY README.md /\n', 'README.md': 'welcome\n' } });
  git.repo('wd/hello', { master: { README: 'Hello World!\n' }, test: { README: 'Hello World, from test\n' } });
  git.repo('wd/compose', {
    master: { 'README.md': 'compose samples\n', 'web/compose.yaml': 'services:\n  web:\n    image: busybox:1.37\n' },
  });
  await new Promise<void>((r) => fakeEc2.listen(0, '127.0.0.1', () => r()));
  ec2Endpoint = `http://127.0.0.1:${(fakeEc2.address() as AddressInfo).port}/`;
  agentPort = await freePort();
  agentDir = mkdtempSync(join(tmpdir(), `${P}agent-`));
  agentProc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_PORT: String(agentPort),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_ROOT_DIR: agentDir,
      VIGIL_CORE_ADDRESS: '',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`http://127.0.0.1:${agentPort}/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await sleep(100);
  }
  v = await startCore({
    port: await freePort(),
    env: { VIGIL_AWS_EC2_ENDPOINT: ec2Endpoint, VIGIL_AWS_ACCESS_KEY_ID: 'AKIDTEST', VIGIL_AWS_SECRET_ACCESS_KEY: 'test-secret' },
  });
});
after(async () => {
  // leave nothing behind on the shared dind
  for (const name of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rm', '-f', name);
  for (const img of docker('images', '--format', '{{.Repository}}:{{.Tag}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rmi', '-f', img);
  await v?.stop();
  agentProc?.kill();
  fakeEc2.close();
  await git?.close();
  if (agentDir) rmSync(agentDir, { recursive: true, force: true });
});

async function eventually<T>(fn: () => Promise<T>, ok: (x: T) => boolean, ms = 15_000): Promise<T> {
  const t0 = Date.now();
  let last: T = await fn();
  while (!ok(last) && Date.now() - t0 < ms) {
    await sleep(400);
    last = await fn();
  }
  return last;
}

// ------------------------------------------------------------------ builds
test('a build from a Dockerfile written here runs on the local server, counts its versions up, and deploys', async () => {
  const b = await v.write('CreateBuild', {
    name: `${P}build-ui`,
    config: {
      server_id: 'local',
      dockerfile:
        'FROM busybox:1.37\nARG GREETING=none\nRUN echo "built with $GREETING" > /built.txt\nCMD ["sh", "-c", "cat /built.txt; sleep 3600"]\n',
      build_args: 'GREETING=hello-from-vigil',
      image_tag: '',
      tag_commit: true,
    },
  });
  const u1 = await v.run('RunBuild', { build: b.id }, 300_000);
  assert.ok(u1.success, v.logsOf(u1));
  assert.deepEqual(u1.version, { major: 0, minor: 0, patch: 1 });
  const u2 = await v.run('RunBuild', { build: b.id }, 300_000);
  assert.ok(u2.success, v.logsOf(u2));
  assert.deepEqual(u2.version, { major: 0, minor: 0, patch: 2 });
  const full = await v.read('GetBuild', { build: b.id });
  assert.equal(full.state, 'Ok');
  assert.deepEqual(full.config.version, { major: 0, minor: 0, patch: 2 });
  assert.ok(full.info.last_built_at > 0);
  const versions = await v.read('ListBuildVersions', { build: b.id });
  assert.deepEqual(
    versions.map((x: any) => `${x.version.major}.${x.version.minor}.${x.version.patch}`),
    ['0.0.2', '0.0.1'],
  );
  const tags = docker('images', `${P}build-ui`, '--format', '{{.Tag}}').split('\n').filter(Boolean).sort();
  for (const t of ['0', '0.0', '0.0.1', '0.0.2', 'latest']) assert.ok(tags.includes(t), `tag ${t} in ${tags.join(',')}`);
  const stats = await v.read('GetBuildStats', {});
  assert.ok(stats.total_count >= 2);
  assert.equal(stats.days.length, 30);

  // an image app of the build (image-apps.test.ts goes further: redeploys, pins, auto updates)
  const d = await v.write('CreateApp', {
    name: `${P}dep-build`,
    config: {
      source: 'image',
      server_id: 'local',
      pull: false,
      verify_s: 2,
      service: { build_id: b.id, stop_timeout_s: 1, networks: 'none' },
    },
  });
  const dep = await v.run('DeployApp', { app: d.id });
  assert.ok(dep.success, v.logsOf(dep));
  const out = await eventually(
    () => v.read('GetAppLog', { app: d.id }),
    (l: any[]) => l.some((x) => x.text.includes('built with')),
  );
  assert.ok(
    out.some((x: any) => x.text.includes('built with hello-from-vigil')),
    JSON.stringify(out),
  );
  assert.ok((await v.run('DestroyApp', { app: d.id })).success);
  await v.write('DeleteApp', { app: d.id });
});

test('a build with two image registries pushes each one its own tags, and an image app pulls from the first', async (t) => {
  // a throwaway registry inside dind (localhost and 127.0.0.1 are insecure registries by default)
  docker('rm', '-f', `${P}registry`);
  docker('run', '-d', '--name', `${P}registry`, '-p', `${REG}:5000`, 'registry:2');
  if (!docker('ps', '--filter', `name=^${P}registry$`, '--format', '{{.Names}}').trim())
    return t.skip('registry:2 could not start on dind');
  await sleep(1500);
  const b = await v.write('CreateBuild', {
    name: `${P}build-reg`,
    config: {
      server_id: 'local',
      dockerfile: 'FROM busybox:1.37\nCMD ["sleep", "3600"]\n',
      tag_version: true,
      registries: [
        { domain: `localhost:${REG}`, account: 'wd', organization: '' },
        { domain: `127.0.0.1:${REG}`, account: 'wd', organization: 'team' },
      ],
    },
  });
  const tags: string[] = [];
  try {
    const u = await v.run('RunBuild', { build: b.id }, 180_000);
    assert.ok(u.success, v.logsOf(u));
    const pushes = u.logs.filter((l: any) => l.stage.startsWith('Push ')).map((l: any) => l.stage.slice(5));
    tags.push(...pushes);
    assert.ok(pushes.includes(`localhost:${REG}/wd/${P}build-reg:0.0.1`), pushes.join(','));
    assert.ok(pushes.includes(`127.0.0.1:${REG}/team/${P}build-reg:latest`), pushes.join(','));
    assert.ok(!pushes.some((x: string) => x.startsWith(`localhost:${REG}/team`)), 'each registry gets only its own tags');
    const catalog = docker('run', '--rm', '--network', 'host', 'busybox:1.37', 'wget', '-qO-', `http://127.0.0.1:${REG}/v2/_catalog`);
    assert.ok(catalog.includes(`wd/${P}build-reg`), catalog);
    assert.ok(catalog.includes(`team/${P}build-reg`), catalog);
    // an image app of the build runs the first registry's image, pulled from it
    for (const tag of pushes) docker('rmi', tag);
    const d = await v.write('CreateApp', {
      name: `${P}dep-reg`,
      config: {
        source: 'image',
        server_id: 'local',
        verify_s: 2,
        service: { build_id: b.id, stop_timeout_s: 1, networks: 'none', command: 'sleep 3600' },
      },
    });
    const dep = await v.run('DeployApp', { app: d.id });
    assert.ok(dep.success, v.logsOf(dep));
    assert.equal((await v.read<any[]>('ListAppServices', { app: d.id }))[0].container.image, `localhost:${REG}/wd/${P}build-reg:0.0.1`);
    // Pull images pulls again whatever the pull policy (the suite's is `missing`), from the same registry
    const pulled = await v.run('PullApp', { app: d.id });
    assert.ok(pulled.success, v.logsOf(pulled));
    assert.ok((await v.run('DestroyApp', { app: d.id })).success);
    await v.write('DeleteApp', { app: d.id });
  } finally {
    for (const tag of tags) docker('rmi', '-f', tag);
    docker('rm', '-f', `${P}registry`);
  }
});

test('CancelBuild stops a running build and the build reads Failed', async () => {
  const b = await v.write('CreateBuild', {
    name: `${P}build-slow`,
    config: { server_id: 'local', dockerfile: 'FROM busybox:1.37\nRUN sleep 90\n', extra_args: ['--no-cache'] },
  });
  const started = await v.execute('RunBuild', { build: b.id });
  await eventually(
    () => v.read('GetBuild', { build: b.id }),
    (x: any) => x.state === 'Building',
    10_000,
  );
  await sleep(3000);
  const cancel = await v.run('CancelBuild', { build: b.id });
  assert.ok(cancel.success, v.logsOf(cancel));
  assert.match(v.logsOf(cancel), /Cancelled the running build/);
  const u = await v.waitUpdate(started.id, 60_000);
  assert.equal(u.success, false);
  assert.ok(Date.now() - u.start_ts < 60_000, 'it stopped well before the 90 s sleep');
  const st = await eventually(
    () => v.read('GetBuild', { build: b.id }),
    (x: any) => x.state === 'Failed',
    5000,
  );
  assert.equal(st.state, 'Failed');
  // a build with a failing Dockerfile reads Failed too
  const bad = await v.write('CreateBuild', {
    name: `${P}build-bad`,
    config: { server_id: 'local', dockerfile: 'FROM busybox:1.37\nRUN exit 3\n' },
  });
  const f = await v.run('RunBuild', { build: bad.id }, 120_000);
  assert.equal(f.success, false);
  assert.deepEqual(
    (await v.read('GetBuild', { build: bad.id })).config.version,
    { major: 0, minor: 0, patch: 0 },
    'a failed build keeps its version',
  );
});

test('a build from a git repo reads its Dockerfile and tags the commit', async () => {
  const b = await v.write('CreateBuild', {
    name: `${P}build-git`,
    config: {
      server_id: 'local',
      ...gitAt(),
      repo: 'wd/welcome',
      branch: 'main',
      build_path: '.',
      dockerfile_path: 'Dockerfile',
      bump_version: false,
      version: { major: 1, minor: 2, patch: 3 },
      tag_commit: true,
    },
  });
  const cached = await v.write('ReadBuildSource', { build: b.id });
  assert.match(cached.info.repo_files ?? '', /FROM/i, JSON.stringify(cached.info));
  assert.ok(cached.info.latest_commit);
  const hooks = await v.read('GetWebhookUrls', { target: { type: 'Build', id: b.id } });
  assert.match(hooks.providers.github.build, /\/listener\/github\/build\//);
  const images = await v.read('GetBuildImages', { build: b.id });
  assert.equal(images.deploy, `${P}build-git:1.2.3`);

  // build it for real: the clone, a pre-build step that writes a small Dockerfile, and the commit tag
  await v.write('UpdateBuild', {
    build: b.id,
    config: {
      dockerfile_path: 'Dockerfile.wd',
      before_build: { command: "printf 'FROM busybox:1.37\\nCOPY README.md /\\n' > Dockerfile.wd" },
    },
  });
  const u = await v.run('RunBuild', { build: b.id }, 300_000);
  assert.ok(u.success, v.logsOf(u));
  assert.ok(
    u.logs.some((l: any) => l.stage === 'Pre build'),
    v.logsOf(u),
  );
  assert.deepEqual(u.version, { major: 1, minor: 2, patch: 3 }, 'no auto increment');
  const after = await v.read('GetBuild', { build: b.id });
  assert.ok(after.info.built_commit);
  const tags = docker('images', `${P}build-git`, '--format', '{{.Tag}}').split('\n').filter(Boolean);
  assert.ok(tags.includes(after.info.built_commit.slice(0, 7)), `commit tag in ${tags.join(',')}`);
  assert.ok(tags.includes('1.2.3') && tags.includes('1.2') && tags.includes('1') && tags.includes('latest'), tags.join(','));
});

test('a build from files on the host: its Dockerfile is written, read back and built', async () => {
  const dir = execFileSync('mktemp', ['-d', '/tmp/wd-build-host-XXXXXX'], { encoding: 'utf8' }).trim();
  try {
    const b = await v.write('CreateBuild', {
      name: `${P}build-host`,
      config: { server_id: 'local', files_on_host: true, build_path: dir, dockerfile_path: 'Dockerfile' },
    });
    const written = await v.write('WriteBuildFile', { build: b.id, contents: 'FROM busybox:1.37\nLABEL wd=host\n' });
    assert.equal(written.info.repo_files, 'FROM busybox:1.37\nLABEL wd=host\n');
    const u = await v.run('RunBuild', { build: b.id }, 120_000);
    assert.ok(u.success, v.logsOf(u));
    assert.ok(docker('images', `${P}build-host`, '--format', '{{.Tag}}').includes('0.0.1'));
    // a Dockerfile written in the UI is changed with UpdateBuild, not committed anywhere
    const ui = await v.write('CreateBuild', { name: `${P}build-ui-only`, config: { dockerfile: 'FROM busybox:1.37\n' } });
    await assert.rejects(v.write('WriteBuildFile', { build: ui.id, contents: 'x' }), /edited in Vigil/);
  } finally {
    execFileSync('rm', ['-rf', dir]);
  }
});

test('switching a git build to another branch clones that branch, and RunBuild takes several', async () => {
  // asked asynchronously: the git host answers from this very process
  const listed = await new Promise<string>((ok, fail) =>
    execFile(
      'git',
      ['-c', 'credential.helper=', 'ls-remote', '--heads', `http://127.0.0.1:${git.port}/wd/hello.git`],
      { encoding: 'utf8' },
      (e, out) => (e ? fail(e) : ok(out)),
    ),
  );
  const heads = Object.fromEntries(
    listed
      .trim()
      .split('\n')
      .map((l) => l.split('\t'))
      .map(([h, ref]) => [ref.replace('refs/heads/', ''), h]),
  );
  const b = await v.write('CreateBuild', {
    name: `${P}build-branch`,
    config: {
      server_id: 'local',
      ...gitAt(),
      repo: 'wd/hello',
      branch: 'master',
      dockerfile_path: 'Dockerfile.wd',
      before_build: { command: "printf 'FROM busybox:1.37\\nCOPY README /\\n' > Dockerfile.wd" },
    },
  });
  const one = await v.run('RunBuild', { build: b.id }, 180_000);
  assert.ok(one.success, v.logsOf(one));
  assert.equal((await v.read('GetBuild', { build: b.id })).info.built_commit, heads.master);
  await v.write('UpdateBuild', { build: b.id, config: { branch: 'test' } });
  const cache = await v.write('ReadBuildSource', { build: b.id });
  assert.equal(cache.info.latest_commit, heads.test, JSON.stringify(cache.info));
  const two = await v.run('RunBuild', { build: b.id }, 180_000);
  assert.ok(two.success, v.logsOf(two));
  assert.ok(
    two.logs.some((l: any) => l.stage === 'Clone repo'),
    'a new branch is cloned fresh',
  );
  assert.equal((await v.read('GetBuild', { build: b.id })).info.built_commit, heads.test);
  // several builds by a name pattern, or by their names: a run each under one
  const many = await v.run('RunBuild', { pattern: `${P}build-branch` }, 180_000);
  assert.ok(many.success, v.logsOf(many));
  assert.ok(
    many.logs.some((l: any) => l.stage === `${P}build-branch` && /Done \(run /.test(l.stdout)),
    v.logsOf(many),
  );
  const listed2 = await v.run('RunBuild', { builds: [b.id] }, 180_000);
  assert.ok(listed2.success, v.logsOf(listed2));
  await assert.rejects(v.execute('RunBuild', { builds: [`${P}no-such-build`] }), /404|no-such-build/);
});

// ------------------------------------------------------------------ build machines
const machineName = (x: string) =>
  `${P}${x}`
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 63)
    .replace(/-+$/, '');
test("an agent build machine is dialled with Core's key, and a build runs there", async () => {
  const name = machineName('agent');
  await v.write('CreateBuildMachine', { name, machine: { kind: 'agent', address: `ws://127.0.0.1:${agentPort}` } });
  const t = await v.write('TestBuildMachine', { name });
  assert.ok(t.ok, t.message);
  const pinned = (await v.read('ListBuildMachines', {})).find((m: any) => m.name === name);
  assert.ok(pinned.public_key, 'the agent key is pinned on first contact');
  assert.equal(pinned.state, 'Ok');
  const b = await v.write('CreateBuild', {
    name: `${P}build-url`,
    config: { build_machine: name, dockerfile: 'FROM busybox:1.37\nRUN echo on-the-build-machine\n' },
  });
  const u = await v.run('RunBuild', { build: b.id }, 120_000);
  assert.ok(u.success, v.logsOf(u));
  assert.ok(
    u.logs.some((l: any) => l.stage === 'Connect to the build machine' && l.success),
    v.logsOf(u),
  );
  assert.equal((await v.read('ListBuilds', {})).find((x: any) => x.id === b.id).info.build_machine, name);
  // a machine builds use is not removed from under them
  await assert.rejects(v.write('DeleteBuildMachine', { name }), /409|still/);
  // a wrong pinned key is refused
  await v.write('UpdateBuildMachine', { name, machine: { public_key: 'not-the-key' } });
  const bad = await v.write('TestBuildMachine', { name });
  assert.equal(bad.ok, false);
  await v.write('DeleteBuild', { build: b.id });
  await v.write('DeleteBuildMachine', { name });
});

test('an aws build machine launches an instance, builds on its agent and terminates it, also when cancelled (fake EC2; untested against real AWS)', async () => {
  const name = machineName('aws');
  await v.write('CreateBuildMachine', {
    name,
    machine: {
      kind: 'aws',
      region: 'eu-west-1',
      ami_id: 'ami-0123',
      instance_type: 't3.small',
      agent_port: agentPort,
      reach_by_public_ip: false,
    },
  });
  const t = await v.write('TestBuildMachine', { name });
  assert.ok(t.ok, t.message);
  const b = await v.write('CreateBuild', {
    name: `${P}build-aws`,
    config: { build_machine: name, dockerfile: 'FROM busybox:1.37\nRUN echo on-ec2\n' },
  });
  const before = ec2Seen.length;
  const u = await v.run('RunBuild', { build: b.id }, 120_000);
  assert.ok(u.success, v.logsOf(u));
  const actions = ec2Seen.slice(before).map((x) => x.action);
  assert.deepEqual([actions[0], actions.at(-1)], ['RunInstances', 'TerminateInstances'], actions.join(','));
  assert.ok(actions.includes('DescribeInstances'));
  assert.ok(
    u.logs.some((l: any) => l.stage === 'Stop the build machine' && l.success),
    v.logsOf(u),
  );
  for (const x of ec2Seen.slice(before))
    assert.match(x.auth, /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/eu-west-1\/ec2\/aws4_request, /);

  // cancelled mid-build: the instance is still terminated
  await v.write('UpdateBuild', { build: b.id, config: { dockerfile: 'FROM busybox:1.37\nRUN sleep 60\n', extra_args: ['--no-cache'] } });
  const mark = ec2Seen.length;
  const started = await v.execute('RunBuild', { build: b.id });
  await eventually(
    async () => ec2Seen.slice(mark).map((x) => x.action),
    (a) => a.includes('DescribeInstances'),
    15_000,
  );
  await sleep(3000);
  await v.run('CancelBuild', { build: b.id });
  const cancelled = await v.waitUpdate(started.id, 60_000);
  assert.equal(cancelled.success, false);
  const after = await eventually(
    async () => ec2Seen.slice(mark).map((x) => x.action),
    (a) => a.includes('TerminateInstances'),
    10_000,
  );
  assert.ok(after.includes('TerminateInstances'), after.join(','));
});

// ------------------------------------------------------------------ pure pieces
test('SigV4 matches the AWS test suite (botocore aws4_testsuite)', () => {
  const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
  const date = new Date(Date.UTC(2015, 7, 30, 12, 36, 0));
  const base = { region: 'us-east-1', service: 'service', date, ...creds };
  // get-vanilla
  assert.equal(
    sigv4({ ...base, method: 'GET', url: 'https://example.amazonaws.com/' }).authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
  );
  // get-vanilla-query-order-key-case
  assert.equal(
    sigv4({ ...base, method: 'GET', url: 'https://example.amazonaws.com/?Param2=value2&Param1=value1' }).authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500',
  );
  // post-x-www-form-urlencoded
  assert.equal(
    sigv4({
      ...base,
      method: 'POST',
      url: 'https://example.amazonaws.com/',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'Param1=value1',
    }).authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a',
  );
});

test('an aws build machine launches, describes and terminates through EC2 (a local fake; untested against real AWS)', async () => {
  const seen: { action: string; params: URLSearchParams; auth: string }[] = [];
  const fake = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const params = new URLSearchParams(body);
      const action = params.get('Action') ?? '';
      seen.push({ action, params, auth: String(req.headers.authorization ?? '') });
      res.setHeader('content-type', 'text/xml');
      if (action === 'RunInstances')
        return res.end(
          '<RunInstancesResponse><instancesSet><item><instanceId>i-0123456789abcdef0</instanceId><privateIpAddress>10.0.0.5</privateIpAddress></item></instancesSet></RunInstancesResponse>',
        );
      if (action === 'DescribeInstances' && params.get('InstanceId.1') !== 'i-0123456789abcdef0') {
        res.statusCode = 400;
        return res.end(
          '<Response><Errors><Error><Code>InvalidInstanceID.NotFound</Code><Message>No such instance</Message></Error></Errors></Response>',
        );
      }
      if (action === 'DescribeInstances')
        return res.end(
          '<DescribeInstancesResponse><reservationSet><item><instancesSet><item><instanceId>i-0123456789abcdef0</instanceId><instanceState><code>16</code><name>running</name></instanceState><privateIpAddress>10.0.0.5</privateIpAddress><ipAddress>3.3.3.3</ipAddress></item></instancesSet></item></reservationSet></DescribeInstancesResponse>',
        );
      if (action === 'TerminateInstances')
        return res.end(
          '<TerminateInstancesResponse><instancesSet><item><instanceId>i-0123456789abcdef0</instanceId></item></instancesSet></TerminateInstancesResponse>',
        );
      res.statusCode = 400;
      res.end('<Response><Errors><Error><Code>InvalidAction</Code><Message>nope</Message></Error></Errors></Response>');
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  const endpoint = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/`;
  const creds = { accessKeyId: 'AKIDTEST', secretAccessKey: 'secret', endpoint };
  const params = {
    name: 'wd-aws',
    description: '',
    any_build: false,
    kind: 'aws' as const,
    region: 'eu-west-1',
    instance_type: 't3.large',
    disk_gb: 30,
    ami_id: 'ami-123',
    subnet_id: 'subnet-1',
    key_pair_name: 'kp',
    assign_public_ip: true,
    reach_by_public_ip: true,
    security_group_ids: ['sg-1', 'sg-2'],
    user_data: '#!/bin/sh\necho hi',
    agent_port: 8461,
    tls: false,
    public_key: '',
    insecure_tls: false,
  };
  try {
    const id = await launchInstance(params, 'wd aws', creds);
    assert.equal(id, 'i-0123456789abcdef0');
    const d = await describeInstance('eu-west-1', id, creds);
    assert.deepEqual(d, { state: 'running', public_ip: '3.3.3.3', private_ip: '10.0.0.5' });
    await terminateInstance('eu-west-1', id, creds);
    assert.deepEqual(
      seen.map((s) => s.action),
      ['RunInstances', 'DescribeInstances', 'TerminateInstances'],
    );
    const run = seen[0].params;
    assert.equal(run.get('ImageId'), 'ami-123');
    assert.equal(run.get('InstanceType'), 't3.large');
    assert.equal(run.get('NetworkInterface.1.SecurityGroupId.2'), 'sg-2');
    assert.equal(run.get('BlockDeviceMapping.1.Ebs.VolumeSize'), '30');
    assert.equal(Buffer.from(run.get('UserData')!, 'base64').toString(), '#!/bin/sh\necho hi');
    assert.equal(run.get('TagSpecification.1.Tag.1.Value'), 'vigil-build-wd-aws');
    for (const s of seen)
      assert.match(
        s.auth,
        /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/eu-west-1\/ec2\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/,
      );
    assert.equal(seen[2].params.get('InstanceId.1'), id);
    await assert.rejects(describeInstance('eu-west-1', 'x', creds), /EC2 DescribeInstances failed \(400 InvalidInstanceID.NotFound\)/);
  } finally {
    fake.close();
  }
});

test('image tags and the image an app of the build runs follow the tag rules', () => {
  const b: any = {
    id: 'b',
    name: 'My App',
    info: { built_commit: 'abcdef1234567' },
    config: {
      image_name: '',
      image_tag: 'arm',
      tag_latest: true,
      tag_version: true,
      tag_commit: true,
      repo: 'o/r',
      linked_repo: '',
      version: { major: 1, minor: 4, patch: 2 },
      registries: [
        { domain: 'ghcr.io', account: 'me', organization: 'org' },
        { domain: 'docker.io', account: 'me', organization: '' },
      ],
    },
  };
  const names = ['ghcr.io/org/my-app', 'docker.io/me/my-app'];
  const tags = imageTags(b, b.config.version, names, 'abcdef1');
  assert.deepEqual(tags.slice(0, 6), [
    'ghcr.io/org/my-app:arm',
    'ghcr.io/org/my-app:latest-arm',
    'ghcr.io/org/my-app:1.4.2-arm',
    'ghcr.io/org/my-app:1.4-arm',
    'ghcr.io/org/my-app:1-arm',
    'ghcr.io/org/my-app:abcdef1-arm',
  ]);
  assert.equal(tags.length, 12);
  assert.equal(buildImageOf(b).image, 'ghcr.io/org/my-app:1.4.2-arm');
  assert.equal(buildImageOf(b, { major: 1, minor: 0, patch: 0 }).image, 'ghcr.io/org/my-app:1.0.0-arm');
  b.config.tag_version = false;
  assert.equal(buildImageOf(b).image, 'ghcr.io/org/my-app:abcdef1-arm');
  assert.deepEqual(splitWords(`--log-opt max-size=10m --label "a b"`), ['--log-opt', 'max-size=10m', '--label', 'a b']);
});
