/**
 * Core's HTTP and WebSocket API, sign-in, sessions and outbound requests, each attack replayed against a real Core on
 * a free port. Nothing here deploys: no container, volume or network is made. What must not happen:
 *   a WebSocket upgrade or one socket frame stops Core (a bad cookie, the path `//`, the frame `null`)
 *   a chunked body is read whole, before anyone is signed in
 *   any Authorization header switches the cookie's same-origin check off
 *   a browser's socket outlives its session's sign-out
 *   the time a wrong sign-in takes says whether the username exists; one address tries names without end
 *   an alerter's or a push address's name is resolved twice (checked, then connected to whatever it answers next)
 *   a username is another account's id
 *   two sign-ins in one second get the same second-step ticket
 *
 *   node --test --test-concurrency=1 packages/core/test/http-api-attacks.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { WebSocket } from 'ws';
import { probeDns } from '../src/probe.ts';
import { GuardRefused, guardedRequest } from '../src/guarded-request.ts';
import { startCore, type Vigil } from './helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const J = { 'content-type': 'application/json' };
const healthy = (v: Vigil) =>
  fetch(`${v.url}/health`).then(
    (r) => r.ok,
    () => false,
  );
const signIn = (v: Vigil, username: string, password: string) =>
  fetch(`${v.url}/auth/login`, { method: 'POST', headers: J, body: JSON.stringify({ username, password }) });

/** One raw request on a socket of its own; what came back in a second (or nothing). */
function raw(port: number, text: string): Promise<string> {
  return new Promise((resolve) => {
    let got = '';
    const s = net.connect(port, '127.0.0.1', () => s.write(text));
    s.on('data', (d) => (got += d));
    s.on('error', () => resolve(got));
    s.on('close', () => resolve(got));
    setTimeout(() => s.destroy(), 1000);
  });
}
const upgrade = (port: number, path: string, extra = '') =>
  raw(
    port,
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`,
  );

/** A chunked POST (no Content-Length) of `mib` MiB of JSON; the status, and how many MiB went out before the answer. */
function chunked(url: string, headers: Record<string, string>, mib: number): Promise<{ status?: number; sent: number; error?: string }> {
  return new Promise((resolve) => {
    let sent = 0;
    let answered = false;
    const req = http.request(url, { method: 'POST', headers: { ...J, 'transfer-encoding': 'chunked', ...headers } }, (res) => {
      answered = true;
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, sent }));
      res.on('error', () => resolve({ status: res.statusCode, sent }));
    });
    req.on('error', (e) => !answered && resolve({ sent, error: (e as NodeJS.ErrnoException).code }));
    const mibOfSpaces = Buffer.alloc(1024 * 1024, 0x20);
    req.write('{"username":"p21-nobody","password":"');
    const go = () => {
      while (sent < mib && !answered) {
        sent++;
        if (!req.write(mibOfSpaces)) return void req.once('drain', go);
      }
      req.end('"}');
    };
    go();
  });
}

let v: Vigil;
before(async () => {
  v = await startCore({ port: 9521 });
});
after(async () => {
  await v?.stop();
});

test('nothing sent to the socket endpoints stops Core', { timeout: 120_000 }, async () => {
  // a Core of its own for each: one that ended its process would hide the next
  const attacks: [string, (c: Vigil) => Promise<unknown>][] = [
    ['an upgrade whose cookie is not valid percent-encoding', (c) => upgrade(c.port, '/ws', 'Cookie: a=%%\r\n')],
    ['an upgrade to the path //', (c) => upgrade(c.port, '//')],
    [
      'the frame null on a signed-in socket',
      async (c) => {
        const ws = new WebSocket(`ws://127.0.0.1:${c.port}/ws`, { headers: { cookie: c.cookie } });
        await new Promise((r, j) => (ws.on('open', r), ws.on('error', j)));
        for (const frame of [
          'null',
          '7',
          '"x"',
          '[]',
          '{"t":"stream"}',
          '{"t":"stream","id":1,"kind":"nope","params":3}',
          '{"t":"input"}',
          '{"t":"close"}',
        ])
          ws.send(frame);
        await sleep(500);
        ws.terminate();
      },
    ],
  ];
  for (const [what, attack] of attacks) {
    const c = await startCore({ port: 9522 });
    try {
      await attack(c);
      await sleep(300);
      assert.equal(await healthy(c), true, `Core stopped after ${what}:\n${c.output().slice(-600)}`);
      assert.equal(c.proc.exitCode, null, `Core exited after ${what}`);
    } finally {
      await c.stop();
    }
  }
  // and the upgrade still answers as it did: nobody signed in is 401, another site's page 403
  assert.match(await upgrade(v.port, '/ws'), /^HTTP\/1\.1 401/);
  assert.match(await upgrade(v.port, '/ws', `Origin: https://evil.example\r\nCookie: ${v.cookie}\r\n`), /^HTTP\/1\.1 403/);
});

test('a body with no Content-Length is read no further than its limit', { timeout: 120_000 }, async () => {
  // nobody signed in: /auth takes 256 KiB, never all 24 MiB sent
  // Refused means a 413, or the connection cut once the limit was passed: Core closes the socket at its limit, and
  // under load the reset can reach the client before the 413 does (it is still writing what it buffered: macOS says
  // ECONNRESET, Linux EPIPE too). Never an
  // ordinary answer, which would mean everything was read.
  const refused = (r: { status?: number; error?: string }) =>
    r.status === 413 || (r.status === undefined && (r.error === 'ECONNRESET' || r.error === 'EPIPE'));
  const anon = await chunked(`${v.url}/auth/login`, {}, 24);
  assert.ok(refused(anon), JSON.stringify(anon));
  // signed in: an API call takes 16 MiB, chunked or not, never the 20 MiB sent
  const call = await chunked(`${v.url}/api/v1/GetVersion`, { cookie: v.cookie }, 20);
  assert.ok(refused(call), JSON.stringify(call));
  // what is under the limit still works, chunked too
  const small = await chunked(`${v.url}/api/v1/GetVersion`, { cookie: v.cookie }, 1);
  assert.equal(small.status, 200, JSON.stringify(small));
  // an MCP session's messages after its first are bounded by the MCP library itself
  const key = await v.write<{ key: string; secret: string }>('CreateApiKey', { name: 'p21-mcp' });
  const mcp = { authorization: `Bearer ${key.key}:${key.secret}`, accept: 'application/json, text/event-stream' };
  const init = await fetch(`${v.url}/mcp`, {
    method: 'POST',
    headers: { ...J, ...mcp },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'p21', version: '1' } },
    }),
  });
  assert.equal(init.status, 200, await init.clone().text());
  const session = { ...mcp, 'mcp-session-id': init.headers.get('mcp-session-id')!, 'mcp-protocol-version': '2025-11-25' };
  await init.body?.cancel();
  assert.equal((await chunked(`${v.url}/mcp`, session, 6)).status, 413, 'an MCP session message of 6 MiB was read');
  const listed = await fetch(`${v.url}/mcp`, {
    method: 'POST',
    headers: { ...J, ...session },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  assert.equal(listed.status, 200);
  assert.match(await listed.text(), /vigil_fleet_status/);
  // a body that is JSON but no object is no call (it was a 500)
  for (const body of ['null', '7', '[]']) {
    const r = await fetch(`${v.url}/api/v1/GetVersion`, { method: 'POST', headers: { ...J, cookie: v.cookie }, body });
    assert.equal(r.status, 400, body);
  }
  assert.equal(await healthy(v), true);
});

test('an Authorization header that is no bearer token leaves the same-origin check on', async () => {
  const post = (path: string, headers: Record<string, string>, body?: string) =>
    fetch(`${v.url}${path}`, { method: 'POST', headers: { cookie: v.cookie, ...headers }, body }).then((r) => r.status);
  const evil = { origin: 'https://evil.example' };
  // a proxy's Basic sign-in is added by the browser to every request, another site's included
  const basic = { ...evil, authorization: 'Basic dXNlcjpwdw==' };
  assert.equal(await post('/api/v1/CreateTag', { ...J, ...evil }, JSON.stringify({ name: 'p21-csrf-a' })), 403);
  assert.equal(
    await post('/api/v1/CreateTag', { ...J, ...basic }, JSON.stringify({ name: 'p21-csrf-b' })),
    403,
    'the cookie carried a write from another site',
  );
  // a body-less execution needs no JSON content type: before, this ran as the admin
  assert.equal(await post('/api/v1/RunAutoUpdates', basic), 403, 'the cookie carried an execution from another site');
  assert.equal(await post('/api/v1/CreateTag', { ...J, ...evil, authorization: 'Bearer' }, JSON.stringify({ name: 'p21-csrf-c' })), 403);
  assert.deepEqual(
    (await v.read<{ name: string }[]>('ListTags')).filter((t) => t.name.startsWith('p21-csrf')),
    [],
  );
  // a bearer token is not ambient: it still works from anywhere, as an API key does
  const token = decodeURIComponent(v.cookie.split('=')[1]!);
  assert.equal(
    await fetch(`${v.url}/api/v1/GetVersion`, {
      method: 'POST',
      headers: { ...J, ...evil, authorization: `Bearer ${token}` },
      body: '{}',
    }).then((r) => r.status),
    200,
  );
  // and Vigil's own pages behind such a proxy still work
  assert.equal(await post('/api/v1/GetVersion', { ...J, origin: v.url, authorization: 'Basic dXNlcjpwdw==' }, '{}'), 200);
});

test('signing out ends the session’s socket', { timeout: 60_000 }, async () => {
  await v.write('CreateLocalUser', { username: 'p21-socket', password: 'p21-socket-pw-1' });
  const r = await signIn(v, 'p21-socket', 'p21-socket-pw-1');
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  const open = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${v.port}/ws`, { headers: { cookie } });
    let code = 0;
    ws.on('close', (c) => (code = c));
    ws.on('error', () => {});
    await new Promise(
      (res, rej) => (ws.on('open', res), ws.on('unexpected-response', (_q, s) => rej(new Error(`upgrade answered ${s.statusCode}`)))),
    );
    return { ws, code: () => code };
  };
  const a = await open();
  const b = await open();
  // one with a stream asked for (refused: no permission), one idle: both must go
  a.ws.send(JSON.stringify({ t: 'stream', id: 's1', kind: 'docker_events', params: { server: 'local' } }));
  assert.equal((await fetch(`${v.url}/auth/logout`, { method: 'POST', headers: { cookie } })).status, 200);
  for (let i = 0; i < 150 && !(a.code() && b.code()); i++) await sleep(100);
  assert.equal(a.code(), 4401, 'the socket stayed open after its session signed out');
  assert.equal(b.code(), 4401, 'an idle socket stayed open after its session signed out');
  // the signed-out cookie opens no new one
  await assert.rejects(open(), /401/);
});

test('a wrong sign-in takes as long for a name nobody has, and an address is slowed', { timeout: 120_000 }, async () => {
  // a Core of its own: this test gets its address slowed down
  const c = await startCore({ port: 9523 });
  try {
    await c.write('CreateLocalUser', { username: 'p21-known', password: 'p21-known-pw-1' });
    const timed = async (username: string) => {
      const t0 = performance.now();
      const r = await signIn(c, username, 'not-the-password');
      assert.equal(r.status, 401);
      return performance.now() - t0;
    };
    const median = (xs: number[]) => xs.sort((x, y) => x - y)[Math.floor(xs.length / 2)]!;
    const unknown: number[] = [];
    const known: number[] = [];
    for (let i = 0; i < 4; i++) {
      unknown.push(await timed(`p21-nobody-${i}`));
      known.push(await timed('p21-known'));
    }
    // before: about 1 ms against about 50 ms (the password check ran only for an account that exists)
    assert.ok(median(unknown) > median(known) / 2, `unknown ${median(unknown).toFixed(1)} ms, known ${median(known).toFixed(1)} ms`);
    // eight wrong so far; a new name each time was never slowed before. The twentieth wrong one makes the address wait
    let status = 0;
    let tries = 8;
    for (; tries < 40 && status !== 429; tries++) status = (await signIn(c, `p21-spray-${tries}`, 'not-the-password')).status;
    assert.equal(status, 429, 'one address tried 40 names and was never slowed');
    assert.equal(tries, 21, 'the address waits after its twentieth wrong sign-in');
    // the right password waits too (the address is what is slowed), and says so
    const waiting = await signIn(c, 'p21-known', 'p21-known-pw-1');
    assert.equal(waiting.status, 429);
    assert.equal(((await waiting.json()) as { code?: string }).code, 'err.authRoutes.tooManyAttemptsTryAgainIn');
  } finally {
    await c.stop();
  }
});

test('a request to someone’s address goes to the address that was checked', { timeout: 30_000 }, async () => {
  const seen: { method?: string; url?: string; host?: string; body: string }[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, host: req.headers.host, body });
      if (req.url === '/moved') res.writeHead(302, { location: `http://127.0.0.1:${port}/elsewhere` }).end();
      else res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  const real = probeDns.lookup;
  let lookups = 0;
  // a name that is in no DNS: only the check's own answer can lead anywhere
  probeDns.lookup = (async (host: string) => {
    lookups++;
    if (host === 'checked.p21.test') return [{ address: '127.0.0.1', family: 4 }];
    throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  }) as typeof probeDns.lookup;
  try {
    // before: the check passed and fetch then asked DNS itself for the name (here: ENOTFOUND; for an attacker's name,
    // whatever it answers the second time)
    const r = await guardedRequest(`http://checked.p21.test:${port}/hook?x=1`, {
      method: 'POST',
      headers: J,
      body: '{"a":1}',
      timeoutMs: 5000,
    });
    assert.equal(r.status, 204);
    assert.equal(lookups, 1, 'the name was resolved more than once');
    assert.deepEqual(seen, [{ method: 'POST', url: '/hook?x=1', host: `checked.p21.test:${port}`, body: '{"a":1}' }]);
    // a person who is not an admin: public addresses only, and nothing is sent
    await assert.rejects(
      guardedRequest(`http://checked.p21.test:${port}/hook`, { method: 'POST', timeoutMs: 5000, publicOnly: true }),
      (e) => e instanceof GuardRefused && /loopback/.test(e.message),
    );
    await assert.rejects(guardedRequest('http://169.254.169.254/latest/meta-data/', { timeoutMs: 5000 }), GuardRefused);
    await assert.rejects(guardedRequest('http://[::ffff:169.254.169.254]/', { timeoutMs: 5000 }), GuardRefused);
    await assert.rejects(guardedRequest('http://0.0.0.0/', { timeoutMs: 5000 }), GuardRefused);
    assert.equal(seen.length, 1);
    // a redirect is an answer, never followed
    assert.equal((await guardedRequest(`http://checked.p21.test:${port}/moved`, { timeoutMs: 5000 })).status, 302);
    assert.deepEqual(
      seen.map((s) => s.url),
      ['/hook?x=1', '/moved'],
    );
  } finally {
    probeDns.lookup = real;
    server.close();
  }
  // and the two places that send to an address a person gave use it: no fetch of their own is left (it failed here
  // before: alerts.ts `http` and browser-push.ts `pushTo` checked the host, then called fetch)
  for (const f of ['../src/modules/alerts.ts', '../src/modules/browser-push.ts']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\bfetch\(/, `${f} calls fetch itself`);
    assert.match(src, /guardedRequest\(/, f);
  }
});

test('a username is never another account’s id', async () => {
  const bob = await v.write<{ id: string }>('CreateLocalUser', { username: 'p21-bob', password: 'p21-bob-pw-123' });
  await v.write('CreateLocalUser', { username: 'p21-eve', password: 'p21-eve-pw-123' });
  const eve = await v.as('p21-eve', 'p21-eve-pw-123');
  // before: 200, and "the user <bob's id>" had two answers
  await assert.rejects(eve.write('UpdateUsername', { username: bob.id }), /409/);
  await assert.rejects(v.write('CreateLocalUser', { username: bob.id, password: 'p21-other-pw-1' }), /409/);
  await assert.rejects(v.write('CreateServiceUser', { username: bob.id }), /409/);
  // an account's own name, again, and a free one are fine
  assert.equal((await eve.write<{ username: string }>('UpdateUsername', { username: 'p21-eve' })).username, 'p21-eve');
  assert.equal((await eve.write<{ username: string }>('UpdateUsername', { username: 'p21-eve2' })).username, 'p21-eve2');
  assert.equal((await v.read<{ username: string }>('FindUser', { user: bob.id })).username, 'p21-bob');
});

test('every second-step ticket is its own', { timeout: 60_000 }, async () => {
  await v.write('CreateLocalUser', { username: 'p21-totp', password: 'p21-totp-pw-123' });
  const first = await signIn(v, 'p21-totp', 'p21-totp-pw-123');
  const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0]!;
  const post = (path: string, body: object) =>
    fetch(`${v.url}${path}`, { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify(body) });
  const { secret } = (await (await post('/auth/totp/enroll', { password: 'p21-totp-pw-123' })).json()) as { secret: string };
  // RFC 6238 with the secret Core gave
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const off = h[h.length - 1]! & 0xf;
  const code = String((((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!) % 1_000_000).padStart(6, '0');
  assert.equal((await post('/auth/totp/confirm', { code })).status, 200);
  // three sign-ins at once: before, those within one second got the very same ticket (so one person's use of it,
  // or its fifth wrong code, ended the other's sign-in)
  const tickets = await Promise.all(
    [0, 1, 2].map(async () => ((await (await signIn(v, 'p21-totp', 'p21-totp-pw-123')).json()) as { ticket?: string }).ticket),
  );
  assert.ok(
    tickets.every((t) => typeof t === 'string' && t.length > 20),
    JSON.stringify(tickets),
  );
  assert.equal(new Set(tickets).size, 3, 'two sign-ins shared one ticket');
});
