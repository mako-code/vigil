/**
 * Coverage for what FEATURES.md marks done but untested, each against a real Core (port 9184, or one from VIGIL_TEST_PORT_BASE's range) with its embedded agent on
 * the sandboxed dind (tcp://127.0.0.1:23750); every Docker object made here is named cov-* and removed at the end.
 *
 *   alerts: ServerDisk, ServerVersionMismatch (an agent that reports another version), AppImageUpdateAvailable
 *   (a local registry in dind), BlueprintChangesPending, BuildFailed, WorkflowFailed — each opens,
 *   reaches a Custom alerter (a local HTTP sink) and resolves where its type resolves; the alerter's alert_types,
 *   resources, skip_resources and enabled filters; an alerter's maintenance window holds an open alert and drops a
 *   one-off; keep_alerts_for_days prunes old resolved alerts and deliveries; locked_logins; API key
 *   expiry; prune_images_daily (the PruneImages execution, and the 04:30 timer under a shifted clock).
 *
 *   node --test packages/core/test/coverage.test.ts
 */
import { parseTestResponse } from './api-traffic.ts';
import { fileURLToPath } from 'node:url';
import { DIND } from './dind.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { RUN, runPort, startCore, type Vigil, agentBin } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** the port asked; under VIGIL_TEST_PORT_BASE the helper picks one from its range: what dials Core uses the port it got */
const PORT = 9184;
const REGISTRY_PORT = runPort(15184);
// the containers, images and registry repository it makes on the shared dind carry the run's tag (dind.ts RUN):
// another run's suite never meets them; names that stay in its own Core keep cov-
const P = `cov-${RUN}-`;
const LOCKED = 'cov-locked';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function docker(...args: string[]): string {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    return `ERR ${(e as { stderr?: string }).stderr ?? (e as Error).message}`;
  }
}
const COV_CONTAINERS = [`${P}registry`, `${P}dep-img`, `${P}img-src`, `${P}prune-src`];
const COV_IMAGES = [`localhost:${REGISTRY_PORT}/${P}app:1`, `${P}img:1`, `${P}img:2`, `${P}prune:1`];
/** this run's: a name starting with P, or P's repository on the test registry */
const ours = (name: string) => name.startsWith(P) || name.startsWith(`localhost:${REGISTRY_PORT}/${P}`);
function cleanDocker() {
  // -v: registry:2 declares a volume; without it every run would leave one behind
  const containers = docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n && !n.startsWith('ERR') && ours(n));
  for (const c of new Set([...COV_CONTAINERS, ...containers])) docker('rm', '-f', '-v', c);
  // every image it made (the image apps' too: simg, app-auto), not only the ones named up here
  const images = docker('images', '--format', '{{.Repository}}:{{.Tag}}')
    .split('\n')
    .filter((n) => n && !n.startsWith('ERR') && ours(n));
  for (const i of new Set([...COV_IMAGES, ...images])) docker('rmi', '-f', i);
}

async function until<T>(
  what: string,
  fn: () => Promise<T | undefined | false | null> | T | undefined | false | null,
  ms = 30_000,
  every = 300,
): Promise<T> {
  const t0 = Date.now();
  let err: unknown;
  for (;;) {
    try {
      const r = await fn();
      if (r) return r as T;
    } catch (e) {
      err = e;
    }
    if (Date.now() - t0 > ms)
      throw new Error(`Timed out after ${ms} ms waiting for ${what}${err ? ` (last error: ${(err as Error).message})` : ''}`);
    await sleep(every);
  }
}

// ------------------------------------------------------------------ the alert sink (every alerter's Custom endpoint)
const got: { path: string; body: any; at: number }[] = [];
const sink = createServer((req: IncomingMessage, res: ServerResponse) => {
  let b = '';
  req.on('data', (d) => (b += d));
  req.on('end', () => {
    let body: any = b;
    try {
      body = JSON.parse(b);
    } catch {}
    got.push({ path: req.url ?? '', body, at: Date.now() });
    res.writeHead(200).end('ok');
  });
});
await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
const SINK = `http://127.0.0.1:${(sink.address() as { port: number }).port}`;
/** the alerts an alerter's endpoint received, in order */
const at = (path: string) => got.filter((g) => g.path === path).map((g) => g.body);
const sentOpen = (path: string, id: string) => at(path).find((a) => a.id === id && !a.resolved);

cleanDocker();
const t0 = Date.now();
const v: Vigil = await startCore({ port: PORT, env: { VIGIL_KEEP_ALERTS_FOR_DAYS: '1', VIGIL_LOCKED_LOGINS: LOCKED } });
const QUIET = {
  cpu_warn_at: 100,
  cpu_critical_at: 100,
  memory_warn_at: 100,
  memory_critical_at: 100,
  disk_warn_at: 100,
  disk_critical_at: 100,
};
const serverId: string = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local').id;
await v.write('UpdateServer', { server: serverId, config: QUIET });
const all = await v.write('CreateNotificationChannel', {
  name: 'cov-all',
  config: { endpoint: { type: 'Custom', params: { url: `${SINK}/all` } } },
});

// retention: rows older than keep_alerts_for_days (1), written before the first prune (60 s after Core started)
const DB = join(v.dataDir, 'vigil.db');
const OLD = Date.now() - 3 * 86_400_000;
let seeded = false;
if (existsSync(DB) && Date.now() - t0 < 45_000) {
  const db = new DatabaseSync(DB);
  db.exec('PRAGMA busy_timeout = 5000');
  const ins = db.prepare(
    'INSERT INTO alerts (id, ts, resolved, resolved_ts, level, target_type, target_id, type, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  ins.run(
    'cov-old-resolved',
    OLD,
    1,
    OLD + 1000,
    'Warning',
    'System',
    '',
    'Custom',
    JSON.stringify({ message: 'cov: three days old, resolved' }),
  );
  ins.run('cov-old-open', OLD, 0, null, 'Warning', 'System', '', 'Custom', JSON.stringify({ message: 'cov: three days old, still open' }));
  ins.run(
    'cov-recent-resolved',
    Date.now() - 3_600_000,
    1,
    Date.now() - 3_000_000,
    'Ok',
    'System',
    '',
    'Custom',
    JSON.stringify({ message: 'cov: an hour old, resolved' }),
  );
  db.prepare(
    'INSERT INTO alert_deliveries (id, alerter_id, alert_id, ts, ok, status, error, ms, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('cov-old-delivery', all.id, 'cov-old-resolved', OLD, 1, 200, null, 3, '{}');
  db.close();
  seeded = true;
}

const children: ChildProcess[] = [];
const dirs: string[] = [];
let stopped = false;
after(async () => {
  for (const c of children) c.kill('SIGKILL');
  if (!stopped) await v.stop();
  if (cur && cur !== v) await cur.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  cleanDocker();
  sink.close();
});
let cur: Vigil | undefined;

const alertsOf = (type: string, target?: { type: string; id: string }, extra: object = {}) =>
  v.read<any[]>('ListAlerts', { query: { type, ...(target ? { target } : {}), ...extra } });

// ------------------------------------------------------------------ ServerDisk
test('ServerDisk opens per mount past the disk threshold, reaches the alerter, and resolves (sent) below it', async () => {
  try {
    await v.write('UpdateServer', { server: serverId, config: { ...QUIET, disk_warn_at: 0, disk_critical_at: 100 } });
    const target = { type: 'Server', id: serverId };
    const open = await until(
      'an open ServerDisk alert',
      async () => {
        const xs = await alertsOf('ServerDisk', target, { resolved: false });
        return xs.length ? xs : undefined;
      },
      30_000,
    );
    // one per mount, keyed by its path
    const paths = open.map((a) => a.data.path);
    assert.ok(paths.every(Boolean), `every ServerDisk alert names its mount: ${JSON.stringify(paths)}`);
    assert.equal(new Set(paths).size, paths.length, 'one open alert per mount');
    for (const a of open) {
      assert.equal(a.level, 'Warning');
      assert.equal(typeof a.data.percentage, 'number');
      assert.equal(a.data.warning, 0);
    }
    // a mount below 95 % (the 5-point hysteresis under the restored 100 % threshold closes it there; 94 leaves room for
    // the disk to fill a little while the test runs)
    const pick = open.find((a) => a.data.percentage < 94);
    assert.ok(pick, `a mount under 94 % to resolve: ${open.map((a) => `${a.data.path} ${a.data.percentage}`).join(', ')}`);
    const sent = await until('ServerDisk at the endpoint', () => sentOpen('/all', pick.id));
    assert.equal(sent.type, 'ServerDisk');
    assert.equal(sent.level, 'Warning');
    assert.equal(sent.data.path, pick.data.path);
    assert.match(sent.title, new RegExp(`^Disk ${pick.data.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} at .*% on local`));
    // one alert per mount however many polls see it
    await sleep(4500);
    assert.equal((await alertsOf('ServerDisk', target, { resolved: false })).filter((a) => a.data.path === pick.data.path).length, 1);
    assert.equal(at('/all').filter((a) => a.id === pick.id && !a.resolved).length, 1, 'sent once');

    await v.write('UpdateServer', { server: serverId, config: QUIET });
    const gone = await until('ServerDisk resolved', async () => {
      const a = await v.read('GetAlert', { id: pick.id });
      return a.resolved ? a : undefined;
    });
    assert.ok(gone.resolved_ts >= gone.ts);
    const res = await until('the ServerDisk resolution at the endpoint', () => at('/all').find((a) => a.id === pick.id && a.resolved));
    assert.equal(res.level, 'Ok');
    assert.match(res.title, /^Disk .* back to .*% on local/);
  } finally {
    await v.write('UpdateServer', { server: serverId, config: QUIET });
  }
});

// ------------------------------------------------------------------ ServerVersionMismatch
/** an outbound agent, the real one (the Go agent), that says it runs `version`, dialling the Core on `port` (the helper's, under a port base) */
function fakeAgent(version: string, rootDir: string, onboardingKey: string, corePub: string, name: string, port = v.port) {
  let out = '';
  const proc = spawn(agentBin(), [], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      DOCKER_HOST: DIND,
      VIGIL_ROOT_DIR: rootDir,
      VIGIL_VERSION: version,
      VIGIL_CORE_ADDRESS: `ws://127.0.0.1:${port}`,
      VIGIL_ONBOARDING_KEY: onboardingKey,
      VIGIL_CORE_PUBLIC_KEYS: corePub,
      VIGIL_CONNECT_AS: name,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  children.push(proc);
  return { proc, out: () => out };
}

test('ServerVersionMismatch opens when an agent reports another version, reaches the alerter, and resolves when it matches', async () => {
  const core = await v.read('GetCoreInfo');
  const coreVersion = (await v.read('GetVersion')).version;
  const key = await v.write('CreateOnboardingKey', { name: 'cov-old', tags: [] });
  const dir = mkdtempSync(join(tmpdir(), 'cov-agent-'));
  dirs.push(dir);
  let a = fakeAgent('0.0.1-cov', dir, key.key, core.public_key, 'cov-oldagent');
  const server = await until(
    `cov-oldagent to connect:\n${a.out()}`,
    async () => (await v.read<any[]>('ListServers')).find((s) => s.name === 'cov-oldagent' && s.state === 'Ok'),
    30_000,
  );
  try {
    await v.write('UpdateServer', { server: server.id, config: QUIET });
    assert.equal(server.info.version, '0.0.1-cov', 'Core keeps the version the agent said');
    const target = { type: 'Server', id: server.id };
    const open = await until(
      'an open ServerVersionMismatch',
      async () => (await alertsOf('ServerVersionMismatch', target, { resolved: false }))[0],
      20_000,
    );
    assert.equal(open.level, 'Warning');
    assert.equal(open.data.server_version, '0.0.1-cov');
    assert.equal(open.data.core_version, coreVersion);
    const sent = await until('ServerVersionMismatch at the endpoint', () => sentOpen('/all', open.id));
    assert.equal(sent.title, `cov-oldagent runs agent 0.0.1-cov, Core runs ${coreVersion}`);
    // the embedded agent (same version) never raises it
    assert.equal((await alertsOf('ServerVersionMismatch', { type: 'Server', id: serverId })).length, 0);

    // the agent comes back on Core's version: resolved, and the resolution is sent
    a.proc.kill('SIGTERM');
    await until('the old agent to exit', () => a.proc.exitCode !== null || a.proc.signalCode !== null, 10_000);
    // (the disconnect alone does not close it: within 15 s of the server's creation Core waits; past that it would)
    const stillOpen = (await v.read('GetAlert', { id: open.id })).resolved === false;
    const respawned = Date.now();
    a = fakeAgent(coreVersion, dir, key.key, core.public_key, 'cov-oldagent');
    const back = await until(
      `cov-oldagent to reconnect on ${coreVersion}:\n${a.out()}`,
      async () => {
        const s = (await v.read<any[]>('ListServers')).find((x) => x.id === server.id);
        return s?.state === 'Ok' && s.info.version === coreVersion ? Date.now() : undefined;
      },
      30_000,
    );
    const gone = await until(
      'ServerVersionMismatch resolved',
      async () => {
        const x = await v.read('GetAlert', { id: open.id });
        return x.resolved ? x : undefined;
      },
      20_000,
    );
    assert.ok(gone.resolved_ts >= gone.ts);
    // closed by the matching version, not by the disconnect in between
    if (stillOpen)
      assert.ok(gone.resolved_ts >= respawned, `resolved at ${gone.resolved_ts}, before the matching agent started (${respawned})`);
    assert.ok(gone.resolved_ts <= back + 10_000);
    const res = await until('the resolution at the endpoint', () => at('/all').find((x) => x.id === open.id && x.resolved));
    assert.equal(res.level, 'Ok');
    assert.equal(res.title, "cov-oldagent's agent matches Core again");
    await sleep(5000);
    assert.equal(
      (await alertsOf('ServerVersionMismatch', target, { resolved: false })).length,
      0,
      'it does not open again on a matching version',
    );
  } finally {
    a.proc.kill('SIGTERM');
    await v.write('DeleteServer', { server: server.id }).catch(() => {});
  }
});

// ------------------------------------------------------------------ AppImageUpdateAvailable (an image app)
test('AppImageUpdateAvailable: an image app sees a newer image under its tag (local registry in dind) raises it once and it reaches the alerter', async () => {
  const ref = `localhost:${REGISTRY_PORT}/${P}app:1`;
  const reg = docker('run', '-d', '--name', `${P}registry`, '-p', `${REGISTRY_PORT}:5000`, 'registry:2');
  assert.ok(!reg.startsWith('ERR'), reg);
  // two distinct images made without a build: commits of one container
  const src = docker('create', '--name', `${P}img-src`, 'busybox:1.37', 'true');
  assert.ok(!src.startsWith('ERR'), src);
  assert.ok(!docker('commit', '--change', 'ENV COV=1', `${P}img-src`, `${P}img:1`).startsWith('ERR'));
  assert.ok(!docker('commit', '--change', 'ENV COV=2', `${P}img-src`, `${P}img:2`).startsWith('ERR'));
  docker('tag', `${P}img:1`, ref);
  await until('the first push to the registry', () => !docker('push', ref).startsWith('ERR'), 30_000, 1000);
  const d = await v.write('CreateApp', {
    name: `${P}dep-img`,
    config: {
      server_id: 'local',
      source: 'image',
      service: { image: ref, networks: 'bridge', command: 'sleep 3600', restart: 'no', stop_timeout_s: 1 },
      check_updates: true,
    },
  });
  try {
    const u = await v.run('DeployApp', { app: d.id });
    assert.ok(u.success, v.logsOf(u));
    const first = await v.write('CheckAppForUpdate', { app: d.id });
    assert.equal(first.update_available, false, `nothing newer yet: ${JSON.stringify(first)}`);
    assert.equal((await alertsOf('AppImageUpdateAvailable', { type: 'App', id: d.id })).length, 0);

    // a newer image pushed under the same tag
    docker('tag', `${P}img:2`, ref);
    const pushed = docker('push', ref);
    assert.ok(!pushed.startsWith('ERR'), pushed);
    const second = await v.write('CheckAppForUpdate', { app: d.id });
    assert.equal(second.update_available, true, `the newer image is seen: ${JSON.stringify(second)}`);
    assert.equal((await v.read('GetApp', { app: d.id })).info.update_available, true);
    const alert = await until(
      'an AppImageUpdateAvailable alert',
      async () => (await alertsOf('AppImageUpdateAvailable', { type: 'App', id: d.id }))[0],
      10_000,
    );
    // an event: recorded resolved
    assert.equal(alert.resolved, true);
    assert.equal(alert.level, 'Ok');
    assert.equal(alert.data.image, ref);
    assert.equal(alert.data.server_id, serverId);
    const sent = await until('the alert at the endpoint', () => at('/all').find((x) => x.id === alert.id));
    assert.equal(sent.title, `A newer ${ref} is out for app in app ${P}dep-img`);
    // once per update: checking again does not raise it again
    await v.write('CheckAppForUpdate', { app: d.id });
    await sleep(1500);
    assert.equal((await alertsOf('AppImageUpdateAvailable', { type: 'App', id: d.id })).length, 1);
    // redeployed on the new image: the flag clears
    const r = await v.run('DeployApp', { app: d.id });
    assert.ok(r.success, v.logsOf(r));
    const third = await v.write('CheckAppForUpdate', { app: d.id });
    assert.equal(third.update_available, false, JSON.stringify(third));
    await until('update_available cleared', async () => (await v.read('GetApp', { app: d.id })).info.update_available === false, 10_000);
  } finally {
    await v.run('DestroyApp', { app: d.id }).catch(() => {});
    await v.write('DeleteApp', { app: d.id }).catch(() => {});
  }
});

test('AppAutoUpdated: an app set to auto update by a non-admin is redeployed on a newer image and raises it', async () => {
  const ref = `localhost:${REGISTRY_PORT}/${P}app-auto:1`;
  if (!docker('ps', '--format', '{{.Names}}').split('\n').includes(`${P}registry`)) {
    const reg = docker('run', '-d', '--name', `${P}registry`, '-p', `${REGISTRY_PORT}:5000`, 'registry:2');
    assert.ok(!reg.startsWith('ERR'), reg);
  }
  docker('rm', '-f', `${P}img-src3`);
  assert.ok(!docker('create', '--name', `${P}img-src3`, 'busybox:1.37', 'true').startsWith('ERR'));
  assert.ok(!docker('commit', '--change', 'ENV COV=1', `${P}img-src3`, `${P}simg:1`).startsWith('ERR'));
  assert.ok(!docker('commit', '--change', 'ENV COV=2', `${P}img-src3`, `${P}simg:2`).startsWith('ERR'));
  assert.ok(!docker('tag', `${P}simg:1`, ref).startsWith('ERR'));
  await until('the first push to the registry', () => !docker('push', ref).startsWith('ERR'), 30_000, 1000);
  const s = await v.write('CreateApp', {
    name: `${P}app-auto`,
    config: { server_id: 'local', check_updates: true, compose: `services:\n  app:\n    image: ${ref}\n    command: ["sleep", "3600"]\n` },
  });
  try {
    const initial = await v.run('DeployApp', { app: s.id });
    assert.ok(initial.success, v.logsOf(initial));
    await v.as('cov-app-user', 'cov-app-password-1');
    const user = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'cov-app-user');
    await v.write('UpdateUserCreateRights', { user: user.id, enabled: true });
    const as = await v.as('cov-app-user', 'cov-app-password-1');
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: user.id },
      resource_target: { type: 'App', id: s.id },
      permission: { level: 'Manage' },
    });
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: user.id },
      resource_target: { type: 'Server', id: serverId },
      permission: { level: 'View', specific: ['Attach'] },
    });
    await as.write('UpdateApp', { app: s.id, config: { auto_update: true } });
    docker('tag', `${P}simg:2`, ref);
    assert.ok(!docker('push', ref).startsWith('ERR'));
    const g = await v.run('RunAutoUpdates', {});
    assert.ok(g.success, v.logsOf(g));
    const alert = await until(
      'an AppAutoUpdated alert',
      async () => (await alertsOf('AppAutoUpdated', { type: 'App', id: s.id }))[0],
      90_000,
      500,
    );
    assert.equal(alert.level, 'Ok');
    await until('the alert at the endpoint', () => at('/all').find((x) => x.id === alert.id));
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
    docker('rm', '-f', `${P}img-src3`);
  }
});

// ------------------------------------------------------------------ BlueprintChangesPending
const syncYaml = (app: string) =>
  `kind: App\nname: ${app}\nconfig:\n  server: local\n  compose: |\n    services:\n      x:\n        image: busybox:1.37\n        command: ["sleep", "3600"]\n`;

test('BlueprintChangesPending opens when a sync has changes waiting, reaches the alerter, and resolves (sent) once ApplyBlueprint applies them', async () => {
  const s = await v.write('CreateBlueprint', { name: 'cov-sync', config: { script_steps: true, file_contents: syncYaml('cov-sync-app') } });
  try {
    await v.write('RefreshBlueprintPlan', { blueprint: s.id });
    const target = { type: 'Blueprint', id: s.id };
    const open = await until(
      'an open BlueprintChangesPending',
      async () => (await alertsOf('BlueprintChangesPending', target, { resolved: false }))[0],
      15_000,
    );
    assert.equal(open.level, 'Ok');
    assert.ok(open.data.count >= 1, JSON.stringify(open.data));
    const sent = await until('the alert at the endpoint', () => sentOpen('/all', open.id));
    assert.equal(sent.title, 'Blueprint cov-sync has changes waiting');
    // a refresh with the same plan keeps the one alert
    await v.write('RefreshBlueprintPlan', { blueprint: s.id });
    await sleep(1000);
    assert.equal((await alertsOf('BlueprintChangesPending', target, { resolved: false })).length, 1);

    const run = await v.run('ApplyBlueprint', { blueprint: s.id });
    assert.ok(run.success, v.logsOf(run));
    assert.ok(await v.read('GetApp', { app: 'cov-sync-app' }));
    const gone = await until(
      'BlueprintChangesPending resolved after ApplyBlueprint',
      async () => {
        const a = await v.read('GetAlert', { id: open.id });
        return a.resolved ? a : undefined;
      },
      20_000,
    );
    assert.ok(gone.resolved_ts >= gone.ts);
    const res = await until('the resolution at the endpoint', () => at('/all').find((a) => a.id === open.id && a.resolved));
    assert.equal(res.level, 'Ok');
    assert.equal(res.title, 'Blueprint cov-sync has nothing waiting');
  } finally {
    await v.write('DeleteApp', { app: 'cov-sync-app' }).catch(() => {});
    await v.write('DeleteBlueprint', { blueprint: s.id }).catch(() => {});
  }
});

// ------------------------------------------------------------------ BuildFailed, WorkflowFailed

/** a git source nothing answers (port 9 refuses): the clone fails at once, and nothing is ever built */
const NO_GIT = { git_provider: '127.0.0.1:9', git_https: false, repo: 'cov/nothing', branch: 'main' };

test('BuildFailed: a build whose source cannot be cloned raises it with the update and the error, and it reaches the alerter', async () => {
  const b = await v.write('CreateBuild', { name: 'cov-build-bad', config: { server_id: 'local', ...NO_GIT } });
  const u = await v.run('RunBuild', { build: b.id }, 120_000);
  assert.equal(u.success, false, v.logsOf(u));
  const failed = u.logs.find((l: any) => !l.success);
  assert.match(`${failed?.stage} ${failed?.command}`, /clone/i, v.logsOf(u));
  const alert = await until('a BuildFailed alert', async () => (await alertsOf('BuildFailed', { type: 'Build', id: b.id }))[0], 10_000);
  assert.equal(alert.resolved, true, 'an event: recorded resolved');
  assert.equal(alert.level, 'Warning');
  assert.equal(alert.data.run_id, u.id);
  assert.match(String(alert.data.error), new RegExp(`^${failed.stage} failed`));
  const sent = await until('BuildFailed at the endpoint', () => at('/all').find((a) => a.id === alert.id));
  assert.match(sent.title, /^Build cov-build-bad( v\d+\.\d+\.\d+)? failed$/);
  assert.equal(sent.data.run_id, u.id);
  assert.match(sent.message, new RegExp(`${failed.stage} failed`));
  assert.equal((await alertsOf('BuildFailed', { type: 'Build', id: b.id })).length, 1, 'one alert for one failure');
});

// Bug found here: for a build with no repo (a Dockerfile written in Vigil), Core runs before_build through `command.run`
// with the build directory as its cwd before anything has made that directory, so `sh` cannot spawn (ENOENT) and the
// command never runs; the build fails on every run.
test('before_build runs on a build defined in Vigil (no repo): its output is in the log', async () => {
  const b = await v.write('CreateBuild', {
    name: 'cov-build-pre',
    config: { server_id: 'local', dockerfile: 'FROM busybox:1.37\n', before_build: { path: '', command: 'echo cov-pre; exit 3' } },
  });
  try {
    const u = await v.run('RunBuild', { build: b.id }, 120_000);
    assert.equal(u.success, false, v.logsOf(u));
    const pre = u.logs.find((l: any) => l.stage === 'Pre build');
    assert.ok(pre, v.logsOf(u));
    assert.doesNotMatch(pre.stderr, /ENOENT/, v.logsOf(u));
    assert.match(pre.stdout, /cov-pre/, v.logsOf(u));
  } finally {
    await v.write('DeleteBuild', { build: b.id }).catch(() => {});
  }
});

const BOOM = { steps: [{ kind: 'call', name: 'Boom', call: 'DeployApp', params: { app: 'cov-no-such-stack' } }] };

test('WorkflowFailed: a workflow whose step fails raises one alert, it reaches the alerter; alert_on_failure off raises none', async () => {
  const a = await v.write('CreateWorkflow', { name: 'cov-act-fail', config: BOOM });
  try {
    const u = await v.run('RunWorkflow', { workflow: a.id }, 60_000);
    assert.equal(u.success, false, v.logsOf(u));
    assert.match(v.logsOf(u), /cov-no-such-stack/);
    const alert = await until(
      'an WorkflowFailed alert',
      async () => (await alertsOf('WorkflowFailed', { type: 'Workflow', id: a.id }))[0],
      10_000,
    );
    assert.equal(alert.resolved, true);
    assert.equal(alert.level, 'Warning');
    const sent = await until('WorkflowFailed at the endpoint', () => at('/all').find((x) => x.id === alert.id));
    assert.equal(sent.title, 'Workflow cov-act-fail failed');
    // the module's report and the run's are one alert, sent once, that keeps the update and the error
    await sleep(2000);
    const stored = await alertsOf('WorkflowFailed', { type: 'Workflow', id: a.id });
    assert.equal(stored.length, 1, 'one alert for one failure');
    assert.equal(at('/all').filter((x) => x.type === 'WorkflowFailed' && x.target.id === a.id).length, 1, 'sent once');
    assert.equal(stored[0].data.run_id, u.id);
    assert.match(String(stored[0].data.error), /Step 1 \(Boom\) failed/);
    // what was sent says why (the run's report)
    assert.equal(sent.data.run_id, u.id, `sent: ${JSON.stringify(sent.data)}`);
    assert.match(sent.message, /Step 1 \(Boom\) failed/);

    // alert_on_failure = false: no alert
    await v.write('UpdateWorkflow', { workflow: a.id, config: { alert_on_failure: false } });
    const u2 = await v.run('RunWorkflow', { workflow: a.id }, 60_000);
    assert.equal(u2.success, false);
    await sleep(3000);
    assert.equal((await alertsOf('WorkflowFailed', { type: 'Workflow', id: a.id })).length, 1, 'alert_on_failure off raised an alert');
  } finally {
    await v.write('DeleteWorkflow', { workflow: a.id }).catch(() => {});
  }
});

// ------------------------------------------------------------------ the alerter's filters
test('alerter filters: alert_types, resources, skip_resources and enabled decide who is sent what', async () => {
  const mk = (name: string, path: string, extra: object) =>
    v.write('CreateNotificationChannel', { name, config: { endpoint: { type: 'Custom', params: { url: `${SINK}${path}` } }, ...extra } });
  const a1 = await v.write('CreateWorkflow', { name: 'cov-flt-1', config: BOOM });
  const a2 = await v.write('CreateWorkflow', { name: 'cov-flt-2', config: BOOM });
  const made = [
    await mk('cov-types', '/types', { alert_types: ['WorkflowFailed'] }),
    await mk('cov-res', '/res', { resources: [{ type: 'Workflow', id: a1.id }] }),
    await mk('cov-except', '/except', { skip_resources: [{ type: 'Workflow', id: a1.id }] }),
    await mk('cov-off', '/off', { enabled: false }),
  ];
  const b = await v.write('CreateBuild', { name: 'cov-build-flt', config: { server_id: 'local', ...NO_GIT } });
  try {
    // the alert_types list keeps only real types
    const types = await v.read('GetNotificationChannel', { channel: made[0].id });
    assert.deepEqual(types.config.alert_types, ['WorkflowFailed']);
    assert.equal(made[3].state ?? (await v.read('GetNotificationChannel', { channel: made[3].id })).state, 'Disabled');

    const [u1, u2, ub] = await Promise.all([
      v.run('RunWorkflow', { workflow: a1.id }, 60_000),
      v.run('RunWorkflow', { workflow: a2.id }, 60_000),
      v.run('RunBuild', { build: b.id }, 60_000),
    ]);
    assert.ok(!u1.success && !u2.success && !ub.success);
    const id = async (type: string, t: { type: string; id: string }) =>
      (await until(`${type} on ${t.id}`, async () => (await alertsOf(type, t))[0], 10_000)).id as string;
    const x1 = await id('WorkflowFailed', { type: 'Workflow', id: a1.id });
    const x2 = await id('WorkflowFailed', { type: 'Workflow', id: a2.id });
    const xb = await id('BuildFailed', { type: 'Build', id: b.id });
    // the unfiltered alerter got all three; the others were sent in the same breath
    await until('all three at the unfiltered alerter', () => [x1, x2, xb].every((x) => at('/all').some((a) => a.id === x)));
    await sleep(2000);
    const ids = (p: string) => new Set(at(p).map((a) => a.id));
    const types1 = ids('/types');
    assert.ok(types1.has(x1) && types1.has(x2), 'alert_types: WorkflowFailed is sent');
    assert.ok(!types1.has(xb), 'alert_types: BuildFailed is not');
    const res = ids('/res');
    assert.ok(res.has(x1), 'resources: the listed workflow is sent');
    assert.ok(!res.has(x2) && !res.has(xb), 'resources: others are not');
    const exc = ids('/except');
    assert.ok(!exc.has(x1), 'skip_resources: the excepted workflow is not sent');
    assert.ok(exc.has(x2) && exc.has(xb), 'skip_resources: the others are');
    assert.ok(![x1, x2, xb].some((x) => ids('/off').has(x)), 'a disabled alerter is sent nothing');
    // what was sent is recorded per alerter
    const del = await v.read<any[]>('ListNotificationDeliveries', { channel: made[1].id });
    assert.ok(del.some((d) => d.alert_id === x1 && d.ok));
    assert.ok(!del.some((d) => d.alert_id === x2));
  } finally {
    for (const m of made) await v.write('DeleteNotificationChannel', { channel: m.id }).catch(() => {});
    for (const x of [a1, a2]) await v.write('DeleteWorkflow', { workflow: x.id }).catch(() => {});
    await v.write('DeleteBuild', { build: b.id }).catch(() => {});
  }
});

// ------------------------------------------------------------------ an alerter's maintenance window
test("an alerter's maintenance window holds an open alert until it ends (then sends it) and drops a one-off alert", async () => {
  const start = new Date(Date.now() - 5 * 60_000);
  const w = {
    name: 'cov-now',
    schedule_type: 'Daily',
    hour: start.getUTCHours(),
    minute: start.getUTCMinutes(),
    duration_minutes: 60,
    timezone: 'UTC',
    enabled: true,
  };
  const m = await v.write('CreateNotificationChannel', {
    name: 'cov-maint',
    config: { endpoint: { type: 'Custom', params: { url: `${SINK}/maint` } }, maintenance_windows: [w] },
  });
  const s = await v.write('CreateBlueprint', {
    name: 'cov-sync-held',
    config: { script_steps: true, file_contents: syncYaml('cov-sync-held-app') },
  });
  const a = await v.write('CreateWorkflow', { name: 'cov-act-held', config: BOOM });
  try {
    const listed = (await v.read<any[]>('ListNotificationChannels')).find((x) => x.id === m.id);
    assert.equal(listed.info.in_maintenance, true);
    // an open alert (stateful) and a one-off (event) while the window is open
    await v.write('RefreshBlueprintPlan', { blueprint: s.id });
    const held = await until(
      'BlueprintChangesPending open',
      async () => (await alertsOf('BlueprintChangesPending', { type: 'Blueprint', id: s.id }, { resolved: false }))[0],
      15_000,
    );
    await v.run('RunWorkflow', { workflow: a.id }, 60_000);
    const once = await until('WorkflowFailed', async () => (await alertsOf('WorkflowFailed', { type: 'Workflow', id: a.id }))[0], 10_000);
    await until(
      'both at the unfiltered alerter',
      () => at('/all').some((x) => x.id === held.id) && at('/all').some((x) => x.id === once.id),
    );
    await sleep(3000);
    assert.ok(!at('/maint').some((x) => x.id === held.id), 'the open alert was sent during the window');
    assert.ok(!at('/maint').some((x) => x.id === once.id), 'the one-off was sent during the window');

    // the window goes: the open alert, still open, goes out then; the one-off stays dropped
    await v.write('UpdateNotificationChannel', { channel: m.id, config: { maintenance_windows: [] } });
    const sent = await until('the held alert sent after the window', () => sentOpen('/maint', held.id), 15_000);
    assert.equal(sent.type, 'BlueprintChangesPending');
    await sleep(3000);
    assert.equal(at('/maint').filter((x) => x.id === held.id && !x.resolved).length, 1, 'sent once');
    assert.ok(!at('/maint').some((x) => x.id === once.id), 'the one-off was sent after the window');
  } finally {
    await v.write('DeleteBlueprint', { blueprint: s.id }).catch(() => {});
    await v.write('DeleteWorkflow', { workflow: a.id }).catch(() => {});
    await v.write('DeleteNotificationChannel', { channel: m.id }).catch(() => {});
  }
});

// ------------------------------------------------------------------ locked_logins
async function login(username: string, password: string) {
  const r = await fetch(`${v.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  return { status: r.status, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
}
const asCookie =
  (cookie: string) =>
  async (name: string, params: object = {}) => {
    const r = await fetch(`${v.url}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(params),
    });
    const text = await r.text();
    return { status: r.status, body: parseTestResponse(r, text) };
  };

test('locked_logins: a locked user cannot change their password or username, nor can an admin set it; others can', async () => {
  const locked = await v.write('CreateLocalUser', { username: LOCKED, password: 'cov-locked-pw-1' });
  const free = await v.write('CreateLocalUser', { username: 'cov-free', password: 'cov-free-pw-1' });
  const s = await login(LOCKED, 'cov-locked-pw-1');
  assert.equal(s.status, 200);
  const call = asCookie(s.cookie);
  // the browser's route
  const pw = await fetch(`${v.url}/auth/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: s.cookie },
    body: JSON.stringify({ current: 'cov-locked-pw-1', password: 'cov-locked-pw-2' }),
  });
  assert.equal(pw.status, 403);
  assert.match(((await pw.json()) as { error: string }).error, /locked/);
  // the API's
  const up = await call('UpdateUserPassword', { current: 'cov-locked-pw-1', password: 'cov-locked-pw-2' });
  assert.equal(up.status, 403);
  assert.match(up.body.error, /locked/);
  const un = await call('UpdateUsername', { username: 'cov-locked-renamed' });
  assert.equal(un.status, 403);
  // an admin cannot set it either
  await assert.rejects(v.write('SetUserPassword', { user: locked.id, password: 'cov-locked-pw-3' }), /403.*locked/);
  // nothing changed: the old password works, the new ones do not, the name is the same
  assert.equal((await login(LOCKED, 'cov-locked-pw-1')).status, 200);
  for (const p of ['cov-locked-pw-2', 'cov-locked-pw-3']) assert.notEqual((await login(LOCKED, p)).status, 200);
  assert.ok((await v.read<any[]>('ListUsers')).some((u) => u.id === locked.id && u.username === LOCKED));
  // the locked user still works otherwise
  assert.equal((await call('GetVersion')).status, 200);

  // an unlocked user can do all of it (so the 403s above are the lock)
  const f = asCookie((await login('cov-free', 'cov-free-pw-1')).cookie);
  assert.equal((await f('UpdateUsername', { username: 'cov-free-2' })).status, 200);
  const fp = await f('UpdateUserPassword', { current: 'cov-free-pw-1', password: 'cov-free-pw-2' });
  assert.equal(fp.status, 200, JSON.stringify(fp.body));
  assert.equal((await login('cov-free-2', 'cov-free-pw-2')).status, 200);
  await v.write('SetUserPassword', { user: free.id, password: 'cov-free-pw-3' });
  assert.equal((await login('cov-free-2', 'cov-free-pw-3')).status, 200);
});

// ------------------------------------------------------------------ API key expiry
async function withKey(k: { key: string; secret: string }, name = 'GetVersion') {
  const r = await fetch(`${v.url}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
    body: '{}',
  });
  await r.arrayBuffer();
  return r.status;
}
function wsStatus(k: { key: string; secret: string }): Promise<number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${v.port}/ws`, { headers: { 'x-api-key': k.key, 'x-api-secret': k.secret } });
    ws.on('open', () => {
      ws.close();
      resolve(101);
    });
    ws.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    ws.on('error', () => resolve(-1));
  });
}

test('API keys: an expired key is refused (API and live socket), one that expires works until then, one without expiry keeps working', async () => {
  const never = await v.write('CreateApiKey', { name: 'cov-never' });
  // a key is never made already expired: one that ends a moment from now stands in for it
  await assert.rejects(v.write('CreateApiKey', { name: 'cov-past', expires: Date.now() - 60_000 }), /400.*cannot expire in the past/);
  const expired = await v.write('CreateApiKey', { name: 'cov-expired', expires: Date.now() + 1000 });
  const soon = await v.write('CreateApiKey', { name: 'cov-soon', expires: Date.now() + 6000 });
  await sleep(1300);
  try {
    assert.equal(await withKey(never), 200);
    assert.equal(await wsStatus(never), 101);
    assert.equal(await withKey(expired), 401, 'an expired key was let in');
    assert.equal(await wsStatus(expired), 401, 'an expired key opened the live socket');
    assert.equal(await withKey(soon), 200, 'a key before its expiry');
    assert.equal(await wsStatus(soon), 101);
    const listed = (await v.read<any[]>('ListApiKeys')).find((k) => k.key === soon.key);
    assert.ok(listed.expires > Date.now() - 10_000, 'the expiry is kept');
    await sleep(5000);
    assert.equal(await withKey(soon), 401, 'a key past its expiry was let in');
    assert.equal(await wsStatus(soon), 401);
    assert.equal(await withKey(never), 200);
    // a service user's key too
    const svc = await v.write('CreateServiceUser', { username: 'cov-svc', description: 'coverage' });
    const sk = await v.write('CreateApiKeyForServiceUser', { user: svc.id, name: 'cov-svc-expired', expires: Date.now() + 800 });
    await sleep(1000);
    assert.equal(await withKey(sk), 401);
    // and a wrong secret on a good key
    assert.equal(await withKey({ key: never.key, secret: 'nope' }), 401);
  } finally {
    for (const k of [never, expired, soon]) await v.write('DeleteApiKey', { key: k.key }).catch(() => {});
  }
});

// ------------------------------------------------------------------ prune_images_daily: the execution
/** an image made dangling by committing twice to one tag (no build) */
function danglingImage(): string {
  docker('rm', '-f', `${P}prune-src`);
  assert.ok(!docker('create', '--name', `${P}prune-src`, 'busybox:1.37', 'true').startsWith('ERR'));
  const first = docker('commit', '--change', 'ENV COV_PRUNE=1', `${P}prune-src`, `${P}prune:1`);
  assert.ok(first.startsWith('sha256:'), first);
  const second = docker('commit', '--change', 'ENV COV_PRUNE=2', `${P}prune-src`, `${P}prune:1`);
  assert.ok(second.startsWith('sha256:'), second);
  assert.equal(docker('image', 'inspect', '-f', '{{len .RepoTags}}', first), '0', 'the first commit is dangling');
  return first;
}

test('prune_images_daily: off for a new server; PruneImages (the execution the daily job starts) removes a dangling image and keeps tagged ones', async () => {
  // a new server's prune_images_daily is off (first-run-and-vault-key.test.ts)
  assert.equal((await v.read('GetServer', { server: serverId })).config.prune_images_daily, false);
  const dangling = danglingImage();
  const u = await v.run('PruneImages', { server: serverId }, 120_000);
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /image prune/);
  assert.match(docker('image', 'inspect', dangling), /^ERR/, 'the dangling image is gone');
  assert.ok(!docker('image', 'inspect', `${P}prune:1`).startsWith('ERR'), 'a tagged image stays');
});

// ------------------------------------------------------------------ keep_alerts_for_days (last: the prune runs 60 s after start)
test('keep_alerts_for_days: resolved alerts and deliveries older than it are pruned; open and recent ones stay', async () => {
  assert.ok(seeded, 'the old rows were written before the first prune');
  const status = (id: string) =>
    v.read('GetAlert', { id }).then(
      () => 200,
      (e: { status?: number }) => e.status ?? 0,
    );
  await until('the old resolved alert pruned', async () => (await status('cov-old-resolved')) === 404, 120_000, 2000);
  assert.ok(Date.now() - t0 >= 55_000, 'pruned by the scheduled job (60 s after start), not before');
  assert.equal(await status('cov-old-open'), 200, 'an open alert is kept however old');
  assert.equal(await status('cov-recent-resolved'), 200, 'a recent one is kept');
  const del = await v.read<any[]>('ListNotificationDeliveries', { channel: all.id, limit: 200 });
  assert.ok(!del.some((d) => d.id === 'cov-old-delivery'), 'the old delivery is pruned');
  assert.ok(del.length > 0, 'recent deliveries stay');
  await v.write('CloseAlert', { id: 'cov-old-open' });
});

// ------------------------------------------------------------------ prune_images_daily: the 04:30 timer, the flag and the selection
// Core's clock is shifted (a preloaded Date) so its local 04:30 comes 45 s after it starts; its own server prunes,
// a connected server with prune_images_daily off does not. Runs last, on a fresh Core on the same port.
test('prune_images_daily: at 04:30 Core prunes images as System on each connected server that asks for it, and only those', async () => {
  await v.stop();
  stopped = true;
  const fireIn = 50_000;
  const now = Date.now();
  const at0430 = new Date(now + fireIn);
  at0430.setUTCHours(4, 30, 0, 0);
  if (at0430.getTime() < now + fireIn) at0430.setUTCDate(at0430.getUTCDate() + 1);
  const shift = at0430.getTime() - (now + fireIn);
  const preload = `data:text/javascript,${encodeURIComponent(
    `const O=${shift};const R=Date;class D extends R{constructor(...a){if(a.length===0)super(R.now()+O);else super(...a)}static now(){return R.now()+O}static [Symbol.hasInstance](x){return x instanceof R}}globalThis.Date=D;`,
  )}`;
  const c = await startCore({ port: PORT, env: { TZ: 'UTC', VIGIL_TIMEZONE: 'UTC', NODE_OPTIONS: `--import=${preload}` } });
  cur = c;
  const local = (await c.read<any[]>('ListServers')).find((s) => s.name === 'local');
  assert.equal(local.state, 'Ok', 'the local server connects under the shifted clock');
  // a new server's prune_images_daily is off: this one asks for it
  await c.write('UpdateServer', { server: local.id, config: { prune_images_daily: true } });
  // a second server that says no
  const info = await c.read('GetCoreInfo');
  const key = await c.write('CreateOnboardingKey', { name: 'cov-noprune', tags: [] });
  const dir = mkdtempSync(join(tmpdir(), 'cov-agent-np-'));
  dirs.push(dir);
  const ag = fakeAgent((await c.read('GetVersion')).version, dir, key.key, info.public_key, 'cov-noprune', c.port);
  const other = await until(
    `cov-noprune to connect:\n${ag.out()}`,
    async () => (await c.read<any[]>('ListServers')).find((s) => s.name === 'cov-noprune' && s.state === 'Ok'),
    20_000,
  );
  await c.write('UpdateServer', { server: other.id, config: { prune_images_daily: false } });
  assert.ok(Date.now() < now + fireIn - 3000, 'set up before the timer fires');
  const dangling = danglingImage();
  const pruned = await until(
    'a PruneImages run by System',
    async () => (await c.read<any[]>('ListActivity', { limit: 50 })).find((u) => u.operation === 'PruneImages'),
    fireIn + 30_000,
    1000,
  );
  assert.equal(pruned.operator, 'System');
  assert.equal(pruned.target.id, local.id);
  const done = await c.waitUpdate(pruned.id, 60_000);
  assert.ok(done.success, c.logsOf(done));
  assert.match(docker('image', 'inspect', dangling), /^ERR/, 'the dangling image is gone');
  await sleep(2000);
  const runs = (await c.read<any[]>('ListActivity', { limit: 50 })).filter((u) => u.operation === 'PruneImages');
  assert.deepEqual(
    runs.map((u) => u.target.id),
    [local.id],
    'only the server with prune_images_daily on',
  );
  // and not because the other one had dropped: it was connected all along
  assert.equal((await c.read<any[]>('ListServers')).find((s) => s.id === other.id)?.state, 'Ok', `cov-noprune dropped:\n${ag.out()}`);
  ag.proc.kill('SIGTERM');
});
