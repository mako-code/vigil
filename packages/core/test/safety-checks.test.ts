/**
 * Deploy safety, part E: checks. An HTTP and a TCP check of an nginx in the sandboxed Docker (CheckFailing opens after
 * its retries when the nginx stops, and resolves when it is back), a keyword check, a maintenance window that holds
 * sending, a certificate's end read from a local TLS server with a short-lived self-signed certificate, and the
 * history Core keeps.
 *
 * A real Core on 9463 with its agent on the sandboxed dind (tcp://127.0.0.1:23750). The agent runs on this host, so it
 * reaches the nginx's published port through the dind's own address (its swarm node address); where that cannot be
 * reached, through a forward made of `docker exec … nc` in a helper container. Everything is named with its prefix P.
 */
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createNetServer, type Server as NetServer } from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, runPort, startCore, type Vigil } from './helpers.ts';

// this file's own prefix, with the run's tag (helpers.ts RUN): the other safety files and other runs on the same
// dind never meet its containers, and its sweep at the end removes only what it made
const P = `sc${RUN}-`;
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
async function eventually<T>(fn: () => Promise<T> | T, ok: (x: T) => boolean, ms = 45_000, step = 500): Promise<T> {
  const t0 = Date.now();
  let last = await fn();
  while (!ok(last) && Date.now() - t0 < ms) {
    await sleep(step);
    last = await fn();
  }
  return last;
}

const NGINX_PORT = runPort(18391);
let v: Vigil;
let addr = '';
let forward: NetServer | undefined;
let recorder: Server;
let recPort = 0;
const received: any[] = [];
let tls: Server | undefined;
let tlsPort = 0;
let scratch = '';
const deployments: string[] = [];
const apps: string[] = [];

/** How this host reaches a port the dind publishes: the dind's own address, or a forward through docker exec. */
async function reach(): Promise<string> {
  const node = docker('info', '--format', '{{.Swarm.NodeAddr}}').trim();
  if (node && !node.startsWith('ERR')) {
    const ok = await fetch(`http://${node}:${NGINX_PORT}/`, { signal: AbortSignal.timeout(2000) }).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return `${node}:${NGINX_PORT}`;
  }
  docker('rm', '-f', `${P}fwd`);
  docker('run', '-d', '--name', `${P}fwd`, '--network', `${P}net`, 'busybox:1.37', 'sleep', '3600');
  forward = createNetServer((sock) => {
    const p = spawn('docker', ['exec', '-i', `${P}fwd`, 'nc', `${P}nginx`, '80'], { env: { ...process.env, DOCKER_HOST: DIND } });
    sock.pipe(p.stdin);
    p.stdout.pipe(sock);
    p.on('exit', () => sock.end());
    sock.on('error', () => p.kill());
  });
  await new Promise<void>((r) => forward!.listen(0, '127.0.0.1', () => r()));
  return `127.0.0.1:${(forward.address() as { port: number }).port}`;
}

before(async () => {
  recorder = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      try {
        received.push(JSON.parse(body));
      } catch {}
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((r) => recorder.listen(0, '127.0.0.1', () => r()));
  recPort = (recorder.address() as { port: number }).port;
  // a TLS server whose self-signed certificate ends in 5 days
  scratch = mkdtempSync(join(tmpdir(), 'safety-tls-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(scratch, 'k.pem'),
      '-out',
      join(scratch, 'c.pem'),
      '-days',
      '5',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1,DNS:localhost',
    ],
    { stdio: 'ignore' },
  );
  tls = createHttpsServer({ key: readFileSync(join(scratch, 'k.pem')), cert: readFileSync(join(scratch, 'c.pem')) }, (_req, res) =>
    res.writeHead(200).end('secure hello'),
  ) as unknown as Server;
  await new Promise<void>((r) => tls!.listen(0, '127.0.0.1', () => r()));
  tlsPort = (tls.address() as { port: number }).port;
  docker('network', 'create', `${P}net`);
  v = await startCore({ port: 9463, env: { VIGIL_RESOURCE_POLL_INTERVAL_S: '3600' } });
});

after(async () => {
  for (const id of deployments) await v.run('DestroyApp', { app: id }).catch(() => {});
  for (const id of apps) await v.run('DestroyApp', { app: id }).catch(() => {});
  await v?.stop();
  forward?.close();
  recorder?.close();
  tls?.close();
  for (const c of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rm', '-f', c);
  docker('network', 'rm', `${P}net`);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const checksOf = (d: string) => v.read<any[]>('ListChecks', { app: d });
const openFor = async (type: string, id: string) =>
  (await v.read<any[]>('ListAlerts', { query: { resolved: false, type, target: { type: 'App', id } } })).filter((a) => a.target.id === id);

test('E: an HTTP and a TCP check of an nginx: CheckFailing opens after its retries when it stops, and resolves when it starts again', async () => {
  const alerter = await v.write('CreateNotificationChannel', {
    name: `${P}checks`,
    config: { endpoint: { type: 'Custom', params: { url: `http://127.0.0.1:${recPort}/a` } }, alert_types: ['CheckFailing'] },
  });
  const d = await v.write('CreateApp', {
    name: `${P}nginx`,
    config: {
      server_id: 'local',
      source: 'image',
      service: { image: 'nginx:alpine', container_name: `${P}nginx`, networks: `${P}net`, ports: `${NGINX_PORT}:80` },
      verify_s: 0,
    },
  });
  deployments.push(d.id);
  const dep = await v.run('DeployApp', { app: d.id });
  assert.ok(dep.success, v.logsOf(dep));
  addr = await reach();
  const [host, port] = addr.split(':');
  await v.write('UpdateApp', {
    app: d.id,
    config: {
      checks: [
        { name: 'web', kind: 'http', url: `http://${addr}/`, interval_s: 5, timeout_s: 3, retries: 1 },
        { name: 'port', kind: 'tcp', host, port: Number(port), interval_s: 5, timeout_s: 3, retries: 1, enabled: !forward },
      ],
    },
  });
  const up = await eventually(
    () => checksOf(d.id),
    (xs) => xs[0]?.status === 'Up',
  );
  assert.equal(up[0].status, 'Up', JSON.stringify(up));
  assert.equal(up[0].last.code, 200);
  assert.ok(up[0].last.ms >= 0);
  // RunCheck runs it now and says what it saw
  const run = await v.run('RunCheck', { app: d.id, name: 'web' });
  assert.ok(run.success, v.logsOf(run));
  assert.match(v.logsOf(run), /Answered 200 in \d+ ms/);
  if (!forward) {
    const tcp = await v.run('RunCheck', { app: d.id, name: 'port' });
    assert.match(v.logsOf(tcp), /Connected in \d+ ms/);
  }

  // it goes down (stopped behind Vigil's back, as a crash would: a stop asked of Vigil is on purpose and its checks
  // wait): one failure is forgiven (retries 1), the next opens the alert
  docker('stop', '-t', '1', `${P}nginx`);
  const failing = await eventually(
    () => openFor('CheckFailing', d.id),
    (xs) => xs.some((a) => a.data.check === 'web'),
  );
  const a = failing.find((x) => x.data.check === 'web');
  assert.ok(a, 'CheckFailing opened');
  assert.equal(a.level, 'Critical');
  assert.ok(a.data.fails >= 2, `opened after ${a.data.fails} failures`);
  // one alert for the deployment, naming each of its checks that is down (web, and port when it runs)
  assert.match(
    a.title,
    new RegExp(
      forward ? `web on ${P}nginx is failing` : `(web on ${P}nginx is failing|2 checks on ${P}nginx are failing: (web, port|port, web))`,
    ),
  );
  assert.equal(failing.length, 1, 'one CheckFailing for the deployment');
  const sent = await eventually(
    () => received.filter((x) => x.type === 'CheckFailing' && x.target.id === d.id && !x.resolved),
    (xs) => xs.length > 0,
    15_000,
  );
  assert.ok(sent.length >= 1, 'the alerter got it');
  const down = await checksOf(d.id);
  assert.equal(down[0].status, 'Down');

  // started again: the first pass resolves it
  assert.ok((await v.run('StartApp', { app: d.id })).success);
  const cleared = await eventually(
    () => openFor('CheckFailing', d.id),
    (xs) => !xs.some((x) => x.data.check === 'web'),
  );
  assert.equal(cleared.filter((x) => x.data.check === 'web').length, 0);
  const resolved = await eventually(
    () => received.filter((x) => x.type === 'CheckFailing' && x.target.id === d.id && x.resolved),
    (xs) => xs.length > 0,
    15_000,
  );
  assert.equal(resolved[0].level, 'Ok');
  // its end names every check the alert was about: web alone, or port too when that one went down with it
  assert.match(
    resolved[0].title,
    new RegExp(
      forward
        ? `^web on ${P}nginx passes again$`
        : `^(web on ${P}nginx passes again|The checks on ${P}nginx pass again: (web, port|port, web))$`,
    ),
  );

  // the history: raw results, and the hourly rollup
  const raw = await v.read('GetCheckHistory', { app: d.id, name: 'web', hours: 1 });
  assert.equal(raw.resolution, 'raw');
  assert.ok(raw.points.some((p: any) => p.ok) && raw.points.some((p: any) => !p.ok), 'passes and failures kept');
  const hourly = await v.read('GetCheckHistory', { app: d.id, name: 'web', hours: 72 });
  assert.equal(hourly.resolution, 'hour');
  // (two rows when the run went over a full hour)
  const kept = hourly.points.reduce((n: number, p: { n: number }) => n + p.n, 0);
  assert.ok(kept >= raw.points.length - 1, `${kept} of ${raw.points.length}`);
  // every check the caller may read, for a dashboard
  const all = await v.read<any[]>('ListChecks', {});
  assert.ok(all.some((x) => x.target.id === d.id && x.name === 'web' && x.target_name === `${P}nginx`));
  await v.write('DeleteNotificationChannel', { channel: alerter.id });
});

test('E: a keyword check fails when the word is missing (or there when it must not be)', async () => {
  const d = deployments[0];
  await v.write('UpdateApp', {
    app: d,
    config: {
      checks: [
        { name: 'has-welcome', kind: 'http', url: `http://${addr}/`, keyword: 'Welcome to nginx', interval_s: 3600 },
        { name: 'has-missing', kind: 'http', url: `http://${addr}/`, keyword: 'safety-not-on-this-page', interval_s: 3600 },
        { name: 'no-nginx', kind: 'http', url: `http://${addr}/`, keyword: 'nginx', keyword_absent: true, interval_s: 3600 },
        { name: 'expects-404', kind: 'http', url: `http://${addr}/`, expect: '404', interval_s: 3600 },
      ],
    },
  });
  const ok = await v.run('RunCheck', { app: d, name: 'has-welcome' });
  assert.ok(ok.success, v.logsOf(ok));
  const missing = await v.run('RunCheck', { app: d, name: 'has-missing' });
  assert.equal(missing.success, false);
  assert.match(v.logsOf(missing), /"safety-not-on-this-page" is not on the page/);
  const absent = await v.run('RunCheck', { app: d, name: 'no-nginx' });
  assert.equal(absent.success, false);
  assert.match(v.logsOf(absent), /The page contains "nginx"/);
  const code = await v.run('RunCheck', { app: d, name: 'expects-404' });
  assert.match(v.logsOf(code), /Answered 200, expected 404/);
  const list = await checksOf(d);
  assert.equal(list.find((x) => x.name === 'has-missing').status, 'Failing', 'one failure is within its retries');
});

test('E: a maintenance window on the server holds sending, never recording', async () => {
  const d = deployments[0];
  const alerter = await v.write('CreateNotificationChannel', {
    name: `${P}checks-mw`,
    config: { endpoint: { type: 'Custom', params: { url: `http://127.0.0.1:${recPort}/mw` } }, alert_types: ['CheckFailing'] },
  });
  await v.write('UpdateApp', {
    app: d,
    config: { checks: [{ name: 'mw', kind: 'http', url: `http://${addr}/`, interval_s: 5, timeout_s: 3, retries: 0 }] },
  });
  const now = new Date();
  const servers = await v.read<any[]>('ListServers');
  const local = servers.find((s) => s.name === 'local');
  await v.write('UpdateServer', {
    server: local.id,
    config: {
      maintenance_windows: [
        {
          name: 'safety window',
          schedule_type: 'Daily',
          hour: now.getUTCHours(),
          minute: now.getUTCMinutes(),
          duration_minutes: 30,
          timezone: 'UTC',
          enabled: true,
        },
      ],
    },
  });
  try {
    const before = received.length;
    // down behind Vigil's back (a stop asked of Vigil is on purpose: its checks wait)
    docker('stop', '-t', '1', `${P}nginx`);
    const open = await eventually(
      () => openFor('CheckFailing', d),
      (xs) => xs.some((a) => a.data.check === 'mw'),
    );
    assert.ok(
      open.some((a) => a.data.check === 'mw'),
      'recorded',
    );
    await sleep(6_000);
    assert.equal(received.slice(before).filter((x) => x.type === 'CheckFailing' && x.data?.check === 'mw').length, 0, 'held, not sent');
    // the window ends: the alert still open goes out
    await v.write('UpdateServer', { server: local.id, config: { maintenance_windows: [] } });
    const late = await eventually(
      () => received.slice(before).filter((x) => x.type === 'CheckFailing' && x.data?.check === 'mw'),
      (xs) => xs.length > 0,
      20_000,
    );
    assert.equal(late.length, 1, 'sent once the window ended');
  } finally {
    await v.write('UpdateServer', { server: local.id, config: { maintenance_windows: [] } }).catch(() => {});
    await v.run('StartApp', { app: d }).catch(() => {});
    await v.write('UpdateApp', { app: d, config: { checks: [] } });
    await v.write('DeleteNotificationChannel', { channel: alerter.id });
  }
});

test("E: a certificate's end is read, and one ending within tls_warn_days opens CertificateExpiring (on an app)", async () => {
  const s = await v.write('CreateApp', {
    name: `${P}cert`,
    config: {
      server_id: 'local',
      // deployed, so its checks run (an app never deployed has nothing to check yet)
      compose: 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n',
      verify_s: 0,
      checks: [
        {
          name: 'tls',
          kind: 'http',
          url: `https://127.0.0.1:${tlsPort}/`,
          keyword: 'secure hello',
          tls_verify: false,
          tls_warn_days: 14,
          interval_s: 3600,
        },
        { name: 'tls-strict', kind: 'http', url: `https://127.0.0.1:${tlsPort}/`, tls_verify: true, tls_warn_days: 0, interval_s: 3600 },
      ],
    },
  });
  apps.push(s.id);
  const dep = await v.run('DeployApp', { app: s.id });
  assert.ok(dep.success, v.logsOf(dep));
  const u = await v.run('RunCheck', { app: s.id, name: 'tls' });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /Its certificate ends \d{4}-\d{2}-\d{2}/);
  const list = await v.read<any[]>('ListChecks', { app: s.id });
  const tlsCheck = list.find((x) => x.name === 'tls');
  assert.ok(tlsCheck.cert_days >= 3 && tlsCheck.cert_days <= 5, `cert_days ${tlsCheck.cert_days}`);
  const alerts = await v.read<any[]>('ListAlerts', {
    query: { resolved: false, type: 'CertificateExpiring', target: { type: 'App', id: s.id } },
  });
  const a = alerts.find((x) => x.data.check === 'tls');
  assert.ok(a, 'CertificateExpiring opened');
  assert.equal(a.level, 'Warning');
  assert.equal(a.data.days, tlsCheck.cert_days);
  assert.match(a.title, /ends in \d days/);
  // checked strictly, the self-signed certificate fails the check (and its end is still read)
  const strict = await v.run('RunCheck', { app: s.id, name: 'tls-strict' });
  assert.equal(strict.success, false);
  assert.match(v.logsOf(strict), /self-signed/);
  // a link-local address is never probed
  await v.write('UpdateApp', {
    app: s.id,
    config: { checks: [{ name: 'meta', kind: 'http', url: 'http://169.254.169.254/latest/meta-data/', interval_s: 3600 }] },
  });
  const meta = await v.run('RunCheck', { app: s.id, name: 'meta' });
  assert.match(v.logsOf(meta), /Not probed: a link-local address/);
  // removing the checks closes their alerts quietly
  const closed = await eventually(
    () => v.read<any[]>('ListAlerts', { query: { resolved: false, type: 'CertificateExpiring', target: { type: 'App', id: s.id } } }),
    (xs) => xs.length === 0,
    10_000,
  );
  assert.equal(closed.length, 0);
  await v.write('DeleteApp', { app: s.id });
});
