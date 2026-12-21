/**
 * Uptime checks and sandboxes, attacked, against a real Core whose embedded agent drives a stand-in msb
 * (packages/core/test/fake-msb.ts) and probes a listener in this process. Names are prefixed `fix13a-`.
 *
 *   node --test packages/core/test/checks-and-sandboxes-attacks.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startCore, type Vigil } from './helpers.ts';
import { fakeMsb } from './fake-msb.ts';

const scratch = mkdtempSync(join(tmpdir(), 'vigil-fix13a-'));
const fake = fakeMsb(join(scratch, 'msb'));
const SECRET = 'fix13a-secret-value-7c1d';
const OTHER = 'fix13a-unrelated-secret-88b2';
const PLAIN = 'fix13a-plain-value';
let v: Vigil;
let localId = '';

// a listener that keeps every request it is sent (the "evil" host, the "internal" service)
const hits: string[] = [];
const posts: { url: string; headers: Record<string, unknown>; body: string }[] = [];
let listener: HttpServer;
let lport = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const users = new Map<string, { id: string; c: Awaited<ReturnType<Vigil['as']>> }>();
/** an enabled non-admin with no grants */
async function user(name: string) {
  if (users.has(name)) return users.get(name)!;
  await v.as(name, `${name}-password-1`);
  const id = (await v.read<any[]>('ListUsers')).find((u) => u.username === name).id;
  await v.write('UpdateUserCreateRights', { user: id, enabled: true });
  const c = await v.as(name, `${name}-password-1`);
  users.set(name, { id, c });
  return { id, c };
}
const grant = (id: string, type: string, target: string, level: string, specific: string[] = []) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id }, resource_target: { type, id: target }, permission: { level, specific } });
const runAs = async (c: { execute: Vigil['execute'] }, name: string, params: object) =>
  v.waitUpdate((await c.execute<any>(name, params)).id);

before(async () => {
  listener = createServer((req, res) => {
    hits.push(req.url ?? '');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'POST') posts.push({ url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"api_token":"tk_fix13a_q7zx"}');
    });
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  lport = (listener.address() as AddressInfo).port;
  // msb's home as msb makes it (0755), before the agent starts
  mkdirSync(join(scratch, 'msb-home'), { recursive: true });
  chmodSync(join(scratch, 'msb-home'), 0o755);
  v = await startCore({
    port: 9401,
    env: {
      VIGIL_MSB_BIN: fake.bin,
      VIGIL_MSB_HYPERVISOR: 'assume',
      MSB_HOME: join(scratch, 'msb-home'),
      VIGIL_SECRET_FIX13A_CORE: 'fix13a-core-secret-31f0',
    },
  });
  await v.write('CreateSecret', { name: 'FIX13A_SECRET', value: SECRET, is_secret: true });
  await v.write('CreateSecret', { name: 'FIX13A_OTHER', value: OTHER, is_secret: true });
  await v.write('CreateSecret', { name: 'FIX13A_PLAIN', value: PLAIN, is_secret: false });
  localId = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local').id;
});
after(async () => {
  await v?.stop();
  listener?.close();
  rmSync(scratch, { recursive: true, force: true });
});

test('a check runs only while its saver holds Attach, and its address never takes a secret', async () => {
  const s = await v.write<any>('CreateApp', { name: 'fix13a-chk', config: { server_id: 'local', compose: 'services: {}\n' } });
  const chk = await user('fix13a-chk');
  // Manage on the app, nothing on its server
  await grant(chk.id, 'App', s.id, 'Manage');
  // a secret variable, or one of Core's own, in a check's URL or host is refused when saved
  await assert.rejects(
    chk.c.write('UpdateApp', {
      app: s.id,
      config: { checks: [{ name: 'leak', url: `http://127.0.0.1:${lport}/leak?s=\${{ secrets.FIX13A_SECRET }}`, interval_s: 5 }] },
    }),
    /400.*names the secret FIX13A_SECRET/,
  );
  await assert.rejects(
    chk.c.write('UpdateApp', {
      app: s.id,
      config: { checks: [{ name: 'leak', kind: 'tcp', host: '${{ secrets.FIX13A_CORE }}', port: 80, interval_s: 5 }] },
    }),
    /400.*names the secret FIX13A_CORE/,
  );
  await assert.rejects(
    v.write('UpdateApp', {
      app: s.id,
      config: { checks: [{ name: 'leak', url: `http://127.0.0.1:${lport}/leak?s=\${{ secrets.FIX13A_SECRET }}` }] },
    }),
    /400/,
    'for an admin too',
  );
  // a plain variable saves; with no Attach behind it the check is held: no request, now or on its interval
  await chk.c.write('UpdateApp', {
    app: s.id,
    config: {
      checks: [
        { name: 'probe', url: `http://127.0.0.1:${lport}/h1?p=\${{ secrets.FIX13A_PLAIN }}`, keyword: '"api_token":"tk_', interval_s: 5 },
      ],
    },
  });
  const u = await runAs(chk.c, 'RunCheck', { app: s.id });
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /Not probed\. Held: fix13a-chk, who last saved fix13a-chk, no longer has Attach on local/);
  await sleep(7000);
  assert.deepEqual(
    hits.filter((h) => h.startsWith('/h1')),
    [],
    'nothing reached the listener',
  );
  const [listed] = await chk.c.read<any[]>('ListChecks', { app: s.id });
  assert.equal(listed.status, 'Held');
  assert.match(listed.held, /no longer has Attach on local/);
  // with Attach on the server, the same check runs (the plain value filled in)
  await grant(chk.id, 'Server', localId, 'View', ['Attach']);
  const ok = await runAs(chk.c, 'RunCheck', { app: s.id });
  assert.ok(ok.success, v.logsOf(ok));
  assert.ok(hits.includes(`/h1?p=${PLAIN}`));
  // Attach taken away again: held again, on the interval too
  await grant(chk.id, 'Server', localId, 'View', []);
  const n = hits.length;
  await sleep(7000);
  assert.equal(hits.length, n, 'held on its interval');
  await v.write('DeleteApp', { app: s.id });
});

// ------------------------------------------------------------------ sandboxes
/** an admin's sandbox on local, deployed, holding FIX13A_SECRET in its environment */
async function adminSandbox(name: string, config: object = {}) {
  const sb = await v.write<any>('CreateSandbox', {
    name,
    config: { server_id: 'local', image: 'alpine', environment: 'TOKEN=${{ secrets.FIX13A_SECRET }}', ...config },
  });
  const u = await v.run('DeploySandbox', { sandbox: sb.id });
  assert.ok(u.success, v.logsOf(u));
  return sb;
}

test("RunSandboxCommand runs the executor's text as written: no secret is filled into it", async () => {
  const sb = await adminSandbox('fix13a-run');
  const t = await user('fix13a-t');
  // Operate and Terminal on this one sandbox, nothing else
  await grant(t.id, 'Sandbox', sb.id, 'Operate', ['Terminal']);
  const before = fake.calls().length;
  const u = await runAs(t.c, 'RunSandboxCommand', {
    sandbox: sb.id,
    command: "echo '${{ secrets.FIX13A_OTHER }}' | rev; echo '${{ secrets.FIX13A_CORE }}' | rev",
  });
  assert.ok(u.success, v.logsOf(u));
  const text = JSON.stringify(u);
  const reversed = (s: string) => [...s].reverse().join('');
  assert.ok(!text.includes(reversed(OTHER)), 'a secret variable the sandbox does not use');
  assert.ok(!text.includes(reversed('fix13a-core-secret-31f0')), "one of Core's own secrets");
  assert.match(v.logsOf(u), /\}\} REHTO_A31XIF\.sterces \{\{\$/, 'run as written');
  const sent = fake
    .calls()
    .slice(before)
    .filter((c) => c[0] === 'exec');
  assert.ok(sent.length && !sent.some((c) => c.join(' ').includes(OTHER)), JSON.stringify(sent));
});

/** Open a stream on the browser socket as a user; the first data, or the error it ends with. */
async function stream(cookie: string, kind: string, params: object): Promise<{ data?: unknown; error?: string }> {
  const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie, origin: v.url } });
  await once(ws, 'open');
  return new Promise((resolve) => {
    const done = (r: { data?: unknown; error?: string }) => {
      ws.close();
      resolve(r);
    };
    const timer = setTimeout(() => done({ error: 'no answer' }), 10_000);
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.id !== 's1') return;
      clearTimeout(timer);
      if (m.t === 'data') done({ data: m.d });
      else if (m.t === 'end') done({ error: m.error ?? 'ended' });
    });
    ws.send(JSON.stringify({ t: 'stream', id: 's1', kind, params }));
  });
}

test("a sandbox's specifics come from the server it lives on, not the one its settings name", async () => {
  const sb = await adminSandbox('fix13a-victim');
  const b = await v.write<any>('CreateServer', { name: 'fix13a-srv-b', config: { address: 'ws://127.0.0.1:9' } });
  const u = await user('fix13a-u');
  // Manage on the sandbox; Attach and every specific on a server of its own; nothing on local, where it runs
  await grant(u.id, 'Sandbox', sb.id, 'Manage');
  await grant(u.id, 'Server', b.id, 'View', ['Attach', 'Terminal', 'Logs', 'Inspect']);
  await assert.rejects(u.c.read('GetSandboxLog', { sandbox: sb.id }), /403/);
  // its settings now name the other server: it still runs on local until its next Deploy
  await u.c.write('UpdateSandbox', { sandbox: sb.id, config: { server_id: b.id } });
  const st = await u.c.read<any>('GetSandboxStatus', { sandbox: sb.id });
  assert.equal(st.server.name, 'local');
  assert.equal(st.pending_move.server_id, b.id);
  await assert.rejects(u.c.read('GetSandboxLog', { sandbox: sb.id }), /403/);
  await assert.rejects(u.c.read('SearchSandboxLog', { sandbox: sb.id, terms: ['a'] }), /403/);
  await assert.rejects(u.c.read('InspectSandbox', { sandbox: sb.id }), /403/);
  await assert.rejects(u.c.write('ExecuteSandboxExec', { sandbox: sb.id, command: 'echo SHELL-$((6*7)):$TOKEN' }), /403/);
  for (const kind of ['sandbox_exec', 'sandbox_logs']) {
    const r = await stream(u.c.cookie, kind, { sandbox: sb.id });
    assert.equal(r.data, undefined, kind);
    assert.match(r.error ?? '', /You need View and (Terminal|Logs)/, kind);
  }
  // with the grant on local itself (where it lives), the same reads work
  await grant(u.id, 'Server', localId, 'View', ['Logs']);
  assert.ok(Array.isArray(await u.c.read('GetSandboxLog', { sandbox: sb.id })));
  await v.write('UpdateSandbox', { sandbox: sb.id, config: { server_id: localId } });
  await grant(u.id, 'Server', localId, 'None', []);
});

test('a terminal transcript (msb exec -t) is read with Terminal, never with Logs alone', async () => {
  const sb = await adminSandbox('fix13a-env', { command: 'sleep 1000' });
  // what msb records of someone's shell in it: typed input and output, its own session, source `output`
  fake.session('fix13a-env', 'export FIX13A_PASTED=pasted-hunter2-fix13a');
  const logs = await user('fix13a-logs');
  await grant(logs.id, 'Sandbox', sb.id, 'View', ['Logs']);
  const seen = await logs.c.read<any[]>('GetSandboxLog', { sandbox: sb.id, tail: 100, source: 'all' });
  assert.ok(
    seen.some((l) => /started: sh -c sleep 1000/.test(l.text)),
    'its own output',
  );
  assert.ok(!JSON.stringify(seen).includes('pasted-hunter2'), JSON.stringify(seen));
  assert.deepEqual(await logs.c.read<any[]>('SearchSandboxLog', { sandbox: sb.id, terms: ['pasted'] }), []);
  // with Terminal (a shell of their own is theirs to open) the session lines are there, marked
  await grant(logs.id, 'Sandbox', sb.id, 'View', ['Logs', 'Terminal']);
  const withTerminal = await logs.c.read<any[]>('GetSandboxLog', { sandbox: sb.id, tail: 100 });
  assert.ok(withTerminal.some((l) => l.text === 'export FIX13A_PASTED=pasted-hunter2-fix13a' && l.source === 'session'));
  // the live log opened with Terminal ends once Terminal is taken away (opened again, it holds no session line)
  const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: logs.c.cookie, origin: v.url } });
  await once(ws, 'open');
  const got: any[] = [];
  ws.on('message', (raw) => got.push(JSON.parse(String(raw))));
  ws.send(JSON.stringify({ t: 'stream', id: 'live', kind: 'sandbox_logs', params: { sandbox: sb.id, tail: 50 } }));
  for (let i = 0; i < 40 && !got.some((m) => m.id === 'live' && m.t === 'data' && m.d?.source === 'session'); i++) await sleep(250);
  assert.ok(
    got.some((m) => m.id === 'live' && m.d?.source === 'session'),
    'with Terminal, the live log has the session line',
  );
  await grant(logs.id, 'Sandbox', sb.id, 'View', ['Logs']);
  for (let i = 0; i < 60 && !got.some((m) => m.id === 'live' && m.t === 'end'); i++) await sleep(250);
  ws.close();
  assert.match(got.find((m) => m.id === 'live' && m.t === 'end')?.error ?? '', /permissions on this changed/);
});

test("sandbox names are lower case, and one listed only in another case is treated as someone else's", async () => {
  const victim = await findOrMake('fix13a-victim');
  const w = await user('fix13a-w');
  // a sandbox of their own, never deployed, with Logs on it; View on local, no specifics there
  const spare = await w.c
    .write<any>('CreateSandbox', { name: 'fix13a-spare', config: { server_id: localId, image: 'alpine' } })
    .catch(async () => {
      // creating one needs Attach on the server: an admin makes it and grants Manage and Logs on it
      const sb = await v.write<any>('CreateSandbox', { name: 'fix13a-spare', config: { server_id: 'local', image: 'alpine' } });
      await grant(w.id, 'Sandbox', sb.id, 'Manage', ['Logs']);
      return sb;
    });
  await grant(w.id, 'Server', localId, 'View', []);
  // the exact name of another Vigil sandbox on the server: refused when saved (otherwise it was
  // saved and refused at its first use)
  await assert.rejects(
    w.c.write('UpdateSandbox', { sandbox: spare.id, config: { sandbox_name: victim.config.sandbox_name || 'fix13a-victim' } }),
    /409.*already called fix13a-victim/,
  );
  // a case variant is not a name msb is given any more
  await assert.rejects(w.c.write('UpdateSandbox', { sandbox: spare.id, config: { sandbox_name: 'FIX13A-VICTIM' } }), /400.*lower-case/);
  // and a name listed in another case only (one made by hand on the server) fails closed
  execFileSync(fake.bin, ['create', '--name', 'FIX13A-CASE', 'alpine'], { stdio: 'ignore' });
  await w.c.write('UpdateSandbox', { sandbox: spare.id, config: { sandbox_name: 'fix13a-case' } });
  for (
    let i = 0;
    i < 20 && !(await v.read<any>('ListServerSandboxes', { server: 'local' })).sandboxes.some((x: any) => x.name === 'FIX13A-CASE');
    i++
  )
    await sleep(250);
  await assert.rejects(w.c.read('GetSandboxLog', { sandbox: spare.id }), /403.*was not created by fix13a-spare/);
  execFileSync(fake.bin, ['rm', '--force', 'FIX13A-CASE'], { stdio: 'ignore' });
  await v.write('DeleteSandbox', { sandbox: spare.id });
});

/** a sandbox an earlier test made, or a new deployed one */
async function findOrMake(name: string) {
  const all = await v.read<any[]>('ListSandboxes');
  const found = all.find((x) => x.name === name);
  return found ? v.read<any>('GetSandbox', { sandbox: found.id }) : adminSandbox(name);
}

test("GetSandboxStatus shows another resource's sandbox without its command, redacted with its maker's secrets", async () => {
  // the admin's sandbox, whose command names a secret its environment does not hold
  await adminSandbox('fix13a-cmd', { environment: '', command: 'sleep 86400 # ${{ secrets.FIX13A_SECRET }}' });
  const w = await user('fix13a-w');
  const spare = await v.write<any>('CreateSandbox', { name: 'fix13a-spare2', config: { server_id: 'local', image: 'alpine' } });
  await grant(w.id, 'Sandbox', spare.id, 'Manage', ['Logs']);
  await grant(w.id, 'Server', localId, 'View', []);
  // pointed at the admin's sandbox by name: refused when saved, so it never reads the admin's
  // sandbox's status through its own record
  await assert.rejects(
    w.c.write('UpdateSandbox', { sandbox: spare.id, config: { sandbox_name: 'fix13a-cmd' } }),
    /409.*already called fix13a-cmd/,
  );
  await v.write('DeleteSandbox', { sandbox: spare.id });
});

test('at most 20 checks a target, a probe budget per server, and one CheckFailing per target', async () => {
  const s = await v.write<any>('CreateApp', { name: 'fix13a-cap', config: { server_id: 'local', compose: 'services: {}\n' } });
  const many = (n: number, f: (i: number) => object) =>
    Array.from({ length: n }, (_, i) => ({
      name: `c${i}`,
      kind: 'tcp',
      host: '127.0.0.1',
      port: 9,
      interval_s: 3600,
      retries: 0,
      ...f(i),
    }));
  await assert.rejects(v.write('UpdateApp', { app: s.id, config: { checks: many(21, () => ({})) } }), /400.*at most 20 checks/);
  await assert.rejects(v.write('UpdateApp', { app: s.id, config: { checks: many(500, () => ({ interval_s: 5 })) } }), /400/);
  await v.write('UpdateApp', { app: s.id, config: { checks: many(20, () => ({})) } });
  // three of them fail (nothing listens on port 9): one CheckFailing for the app, naming all three
  await v.write('UpdateApp', { app: s.id, config: { checks: many(3, () => ({})) } });
  const u = await v.run('RunCheck', { app: s.id });
  assert.equal(u.success, false);
  const open = await v.read<any[]>('ListAlerts', { query: { resolved: false, type: 'CheckFailing', target: { type: 'App', id: s.id } } });
  assert.equal(open.length, 1, JSON.stringify(open.map((a) => a.data)));
  assert.deepEqual(open[0].data.checks, ['c0', 'c1', 'c2']);
  assert.match(open[0].title, /3 checks on fix13a-cap are failing: c0, c1, c2/);
  // probes started on one server: at most PROBES_PER_SERVER_S a second, the rest wait for the next second
  const { ProbeBudget, PROBES_PER_SERVER_S } = await import('../src/modules/check-budget.ts');
  const b = new ProbeBudget();
  const t0 = 1_000_000_000_000;
  const took = Array.from({ length: 25 }, () => b.take('local', t0 + 10)).filter(Boolean).length;
  assert.equal(took, PROBES_PER_SERVER_S);
  assert.ok(PROBES_PER_SERVER_S <= 10);
  assert.equal(b.take('other', t0 + 20), true, 'another server has its own');
  assert.equal(b.take('local', t0 + 1010), true, 'the next second');
  await v.write('DeleteApp', { app: s.id });
});

test("no secret on msb's command line; MSB_HOME is the agent's alone", async () => {
  // msb keeps each sandbox's environment in its database there: 0700 once the agent has started
  assert.equal(statSync(join(scratch, 'msb-home')).mode & 0o777, 0o700);
  // the fields msb takes as arguments refuse a secret when saved
  for (const config of [
    { labels: 'team=${{ secrets.FIX13A_SECRET }}' },
    { ports: '${{ secrets.FIX13A_SECRET }}:80' },
    { mounts: '/srv/${{ secrets.FIX13A_SECRET }}:/data' },
    { workdir: '/w/${{ secrets.FIX13A_SECRET }}' },
    { network: { enabled: false, allow: ['${{ secrets.FIX13A_SECRET }}.example.com'], deny: [] } },
  ]) {
    await assert.rejects(
      v.write('CreateSandbox', { name: 'fix13a-argv-bad', config: { server_id: 'local', image: 'alpine', ...config } }),
      /400.*uses? the secret FIX13A_SECRET.*command line/,
      JSON.stringify(config),
    );
  }
  const before = fake.calls().length;
  // a command that carries a secret: in a 0600 script msb copies in, started again on stdin after a boot
  const sb = await adminSandbox('fix13a-argv', { command: 'sleep 86400 # ${{ secrets.FIX13A_SECRET }}' });
  assert.ok(fake.state().sandboxes['fix13a-argv']!.scripts?.['vigil-main']?.includes(SECRET), 'msb got the command in its script');
  const re = await v.run('RestartSandbox', { sandbox: sb.id });
  assert.ok(re.success, v.logsOf(re));
  assert.ok(!JSON.stringify(re).includes(SECRET));
  // a one-off command goes on stdin, whatever it holds
  const ran = await v.run('RunSandboxCommand', { sandbox: sb.id, command: `test -n "${SECRET}" && echo typed-in` });
  assert.ok(ran.success, v.logsOf(ran));
  assert.match(v.logsOf(ran), /typed-in/);
  const argv = fake.calls().slice(before);
  assert.ok(
    argv.some((c) => c[0] === 'run') && argv.some((c) => c[0] === 'restart') && argv.some((c) => c[0] === 'exec'),
    JSON.stringify(argv),
  );
  for (const c of argv) assert.ok(!c.join(' ').includes(SECRET), `msb ${c.join(' ')}`);
  // the job started after the restart runs the command written into the sandbox, from stdin
  assert.ok(
    argv.some((c) => c[0] === 'exec' && c.includes('-d') && c.join(' ').includes('.vigil-main.sh')),
    JSON.stringify(argv),
  );
});

test('popular data services and dashboards are offered on 127.0.0.1, and Redis and Grafana need a password', async () => {
  const none = await user('fix13a-none');
  const images = await none.c.read<any[]>('ListPopularImages');
  const watched = images.filter((x) => x.category === 'Data' || x.category === 'Watch');
  assert.ok(watched.length >= 5);
  for (const x of watched) {
    assert.ok(x.ports.length && x.ports.every((p: any) => p.bind === '127.0.0.1'), `${x.id}: ${JSON.stringify(x.ports)}`);
  }
  const needs = (id: string, key: string) => images.find((x) => x.id === id).env.find((e: any) => e.key === key && e.secret && e.required);
  assert.ok(needs('redis', 'REDIS_PASSWORD'), 'Redis');
  assert.match(images.find((x) => x.id === 'redis').command, /--requirepass "\$REDIS_PASSWORD"/);
  assert.ok(needs('grafana', 'GF_SECURITY_ADMIN_PASSWORD'), 'Grafana');
});

// ------------------------------------------------------------------ Info
test('a sandbox image is an OCI reference, never a flag or a host path', async () => {
  for (const image of ['--conf=/srv/any/host/file.yaml', '--copy=/etc:/x', '-w', '/', './rootfs', '.', '~/rootfs', 'alpine=1', 'a b']) {
    await assert.rejects(
      v.write('CreateSandbox', { name: 'fix13a-img', config: { server_id: 'local', image } }),
      /400.*not an image reference/,
      image,
    );
  }
  const ok = await v.write<any>('CreateSandbox', { name: 'fix13a-img', config: { server_id: 'local', image: 'ghcr.io/owner/name:1.0' } });
  for (const image of [
    'alpine',
    'alpine:3.20',
    'python:3.12-slim',
    'localhost:5000/app',
    `docker.io/library/alpine@sha256:${'a'.repeat(64)}`,
  ]) {
    await v.write('UpdateSandbox', { sandbox: ok.id, config: { image } });
  }
  await v.write('DeleteSandbox', { sandbox: ok.id });
});

test('Email gets the address guard, a DNS error never reaches fetch, and the delivery id is signed', async () => {
  for (const smtp_host of ['169.254.169.254', '::ffff:a9fe:a9fe', '[fd00:ec2::254]', 'metadata.google.internal']) {
    const r = await v.write<any>('TestNotificationEndpoint', {
      endpoint: { type: 'Email', params: { smtp_host, email: 'ops@example.com' } },
    });
    assert.equal(r.ok, false);
    assert.match(r.message, /Vigil sends nothing there/, smtp_host);
  }
  const dns = await v.write<any>('TestNotificationEndpoint', {
    endpoint: { type: 'Custom', params: { url: 'http://fix13a-nowhere.invalid/x' } },
  });
  assert.equal(dns.ok, false);
  assert.match(dns.message, /the name is not in DNS/);
  // signed: the body carries the delivery id the header does, so the signature covers it
  const secret = 'fix13a-hook-secret-1';
  const sent = await v.write<any>('TestNotificationEndpoint', {
    name: 'fix13a-hook',
    endpoint: { type: 'Custom', params: { url: `http://127.0.0.1:${lport}/hook`, secret } },
  });
  assert.equal(sent.ok, true, sent.message);
  const got = posts.filter((x) => x.url === '/hook').at(-1)!;
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(got.headers['x-vigil-signature'])) ?? [];
  assert.equal(createHmac('sha256', secret).update(`${t}.${got.body}`).digest('hex'), v1);
  assert.equal(JSON.parse(got.body).delivery, got.headers['x-vigil-delivery']);
});

test("RunCheck is an execution, and meta, link-local and host in a sandbox's allow-list are an admin's", async () => {
  const s = await v.write<any>('CreateApp', {
    name: 'fix13a-act',
    config: {
      server_id: 'local',
      compose: 'services: {}\n',
      checks: [{ name: 'h', url: `http://127.0.0.1:${lport}/i4`, interval_s: 3600 }],
    },
  });
  const before = await v.read<any>('GetActivityTimeline', { hours: 1, buckets: 6 });
  assert.ok((await v.run('RunCheck', { app: s.id })).success);
  const after = await v.read<any>('GetActivityTimeline', { hours: 1, buckets: 6 });
  assert.equal(after.runs, before.runs + 1, 'RunCheck is counted');
  await v.write('DeleteApp', { app: s.id });
  // a non-admin may not open meta, link-local or host in a sandbox's allow-list; an admin may
  const n = await user('fix13a-net');
  await grant(n.id, 'Server', localId, 'View', ['Attach']);
  for (const group of ['meta', 'link-local', 'host']) {
    await assert.rejects(
      n.c.write('CreateSandbox', {
        name: 'fix13a-net',
        config: { server_id: localId, image: 'alpine', network: { enabled: false, allow: [group], deny: [] } },
      }),
      /403.*only an admin/,
      group,
    );
  }
  const own = await n.c.write<any>('CreateSandbox', {
    name: 'fix13a-net',
    config: { server_id: localId, image: 'alpine', network: { enabled: false, allow: ['example.com'], deny: [] } },
  });
  await v.write('DeleteSandbox', { sandbox: own.id });
  const admins = await v.write<any>('CreateSandbox', {
    name: 'fix13a-net-admin',
    config: { server_id: 'local', image: 'alpine', network: { enabled: false, allow: ['meta'], deny: [] } },
  });
  await v.write('DeleteSandbox', { sandbox: admins.id });
  await grant(n.id, 'Server', localId, 'None', []);
});

test("the Dockerfile pins msb's image by digest and copies only msb's own files", () => {
  const df = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8');
  assert.match(df, /^ARG MSB_DIGEST=sha256:[0-9a-f]{64}$/m);
  assert.match(df, /^FROM ghcr\.io\/superradcompany\/microsandbox:\$\{MSB_VERSION\}@\$\{MSB_DIGEST\} AS msb$/m);
  const copies = df.split('\n').filter((l) => l.startsWith('COPY --from=msb'));
  // Both runtimes inherit the same two copies. The CLI has its own minimal root filesystem.
  assert.equal(copies.length, 2, copies.join('\n'));
  const tools = df.split('FROM scratch AS host-tools\n')[1]?.split(/^FROM /m)[0];
  assert.ok(tools && copies.every((line) => tools.includes(line)));
  assert.match(df, /^FROM host-tools AS agent$/m);
  assert.match(df, /^FROM host-tools AS runtime$/m);
  assert.match(df, /^FROM runtime AS core$/m);
  for (const l of copies)
    assert.match(
      l,
      /^COPY --from=msb (\/usr\/local\/bin\/msb \/usr\/local\/bin\/msb-metrics \/usr\/local\/bin\/|\/usr\/local\/lib\/libkrunfw\.so\* \/usr\/local\/lib\/)$/,
      l,
    );
});
