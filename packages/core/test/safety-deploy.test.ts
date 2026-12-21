/**
 * Deploy safety, parts A and B: a deploy counts once what it started is up (Verify), a failed one rolls back to the
 * previous release when asked, and a failed deploy raises an
 * alert that the next good deploy resolves.
 *
 * A real Core on 9461 with its agent on the sandboxed dind (tcp://127.0.0.1:23750). Every app and
 * container made here is named with its prefix P (sd…, sc…, st…) and removed at the end.
 */
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { RUN, startCore, type Vigil } from './helpers.ts';

// this file's own prefix, with the run's tag (helpers.ts RUN): the other safety files and other runs on the same
// dind never meet its containers, and its sweep at the end removes only what it made
const P = `sd${RUN}-`;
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
async function eventually<T>(fn: () => Promise<T> | T, ok: (x: T) => boolean, ms = 30_000, step = 400): Promise<T> {
  const t0 = Date.now();
  let last = await fn();
  while (!ok(last) && Date.now() - t0 < ms) {
    await sleep(step);
    last = await fn();
  }
  return last;
}

let v: Vigil;
const apps: string[] = [];

// a health endpoint that answers 500, and a recorder for the Custom alerter
let health: Server;
let healthPort = 0;
let recorder: Server;
let recPort = 0;
const received: { body: any; headers: Record<string, unknown> }[] = [];

before(async () => {
  health = createServer((_req, res) => {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('down');
  });
  await new Promise<void>((r) => health.listen(0, '127.0.0.1', () => r()));
  healthPort = (health.address() as { port: number }).port;
  recorder = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      try {
        received.push({ body: JSON.parse(body), headers: req.headers });
      } catch {}
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((r) => recorder.listen(0, '127.0.0.1', () => r()));
  recPort = (recorder.address() as { port: number }).port;
  v = await startCore({ port: 9461, env: { VIGIL_RESOURCE_POLL_INTERVAL_S: '3600' } });
});

after(async () => {
  for (const id of apps) await v.run('DestroyApp', { app: id, remove_orphans: true }).catch(() => {});
  await v?.stop();
  for (const c of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rm', '-f', c);
  for (const n of docker('network', 'ls', '--format', '{{.Name}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('network', 'rm', n);
  health?.close();
  recorder?.close();
});

const SLEEPER = (cmd = 'sleep 3600') =>
  `services:\n  web:\n    image: busybox:1.37\n    command: ["sh", "-c", "trap 'exit 0' TERM; ${cmd} & wait"]\n`;
const CRASHER = 'services:\n  web:\n    image: busybox:1.37\n    restart: always\n    command: ["sh", "-c", "echo boom; exit 1"]\n';
// fails Verify the same way (exited non-zero) but stays down: a crash loop under restart: always is now and then caught
// running between two exits, and the app's state when the alert is raised decides its level
const FAILS_ONCE = 'services:\n  web:\n    image: busybox:1.37\n    command: ["sh", "-c", "echo boom; exit 1"]\n';
const otherData = (u: any) => JSON.parse(u.other_data ?? '{}');
const verifyLog = (u: any) => u.logs.find((l: any) => l.stage === 'Verify');
const running = (name: string) => docker('inspect', '-f', '{{.State.Status}} {{json .Config.Cmd}}', name).trim();

// ------------------------------------------------------------------ A
test('A: a service in a restart loop fails Verify, and with rollback on the previous release runs again', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}a1`,
    config: { server_id: 'local', compose: SLEEPER('sleep 3601'), verify_s: 8, rollback_on_failure: true },
  });
  apps.push(s.id);
  const first = await v.run('DeployApp', { app: s.id });
  assert.ok(first.success, v.logsOf(first));
  assert.ok(verifyLog(first)?.success, 'the first deploy was verified');
  assert.match(verifyLog(first).stdout, /web is running/);
  assert.match(running(`${P}a1-web-1`), /^running .*sleep 3601/);

  await v.write('UpdateApp', { app: s.id, config: { compose: CRASHER } });
  const bad = await v.run('DeployApp', { app: s.id });
  assert.equal(bad.success, false, 'a deploy whose service restarts is a failed deploy');
  const vl = bad.logs.filter((l: any) => l.stage === 'Verify');
  assert.equal(vl[0].success, false);
  assert.match(vl[0].stderr, /web is restarting|web exited with code 1/);
  assert.ok(
    bad.logs.some((l: any) => l.stage === 'Roll back' && /deployed again/.test(l.stdout)),
    v.logsOf(bad),
  );
  const rb = otherData(bad).rolled_back;
  assert.equal(rb?.ok, true, v.logsOf(bad));
  assert.equal(rb.by, 'core');
  // the previous release's container is the one running, and the second Verify (of the old release) passed
  assert.equal(vl[1]?.success, true, 'the release it went back to was verified');
  assert.match(running(`${P}a1-web-1`), /^running .*sleep 3601/);
  // the app's deployed files are the old ones again
  const full = await v.read('GetApp', { app: s.id });
  assert.match(full.info.deployed_files[0].contents, /sleep 3601/);
});

test('A: a health URL that answers 500 fails Verify; without rollback the run just fails', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}a2`,
    config: { server_id: 'local', compose: SLEEPER(), verify_s: 4, health_url: `http://127.0.0.1:${healthPort}/healthz` },
  });
  apps.push(s.id);
  const u = await v.run('DeployApp', { app: s.id });
  assert.equal(u.success, false);
  const vl = verifyLog(u);
  assert.equal(vl.success, false);
  assert.match(vl.stderr, /Answered 500, expected 200-399/);
  assert.match(vl.stdout, /web is running/, 'the containers themselves settled');
  assert.equal(otherData(u).rolled_back, undefined, 'rollback is off');
  // the same URL with 500 expected passes
  await v.write('UpdateApp', { app: s.id, config: { health_expect: '500' } });
  const ok = await v.run('DeployApp', { app: s.id });
  assert.ok(ok.success, v.logsOf(ok));
  assert.match(verifyLog(ok).stdout, /answered 500/);
});

test('A: a one-shot service that exits 0 passes, and verify_s 0 skips the watch', async () => {
  const compose = `${SLEEPER()}  migrate:\n    image: busybox:1.37\n    restart: "no"\n    command: ["sh", "-c", "echo migrated; exit 0"]\n`;
  const s = await v.write('CreateApp', { name: `${P}a3`, config: { server_id: 'local', compose: compose, verify_s: 10 } });
  apps.push(s.id);
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.match(verifyLog(u).stdout, /migrate ran and exited 0/);
  assert.match(verifyLog(u).stdout, /web is running/);
  await v.write('UpdateApp', { app: s.id, config: { verify_s: 0 } });
  const quick = await v.run('DeployApp', { app: s.id });
  assert.ok(quick.success);
  assert.equal(verifyLog(quick), undefined, 'no Verify stage when it is off');
});

test('A: a first deploy whose migration exits 1 fails Verify, yet the service it left running reads as running (never Down)', async () => {
  // the pa-half seed: a service that keeps running and a one-shot that exits 1; no earlier deploy succeeded
  const compose = `${SLEEPER()}  migrate:\n    image: busybox:1.37\n    restart: "no"\n    command: ["sh", "-c", "echo no database >&2; exit 1"]\n`;
  const s = await v.write('CreateApp', { name: `${P}a7`, config: { server_id: 'local', compose: compose, verify_s: 10 } });
  apps.push(s.id);
  const u = await v.run('DeployApp', { app: s.id });
  assert.equal(u.success, false, 'a deploy whose migration exits 1 is a failed deploy');
  assert.match(verifyLog(u).stderr, /migrate exited with code 1/);
  assert.match(running(`${P}a7-web-1`), /^running /, 'the web service runs on the server');
  // what Core says: compose up ran on the project, so what it started is the app's own
  const services = await eventually(
    () => v.read<any[]>('ListAppServices', { app: s.id }),
    (l) => l.length === 2 && l.every((x) => x.container),
    10_000,
  );
  const web = services.find((x) => x.service === 'web');
  const migrate = services.find((x) => x.service === 'migrate');
  assert.equal(web?.container?.state, 'running', `web reads as ${JSON.stringify(web)}`);
  assert.equal(migrate?.container?.state, 'exited', `migrate reads as ${JSON.stringify(migrate)}`);
  assert.match(migrate.container.status, /Exited \(1\)/, 'the migration reads as exited with its code');
  const full = await v.read<any>('GetApp', { app: s.id });
  assert.equal(full.state, 'Unhealthy', 'one service runs and one exited 1: unhealthy, not down');
  assert.equal(full.info.last_deployed_at, undefined, 'it still has no good deploy');
  const listed = (await v.read<any[]>('ListApps')).find((x) => x.id === s.id);
  assert.equal(listed.state, 'Unhealthy');
  assert.equal(listed.info.running, 1);
  assert.equal(listed.info.services_running, 1);
  // the list's services in their states (each app's row): web running, migrate exited
  const load = await v.read<any>('GetListLoad', { type: 'App', ids: [s.id] });
  assert.deepEqual(
    load.items[s.id].services.map((x: any) => [x.name, x.state]),
    [
      ['migrate', 'exited'],
      ['web', 'running'],
    ],
  );
  // deleting the app takes down what its deploy started (it is the app's, not a stranger's)
  await v.write('DeleteApp', { app: s.id });
  apps.splice(apps.indexOf(s.id), 1);
  assert.match(docker('inspect', '-f', '{{.State.Status}}', `${P}a7-web-1`), /^ERR/, 'deleting the app left its web service running');
});

// ------------------------------------------------------------------ B
const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
const push = (branch: string, n: number) =>
  JSON.stringify({ ref: `refs/heads/${branch}`, after: `${n}`.padStart(40, '0'), repository: { full_name: 'safety/app' } });

test('B: a failing webhook deploy reaches a Custom alerter, the next good deploy resolves it, alerts_on=false stays quiet', async () => {
  const alerter = await v.write('CreateNotificationChannel', {
    name: `${P}custom`,
    config: { endpoint: { type: 'Custom', params: { url: `http://127.0.0.1:${recPort}/hook` } }, alert_types: ['AppDeployFailed'] },
  });
  const s = await v.write('CreateApp', {
    name: `${P}b1`,
    config: { server_id: 'local', compose: FAILS_ONCE, verify_s: 5, webhook_secret: 'safety-b1-secret', branch: 'main' },
  });
  apps.push(s.id);
  const body = push('main', 1);
  const hook = await fetch(`${v.url}/listener/github/app/${s.id}/deploy`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': 'safety-b1-1',
      'x-hub-signature-256': sign('safety-b1-secret', body),
    },
    body,
  });
  assert.equal(hook.status, 202, await hook.clone().text());
  const u = await v.waitUpdate(((await hook.json()) as any).run_id);
  assert.equal(u.success, false);

  const got = await eventually(
    () => received.filter((r) => r.body?.type === 'AppDeployFailed' && r.body.target?.id === s.id),
    (xs) => xs.length > 0,
  );
  assert.equal(got.length, 1, 'the alerter got the failure');
  const a = got[0].body;
  assert.equal(a.resolved, false);
  assert.equal(a.level, 'Critical', 'not rolled back and not running');
  assert.equal(a.data.via, 'webhook');
  assert.equal(a.data.rolled_back, false);
  assert.equal(a.data.run_id, u.id);
  assert.match(a.data.error, /Verify failed/);
  assert.match(a.title, new RegExp(`${P}b1's deploy failed`));
  const open = await v.read('ListAlerts', { query: { resolved: false, type: 'AppDeployFailed' } });
  assert.ok(open.some((x: any) => x.target.id === s.id));

  // the next good deploy resolves it, and the resolution goes to the alerter that had the alert
  await v.write('UpdateApp', { app: s.id, config: { compose: SLEEPER() } });
  const good = await v.run('DeployApp', { app: s.id });
  assert.ok(good.success, v.logsOf(good));
  const resolved = await eventually(
    () => received.filter((r) => r.body?.type === 'AppDeployFailed' && r.body.target?.id === s.id && r.body.resolved),
    (xs) => xs.length > 0,
  );
  assert.equal(resolved[0].body.level, 'Ok');
  const still = await v.read('ListAlerts', { query: { resolved: false, type: 'AppDeployFailed' } });
  assert.ok(!still.some((x: any) => x.target.id === s.id));

  // alerts_on off: nothing raised, nothing sent
  const quiet = await v.write('CreateApp', {
    name: `${P}b2`,
    config: { server_id: 'local', compose: CRASHER, verify_s: 4, alerts_on: false },
  });
  apps.push(quiet.id);
  const before = received.length;
  const q = await v.run('DeployApp', { app: quiet.id });
  assert.equal(q.success, false);
  await sleep(1500);
  assert.equal(received.slice(before).filter((r) => r.body?.target?.id === quiet.id).length, 0);
  const none = await v.read('ListAlerts', { query: { type: 'AppDeployFailed' } });
  assert.ok(!none.some((x: any) => x.target.id === quiet.id));
  await v.write('DeleteNotificationChannel', { channel: alerter.id });
});
