/**
 * Sessions as rows (users.ts, modules/sessions.ts).
 *
 * In this process, with a clock the test moves: the idle and the absolute limit, how often a session's last use is
 * written, a token with no row, and the reveal grant that ends with its session.
 *
 * Against a running Core: ending a session closes its socket and the command it runs at once, the calls and who may
 * use them (another person's sessions are an admin's to see and end, a super admin's only a super admin's).
 */
import { parseTestResponse } from './api-traffic.ts';
import { DIND } from './dind.ts';
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import type { AuditEvent, SessionInfo } from '@vigil/shared';
import { core, initCore } from '../src/core.ts';
import { listAuditEvents } from '../src/audit.ts';
import { grant, grantFor } from '../src/secrets-lock.ts';
import {
  createUser,
  listSessions,
  revokeSession,
  revokeSessionsOf,
  revokeToken,
  sessionIdOf,
  sessionToken,
  signToken,
  sweepSessions,
  updateStored,
  userFromSession,
} from '../src/users.ts';
import { ensure } from './images.ts';
import { storedHash } from './stored-hash.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ------------------------------------------------------------------ in this process
let dir = '';
const T0 = Date.UTC(2026, 5, 1, 12);
function freshCore(over: Record<string, unknown> = {}) {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(join(tmpdir(), 'vigil-aud-sessions-'));
  initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1', ...over });
  const u = createUser({ username: 'ada', password_hash: storedHash('ada-password-1') });
  return updateStored(u.id, (d) => (d.enabled = true));
}
const actions = () =>
  listAuditEvents({ limit: 500 })
    .events.reverse()
    .map((e) => e.action);
const row = (id: string) =>
  core.db.get<{ last_seen_at: number; revoked_at: number | null; revoke_reason: string | null }>(
    'SELECT last_seen_at, revoked_at, revoke_reason FROM sessions WHERE id = ?',
    id,
  )!;

test('the defaults: 12 hours idle, 7 days in all', () => {
  freshCore();
  assert.deepEqual([core.config.session_idle_s, core.config.jwt_ttl_s], [12 * 3600, 7 * 24 * 3600]);
});

test('idle: a session not used for 12 hours is over, said once; one that is used carries on', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const u = freshCore();
    const used = sessionToken(u, { method: 'password', ip: '10.0.0.1', user_agent: 'test' });
    const left = sessionToken(u, { method: 'password' });
    // used every 11 hours: never idle
    for (let i = 1; i <= 4; i++) {
      mock.timers.setTime(T0 + i * 11 * HOUR);
      assert.equal(userFromSession(used)?.id, u.id, `used at +${i * 11} h`);
    }
    // the other was left alone for 44 hours
    assert.equal(userFromSession(left), null);
    assert.deepEqual(
      { reason: row(sessionIdOf(left)!).revoke_reason, revoked: !!row(sessionIdOf(left)!).revoked_at },
      { reason: 'idle', revoked: true },
    );
    assert.equal(userFromSession(left), null);
    assert.equal(actions().filter((a) => a === 'session.expired_idle').length, 1, 'said once, not at every try');
    assert.deepEqual(
      listSessions(u.id).map((s) => s.id),
      [sessionIdOf(used)],
    );
    // one second short of the limit is still a session; at the limit it is not
    const edge = sessionToken(u, { method: 'password' });
    mock.timers.setTime(Date.now() + 12 * HOUR - 1000);
    assert.equal(userFromSession(edge, { touch: false })?.id, u.id);
    mock.timers.setTime(Date.now() + 1000);
    assert.equal(userFromSession(edge), null);
  } finally {
    mock.timers.reset();
  }
});

test('absolute: a session ends 7 days after it was made, however much it is used', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const u = freshCore();
    const t = sessionToken(u, { method: 'password' });
    for (let h = 6; h < 7 * 24; h += 6) {
      mock.timers.setTime(T0 + h * HOUR);
      assert.equal(userFromSession(t)?.id, u.id, `+${h} h`);
    }
    mock.timers.setTime(T0 + 7 * DAY - 1000);
    assert.equal(userFromSession(t)?.id, u.id);
    mock.timers.setTime(T0 + 7 * DAY);
    assert.equal(userFromSession(t), null, 'used a second ago, and seven days old');
    assert.deepEqual(listSessions(u.id), []);
    // a token that says it lives longer than its row does is still over: the row decides
    const long = signToken({ sub: u.id, kind: 'session', jti: sessionIdOf(t) }, 365 * 24 * 3600);
    assert.equal(userFromSession(long), null);
  } finally {
    mock.timers.reset();
  }
});

test('the idle limit can be turned off (0), and a shorter one applies to sessions already made', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const u = freshCore({ session_idle_s: 0 });
    const t = sessionToken(u, { method: 'password' });
    mock.timers.setTime(T0 + 6 * DAY);
    assert.equal(userFromSession(t)?.id, u.id);
    // Core started again with a 15 minute limit: the session, idle for longer since its last use, is over
    core.config.session_idle_s = 900;
    mock.timers.setTime(Date.now() + 16 * 60_000);
    assert.equal(userFromSession(t), null);
  } finally {
    mock.timers.reset();
  }
});

test("a session's last use is written at most once a minute, and a socket's own check never counts as use", () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const u = freshCore();
    const t = sessionToken(u, { method: 'password' });
    const id = sessionIdOf(t)!;
    let writes = 0;
    const run = core.db.run.bind(core.db);
    core.db.run = ((q: string, ...a: unknown[]) => {
      if (/UPDATE sessions SET last_seen_at/.test(q)) writes++;
      return run(q, ...a);
    }) as typeof core.db.run;
    for (let s = 1; s <= 59; s++) {
      mock.timers.setTime(T0 + s * 1000);
      assert.ok(userFromSession(t));
    }
    assert.deepEqual([writes, row(id).last_seen_at], [0, T0]);
    mock.timers.setTime(T0 + 60_000);
    assert.ok(userFromSession(t));
    assert.deepEqual([writes, row(id).last_seen_at], [1, T0 + 60_000]);
    for (let s = 61; s <= 300; s++) {
      mock.timers.setTime(T0 + s * 1000);
      assert.ok(userFromSession(t));
    }
    assert.equal(writes, 5, 'five minutes of requests every second write five times');
    // an open page whose socket asks every few seconds does not keep the session from going idle
    const seen = row(id).last_seen_at;
    for (let m = 1; m < 12 * 60; m += 5) {
      mock.timers.setTime(seen + m * 60_000);
      assert.ok(userFromSession(t, { touch: false }));
    }
    assert.equal(row(id).last_seen_at, seen);
    mock.timers.setTime(seen + 12 * HOUR);
    assert.equal(userFromSession(t, { touch: false }), null);
  } finally {
    mock.timers.reset();
  }
});

test("a token with no row is no session: one Core signed before sessions were rows, or one signed with a stolen key's shape but no sign-in", () => {
  const u = freshCore();
  // exactly what Core issued before: signed with the session key, the right kind, a jti of its own, not expired
  const old = signToken({ sub: u.id, kind: 'session', at: Date.now(), jti: 'c29tZS1vbGQtanRp' });
  assert.equal(userFromSession(old), null);
  assert.equal(userFromSession(signToken({ sub: u.id, kind: 'session' })), null, 'no jti');
  // a row that is someone else's: the token's user must be the row's
  const other = updateStored(createUser({ username: 'bob', password_hash: storedHash('bob-password-1') }).id, (d) => (d.enabled = true));
  const theirs = sessionToken(other, { method: 'password' });
  assert.equal(userFromSession(signToken({ sub: u.id, kind: 'session', jti: sessionIdOf(theirs) })), null);
  assert.equal(userFromSession(theirs)?.id, other.id);
  // another kind of token Core signs (a second-step ticket) is no session
  assert.equal(userFromSession(signToken({ sub: u.id, kind: 'mfa', jti: sessionIdOf(theirs) })), null);
  // a token not signed with Core's key
  const [h, b] = theirs.split('.');
  assert.equal(userFromSession(`${h}.${b}.${'A'.repeat(43)}`), null);
  assert.equal(sessionIdOf(`${h}.${b}.${'A'.repeat(43)}`), undefined);
});

test("revoking: one session by its id, all but one, signing out; each is over at once and stays over; a disabled user's do not come back", () => {
  const u = freshCore();
  const [a, b, c, d] = [0, 1, 2, 3].map((i) => sessionToken(u, { method: i === 3 ? 'passkey' : 'password', ip: `10.0.0.${i}` }));
  assert.deepEqual(
    listSessions(u.id, sessionIdOf(b))
      .map((s) => [s.ip, s.method, !!s.current])
      .sort(),
    [
      ['10.0.0.0', 'password', false],
      ['10.0.0.1', 'password', true],
      ['10.0.0.2', 'password', false],
      ['10.0.0.3', 'passkey', false],
    ],
  );
  // someone else's id, a made-up id, the same id twice
  const other = updateStored(createUser({ username: 'bob', password_hash: storedHash('bob-password-1') }).id, (x) => (x.enabled = true));
  assert.equal(revokeSession(other.id, sessionIdOf(a)!, { reason: 'revoked' }), false, "a session is ended only as its owner's");
  assert.ok(userFromSession(a));
  assert.equal(revokeSession(u.id, 'no-such-session', { reason: 'revoked' }), false);
  assert.equal(revokeSession(u.id, sessionIdOf(a)!, { by: u, reason: 'revoked' }), true);
  assert.equal(revokeSession(u.id, sessionIdOf(a)!, { by: u, reason: 'revoked' }), false);
  assert.equal(userFromSession(a), null);
  assert.equal(revokeSessionsOf(u.id, { by: u, reason: 'revoked', except: sessionIdOf(b) }), 2);
  assert.deepEqual([userFromSession(b)?.id, userFromSession(c), userFromSession(d)], [u.id, null, null]);
  assert.equal(revokeToken(b)?.id, u.id);
  assert.equal(userFromSession(b), null);
  assert.equal(revokeToken(b), undefined, 'signing out twice is nothing the second time');
  // the audit log: who, which sessions, why
  const revoked = listAuditEvents({ actions: ['session.revoked'] }).events.reverse();
  assert.deepEqual(
    revoked.map((e) => [e.details.count, e.details.reason, e.actor_name, e.target_name]),
    [
      [1, 'revoked', 'ada', 'ada'],
      [2, 'revoked', 'ada', 'ada'],
    ],
  );
  assert.deepEqual((revoked[1].details.sessions as string[]).sort(), [sessionIdOf(c)!, sessionIdOf(d)!].sort());
  // a disabled user has no session; enabled again, the one from before is still over
  const t = sessionToken(u, { method: 'password' });
  updateStored(u.id, (x) => (x.enabled = false));
  assert.equal(userFromSession(t), null);
  revokeSessionsOf(u.id, { reason: 'disabled' });
  updateStored(u.id, (x) => (x.enabled = true));
  assert.equal(userFromSession(t), null);
  // rows of sessions over for more than a week go
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 8 * DAY });
  try {
    sweepSessions();
    assert.equal(core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', u.id)!.n, 0);
  } finally {
    mock.timers.reset();
  }
});

test('a reveal grant ends with its session: revoked, signed out, or gone idle', () => {
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    const u = updateStored(freshCore().id, (d) => (d.admin = true));
    const [a, b, c, keep] = [0, 1, 2, 3].map(() => sessionToken(u, { method: 'password' }));
    for (const t of [a, b, c, keep]) assert.ok(grant(t, u.id) > Date.now());
    for (const t of [a, b, c, keep]) assert.ok(grantFor(t, u.id));
    // a grant is its session's own: another session of the same person has none
    const fresh = sessionToken(u, { method: 'password' });
    assert.equal(grantFor(fresh, u.id), undefined);
    revokeSession(u.id, sessionIdOf(a)!, { reason: 'revoked' });
    assert.equal(grantFor(a, u.id), undefined, 'the grant outlived its revoked session');
    revokeToken(b);
    assert.equal(grantFor(b, u.id), undefined, 'the grant outlived a sign-out');
    assert.ok(grantFor(c, u.id) && grantFor(keep, u.id), "another session's grant went with it");
    // an API key's grant is not a session's: ending sessions leaves it
    assert.ok(grant('key:K-some-key', u.id));
    revokeSessionsOf(u.id, { reason: 'revoked', except: sessionIdOf(keep) });
    assert.equal(grantFor(c, u.id), undefined);
    assert.ok(grantFor(keep, u.id));
    assert.ok(grantFor('key:K-some-key', u.id));
    // idle: the session is found over on its next use, and the grant goes with it (it would have run out by itself
    // long before; the point is that nothing is left that names a dead session)
    core.config.session_idle_s = 60;
    mock.timers.setTime(T0 + 61_000);
    assert.equal(userFromSession(keep), null);
    mock.timers.setTime(T0);
    assert.equal(grantFor(keep, u.id), undefined, 'the grant outlived a session that went idle');
  } finally {
    mock.timers.reset();
  }
});

// ------------------------------------------------------------------ against a running Core
let v: Vigil;
const CONTAINER = `aud-${RUN}-sh`;
const docker = (...args: string[]) =>
  execFileSync('docker', ['-H', DIND, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
before(async () => {
  v = await startCore({});
  ensure('busybox:1.37');
  try {
    docker('rm', '-f', CONTAINER);
  } catch {}
  docker('run', '-d', '--name', CONTAINER, 'busybox:1.37', 'sleep', '900');
});
after(async () => {
  try {
    docker('rm', '-f', CONTAINER);
  } catch {}
  await v?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const J = { 'content-type': 'application/json' };
async function signIn(username: string, password: string, ua = 'aud-test') {
  const r = await fetch(`${v.url}/auth/login`, {
    method: 'POST',
    headers: { ...J, 'user-agent': ua },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(r.status, 200, await r.clone().text());
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
  const call = async <T = any>(name: string, params: object = {}): Promise<T> => {
    const x = await fetch(`${v.url}/api/v1/${name}`, { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify(params) });
    const text = await x.text();
    const body = parseTestResponse(x, text);
    if (!x.ok) throw Object.assign(new Error(`${name} ${x.status}: ${body?.error}`), { status: x.status, code: body?.code });
    return body as T;
  };
  return { cookie, call };
}
async function person(username: string, o: { admin?: boolean } = {}) {
  const password = `${username}-password-1`;
  const u = await v.write<any>('CreateLocalUser', { username, password });
  if (o.admin) await v.write('UpdateUserAdmin', { user: u.id, admin: true });
  return { id: u.id as string, username, password };
}
async function socket(cookie: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${v.port}/ws`, { headers: { cookie, origin: v.url } });
  const got: any[] = [];
  let code = 0;
  let closedAt = 0;
  ws.on('message', (raw) => got.push(JSON.parse(String(raw))));
  ws.on('close', (c) => ((code = c), (closedAt = Date.now())));
  ws.on('error', () => {});
  await new Promise(
    (res, rej) => (ws.on('open', res), ws.on('unexpected-response', (_q, s) => rej(new Error(`upgrade answered ${s.statusCode}`)))),
  );
  return { ws, got, code: () => code, closedAt: () => closedAt };
}
const auditOf = async (q: object) => (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { ...q, limit: 500 })).events.reverse();

test(
  "ending a session closes its socket and its shell at once, and ends the command it runs; the person's other session carries on",
  { timeout: 120_000 },
  async () => {
    const p = await person('aud-term', { admin: true });
    const a = await signIn(p.username, p.password);
    const b = await signIn(p.username, p.password);
    const sessions = await a.call<SessionInfo[]>('ListMySessions');
    assert.equal(sessions.length, 2);
    const mine = sessions.find((s) => s.current)!;
    // session a: a socket with a shell open in a container, a second idle socket, and a long command over HTTP
    const s1 = await socket(a.cookie);
    const s2 = await socket(a.cookie);
    const other = await socket(b.cookie);
    s1.ws.send(
      JSON.stringify({ t: 'stream', id: 'sh', kind: 'container_exec', params: { server: 'local', container: CONTAINER, shell: 'sh' } }),
    );
    for (let i = 0; i < 100 && !s1.got.some((m) => m.id === 'sh'); i++) await sleep(100);
    s1.ws.send(JSON.stringify({ t: 'input', id: 'sh', d: { data: 'echo aud-shell-$((40+2))\n' } }));
    for (let i = 0; i < 100 && !s1.got.some((m) => m.id === 'sh' && m.t === 'data' && JSON.stringify(m.d).includes('aud-shell-42')); i++)
      await sleep(100);
    assert.ok(
      s1.got.some((m) => m.id === 'sh' && m.t === 'data' && JSON.stringify(m.d).includes('aud-shell-42')),
      `the shell did not open: ${JSON.stringify(s1.got).slice(0, 400)}`,
    );
    const cmd = await fetch(`${v.url}/terminal/run/container`, {
      method: 'POST',
      headers: { ...J, cookie: a.cookie, origin: v.url },
      body: JSON.stringify({ server: 'local', container: CONTAINER, command: 'sleep 60; echo aud-finished' }),
    });
    assert.equal(cmd.status, 200);
    const body = cmd.text();
    await sleep(1500);
    // the other session ends this one, by its id
    const t0 = Date.now();
    assert.deepEqual(await b.call('RevokeMySession', { id: mine.id }), { ok: true });
    for (let i = 0; i < 40 && !(s1.code() && s2.code()); i++) await sleep(50);
    // at once: well inside the five seconds after which a socket would have noticed by asking
    assert.deepEqual([s1.code(), s2.code()], [4401, 4401], 'a socket of the ended session stayed open');
    assert.ok(s1.closedAt() - t0 < 2000 && s2.closedAt() - t0 < 2000, `closed after ${s1.closedAt() - t0} ms`);
    const text = await body;
    assert.ok(Date.now() - t0 < 4000, `the command ended after ${Date.now() - t0} ms`);
    assert.doesNotMatch(text, /aud-finished/);
    assert.match(text, /"error"/);
    // the ended session is no session; the other is untouched
    await assert.rejects(a.call('GetVersion'), /401/);
    await assert.rejects(socket(a.cookie), /401/);
    assert.equal(other.code(), 0, "the person's other session lost its socket");
    assert.deepEqual(
      (await b.call<SessionInfo[]>('ListMySessions')).map((s) => s.current),
      [true],
    );
    // the shell's process in the container is gone with its stream
    await sleep(1000);
    assert.doesNotMatch(docker('top', CONTAINER), /sleep 60/);
    other.ws.close();
  },
);

test('your own sessions: listed with how you signed in and from where; sign out everywhere else, or everywhere', async () => {
  const p = await person('aud-own');
  const a = await signIn(p.username, p.password, 'Mozilla/5.0 (Macintosh) aud-laptop');
  const b = await signIn(p.username, p.password, 'Mozilla/5.0 (iPhone) aud-phone');
  const c = await signIn(p.username, p.password, 'aud-third');
  const list = await a.call<SessionInfo[]>('ListMySessions');
  assert.equal(list.length, 3);
  assert.deepEqual(
    list.filter((s) => s.current).map((s) => s.user_agent),
    ['Mozilla/5.0 (Macintosh) aud-laptop'],
  );
  for (const s of list) {
    assert.deepEqual({ method: s.method, ip: s.ip, user: s.user_id }, { method: 'password', ip: '127.0.0.1', user: p.id });
    assert.ok(s.expires_at - s.created_at === 7 * 24 * 3_600_000 && s.idle_expires_at - s.last_seen_at === 12 * 3_600_000);
    // an id, never a token: nothing here signs anyone in
    assert.ok(!Object.values(s).some((x) => typeof x === 'string' && x.split('.').length === 3 && x.length > 80));
  }
  assert.deepEqual(await a.call('RevokeMyOtherSessions'), { ok: true, revoked: 2 });
  await assert.rejects(b.call('ListMySessions'), /401/);
  await assert.rejects(c.call('ListMySessions'), /401/);
  assert.equal((await a.call<SessionInfo[]>('ListMySessions')).length, 1);
  const again = await signIn(p.username, p.password);
  assert.deepEqual(await again.call('SignOutEverywhere'), { ok: true, revoked: 2 });
  await assert.rejects(a.call('GetVersion'), /401/);
  await assert.rejects(again.call('GetVersion'), /401/);
  // each is recorded in Activity and an audit event that names the sessions
  const e = await auditOf({ actions: ['session.revoked'], target: p.username });
  assert.deepEqual(
    e.map((x) => [x.details.count, x.details.reason, x.actor_name]),
    [
      [2, 'revoked', p.username],
      [2, 'revoked', p.username],
    ],
  );
  assert.ok((await v.read<any[]>('ListActivity', { operation: 'SignOutEverywhere' })).length >= 1);
  // a limited API key reads and ends nothing of its person's sessions
  const admin = await v.write<{ key: string; secret: string }>('CreateApiKey', { name: 'aud-sess-read', access: 'View' });
  const viaKey = (name: string) =>
    fetch(`${v.url}/api/v1/${name}`, {
      method: 'POST',
      headers: { ...J, 'x-api-key': admin.key, 'x-api-secret': admin.secret },
      body: '{}',
    }).then((r) => r.status);
  assert.deepEqual(
    [await viaKey('ListMySessions'), await viaKey('SignOutEverywhere'), await viaKey('RevokeMyOtherSessions')],
    [403, 403, 403],
  );
});

test("another person's sessions: an admin's to see and end; an admin does not end an admin's or a super admin's; nobody else sees any", async () => {
  const user = await person('aud-u1');
  const peer = await person('aud-u2');
  const adminA = await person('aud-admin-a', { admin: true });
  const adminB = await person('aud-admin-b', { admin: true });
  const u = await signIn(user.username, user.password);
  const u2 = await signIn(user.username, user.password);
  const pr = await signIn(peer.username, peer.password);
  const a = await signIn(adminA.username, adminA.password);
  const b = await signIn(adminB.username, adminB.password);
  const [uSession] = await u.call<SessionInfo[]>('ListMySessions').then((l) => l.filter((s) => s.current));

  // a person without admin: not another's list, not another's sessions, not by guessing the call that takes an id
  await assert.rejects(pr.call('ListUserSessions', { user: user.username }), /403/);
  await assert.rejects(pr.call('RevokeUserSessions', { user: user.username }), /403/);
  await assert.rejects(pr.call('RevokeUserSessions', { user: user.id, id: uSession.id }), /403/);
  await assert.rejects(
    pr.call('RevokeMySession', { id: uSession.id }),
    (e: any) => e.status === 404,
    "another person's session id ended as one's own",
  );
  assert.equal((await u.call<SessionInfo[]>('ListMySessions')).length, 2, "someone without admin ended another person's session");
  assert.ok((await pr.call<SessionInfo[]>('ListMySessions')).every((s) => s.user_id === peer.id));

  // an admin sees and ends a user's: one by id, then the rest
  const seen = await a.call<SessionInfo[]>('ListUserSessions', { user: user.username });
  assert.equal(seen.length, 2);
  assert.ok(seen.every((s) => !s.current && s.user_id === user.id));
  assert.deepEqual(await a.call('RevokeUserSessions', { user: user.id, id: uSession.id }), { ok: true, revoked: 1 });
  await assert.rejects(u.call('GetVersion'), /401/);
  assert.equal((await u2.call<any>('GetVersion')).version.length > 0, true);
  // an id that is someone else's is not ended through this person
  const [peerSession] = await pr.call<SessionInfo[]>('ListMySessions');
  await assert.rejects(a.call('RevokeUserSessions', { user: user.id, id: peerSession.id }), (e: any) => e.status === 404);
  assert.deepEqual(await a.call('RevokeUserSessions', { user: user.username }), { ok: true, revoked: 1 });
  await assert.rejects(u2.call('GetVersion'), /401/);
  const said = (await auditOf({ actions: ['session.revoked'], target: user.username })).map((x) => [
    x.actor_name,
    x.details.reason,
    x.details.count,
  ]);
  assert.deepEqual(said, [
    [adminA.username, 'revoked_by_admin', 1],
    [adminA.username, 'revoked_by_admin', 1],
  ]);

  // an admin and another admin, and the super admin: seen, never ended
  assert.ok((await a.call<SessionInfo[]>('ListUserSessions', { user: 'admin' })).length >= 1);
  await assert.rejects(
    a.call('RevokeUserSessions', { user: 'admin' }),
    (e: any) => e.status === 403 && e.code === 'err.sessions.onlyASuperAdminEndsASuperAdmins',
  );
  const superSessions = await v.read<SessionInfo[]>('ListMySessions');
  await assert.rejects(a.call('RevokeUserSessions', { user: 'admin', id: superSessions[0].id }), /403/);
  await assert.rejects(
    a.call('RevokeUserSessions', { user: adminB.username }),
    (e: any) => e.status === 403 && e.code === 'err.sessions.onlyASuperAdminEndsAnAdmins',
  );
  assert.equal((await v.read<any>('GetVersion')).version.length > 0, true, 'an admin signed the super admin out');
  assert.equal((await b.call<SessionInfo[]>('ListMySessions')).length, 1, 'an admin signed another admin out');
  // the super admin ends an admin's; an admin ends their own through the admin call too
  assert.deepEqual(await v.write('RevokeUserSessions', { user: adminB.username }), { ok: true, revoked: 1 });
  await assert.rejects(b.call('GetVersion'), /401/);
  assert.deepEqual(await a.call('RevokeUserSessions', { user: adminA.username }), { ok: true, revoked: 1 });
  await assert.rejects(a.call('GetVersion'), /401/);
});

test('what ends sessions by itself: a password an admin sets, a disabled account, a deleted one; a password change keeps the browser that made it', async () => {
  const p = await person('aud-ends');
  const a = await signIn(p.username, p.password);
  const b = await signIn(p.username, p.password);
  // their own password change: the other session ends, this browser gets a new session (its old cookie is over)
  const r = await fetch(`${v.url}/auth/password`, {
    method: 'POST',
    headers: { ...J, cookie: a.cookie },
    body: JSON.stringify({ current: p.password, password: 'aud-ends-password-2' }),
  });
  assert.equal(r.status, 200);
  const fresh = (r.headers.get('set-cookie') ?? '').split(';')[0];
  assert.ok(fresh && fresh !== a.cookie);
  await assert.rejects(b.call('GetVersion'), /401/);
  await assert.rejects(a.call('GetVersion'), /401/);
  const me = async (cookie: string) =>
    fetch(`${v.url}/api/v1/ListMySessions`, { method: 'POST', headers: { ...J, cookie }, body: '{}' }).then(async (x) => ({
      status: x.status,
      body: (await x.json()) as SessionInfo[],
    }));
  const now = await me(fresh);
  assert.deepEqual([now.status, now.body.length, now.body[0].method], [200, 1, 'password']);
  // an admin sets a password: every session of theirs ends
  await v.write('SetUserPassword', { user: p.id, password: 'aud-ends-password-3' });
  assert.equal((await me(fresh)).status, 401);
  const c = await signIn(p.username, 'aud-ends-password-3');
  await v.write('UpdateUserCreateRights', { user: p.id, enabled: false });
  await assert.rejects(c.call('GetVersion'), /401/);
  // enabled again: the session from before the disable stays over
  await v.write('UpdateUserCreateRights', { user: p.id, enabled: true });
  await assert.rejects(c.call('GetVersion'), /401/);
  assert.deepEqual(await v.read('ListUserSessions', { user: p.id }), []);
  const d = await signIn(p.username, 'aud-ends-password-3');
  await v.write('DeleteUser', { user: p.id });
  await assert.rejects(d.call('GetVersion'), /401/);
  const reasons = (await auditOf({ actions: ['session.revoked'] })).filter((x) => x.target_id === p.id).map((x) => x.details.reason);
  assert.deepEqual(reasons, ['credentials_changed', 'credentials_changed', 'disabled', 'deleted']);
});
