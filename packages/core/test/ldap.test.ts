/**
 * Directory sign-in end to end (ldap.ts, modules/ldap.ts, auth-routes.ts /login) against the in-process stand-in
 * (fake-ldap.ts): no network, no image. A real Core; the directory listens on loopback in this process.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCore, type Vigil } from './helpers.ts';
import { BASE, fakeLdap, sampleDirectory } from './fake-ldap.ts';

const BIND_DN = `cn=vigil,ou=services,${BASE}`;
const BIND_PW = 'service-bind-pw-7731';
const people = `ou=people,${BASE}`;

let v: Vigil;
let dir: Awaited<ReturnType<typeof fakeLdap>>;
let scratch: string;
let ca = '';
let tlsKey = '';
let tlsCert = '';

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'ldp-tls-'));
  const f = (n: string) => join(scratch, n);
  // a CA of its own, and a server certificate it signed for localhost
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
      '/CN=ldp test CA',
    ],
    { stdio: 'ignore' },
  );
  execFileSync(
    'openssl',
    ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('srv.key'), '-out', f('srv.csr'), '-subj', '/CN=localhost'],
    { stdio: 'ignore' },
  );
  require_ext(f('ext.cnf'));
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
  tlsKey = readFileSync(f('srv.key'), 'utf8');
  tlsCert = readFileSync(f('srv.pem'), 'utf8');
  dir = await fakeLdap(sampleDirectory());
  v = await startCore({ env: { VIGIL_LDAP_CHECK_INTERVAL_S: '5' } });
});
function require_ext(path: string) {
  execFileSync(process.execPath, [
    '-e',
    `require('node:fs').writeFileSync(${JSON.stringify(path)}, 'subjectAltName=DNS:localhost,IP:127.0.0.1\\n')`,
  ]);
}
after(async () => {
  await v?.stop();
  await dir?.close();
  rmSync(scratch, { recursive: true, force: true });
});

const base = () => ({
  enabled: true,
  urls: [dir.url],
  insecure: true,
  bind_dn: BIND_DN,
  user_base: people,
  group_source: 'member_of',
  group_map: [],
  allowed_groups: [],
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
const me = async (cookie: string) => ((await (await fetch(`${v.url}/auth/me`, { headers: { cookie } })).json()) as any).user;
/** a local account made by the admin (sign-ups are closed), signed in */
async function localUser(username: string, password: string) {
  const u = await v.write('CreateLocalUser', { username, password });
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: true });
  const r = await login(username, password);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const call = async (name: string, params: object = {}) => {
    const x = await fetch(`${v.url}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: r.cookie },
      body: JSON.stringify(params),
    });
    if (!x.ok) throw new Error(`${name} ${x.status}`);
    return x.json();
  };
  return { cookie: r.cookie, read: call, write: call };
}
const userNamed = async (name: string) => (await v.read<any[]>('ListUsers')).find((u) => u.username === name);

test('settings: the bind password is sealed, never read back, and needed before it turns on', async () => {
  await assert.rejects(v.write('UpdateLdapSettings', { ...base() }), /needs the bind password/);
  await assert.rejects(v.write('UpdateLdapSettings', { ...base(), bind_password: BIND_PW, urls: ['http://x'] }), /ldaps:\/\/ or ldap:\/\//);
  await assert.rejects(v.write('UpdateLdapSettings', { ...base(), bind_password: BIND_PW, user_filter: '(uid=alice)' }), /\{username\}/);
  await assert.rejects(
    v.write('UpdateLdapSettings', { ...base(), bind_password: BIND_PW, user_filter: '(&(objectClass=person)(uid={username})' }),
    /user_filter: a filter in parentheses/,
  );
  await assert.rejects(v.write('UpdateLdapSettings', { ...base(), bind_password: BIND_PW, ca_cert: 'not a cert' }), /PEM/);
  const s = await v.write('UpdateLdapSettings', { ...base(), bind_password: BIND_PW });
  assert.equal(s.enabled, true);
  assert.equal(s.has_bind_password, true);
  assert.equal(s.check_seconds, 5);
  assert.ok(!JSON.stringify(s).includes(BIND_PW));
  assert.ok(!JSON.stringify(await v.read('GetLdapSettings')).includes(BIND_PW));
  // a change without the password keeps it
  await v.write('UpdateLdapSettings', { timeout_s: 5 });
  assert.equal((await v.read('GetLdapSettings')).has_bind_password, true);
  // an admin who may see secrets (no secrets password set here) can reveal it; the reveal is recorded
  assert.equal((await v.write('RevealLdapBindPassword')).bind_password, BIND_PW);
  assert.equal(((await (await fetch(`${v.url}/auth/info`)).json()) as any).ldap, true);
});

test('a non-admin can neither read nor test the settings', async () => {
  const other = await localUser('ldp-plain', 'ldp-plain-password-1');
  await assert.rejects(other.read('GetLdapSettings'), /403/);
  await assert.rejects(other.write('RevealLdapBindPassword'), /403/);
  await assert.rejects(other.write('TestLdapSettings', { username: 'alice' }), /403/);
});

test('Test: binds as the service account, finds the user without their password, says what Vigil would see', async () => {
  const groups = await v.write('CreateUserGroup', { name: 'ldp-operators' });
  await v.write('UpdateLdapSettings', { group_map: [{ directory: 'ops', group: groups.id }] });
  const binds = dir.log.binds.length;
  const out = await v.write('TestLdapSettings', { username: 'alice' });
  assert.equal(out.ok, true, JSON.stringify(out.steps));
  assert.equal(out.user.dn, `uid=alice,${people}`);
  assert.equal(out.user.display_name, 'Alice Archer');
  assert.equal(out.user.email, 'alice@example.org');
  assert.deepEqual(out.user.groups.map((g: any) => g.name).sort(), ['ops', 'staff']);
  assert.deepEqual(out.user.vigil_groups, { in: ['ldp-operators'], out: [] });
  const newBinds = dir.log.binds.slice(binds);
  assert.ok(newBinds.length >= 1 && newBinds.every((b) => b.dn === BIND_DN), 'only the service account binds');
  // not found, said plainly
  const none = await v.write('TestLdapSettings', { username: 'nobody' });
  assert.equal(none.ok, false);
  assert.match(none.steps.at(-1).line, /No entry under/);
  // a draft with a wrong bind password is tested, not saved
  const draft = await v.write('TestLdapSettings', { username: 'alice', settings: { bind_password: 'wrong' } });
  assert.equal(draft.ok, false);
  assert.match(draft.steps.at(-1).line, /refused Vigil's bind DN/);
  assert.equal((await v.write('TestLdapSettings', {})).ok, true);
  await v.write('UpdateLdapSettings', { group_map: [] });
  await v.write('DeleteUserGroup', { user_group: groups.id });
});

test('sign-in: success makes the Vigil user, marked as from the directory, with its name and email', async () => {
  const r = await login('alice', 'alice-pw');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.cookie);
  assert.equal((await me(r.cookie)).username, 'alice');
  const u = await userNamed('alice');
  assert.ok(u.logins.includes('Ldap'));
  assert.equal(u.has_password, false);
  assert.equal(u.display_name, 'Alice Archer');
  assert.equal(u.email, 'alice@example.org');
  assert.equal(u.enabled, true);
  // the session says how they signed in, and so does the audit log (sessions are rows: users.ts)
  const sessions = await v.read<any[]>('ListUserSessions', { user: 'alice' });
  assert.deepEqual(
    sessions.map((s) => [s.method, s.second_factor]),
    [['ldap', '']],
  );
  const said = (
    await v.read<{ events: any[] }>('ListAuditEvents', { target: 'alice', actions: ['auth.sign_in.succeeded', 'user.created'], limit: 20 })
  ).events.reverse();
  assert.deepEqual(
    said.map((e) => [e.action, e.details.method, e.details.operation ?? '']),
    [
      ['user.created', 'ldap', 'CreateUserFromDirectory'],
      ['auth.sign_in.succeeded', 'ldap', ''],
    ],
  );
  // signing in with the email finds the same account
  assert.equal((await login('alice@example.org', 'alice-pw')).body.user?.username, 'alice');
  // their password is the directory's
  await assert.rejects(v.write('SetUserPassword', { user: u.id, password: 'a-new-password-123' }), /signs in with the directory/);
  const pw = await fetch(`${v.url}/auth/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: r.cookie, origin: v.url },
    body: JSON.stringify({ password: 'a-new-password-123' }),
  });
  assert.equal(pw.status, 400);
});

test('sign-in: a wrong password and an unknown user say the same', async () => {
  const wrong = await login('alice', 'not-it');
  assert.equal(wrong.status, 401);
  const unknown = await login('nobody-here', 'whatever');
  assert.equal(unknown.status, 401);
  assert.equal(wrong.body.error, unknown.body.error);
});

test('sign-in: an empty password is refused before anything reaches the directory', async () => {
  const binds = dir.log.binds.length;
  const searches = dir.log.searches.length;
  const r = await login('bob', '');
  assert.equal(r.status, 401);
  assert.equal(dir.log.binds.length, binds, 'no bind at all');
  assert.equal(dir.log.searches.length, searches);
  assert.ok(!dir.log.binds.some((b) => !b.password_given), 'no bind ever went without a password');
});

test('sign-in: a filter in the username is escaped (RFC 4515), never a wildcard', async () => {
  const r = await login('*)(uid=*', 'alice-pw');
  assert.equal(r.status, 401);
  const last = dir.log.searches.at(-1)!;
  assert.match(last.filter, /uid=\\2a\\29\\28uid=\\2a/);
  const r2 = await login('*', 'alice-pw');
  assert.equal(r2.status, 401);
  assert.match(dir.log.searches.at(-1)!.filter, /uid=\\2a\)/);
});

test('a Vigil account of its own keeps its name: the directory cannot sign in as it', async () => {
  const local = await localUser('dave', 'dave-local-password-1');
  assert.ok(local.cookie);
  // the local password still works: a local account always signs in here
  // dave's directory password is not dave's Vigil password
  assert.equal((await login('dave', 'dave-pw')).status, 401);
});

test('groups: mapped groups are set at each sign-in, unmapped ones left alone', async () => {
  const ops = await v.write('CreateUserGroup', { name: 'ldp-ops' });
  const staff = await v.write('CreateUserGroup', { name: 'ldp-staff' });
  const mine = await v.write('CreateUserGroup', { name: 'ldp-unmapped' });
  await v.write('UpdateLdapSettings', {
    group_map: [
      { directory: 'ops', group: ops.id },
      { directory: `cn=staff,ou=groups,${BASE}`, group: staff.id },
    ],
  });
  const alice = await userNamed('alice');
  await v.write('AddUserToUserGroup', { user_group: mine.id, user: alice.id });
  assert.equal((await login('alice', 'alice-pw')).status, 200);
  const groupsOf = async () => (await userNamed('alice')).groups.map((g: any) => g.name).sort();
  assert.deepEqual(await groupsOf(), ['ldp-ops', 'ldp-staff', 'ldp-unmapped']);
  // the directory takes alice out of ops
  const e = dir.state.entries.find((x) => x.dn === `uid=alice,${people}`)!;
  e.attrs.memberOf = [`cn=staff,ou=groups,${BASE}`];
  assert.equal((await login('alice', 'alice-pw')).status, 200);
  assert.deepEqual(await groupsOf(), ['ldp-staff', 'ldp-unmapped']);
  e.attrs.memberOf = [`cn=ops,ou=groups,${BASE}`, `cn=staff,ou=groups,${BASE}`];
  // a group search instead of memberOf (posixGroup memberUid, groupOfNames member)
  await v.write('UpdateLdapSettings', {
    group_source: 'search',
    group_base: `ou=groups,${BASE}`,
    group_map: [{ directory: 'devs', group: ops.id }],
  });
  assert.equal((await login('bob', 'bob-pw')).status, 200);
  assert.deepEqual(
    (await userNamed('bob')).groups.map((g: any) => g.name),
    ['ldp-ops'],
  );
  await v.write('UpdateLdapSettings', { group_source: 'member_of', group_map: [] });
});

test('only these directory groups may sign in', async () => {
  await v.write('UpdateLdapSettings', { allowed_groups: ['ops'] });
  const bob = await login('bob', 'bob-pw');
  assert.equal(bob.status, 403);
  assert.match(bob.body.error, /not in a group that may sign in/);
  assert.equal((await login('alice', 'alice-pw')).status, 200);
  await v.write('UpdateLdapSettings', { allowed_groups: [] });
});

test('a disabled directory account is refused; one disabled later loses its sessions within the check interval', async () => {
  const carol = await login('carol', 'carol-pw');
  assert.equal(carol.status, 403);
  assert.match(carol.body.error, /disabled in the directory/);
  const bob = await login('bob', 'bob-pw');
  assert.equal(bob.status, 200);
  assert.equal((await me(bob.cookie)).username, 'bob');
  const e = dir.state.entries.find((x) => x.dn === `uid=bob,${people}`)!;
  e.attrs.userAccountControl = ['514'];
  const t0 = Date.now();
  while ((await me(bob.cookie)) && Date.now() - t0 < 15_000) await new Promise((r) => setTimeout(r, 500));
  assert.equal(await me(bob.cookie), null, 'the session ended');
  assert.ok(Date.now() - t0 < 12_000);
  const u = await userNamed('bob');
  assert.match(u.directory_refused_why, /disabled/);
  // the directory lets bob in again: the next sign-in works and clears the mark
  delete e.attrs.userAccountControl;
  assert.equal((await login('bob', 'bob-pw')).status, 200);
  assert.equal((await userNamed('bob')).directory_refused, undefined);
});

test('two-step sign-in still applies to a directory user', async () => {
  const r = await login('alice', 'alice-pw');
  const post = (path: string, body: object) =>
    fetch(`${v.url}/auth/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: r.cookie, origin: v.url },
      body: JSON.stringify(body),
    }).then(async (x) => ({ status: x.status, body: (await x.json()) as any }));
  // a directory user confirms with their directory password, never the session alone
  assert.equal((await post('totp/enroll', {})).status, 403);
  const enroll = await post('totp/enroll', { password: 'alice-pw' });
  assert.equal(enroll.status, 200, JSON.stringify(enroll.body));
  const now = Math.floor(Date.now() / 30_000);
  assert.equal((await post('totp/confirm', { code: totp(enroll.body.secret, now) })).status, 200);
  const step1 = await login('alice', 'alice-pw');
  assert.deepEqual(step1.body.second_factor, ['totp']);
  assert.ok(!step1.cookie.startsWith('vigil_session'));
  const done = await fetch(`${v.url}/auth/mfa/totp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: v.url },
    body: JSON.stringify({ ticket: step1.body.ticket, code: totp(enroll.body.secret, now + 1) }),
  });
  assert.equal(done.status, 200);
});

test('rate limits apply as for local sign-in', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('ldp-limit', `wrong-${i}`)).status, 401);
  assert.equal((await login('ldp-limit', 'wrong-again')).status, 429);
});

test('TLS: ldaps with the CA given works; without it the certificate is refused; StartTLS on ldap://', async () => {
  const ldaps = await fakeLdap({ ...sampleDirectory(), tls: { key: tlsKey, cert: tlsCert }, mode: 'ldaps' });
  const st = await fakeLdap({ ...sampleDirectory(), tls: { key: tlsKey, cert: tlsCert }, mode: 'starttls' });
  try {
    await v.write('UpdateLdapSettings', { urls: [ldaps.hostUrl], insecure: false, ca_cert: '', bind_password: BIND_PW });
    const refused = await v.write('TestLdapSettings', { username: 'alice' });
    assert.equal(refused.ok, false);
    assert.match(JSON.stringify(refused.steps), /not trusted/);
    assert.equal((await login('alice', 'alice-pw')).status, 503);
    await v.write('UpdateLdapSettings', { ca_cert: ca, bind_password: BIND_PW });
    assert.equal((await v.write('TestLdapSettings', { username: 'alice' })).ok, true);
    assert.equal((await login('alice', 'alice-pw')).status, 200);
    // StartTLS: ldap:// with insecure off upgrades before the bind
    await v.write('UpdateLdapSettings', { urls: [st.hostUrl], bind_password: BIND_PW });
    assert.equal((await v.write('TestLdapSettings', { username: 'alice' })).ok, true);
    assert.ok(st.log.starttls > 0);
    assert.ok(st.log.binds.length > 0 && st.log.binds.every((b) => b.tls), 'every bind went over TLS');
  } finally {
    await v.write('UpdateLdapSettings', { urls: [dir.url], insecure: true, ca_cert: '', bind_password: BIND_PW });
    await ldaps.close();
    await st.close();
  }
});

test('a directory that cannot be reached: the local admin still signs in; directory users are told why', async () => {
  const gone = await fakeLdap(sampleDirectory());
  const deadUrl = gone.url;
  await gone.close();
  await v.write('UpdateLdapSettings', { urls: [deadUrl], bind_password: BIND_PW });
  try {
    const admin = await login('admin', 'test-admin-pw');
    assert.equal(admin.status, 200);
    const bob = await login('bob', 'bob-pw');
    assert.equal(bob.status, 503);
    assert.match(bob.body.error, /cannot be reached/);
    // a second address is tried when the first does not answer
    await v.write('UpdateLdapSettings', { urls: [deadUrl, dir.url], bind_password: BIND_PW });
    assert.equal((await login('bob', 'bob-pw')).status, 200);
  } finally {
    await v.write('UpdateLdapSettings', { urls: [dir.url] });
  }
});

test('the bind password is in no read, no run and no log, and not as typed in the database', async () => {
  const updates = await v.read<any>('ListActivity', {});
  assert.ok(!JSON.stringify(updates).includes(BIND_PW));
  for (const name of ['GetLdapSettings', 'ListUsers', 'ListUserGroups'])
    assert.ok(!JSON.stringify(await v.read(name)).includes(BIND_PW), name);
  assert.ok(!v.output().includes(BIND_PW), 'Core printed it');
  for (const f of readdirSync(v.dataDir).filter((x) => /\.(db|sqlite)(-wal)?$|^vigil/.test(x))) {
    try {
      assert.ok(!readFileSync(join(v.dataDir, f)).includes(BIND_PW), f);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EISDIR') throw e;
    }
  }
  // the reveal and the test are recorded by name only
  assert.match(JSON.stringify(updates), /RevealLdapBindPassword/);
});

function totp(secretB32: string, step: number) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretB32.replace(/=+$/, '').toUpperCase()) bits += A.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
