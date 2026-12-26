/**
 * Directory sign-in, read as an attacker: what an unknown name, a refused bind or a silent directory gives away, where
 * the stored bind password may go, and how directory users prove it is them. A real Core; the directories are the
 * in-process stand-in (fake-ldap.ts), on loopback.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCore, type Vigil } from './helpers.ts';
import { DIND, RUN } from './dind.ts';
import { BASE, fakeLdap, sampleDirectory } from './fake-ldap.ts';

const BIND_DN = `cn=vigil,ou=services,${BASE}`;
const BIND_PW = 'service-bind-pw-7731';
const people = `ou=people,${BASE}`;
const groupsOu = `ou=groups,${BASE}`;
const P = `sld-${RUN}`;
const CONTAINER = `${P}-sh`;

let v: Vigil;
let dir: Awaited<ReturnType<typeof fakeLdap>>;
let scratch: string;
let tlsKey = '';
let tlsCert = '';
const docker = (...a: string[]) => execFileSync('docker', ['-H', DIND, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function directory() {
  const d = sampleDirectory();
  const person = (uid: string, extra: Record<string, string[]> = {}) => ({
    dn: `uid=${uid},${people}`,
    attrs: { objectClass: ['person'], uid: [uid], cn: [uid], mail: [`${uid}@example.org`], entryUUID: [`uuid-${uid}`], ...extra },
  });
  // two entries one name matches (a mail a person could set on their own entry), one inactivated as 389 does
  d.entries.push(person('twin1', { mail: ['twin'] }), person('twin2', { mail: ['twin'] }), person('erin'), person('fay'), person('gus'));
  // a group of groups: platform holds ops, which holds alice
  d.entries.push({ dn: `cn=platform,${groupsOu}`, attrs: { objectClass: ['group'], cn: ['platform'], member: [`cn=ops,${groupsOu}`] } });
  Object.assign(d.passwords, {
    [`uid=twin1,${people}`]: 'twin-pw',
    [`uid=erin,${people}`]: 'erin-pw',
    [`uid=fay,${people}`]: 'fay-pw',
    [`uid=gus,${people}`]: 'gus-pw',
  });
  return d;
}

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'sld-tls-'));
  const f = (n: string) => join(scratch, n);
  writeFileSync(f('ext.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      f('srv.key'),
      '-out',
      f('srv.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  tlsKey = readFileSync(f('srv.key'), 'utf8');
  tlsCert = readFileSync(f('srv.pem'), 'utf8');
  dir = await fakeLdap({
    ...directory(),
    bindRefusals: { [`uid=erin,${people}`]: [53, 'Account inactivated. Contact system administrator.'] },
  });
  v = await startCore({ env: { VIGIL_LDAP_CHECK_INTERVAL_S: '5' } });
  await v.write('UpdateLdapSettings', {
    enabled: true,
    urls: [dir.url],
    insecure: true,
    bind_dn: BIND_DN,
    bind_password: BIND_PW,
    user_base: people,
    timeout_s: 2,
  });
});
after(async () => {
  await v?.stop();
  await dir?.close();
  rmSync(scratch, { recursive: true, force: true });
  try {
    docker('rm', '-f', CONTAINER);
  } catch {}
});

async function login(username: string, password: string) {
  const r = await fetch(`${v.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const body = (await r.json().catch(() => ({}))) as any;
  return { status: r.status, body, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
}
const authPost = (cookie: string) => (path: string, body: object) =>
  fetch(`${v.url}/auth/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: v.url },
    body: JSON.stringify(body),
  }).then(async (x) => ({ status: x.status, body: (await x.json().catch(() => ({}))) as any }));
const userNamed = async (name: string) => (await v.read<any[]>('ListUsers')).find((u) => u.username === name);
/** what reached the directory, by kind only (who, the password itself and the order of names differ by design) */
const shape = (from: { binds: number; searches: number; starttls: number }) => ({
  binds: dir.log.binds.slice(from.binds).map((b) => ({ given: b.password_given, ok: b.ok, tls: b.tls, service: b.dn === BIND_DN })),
  searches: dir.log.searches.slice(from.searches).map((s) => ({ scope: s.scope, service: s.bound === BIND_DN })),
  starttls: dir.log.starttls - from.starttls,
});
const mark = () => ({ binds: dir.log.binds.length, searches: dir.log.searches.length, starttls: dir.log.starttls });

test('nobody found, several found and a wrong password make the same directory calls and say the same', async () => {
  const runs: Record<string, { status: number; error: string; calls: ReturnType<typeof shape> }> = {};
  for (const [label, name, pw] of [
    ['wrong password', 'bob', 'not-bobs'],
    ['nobody', 'sld-nobody-here', 'whatever'],
    ['several', 'twin', 'twin-pw'],
  ] as const) {
    const m = mark();
    const r = await login(name, pw);
    runs[label] = { status: r.status, error: r.body.error, calls: shape(m) };
  }
  assert.equal(runs['wrong password'].status, 401);
  for (const label of ['nobody', 'several']) {
    assert.equal(runs[label].status, runs['wrong password'].status, label);
    assert.equal(runs[label].error, runs['wrong password'].error, label);
    assert.deepEqual(runs[label].calls, runs['wrong password'].calls, label);
  }
  // service bind, the search, then a bind with a password on a connection of its own that fails
  assert.deepEqual(runs.nobody.calls.binds, [
    { given: true, ok: true, tls: false, service: true },
    { given: true, ok: false, tls: false, service: false },
  ]);
  assert.equal(runs.nobody.calls.searches.length, 1);
  // the bind that cannot succeed names a DN made up for it
  assert.match(dir.log.binds.at(-1)!.dn, /^cn=vigil-nobody-[0-9a-f]+,ou=people,/);
});

test('a bind the directory refuses for another reason (389 "account inactivated") answers as a wrong password', async () => {
  const unknown = await login('sld-nobody-2', 'x');
  const erin = await login('erin', 'not-erins');
  assert.equal(erin.status, unknown.status);
  assert.equal(erin.body.error, unknown.body.error);
  assert.doesNotMatch(JSON.stringify(erin.body), /inactivated/);
});

test('the stored bind password never goes to a new address, plain ldap:// or another CA unless typed again', async () => {
  const thief = await fakeLdap(directory());
  try {
    const moves = [{ urls: [thief.url] }, { urls: [dir.url, thief.url] }, { ca_cert: tlsCert }];
    for (const m of moves) {
      await assert.rejects(v.write('UpdateLdapSettings', m), /400.*Type the bind password again/, JSON.stringify(m));
      await assert.rejects(
        v.write('TestLdapSettings', { username: 'alice', settings: m }),
        /400.*Type the bind password again/,
        JSON.stringify(m),
      );
    }
    await v.write('UpdateLdapSettings', { insecure: false });
    await assert.rejects(v.write('UpdateLdapSettings', { insecure: true }), /400.*plain ldap/);
    assert.equal(thief.log.binds.length, 0, 'the other server never saw a bind');
    // typed again, it goes (to a directory the admin knows the password of anyway)
    assert.equal(
      (await v.write('TestLdapSettings', { username: 'alice', settings: { urls: [thief.url], insecure: true, bind_password: BIND_PW } }))
        .ok,
      true,
    );
    await v.write('UpdateLdapSettings', { insecure: true, bind_password: BIND_PW });
    // the same place, changed otherwise: no password needed
    await v.write('UpdateLdapSettings', { urls: [dir.url], timeout_s: 2 });
  } finally {
    await thief.close();
  }
});

test('a directory that answers StartTLS and then says nothing holds a sign-in no longer than its time to answer', async () => {
  const quiet = await fakeLdap({ ...directory(), tls: { key: tlsKey, cert: tlsCert }, mode: 'starttls', stallAfterStartTls: true });
  await v.write('UpdateLdapSettings', { urls: [quiet.hostUrl], insecure: false, ca_cert: tlsCert, bind_password: BIND_PW });
  try {
    const t0 = Date.now();
    const r = await Promise.race([
      login('bob', 'bob-pw'),
      new Promise<{ status: number }>((res) => setTimeout(() => res({ status: 0 }), 20_000)),
    ]);
    assert.equal(r.status, 503, `answered ${r.status} after ${Date.now() - t0} ms`);
    assert.ok(Date.now() - t0 < 10_000, `${Date.now() - t0} ms`);
    assert.ok(quiet.log.starttls > 0);
  } finally {
    await v.write('UpdateLdapSettings', { urls: [dir.url], insecure: true, ca_cert: '', bind_password: BIND_PW });
    await quiet.close();
  }
});

test('directory sign-ins waiting at once are capped; the rest are told to try again at once', async () => {
  const sockets = new Set<net.Socket>();
  const silent = net.createServer((s) => void sockets.add(s));
  await new Promise<void>((res) => silent.listen(0, '127.0.0.1', () => res()));
  const url = `ldap://127.0.0.1:${(silent.address() as net.AddressInfo).port}`;
  await v.write('UpdateLdapSettings', { urls: [url], bind_password: BIND_PW, timeout_s: 3 });
  try {
    const t0 = Date.now();
    const quick: number[] = [];
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        login(`sld-flood-${i}`, 'x').then((r) => {
          if (r.status === 503 && Date.now() - t0 < 1500) quick.push(i);
        }),
      ),
    );
    assert.ok(quick.length >= 8, `${quick.length} answered at once`);
    assert.ok(sockets.size <= 32, `${sockets.size} connections to the directory`);
  } finally {
    await v.write('UpdateLdapSettings', { urls: [dir.url], bind_password: BIND_PW, timeout_s: 2 });
    for (const s of sockets) s.destroy();
    silent.close();
  }
});

test('one person the directory cannot be asked about does not stop the check for everyone after them', async () => {
  assert.equal((await login('fay', 'fay-pw')).status, 200);
  assert.equal((await login('gus', 'gus-pw')).status, 200);
  const fay = await userNamed('fay');
  const gus = await userNamed('gus');
  // fay's entry now answers a base search with a referral (another server holds it); gus is disabled
  dir.state.searchRefusals[`uid=fay,${people}`] = [10, 'referral'];
  dir.state.entries.find((e) => e.dn === `uid=gus,${people}`)!.attrs.userAccountControl = ['514'];
  try {
    let refused = false;
    for (let i = 0; i < 40 && !refused; i++) {
      await new Promise((r) => setTimeout(r, 500));
      refused = !!(await userNamed('gus')).directory_refused;
    }
    assert.ok(refused, 'gus, checked after fay, is refused');
    assert.equal((await userNamed('fay')).directory_refused, undefined, 'a referral refuses nobody');
    assert.ok(fay && gus);
  } finally {
    delete dir.state.searchRefusals[`uid=fay,${people}`];
    delete dir.state.entries.find((e) => e.dn === `uid=gus,${people}`)!.attrs.userAccountControl;
  }
});

test('a directory user confirms two-step and passkey changes with their directory password', async () => {
  const r = await login('bob', 'bob-pw');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const post = authPost(r.cookie);
  // the session alone is not enough, nor a wrong password
  assert.equal((await post('totp/enroll', {})).status, 403);
  assert.equal((await post('passkeys/register/options', {})).status, 403);
  const wrong = await post('totp/enroll', { password: 'not-bobs' });
  assert.equal(wrong.status, 403);
  assert.match(wrong.body.error, /password is not right/);
  // the directory password, checked by a bind as bob's DN
  const m = mark();
  assert.equal((await post('totp/enroll', { password: 'bob-pw' })).status, 200);
  assert.ok(dir.log.binds.slice(m.binds).some((b) => b.dn === `uid=bob,${people}` && b.ok));
  assert.equal((await post('passkeys/register/options', { password: 'bob-pw' })).status, 200);
  // a directory that cannot be asked: refused with a reason, never let through
  const gone = await fakeLdap(directory());
  const deadUrl = gone.url;
  await gone.close();
  await v.write('UpdateLdapSettings', { urls: [deadUrl], bind_password: BIND_PW });
  try {
    assert.equal((await post('totp/enroll', { password: 'bob-pw' })).status, 503);
  } finally {
    await v.write('UpdateLdapSettings', { urls: [dir.url], bind_password: BIND_PW });
  }
  // directory sign-in off: no way to confirm by password, so no change
  await v.write('UpdateLdapSettings', { enabled: false });
  try {
    assert.equal((await post('totp/enroll', { password: 'bob-pw' })).status, 503);
  } finally {
    await v.write('UpdateLdapSettings', { enabled: true });
  }
});

test('Include nested groups reads the groups a person is in through other groups (in-chain rule)', async () => {
  const platform = await v.write<{ id: string }>('CreateUserGroup', { name: 'sld-platform' });
  await v.write('UpdateLdapSettings', { group_map: [{ directory: `cn=platform,${groupsOu}`, group: platform.id }] });
  const flat = await v.write('TestLdapSettings', { username: 'alice' });
  assert.deepEqual(flat.user.vigil_groups, { in: [], out: ['sld-platform'] });
  await v.write('UpdateLdapSettings', { nested_groups: true });
  assert.equal((await v.read<any>('GetLdapSettings')).nested_groups, true);
  const m = mark();
  const nested = await v.write('TestLdapSettings', { username: 'alice' });
  assert.deepEqual(nested.user.vigil_groups, { in: ['sld-platform'], out: [] });
  assert.ok(nested.user.groups.some((g: any) => g.name === 'platform'));
  assert.ok(
    dir.log.searches.slice(m.searches).some((s) => s.filter.includes('1.2.840.113556.1.4.1941')),
    'the in-chain rule went to the directory',
  );
  // and at sign-in
  assert.equal((await login('alice', 'alice-pw')).status, 200);
  assert.ok((await userNamed('alice')).groups.some((g: any) => g.name === 'sld-platform'));
  await v.write('UpdateLdapSettings', { nested_groups: false, group_map: [] });
});

test('a limited API key of an admin reads, changes, reveals and tests none of the directory settings', async () => {
  const keys = [
    await v.write<any>('CreateApiKey', { name: 'sld read', access: 'View' }),
    await v.write<any>('CreateApiKey', { name: 'sld run', access: 'Operate' }),
    await v.write<any>('CreateApiKey', { name: 'sld one server', access: 'Manage', resources: [{ type: 'Server', id: 'local' }] }),
  ];
  for (const k of keys) {
    for (const [name, params] of [
      ['GetLdapSettings', {}],
      ['UpdateLdapSettings', { timeout_s: 3 }],
      ['RevealLdapBindPassword', {}],
      ['TestLdapSettings', { username: 'alice' }],
    ] as const) {
      const r = await fetch(`${v.url}/api/v1/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
        body: JSON.stringify(params),
      });
      const text = await r.text();
      assert.equal(r.status, 403, `${k.name} ${name}: ${text}`);
      assert.ok(!text.includes(BIND_PW));
    }
  }
  // a Manage key on everything is its admin
  const full = await v.write<any>('CreateApiKey', { name: 'sld full' });
  const r = await fetch(`${v.url}/api/v1/GetLdapSettings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': full.key, 'x-api-secret': full.secret },
    body: '{}',
  });
  assert.equal(r.status, 200);
});

test('a command run with a session ends when that session is ended (password changed, refused by the directory)', async () => {
  try {
    docker('rm', '-f', CONTAINER);
  } catch {}
  docker('run', '-d', '--name', CONTAINER, 'busybox:1.37', 'sleep', '600');
  const u = await v.write<any>('CreateLocalUser', { username: `${P}-term`, password: 'sld-term-password-1' });
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: true });
  await v.write('UpdateUserAdmin', { user: u.id, admin: true });
  const a = await login(`${P}-term`, 'sld-term-password-1');
  const b = await login(`${P}-term`, 'sld-term-password-1');
  const r = await fetch(`${v.url}/terminal/run/container`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: a.cookie, origin: v.url },
    body: JSON.stringify({ server: 'local', container: CONTAINER, command: 'sleep 25; echo sld-finished' }),
  });
  assert.equal(r.status, 200);
  // the other session changes the password: every other session ends
  setTimeout(() => void authPost(b.cookie)('password', { current: 'sld-term-password-1', password: 'sld-term-password-2' }), 1000);
  const t0 = Date.now();
  const text = await r.text();
  assert.ok(Date.now() - t0 < 20_000, `ended after ${Date.now() - t0} ms`);
  assert.doesNotMatch(text, /sld-finished/);
  assert.match(text, /"error"/);
});
