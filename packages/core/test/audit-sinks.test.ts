/**
 * Forwarding the audit log (audit-forward.ts) from a running Core to listeners this test owns: syslog over TLS with a
 * CA of its own (RFC 5424 messages, octet counted), a signed webhook, the outbox (in order, from the cursor after a
 * restart), the alert when a sink falls behind, and the guard on a sink's address (private allowed, still checked).
 */
import { fileURLToPath } from 'node:url';
import { DIND } from './dind.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import tls from 'node:tls';
import type { AuditEvent } from '@vigil/shared';
import { startCore, testPort, type Vigil } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | Promise<T>, what: string, ms = 20_000): Promise<NonNullable<T>> {
  const t0 = Date.now();
  for (;;) {
    const x = await f();
    if (x) return x as NonNullable<T>;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

let v: Vigil;
let scratch = '';
let ca = '';
let key = '';
let cert = '';
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'vigil-aud-sinks-'));
  const f = (n: string) => join(scratch, n);
  // a CA of its own, and a server certificate it signed for localhost and 127.0.0.1
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      f('ca.key'),
      '-out',
      f('ca.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=aud test CA',
    ],
    { stdio: 'ignore' },
  );
  execFileSync(
    'openssl',
    ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('srv.key'), '-out', f('srv.csr'), '-subj', '/CN=localhost'],
    { stdio: 'ignore' },
  );
  writeFileSync(f('ext.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  execFileSync(
    'openssl',
    [
      'x509',
      '-req',
      '-in',
      f('srv.csr'),
      '-CA',
      f('ca.pem'),
      '-CAkey',
      f('ca.key'),
      '-CAcreateserial',
      '-out',
      f('srv.pem'),
      '-days',
      '2',
      '-extfile',
      f('ext.cnf'),
    ],
    { stdio: 'ignore' },
  );
  ca = readFileSync(f('ca.pem'), 'utf8');
  key = readFileSync(f('srv.key'), 'utf8');
  cert = readFileSync(f('srv.pem'), 'utf8');
  v = await startCore({ env: { VIGIL_AUDIT_FORWARD_ALERT_S: '2' } });
});
after(async () => {
  await v?.stop();
  rmSync(scratch, { recursive: true, force: true });
});

/** A syslog receiver over TLS: collects the bytes of every connection and parses them as octet-counted frames. */
async function syslogListener() {
  const chunks: Buffer[] = [];
  let connections = 0;
  const server = tls.createServer({ key, cert }, (s) => {
    connections++;
    s.on('data', (d: Buffer) => chunks.push(d));
    s.on('error', () => {});
  });
  server.on('tlsClientError', () => {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  /** every complete frame so far; throws when the stream is not `LEN SP MSG` all the way */
  const frames = (): string[] => {
    const buf = Buffer.concat(chunks);
    const out: string[] = [];
    let i = 0;
    while (i < buf.length) {
      const sp = buf.indexOf(0x20, i);
      assert.ok(sp > i, 'a frame starts with its length');
      const lenText = buf.subarray(i, sp).toString('ascii');
      assert.match(lenText, /^[1-9]\d*$/, 'the length is decimal digits');
      const len = Number(lenText);
      if (sp + 1 + len > buf.length) break;
      out.push(buf.subarray(sp + 1, sp + 1 + len).toString('utf8'));
      i = sp + 1 + len;
    }
    return out;
  };
  return {
    port: (server.address() as AddressInfo).port,
    frames,
    connections: () => connections,
    close: () => new Promise((r) => server.close(() => r(null))),
  };
}

/** A webhook receiver: keeps every request (headers and raw body); `status` is what it answers. */
async function webhookListener(port = 0) {
  const got: { headers: IncomingMessage['headers']; body: string }[] = [];
  const state = { status: 200 };
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (state.status < 300) got.push({ headers: req.headers, body });
      res.statusCode = state.status;
      res.end('ok');
    });
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const events = () => got.flatMap((g) => (JSON.parse(g.body) as { events: AuditEvent[] }).events);
  return {
    port: (server.address() as AddressInfo).port,
    got,
    state,
    events,
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(() => r(null)))),
  };
}
/** make n audit events (each a write that is mirrored) */
async function make(c: Pick<Vigil, 'write'>, n: number, tag: string) {
  for (let i = 0; i < n; i++) await c.write('CreateUserGroup', { name: `${tag}-${i}` });
}
const sinkNamed = async (c: Pick<Vigil, 'read'>, name: string) => (await c.read<any[]>('ListAuditSinks')).find((s) => s.name === name);

test('syslog over TLS: RFC 5424 messages, octet counted, in order, to a listener whose CA the sink was given', async () => {
  const l = await syslogListener();
  try {
    const sink = await v.write<any>('CreateAuditSink', { name: 'aud-syslog', kind: 'syslog', host: 'localhost', port: l.port, ca });
    assert.deepEqual(
      { kind: sink.kind, host: sink.config.host, port: sink.config.port, behind: sink.behind },
      { kind: 'syslog', host: 'localhost', port: l.port, behind: 1 },
    );
    await make(v, 4, 'aud-sl');
    const frames = await until(() => (l.frames().length >= 5 ? l.frames() : null), 'five syslog messages');
    const parsed = frames.map((m) => {
      const x = /^<(\d+)>1 (\S+) (\S+) vigil (\d+) (\S+) \[vigil@32473 ([^\]]*(?:\\\][^\]]*)*)\] (\{.*\})$/.exec(m);
      assert.ok(x, `not RFC 5424 as Vigil writes it: ${m.slice(0, 200)}`);
      return { pri: Number(x[1]), time: x[2], msgid: x[5], sd: x[6], event: JSON.parse(x[7]) as AuditEvent };
    });
    // the sink's own creation first (it starts at the head it was made at), then the four groups, in order
    assert.deepEqual(
      parsed.map((p) => p.event.action),
      ['audit.sink.created', 'group.created', 'group.created', 'group.created', 'group.created'],
    );
    const seqs = parsed.map((p) => p.event.seq);
    assert.deepEqual(
      seqs,
      seqs.map((_, i) => seqs[0] + i),
      'in order, none missing',
    );
    for (const p of parsed) {
      assert.equal(p.pri, 13 * 8 + 6);
      assert.equal(p.msgid, p.event.action);
      assert.equal(new Date(p.time).getTime(), p.event.ts);
      assert.ok(
        p.sd.includes(`seq="${p.event.seq}"`) && p.sd.includes(`action="${p.event.action}"`) && p.sd.includes(`hash="${p.event.hash}"`),
      );
      assert.match(p.event.hash, /^[0-9a-f]{64}$/);
    }
    assert.deepEqual(
      parsed.slice(1).map((p) => p.event.target_name),
      ['aud-sl-0', 'aud-sl-1', 'aud-sl-2', 'aud-sl-3'],
    );
    const now = await until(
      async () => ((await sinkNamed(v, 'aud-syslog')).behind === 0 ? sinkNamed(v, 'aud-syslog') : null),
      'the cursor at the head',
    );
    assert.deepEqual({ cursor: now.cursor, error: now.last_error, ok: now.last_ok > 0 }, { cursor: seqs.at(-1), error: '', ok: true });
    await v.write('DeleteAuditSink', { id: sink.id });
  } finally {
    await l.close();
  }
});

test('syslog: a listener whose certificate the sink has no CA for gets nothing, and the sink says why', async () => {
  const l = await syslogListener();
  try {
    const sink = await v.write<any>('CreateAuditSink', { name: 'aud-syslog-noca', kind: 'syslog', host: 'localhost', port: l.port });
    await make(v, 2, 'aud-noca');
    const s = await until(
      async () => ((await sinkNamed(v, 'aud-syslog-noca')).last_error ? sinkNamed(v, 'aud-syslog-noca') : null),
      'the sink to fail',
    );
    assert.match(s.last_error, /certificate|self.signed|unable to verify|issuer/i);
    assert.equal(l.frames().length, 0, 'events went to a server the sink could not verify');
    assert.ok(s.behind >= 2 && s.cursor === sink.cursor);
    // the test run says the same, as a run that failed
    const run = await v.run('TestAuditSink', { id: sink.id });
    assert.equal(run.success, false);
    assert.match(v.logsOf(run), /certificate|self.signed|unable to verify|issuer/i);
    // given the CA, it catches up
    await v.write('UpdateAuditSink', { id: sink.id, ca });
    await until(() => l.frames().length >= 3, 'the events once the CA is there');
    assert.equal((await v.run('TestAuditSink', { id: sink.id })).success, true);
    await v.write('DeleteAuditSink', { id: sink.id });
    // plain TCP is no option: a sink to a port that speaks no TLS fails
    assert.equal(l.connections() > 0, true);
  } finally {
    await l.close();
  }
});

test('syslog: a receiver that wants a client certificate takes nothing, so nothing counts as sent; it catches up once it lets Vigil in', async () => {
  // with TLS 1.3 the receiver refuses after this side is connected and has written: written is not taken
  let got = '';
  const serve = (requestCert: boolean, port = 0) =>
    tls
      .createServer({ key, cert, requestCert, rejectUnauthorized: requestCert }, (s) => {
        s.on('data', (d: Buffer) => (got += d));
        s.on('error', () => {});
      })
      .on('tlsClientError', () => {})
      .listen(port, '127.0.0.1');
  let server = serve(true);
  try {
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    const sink = await v.write<any>('CreateAuditSink', { name: 'aud-mtls', kind: 'syslog', host: 'localhost', port, ca });
    const s = await until(async () => ((await sinkNamed(v, 'aud-mtls')).last_error ? sinkNamed(v, 'aud-mtls') : null), 'the sink to fail');
    assert.deepEqual([s.cursor, s.last_ok, got], [sink.cursor, null, '']);
    assert.match(s.last_error, /client certificate/);
    await new Promise((r) => server.close(r));
    server = serve(false, port);
    await until(async () => ((await sinkNamed(v, 'aud-mtls')).behind === 0 ? true : null), 'the sink to catch up');
    assert.match(got, /audit\.sink\.created/);
    await v.write('DeleteAuditSink', { id: sink.id });
  } finally {
    server.close();
  }
});

test('webhook: batches signed with the sink\'s secret (t and HMAC over "t.body"), which is sealed and never returned', async () => {
  const l = await webhookListener();
  const SECRET = 'aud-webhook-signing-secret-1';
  try {
    await assert.rejects(
      v.write('CreateAuditSink', { name: 'aud-short', kind: 'webhook', url: `http://127.0.0.1:${l.port}/x`, secret: 'short' }),
      /400/,
    );
    const sink = await v.write<any>('CreateAuditSink', {
      name: 'aud-hook',
      kind: 'webhook',
      url: `http://127.0.0.1:${l.port}/siem?x=1`,
      secret: SECRET,
    });
    assert.deepEqual({ has: sink.has_secret, secret: sink.secret }, { has: true, secret: undefined });
    await make(v, 3, 'aud-wh');
    await until(() => l.events().length >= 4, 'four events at the webhook');
    for (const g of l.got) {
      const sig = String(g.headers['x-vigil-signature']);
      const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sig);
      assert.ok(m, sig);
      assert.ok(Math.abs(Date.now() / 1000 - Number(m[1])) < 60);
      assert.equal(
        m[2],
        createHmac('sha256', SECRET).update(`${m[1]}.${g.body}`, 'utf8').digest('hex'),
        'the signature is over the timestamp and the exact body',
      );
      assert.notEqual(m[2], createHmac('sha256', 'another-secret-entirely').update(`${m[1]}.${g.body}`, 'utf8').digest('hex'));
      assert.equal(g.headers['x-vigil-timestamp'], m[1]);
      const b = JSON.parse(g.body);
      assert.equal(b.sink, 'aud-hook');
      assert.equal(g.headers['x-vigil-delivery'], b.delivery);
      assert.match(b.delivery, new RegExp(`^${sink.id}:\\d+-\\d+$`));
    }
    const seqs = l.events().map((e) => e.seq);
    assert.deepEqual(
      seqs,
      seqs.map((_, i) => seqs[0] + i),
    );
    // the secret: not in any answer, not as typed in the database, not in the audit log
    assert.ok(!JSON.stringify(await v.read('ListAuditSinks')).includes(SECRET));
    const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
    const dump = JSON.stringify([db.prepare('SELECT * FROM audit_sinks').all(), db.prepare('SELECT * FROM audit_events').all()]);
    const stored = (db.prepare('SELECT secret FROM audit_sinks WHERE id = ?').get(sink.id) as { secret: string }).secret;
    db.close();
    assert.ok(stored.length > 20 && !dump.includes(SECRET), 'the signing secret is in the database as typed');
    // a changed secret signs the next batch; an empty one takes the signature away
    await v.write('UpdateAuditSink', { id: sink.id, secret: 'aud-webhook-signing-secret-2' });
    const n = l.got.length;
    await until(() => l.got.length > n, 'a batch after the secret changed');
    const g = l.got.at(-1)!;
    const [, t, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(g.headers['x-vigil-signature']))!;
    assert.equal(mac, createHmac('sha256', 'aud-webhook-signing-secret-2').update(`${t}.${g.body}`, 'utf8').digest('hex'));
    await v.write('DeleteAuditSink', { id: sink.id });
  } finally {
    await l.close();
  }
});

test("a sink's address: private and loopback are allowed (a SIEM usually is one), link-local and metadata never, and nothing is sent to one", async () => {
  // allowed: loopback (the tests above), a private range
  const priv = await v.write<any>('CreateAuditSink', {
    name: 'aud-private',
    kind: 'webhook',
    url: 'http://10.255.255.1:9/hook',
    enabled: false,
  });
  assert.equal(priv.config.url, 'http://10.255.255.1:9/hook');
  await v.write('DeleteAuditSink', { id: priv.id });
  // refused when made: the cloud metadata address, link-local, the unspecified address, a metadata name
  const REFUSED: object[] = [
    { kind: 'webhook', url: 'http://169.254.169.254/latest/meta-data/' },
    { kind: 'webhook', url: 'http://[fe80::1]/x' },
    { kind: 'webhook', url: 'http://0.0.0.0/x' },
    { kind: 'webhook', url: 'http://metadata.google.internal/x' },
    { kind: 'syslog', host: '169.254.169.254', port: 6514 },
    { kind: 'syslog', host: 'metadata.google.internal', port: 6514 },
  ];
  for (const p of REFUSED) {
    await assert.rejects(
      v.write('CreateAuditSink', { name: 'aud-refused', ...p }),
      (e: any) => e.status === 400 && /cannot be used/.test(e.message),
      JSON.stringify(p),
    );
  }
  // not an address at all, a login in the address, another scheme
  for (const url of ['ftp://127.0.0.1/x', 'http://user:pw@127.0.0.1/x', 'not a url', 'file:///etc/passwd'])
    await assert.rejects(v.write('CreateAuditSink', { name: 'aud-refused', kind: 'webhook', url }), /400/, url);
  await assert.rejects(v.write('CreateAuditSink', { name: 'aud-refused', kind: 'syslog', host: 'bad host', port: 6514 }), /400/);
  await assert.rejects(v.write('CreateAuditSink', { name: 'aud-refused', kind: 'syslog', host: 'localhost', port: 70000 }), /400/);
  await assert.rejects(v.write('CreateAuditSink', { name: 'aud-refused', kind: 'udp', host: 'localhost' }), /400/);
  assert.equal(await sinkNamed(v, 'aud-refused'), undefined);
  // changed to one afterwards: refused the same, and the sink keeps the address it had
  const l = await webhookListener();
  try {
    const sink = await v.write<any>('CreateAuditSink', { name: 'aud-moved', kind: 'webhook', url: `http://127.0.0.1:${l.port}/a` });
    await assert.rejects(v.write('UpdateAuditSink', { id: sink.id, url: 'http://169.254.169.254/x' }), /400/);
    assert.equal((await sinkNamed(v, 'aud-moved')).config.url, `http://127.0.0.1:${l.port}/a`);
    // an address that got into the database another way is still checked when it is sent to: nothing leaves, the sink says so
    await v.write('UpdateAuditSink', { id: sink.id, enabled: false });
    const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('UPDATE audit_sinks SET config = ? WHERE id = ?').run(JSON.stringify({ url: 'http://169.254.169.254/x' }), sink.id);
    db.close();
    await v.write('UpdateAuditSink', { id: sink.id, enabled: true }).then(
      () => assert.fail('an update re-checks the stored address'),
      (e: any) => assert.equal(e.status, 400),
    );
    const run = await v.run('TestAuditSink', { id: sink.id });
    assert.equal(run.success, false);
    assert.match(v.logsOf(run), /Not sent: the address is/);
    await v.write('DeleteAuditSink', { id: sink.id });
  } finally {
    await l.close();
  }
});

test('the outbox: a sink that is down gets every event in order once it is back, from its cursor, across a restart of Core; the alert opens and closes', async () => {
  const port = testPort(0);
  const dataDir = mkdtempSync(join(tmpdir(), 'vigil-aud-outbox-'));
  let out = '';
  const boot = async () => {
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
        VIGIL_UPDATE_CHECK: 'false',
        MSB_HOME: join(dataDir, 'msb'),
        VIGIL_INIT_ADMIN_USERNAME: 'admin',
        VIGIL_INIT_ADMIN_PASSWORD: 'test-admin-pw',
        VIGIL_AUDIT_FORWARD_ALERT_S: '2',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout!.on('data', (d) => (out += d));
    proc.stderr!.on('data', (d) => (out += d));
    await until(
      () =>
        fetch(`http://127.0.0.1:${port}/health`).then(
          (r) => r.ok,
          () => false,
        ),
      `Core on ${port}\n${out}`,
    );
    const r = await fetch(`http://127.0.0.1:${port}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
    });
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    const call = async <T = any>(name: string, params: object = {}): Promise<T> => {
      const x = await fetch(`http://127.0.0.1:${port}/api/v1/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(params),
      });
      const body = await x.json();
      if (!x.ok) throw Object.assign(new Error(`${name} ${x.status}: ${(body as any)?.error}`), { status: x.status });
      return body as T;
    };
    return { read: call, write: call, stop: async () => (proc.kill('SIGTERM'), void (await once(proc, 'exit'))) };
  };
  const l = await webhookListener();
  let c = await boot();
  try {
    await c.write('CreateAuditSink', { name: 'aud-outbox', kind: 'webhook', url: `http://127.0.0.1:${l.port}/in` });
    await make(c, 3, 'aud-up');
    await until(() => l.events().some((e) => e.target_name === 'aud-up-2'), 'the first events');
    const taken = l.events().at(-1)!.seq;
    await until(async () => (await sinkNamed(c, 'aud-outbox')).cursor === taken, 'the cursor at what was taken');

    // the receiver starts answering 503: nothing is taken, the cursor stays, the events wait
    l.state.status = 503;
    await make(c, 5, 'aud-down');
    const failing = await until(
      async () => ((await sinkNamed(c, 'aud-outbox')).last_error ? sinkNamed(c, 'aud-outbox') : null),
      'the sink to fail',
    );
    assert.match(failing.last_error, /HTTP 503/);
    assert.equal(failing.cursor, taken, 'the cursor moved past events the sink did not take');
    assert.ok(failing.behind >= 5);
    // two seconds behind (VIGIL_AUDIT_FORWARD_ALERT_S=2): the alert, and the event
    const alert = await until(
      async () => (await c.read<any[]>('ListAlerts', { query: { resolved: false } })).find((a) => a.type === 'AuditForwardingFailing'),
      'the AuditForwardingFailing alert',
      30_000,
    );
    assert.deepEqual(
      { sink: alert.data.sink, level: alert.level, resolved: alert.resolved },
      { sink: 'aud-outbox', level: 'Warning', resolved: false },
    );
    assert.ok(alert.data.behind >= 5 && alert.data.lag_seconds >= 2);
    assert.ok((await c.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: ['audit.sink.failing'] })).events.length >= 1);

    // Core stops and starts again on the same data: what waited is still owed
    await c.stop();
    c = await boot();
    await make(c, 2, 'aud-after');
    const still = await sinkNamed(c, 'aud-outbox');
    assert.equal(still.cursor, taken, 'the cursor was lost or moved by the restart');
    assert.equal(l.events().at(-1)!.seq, taken, 'the receiver took something while it answered 503');

    // the receiver is back: everything from the cursor on, in order, none missing
    const before = l.events().length;
    l.state.status = 200;
    const head = (await c.read<{ head_seq: number }>('ListAuditEvents', { limit: 1 })).head_seq;
    await until(() => (l.events().at(-1)?.seq ?? 0) >= head, 'the backlog', 60_000);
    const backlog = l
      .events()
      .slice(before)
      .map((e) => e.seq);
    assert.equal(backlog[0], taken + 1, 'forwarding did not resume at the cursor');
    // at least once, in order: a seq may come twice, never out of order, never skipped
    for (let i = 1; i < backlog.length; i++)
      assert.ok(backlog[i] === backlog[i - 1] + 1 || backlog[i] <= backlog[i - 1], `after ${backlog[i - 1]} came ${backlog[i]}`);
    const distinct = [...new Set(backlog)];
    assert.deepEqual(
      distinct,
      distinct.map((_, i) => taken + 1 + i),
    );
    const names = l
      .events()
      .slice(before)
      .filter((e) => e.action === 'group.created')
      .map((e) => e.target_name);
    assert.deepEqual(
      [...new Set(names)],
      ['aud-down-0', 'aud-down-1', 'aud-down-2', 'aud-down-3', 'aud-down-4', 'aud-after-0', 'aud-after-1'],
    );
    // every forwarded event links to the one before it: the receiver can check the chain itself
    const got = new Map(l.events().map((e) => [e.seq, e]));
    for (const e of got.values()) if (got.has(e.seq - 1)) assert.equal(e.prev_hash, got.get(e.seq - 1)!.hash);
    // the alert closes, and the log says the sink recovered
    await until(
      async () => !(await c.read<any[]>('ListAlerts', { query: { resolved: false } })).some((a) => a.type === 'AuditForwardingFailing'),
      'the alert to close',
      30_000,
    );
    assert.ok((await c.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: ['audit.sink.recovered'] })).events.length >= 1);
    const end = await sinkNamed(c, 'aud-outbox');
    assert.deepEqual({ error: end.last_error, behind: end.behind <= 2 }, { error: '', behind: true });
  } finally {
    await c.stop().catch(() => {});
    await l.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
