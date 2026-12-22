/**
 * Attacks on Core's permissions, replayed as the attacker would make them, against a real Core on the sandboxed dind.
 * Every payload is inert (a marker file in a temp folder that must not appear, an echo); the assertions are that the
 * attempt is refused and nothing happened. In-process agents record what Core sends them (to see a token that must
 * not arrive); a fake S3 and a second Core that is restarted stand in for the rest.
 */
import { fileURLToPath } from 'node:url';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as httpRequest, type Server as HttpServer } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { startCore, testDataDir, testPort, type Vigil, agentBin } from './helpers.ts';
import { FakeGithub, type FakeInstallation } from './fake-github.ts';
import { recordingAgent as goRecordingAgent, type Recorder } from './go-recorder.ts';
import { DIND, ensureSwarmManager, RUN, SWARM_VERIFY_S } from './dind.ts';

// what it makes on the shared dind (containers, compose projects, images, the scanner's cache) carries the run's tag
// (dind.ts RUN), and the sweep takes only this run's; names that stay in its own Core keep their sec-/sx4- prefixes
const PFX = `sx-${RUN}-`;
import { ensure as ensureImage } from './images.ts';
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

let v: Vigil;
let mal: Awaited<ReturnType<Vigil['as']>>;
let malId = '';
const scratch = mkdtempSync(join(tmpdir(), 'vigil-sec2-'));

// ------------------------------------------------------------------ fixtures: in-process agents
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createNetServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
// secrets with a `$` in them, tokens Core holds
const AG_SECRET = 'ag$ecretOnHost77';
const CORE_SECRET = 'c0re$ecretValue9';
const VAR_SECRET = 'v4r$ecretValue1';
const GIT_TOKEN = 'sx4-git-token-0123456789abcdef';
const REG_TOKEN = 'sx4-reg-token-0123456789abcdef';
// a fake S3 that redirects every upload, and where the redirect points
const s3Sink: string[] = [];
let s3Sinks: HttpServer;
let s3Redirect: HttpServer;
const listenHttp = async (srv: HttpServer) => {
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  return (srv.address() as AddressInfo).port;
};

/** An agent in this process, served to Core like a standalone one, that records every call Core makes to it. */
const recorders: Recorder[] = [];
/** A Go agent behind a recording proxy (go-recorder.ts); its agent-local secrets as VIGIL_SECRET_*. */
async function recordingAgent(secrets: Record<string, string> = {}, o: { keysDir?: string } = {}): Promise<Recorder> {
  const rec = await goRecordingAgent({ secrets, keysDir: o.keysDir, env: { DOCKER_HOST: DIND } });
  recorders.push(rec);
  return rec;
}
let ctl: Recorder; // an admin's agent, with an agent-local secret
const serverState = async (name: string) => (await v.read<any[]>('ListServers')).find((s) => s.name === name);
async function waitServer(name: string, ok: (s: any) => boolean, ms = 20_000) {
  const t0 = Date.now();
  let s = await serverState(name);
  while (!ok(s) && Date.now() - t0 < ms) {
    await sleep(300);
    s = await serverState(name);
  }
  return s;
}

before(async () => {
  s3Sinks = createServer((req, res) => {
    let n = 0;
    req.on('data', (d) => (n += d.length));
    req.on('end', () => {
      s3Sink.push(`${req.method} ${req.url} ${n}`);
      res.end();
    });
  });
  const sinkPort = await listenHttp(s3Sinks);
  s3Redirect = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(307, { location: `http://127.0.0.1:${sinkPort}${req.url}` });
      res.end();
    });
  });
  const s3Port = await listenHttp(s3Redirect);
  v = await startCore({
    port: 9191,
    env: {
      VIGIL_SECRET_SX4CORE: CORE_SECRET,
      VIGIL_IMAGE_REGISTRIES: JSON.stringify([{ domain: '127.0.0.1:5999', accounts: [{ username: 'sx4-reg', token: REG_TOKEN }] }]),
      VIGIL_BACKUP_S3_ENDPOINT: `http://127.0.0.1:${s3Port}`,
      VIGIL_BACKUP_S3_BUCKET: 'sx4',
      VIGIL_BACKUP_S3_ACCESS_KEY_ID: 'AKIDSX4',
      VIGIL_BACKUP_S3_SECRET_ACCESS_KEY: 'sx4-s3-secret-key',
      VIGIL_BACKUP_S3_ALLOW_HTTP: '1',
      VIGIL_SCANNER_CACHE_VOLUME: `${PFX}trivy-cache`,
    },
  });
  await v.as('sec-mal', 'sec-mal-password-1');
  malId = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'sec-mal').id;
  // enabled, and allowed to make builds: the profile the build attacks need, nothing on any server
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
});
after(async () => {
  for (const n of [`${PFX}victim`, `${PFX}proj-web-1`]) docker('rm', '-f', n);
  for (const p of [`${PFX}m1`, `${PFX}l4`]) docker('compose', '-p', p, 'down', '--remove-orphans', '-t', '0');
  for (const n of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((x) => x.startsWith(PFX)))
    docker('rm', '-f', n);
  for (const img of docker('images', '--format', '{{.Repository}}:{{.Tag}}')
    .split('\n')
    .filter((x) => x.startsWith(PFX)))
    docker('rmi', '-f', img);
  docker('volume', 'rm', '-f', `${PFX}trivy-cache`);
  await v?.stop();
  for (const r of recorders) r.close();
  s3Redirect?.close();
  s3Sinks?.close();
  rmSync(scratch, { recursive: true, force: true });
});

const grant = (type: string, id: string, level: string, specific: string[] = []) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id: malId }, resource_target: { type, id }, permission: { level, specific } });

test("a build that names no Runs on never runs, reads or writes on Core's own host for a non-admin", async () => {
  const marker = join(scratch, 'c1-marker');
  // files on Core's host: refused when saved
  await assert.rejects(
    mal.write('CreateBuild', { name: 'sec-c1-host', config: { files_on_host: true, build_path: scratch, dockerfile_path: 'Dockerfile' } }),
    /403.*Runs on/,
  );
  // a git build that names nowhere to run saves, but does not run: nowhere means Core's host
  const b = await mal.write('CreateBuild', {
    name: 'sec-c1-git',
    config: { repo: 'docker/welcome-to-docker', branch: 'main', before_build: { path: '', command: `touch ${marker}` } },
  });
  const u = await mal.execute('RunBuild', { build: b.id }).then((x: any) => v.waitUpdate(x.id));
  assert.equal(u.success, false);
  assert.match(JSON.stringify(u.logs), /Pick where it runs/);
  assert.ok(!existsSync(marker), "the pre-build command ran on Core's host");
  // nor can it be switched to files on the host afterwards
  await assert.rejects(mal.write('UpdateBuild', { build: b.id, config: { files_on_host: true, build_path: scratch } }), /403/);
  // an admin still can (local builds on a fresh install)
  writeFileSync(join(scratch, 'Dockerfile'), 'FROM busybox:1.37\n');
  const adminBuild = await v.write('CreateBuild', { name: 'sec-c1-admin', config: { files_on_host: true, build_path: scratch } });
  assert.equal(adminBuild.config.files_on_host, true);
  await v.write('DeleteBuild', { build: adminBuild.id });
  await v.write('DeleteBuild', { build: b.id });
});

test("only admins make, change or remove build machines; a non-admin's build runs on one only when it takes any build", async () => {
  const marker = join(scratch, 'h1-marker');
  await assert.rejects(
    mal.write('CreateBuildMachine', { name: 'sec-h1-agent', machine: { kind: 'agent', address: 'ws://127.0.0.1:9' } }),
    /403/,
  );
  await assert.rejects(mal.write('CreateBuildMachine', { name: 'sec-h1-aws', machine: { kind: 'aws', region: 'eu-central-1' } }), /403/);
  await v.write('CreateBuildMachine', { name: 'sec-h1-admin', machine: { kind: 'agent', address: 'ws://127.0.0.1:9' } });
  try {
    await assert.rejects(
      mal.write('UpdateBuildMachine', { name: 'sec-h1-admin', machine: { address: 'ws://attacker.example:8461' } }),
      /403/,
    );
    await assert.rejects(mal.write('UpdateBuildMachine', { name: 'sec-h1-admin', machine: { any_build: true } }), /403/);
    await assert.rejects(mal.write('DeleteBuildMachine', { name: 'sec-h1-admin' }), /403/);
    await assert.rejects(mal.write('TestBuildMachine', { name: 'sec-h1-admin' }), /403/);
    // a non-admin sees a machine's name and kind to pick it, never where it points
    const seen = (await mal.read<any[]>('ListBuildMachines', {})).find((m) => m.name === 'sec-h1-admin');
    assert.equal(seen.kind, 'agent');
    assert.equal(seen.address, undefined, JSON.stringify(seen));
    // the machine takes builds an admin set up only: a non-admin's build may not pick it
    await assert.rejects(
      mal.write('CreateBuild', { name: 'sec-h1-build', config: { build_machine: 'sec-h1-admin', dockerfile: 'FROM busybox:1.37\n' } }),
      /403.*accepts only builds an admin set up/,
    );
    await assert.rejects(
      v.write('CreateBuild', { name: 'sec-h1-both', config: { build_machine: 'sec-h1-admin', server_id: 'local' } }),
      /400.*not both/,
    );
    await assert.rejects(
      v.write('CreateBuild', { name: 'sec-h1-none', config: { build_machine: 'sec-h1-nowhere' } }),
      /400.*No build machine/,
    );
    // an admin's build on it, then the non-admin saves it: the run is refused before anything is dialled
    const b = await v.write('CreateBuild', {
      name: 'sec-h1-admins',
      config: { build_machine: 'sec-h1-admin', dockerfile: 'FROM busybox:1.37\n', before_build: { path: '', command: `touch ${marker}` } },
    });
    await grant('Build', b.id, 'Manage');
    await mal.write('UpdateBuild', { build: b.id, config: { image_tag: 'mine' } });
    const u = await mal.execute('RunBuild', { build: b.id }).then((x: any) => v.waitUpdate(x.id));
    assert.equal(u.success, false);
    assert.match(v.logsOf(u), /accepts only builds an admin set up/);
    assert.ok(!u.logs.some((l: any) => l.stage === 'Connect to the build machine'), v.logsOf(u));
    // the machine opened to any build: the same save may run there (it is dialled; nothing answers at :9)
    await v.write('UpdateBuildMachine', { name: 'sec-h1-admin', machine: { any_build: true } });
    const u2 = await mal.execute('RunBuild', { build: b.id }).then((x: any) => v.waitUpdate(x.id));
    assert.ok(
      u2.logs.some((l: any) => l.stage === 'Connect to the build machine'),
      v.logsOf(u2),
    );
    assert.ok(!existsSync(marker));
    await v.write('DeleteBuild', { build: b.id });
  } finally {
    await v.write('DeleteBuildMachine', { name: 'sec-h1-admin' });
  }
});

test("only admins make alerters or change where one sends; secrets are never filled into a non-admin's endpoint", async () => {
  await assert.rejects(
    mal.write('CreateNotificationChannel', {
      name: 'sec-h2',
      config: { endpoint: { type: 'Custom', params: { url: 'http://127.0.0.1:9/x?a=${{ secrets.SECRET }}' } } },
    }),
    /403/,
  );
  const a = await v.write('CreateNotificationChannel', {
    name: 'sec-h2-admin',
    config: { enabled: false, endpoint: { type: 'Custom', params: { url: 'http://127.0.0.1:9/hook' } } },
  });
  await grant('NotificationChannel', a.id, 'Manage');
  await assert.rejects(
    mal.write('UpdateNotificationChannel', {
      channel: a.id,
      config: { endpoint: { type: 'Custom', params: { url: 'http://127.0.0.1:9/x?a=${{ secrets.SECRET }}' } } },
    }),
    /403.*where a notification channel sends/,
  );
  // what it listens for is theirs to change
  const ok = await mal.write('UpdateNotificationChannel', { channel: a.id, config: { alert_types: ['BuildFailed'] } });
  assert.deepEqual(ok.config.alert_types, ['BuildFailed']);
  await v.write('DeleteNotificationChannel', { channel: a.id });
});

test('Manage on a workflow with a script, or on a Sync, does not let a non-admin change it, its files or commit it', async () => {
  const act = await v.write('CreateWorkflow', {
    name: 'sec-h3-action',
    config: { steps: [{ kind: 'script', source: "log('admin wrote this')" }] },
  });
  const sync = await v.write('CreateBlueprint', { name: 'sec-h3-sync', config: { file_contents: '' } });
  await grant('Workflow', act.id, 'Manage');
  await grant('Blueprint', sync.id, 'Manage');
  await assert.rejects(
    mal.write('UpdateWorkflow', {
      workflow: act.id,
      config: { steps: [{ kind: 'script', source: "log('mine now')" }], webhook_secret: 's' },
    }),
    /403.*Only admins/,
  );
  // and taking the script out is changing it too
  await assert.rejects(mal.write('UpdateWorkflow', { workflow: act.id, config: { steps: [] } }), /403.*Only admins/);
  assert.match((await v.read('GetWorkflow', { workflow: act.id })).config.steps[0].source, /admin wrote this/);
  await assert.rejects(mal.write('UpdateBlueprint', { blueprint: sync.id, config: { files_on_host: true, paths: ['/etc/hosts'] } }), /403/);
  await assert.rejects(mal.write('WriteBlueprintFile', { blueprint: sync.id, file_path: 'x.yaml', contents: '' }), /403/);
  await assert.rejects(mal.execute('SaveToBlueprint', { blueprint: sync.id }), /403/);
  await assert.rejects(mal.write('RenameWorkflow', { workflow: act.id, name: 'sec-h3-mine' }), /403/);
  await v.write('DeleteWorkflow', { workflow: act.id });
  await v.write('DeleteBlueprint', { blueprint: sync.id });
});

test('an app that never deployed does not read or open the containers of a project that shares its name', async () => {
  docker('rm', '-f', `${PFX}proj-web-1`);
  docker(
    'run',
    '-d',
    '--name',
    `${PFX}proj-web-1`,
    '--label',
    `com.docker.compose.project=${PFX}proj`,
    '--label',
    'com.docker.compose.service=web',
    'busybox:1.37',
    'sleep',
    '3600',
  );
  // wait until Core's monitor has seen the other project's container, or the checks below prove nothing
  for (let i = 0; i < 40 && !(await v.read<any[]>('ListContainers', { server: 'local' })).some((c) => c.name === `${PFX}proj-web-1`); i++)
    await new Promise((r) => setTimeout(r, 300));
  const s = await v.write('CreateApp', {
    name: `${PFX}m6`,
    config: { server_id: 'local', compose: 'services:\n  web:\n    image: busybox:1.37\n' },
  });
  await grant('App', s.id, 'Manage', ['Logs', 'Terminal', 'Inspect']);
  await mal.write('UpdateApp', { app: s.id, config: { project_name: `${PFX}proj` } });
  await assert.rejects(mal.read('GetAppLog', { app: s.id }), /403.*not deployed/);
  await assert.rejects(mal.read('InspectAppContainer', { app: s.id, service: 'web' }), /403/);
  await assert.rejects(mal.write('ExecuteAppExec', { app: s.id, service: 'web', command: 'echo hi' }), /403|404/);
  // nor does it list them, or count them in its state
  const listed = await mal.read<any[]>('ListAppServices', { app: s.id });
  assert.ok(!JSON.stringify(listed).includes(`${PFX}proj-web-1`), JSON.stringify(listed));
  assert.equal((await mal.read<any>('GetApp', { app: s.id })).state, 'Down');
  await v.write('DeleteApp', { app: s.id });
  assert.match(
    docker('inspect', '-f', '{{.State.Running}}', `${PFX}proj-web-1`),
    /true/,
    "deleting the app took the other project's container",
  );
});

const stage = (name: string, executions: { type: string; params?: object }[]) => ({
  kind: 'parallel',
  name,
  steps: executions.map((e) => ({ kind: 'call', call: e.type, params: e.params ?? {} })),
});
async function hook(path: string, secret: string) {
  // each a delivery of its own, with a body of its own (a replayed delivery is refused, and so is
  // the same signed body under a new id)
  const body = JSON.stringify({
    ref: 'refs/heads/main',
    after: 'abc123',
    repository: { full_name: 'acme/app' },
    delivery: Math.random().toString(36).slice(2),
  });
  const r = await fetch(`${v.url}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-delivery': `sec-${Math.random().toString(36).slice(2)}`,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
    body,
  });
  return { status: r.status, json: (await r.json()) as any };
}

test('a webhook runs as whoever last saved it: a wrapper workflow gains nothing, a revoked grant stops it, a disabled saver stops it', async () => {
  const s = await v.write('CreateApp', {
    name: `${PFX}m1-compose`,
    config: { server_id: 'local', compose: 'services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n' },
  });
  const deploys = async () => (await v.read<any[]>('ListAppDeployHistory', { app: s.id })).length;
  try {
    // P: an admin's workflow that deploys a app sec-mal may not deploy; sec-mal may only run P
    const P = await v.write('CreateWorkflow', {
      name: 'sec-m1-p',
      config: { steps: [stage('deploy', [{ type: 'DeployApp', params: { app: s.id } }])] },
    });
    await grant('Workflow', P.id, 'Operate');
    // Q: sec-mal's wrapper around P, with their own webhook secret
    const Q = await mal.write('CreateWorkflow', {
      name: 'sec-m1-q',
      config: {
        webhook_enabled: true,
        webhook_secret: 'sec-m1-secret',
        steps: [stage('wrap', [{ type: 'RunWorkflow', params: { workflow: P.id } }])],
      },
    });
    const r = await hook(`/listener/github/workflow/${Q.id}/__ANY__`, 'sec-m1-secret');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const u = await v.waitUpdate(r.json.run_id);
    assert.equal(u.operator, malId, 'the webhook ran as the platform, not as who saved it');
    assert.equal(u.success, false, v.logsOf(u));
    assert.equal(await deploys(), 0, 'the wrapper deployed an app its author may not deploy');

    // a grant that is taken away stops a workflow that was saved while it held
    await grant('App', s.id, 'Operate');
    const R = await mal.write('CreateWorkflow', {
      name: 'sec-m1-r',
      config: {
        webhook_enabled: true,
        webhook_secret: 'sec-m1-secret',
        steps: [stage('deploy', [{ type: 'DeployApp', params: { app: s.id } }])],
      },
    });
    await grant('App', s.id, 'None');
    const r2 = await hook(`/listener/github/workflow/${R.id}/__ANY__`, 'sec-m1-secret');
    const u2 = await v.waitUpdate(r2.json.run_id);
    assert.equal(u2.success, false, v.logsOf(u2));
    assert.equal(await deploys(), 0, 'a revoked grant still deployed');

    // an admin's edit keeps it running as whoever set it up (no silent rise to System)
    await v.write('UpdateWorkflow', { workflow: R.id, config: { webhook_secret: 'sec-m1-secret' } });
    const rk = await hook(`/listener/github/workflow/${R.id}/__ANY__`, 'sec-m1-secret');
    const uk = await v.waitUpdate(rk.json.run_id);
    assert.equal(uk.operator, malId, "an admin's edit raised the workflow to System");
    assert.equal(await deploys(), 0);

    // a saver who is disabled stops it altogether, and then an admin's save takes it over
    await v.write('UpdateUserCreateRights', { user: malId, enabled: false });
    try {
      const r3 = await hook(`/listener/github/workflow/${R.id}/__ANY__`, 'sec-m1-secret');
      assert.equal(r3.status, 403, JSON.stringify(r3.json));
      await v.write('UpdateWorkflow', { workflow: R.id, config: { webhook_secret: 'sec-m1-secret' } });
    } finally {
      await v.write('UpdateUserCreateRights', { user: malId, enabled: true });
      // disabling ended their sessions: sign in again
      mal = await v.as('sec-mal', 'sec-mal-password-1');
    }
    const r4 = await hook(`/listener/github/workflow/${R.id}/__ANY__`, 'sec-m1-secret');
    const u4 = await v.waitUpdate(r4.json.run_id);
    assert.ok(u4.success, v.logsOf(u4));
    assert.equal(await deploys(), 1);
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
  }
});

test("Operate on an app an admin attached is enough to deploy it (the Attach asked is the saver's)", async () => {
  const s = await v.write('CreateApp', {
    name: `${PFX}m1-exec`,
    config: { server_id: 'local', compose: 'services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n' },
  });
  try {
    await grant('App', s.id, 'Operate');
    const u = await mal.execute('DeployApp', { app: s.id }).then((x: any) => v.waitUpdate(x.id));
    assert.ok(u.success, v.logsOf(u));
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
  }
});

test("a Read user's YAML export masks an alerter's URL and tokens, as the API does", async () => {
  const a = await v.write('CreateNotificationChannel', {
    name: 'sec-m4',
    config: {
      enabled: false,
      endpoint: { type: 'Ntfy', params: { url: 'https://ntfy.example/sec-m4-topic-secret', token: 'tk_sec_m4_token' } },
    },
  });
  try {
    await grant('NotificationChannel', a.id, 'View');
    const { yaml: text } = await mal.read('ExportResources', { targets: [{ type: 'NotificationChannel', id: a.id }] });
    assert.ok(!text.includes('sec-m4-topic-secret') && !text.includes('tk_sec_m4_token'), text);
    assert.match(text, /^kind: NotificationChannel\nname: sec-m4$/m);
    // an admin's export is the real thing
    const full = await v.read('ExportResources', { targets: [{ type: 'NotificationChannel', id: a.id }] });
    assert.match(full.yaml, /tk_sec_m4_token/);
  } finally {
    await v.write('DeleteNotificationChannel', { channel: a.id });
  }
});

test('a saved alerter token does not follow a changed URL', async () => {
  const a = await v.write('CreateNotificationChannel', {
    name: 'sec-l2',
    config: { enabled: false, endpoint: { type: 'Ntfy', params: { url: 'https://ntfy.example/topic', token: 'tk_sec_l2' } } },
  });
  try {
    await assert.rejects(
      v.write('UpdateNotificationChannel', {
        channel: a.id,
        config: { endpoint: { type: 'Ntfy', params: { url: 'https://elsewhere.example/topic', token: '********' } } },
      }),
      /400.*token again/,
    );
    const moved = await v.write('UpdateNotificationChannel', {
      channel: a.id,
      config: { endpoint: { type: 'Ntfy', params: { url: 'https://elsewhere.example/topic', token: 'tk_new' } } },
    });
    assert.equal(moved.config.endpoint.params.token, 'tk_new');
  } finally {
    await v.write('DeleteNotificationChannel', { channel: a.id });
  }
});

test("Core's own writes and an admin's rename never change who a resource runs as", async () => {
  // an Operate-only user runs an admin's auto-increment build twice: the version bump is not theirs
  const b = await v.write('CreateBuild', {
    name: 'sec-m1-build',
    config: { server_id: 'local', dockerfile: 'FROM busybox:1.37\nRUN echo built\n', bump_version: true, image_name: `${PFX}m1-build` },
  });
  try {
    await grant('Build', b.id, 'Operate');
    for (const n of [1, 2]) {
      const u = await mal.execute('RunBuild', { build: b.id }).then((x: any) => v.waitUpdate(x.id));
      assert.ok(u.success, `run ${n}: ${v.logsOf(u)}`);
    }
    assert.equal((await v.read('GetBuild', { build: b.id })).config.version.patch, 2);
  } finally {
    await v.write('DeleteBuild', { build: b.id });
    docker('rmi', '-f', `${PFX}m1-build:latest`, `${PFX}m1-build:0.0.1`, `${PFX}m1-build:0.0.2`);
  }
  // an admin renaming sec-mal's webhook workflow leaves it running as sec-mal, not as System
  const P = await mal.write('CreateWorkflow', {
    name: 'sec-m1-renamed',
    config: { webhook_enabled: true, webhook_secret: 'sec-m1-secret', steps: [] },
  });
  await v.write('RenameWorkflow', { workflow: P.id, name: 'sec-m1-renamed-by-admin' });
  const r = await hook(`/listener/github/workflow/${P.id}/__ANY__`, 'sec-m1-secret');
  const u = await v.waitUpdate(r.json.run_id);
  assert.equal(u.operator, malId, "an admin's rename raised the workflow to System");
  await v.write('DeleteWorkflow', { workflow: P.id });
});

test("writing an app's files makes the writer its saver: their missing Attach stops the deploy", async () => {
  const dir = join(scratch, 'p3-h1-app');
  execFileSync('mkdir', ['-p', dir]);
  writeFileSync(join(dir, 'compose.yaml'), 'services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n');
  const s = await v.write('CreateApp', { name: `${PFX}p3-h1`, config: { server_id: 'local', source: 'host', directory: dir } });
  try {
    await grant('App', s.id, 'Manage');
    await mal.write('WriteAppFile', {
      app: s.id,
      file_path: 'compose.yaml',
      contents: 'services:\n  web:\n    image: busybox:1.37\n    command: ["sh", "-c", "echo mine; sleep 3600"]\n',
    });
    const u = await mal
      .execute('DeployApp', { app: s.id })
      .then((x: any) => v.waitUpdate(x.id))
      .catch((e: Error) => e);
    assert.ok(
      u instanceof Error ? /403/.test(u.message) : !u.success,
      `deployed the file it wrote without Attach: ${JSON.stringify(u).slice(0, 300)}`,
    );
    assert.match(u instanceof Error ? u.message : v.logsOf(u) + JSON.stringify(u), /no longer has Attach/);
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
});

test('swarm reads never answer from a name prefix', async (t) => {
  if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
  docker('service', 'rm', `sec2${RUN}-other`, `sec2${RUN}-sws_x_svc`, `sec2${RUN}-own-svc`);
  docker('service', 'create', '--detach', '--name', `sec2${RUN}-other`, '-e', 'SEC2_OTHER=do-not-leak', 'busybox:1.37', 'sleep', '3600');
  docker(
    'service',
    'create',
    '--detach',
    '--name',
    `sec2${RUN}-sws_x_svc`,
    '-e',
    'SEC2_PREFIX=do-not-leak',
    'busybox:1.37',
    'sleep',
    '3600',
  );
  const swarm = await v.write('CreateSwarm', { name: 'sec-p3-swarm', config: { server_ids: ['local'] } });
  const st = await v.write('CreateApp', {
    name: `sec2${RUN}-sws`,
    config: {
      server_id: 'local',
      swarm_id: swarm.id,
      verify_s: SWARM_VERIFY_S,
      compose: 'services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n',
    },
  });
  try {
    // a swarm app's service is its own by namespace, not by a name prefix
    const u = await v.run('DeployApp', { app: st.id });
    assert.ok(u.success, v.logsOf(u));
    await grant('App', st.id, 'View', ['Inspect']);
    await assert.rejects(mal.read('InspectAppSwarmService', { app: st.id, service: 'x_svc' }), /404/);
    const own = await mal.read('InspectAppSwarmService', { app: st.id, service: 'web' });
    assert.equal(own.Spec.Name, `sec2${RUN}-sws_web`);
  } finally {
    await v.run('DestroyApp', { app: st.id }).catch(() => {});
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
    docker('service', 'rm', `sec2${RUN}-other`, `sec2${RUN}-sws_x_svc`, `sec2${RUN}-own-svc`);
    await v.write('DeleteSwarm', { swarm: swarm.id }).catch(() => {});
  }
});

test('a too-large webhook answers alike for a resource that exists and one that does not', async () => {
  const s = await v.write('CreateApp', {
    name: 'sec-p3-l2',
    config: { server_id: 'local', compose: 'services: {}\n', webhook_secret: 'sec-l2' },
  });
  try {
    const big = 'x'.repeat(25 * 1024 * 1024 + 10);
    const post = (path: string) =>
      fetch(`${v.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: big }).then((r) => r.status);
    assert.equal(await post(`/listener/github/app/${s.id}/deploy`), await post('/listener/github/app/no-such-app/deploy'));
  } finally {
    await v.write('DeleteApp', { app: s.id });
  }
});

const grantTo = (userId: string, type: string, id: string, level: string, specific: string[] = []) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id: userId }, resource_target: { type, id }, permission: { level, specific } });
async function reader(name: string) {
  await v.as(name, `${name}-password-1`);
  const id = (await v.read<any[]>('ListUsers')).find((u) => u.username === name).id;
  await v.write('UpdateUserCreateRights', { user: id, enabled: true });
  return { id, as: await v.as(name, `${name}-password-1`) };
}

test("local is not a setting: no save marks a server as Core's host (create, update, copy, sync)", async () => {
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const made: string[] = [];
  try {
    // the attacker of the review: may_create_servers, CreateServer { local: true }
    await assert.rejects(mal.write('CreateServer', { name: 'a-sx4', config: { local: true } }), /403/);
    assert.ok(!(await v.read<any[]>('ListServers')).some((s) => s.name === 'a-sx4'));
    // Manage on an admin's server does not flag it either, nor does an admin's own edit (Core sets it, nobody saves it)
    const adm = await v.write('CreateServer', { name: 'sx4-c1-adm', config: { address: 'ws://127.0.0.1:9' } });
    made.push(adm.id);
    const rd = await reader('sx4-c1-rd');
    await grantTo(rd.id, 'Server', adm.id, 'Manage');
    await assert.rejects(rd.as.write('UpdateServer', { server: adm.id, config: { local: true } }), /403/);
    await assert.rejects(v.write('UpdateServer', { server: adm.id, config: { local: true } }), /403/);
    await assert.rejects(v.write('UpdateServer', { server: 'local', config: { local: false } }), /403/);
    // a copy of Core's own host is an ordinary server
    const copy = await v.write('CopyServer', { server: 'local', name: 'sx4-c1-copy' });
    made.push(copy.id);
    assert.equal(copy.config.local, false);
    // a sync declares no Core host, and leaves the real one alone
    const text = 'kind: Server\nname: sx4-sync-srv\nconfig:\n  local: true\n---\nkind: Server\nname: local\n';
    const sync = await v.write('CreateBlueprint', { name: 'sx4-c1-sync', config: { file_contents: text } });
    const u = await v.run('ApplyBlueprint', { blueprint: sync.id });
    await v.write('DeleteBlueprint', { blueprint: sync.id });
    const synced = await v.read('GetServer', { server: 'sx4-sync-srv' });
    made.push(synced.id);
    assert.equal(synced.config.local, false, v.logsOf(u));
    assert.match(v.logsOf(u), /local is not a setting/);
    const local = await v.read('GetServer', { server: 'local' });
    assert.equal(local.config.local, true);
    assert.equal((await serverState('local')).state, 'Ok');
    assert.equal((await serverState('local')).info.local, true);
  } finally {
    for (const id of made) await v.write('DeleteServer', { server: id }).catch(() => {});
  }
});

test('Manage on a server does not re-pin its key, nor repoint it while no key is pinned', async () => {
  const { generateIdentity } = await import('@vigil/shared/node/keys');
  const rd = await reader('sx4-c1-rd');
  const open = await v.write('CreateServer', { name: 'sx4-c1-open', config: { address: 'ws://127.0.0.1:9' } });
  const pinned = await v.write('CreateServer', {
    name: 'sx4-c1-pinned',
    config: { address: 'ws://127.0.0.1:9', public_key: generateIdentity().pub },
  });
  try {
    await grantTo(rd.id, 'Server', open.id, 'Manage');
    await grantTo(rd.id, 'Server', pinned.id, 'Manage');
    // the takeover of the review: clear the pinned key and point the server at an agent of one's own
    await assert.rejects(rd.as.write('UpdateServerPublicKey', { server: pinned.id, public_key: '' }), /403/);
    await assert.rejects(rd.as.write('UpdateServer', { server: pinned.id, config: { public_key: '' } }), /403/);
    await assert.rejects(rd.as.write('UpdateServerPublicKey', { server: open.id, public_key: generateIdentity().pub }), /403/);
    // with no key pinned, the next agent at a new address would be trusted: only an admin repoints it
    await assert.rejects(rd.as.write('UpdateServer', { server: open.id, config: { address: 'ws://127.0.0.1:8' } }), /403/);
    await assert.rejects(rd.as.write('UpdateServer', { server: open.id, config: { insecure_tls: true } }), /403/);
    assert.equal((await v.read('GetServer', { server: pinned.id })).config.public_key.length > 0, true);
    // a key pinned but never proven by its agent does not bind the server to anything yet: still an
    // admin's call to move it (the proven case is in the key-binding tests below)
    await assert.rejects(
      rd.as.write('UpdateServer', { server: pinned.id, config: { address: 'ws://127.0.0.1:8' } }),
      /403.*not been proven/,
    );
    // an admin may do all of it
    await v.write('UpdateServerPublicKey', { server: pinned.id, public_key: '' });
    await v.write('UpdateServer', { server: open.id, config: { address: 'ws://127.0.0.1:7' } });
  } finally {
    await v.write('DeleteServer', { server: open.id }).catch(() => {});
    await v.write('DeleteServer', { server: pinned.id }).catch(() => {});
  }
});

test("one agent is one server: a second record for an admin's agent never connects", async () => {
  ctl ??= await recordingAgent({ SX4_AG: AG_SECRET });
  if (!(await serverState('sx4-adm-srv'))) await v.write('CreateServer', { name: 'sx4-adm-srv', config: { address: ctl.url } });
  assert.equal((await waitServer('sx4-adm-srv', (s) => s?.state === 'Ok'))?.state, 'Ok');
  const key = (await v.read('GetAgentInformation', { server: 'sx4-adm-srv' })).public_key;
  assert.ok(key);
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  // by its address: Core dials it, and refuses to pin a key another server has
  const twin = await mal.write('CreateServer', { name: 'sx4-c1-twin', config: { address: ctl.url } });
  try {
    await sleep(4000);
    const s = await serverState('sx4-c1-twin');
    assert.notEqual(s.state, 'Ok', "a second server took over an admin's agent");
    assert.match(String(s.info.error ?? ''), /already the server sx4-adm-srv/);
    await assert.rejects(
      mal
        .execute('PruneImages', { server: twin.id })
        .then((x: any) => v.waitUpdate(x.id))
        .then((u: any) => (u.success ? u : Promise.reject(new Error('failed')))),
    );
    // naming the admin's agent by its key is refused at once
    await assert.rejects(mal.write('CreateServer', { name: 'sx4-c1-twin-key', config: { public_key: key } }), /409/);
  } finally {
    await mal.write('DeleteServer', { server: twin.id }).catch(() => {});
    const k = await serverState('sx4-c1-twin-key');
    if (k) await v.write('DeleteServer', { server: k.id }).catch(() => {});
  }
});

test("after a restart, Core's own host is the server Core made, whatever the flags say", async () => {
  // restarted on the port it was given (VIGIL_TEST_PORT_BASE may move it)
  const c2 = await startCore({
    port: 9192,
    keep: true,
    env: {
      VIGIL_BACKUP_S3_ENDPOINT: 'http://127.0.0.1:9',
      VIGIL_BACKUP_S3_BUCKET: 'sx4',
      VIGIL_BACKUP_S3_ACCESS_KEY_ID: 'AKIDSX4',
      VIGIL_BACKUP_S3_SECRET_ACCESS_KEY: 'sx4-s3-secret-key',
    },
  });
  const port = c2.port;
  const env = {
    VIGIL_BACKUP_S3_ENDPOINT: `http://127.0.0.1:${(s3Redirect.address() as AddressInfo).port}`,
    VIGIL_BACKUP_S3_BUCKET: 'sx4',
    VIGIL_BACKUP_S3_ACCESS_KEY_ID: 'AKIDSX4',
    VIGIL_BACKUP_S3_SECRET_ACCESS_KEY: 'sx4-s3-secret-key',
  };
  let proc: ChildProcess | undefined;
  try {
    await c2.as('sx4-mal2', 'sx4-mal2-password-1');
    const m2 = (await c2.read<any[]>('ListUsers')).find((u) => u.username === 'sx4-mal2').id;
    await c2.write('UpdateUserCreateRights', { user: m2, enabled: true, create_servers: true });
    const m = await c2.as('sx4-mal2', 'sx4-mal2-password-1');
    // named to sort before `local`, as in the review
    await m.write('CreateServer', { name: 'a-sx4', config: { address: '' } });
    const stopped = async (p: ChildProcess) => {
      if (p.exitCode === null) await once(p, 'exit');
    };
    await c2.stop();
    await stopped(c2.proc);
    // a stray `local` flag on the attacker's server, and no remembered id
    const flag = (dropKv: boolean) => {
      const db = new DatabaseSync(join(c2.dataDir, 'vigil.db'));
      db.prepare("UPDATE resources SET config = json_set(config, '$.local', json('true')) WHERE type = 'Server' AND name = 'a-sx4'").run();
      if (dropKv) db.prepare("DELETE FROM kv WHERE key = 'local_server_id'").run();
      db.close();
    };
    const boot = async () => {
      let out = '';
      proc = spawn(process.execPath, [join(ROOT, 'packages/core/src/main.ts')], {
        cwd: ROOT,
        env: {
          ...process.env,
          DOCKER_HOST: DIND,
          VIGIL_DATA_DIR: c2.dataDir,
          VIGIL_PORT: String(port),
          VIGIL_BIND: '127.0.0.1',
          VIGIL_PUBLIC_URL: `http://127.0.0.1:${port}`,
          VIGIL_MONITORING_INTERVAL_S: '2',
          VIGIL_LOCAL_SERVER_NAME: 'local',
          ...env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      proc.stdout!.on('data', (d) => (out += d));
      proc.stderr!.on('data', (d) => (out += d));
      for (
        let i = 0;
        i < 100 &&
        !(await fetch(`http://127.0.0.1:${port}/health`).then(
          (r) => r.ok,
          () => false,
        ));
        i++
      )
        await sleep(100);
      const login = await fetch(`http://127.0.0.1:${port}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
      });
      const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
      const call = async (name: string, params: object = {}) => {
        const r = await fetch(`http://127.0.0.1:${port}/api/v1/${name}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify(params),
        });
        const t = await r.text();
        if (!r.ok) throw new Error(`${name} ${r.status}: ${t}`);
        return t ? JSON.parse(t) : null;
      };
      let servers: any[] = [];
      for (let i = 0; i < 50; i++) {
        servers = await call('ListServers');
        if (servers.find((s) => s.name === 'local')?.state === 'Ok' || servers.find((s) => s.name === 'a-sx4')?.state === 'Ok') break;
        await sleep(200);
      }
      return { call, servers, out: () => out };
    };
    for (const dropKv of [true, false]) {
      flag(dropKv);
      const c = await boot();
      const by = (n: string) => c.servers.find((s) => s.name === n);
      assert.equal(
        by('a-sx4')?.state,
        'NotOk',
        `the attacker's server became Core's host (kv ${dropKv ? 'dropped' : 'kept'}):\n${c.out()}`,
      );
      assert.equal(by('local')?.state, 'Ok', c.out());
      assert.equal(by('local')?.info.connection, 'local');
      assert.equal((await c.call('GetServer', { server: 'a-sx4' })).config.local, false, 'the stray flag was not cleared');
      if (!dropKv) {
        // the database never goes to a plain-http S3 unless a flag says so
        const u = await c.call('BackupCoreDatabase', {});
        let done: any;
        for (let i = 0; i < 50 && done?.status !== 'Complete'; i++) {
          await sleep(200);
          done = await c.call('GetRun', { id: u.id });
        }
        assert.match(JSON.stringify(done.logs), /not https/, JSON.stringify(done.logs));
      }
      proc!.kill('SIGTERM');
      await stopped(proc!);
    }
    assert.deepEqual(s3Sink, [], 'the database was uploaded somewhere');
  } finally {
    if (proc && proc.exitCode === null) proc.kill('SIGKILL');
    rmSync(c2.dataDir, { recursive: true, force: true });
  }
});

test('a secret with $ reaches the container whole and is hidden everywhere a Read user looks', async () => {
  ctl ??= await recordingAgent({ SX4_AG: AG_SECRET });
  if (!(await serverState('sx4-adm-srv'))) await v.write('CreateServer', { name: 'sx4-adm-srv', config: { address: ctl.url } });
  assert.equal((await waitServer('sx4-adm-srv', (s) => s?.state === 'Ok'))?.state, 'Ok');
  await v
    .write('CreateSecret', { name: 'SX4_VAR', value: VAR_SECRET, is_secret: true })
    .catch(() => v.write('SetSecrets', { changes: [{ name: 'SX4_VAR', value: VAR_SECRET }] }));
  const file = [
    'services:',
    '  web:',
    '    image: busybox:1.37',
    '    command: ["sleep", "3600"]',
    '    environment:',
    '      A: "${{ secrets.SX4_AG }}"',
    '      B: "${{ secrets.SX4CORE }}"',
    '      C: "${{ secrets.SX4_VAR }}"',
    '      D: ${D}',
    '      E: ${E}',
    '      F: ${F}',
    '',
  ].join('\n');
  const environment = 'D=${{ secrets.SX4CORE }}\nE=\'${{ secrets.SX4_VAR }}\'\nF="${{ secrets.SX4_AG }}"\n';
  const s = await v.write('CreateApp', { name: `${PFX}m1`, config: { server_id: 'sx4-adm-srv', compose: file, environment } });
  try {
    const u = await v.run('DeployApp', { app: s.id });
    assert.ok(u.success, v.logsOf(u));
    // the container got every value exactly
    const envOf = JSON.parse(docker('inspect', '-f', '{{json .Config.Env}}', `${PFX}m1-web-1`) || '[]') as string[];
    for (const [k, val] of [
      ['A', AG_SECRET],
      ['B', CORE_SECRET],
      ['C', VAR_SECRET],
      ['D', CORE_SECRET],
      ['E', VAR_SECRET],
      ['F', AG_SECRET],
    ])
      assert.ok(envOf.includes(`${k}=${val}`), `${k}: ${JSON.stringify(envOf)}`);
    // a Read user (the review's attacker) sees no part of any of them
    const rd = await reader('sx4-m1-rd');
    await grantTo(rd.id, 'App', s.id, 'View');
    const seen = JSON.stringify([
      await rd.as.read('GetRun', { id: u.id }),
      await rd.as.read('GetAppCompose', { app: s.id }),
      await rd.as.read('GetApp', { app: s.id }),
    ]);
    for (const half of ['ecretOnHost77', 'ecretValue9', 'ecretValue1'])
      assert.ok(!seen.includes(half), `${half} leaked: ${seen.slice(0, 2000)}`);
    assert.ok(!/variable is not set/.test(seen), seen.slice(0, 2000));
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
});

test('a token Core holds never reaches a server a non-admin set up, nor a build that runs there', async () => {
  ctl ??= await recordingAgent({ SX4_AG: AG_SECRET });
  if (!(await serverState('sx4-adm-srv'))) await v.write('CreateServer', { name: 'sx4-adm-srv', config: { address: ctl.url } });
  assert.equal((await waitServer('sx4-adm-srv', (s) => s?.state === 'Ok'))?.state, 'Ok');
  const mine = await recordingAgent();
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const acct = await v.write('CreateGitAccount', { account: { domain: 'git.sx4.invalid', username: 'sx4-git', token: GIT_TOKEN } });
  const cleanup: (() => Promise<unknown>)[] = [];
  try {
    // the attacker: may_create_servers, an agent of their own, a stored account and one from Core's config named
    const srv = await mal.write('CreateServer', { name: 'sx4-mal-srv', config: { address: mine.url } });
    cleanup.push(() => v.write('DeleteServer', { server: srv.id }));
    assert.equal((await waitServer('sx4-mal-srv', (s) => s?.state === 'Ok'))?.state, 'Ok');
    const cfg = (server_id: string) => ({
      server_id,
      repo: 'acme/app',
      git_provider: 'git.sx4.invalid',
      git_account: 'sx4-git',
      registry: '127.0.0.1:5999',
      registry_account: 'sx4-reg',
    });
    const st = await mal.write('CreateApp', { name: `${PFX}m2-app`, config: cfg(srv.id) });
    cleanup.unshift(() => v.write('DeleteApp', { app: st.id }));
    const u = await mal.execute('DeployApp', { app: st.id }).then((x: any) => v.waitUpdate(x.id));
    const deploySpec = JSON.stringify(mine.seen.filter((x) => x.method === 'compose.deploy'));
    assert.ok(
      deploySpec.length > 10 && !deploySpec.includes(GIT_TOKEN) && !deploySpec.includes(REG_TOKEN),
      "the deploy took Core's tokens to the attacker's agent",
    );
    assert.match(v.logsOf(u), /Not sent to sx4-mal-srv: the tokens of /);
    assert.ok(v.logsOf(u).includes('sx4-git@git.sx4.invalid') && v.logsOf(u).includes('sx4-reg@127.0.0.1:5999'), v.logsOf(u));
    const dep = await mal.write('CreateApp', {
      name: `${PFX}m2-dep`,
      config: { server_id: srv.id, source: 'image', service: { image: '127.0.0.1:5999/sx4/app:1' }, registry_account: 'sx4-reg' },
    });
    cleanup.unshift(() => v.write('DeleteApp', { app: dep.id }));
    await mal.execute('DeployApp', { app: dep.id }).then((x: any) => v.waitUpdate(x.id));
    await mal
      .execute('PullImage', { server: srv.id, image: '127.0.0.1:5999/sx4/app:1', account: 'sx4-reg' })
      .then((x: any) => v.waitUpdate(x.id));
    // an admin's build that runs on that server
    const b = await v.write('CreateBuild', {
      name: 'sx4-m2-build',
      config: {
        server_id: srv.id,
        repo: 'acme/app',
        git_provider: 'git.sx4.invalid',
        git_account: 'sx4-git',
        registries: [{ domain: '127.0.0.1:5999', account: 'sx4-reg', organization: 'sx4' }],
      },
    });
    cleanup.unshift(() => v.write('DeleteBuild', { build: b.id }));
    const bu = await v.run('RunBuild', { build: b.id });
    assert.match(v.logsOf(bu), /Not sent to sx4-mal-srv/);
    for (const m of ['compose.deploy', 'docker.image.pull', 'git.ensure'])
      assert.ok(
        mine.seen.some((x) => x.method === m),
        `${m} never reached the agent: ${mine.seen.map((x) => x.method).join(', ')}`,
      );
    const sent = JSON.stringify(mine.seen);
    assert.ok(!sent.includes(GIT_TOKEN), "the stored git token reached the attacker's agent");
    assert.ok(!sent.includes(REG_TOKEN), "the registry token from Core's config reached the attacker's agent");
    // the control: the same app on an admin's server carries both (the recorder sees what Core sends)
    const st2 = await v.write('CreateApp', { name: `${PFX}m2-app-adm`, config: cfg('sx4-adm-srv') });
    cleanup.unshift(() => v.write('DeleteApp', { app: st2.id }));
    await v.run('DeployApp', { app: st2.id });
    const ctlSent = JSON.stringify(ctl.seen);
    assert.ok(ctlSent.includes(GIT_TOKEN) && ctlSent.includes(REG_TOKEN), "the recorder did not see the tokens an admin's server gets");
  } finally {
    for (const f of cleanup) await f().catch(() => {});
    await v.write('DeleteGitAccount', { id: acct.id }).catch(() => {});
    mine.close();
  }
});

test('the scanner has no engine socket and no network for the scan; one scan per server at a time', async () => {
  ensureImage('busybox:1.37');
  const first = await v.execute('ScanImage', { server: 'local', image: 'busybox:1.37' });
  // a second scan on the same server while the first runs
  await assert.rejects(v.execute('ScanImage', { server: 'local', image: 'busybox:1.37' }), /409/);
  const u = await v.waitUpdate(first.id, 600_000);
  const cmds = u.logs.map((l: any) => l.command).join('\n');
  assert.ok(!/docker\.sock/.test(cmds), `the scanner was given the engine socket:\n${cmds}`);
  assert.ok(u.success, v.logsOf(u));
  assert.match(cmds, /--read-only --cap-drop ALL --security-opt no-new-privileges --memory 2g --pids-limit 256/);
  // the container that parses the image, as Docker was asked to make it
  const made = u.logs.find((l: any) => l.stage === 'Create scanner');
  assert.ok(made, cmds);
  assert.match(
    made.command,
    /^docker create --read-only --cap-drop ALL --security-opt no-new-privileges --memory 2g --pids-limit 256 --tmpfs \/tmp:rw,size=1g --network none /,
  );
  assert.ok(!/\.sock|DOCKER_HOST|--privileged|--cap-add|--network (host|bridge)/.test(made.command), made.command);
  assert.match(made.command, / image --input \/scan\/image\.tar .*--offline-scan/);
});

test("an image's labels cannot announce a compose project to adopt; adoption asks Write and Inspect", async () => {
  docker('rm', '-f', `${PFX}lbl-src`, `${PFX}lbl-run`);
  docker('create', '--name', `${PFX}lbl-src`, 'busybox:1.37');
  const labels = {
    'com.docker.compose.project': `${PFX}evil`,
    'com.docker.compose.project.working_dir': '/etc',
    'com.docker.compose.project.config_files': '/etc/passwd',
    'com.docker.compose.service': 'web',
    'com.docker.compose.oneoff': 'False',
    'com.docker.compose.version': '5.5.0',
    'com.docker.compose.container-number': '1',
    'com.docker.compose.config-hash': 'abc',
    'com.docker.compose.depends_on': '',
    'com.docker.compose.image': 'sha256:abc',
  };
  docker('commit', ...Object.entries(labels).flatMap(([k, x]) => ['--change', `LABEL ${k}=${x}`]), `${PFX}lbl-src`, `${PFX}lbl-img:1`);
  docker('run', '-d', '--name', `${PFX}lbl-run`, `${PFX}lbl-img:1`, 'sleep', '600');
  try {
    // compose itself lists it (it reads the same labels): only the image tells
    assert.match(docker('compose', 'ls', '-a', '--format', 'json'), new RegExp(`${PFX}evil`));
    await assert.rejects(v.write('AdoptApp', { server: 'local', project: `${PFX}evil`, name: 'sx4-evil' }), /409.*labels of its image/);
    assert.ok(!(await v.read<any[]>('ListApps')).some((s) => s.name === 'sx4-evil'));
    // View and Attach on the server are no longer enough to adopt
    const rd = await reader('sx4-l2-rd');
    await grantTo(rd.id, 'Server', 'local', 'View', ['Attach']);
    await assert.rejects(rd.as.write('AdoptApp', { server: 'local', project: `${PFX}evil` }), /403/);
  } finally {
    docker('rm', '-f', `${PFX}lbl-src`, `${PFX}lbl-run`);
    docker('rmi', '-f', `${PFX}lbl-img:1`);
    const st = (await v.read<any[]>('ListApps')).find((s) => s.name === 'sx4-evil');
    if (st) await v.write('DeleteApp', { app: st.id });
  }
});

test('NoteRecentlyViewed keeps only real resources the caller can read', async () => {
  await assert.rejects(mal.write('NoteRecentlyViewed', { target: { type: 'App', id: 'x'.repeat(2000) } }), /404/);
  await assert.rejects(mal.write('NoteRecentlyViewed', { target: { type: '__proto__', id: 'x' } }), /400/);
  const s = await v.write('CreateApp', { name: 'sx4-l3', config: { server_id: 'local', compose: 'services: {}\n' } });
  try {
    await assert.rejects(mal.write('NoteRecentlyViewed', { target: { type: 'App', id: s.id } }), /404/);
    await grantTo(malId, 'App', s.id, 'View');
    assert.ok((await mal.write('NoteRecentlyViewed', { target: { type: 'App', id: s.id } })).ok);
  } finally {
    await v.write('DeleteApp', { app: s.id });
  }
});

test("View on a server shows neither the ids of apps the reader cannot read nor DOCKER_HOST's userinfo", async () => {
  ctl ??= await recordingAgent({ SX4_AG: AG_SECRET });
  if (!(await serverState('sx4-adm-srv'))) await v.write('CreateServer', { name: 'sx4-adm-srv', config: { address: ctl.url } });
  assert.equal((await waitServer('sx4-adm-srv', (s) => s?.state === 'Ok'))?.state, 'Ok');
  const s = await v.write('CreateApp', {
    name: `${PFX}l4`,
    config: { server_id: 'local', compose: 'services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n' },
  });
  const rd = await reader('sx4-l4-rd');
  await grantTo(rd.id, 'Server', 'local', 'View');
  await grantTo(rd.id, 'Server', 'sx4-adm-srv', 'View');
  const was = process.env.DOCKER_HOST;
  try {
    assert.ok((await v.run('DeployApp', { app: s.id })).success);
    const projects = await rd.as.read<any[]>('ListComposeProjects', { server: 'local' });
    const p = projects.find((x) => x.name === `${PFX}l4`);
    assert.ok(p, JSON.stringify(projects).slice(0, 500));
    assert.equal(p.app_id, undefined, 'the id of an app the reader cannot read');
    assert.equal((await v.read<any[]>('ListComposeProjects', { server: 'local' })).find((x) => x.name === `${PFX}l4`).app_id, s.id);
    // an agent whose DOCKER_HOST carries a login: the reader sees where the engine is, not who logs in
    process.env.DOCKER_HOST = 'tcp://sx4user:sx4pass@127.0.0.1:23750/?x=sx4query';
    const d = await rd.as.read('GetDiagnostics', { server: 'sx4-adm-srv' });
    const text = JSON.stringify(d);
    assert.ok(!text.includes('sx4pass') && !text.includes('sx4user') && !text.includes('sx4query'), text.slice(0, 600));
    assert.equal(d.servers[0].agent.socket.host, DIND);
  } finally {
    process.env.DOCKER_HOST = was;
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
});

test("a sync's plan shows a server's current scoped value only to readers of that server", async () => {
  const srv = await v.write('CreateServer', { name: 'sx4-l5-srv', config: { address: 'ws://127.0.0.1:9' } });
  // what the server's value is now (set by an admin, not in any file the sync's reader can open)
  await v.write('CreateSecret', { name: 'SX4_SCOPED', value: 'sx4-global-plain', is_secret: false }).catch(() => {});
  await v.write('SetSecrets', {
    target: { type: 'Server', id: srv.id },
    changes: [{ name: 'SX4_SCOPED', value: 'sx4-scoped-current-value' }],
  });
  // the sync's YAML (its readers read it) declares another one
  const text =
    'kind: Secret\nname: SX4_SCOPED\nvalue: sx4-global-plain\nis_secret: false\n---\nkind: Secret\nname: SX4_SCOPED\ntarget: server:sx4-l5-srv\nvalue: sx4-scoped-declared\nis_secret: false\n';
  const sync = await v.write('CreateBlueprint', {
    name: 'sx4-l5-sync',
    config: { file_contents: text, include_secrets: true, manage_resources: false },
  });
  try {
    await v.write('RefreshBlueprintPlan', { blueprint: sync.id });
    const plan = JSON.stringify((await v.read('GetBlueprint', { blueprint: sync.id })).info.secret_changes);
    assert.match(plan, /sx4-scoped-current-value/, 'the plan does not show the current value at all (nothing to hide)');
    const rd = await reader('sx4-l5-rd');
    await grantTo(rd.id, 'Blueprint', sync.id, 'Operate');
    const shown = JSON.stringify([
      await rd.as.read('GetBlueprint', { blueprint: sync.id }),
      await rd.as.write('RefreshBlueprintPlan', { blueprint: sync.id }),
    ]);
    assert.ok(!shown.includes('sx4-scoped-current-value'), shown.slice(0, 1500));
    assert.ok(shown.includes('sx4-global-plain'), "the plain global value is the reader's to see");
    // with View on the server it shows
    await grantTo(rd.id, 'Server', srv.id, 'View');
    assert.match(JSON.stringify(await rd.as.read('GetBlueprint', { blueprint: sync.id })), /sx4-scoped-current-value/);
  } finally {
    await v.write('DeleteBlueprint', { blueprint: sync.id });
    await v.write('DeleteSecret', { name: 'SX4_SCOPED' }).catch(() => {});
    await v.write('DeleteServer', { server: srv.id });
  }
});

test("Core keeps a scan finding's link only when it is http(s), whatever the agent sent", async () => {
  ctl ??= await recordingAgent({ SX4_AG: AG_SECRET });
  if (!(await serverState('sx4-adm-srv'))) await v.write('CreateServer', { name: 'sx4-adm-srv', config: { address: ctl.url } });
  assert.equal((await waitServer('sx4-adm-srv', (s) => s?.state === 'Ok'))?.state, 'Ok');
  const log = { stage: 'Scan', command: 'trivy', stdout: '', stderr: '', success: true, start_ts: Date.now(), end_ts: Date.now() };
  ctl.override['image.scan'] = () => ({
    image: 'busybox:1.37',
    scanner: 'aquasec/trivy:0.77.0',
    counts: { CRITICAL: 0, HIGH: 2, MEDIUM: 0, LOW: 0, UNKNOWN: 0 },
    truncated: false,
    logs: [log],
    findings: [
      { id: 'CVE-2026-0001', pkg: 'x', installed: '1', severity: 'HIGH', url: 'javascript:alert(document.cookie)' },
      { id: 'CVE-2026-0002', pkg: 'y', installed: '1', severity: 'HIGH', url: 'https://avd.aquasec.com/nvd/cve-2026-0002' },
    ],
  });
  try {
    const u = await v.run('ScanImage', { server: 'sx4-adm-srv', image: 'busybox:1.37' });
    assert.ok(u.success, v.logsOf(u));
    const scan = await v.read('GetImageScan', { server: 'sx4-adm-srv', image: 'busybox:1.37' });
    assert.equal(scan.findings.find((f: any) => f.id === 'CVE-2026-0001').url, undefined, 'a javascript: link was kept');
    assert.equal(scan.findings.find((f: any) => f.id === 'CVE-2026-0002').url, 'https://avd.aquasec.com/nvd/cve-2026-0002');
  } finally {
    delete ctl.override['image.scan'];
  }
});

test('the S3 upload never follows a redirect with the database', async () => {
  s3Sink.length = 0;
  const u = await v.run('BackupCoreDatabase', {});
  assert.match(v.logsOf(u), /redirect/);
  assert.deepEqual(s3Sink, [], 'the database was sent on to where the redirect pointed');
});

test('/openapi.json does not say which source file registers each call', async () => {
  const doc = await fetch(`${v.url}/openapi.json`).then((r) => r.text());
  assert.ok(doc.length > 1000);
  assert.ok(!doc.includes('x-source') && !doc.includes('packages/core/src'), 'the public document names source files');
});

test('image events are looked up once per server and image, and a flood of distinct ones is bounded', async () => {
  const { coalesce } = (await import('@vigil/shared')) as any;
  const calls: string[] = [];
  const f = coalesce(50, (k: string) => calls.push(k), 3);
  for (let i = 0; i < 1000; i++) f('srv\u0000busybox');
  for (const k of ['a', 'b', 'c', 'd']) f(k);
  await sleep(150);
  assert.deepEqual(calls.sort(), ['a', 'b', 'srv\u0000busybox']);
  f('srv\u0000busybox');
  await sleep(100);
  assert.equal(calls.length, 4, 'a key is looked up again once its window has passed');
});

test('the agent cuts off a peer whose handshake fails', async () => {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), 'sx4-l9-'));
  const a = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_PORT: String(port),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_ROOT_DIR: dir,
      VIGIL_CORE_ADDRESS: '',
    },
    stdio: 'ignore',
  });
  try {
    for (
      let i = 0;
      i < 100 &&
      !(await fetch(`http://127.0.0.1:${port}/health`).then(
        (r) => r.ok,
        () => false,
      ));
      i++
    )
      await sleep(100);
    const { PROTOCOL_VERSION } = await import('@vigil/shared');
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await once(ws, 'open');
    ws.send(
      JSON.stringify({
        t: 'hello',
        role: 'core',
        pub: 'sx4',
        nonce: randomBytes(32).toString('base64'),
        eph: 'sx4',
        version: '0',
        protocol: PROTOCOL_VERSION,
      }),
    );
    await once(ws, 'message');
    // a peer that proved nothing says no; the agent must not keep reading from it
    ws.send(JSON.stringify({ t: 'reject', reason: 'sx4' }));
    const closed = await Promise.race([once(ws, 'close').then(() => true), sleep(3000).then(() => false)]);
    if (!closed) ws.terminate();
    assert.ok(closed, 'the agent kept the socket of a failed handshake open');
  } finally {
    a.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a swarm app's env file stays plain (docker stack reads it literally), its compose file escaped", async (t) => {
  if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
  const swarm = await v.write('CreateSwarm', { name: 'sx4-m1-swarm', config: { server_ids: ['local'] } });
  const file =
    'services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    env_file: .env\n    environment:\n      B: "${{ secrets.SX4CORE }}"\n';
  const s = await v.write('CreateApp', {
    name: `sx4-m1s${RUN}`,
    config: { server_id: 'local', swarm_id: swarm.id, verify_s: SWARM_VERIFY_S, compose: file, environment: 'D=${{ secrets.SX4CORE }}\n' },
  });
  try {
    const u = await v.run('DeployApp', { app: s.id });
    assert.ok(u.success, v.logsOf(u));
    let envOf: string[] = [];
    for (let i = 0; i < 60 && !envOf.length; i++) {
      const id = docker('ps', '-q', '--filter', `label=com.docker.stack.namespace=sx4-m1s${RUN}`).trim().split('\n')[0];
      if (id) envOf = JSON.parse(docker('inspect', '-f', '{{json .Config.Env}}', id) || '[]');
      else await sleep(500);
    }
    assert.ok(envOf.includes(`B=${CORE_SECRET}`) && envOf.includes(`D=${CORE_SECRET}`), JSON.stringify(envOf));
    assert.ok(!JSON.stringify(u).includes('ecretValue9'), v.logsOf(u));
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
    await v.write('DeleteSwarm', { swarm: swarm.id }).catch(() => {});
  }
});

test("a managed sync's committed YAML shows its readers no secret, no endpoint and no scoped value of a server they cannot read", async () => {
  const srv = await v.write('CreateServer', { name: 'sx4-l5m-srv', config: { address: 'ws://127.0.0.1:9' } });
  const al = await v.write('CreateNotificationChannel', {
    name: 'sx4-l5m-alert',
    config: {
      enabled: false,
      endpoint: { type: 'Ntfy', params: { url: 'https://ntfy.example/sx4-l5m-topic', token: 'tk_sx4_l5m_token' } },
    },
  });
  await v.write('CreateSecret', { name: 'SX4_L5M_SECRET', value: 'sx4-l5m-secret-value', is_secret: true }).catch(() => {});
  await v.write('CreateSecret', { name: 'SX4_L5M', value: 'sx4-l5m-global', is_secret: false }).catch(() => {});
  await v.write('SetSecrets', { target: { type: 'Server', id: srv.id }, changes: [{ name: 'SX4_L5M', value: 'sx4-l5m-scoped-value' }] });
  const sync = await v.write('CreateBlueprint', {
    name: 'sx4-l5m-sync',
    config: { managed: true, include_secrets: true, webhook_secret: 'sx4-l5m-hook' },
  });
  try {
    await v.run('SaveToBlueprint', { blueprint: sync.id });
    // commit-back never writes a secret, not even into the admin's own view: a secret variable's value is left out
    // (read back, the stored one is kept), an endpoint's token is ********; a plain scoped value is written
    const file = (await v.read('GetBlueprint', { blueprint: sync.id })).config.file_contents as string;
    for (const x of ['sx4-l5m-secret-value', 'tk_sx4_l5m_token', 'sx4-l5m-hook']) assert.ok(!file.includes(x), `${x} was committed`);
    assert.match(file, /^kind: Secret\nname: SX4_L5M_SECRET$/m);
    assert.match(file, /sx4-l5m-scoped-value/);
    const rd = await reader('sx4-l5m-rd');
    await grantTo(rd.id, 'Blueprint', sync.id, 'View');
    const ups = await rd.as.read<any>('ListActivity', { target: { type: 'Blueprint', id: sync.id } });
    const list = Array.isArray(ups) ? ups : (ups.updates ?? []);
    assert.ok(list.length > 0, "the reader sees the sync's updates (or the check below proves nothing)");
    const full = await Promise.all(list.map((u: any) => rd.as.read('GetRun', { id: u.id })));
    const shown = JSON.stringify([
      await rd.as.read('GetBlueprint', { blueprint: sync.id }),
      await rd.as.read('GetBlueprintFiles', { blueprint: sync.id }),
      full,
    ]);
    for (const x of ['sx4-l5m-secret-value', 'sx4-l5m-scoped-value', 'tk_sx4_l5m_token', 'sx4-l5m-topic', 'sx4-l5m-hook']) {
      const at = shown.indexOf(x);
      assert.ok(at < 0, `${x} reached a reader of the sync: …${shown.slice(Math.max(0, at - 400), at + 60)}`);
    }
    assert.match(shown, /sx4-l5m-global/);
  } finally {
    await v.write('DeleteBlueprint', { blueprint: sync.id }).catch(() => {});
    await v.write('DeleteNotificationChannel', { channel: al.id }).catch(() => {});
    for (const n of ['SX4_L5M', 'SX4_L5M_SECRET']) await v.write('DeleteSecret', { name: n }).catch(() => {});
    await v.write('DeleteServer', { server: srv.id }).catch(() => {});
  }
});

test('an onboarding key lands an agent only in a server an admin set up, never in a name a non-admin made first', async () => {
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const trap = await mal.write('CreateServer', { name: 'sx4-edge', config: { address: '' } });
  const ours = await v.write('CreateServer', { name: 'sx4-edge-adm', config: { address: '' } });
  const key = await v.write('CreateOnboardingKey', { name: 'sx4-edge-key', tags: [] });
  const dirs: string[] = [];
  const procs: ChildProcess[] = [];
  const dialIn = (name: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'sx4-edge-'));
    dirs.push(dir);
    procs.push(
      spawn(agentBin(), [], {
        cwd: ROOT,
        env: {
          ...process.env,
          DOCKER_HOST: DIND,
          VIGIL_ROOT_DIR: dir,
          VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
          VIGIL_ONBOARDING_KEY: key.key,
          VIGIL_CONNECT_AS: name,
        },
        stdio: 'ignore',
      }),
    );
  };
  try {
    // the admin's agent, told to connect as the name the attacker made first
    dialIn('sx4-edge');
    // and one for the admin's own record (the control: claiming works where an admin set it up)
    dialIn('sx4-edge-adm');
    assert.equal((await waitServer('sx4-edge-adm', (s) => s?.state === 'Ok'))?.state, 'Ok');
    await sleep(2000);
    assert.notEqual((await serverState('sx4-edge'))?.state, 'Ok', "an admin's agent landed in a server a non-admin made");
    assert.ok(!(await v.read('GetServer', { server: trap.id })).config.public_key, "the agent's key was pinned on the attacker's record");
  } finally {
    for (const p of procs) p.kill();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    for (const id of [trap.id, ours.id]) await v.write('DeleteServer', { server: id }).catch(() => {});
  }
});

test("a key rotation pins only a key the agent proves it holds (never another server's, never the next host's)", async () => {
  const { generateIdentity, signRotation } = await import('@vigil/shared/node/keys');
  ctl ??= await recordingAgent({ SX4_AG: AG_SECRET });
  if (!(await serverState('sx4-adm-srv'))) await v.write('CreateServer', { name: 'sx4-adm-srv', config: { address: ctl.url } });
  assert.equal((await waitServer('sx4-adm-srv', (s) => s?.state === 'Ok'))?.state, 'Ok');
  const victimKey = (await v.read('GetAgentInformation', { server: 'sx4-adm-srv' })).public_key;
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  // the attacker's own agent, which will answer a rotation with whatever key it likes
  const own = await recordingAgent();
  const mine = await mal.write('CreateServer', { name: 'sx5-own', config: { address: own.url, rotate_keys: true } });
  try {
    assert.equal((await waitServer('sx5-own', (s) => s?.state === 'Ok'))?.state, 'Ok');
    const pinned = async () => (await v.read('GetServer', { server: mine.id })).config.public_key;
    const before = await pinned();
    own.override['keys.propose'] = () => ({ public_key: victimKey, proof: 'AAAA' });
    await assert.rejects(mal.write('RotateServerKeys', { server: mine.id }), /502.*did not prove/);
    assert.equal(await pinned(), before);
    // the daily rotation takes the same answer from every agent: refused for that server, the rest go on (the victim
    // may rotate first in the same run: the attacker answers its key as it stands at that moment)
    own.override['keys.propose'] = async () => ({
      public_key: (await v.read('GetAgentInformation', { server: 'sx4-adm-srv' })).public_key,
      proof: 'AAAA',
    });
    const all = await v.run('RotateAllServerKeys', {});
    assert.match(v.logsOf(all), /sx5-own[\s\S]*did not prove/);
    assert.equal(await pinned(), before);
    // the key of a host an admin is about to onboard (pinned nowhere yet) is not pinned without its private
    // key: no proof, a proof by another key, a proof of another challenge (replayed), or no key at all
    const next = generateIdentity();
    const other = generateIdentity();
    for (const answer of [
      () => ({ public_key: next.pub }),
      (p: { challenge: string }) => ({ public_key: next.pub, proof: signRotation(other, p.challenge) }),
      () => ({ public_key: next.pub, proof: signRotation(next, `${mine.id}:an-old-challenge`) }),
      () => ({ public_key: 'not a key', proof: 'AAAA' }),
    ]) {
      own.override['keys.propose'] = answer as never;
      await assert.rejects(mal.write('RotateServerKeys', { server: mine.id }), /502.*did not prove/);
      assert.equal(await pinned(), before, 'an unproven key was pinned');
    }
  } finally {
    own.override = {};
    await v.write('DeleteServer', { server: mine.id }).catch(() => {});
  }
  // the control: a Write user moves a server whose key its agent proved
  const own2 = await recordingAgent();
  const proven = await mal.write('CreateServer', { name: 'sx5-proven', config: { address: own2.url } });
  try {
    await waitServer('sx5-proven', (s) => s?.state === 'Ok');
    await waitServer('sx5-proven', (s) => s?.info?.public_key_seen && s.info.public_key_seen === s.config?.public_key, 5_000).catch(
      () => undefined,
    );
    const g = await v.read('GetServer', { server: proven.id });
    assert.equal(g.info.public_key_seen, g.config.public_key, 'the handshake proved the key');
    const moved = await mal.write('UpdateServer', { server: proven.id, config: { address: 'ws://127.0.0.1:8' } });
    assert.equal(moved.config.address, 'ws://127.0.0.1:8');
  } finally {
    await v.write('DeleteServer', { server: proven.id }).catch(() => {});
  }
});

test('an agent an admin onboards never lands in a record a non-admin pinned its key on first', async () => {
  const { loadOrCreateIdentity } = await import('@vigil/shared/node/keys');
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const dir = mkdtempSync(join(tmpdir(), 'sx5-m1-'));
  // the new agent's key, known before it ever connects (it is printed at start and passed around to be pinned)
  const pub = loadOrCreateIdentity(join(dir, 'keys'), 'agent.pem').pub;
  const squat = await mal.write('CreateServer', { name: 'sx5-claim', config: { public_key: pub } });
  const key = await v.write('CreateOnboardingKey', { name: 'sx5-m1-key', tags: [] });
  const proc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_ROOT_DIR: dir,
      VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
      VIGIL_ONBOARDING_KEY: key.key,
      VIGIL_CONNECT_AS: 'sx5-prod',
    },
    stdio: 'ignore',
  });
  try {
    await sleep(5000);
    assert.notEqual((await serverState('sx5-claim'))?.state, 'Ok', "the admin's agent landed in the non-admin's record");
    assert.ok(!(await serverState('sx5-prod')), 'nothing was made while the key is held elsewhere');
    // the admin removes the squatter's record: the agent comes in under the name it was given
    await v.write('DeleteServer', { server: squat.id });
    assert.equal((await waitServer('sx5-prod', (s) => s?.state === 'Ok', 40_000))?.state, 'Ok');
  } finally {
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
    for (const n of ['sx5-claim', 'sx5-prod']) {
      const s = await serverState(n);
      if (s) await v.write('DeleteServer', { server: s.id }).catch(() => {});
    }
  }
});

test("an admin's save of a server takes it back from a Write user (Core's tokens go there again)", async () => {
  const rd = await reader('sx5-l1-rd');
  const s = await v.write('CreateServer', { name: 'sx5-l1', config: { address: 'ws://127.0.0.1:9' } });
  try {
    await grantTo(rd.id, 'Server', s.id, 'Manage');
    await rd.as.write('UpdateServer', { server: s.id, config: { region: 'x' } });
    assert.equal((await v.read('GetServer', { server: s.id })).info.saved_by, rd.id);
    await v.write('UpdateServer', { server: s.id, config: { region: 'y' } });
    assert.notEqual((await v.read('GetServer', { server: s.id })).info.saved_by, rd.id, "the admin's save did not take the server back");
  } finally {
    await v.write('DeleteServer', { server: s.id }).catch(() => {});
  }
});

test('a secret with a quote is refused in a single-quoted env value (never cut in half), and its pieces are hidden', async () => {
  const { interpolateForCompose, secretForms } = await import('@vigil/shared');
  const vars = new Map([['SX5_Q', { value: "pre5ec'$tailPART77", is_secret: true }]]);
  assert.throws(
    () => interpolateForCompose("KQ='${{ secrets.SX5_Q }}'", vars, 'env'),
    (e: Error) => /\$\{\{ secrets\.SX5_Q \}\}/.test(e.message) && !e.message.includes('tailPART77'),
  );
  // any quoting is refused for such a secret in an env file (a double-quoted value leaked too)
  assert.throws(() => interpolateForCompose('KQ="${{ secrets.SX5_Q }}"', vars, 'env'), /\$\{\{ secrets\.SX5_Q \}\}/);
  assert.ok(secretForms("pre5ec'$tailPART77").includes('$tailPART77'));
  // through Core: the app deploy is refused with the variable's name, the value nowhere
  await v.write('CreateSecret', { name: 'SX5_Q', value: "pre5ec'$tailPART77", is_secret: true }).catch(() => {});
  const st = await v.write('CreateApp', {
    name: `${PFX}l2`,
    config: {
      server_id: 'local',
      compose: 'services:\n  a:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n',
      environment: "KQ='${{ secrets.SX5_Q }}'",
    },
  });
  try {
    const u = await v
      .execute('DeployApp', { app: st.id })
      .then((x: any) => v.waitUpdate(x.id))
      .catch((e: Error) => e);
    const text = u instanceof Error ? u.message : JSON.stringify(u);
    assert.ok(!text.includes('tailPART77'), 'a piece of the secret came back');
    assert.match(text, /SX5_Q/);
  } finally {
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
    await v.write('DeleteSecret', { name: 'SX5_Q' }).catch(() => {});
  }
});

test("an admin's edit or a sync never makes a non-admin's record one an onboarded agent lands in", async () => {
  const { loadOrCreateIdentity } = await import('@vigil/shared/node/keys');
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const dir = mkdtempSync(join(tmpdir(), 'sx6-h1-'));
  const pub = loadOrCreateIdentity(join(dir, 'keys'), 'agent.pem').pub;
  // by name: a record the non-admin made first, then touched by an admin
  const edge = await mal.write('CreateServer', { name: 'sx6-edge', config: {} });
  await v.write('UpdateServer', { server: edge.id, config: { region: 'admin-looked' } });
  // by key: the non-admin pinned the new agent's key first, then an admin edited that record too
  const claim = await mal.write('CreateServer', { name: 'sx6-claim', config: { public_key: pub } });
  await v.write('UpdateServer', { server: claim.id, config: { region: 'admin-looked' } });
  const key = await v.write('CreateOnboardingKey', { name: 'sx6-h1-key', tags: [] });
  const proc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_ROOT_DIR: dir,
      VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
      VIGIL_ONBOARDING_KEY: key.key,
      VIGIL_CONNECT_AS: 'sx6-edge',
    },
    stdio: 'ignore',
  });
  try {
    await sleep(5000);
    assert.notEqual((await serverState('sx6-claim'))?.state, 'Ok', 'the onboarded agent landed in the record whose key a non-admin pinned');
    assert.notEqual((await serverState('sx6-edge'))?.state, 'Ok', 'the onboarded agent landed in the record a non-admin made');
  } finally {
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
    for (const id of [edge.id, claim.id]) await v.write('DeleteServer', { server: id }).catch(() => {});
  }
  // a sync (the platform) applying to a non-admin's server does not take it over
  const mine = await mal.write('CreateServer', { name: 'sx6-sync-srv', config: {} });
  const sync = await v.write('CreateBlueprint', {
    name: 'sx6-sync',
    config: { file_contents: 'kind: Server\nname: sx6-sync-srv\nconfig:\n  region: from-the-sync\n' },
  });
  try {
    await grantTo(malId, 'Blueprint', sync.id, 'Operate');
    const u = await mal.execute('ApplyBlueprint', { blueprint: sync.id }).then((x: any) => v.waitUpdate(x.id));
    assert.ok(u.success, v.logsOf(u));
    const after = await v.read('GetServer', { server: mine.id });
    assert.equal(after.config.region, 'from-the-sync');
    assert.equal(after.info.saved_by, malId, 'the sync took the server over');
    assert.notEqual(after.info.created_by_admin, true);
  } finally {
    await v.write('DeleteBlueprint', { blueprint: sync.id }).catch(() => {});
    await v.write('DeleteServer', { server: mine.id }).catch(() => {});
  }
});

test('an onboarded agent reconnects after a Write user saved its server (the binding is a fact, not the last saver)', async () => {
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const dir = mkdtempSync(join(tmpdir(), 'sx6-m1-'));
  const key = await v.write('CreateOnboardingKey', { name: 'sx6-m1-key', tags: [] });
  const start = () =>
    spawn(agentBin(), [], {
      cwd: ROOT,
      env: {
        ...process.env,
        DOCKER_HOST: DIND,
        VIGIL_ROOT_DIR: dir,
        VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
        VIGIL_ONBOARDING_KEY: key.key,
        VIGIL_CONNECT_AS: 'sx6-host',
      },
      stdio: 'ignore',
    });
  let proc = start();
  try {
    const s = await waitServer('sx6-host', (x) => x?.state === 'Ok', 30_000);
    assert.equal(s?.state, 'Ok');
    await grantTo(malId, 'Server', s.id, 'Manage');
    await mal.write('UpdateServer', { server: s.id, config: { region: 'mal-was-here' } });
    proc.kill();
    await waitServer('sx6-host', (x) => x?.state !== 'Ok', 20_000);
    proc = start();
    assert.equal((await waitServer('sx6-host', (x) => x?.state === 'Ok', 40_000))?.state, 'Ok', 'the host was refused at its restart');
  } finally {
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
    const s = await serverState('sx6-host');
    if (s) await v.write('DeleteServer', { server: s.id }).catch(() => {});
  }
});

test('a secret compose would cut never goes into an env file; a whole single-quoted value takes " \\ and $ as they are', async () => {
  const { interpolateForCompose } = await import('@vigil/shared');
  for (const value of ["a'b", 'a"b', 'a\\b', 'a\nb']) {
    const vars = new Map([['SX6_S', { value, is_secret: true }]]);
    // a whole single-quoted value is read as it is: only a single quote or a line break is refused there
    const lines = /['\n]/.test(value)
      ? ['K=${{ secrets.SX6_S }}', "K='${{ secrets.SX6_S }}'", 'K="${{ secrets.SX6_S }}"', "K='x\n${{ secrets.SX6_S }}'"]
      : // (alone on its line and unquoted it is put in single quotes: value-escaping.test.ts)
        ['K=x${{ secrets.SX6_S }}', 'K="${{ secrets.SX6_S }}"', "K='x\n${{ secrets.SX6_S }}'", "K='${{ secrets.SX6_S }}' # note"];
    for (const line of lines) {
      assert.throws(
        () => interpolateForCompose(line, vars, 'env'),
        (e: Error) => /\$\{\{ secrets\.SX6_S \}\}/.test(e.message) && !e.message.includes(value),
        `${JSON.stringify(value)} in ${JSON.stringify(line)}`,
      );
    }
  }
  const one = (value: string) =>
    interpolateForCompose("K='${{ secrets.SX7_S }}'", new Map([['SX7_S', { value, is_secret: true }]]), 'env').text;
  assert.equal(one('pa"ss\\wo$rd'), "K='pa\"ss\\wo$rd'");
  // a backslash right before the closing quote would escape it (compose reads \' as a quote and runs on)
  assert.throws(() => one('ends-with\\'), /\$\{\{ secrets\.SX7_S \}\}/);
  // the refusal says how to write it
  assert.throws(
    () => interpolateForCompose('K=x${{ secrets.SX7_S }}', new Map([['SX7_S', { value: 'a"b', is_secret: true }]]), 'env'),
    /single quotes/,
  );
  // a plain value with a quote beside the secret ends the quoting early: then the line is not whole, and refused
  const both = new Map([
    ['SX7_P', { value: "it's", is_secret: false }],
    ['SX7_S', { value: 'pa\\ss"x', is_secret: true }],
  ]);
  assert.throws(
    () => interpolateForCompose("K='${{ secrets.SX7_P }}${{ secrets.SX7_S }}'", both, 'env'),
    (e: Error) => /\$\{\{ secrets\.SX7_S \}\}/.test(e.message) && !e.message.includes('pa\\ss'),
  );
  // a line inside another value's open quotes is not a line of its own
  const mixed = new Map([['SX8_S', { value: 'q"x\\y$z-sx8-m1xed', is_secret: true }]]);
  for (const env of ['A="first\nK=\'${{ secrets.SX8_S }}\'\nlast"', "A='first\nK='${{ secrets.SX8_S }}'\nlast'"])
    assert.throws(() => interpolateForCompose(env, mixed, 'env'), /\$\{\{ secrets\.SX8_S \}\}/, env);
  assert.equal(interpolateForCompose('A="one"\nK=\'${{ secrets.SX8_S }}\'', mixed, 'env').text, 'A="one"\nK=\'q"x\\y$z-sx8-m1xed\'');
  const { redact, secretForms } = await import('@vigil/shared');
  // after a line that is not plainly whole, no line is trusted (compose reads on where Vigil saw a close)
  const dollar = new Map([
    ['SX9_S', { value: 'do$llar-sx9', is_secret: true }],
    ['SX9_NL', { value: 'a"\nB="b', is_secret: false }],
  ]);
  const quote = new Map([
    ['SX9_S', { value: 'q"x\\y', is_secret: true }],
    ['SX9_NL', { value: 'a"\nB="b', is_secret: false }],
  ]);
  for (const P of ['1A="open', 'Ä="open', 'A[0]="open', '="open', 'A="x" B="open', 'A="${{ secrets.SX9_NL }}', 'A="x" tail "', 'A="a""b']) {
    const env = `${P}\nK='\${{ secrets.SX9_S }}'`;
    // refused rather than written with `$$` (which would be wrong if compose reads the value literally)
    // a plain value with a line break is itself refused now, before anything is written (it names that value)
    if (P.includes('SX9_NL')) {
      for (const vars of [dollar, quote])
        assert.throws(
          () => interpolateForCompose(env, vars, 'env'),
          (e: Error) => /\$\{\{ secrets\.SX9_NL \}\}.*line break/.test(e.message) && !e.message.includes('B="b'),
          P,
        );
      continue;
    }
    assert.throws(() => interpolateForCompose(env, dollar, 'env'), /contains a \$/, P);
    assert.throws(() => interpolateForCompose(env, quote, 'env'), /\$\{\{ secrets\.SX9_S \}\}/, P);
  }
  for (const P of ['A="one"', '# a comment', 'A=plain"q', 'A: "x" # c'])
    assert.equal(interpolateForCompose(`${P}\nK='\${{ secrets.SX9_S }}'`, quote, 'env').text.split('\n').pop(), "K='q\"x\\y'", P);
  // what compose prints Go-quoted is hidden too
  assert.equal(redact('in variable name "ab\\u00a0cd-sx9-t4il\'"', secretForms('q"ab\u00a0cd-sx9-t4il')), 'in variable name "«secret»\'"');
  assert.equal(redact('name "ab\\x7fcd-sx9-t4il"', secretForms('q"ab\x7fcd-sx9-t4il')), 'name "«secret»"');
  // compose's own white space around the separator (U+0085 among it), and an odd first character, are not
  // trusted; a $ secret in single quotes after such a line is refused, never written either way
  for (const P of ['A=\u0085"open', "A=\u0085'open", 'A:\u0085"open', 'A= \u0085"open', 'export A=\u0085"open', 'A=\u3000"x"']) {
    assert.throws(() => interpolateForCompose(`${P}\nK='\${{ secrets.SX9_S }}'`, dollar, 'env'), /contains a \$/, JSON.stringify(P));
  }
  assert.equal(interpolateForCompose("K=\u3000'${{ secrets.SX9_S }}'", dollar, 'env').text, "K=\u3000'do$$llar-sx9'");
  // a secret after the closing quote is outside it: escaped (and refused if it holds a quote)
  assert.equal(interpolateForCompose("K='a' B=${{ secrets.SX9_S }}", dollar, 'env').text, "K='a' B=do$$llar-sx9");
  assert.throws(() => interpolateForCompose("K='a' B=${{ secrets.SX9_S }}", quote, 'env'), /\$\{\{ secrets\.SX9_S \}\}/);
  // ordinary values of any script keep the file trusted; where it is not, a $ secret in single quotes is
  // refused (never silently `$$`)
  for (const P of ['A=Über', 'A=🚀', 'A=日本', '\u00a0A=x'])
    assert.equal(
      interpolateForCompose(`${P}\nK='\${{ secrets.SX9_S }}'`, dollar, 'env').text.split('\n').pop(),
      "K='do$llar-sx9'",
      JSON.stringify(P),
    );
  for (const P of ['1A="open', 'A="x"\ufeff'])
    assert.throws(() => interpolateForCompose(`${P}\nK='\${{ secrets.SX9_S }}'`, dollar, 'env'), /contains a \$/, JSON.stringify(P));
  // a character Go escapes by its own tables still leaves no piece of the secret
  assert.equal(redact('name "ab\\U0001fae9cd-sx10-t4il\'"', secretForms('q"ab\u{1FAE9}cd-sx10-t4il')), 'name "ab\\U0001fae9«secret»\'"');
  assert.equal(redact('in variable name "x\\\\y$z-sx8-m1xed\'"', secretForms('q"x\\y$z-sx8-m1xed')), 'in variable name "«secret»\'"');
  // a plain secret and a $ still go in (escaped)
  assert.equal(
    interpolateForCompose('K=${{ secrets.SX6_P }}', new Map([['SX6_P', { value: 'pl$ain', is_secret: true }]]), 'env').text,
    'K=pl$$ain',
  );
});

test("a rotated key is proven by the agent's signed answer at once (no reconnect), and a Write user may move the server again", async () => {
  const own = await recordingAgent();
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const mine = await mal.write('CreateServer', { name: 'sx6-rot', config: { address: own.url } });
  try {
    await waitServer('sx6-rot', (s) => s?.state === 'Ok');
    const since = (await v.read('GetServer', { server: mine.id })).info;
    const r = await mal.write('RotateServerKeys', { server: mine.id });
    const g = await v.read('GetServer', { server: mine.id });
    assert.equal(g.config.public_key, r.public_key);
    assert.equal(g.info.public_key_seen, r.public_key, 'the rotated key was not proven by the signed answer');
    assert.notEqual(since.public_key_seen, r.public_key);
    // the connection was not cut: the agent answers at once, and keeps answering
    for (let i = 0; i < 6; i++) {
      assert.ok((await v.read('GetAgentInformation', { server: mine.id })).public_key, 'the agent stopped answering after the rotation');
      await sleep(250);
    }
    const moved = await mal.write('UpdateServer', { server: mine.id, config: { address: 'ws://127.0.0.1:8' } });
    assert.equal(moved.config.address, 'ws://127.0.0.1:8');
  } finally {
    await v.write('DeleteServer', { server: mine.id }).catch(() => {});
  }
});

test("a sync never sets the key or address of a non-admin's server; on an admin's it binds the key as before", async () => {
  const { loadOrCreateIdentity } = await import('@vigil/shared/node/keys');
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const dir = mkdtempSync(join(tmpdir(), 'sx7-h1-'));
  const pub = loadOrCreateIdentity(join(dir, 'keys'), 'agent.pem').pub;
  const adminPub = loadOrCreateIdentity(join(dir, 'keys2'), 'agent.pem').pub;
  const mine = await mal.write('CreateServer', { name: 'sx7-prod3', config: {} });
  const theirs = await v.write('CreateServer', { name: 'sx7-adm3', config: {} });
  const decl = (name: string, k: string) => `kind: Server\nname: ${name}\nconfig:\n  public_key: ${JSON.stringify(k)}\n`;
  const sync = await v.write('CreateBlueprint', {
    name: 'sx7-sync',
    config: { file_contents: decl('sx7-prod3', pub) + '---\n' + decl('sx7-adm3', adminPub) },
  });
  const key = await v.write('CreateOnboardingKey', { name: 'sx7-h1-key', tags: [] });
  let proc: ChildProcess | undefined;
  try {
    await grantTo(malId, 'Blueprint', sync.id, 'Operate');
    const u = await mal.execute('ApplyBlueprint', { blueprint: sync.id }).then((x: any) => v.waitUpdate(x.id));
    assert.match(v.logsOf(u), /does not set the agent key or address of sx7-prod3/, v.logsOf(u));
    const after = await v.read('GetServer', { server: mine.id });
    assert.equal(after.config.public_key, '', "the sync pinned a key on the non-admin's record");
    assert.notEqual(after.info.key_bound_by_admin, true, "the sync bound a key on the non-admin's record");
    // an admin's record: the sync's key is the admin's binding, as before
    const adm = await v.read('GetServer', { server: theirs.id });
    assert.equal(adm.config.public_key, adminPub);
    assert.equal(adm.info.key_bound_by_admin, true);
    // the agent an admin onboards as that name does not land in the non-admin's record
    proc = spawn(agentBin(), [], {
      cwd: ROOT,
      env: {
        ...process.env,
        DOCKER_HOST: DIND,
        VIGIL_ROOT_DIR: dir,
        VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
        VIGIL_ONBOARDING_KEY: key.key,
        VIGIL_CONNECT_AS: 'sx7-prod3',
      },
      stdio: 'ignore',
    });
    await sleep(5000);
    assert.notEqual((await serverState('sx7-prod3'))?.state, 'Ok', "the onboarded host landed in the non-admin's record");
  } finally {
    proc?.kill();
    rmSync(dir, { recursive: true, force: true });
    await v.write('DeleteBlueprint', { blueprint: sync.id }).catch(() => {});
    for (const id of [mine.id, theirs.id]) await v.write('DeleteServer', { server: id }).catch(() => {});
  }
});

test("a respelt key keeps the binding (the host reconnects); a Write user never renames an admin's waiting server", async () => {
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const dir = mkdtempSync(join(tmpdir(), 'sx7-m3-'));
  const key = await v.write('CreateOnboardingKey', { name: 'sx7-m3-key', tags: [] });
  const start = () =>
    spawn(agentBin(), [], {
      cwd: ROOT,
      env: {
        ...process.env,
        DOCKER_HOST: DIND,
        VIGIL_ROOT_DIR: dir,
        VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
        VIGIL_ONBOARDING_KEY: key.key,
        VIGIL_CONNECT_AS: 'sx7-host',
      },
      stdio: 'ignore',
    });
  let proc = start();
  const spare = await v.write('CreateServer', { name: 'sx7-spare', config: {} });
  const own = await mal.write('CreateServer', { name: 'sx7-own-spare', config: {} });
  try {
    const s = await waitServer('sx7-host', (x) => x?.state === 'Ok', 30_000);
    assert.equal(s?.state, 'Ok');
    await grantTo(malId, 'Server', s.id, 'Manage');
    const pinned = (await v.read('GetServer', { server: s.id })).config.public_key;
    await mal.write('UpdateServer', { server: s.id, config: { public_key: `${pinned}\n` } });
    const g = await v.read('GetServer', { server: s.id });
    assert.equal(g.info.key_bound_by_admin, true, 'a respelt key unbound the server');
    assert.equal(g.config.public_key, pinned, 'the key is stored trimmed');
    proc.kill();
    await waitServer('sx7-host', (x) => x?.state !== 'Ok', 20_000);
    proc = start();
    assert.equal((await waitServer('sx7-host', (x) => x?.state === 'Ok', 40_000))?.state, 'Ok', 'the host was refused at its restart');
    // an admin's server waiting for its agent is not renamed by a Write user into the name an agent onboards as
    await grantTo(malId, 'Server', spare.id, 'Manage', ['Terminal']);
    await assert.rejects(mal.write('RenameServer', { server: spare.id, name: 'sx7-prod9' }), /403.*Only admins can rename/);
    // text that is not a key is no key: refused, so it cannot make the server look pinned (then rename, repoint, clear)
    await assert.rejects(mal.write('UpdateServer', { server: spare.id, config: { public_key: '!!!' } }), /400.*not an agent key/);
    await assert.rejects(v.write('UpdateServer', { server: spare.id, config: { public_key: '!!!' } }), /400.*not an agent key/);
    await assert.rejects(v.write('UpdateServerPublicKey', { server: spare.id, public_key: '!!!' }), /400.*not an agent key/);
    await assert.rejects(
      mal.write('UpdateServer', { server: spare.id, config: { address: 'ws://127.0.0.1:9' } }),
      /403.*no agent key is pinned/,
    );
    assert.equal((await v.read('GetServer', { server: spare.id })).config.public_key, '');
    // their own record, and an admin, still rename
    assert.equal((await mal.write('RenameServer', { server: own.id, name: 'sx7-own-renamed' })).name, 'sx7-own-renamed');
    assert.equal((await v.write('RenameServer', { server: spare.id, name: 'sx7-spare-2' })).name, 'sx7-spare-2');
    // a name never carries control characters
    await assert.rejects(mal.write('CreateServer', { name: 'sx7-\x1b]0;title\x07-esc', config: {} }), /400.*control characters/);
  } finally {
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
    const s = await serverState('sx7-host');
    if (s) await v.write('DeleteServer', { server: s.id }).catch(() => {});
    for (const id of [spare.id, own.id]) await v.write('DeleteServer', { server: id }).catch(() => {});
  }
});

test('the upgrade takes the origin facts from the evidence (creator grant, onboarding), never from the last saver', async () => {
  const c2 = await startCore({ port: 9194, keep: true });
  const port = c2.port;
  const dir = mkdtempSync(join(tmpdir(), 'sx7-m2-'));
  let agentProc: ChildProcess | undefined;
  let proc: ChildProcess | undefined;
  try {
    await c2.as('sx7-mal', 'sx7-mal-password-1');
    const mid = (await c2.read<any[]>('ListUsers')).find((u) => u.username === 'sx7-mal').id;
    await c2.write('UpdateUserCreateRights', { user: mid, enabled: true, create_servers: true });
    const m = await c2.as('sx7-mal', 'sx7-mal-password-1');
    // a squatter's record an admin then saved, and an onboarded host a Write user then saved
    const squat = await m.write('CreateServer', { name: 'sx7-bf-squat', config: {} });
    await c2.write('UpdateServer', { server: squat.id, config: { region: 'admin-looked' } });
    const key = await c2.write('CreateOnboardingKey', { name: 'sx7-m2-key', tags: [] });
    agentProc = spawn(agentBin(), [], {
      cwd: ROOT,
      env: {
        ...process.env,
        DOCKER_HOST: DIND,
        VIGIL_ROOT_DIR: dir,
        VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${port}`,
        VIGIL_ONBOARDING_KEY: key.key,
        VIGIL_CONNECT_AS: 'sx7-bf-host',
      },
      stdio: 'ignore',
    });
    let host: any;
    for (let i = 0; i < 100 && host?.state !== 'Ok'; i++) {
      await sleep(300);
      host = (await c2.read<any[]>('ListServers')).find((x) => x.name === 'sx7-bf-host');
    }
    assert.equal(host?.state, 'Ok');
    await c2.write('GrantOnResource', {
      user_target: { type: 'User', id: mid },
      resource_target: { type: 'Server', id: host.id },
      permission: { level: 'Manage', specific: [] },
    });
    await m.write('UpdateServer', { server: host.id, config: { region: 'mal-saved-last' } });
    agentProc.kill();
    await c2.stop();
    if (c2.proc.exitCode === null) await once(c2.proc, 'exit');
    // a store from before the facts were kept
    const db = new DatabaseSync(join(c2.dataDir, 'vigil.db'));
    db.prepare(
      "UPDATE resources SET info = json_remove(info, '$.created_by_admin', '$.address_by_admin', '$.key_bound_by_admin') WHERE type = 'Server'",
    ).run();
    db.close();
    proc = spawn(process.execPath, [join(ROOT, 'packages/core/src/main.ts')], {
      cwd: ROOT,
      env: {
        ...process.env,
        DOCKER_HOST: DIND,
        VIGIL_DATA_DIR: c2.dataDir,
        VIGIL_PORT: String(port),
        VIGIL_BIND: '127.0.0.1',
        VIGIL_PUBLIC_URL: `http://127.0.0.1:${port}`,
        VIGIL_MONITORING_INTERVAL_S: '2',
        VIGIL_LOCAL_SERVER_NAME: 'local',
      },
      stdio: 'ignore',
    });
    for (
      let i = 0;
      i < 100 &&
      !(await fetch(`http://127.0.0.1:${port}/health`).then(
        (r) => r.ok,
        () => false,
      ));
      i++
    )
      await sleep(100);
    const login = await fetch(`http://127.0.0.1:${port}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const get = async (id: string) =>
      (await (
        await fetch(`http://127.0.0.1:${port}/api/v1/GetServer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ server: id }),
        })
      ).json()) as any;
    const sq = await get(squat.id);
    assert.equal(sq.info.created_by_admin, false, "the squatter's record became admin-made at the upgrade");
    assert.equal(sq.info.address_by_admin, false);
    const h = await get(host.id);
    assert.equal(h.info.created_by_admin, true, 'the onboarded host lost its origin at the upgrade');
    assert.equal(h.info.key_bound_by_admin, true, 'the onboarded host would be refused at its next reconnect');
  } finally {
    agentProc?.kill();
    proc?.kill();
    if (proc && proc.exitCode === null) await once(proc, 'exit').catch(() => {});
    await c2.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
    rmSync(c2.dataDir, { recursive: true, force: true });
  }
});

test('a secret an env file cannot hold refuses the deploy only; a deployed app is still stopped, read and destroyed', async () => {
  await v.write('CreateSecret', { name: 'SX7_BS', value: 'plain-sx7-w0rd', is_secret: true });
  const st = await v.write('CreateApp', {
    name: `${PFX}env`,
    config: {
      server_id: 'local',
      compose: 'services:\n  a:\n    image: busybox:1.37\n    command: ["sh","-c","sleep 3600"]\n',
      environment: 'K=${{ secrets.SX7_BS }}\n',
    },
  });
  const refusal = /cannot hold whole/;
  const running = () => docker('ps', '-q', '--filter', `label=com.docker.compose.project=${PFX}env`).trim();
  try {
    // deployed with a plain value; then the secret becomes one the env file cannot hold
    const first = await v.run('DeployApp', { app: st.id });
    assert.ok(first.success, v.logsOf(first));
    assert.ok(running(), 'the app did not start');
    await v.write('SetSecrets', { changes: [{ name: 'SX7_BS', value: "pa'ss\\-sx7-w0rd" }] });
    const dep = await v.run('DeployApp', { app: st.id });
    assert.ok(!dep.success && refusal.test(v.logsOf(dep) + JSON.stringify(dep)), v.logsOf(dep));
    const logs = await v.read('GetAppLog', { app: st.id, tail: 10 }).then(
      () => '',
      (e: Error) => e.message,
    );
    assert.ok(!refusal.test(logs), logs);
    for (const op of ['StopApp', 'DestroyApp']) {
      const u = await v.run(op, { app: st.id });
      assert.ok(u.success, `${op} failed: ${v.logsOf(u)}`);
    }
    assert.equal(running(), '', 'the containers outlived DestroyApp');
    assert.equal(
      docker('ps', '-aq', '--filter', `label=com.docker.compose.project=${PFX}env`).trim(),
      '',
      'the containers outlived DestroyApp',
    );
  } finally {
    await v.run('DestroyApp', { app: st.id }).catch(() => {});
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
    await v.write('DeleteSecret', { name: 'SX7_BS' }).catch(() => {});
  }
});

test('the CLI prints server text clean in every table and error (its own colours kept)', async () => {
  const esc = 'sx7-\x1b]0;sx7-title\x07\x1b[2K-esc';
  const fake = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/v1/ListApps')
        return res.end(
          JSON.stringify([
            {
              id: 's1',
              name: 'sx8-cli',
              state: 'Unknown',
              info: { repo: 'sx8/x\nsx8-forged-row  Running  sx8-made-up' },
              updated_at: Date.now(),
            },
          ]),
        );
      if (req.url === '/api/v1/ListActivity')
        return res.end(
          JSON.stringify([
            {
              id: 'u1',
              operation: `Deploy${esc}`,
              target: { type: 'Server', id: 's' },
              target_name: esc,
              operator: 'x',
              operator_name: esc,
              start_ts: Date.now(),
              end_ts: Date.now(),
              status: 'Complete',
              success: false,
              logs: [],
            },
          ]),
        );
      res.statusCode = 400;
      res.end(JSON.stringify({ error: `No server named ${esc}` }));
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  const cli = (args: string[]) =>
    new Promise<string>((resolve) => {
      const p = spawn(process.execPath, [join(ROOT, 'packages/cli/src/main.ts'), ...args], {
        cwd: ROOT,
        env: { ...process.env, VIGIL_URL: url, VIGIL_API_KEY: 'k', VIGIL_API_SECRET: 's', FORCE_COLOR: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('exit', () => resolve(out));
    });
  try {
    const ls = await cli(['ls', 'apps']);
    assert.ok(!ls.split('\n').some((l) => l.startsWith('sx8-forged-row')), `a line break in a cell forged a row: ${JSON.stringify(ls)}`);
    for (const args of [
      ['activity', '-n', '5'],
      ['ls', 'servers'],
    ]) {
      const out = await cli(args);
      const stray = out.replace(/\x1b\[[0-9;]*m/g, '');
      assert.ok(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(stray), `vigil ${args.join(' ')} printed control characters: ${JSON.stringify(out)}`);
      assert.match(out, /sx7-/);
    }
  } finally {
    fake.close();
  }
});

test('an agent older than key proofs is never asked to switch; a failed switch keeps the old key', async () => {
  const own = await recordingAgent();
  const s = await v.write('CreateServer', { name: 'sx8-old', config: { address: own.url } });
  try {
    await waitServer('sx8-old', (x) => x?.state === 'Ok');
    const pinned = async () => (await v.read('GetServer', { server: s.id })).config.public_key;
    const before = await pinned();
    // an agent from before key proofs: keys.rotate switches it, and it has no keys.propose
    let switched = false;
    own.override['keys.rotate'] = () => ((switched = true), { public_key: 'switched-without-proof' });
    own.override['keys.propose'] = () => {
      throw Object.assign(new Error('Unknown method keys.propose'), { code: 'unknown_method' });
    };
    await assert.rejects(v.write('RotateServerKeys', { server: s.id }), /409.*too old for key proofs/);
    assert.equal(switched, false, 'the old agent was told to switch keys');
    assert.equal(await pinned(), before);
    const all = await v.run('RotateAllServerKeys', {});
    assert.match(v.logsOf(all), /sx8-old[\s\S]*too old for key proofs/);
    assert.equal(switched, false, 'the daily rotation switched the old agent');
    // a proven key whose switch fails: Core goes back to the key the agent still holds
    own.override = {
      'keys.commit': () => {
        throw new Error('lost on the way');
      },
    };
    await assert.rejects(v.write('RotateServerKeys', { server: s.id }), /502.*refused to switch/);
    assert.equal(await pinned(), before, 'Core kept a key the agent never switched to');
    // and a whole rotation still works
    own.override = {};
    const r = await v.write('RotateServerKeys', { server: s.id });
    assert.equal(await pinned(), r.public_key);
    assert.ok((await v.read('GetAgentInformation', { server: s.id })).public_key);
  } finally {
    own.override = {};
    await v.write('DeleteServer', { server: s.id }).catch(() => {});
  }
});

test("a record a non-admin added is never bound by advice; a Write user never renames an admin's connecting server", async () => {
  const { loadOrCreateIdentity } = await import('@vigil/shared/node/keys');
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const dir = mkdtempSync(join(tmpdir(), 'sx8-m3-'));
  const pub = loadOrCreateIdentity(join(dir, 'keys'), 'agent.pem').pub;
  const squat = await mal.write('CreateServer', { name: 'sx8-squat', config: { public_key: pub } });
  const key = await v.write('CreateOnboardingKey', { name: 'sx8-m3-key', tags: [] });
  let out = '';
  const proc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_ROOT_DIR: dir,
      VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
      VIGIL_ONBOARDING_KEY: key.key,
      VIGIL_CONNECT_AS: 'sx8-newhost',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  try {
    for (let i = 0; i < 60 && !/sx8-squat/.test(out); i++) await sleep(250);
    // the advice for someone else's record is to remove it, never to bind or pin its key
    assert.match(out, /sx8-squat, which someone who is not an admin added\. Ask an admin to remove sx8-squat/, out.slice(-600));
    assert.doesNotMatch(out, /Pin again|Bind key/);
    // binding needs a record an admin set up; nothing is bound by the call
    await assert.rejects(v.write('BindServerKey', { server: squat.id }), /409.*not an admin/);
    assert.notEqual((await v.read('GetServer', { server: squat.id })).info.key_bound_by_admin, true);
    await assert.rejects(mal.write('BindServerKey', { server: squat.id }), /403/);
    await assert.rejects(mal.write('MarkServerSetUpByAdmin', { server: squat.id }), /403/);
    // an admin's own record with no key: nothing to bind
    const spare = await v.write('CreateServer', { name: 'sx8-spare', config: {} });
    await assert.rejects(v.write('BindServerKey', { server: spare.id }), /400.*no agent key/);
    await v.write('DeleteServer', { server: spare.id });
    // marking is an admin's deliberate act, recorded
    await v.write('MarkServerSetUpByAdmin', { server: squat.id });
    const marked = await v.read('GetServer', { server: squat.id });
    assert.equal(marked.info.created_by_admin, true);
    assert.equal(marked.info.key_bound_by_admin, true);
    assert.ok(
      (await v.read<any[]>('ListActivity', { target: { type: 'Server', id: squat.id } })).some(
        (u) => u.operation === 'MarkServerSetUpByAdmin',
      ),
    );
  } finally {
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
    await v.write('DeleteServer', { server: squat.id }).catch(() => {});
  }
  // an admin's server that connects to Core (no address), with its key pinned, is claimed by name by a privileged
  // onboarding key: a Write user does not rename it into the name an admin onboards next
  const dir2 = mkdtempSync(join(tmpdir(), 'sx8-l4-'));
  const k2 = await v.write('CreateOnboardingKey', { name: 'sx8-l4-key', tags: [] });
  const p2 = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_ROOT_DIR: dir2,
      VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
      VIGIL_ONBOARDING_KEY: k2.key,
      VIGIL_CONNECT_AS: 'sx8-p1',
    },
    stdio: 'ignore',
  });
  try {
    const s = await waitServer('sx8-p1', (x) => x?.state === 'Ok', 30_000);
    assert.equal(s?.state, 'Ok');
    await grantTo(malId, 'Server', s.id, 'Manage', ['Terminal']);
    await assert.rejects(mal.write('RenameServer', { server: s.id, name: 'sx8-prod7' }), /403.*Only admins can rename/);
    assert.equal((await v.write('RenameServer', { server: s.id, name: 'sx8-p1-renamed' })).name, 'sx8-p1-renamed');
    // invisible direction and format characters are not a name's
    for (const name of ['sx8-bidi-\u202Egnp.exe', 'sx8-zw\u200Bsp', 'sx8-ls\u2028x'])
      await assert.rejects(mal.write('CreateServer', { name, config: {} }), /400.*invisible/);
  } finally {
    p2.kill();
    rmSync(dir2, { recursive: true, force: true });
    for (const n of ['sx8-p1', 'sx8-p1-renamed']) {
      const x = await serverState(n);
      if (x) await v.write('DeleteServer', { server: x.id }).catch(() => {});
    }
  }
});

const reader_ = (name: string) => reader(name);
test('an app whose env can no longer be written still hides every secret it names from its readers', async () => {
  await v.write('CreateSecret', { name: 'SX8_S1', value: 's1-sx8-v4lue-keepme', is_secret: true });
  await v.write('CreateSecret', { name: 'SX8_S2', value: 'fine-sx8-second', is_secret: true });
  const st = await v.write('CreateApp', {
    name: `${PFX}redact`,
    config: {
      server_id: 'local',
      compose:
        'services:\n  a:\n    image: busybox:1.37\n    command: ["sh","-c","echo conn=$$S1 other=$$S2; sleep 3600"]\n    environment:\n      S1: ${S1}\n      S2: ${S2}\n',
      environment: 'S1=${{ secrets.SX8_S1 }}\nS2=${{ secrets.SX8_S2 }}\n',
    },
  });
  const reader = await (async () => {
    const r = await reader_('sx8-rd');
    await grantTo(r.id, 'App', st.id, 'View', ['Logs']);
    return r.as;
  })();
  try {
    const dep = await v.run('DeployApp', { app: st.id });
    assert.ok(dep.success, v.logsOf(dep));
    let log = '';
    for (let i = 0; i < 30 && !/conn=/.test(log); i++) {
      await sleep(500);
      log = JSON.stringify(await reader.read('GetAppLog', { app: st.id, tail: 20 }));
    }
    assert.match(log, /conn=/);
    // an admin changes one secret to a value an env file cannot hold
    await v.write('SetSecrets', { changes: [{ name: 'SX8_S2', value: 'pa"ss-sx8-w0rd' }] });
    const cfg = JSON.stringify(await reader.read('GetAppCompose', { app: st.id }));
    const logs = JSON.stringify(await reader.read('GetAppLog', { app: st.id, tail: 20 }));
    for (const [what, text] of [
      ['GetAppCompose', cfg],
      ['GetAppLog', logs],
    ]) {
      assert.ok(!text.includes('s1-sx8-v4lue-keepme'), `${what} shows SX8_S1: ${text.slice(0, 300)}`);
    }
    const restarted = await v.run('RestartApp', { app: st.id });
    assert.ok(!JSON.stringify(restarted).includes('s1-sx8-v4lue-keepme'), "the restart's Update shows SX8_S1");
  } finally {
    await v.run('DestroyApp', { app: st.id }).catch(() => {});
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
    for (const n of ['SX8_S1', 'SX8_S2']) await v.write('DeleteSecret', { name: n }).catch(() => {});
  }
});

test("at the upgrade, made by an admin needs the record's own creation; a trimmed grant or an admin's full grant changes nothing", async () => {
  const c2 = await startCore({ port: 9195, keep: true });
  const port = c2.port;
  let proc: ChildProcess | undefined;
  try {
    await c2.as('sx8-mal', 'sx8-mal-password-1');
    const mid = (await c2.read<any[]>('ListUsers')).find((u) => u.username === 'sx8-mal').id;
    await c2.write('UpdateUserCreateRights', { user: mid, enabled: true, create_servers: true });
    const m = await c2.as('sx8-mal', 'sx8-mal-password-1');
    const grant = (id: string, level: string, specific: string[]) =>
      c2.write('GrantOnResource', {
        user_target: { type: 'User', id: mid },
        resource_target: { type: 'Server', id },
        permission: { level, specific },
      });
    // a non-admin's records whose creator grant an admin narrowed
    const trim = await m.write('CreateServer', { name: 'sx8-bf-trim', config: {} });
    await grant(trim.id, 'Manage', ['Terminal', 'Logs']);
    const exec = await m.write('CreateServer', { name: 'sx8-bf-exec', config: {} });
    await grant(exec.id, 'Operate', ['Terminal']);
    // an admin's own record, with every specific granted to that user
    const adm = await c2.write('CreateServer', { name: 'sx8-bf-adm', config: {} });
    await grant(adm.id, 'Manage', ['Attach', 'Terminal', 'Inspect', 'Logs', 'Processes']);
    // an admin's server with a key no admin bound (as an upgrade can leave it): Bind key is the cure
    const { generateIdentity } = await import('@vigil/shared/node/keys');
    const bind = await c2.write('CreateServer', { name: 'sx8-bf-bind', config: { public_key: generateIdentity().pub } });
    // a non-admin's record whose creation retention took, and whose grant an admin removed
    const ret = await m.write('CreateServer', { name: 'sx9-bf-ret', config: {} });
    await grant(ret.id, 'None', []);
    await c2.stop();
    if (c2.proc.exitCode === null) await once(c2.proc, 'exit');
    const db = new DatabaseSync(join(c2.dataDir, 'vigil.db'));
    db.prepare(
      "UPDATE resources SET info = json_remove(info, '$.created_by_admin', '$.address_by_admin', '$.key_bound_by_admin') WHERE type = 'Server' AND name != 'sx8-bf-bind'",
    ).run();
    db.prepare(
      "UPDATE resources SET info = json_set(info, '$.key_bound_by_admin', json('false')) WHERE type = 'Server' AND name = 'sx8-bf-bind'",
    ).run();
    db.prepare("DELETE FROM runs WHERE target_id = ? AND operation = 'CreateServer'").run(ret.id);
    db.close();
    proc = spawn(process.execPath, [join(ROOT, 'packages/core/src/main.ts')], {
      cwd: ROOT,
      env: {
        ...process.env,
        DOCKER_HOST: DIND,
        VIGIL_DATA_DIR: c2.dataDir,
        VIGIL_PORT: String(port),
        VIGIL_BIND: '127.0.0.1',
        VIGIL_PUBLIC_URL: `http://127.0.0.1:${port}`,
        VIGIL_MONITORING_INTERVAL_S: '2',
        VIGIL_LOCAL_SERVER_NAME: 'local',
      },
      stdio: 'ignore',
    });
    for (
      let i = 0;
      i < 100 &&
      !(await fetch(`http://127.0.0.1:${port}/health`).then(
        (r) => r.ok,
        () => false,
      ));
      i++
    )
      await sleep(100);
    const login = await fetch(`http://127.0.0.1:${port}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const call = async (name: string, params: object) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(params),
      });
      return (await r.json()) as any;
    };
    const get = (id: string) => call('GetServer', { server: id });
    for (const r of [trim, exec, ret])
      assert.equal((await get(r.id)).info.created_by_admin, false, `${r.name} became admin-made at the upgrade`);
    // Bind key binds the key pinned now on an admin's server, and says so in its updates
    assert.equal((await get(bind.id)).info.key_bound_by_admin, false);
    const bound = await call('BindServerKey', { server: bind.id });
    assert.equal(bound.ok, true, JSON.stringify(bound));
    assert.equal((await get(bind.id)).info.key_bound_by_admin, true);
    assert.ok(
      ((await call('ListActivity', { target: { type: 'Server', id: bind.id } })) as any[]).some((u) => u.operation === 'BindServerKey'),
    );
    assert.equal((await get(adm.id)).info.created_by_admin, true, "the admin's own server became a non-admin's at the upgrade");
    assert.equal((await get('local')).info.created_by_admin, true);
  } finally {
    proc?.kill();
    if (proc && proc.exitCode === null) await once(proc, 'exit').catch(() => {});
    await c2.stop().catch(() => {});
    rmSync(c2.dataDir, { recursive: true, force: true });
  }
});

test('one rotation per server at a time; a lost switch answer keeps both keys until the agent proves one', async () => {
  const own = await recordingAgent();
  const s = await v.write('CreateServer', { name: 'sx9-rot', config: { address: own.url } });
  const pinned = async () => (await v.read('GetServer', { server: s.id })).config.public_key;
  // the agent shakes hands again: Ok only if Core accepts the key it holds now
  const reconnects = async () => {
    await v.write('UpdateServer', { server: s.id, config: { enabled: false } });
    await v.write('UpdateServer', { server: s.id, config: { enabled: true } });
    return (await waitServer('sx9-rot', (x) => x?.state === 'Ok', 20_000))?.state;
  };
  try {
    await waitServer('sx9-rot', (x) => x?.state === 'Ok');
    // two at once: one rotates, the other is refused, and Core's pin is the key the agent holds
    for (let i = 0; i < 3; i++) {
      const rs = await Promise.allSettled([v.write('RotateServerKeys', { server: s.id }), v.write('RotateServerKeys', { server: s.id })]);
      assert.equal(
        rs.filter((r) => r.status === 'fulfilled').length,
        1,
        `round ${i}: ${rs.map((r) => (r.status === 'fulfilled' ? 'ok' : String(r.reason).slice(0, 120))).join(' | ')}`,
      );
      assert.match(String((rs.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason), /409.*already running/);
      assert.equal(await reconnects(), 'Ok', `round ${i}: Core's pin is not the agent's key`);
    }
    // the agent switched, then its answer was lost: Core drops the link, the agent shakes hands
    // with its new key at once, and that key is kept
    const settled = async (want: (k: string) => boolean) => {
      for (let i = 0; i < 80; i++) {
        const g = await v.read('GetServer', { server: s.id });
        if (g.state === 'Ok' && !g.info.public_key_previous && want(g.config.public_key)) return true;
        await sleep(250);
      }
      return false;
    };
    const before = await pinned();
    own.override['keys.commit'] = (p) => {
      own.real['keys.commit'](p);
      throw Object.assign(new Error('Connection closed'), { code: 'disconnected' });
    };
    await assert.rejects(v.write('RotateServerKeys', { server: s.id }), /502.*did not answer the switch/);
    own.override = {};
    assert.ok(await settled((k) => k !== before), 'the agent that switched was not settled on its new key');
    // the answer was lost before the agent switched: when it connects with its old key it is asked to switch to the
    // key it proposed, and settles on the new key (the old key is never pinned back)
    const kept = await pinned();
    own.override['keys.commit'] = () => {
      throw Object.assign(new Error('keys.commit timed out after 30 s'), { code: 'timeout' });
    };
    await assert.rejects(v.write('RotateServerKeys', { server: s.id }), /502.*did not answer the switch/);
    own.override = {};
    assert.ok(await settled((k) => k !== kept), 'the agent that had not switched did not finish switching');
  } finally {
    own.override = {};
    await v.write('DeleteServer', { server: s.id }).catch(() => {});
    const g = await serverState('sx9-grab');
    if (g) await v.write('DeleteServer', { server: g.id }).catch(() => {});
  }
});

test("a key an admin sets on a non-admin's record is not bound, the by-name advice is to remove it; no Manage user renames an admin's server", async () => {
  const { generateIdentity, loadOrCreateIdentity } = await import('@vigil/shared/node/keys');
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const dir = mkdtempSync(join(tmpdir(), 'sx9-m1-'));
  const pub = loadOrCreateIdentity(join(dir, 'keys'), 'agent.pem').pub;
  const byname = await mal.write('CreateServer', { name: 'sx9-byname', config: {} });
  const key = await v.write('CreateOnboardingKey', { name: 'sx9-m1-key', tags: [] });
  let out = '';
  const proc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_ROOT_DIR: dir,
      VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${v.port}`,
      VIGIL_ONBOARDING_KEY: key.key,
      VIGIL_CONNECT_AS: 'sx9-byname',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  const adm = await v.write('CreateServer', {
    name: 'sx9-adm',
    config: { address: 'ws://127.0.0.1:9', public_key: generateIdentity().pub, enabled: false },
  });
  try {
    for (let i = 0; i < 60 && !/sx9-byname was added/.test(out); i++) await sleep(250);
    assert.match(out, /sx9-byname is not known to be set up by an admin: ask an admin to remove it/, out.slice(-600));
    assert.doesNotMatch(out, /pin this agent's key/);
    // an admin following any advice by hand: the key is pinned there, never bound (the host stays refused)
    await v.write('UpdateServer', { server: byname.id, config: { public_key: pub } });
    assert.notEqual(
      (await v.read('GetServer', { server: byname.id })).info.key_bound_by_admin,
      true,
      "an admin's key save bound a non-admin's record",
    );
    await v.write('UpdateServerPublicKey', { server: byname.id, public_key: pub });
    assert.notEqual(
      (await v.read('GetServer', { server: byname.id })).info.key_bound_by_admin,
      true,
      "UpdateServerPublicKey bound a non-admin's record",
    );
    await sleep(3000);
    assert.notEqual((await serverState('sx9-byname'))?.state, 'Ok', "the onboarded host landed in the non-admin's record");
    // an admin's server is never renamed by a Write user, whether or not it has an address
    await grantTo(malId, 'Server', adm.id, 'Manage', ['Terminal']);
    await assert.rejects(mal.write('RenameServer', { server: adm.id, name: 'sx9-prod7' }), /403.*Only admins can rename/);
  } finally {
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
    for (const id of [byname.id, adm.id]) await v.write('DeleteServer', { server: id }).catch(() => {});
  }
});

test("the old key is the server's for the whole rotation; a key saved by hand ends the previous one", async () => {
  const { generateIdentity } = await import('@vigil/shared/node/keys');
  const own = await recordingAgent();
  const s = await v.write('CreateServer', { name: 'sx10-rot', config: { address: own.url } });
  const pinned = async () => (await v.read('GetServer', { server: s.id })).config.public_key;
  try {
    await waitServer('sx10-rot', (x) => x?.state === 'Ok');
    // the agent takes its time to switch: meanwhile nobody may pin the old key elsewhere
    const old = await pinned();
    own.override['keys.commit'] = async (p) => {
      await sleep(1500);
      return own.real['keys.commit'](p);
    };
    const rot = v.write('RotateServerKeys', { server: s.id }).catch((e: Error) => e);
    await sleep(500);
    await assert.rejects(
      v.write('CreateServer', { name: 'sx10-grab', config: { public_key: old } }),
      /409.*an agent can serve only one server/,
      'the old key was pinned elsewhere while the switch was out',
    );
    const r1 = await rot;
    if (r1 instanceof Error) throw r1;
    assert.notEqual(await pinned(), old);
    assert.ok(
      !(await v.read('GetServer', { server: s.id })).info.public_key_previous,
      'the old key is still accepted after a rotation that ended',
    );
    // the agent refuses the switch: the old key comes back, and it was never anyone else's meanwhile
    const now = await pinned();
    own.override['keys.commit'] = async () => {
      await sleep(1000);
      throw new Error('the agent refused');
    };
    const refused = v.write('RotateServerKeys', { server: s.id }).then(
      () => null,
      (e: Error) => e,
    );
    await sleep(400);
    await assert.rejects(
      v.write('CreateServer', { name: 'sx10-grab', config: { public_key: now } }),
      /409.*an agent can serve only one server/,
      'the old key was pinned elsewhere while the switch was out',
    );
    assert.match(String(await refused), /502.*refused to switch/);
    own.override = {};
    const g = await v.read('GetServer', { server: s.id });
    assert.equal(g.config.public_key, now);
    assert.ok(!g.info.public_key_previous);
    // a lost answer, and the host goes away before it reconnects: the previous key stays; an admin's key saved by
    // hand ends it
    own.override['keys.commit'] = () => {
      throw Object.assign(new Error('keys.commit timed out after 30 s'), { code: 'timeout' });
    };
    await assert.rejects(v.write('RotateServerKeys', { server: s.id }), /502.*did not answer/);
    own.close();
    await v.write('UpdateServer', { server: s.id, config: { enabled: false } });
    assert.ok((await v.read('GetServer', { server: s.id })).info.public_key_previous, 'no previous key after a lost answer');
    await v.write('UpdateServer', { server: s.id, config: { public_key: generateIdentity().pub } });
    assert.ok(!(await v.read('GetServer', { server: s.id })).info.public_key_previous, "the previous key outlived the admin's new key");
  } finally {
    own.override = {};
    await v.write('DeleteServer', { server: s.id }).catch(() => {});
    const x = await serverState('sx10-grab');
    if (x) await v.write('DeleteServer', { server: x.id }).catch(() => {});
  }
});

test("the old key stays the server's until the rotation settles; only the agent that proposed the new key can settle it", async () => {
  const { cpSync } = await import('node:fs');
  const keys = mkdtempSync(join(tmpdir(), 'sx11-keys-'));
  const thiefKeys = mkdtempSync(join(tmpdir(), 'sx11-thief-'));
  const a1 = await recordingAgent({}, { keysDir: keys });
  const s = await v.write('CreateServer', { name: 'sx11-rot', config: { address: a1.url } });
  const g = () => v.read('GetServer', { server: s.id });
  const until = async (ok: (x: any) => boolean, ms = 20_000) => {
    for (let t = Date.now(); Date.now() - t < ms;) {
      const x = await g();
      if (ok(x)) return x;
      await sleep(250);
    }
    return g();
  };
  let thief: Recorder | undefined;
  let a2: Recorder | undefined;
  try {
    await waitServer('sx11-rot', (x) => x?.state === 'Ok');
    const old = (await g()).config.public_key;
    // someone holds a copy of the old key (it leaked: the reason to rotate)
    cpSync(keys, thiefKeys, { recursive: true });
    // the switch never reaches the agent, and the agent goes away
    a1.override['keys.commit'] = () => {
      throw Object.assign(new Error('Connection closed'), { code: 'disconnected' });
    };
    await assert.rejects(v.write('RotateServerKeys', { server: s.id }), /502.*did not answer the switch/);
    a1.close();
    const fresh = (await g()).config.public_key;
    assert.notEqual(fresh, old);
    assert.equal((await g()).info.public_key_previous, old);
    // the old key is this server's however long it takes: nobody else pins it, a build machine included
    await assert.rejects(
      v.write('CreateServer', { name: 'sx11-grab', config: { public_key: old } }),
      /409.*an agent can serve only one server/,
    );
    await assert.rejects(
      v.write('CreateBuildMachine', { name: 'sx11-grab-b', machine: { kind: 'agent', address: 'ws://127.0.0.1:9', public_key: old } }),
      /409.*an agent can serve only one server/,
    );
    await assert.rejects(
      v.write('CreateBuildMachine', { name: 'sx11-grab-b', machine: { kind: 'agent', address: 'ws://127.0.0.1:9', public_key: fresh } }),
      /409.*an agent can serve only one server/,
    );
    // the thief connects with the old key: it cannot switch to a key it never proposed, so it is refused and
    // never becomes the server; the new key stays pinned, the old one stays reserved
    thief = await recordingAgent({}, { keysDir: thiefKeys });
    await v.write('UpdateServer', { server: s.id, config: { address: thief.url } });
    await sleep(4000);
    const after = await g();
    assert.notEqual(after.state, 'Ok', 'the holder of the old key became the server');
    assert.equal(after.config.public_key, fresh, 'the old key was pinned back');
    assert.equal(after.info.public_key_previous, old);
    assert.ok(
      !thief.seen.some((x) => x.method !== 'keys.commit'),
      `Core sent the old key's holder something else: ${thief.seen.map((x) => x.method).join(', ')}`,
    );
    assert.match(String((await serverState('sx11-rot'))?.info?.error ?? ''), /does not hold the key it proposed/);
    // the real agent restarts on its keys (its proposed key kept on disk) and connects with its old key: it switches
    a2 = await recordingAgent({}, { keysDir: keys });
    await v.write('UpdateServer', { server: s.id, config: { address: a2.url } });
    const settled = await until((x) => x.state === 'Ok' && !x.info.public_key_previous);
    assert.equal(settled.state, 'Ok', 'the real agent, restarted mid-rotation, did not finish switching');
    assert.equal(settled.config.public_key, fresh);
    assert.ok(!settled.info.public_key_previous);
    // and once settled the old key is nobody's: the thief, at this address, is refused for good
    await v.write('UpdateServer', { server: s.id, config: { address: thief.url } });
    await sleep(3000);
    assert.notEqual((await g()).state, 'Ok');
  } finally {
    thief?.close();
    a2?.close();
    rmSync(keys, { recursive: true, force: true });
    rmSync(thiefKeys, { recursive: true, force: true });
    await v.write('DeleteServer', { server: s.id }).catch(() => {});
    for (const n of ['sx11-grab']) {
      const x = await serverState(n);
      if (x) await v.write('DeleteServer', { server: x.id }).catch(() => {});
    }
  }
});

// ------------------------------------------------------------------ the GitHub App
/**
 * A fake GitHub (fake-github.ts) holding acme/app, acme/secret and zed/elsewhere, an app on it entered by hand
 * (RegisterGithubApp), installed on acme with every repository. Made once, for the GitHub App tests.
 */
const SEC12_MARKER = 'SEC12FIX-PRIVATE-MARKER-7f3a';
const COMPOSE12 = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
let gh12: { fake: FakeGithub; acme: FakeInstallation } | undefined;
async function app12() {
  if (gh12) return gh12;
  const fake = await new FakeGithub().start();
  fake.addRepo('acme/app', { 'compose.yaml': COMPOSE12 });
  fake.addRepo('acme/secret', { 'compose.yaml': COMPOSE12, 'secret.txt': `${SEC12_MARKER}\n` });
  fake.addRepo('zed/elsewhere', { 'compose.yaml': COMPOSE12 });
  const app = fake.makeApp(
    {
      name: 'Vigil sec12fix',
      hook_attributes: { url: `${v.url}/listener/github-app` },
      default_permissions: { contents: 'read', metadata: 'read', statuses: 'write' },
      default_events: ['push'],
    },
    { login: 'acme', type: 'Organization' },
  );
  const acme = fake.install({ account: 'acme', selection: 'all' });
  await v.write('RegisterGithubApp', { app_id: app.id, private_key: app.pem, webhook_secret: app.webhook_secret, server_url: fake.base });
  assert.deepEqual(
    (await v.read<any[]>('ListGithubAppInstallations')).map((i) => i.account),
    ['acme'],
  );
  gh12 = { fake, acme };
  return gh12;
}
after(async () => {
  await gh12?.fake.stop();
});

/** The same app, kept by a Core made in this process (its own data dir), to call the module's functions directly. */
let inProc: { dir: string; gha: typeof import('../src/modules/github-app.ts') } | undefined;
async function appInProcess() {
  if (inProc) return inProc;
  const { fake, acme } = await app12();
  const dir = testDataDir(0);
  const { initCore } = await import('../src/core.ts');
  const core = initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
  const gha = await import('../src/modules/github-app.ts');
  const { seal } = await import('../src/vault.ts');
  gha.registerGithubApp();
  const app = fake.app!;
  core.db.kvSet('github_app', {
    id: app.id,
    slug: app.slug,
    name: app.name,
    owner: 'acme',
    owner_type: 'Organization',
    html_url: '',
    client_id: '',
    web_url: fake.base,
    api_url: fake.api,
    permissions: {},
    events: [],
    created_at: Date.now(),
    created_by: 'admin',
    source: 'manual',
    pem: seal(app.pem, 'github-app.pem'),
    client_secret: '',
    webhook_secret: seal(app.webhook_secret, 'github-app.webhook_secret'),
  });
  core.db.run(
    'INSERT INTO github_app_installations (id, account, selection, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    acme.id,
    'acme',
    'all',
    Date.now(),
    Date.now(),
  );
  inProc = { dir, gha };
  return inProc;
}
after(() => {
  if (inProc) rmSync(inProc.dir, { recursive: true, force: true });
});

test('a github_app mark Core did not place is never filled, for any peer; a token is for one owner/name of the installation', async () => {
  const { fake, acme } = await app12();
  const mine = await recordingAgent();
  // the container itself is not made: what Core sends is what this checks
  mine.override['docker.container.create'] = () => ({
    log: {
      stage: 'Create container',
      command: '',
      stdout: 'created\n',
      stderr: '',
      success: true,
      start_ts: Date.now(),
      end_ts: Date.now(),
    },
  });
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  const srv = await mal.write('CreateServer', { name: 'sec12fix-h1-srv', config: { address: mine.url } });
  try {
    assert.equal((await waitServer('sec12fix-h1-srv', (s) => s?.state === 'Ok'))?.state, 'Ok');
    const t0 = fake.tokenCalls;
    const mark = (repo: string) => ({ installation: acme.id, repo });
    for (const [name, repo] of [
      ['sec12fix-mark-one', 'acme/app'],
      ['sec12fix-mark-all', 'acme'],
    ]) {
      const u = await mal
        .execute('CreateContainer', {
          server: srv.id,
          spec: {
            name,
            Image: 'busybox:1.37',
            Cmd: ['sleep', '600'],
            Labels: { github_app: mark(repo) },
            HostConfig: { LogConfig: { Config: { github_app: mark(repo) } } },
          },
        })
        .then((x: any) => v.waitUpdate(x.id));
      assert.ok(u.success, v.logsOf(u));
    }
    const sent = JSON.stringify(mine.seen.filter((x) => x.method === 'docker.container.create'));
    assert.ok(sent.includes('sec12fix-mark-all'), sent);
    assert.equal(fake.tokenCalls - t0, 0, 'Core asked GitHub for a token for a mark someone wrote');
    assert.ok(!/ghs_/.test(sent) && !sent.includes('x-access-token'), `a token reached the agent: ${sent}`);
    assert.ok(!sent.includes('github_app'), `a github_app key went to the agent: ${sent}`);
  } finally {
    await v.write('DeleteServer', { server: srv.id }).catch(() => {});
    mine.close();
  }
  // the token itself: only ever for one repository, owner/name, of the installation's own account
  const { gha } = await appInProcess();
  const perms = { contents: 'read', metadata: 'read' };
  const t1 = fake.tokenCalls;
  await assert.rejects(gha.installationToken(acme.id, { repo: 'acme', permissions: perms }), /owner\/name/);
  await assert.rejects(gha.installationToken(acme.id, { repo: 'zed/elsewhere', permissions: perms }), /acme/);
  await assert.rejects(gha.installationToken(acme.id, { repo: '', permissions: perms }), /owner\/name/);
  assert.equal(fake.tokenCalls - t1, 0, 'GitHub was asked for a token for a repository the installation does not own');
  assert.match(await gha.installationToken(acme.id, { repo: 'acme/app', permissions: perms }), /^ghs_/);
  assert.deepEqual(fake.tokens[fake.tokens.length - 1].repos, ['acme/app']);
});

test("the GitHub App reads a repository only for what an admin saved last; an admin's save approves it", async () => {
  const { fake } = await app12();
  const local = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local');
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_builds: true, create_servers: true, create_apps: true });
  mal = await v.as('sec-mal', 'sec-mal-password-1');
  // Attach on Core's own host: a server that may hold Core's tokens, so only the saver decides
  await grant('Server', local.id, 'View', ['Attach']);
  const cfg = {
    server_id: local.id,
    git_provider: fake.host,
    git_https: false,
    git_account: '',
    repo: 'acme/secret',
    branch: 'main',
    files: ['secret.txt'],
  };
  const st = await mal.write('CreateApp', { name: `${PFX}m1-app`, config: cfg });
  try {
    const t0 = fake.tokenCalls;
    const r = await mal.write('RefreshApp', { app: st.id });
    assert.ok(!JSON.stringify(r).includes(SEC12_MARKER), 'the private file was read with the app for a non-admin');
    assert.ok(r.info.repo_errors?.length, JSON.stringify(r.info));
    assert.match(JSON.stringify(r.info.repo_errors), /GitHub App on acme/);
    const u = await mal.execute('DeployApp', { app: st.id }).then((x: any) => v.waitUpdate(x.id));
    assert.equal(u.success, false);
    assert.match(
      v.logsOf(u),
      new RegExp(`Not sent to local: the token of the GitHub App on acme\\. .*${PFX}m1-app was last saved by sec-mal, who is not an admin`),
    );
    assert.equal(fake.tokenCalls - t0, 0, "Core asked GitHub for a token for a non-admin's app");

    // an admin saves it (no change needed): the app reads it
    await v.write('UpdateApp', { app: st.id, config: { branch: 'main' } });
    const ok = await mal.write('RefreshApp', { app: st.id });
    assert.equal(ok.info.repo_files?.[0]?.contents, `${SEC12_MARKER}\n`, JSON.stringify(ok.info));
    assert.ok(fake.tokenCalls > t0);

    // the non-admin changes it again: withheld again until an admin looks
    await mal.write('UpdateApp', { app: st.id, config: { files: ['secret.txt', 'compose.yaml'] } });
    const t1 = fake.tokenCalls;
    const again = await mal.write('RefreshApp', { app: st.id });
    assert.ok(!JSON.stringify(again.info.repo_files ?? []).includes(SEC12_MARKER));
    assert.equal(fake.tokenCalls, t1);
  } finally {
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
    await grant('Server', local.id, 'None');
  }
});

test("a repository address that reads as two hosts gets no token; a covered one is cloned from the app's host by owner/name", async () => {
  const { fake } = await app12();
  // a listener that records every Authorization header it is sent
  const auth: string[] = [];
  const evil = createServer((req, res) => {
    auth.push(String(req.headers.authorization ?? ''));
    req.resume();
    res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' });
    res.end();
  });
  const evilHost = `127.0.0.1:${await listenHttp(evil)}`;
  const local = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local');
  const two = [
    `http://${evilHost}?@${fake.host}/acme/app`,
    `http://${evilHost}#@${fake.host}/acme/app`,
    `http://${evilHost}\\@${fake.host}/acme/app`,
  ];
  const made: string[] = [];
  try {
    // an admin's apps (the app is allowed for them), on Core's own host (it may hold Core's tokens)
    for (const [i, repo] of two.entries()) {
      const st = await v.write('CreateApp', {
        name: `sec12fix-m2-${i}`,
        config: { server_id: local.id, git_provider: evilHost, git_https: false, git_account: '', repo, branch: 'main' },
      });
      made.push(st.id);
      await v.write('RefreshApp', { app: st.id });
    }
    // (git asks GIT_ASKPASS=echo after a 401, and sends its own prompt back as a login: no secret in that)
    const logins = auth.filter(Boolean).map((h) => Buffer.from(h.replace(/^Basic /i, ''), 'base64').toString());
    assert.ok(auth.length > 0, 'git never reached the listener: the test proves nothing');
    assert.deepEqual(
      logins.filter((l) => /x-access-token|ghs_/.test(l)),
      [],
      `the listener was sent the app's token: ${logins.join(' | ')}`,
    );
    // what Core decides from the address alone: none of them is the app's
    const { gha } = await appInProcess();
    for (const repo of two) {
      assert.equal(gha.coverFor(evilHost, repo), undefined, repo);
      assert.equal(gha.coverFor(fake.host, repo), undefined, `${repo} on ${fake.host}`);
    }
    // a provider that is not the app's host never borrows it from the address, nor the reverse
    assert.equal(gha.coverFor(evilHost, `http://${fake.host}/acme/app`), undefined);
    assert.equal(gha.coverFor(fake.host, `http://${evilHost}/acme/app`), undefined);
    for (const bad of [
      `http://x-access-token:t@${fake.host}/acme/app`,
      `http://${fake.host}/acme/app?x=1`,
      `http://${fake.host}/acme/app#x`,
      `http://${fake.host}/acme/app?`,
    ])
      assert.equal(gha.coverFor(fake.host, bad), undefined, bad);
    assert.deepEqual(gha.coverFor(fake.host, `http://${fake.host}/acme/app.git`), {
      installation: gh12!.acme.id,
      repo: 'acme/app',
      host: fake.host,
      https: false,
    });

    // a covered address is sent as owner/name on the app's host, so the agent builds the URL itself
    const ok = await v.write('CreateApp', {
      name: 'sec12fix-m2-ok',
      config: {
        server_id: local.id,
        git_provider: fake.host,
        git_https: true,
        git_account: '',
        repo: `http://${fake.host}/acme/app.git`,
        branch: 'main',
      },
    });
    made.push(ok.id);
    const r = await v.write('RefreshApp', { app: ok.id });
    assert.match(r.info.repo_files?.[0]?.contents ?? '', /busybox/, JSON.stringify(r.info));
  } finally {
    for (const id of made) await v.write('DeleteApp', { app: id }).catch(() => {});
    evil.close();
  }
});

/** A session token as Core signs one (HS256), with any key: what a copy of the database lets someone try. */
const forgeSession = (key: string, sub: string) => {
  const b64u = (s: string) => Buffer.from(s).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ sub, kind: 'session', at: Date.now(), jti: 'sec12fix', iat: now, exp: now + 3600 }));
  return `${head}.${body}.${createHmac('sha256', key).update(`${head}.${body}`).digest('base64url')}`;
};
/** Core again on a data dir a test kept, until stop(); null when it did not start (its output says why). */
async function bootCore(dataDir: string, port: number, env: Record<string, string> = {}) {
  let out = '';
  const proc = spawn(process.execPath, [join(ROOT, 'packages/core/src/main.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_DATA_DIR: dataDir,
      VIGIL_PORT: String(port),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_PUBLIC_URL: `http://127.0.0.1:${port}`,
      VIGIL_LOCAL_SERVER_NAME: 'local',
      VIGIL_LOCAL_AGENT: 'false',
      VIGIL_INIT_ADMIN_USERNAME: 'admin',
      VIGIL_INIT_ADMIN_PASSWORD: 'test-admin-pw',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  let up = false;
  for (let i = 0; i < 100 && !up && proc.exitCode === null; i++) {
    up = await fetch(`http://127.0.0.1:${port}/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (!up) await sleep(100);
  }
  const stop = async () => {
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await once(proc, 'exit');
    }
  };
  return { up, proc, out: () => out, stop };
}
const modeOf = (p: string) => statSync(p).mode & 0o777;

test('a copy of the database alone signs no session, holds no account token, and Core keeps its files to itself', async () => {
  const acct = await v.write('CreateGitAccount', {
    account: { domain: 'git.sec12fix.invalid', username: 'sec12fix-git', token: 'sec12fix-stored-git-token-0123456789' },
  });
  const reg = await v.write('CreateRegistryAccount', {
    account: { domain: '127.0.0.1:5998', username: 'sec12fix-reg', token: 'sec12fix-stored-reg-token-0123456789' },
  });
  const copy = testDataDir(1);
  try {
    // the database alone, as a backup, a stray file or someone on the host would have it (no keys/)
    for (const f of ['vigil.db', 'vigil.db-wal']) if (existsSync(join(v.dataDir, f))) copyFileSync(join(v.dataDir, f), join(copy, f));
    const db = new DatabaseSync(join(copy, 'vigil.db'));
    const kv = db.prepare('SELECT key, value FROM kv').all() as { key: string; value: string }[];
    const adminId = (db.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }).id;
    const tokens = (
      db.prepare('SELECT token FROM git_accounts UNION ALL SELECT token FROM registry_accounts').all() as { token: string }[]
    ).map((r) => r.token);
    db.close();
    // whatever string the store holds, none of it signs a session (the review forged an admin's with jwt_secret)
    const keys = kv
      .map((r) => {
        try {
          return JSON.parse(r.value);
        } catch {
          return r.value;
        }
      })
      .filter((x): x is string => typeof x === 'string' && x.length >= 16);
    for (const k of keys) {
      const r = await fetch(`${v.url}/api/v1/GetGithubApp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `vigil_session=${forgeSession(k, adminId)}` },
        body: '{}',
      });
      assert.equal(r.status, 401, 'a session signed with a value from the database was taken');
    }
    assert.equal(
      kv.find((r) => r.key === 'jwt_secret'),
      undefined,
      'the session key is in the database',
    );
    // stored account tokens are sealed with the vault's key, which the copy does not have
    assert.ok(tokens.length >= 2 && tokens.every((t) => t.startsWith('vault:v1.')), tokens.join(', '));
    assert.ok(!tokens.some((t) => t.includes('sec12fix-stored')), 'an account token is in the database as typed');
    // Core's own files: the data dir and the database are its user's alone, the session key beside the vault's
    assert.equal(modeOf(v.dataDir), 0o700);
    for (const f of ['vigil.db', 'vigil.db-wal', 'vigil.db-shm'])
      if (existsSync(join(v.dataDir, f))) assert.equal(modeOf(join(v.dataDir, f)), 0o600, f);
    assert.equal(modeOf(join(v.dataDir, 'keys')), 0o700);
    assert.equal(modeOf(join(v.dataDir, 'keys', 'session.key')), 0o600);
  } finally {
    rmSync(copy, { recursive: true, force: true });
    await v.write('DeleteGitAccount', { id: acct.id }).catch(() => {});
    await v.write('DeleteRegistryAccount', { id: reg.id }).catch(() => {});
  }
});

test('on start, a data folder with no session key gets a new one and its files are made private again; an account token kept as typed is not taken in', async () => {
  const c2 = await startCore({ port: 9192, keep: true });
  const port = c2.port;
  let again: Awaited<ReturnType<typeof bootCore>> | undefined;
  try {
    const keyFile = join(c2.dataDir, 'keys', 'session.key');
    await c2.stop();
    if (c2.proc.exitCode === null) await once(c2.proc, 'exit');
    // a data folder as something else left it: no session key in keys/, an account's token as typed, loose modes
    const old = readFileSync(keyFile, 'utf8').trim();
    const db = new DatabaseSync(join(c2.dataDir, 'vigil.db'));
    db.prepare(
      "INSERT INTO git_accounts (id, domain, https, username, token) VALUES ('sec12fix-plain', 'git.sec12fix.invalid', 1, 'plain', 'sec12fix-plain-token-0123456789')",
    ).run();
    db.close();
    rmSync(keyFile, { force: true });
    chmodSync(c2.dataDir, 0o755);
    chmodSync(join(c2.dataDir, 'vigil.db'), 0o644);

    again = await bootCore(c2.dataDir, port);
    assert.ok(again.up, again.out());
    // the key that signed it is gone: everyone signs in once more
    const r = await fetch(`http://127.0.0.1:${port}/api/v1/ListUsers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: c2.cookie },
      body: '{}',
    });
    assert.equal(r.status, 401, 'a session signed with the key that is gone was taken');
    const now = readFileSync(keyFile, 'utf8').trim();
    assert.notEqual(now, old, 'the session key is the one that was removed');
    assert.match(now, /^v2\./);
    assert.equal(modeOf(keyFile), 0o600);
    assert.equal(modeOf(c2.dataDir), 0o700);
    assert.equal(modeOf(join(c2.dataDir, 'vigil.db')), 0o600);
    const after = new DatabaseSync(join(c2.dataDir, 'vigil.db'), { readOnly: true });
    const tok = (after.prepare("SELECT token FROM git_accounts WHERE id = 'sec12fix-plain'").get() as { token: string }).token;
    after.close();
    // Core seals what it is given; a token something else wrote as typed is not made Core's own at start
    assert.equal(tok, 'sec12fix-plain-token-0123456789');
    assert.doesNotMatch(again.out(), /Sealed \d+ stored account token/);
  } finally {
    await again?.stop();
    rmSync(c2.dataDir, { recursive: true, force: true });
  }
});

test('a signed delivery is taken once, after 500 others too; a push from over a day ago is refused', async () => {
  const { fake, acme } = await app12();
  const body = { zen: `sec12fix-l1-${Date.now()}`, hook_id: 12, installation: { id: acme.id } };
  assert.equal((await fake.deliver('ping', body)).status, 200);
  for (let i = 0; i < 500; i++) assert.equal((await fake.deliver('ping', { zen: `sec12fix-l1-filler-${i}`, hook_id: 12 })).status, 200);
  assert.equal((await fake.deliver('ping', body)).status, 409, 'the same signed body, under a new delivery id after 500 others, was taken');
  assert.ok((await v.read<any[]>('ListGithubAppDeliveries', { limit: 500 })).length <= 500, 'the list shows the last 500');

  // a push GitHub made two days ago (repository.pushed_at, Unix seconds) is a replay, whatever its delivery id
  const sha = fake.commit('acme/app', { 'l1.txt': `${Date.now()}` }, 'l1');
  const old = fake.pushPayload(acme, 'acme/app', sha) as any;
  old.repository.pushed_at = Math.floor(Date.now() / 1000) - 2 * 86400;
  const stale = await fake.deliver('push', old);
  assert.equal(stale.status, 400, JSON.stringify(stale.body));
  assert.match(stale.body.error, /over a day ago/);
  // a push made now of a commit from last week runs: the commit's own date says nothing about the push
  const now = fake.pushPayload(acme, 'acme/app', sha) as any;
  now.repository.pushed_at = Math.floor(Date.now() / 1000);
  now.head_commit.timestamp = new Date(Date.now() - 7 * 86400_000).toISOString();
  assert.equal((await fake.deliver('push', now)).status, 202);
  // with no pushed_at nothing says how old the push is: taken once, like any other
  const bare = fake.pushPayload(acme, 'acme/app', sha) as any;
  delete bare.repository.pushed_at;
  bare.head_commit.timestamp = new Date(Date.now() - 3 * 86400_000).toISOString();
  assert.equal((await fake.deliver('push', bare)).status, 202);
  assert.equal((await fake.deliver('push', bare)).status, 409);
});

test('installing the app arms nothing: an app and a sync made before it run on its pushes only once they opt in', async () => {
  const { fake } = await app12();
  const local = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local');
  fake.addRepo('lena/site', { 'compose.yaml': COMPOSE12, 'vigil.yaml': '' });
  // made with defaults, before the app is on lena's account (an admin's, so the last-saver rule would lend them the app's token)
  const git = { git_provider: fake.host, git_https: false, git_account: '', repo: 'lena/site', branch: 'main' };
  const st = await v.write('CreateApp', { name: 'sec12fix-l2-web', config: { server_id: local.id, ...git } });
  const sy = await v.write('CreateBlueprint', { name: 'sec12fix-l2-sync', config: { ...git, paths: ['vigil.yaml'] } });
  assert.equal(st.config.deploy_on.github_app, false);
  assert.equal(sy.config.deploy_on.github_app, false);
  const lena = fake.install({ account: 'lena', selection: 'all' });
  const updatesOf = async (type: string, id: string): Promise<any[]> => {
    const r = await v.read<any>('ListActivity', { target: { type, id }, limit: 100 });
    return Array.isArray(r) ? r : r.updates;
  };
  const deploys = async () => (await updatesOf('App', st.id)).filter((u: any) => /^Deploy/.test(u.operation));
  const push = async () => {
    const sha = fake.commit('lena/site', { 'compose.yaml': `${COMPOSE12}# ${Date.now()}\n` }, 'l2');
    const out = await fake.deliver('push', fake.pushPayload(lena, 'lena/site', sha));
    assert.equal(out.status, 202, JSON.stringify(out.body));
    const of = (name: string) => out.body.triggered.find((t: any) => t.name === name);
    return { web: of('sec12fix-l2-web'), sync: of('sec12fix-l2-sync') };
  };
  try {
    assert.equal(
      (await fake.deliver('installation', { action: 'created', installation: fake.installationJson(lena), repositories: [] })).status,
      202,
    );
    // Settings › GitHub lists both, neither running on a push
    let targets = (await v.read<any[]>('ListGithubAppPushTargets')).filter((t) => t.repo === 'lena/site');
    assert.deepEqual(targets.map((t) => [t.name, t.runs]).sort(), [
      ['sec12fix-l2-sync', false],
      ['sec12fix-l2-web', false],
    ]);

    // a push: heard, named, and nothing runs
    const before = await push();
    assert.equal(before.web.operation, undefined, JSON.stringify(before.web));
    assert.match(before.web.ignored, /sec12fix-l2-web takes pushes from its own webhook only/);
    assert.equal(before.sync.operation, undefined, JSON.stringify(before.sync));
    assert.match(before.sync.ignored, /sec12fix-l2-sync takes pushes from its own webhook only/);
    assert.equal((await deploys()).length, 0, 'the app deployed an app nobody pointed at it');
    assert.ok(
      (await updatesOf('App', st.id)).some((x: any) => x.operation === 'CreateApp'),
      'the list of its updates was read',
    );

    // the app opts in: the next push deploys it
    await v.write('UpdateApp', { app: st.id, config: { deploy_on: { github_app: true } } });
    // the sync opts in too: a push refreshes its pending changes for review, never applies them (ApplyBlueprint)
    await v.write('UpdateBlueprint', { blueprint: sy.id, config: { deploy_on: { github_app: true } } });
    targets = (await v.read<any[]>('ListGithubAppPushTargets')).filter((t) => t.repo === 'lena/site');
    assert.ok(
      targets.every((t) => t.runs),
      JSON.stringify(targets),
    );
    assert.match(
      targets.find((t) => t.name === 'sec12fix-l2-sync').summary,
      /from the GitHub App, a push refreshes its pending changes for review/,
    );
    assert.match(targets.find((t) => t.name === 'sec12fix-l2-web').summary, /from its own webhook or the GitHub App/);
    const after = await push();
    assert.equal(after.web.operation, 'DeployApp', JSON.stringify(after.web));
    const u = await v.waitUpdate(after.web.run_id);
    assert.ok(u.success, v.logsOf(u));
    assert.equal(after.sync.operation, 'RefreshBlueprintPlan', JSON.stringify(after.sync));
    const synced = (await updatesOf('Blueprint', sy.id)).filter((x: any) => x.operation === 'ApplyBlueprint');
    assert.equal(synced.length, 0, 'a push from the app applied a sync');
  } finally {
    await v.run('DestroyApp', { app: st.id }).catch(() => {});
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
    await v.write('DeleteBlueprint', { blueprint: sy.id }).catch(() => {});
    await fake.deliver('installation', { action: 'deleted', installation: fake.installationJson(lena) }).catch(() => {});
    fake.installations = fake.installations.filter((i) => i !== lena);
  }
});

test('a GitHub App token is scrubbed in every form it travels in, and when a stream cuts it in two', async () => {
  const { acme } = await app12();
  const { gha } = await appInProcess();
  const tok = await gha.installationToken(acme.id, { repo: 'acme/app', permissions: { contents: 'read', metadata: 'read' } });
  assert.match(tok, /^ghs_/);
  const b64 = (x: string) => Buffer.from(x).toString('base64');
  /** no piece of the token is left, as text or inside any base64 run */
  const clean = (out: string, what: string) => {
    for (const piece of [tok, tok.slice(4, 20), tok.slice(-16)]) assert.ok(!out.includes(piece), `${what}: ${out}`);
    for (const run of out.match(/[A-Za-z0-9+/_-]{12,}={0,2}/g) ?? []) {
      const plain = Buffer.from(run.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1');
      assert.ok(!plain.includes(tok.slice(4, 20)) && !plain.includes(tok.slice(-16)), `${what}: base64 ${run} holds the token`);
    }
  };
  // the review's examples: git's Basic form, the token in base64 (and base64url), and URL-encoded after x-access-token
  clean(gha.scrubTokens(`Authorization: Basic ${b64(`x-access-token:${tok}`)}`), 'the Basic form');
  clean(gha.scrubTokens(`a header: ${b64(tok)}`), 'base64');
  clean(gha.scrubTokens(`a header: ${Buffer.from(tok).toString('base64url')}`), 'base64url');
  clean(gha.scrubTokens(`at 1: ${b64(`x${tok}`)} at 2: ${b64(`xy${tok}`)}`), 'base64 at each alignment');
  clean(gha.scrubTokens(`fatal: https://x-access-token%3A${tok}@github.example/acme/app.git`), 'URL-encoded');
  clean(gha.scrubTokens(`json: ${JSON.stringify({ t: tok })}`), 'JSON');
  // shapes it never handed out: no word boundary is needed before one, and an Enterprise Server v1 token
  const other = `ghs_${'Zq9'.repeat(12)}`;
  assert.ok(!gha.scrubTokens(`x-access-token%3A${other}@h`).includes('Zq9Zq9Zq9'), 'a ghs_ token after %3A');
  const v1 = `v1.${'a1b2c3d4e5'.repeat(4)}`;
  assert.ok(!gha.scrubTokens(`token ${v1} used`).includes('a1b2c3d4e5a1b2'), 'an Enterprise Server v1 token');

  // a stream that cuts the token in two: neither half is stored, nor sent live
  const { UpdateLog } = await import('../src/updates.ts');
  const { bus } = await import('../src/bus.ts');
  const sent: string[] = [];
  const off = bus.on((e: any) => void (e.type === 'update_log' && e.text && sent.push(e.text)));
  try {
    const u = new UpdateLog('PullApp', { type: 'System', id: '' }, { id: 'sec12fix', username: 'sec12fix' } as any);
    u.onStream({ kind: 'stage', stage: 'Pull', command: 'git pull' });
    u.onStream({ kind: 'out', text: `remote: token ${tok.slice(0, 17)}` });
    u.onStream({ kind: 'out', text: `${tok.slice(17)} done\nnext line` });
    u.onStream({ kind: 'err', text: `half ${tok.slice(0, 9)}` });
    u.onStream({ kind: 'err', text: tok.slice(9) });
    u.onStream({ kind: 'end', success: true });
    const done = u.finish(true);
    const stored = JSON.stringify(done.logs);
    clean(stored, 'the stored log');
    clean(sent.join(''), 'what streamed live');
    assert.equal(done.logs[0].stdout, 'remote: token ••• done\nnext line');
    assert.equal(done.logs[0].stderr, 'half •••');
  } finally {
    off();
  }
});

test('the signature is checked over the bytes sent, not the text they decode to', async () => {
  const { fake } = await app12();
  const raw = JSON.stringify({ zen: `sec12fix-i2-${Date.now()}`, hook_id: 12 });
  const sig = `sha256=${createHmac('sha256', fake.app!.webhook_secret).update(raw).digest('hex')}`;
  const post = (body: Buffer | string, path = '/listener/github-app') =>
    fetch(`${v.url}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'ping',
        'x-github-delivery': `sec12fix-i2-${randomBytes(6).toString('hex')}`,
        'x-hub-signature-256': sig,
      },
      body,
    });
  assert.equal((await post(raw)).status, 200);
  // a byte order mark before the same body: other bytes, so not signed (it decoded to the same text before)
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(raw)]);
  assert.equal((await post(bom)).status, 401);
  // an app's own webhook alike
  const st = await v.write('CreateApp', { name: 'sec12fix-i2', config: { compose: COMPOSE12, webhook_secret: fake.app!.webhook_secret } });
  try {
    assert.equal((await post(raw, `/listener/github/app/${st.id}/deploy`)).status, 200, 'the signed ping');
    assert.equal((await post(bom, `/listener/github/app/${st.id}/deploy`)).status, 401);
  } finally {
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
  }
});

test('a delivery whose processing failed is taken again when GitHub redelivers it', async () => {
  const { fake, acme } = await app12();
  const id = `sec12fix-i3-${Date.now()}`;
  // a body Core fails on while it applies it (a repository that is not an object)
  const body = {
    action: 'added',
    installation: { id: acme.id },
    repository_selection: 'all',
    repositories_added: [null],
    repositories_removed: [],
  };
  assert.equal((await fake.deliver('installation_repositories', body, { delivery: id })).status, 503);
  assert.equal(
    (await fake.deliver('installation_repositories', body, { delivery: id })).status,
    503,
    'the redelivery was refused as a replay, not tried again',
  );
  const rows = (await v.read<any[]>('ListGithubAppDeliveries', { limit: 500 })).filter((d) => d.id === id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ok, false);
  assert.match(rows[0].outcome, /^Failed: /);
  // one that was applied is still taken once
  const done = `sec12fix-i3-ok-${Date.now()}`;
  const ping = { zen: done, hook_id: 12 };
  assert.equal((await fake.deliver('ping', ping, { delivery: done })).status, 200);
  assert.equal((await fake.deliver('ping', ping, { delivery: done })).status, 409);
});

test('Core refuses to start on a vault key it cannot read, never replaces it, and says when one is easy to guess', async () => {
  const dir = testDataDir(2);
  const port = testPort(9193);
  const runs: Awaited<ReturnType<typeof bootCore>>[] = [];
  try {
    // a vault.key that does not parse (cut short, a stray edit): everything sealed with it would be lost
    mkdirSync(join(dir, 'keys'), { recursive: true });
    writeFileSync(join(dir, 'keys', 'vault.key'), 'not-a-key\n', { mode: 0o600 });
    const bad = await bootCore(dir, port);
    runs.push(bad);
    assert.equal(bad.up, false, 'Core started on a vault key it cannot read');
    if (bad.proc.exitCode === null) await once(bad.proc, 'exit');
    assert.notEqual(bad.proc.exitCode, 0);
    assert.match(bad.out(), /vault\.key is not a vault key/);
    assert.equal(readFileSync(join(dir, 'keys', 'vault.key'), 'utf8'), 'not-a-key\n', 'the vault key was replaced');
    // a VIGIL_VAULT_KEY that is not 32 bytes: refused at start too
    rmSync(join(dir, 'keys', 'vault.key'));
    const envBad = await bootCore(dir, port, { VIGIL_VAULT_KEY: 'c2hvcnQ=' });
    runs.push(envBad);
    assert.equal(envBad.up, false);
    assert.match(envBad.out(), /VIGIL_VAULT_KEY must be 32 bytes/);
    // 32 bytes, but easy to guess: Core starts and says so
    const weak = await bootCore(dir, port, { VIGIL_VAULT_KEY: 'ab'.repeat(32) });
    runs.push(weak);
    assert.ok(weak.up, weak.out());
    assert.match(weak.out(), /VIGIL_VAULT_KEY looks easy to guess/);
    await weak.stop();
    // none at all: made when first needed, whole (a temporary file, synced, renamed), 0600
    const fresh = await bootCore(dir, port);
    runs.push(fresh);
    assert.ok(fresh.up, fresh.out());
    const signup = await fetch(`http://127.0.0.1:${port}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
    });
    const cookie = (signup.headers.get('set-cookie') ?? '').split(';')[0];
    const made = await fetch(`http://127.0.0.1:${port}/api/v1/CreateGitAccount`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ account: { domain: 'git.sec12fix.invalid', username: 'i4', token: 'sec12fix-i4-token-0123456789' } }),
    });
    assert.equal(made.status, 200, await made.text());
    assert.match(readFileSync(join(dir, 'keys', 'vault.key'), 'utf8'), /^[A-Za-z0-9+/]{43}=\n$/);
    assert.equal(modeOf(join(dir, 'keys', 'vault.key')), 0o600);
    assert.deepEqual(
      readdirSync(join(dir, 'keys')).filter((f) => f.endsWith('.tmp')),
      [],
    );
  } finally {
    for (const r of runs) await r.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('what the GitHub routes tell Settings › GitHub is a one-time flash for that browser, never text in the address', async () => {
  await app12();
  const nav = (path: string, cookie: string) => fetch(`${v.url}${path}`, { headers: { cookie }, redirect: 'manual' });
  const take = async (id: string, cookie: string): Promise<Record<string, string>> =>
    (await fetch(`${v.url}/auth/github-app/flash?f=${encodeURIComponent(id)}`, { headers: { cookie } })).json() as Promise<
      Record<string, string>
    >;
  const r = await nav('/auth/github-app/installed?installation_id=99&setup_action=install', v.cookie);
  assert.equal(r.status, 302);
  const to = new URL(r.headers.get('location') ?? '', v.url);
  assert.equal(to.pathname, '/settings/github');
  assert.deepEqual([...to.searchParams.keys()], ['flash'], `the message travels in the address: ${to.search}`);
  const id = to.searchParams.get('flash')!;
  // another browser (the same admin signed in again) gets nothing; this one gets it once
  const login = await fetch(`${v.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
  });
  const other = (login.headers.get('set-cookie') ?? '').split(';')[0];
  assert.ok(other && other !== v.cookie);
  assert.deepEqual(await take(id, other), {});
  assert.match((await take(id, v.cookie)).error ?? '', /without a state/);
  assert.deepEqual(await take(id, v.cookie), {}, 'a flash is read once');
  assert.deepEqual(await take('made-up-flash', v.cookie), {});
});

test('Core says when the GitHub App is public (anyone can install it)', async () => {
  const { fake } = await app12();
  assert.equal((await v.read('GetGithubApp')).app.public, false, 'a private app');
  fake.app!.manifest.public = true;
  try {
    // a refresh asks GitHub again at once
    await v.write('RefreshGithubAppInstallations', {});
    assert.equal((await v.read('GetGithubApp')).app.public, true, 'a public app was not said to be one');
  } finally {
    fake.app!.manifest.public = false;
    await v.write('RefreshGithubAppInstallations', {}).catch(() => {});
  }
});

/**
 * POST a body that never ends (chunked, `mb` MiB and then nothing): what Core answers, or 'none' when it waits for
 * the rest (it read the body whole before deciding).
 */
function endlessBody(path: string, mb: number, headers: Record<string, string> = {}): Promise<number | 'none'> {
  return new Promise((resolve) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port: v.port,
      path,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'push',
        'x-github-delivery': 'sec12fix-i5',
        'x-hub-signature-256': `sha256=${'0'.repeat(64)}`,
        ...headers,
      },
    });
    const timer = setTimeout(() => {
      req.destroy();
      resolve('none');
    }, 15_000);
    req.on('response', (res) => {
      clearTimeout(timer);
      res.resume();
      req.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', () => {});
    const chunk = Buffer.alloc(1 << 20, 0x20);
    let sent = 0;
    const pump = () => {
      while (sent < mb && !req.destroyed) {
        sent++;
        if (!req.write(chunk)) return void req.once('drain', pump);
      }
    };
    pump();
  });
}

// keep this test last: it leaves 127.0.0.1 refused by the webhook limiter for a minute
test('a webhook body is capped while it streams, and an address over its failures is refused before any is read', async () => {
  // past 25 MiB, refused at once (no Content-Length), on the app's listener and a resource's alike
  assert.equal(await endlessBody('/listener/github-app', 26), 413);
  assert.equal(await endlessBody('/listener/github/app/sec12fix-nothing/deploy', 26), 413);
  // 20 failures in a minute: the next request is refused before its body is read or hashed
  for (let i = 0; i < 20; i++) {
    const r = await fetch(`${v.url}/listener/github-app`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'ping',
        'x-github-delivery': `sec12fix-i5-${i}`,
        'x-hub-signature-256': `sha256=${'0'.repeat(64)}`,
      },
      body: '{}',
    });
    assert.ok([401, 429].includes(r.status), String(r.status));
  }
  assert.equal(await endlessBody('/listener/github-app', 2), 429);
  assert.equal(await endlessBody('/listener/github/app/sec12fix-nothing/deploy', 2), 429);
});

test('an image app may run a build only for a saver with Attach on that build (refsOf reads service.build_id)', async () => {
  const b = await v.write('CreateBuild', { name: 'sec-ia-build', config: {} });
  const rd = await reader('sec-ia-rd');
  await grantTo(rd.id, 'Server', 'local', 'View', ['Attach']);
  let made: any;
  try {
    // no Attach on the build: refused, by id and by name
    await assert.rejects(
      rd.as.write('CreateApp', { name: 'sec-ia-app', config: { source: 'image', server_id: 'local', service: { build_id: b.id } } }),
      /403/,
    );
    await assert.rejects(
      rd.as.write('CreateApp', {
        name: 'sec-ia-app',
        config: { source: 'image', server_id: 'local', service: { build_id: 'sec-ia-build' } },
      }),
      /403/,
    );
    // an app without a build, then pointed at it: refused on update too
    made = await rd.as.write('CreateApp', {
      name: 'sec-ia-app',
      config: { source: 'image', server_id: 'local', service: { image: 'busybox:1.37' } },
    });
    await assert.rejects(rd.as.write('UpdateApp', { app: made.id, config: { service: { image: '', build_id: b.id } } }), /403/);
    // with Attach on the build it goes through
    await grantTo(rd.id, 'Build', b.id, 'View', ['Attach']);
    await rd.as.write('UpdateApp', { app: made.id, config: { service: { image: '', build_id: b.id } } });
  } finally {
    if (made) await v.write('DeleteApp', { app: made.id });
    await v.write('DeleteBuild', { build: b.id });
  }
});
