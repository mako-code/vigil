/**
 * What is left behind when people, groups, secrets, environments and sinks go or change, against a running Core and the
 * stand-in directory (no network, no image): a deleted person's links and requests, a secret made again under an old
 * name, a rotation of a deleted environment, a sink that is off, a directory account with another Vigil name, a
 * provider's change that is refused, and an import of awkward text.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fakeLdap, sampleDirectory, BASE } from './fake-ldap.ts';
import { entra } from './scim-fixtures.ts';
import { SoftAuthenticator } from './soft-authenticator.ts';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
let dir: Awaited<ReturnType<typeof fakeLdap>>;
before(async () => {
  dir = await fakeLdap(sampleDirectory());
  v = await startCore({
    approveSignUps: true,
    env: {
      VIGIL_LOCAL_AGENT: 'false',
      VIGIL_PUBLIC_URL: 'http://localhost',
      VIGIL_LDAP_CHECK_INTERVAL_S: '5',
      VIGIL_AUDIT_FORWARD_ALERT_S: '1',
    },
  });
});
after(async () => {
  await v?.stop();
  await dir?.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => Promise<boolean>, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await ok()) return;
  assert.fail(`${what}: not within ${ms} ms`);
}
async function post(path: string, body: object, cookie = '') {
  const r = await fetch(`${v.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  const session = r.headers.getSetCookie().find((c) => c.startsWith('vigil_session='));
  return { status: r.status, body: (await r.json().catch(() => null)) as any, cookie: (session ?? '').split(';')[0]! };
}
const login = (username: string, password: string) => post('/auth/login', { username, password });
const whoIs = async (cookie: string) =>
  ((await (await fetch(`${v.url}/auth/me`, { headers: { cookie } })).json()) as any).user?.username ?? null;
const events = async (o: object) => (await v.read<{ events: any[] }>('ListAuditEvents', { limit: 100, ...o })).events;
const ciphertext = Buffer.alloc(40, 7).toString('base64url');
const openShare = async (id: string) => (await fetch(`${v.url}/share/${id}`, { headers: { accept: 'application/json' } })).status;

test('a deleted person leaves nothing waiting: their share links, requests and invitations go with the account, never deactivated first', async () => {
  await v.write('CreateSecretEnvironment', { name: 'Upkeep prod', slug: 'upkeep-prod', protected: true });
  const frank = await v.as('frank', 'frank-password-1');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: 'frank' }, pattern: 'upkeep-prod:/**', level: 'Manage' });
  const link = await frank.write<{ id: string }>('CreateSecretShare', { ciphertext, note: 'from frank' });
  const change = await frank.write<any>('SetSecrets', { env: 'upkeep-prod', changes: [{ name: 'PLANTED', value: 'by-frank' }] });
  assert.equal(change.status, 'pending');
  await v.write('DeleteUser', { user: 'frank' });
  assert.equal(await openShare(link.id), 404);
  assert.deepEqual(await v.read('ListApprovalRequests', { status: 'pending' }), []);
  assert.deepEqual(await v.read('ListSecretChanges', { status: 'pending' }), []);
  const said = (await events({ q: 'share link' }))[0];
  assert.match(said.details.summary, /the account was deleted/);
  assert.equal(said.details.operation, 'DeleteUser');
});

test('a request and a link left by someone an older Vigil deleted are withdrawn: nobody can approve them any more', async () => {
  const gail = await v.as('gail', 'gail-password-1');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: 'gail' }, pattern: 'upkeep-prod:/**', level: 'Manage' });
  const link = await gail.write<{ id: string }>('CreateSecretShare', { ciphertext, note: 'from gail' });
  await gail.write('SetSecrets', { env: 'upkeep-prod', changes: [{ name: 'LEFT', value: 'by-gail' }] });
  const [r] = await v.read<any[]>('ListApprovalRequests', { status: 'pending' });
  assert.equal(r.requested_by_name, 'gail');
  // as 1.1.3 deleted an account: its row alone
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare("DELETE FROM users WHERE username = 'gail'").run();
  db.close();
  await until('the request is withdrawn', async () => (await v.read<any[]>('ListApprovalRequests', { status: 'pending' })).length === 0);
  await assert.rejects(v.write('ApproveRequest', { id: r.id }));
  assert.deepEqual(await v.read('ListSecretChanges', { status: 'pending' }), []);
  assert.equal(await openShare(link.id), 404);
});

test('a secret made again under a deleted name has none of the old settings; one put back has them, its schedule counted from now', async () => {
  const at = { name: 'AGAIN' };
  await v.write('SetSecrets', { changes: [{ ...at, value: 'first', description: 'old words' }] });
  await v.write('UpdateSecretSettings', {
    ...at,
    generator: { kind: 'hex', length: 40 },
    rotation: { schedule: 'every 30 days', envs: [], then: 'redeploy' },
  });
  const before = Date.now();
  await sleep(5);
  await v.write('DeleteSecret', at);
  await v.write('CreateSecret', { ...at, value: 'typed by hand', description: 'new words' });
  const made = await v.read<any>('GetSecret', at);
  assert.deepEqual([made.rotation, made.generator, made.description, made.next_rotation], [{}, {}, 'new words', null]);
  // the same, deleted and restored: nobody typed anything new, so it is the secret it was
  await v.write('SetSecrets', { changes: [{ name: 'BACK', value: 'kept' }] });
  await v.write('UpdateSecretSettings', { name: 'BACK', rotation: { schedule: 'every 30 days', envs: [], then: 'notice' } });
  await sleep(5);
  const then = Date.now();
  await sleep(5);
  await v.write('DeleteSecret', { name: 'BACK' });
  await v.write('RestoreEnvironment', { env: 'base', ts: then });
  const back = await v.read<any>('GetSecret', { name: 'BACK' });
  assert.equal(back.rotation.schedule, 'every 30 days');
  assert.ok(back.next_rotation > before + 29 * 86_400_000);
});

test('a deleted environment leaves the rotations that named it; one that named no other stops, and never widens to every environment', async () => {
  await v.write('CreateSecretEnvironment', { name: 'Upkeep stage', slug: 'upkeep-stage' });
  for (const name of ['ROT_TWO', 'ROT_ONE']) {
    await v.write('SetSecrets', { changes: [{ name, value: 'base-value' }] });
    await v.write('SetSecrets', { env: 'upkeep-stage', changes: [{ name, value: 'stage-value' }] });
  }
  const rotation = { schedule: 'every 30 days', then: 'notice' };
  await v.write('UpdateSecretSettings', { name: 'ROT_TWO', rotation: { ...rotation, envs: ['upkeep-stage', 'base'] } });
  await v.write('UpdateSecretSettings', { name: 'ROT_ONE', rotation: { ...rotation, envs: ['upkeep-stage'] } });
  await v.write('DeleteSecretEnvironment', { env: 'upkeep-stage', confirm: 'upkeep-stage' });
  const r = await v.write<any>('RotateSecretNow', { name: 'ROT_TWO' });
  assert.deepEqual(
    r.environments.map((e: any) => e.env),
    ['base'],
  );
  assert.deepEqual((await v.read<any>('GetSecret', { name: 'ROT_ONE' })).rotation, {});
});

test('an import keeps values as they are written and names the lines it cannot read, by number and never by what they hold', async () => {
  const values = async (path: string) =>
    (await v.write<any>('ExportSecrets', { path, inherit: false, format: 'json' })).values as Record<string, string>;
  const text = '\ufeffFIRST=1\n# a comment\nEMPTY= # set me\nHASH=a#b\n2FA_KEY=abc\nMULTI="a\nb"\n\nMY KEY=x\nTAIL=z # note\n';
  const look = await v.write<any>('ImportSecrets', { path: '/imp-env', text, is_secret: false, dry_run: true });
  assert.deepEqual(look.unread, [5, 9]);
  assert.ok(!JSON.stringify(look).includes('abc'));
  await v.write('ImportSecrets', { path: '/imp-env', text, is_secret: false });
  assert.deepEqual(await values('/imp-env'), { EMPTY: '', FIRST: '1', HASH: 'a#b', MULTI: 'a\nb', TAIL: 'z' });
  assert.deepEqual((await v.write<any>('ImportSecrets', { text: '2FA=1\n', dry_run: true })).unread, [1], 'nothing readable is still said');
  await v.write('ImportSecrets', {
    path: '/imp-yaml',
    format: 'yaml',
    text: 'PIN: 0123\nVER: 1.10\nON: yes\nBIG: 12345678901234567890\n',
    is_secret: false,
  });
  assert.deepEqual(await values('/imp-yaml'), { BIG: '12345678901234567890', ON: 'yes', PIN: '0123', VER: '1.10' });
  await v.write('ImportSecrets', {
    path: '/imp-json',
    format: 'json',
    text: '{"BIG":12345678901234567890,"V":1.10,"T":true}',
    is_secret: false,
  });
  assert.deepEqual(await values('/imp-json'), { BIG: '12345678901234567890', T: 'true', V: '1.10' });
});

test('a sink turned off or removed takes its alert with it', async () => {
  const open = async () => {
    const r = await v.read<any>('ListAlerts', {});
    return ((Array.isArray(r) ? r : r.alerts) as any[])
      .filter((a) => a.type === 'AuditForwardingFailing' && !a.resolved)
      .map((a) => a.data.sink)
      .sort();
  };
  const make = (name: string) => v.write<{ id: string }>('CreateAuditSink', { name, kind: 'webhook', url: 'http://127.0.0.1:9/x' });
  const gone = await make('upkeep-gone');
  const off = await make('upkeep-off');
  await until('both sinks fail', async () => (await open()).length === 2);
  await v.write('DeleteAuditSink', { id: gone.id });
  await v.write('UpdateAuditSink', { id: off.id, enabled: false });
  await sleep(2500);
  assert.deepEqual(await open(), []);
  await v.write('DeleteAuditSink', { id: off.id });
});

test('an export of a range that is none is refused before a run starts', async () => {
  for (const range of [{ to: 9e15 }, { from: 5, to: 4 }, { from: -1 }])
    await assert.rejects(v.execute('ExportAuditEvents', range), (e: any) => e.status === 400 && /time range/.test(e.message));
});

test('a group the security policy names is not deleted from under it', async () => {
  const g = await v.write<{ id: string }>('CreateUserGroup', { name: 'Upkeep finance' });
  await v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'groups', groups: [g.id] } } });
  await assert.rejects(
    v.write('DeleteUserGroup', { user_group: g.id }),
    (e: any) => e.status === 409 && /two-step sign-in for Upkeep finance/.test(e.message),
  );
  await v.write('UpdateSecurityPolicy', { policy: { two_step: { required: 'off' } } });
  await v.write('DeleteUserGroup', { user_group: g.id });
});

test('SCIM: a name too long is refused whole, and a change that is refused changes nothing', async () => {
  const { token } = await v.write<{ token: string }>('CreateScimConnection', { name: 'Upkeep' });
  const scim = async (method: string, path: string, body?: object) => {
    const r = await fetch(`${v.url}/scim/v2${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  const long = 'a.very.long.first.name.van.der.surname-surname@subsidiary.example-company.com';
  assert.equal((await scim('POST', '/Users', entra.createUser(long, 'x1'))).status, 400);
  assert.equal((await v.read<any[]>('ListUsers')).filter((u) => u.username.startsWith('a.very')).length, 0);

  const id = (await scim('POST', '/Users', entra.createUser('heidi', 'x2'))).body.id as string;
  const patch = (...Operations: object[]) =>
    scim('PATCH', `/Users/${id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations });
  const keyed = await patch({ op: 'replace', value: { 'emails[type eq "work"].value': 'heidi@example.org', 'name.givenName': 'Heidi' } });
  assert.deepEqual([keyed.body.emails[0].value, keyed.body.name.givenName], ['heidi@example.org', 'Heidi']);
  const rename = { op: 'Replace', path: 'userName', value: 'heidi.new' };
  assert.equal((await patch(rename, { op: 'Replace', path: 'emails[type eq "work"].value', value: 'no address' })).status, 400);
  await v.write('DeactivateUser', { user: 'heidi' });
  assert.equal((await patch(rename, { op: 'Replace', path: 'active', value: 'True' })).status, 409);
  assert.equal((await scim('GET', `/Users/${id}`)).body.userName, 'heidi');
});

test('a directory account whose Vigil name the filter does not find stays signed in; one that no longer matches does not', async () => {
  await v.write('UpdateLdapSettings', {
    enabled: true,
    urls: [dir.url],
    insecure: true,
    bind_dn: `cn=vigil,ou=services,${BASE}`,
    bind_password: 'service-bind-pw-7731',
    user_base: `ou=people,${BASE}`,
    user_filter: '(&(objectClass=inetOrgPerson)(mail={username}))',
    group_map: [],
    allowed_groups: [],
  });
  const alice = await login('alice@example.org', 'alice-pw');
  const bob = await login('bob@example.org', 'bob-pw');
  await post('/api/v1/UpdateUsername', { username: 'bobby' }, bob.cookie);
  // someone else takes the Vigil name of a person the directory has turned off: their account is not the one refused
  const dave = await login('dave@example.org', 'dave-pw');
  const asked = dir.log.searches.length;
  await until('two rounds of the check', async () => dir.log.searches.length >= asked + 6);
  assert.deepEqual([await whoIs(alice.cookie), await whoIs(bob.cookie)], ['alice', 'bobby']);
  // the class the filter asks for is gone from alice's entry: she no longer matches, whatever her name
  dir.state.entries.find((e) => e.dn.startsWith('uid=alice'))!.attrs.objectClass = ['top', 'person'];
  await until('alice signed out', async () => (await whoIs(alice.cookie)) === null);
  assert.equal(await whoIs(bob.cookie), 'bobby');

  // the email follows the directory, also when it is taken away there
  dir.state.entries.find((e) => e.dn.startsWith('uid=dave'))!.attrs.mail = [];
  await v.write('UpdateLdapSettings', { user_filter: '(&(objectClass=inetOrgPerson)(uid={username}))' });
  await login('dave', 'dave-pw');
  assert.equal((await v.read<any>('FindUser', { user: 'dave' })).email, undefined);
  assert.ok(dave.cookie);
});

test('a directory account removes its only passkey, since its password still signs it in; refusals come with their code', async () => {
  const bob = await login('bob', 'bob-pw');
  const key = new SoftAuthenticator('localhost', 'http://localhost');
  const options = await post('/auth/passkeys/register/options', { password: 'bob-pw' }, bob.cookie);
  const added = await post('/auth/passkeys/register', { name: 'k', response: key.create(options.body) }, bob.cookie);
  const removed = await post('/auth/passkeys/delete', { id: added.body.id, password: 'bob-pw' }, added.cookie);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));

  assert.equal((await login('bob', 'wrong')).body.code, 'err.authRoutes.thatUsernameAndPasswordDoNot');
  dir.state.entries.find((e) => e.dn.startsWith('uid=carol'))!.attrs.uid = ['carol'];
  const off = await login('carol', 'carol-pw');
  assert.deepEqual([off.status, off.body.code, off.body.params.why], [403, 'err.ldap.yourAccountIsOff', 'disabled']);
});
