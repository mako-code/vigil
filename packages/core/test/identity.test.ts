/**
 * Identity end to end: sign-up and enabling, TOTP (codes computed here, RFC 6238), recovery codes, passkeys
 * (a software authenticator built here: ES256 over node:crypto, CBOR attestation and assertions), permissions
 * (resource, group, regex, type-wide, Execute, Terminal), disabling, service users. Sign-in providers: sso.test.ts.
 */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { base32Decode, Browser, stepNow, totp } from './fake-oidc.ts';
import { SoftAuthenticator } from './soft-authenticator.ts';

const PORT = 19134;
const APP = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sh","-c","sleep 3600"]\n';

// ================================================================== small helpers
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Waits for the next second. A sign-in ticket carries no id of its own (auth-routes signs { sub, kind } with
 * second-granular iat), so two sign-ins by one user within a second get the same ticket, and spending one
 * spends both. Tests that need a fresh ticket right after spending one wait for the next second.
 */
const nextSecond = () => sleep(1010 - (Date.now() % 1000));

// ================================================================== the Core under test
let v: Vigil;
let rpOrigin = '';
before(async () => {
  v = await startCore({
    port: PORT,
  });
  rpOrigin = v.url;
});
after(async () => {
  for (const s of ['idt-a', 'idt-b', 'idt-re-1', 'idt-re-2']) await v.run('DestroyApp', { app: s }, 60_000).catch(() => {});
  await v.stop();
});

const adminBrowser = () => {
  const b = new Browser(v.url);
  const [k, val] = v.cookie.split('=');
  b.jar.set(k, val);
  return b;
};
const idOf = async (username: string) => (await v.read('FindUser', { user: username })).id as string;

// ================================================================== tests
test('TOTP: RFC 6238 vectors hold for the code this test computes', () => {
  const s = Buffer.from('12345678901234567890');
  assert.equal(totp(s, Math.floor(59 / 30), 8), '94287082');
  assert.equal(totp(s, Math.floor(1111111109 / 30), 8), '07081804');
  assert.equal(totp(s, Math.floor(20000000000 / 30), 8), '65353130');
});

test('sign-up: the first user is the super admin; the next waits until an admin enables them', async () => {
  const admin = adminBrowser();
  const me = (await admin.fetch('/auth/me').then((r) => r.json() as Promise<any>)).user;
  assert.equal(me.super_admin, true);
  assert.equal(me.admin, true);

  const pat = new Browser(v.url);
  const up = await pat.post('/auth/signup', { username: 'pat', password: 'pat-password-1' });
  assert.equal(up.status, 200);
  assert.equal(up.data.pending, true);
  assert.equal(up.data.user.enabled, false);
  const no = await pat.login('pat', 'pat-password-1');
  assert.equal(no.status, 403);
  assert.ok(!pat.jar.has('vigil_session'));

  // only admins list users
  await v.write('UpdateUserCreateRights', { user: 'pat', enabled: true });
  const yes = await pat.login('pat', 'pat-password-1');
  assert.equal(yes.status, 200, JSON.stringify(yes.data));
  await assert.rejects(pat.call('ListUsers'), /403/);
  const users = await v.read('ListUsers');
  const p = users.find((u: any) => u.username === 'pat');
  assert.deepEqual(p.logins, ['Local']);
  assert.ok(p.last_seen > 0, 'last seen is set on sign-in');
  assert.ok(!JSON.stringify(users).includes('password_hash'));
  assert.ok(!JSON.stringify(users).includes('totp_secret'));

  // admins are made by super admins only, and only from enabled users
  await v.write('UpdateUserAdmin', { user: 'pat', admin: true });
  assert.equal((await v.read('FindUser', { user: 'pat' })).admin, true);
  await v.write('UpdateUserAdmin', { user: 'pat', admin: false });
  await assert.rejects(pat.call('UpdateUserAdmin', { user: 'pat', admin: true }), /403/);
});

test('TOTP: enrolling, signing in needs the code, a code works once, recovery codes work once', async () => {
  await v.write('CreateLocalUser', { username: 'tess', password: 'tess-password-1' });
  const tess = new Browser(v.url);
  assert.equal((await tess.login('tess', 'tess-password-1')).status, 200);

  // enrolling asks for the password again, a stolen session alone cannot add a second factor
  assert.equal((await tess.post('/auth/totp/enroll')).status, 403);
  const other = new Browser(v.url);
  assert.equal((await other.login('tess', 'tess-password-1')).status, 200);
  const en = await tess.post('/auth/totp/enroll', { password: 'tess-password-1' });
  assert.equal(en.status, 200);
  assert.match(en.data.uri, /^otpauth:\/\/totp\/.+secret=[A-Z2-7]+.*period=30/);
  const secret = base32Decode(en.data.secret);
  assert.equal((await tess.post('/auth/totp/confirm', { code: '000000' === totp(secret, stepNow()) ? '111111' : '000000' })).status, 400);
  const s0 = stepNow();
  const conf = await tess.post('/auth/totp/confirm', { code: totp(secret, s0) });
  assert.equal(conf.status, 200, JSON.stringify(conf.data));
  assert.equal(conf.data.recovery_codes.length, 10);
  const codes: string[] = conf.data.recovery_codes;
  // turning it on ends every other session and keeps this one
  assert.equal((await other.fetch('/auth/me').then((r) => r.json() as Promise<any>)).user, null);
  assert.equal((await tess.fetch('/auth/me').then((r) => r.json() as Promise<any>)).user.username, 'tess');

  // the password alone no longer signs in
  const anon = new Browser(v.url);
  const step1 = await anon.login('tess', 'tess-password-1');
  assert.deepEqual(step1.data.second_factor, ['totp']);
  assert.ok(step1.data.ticket);
  assert.ok(!anon.jar.has('vigil_session'));
  // the code used to confirm is spent (replay guard); a wrong code fails
  assert.equal((await anon.post('/auth/mfa/totp', { ticket: step1.data.ticket, code: totp(secret, s0) })).status, 401);
  // the next step's code is within the ±1 window and signs in
  const ok = await anon.post('/auth/mfa/totp', { ticket: step1.data.ticket, code: totp(secret, s0 + 1) });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.user.username, 'tess');
  assert.ok(anon.jar.has('vigil_session'));
  // a ticket is single use
  assert.equal((await anon.post('/auth/mfa/totp', { ticket: step1.data.ticket, code: codes[0] })).status, 401);
  // the same code again (another ticket) is refused: a step is accepted once
  await nextSecond();
  const again = await new Browser(v.url).login('tess', 'tess-password-1');
  assert.equal((await new Browser(v.url).post('/auth/mfa/totp', { ticket: again.data.ticket, code: totp(secret, s0 + 1) })).status, 401);

  // a recovery code signs in once
  await nextSecond();
  const b2 = new Browser(v.url);
  const t2 = await b2.login('tess', 'tess-password-1');
  assert.equal((await b2.post('/auth/mfa/totp', { ticket: t2.data.ticket, code: codes[3].toUpperCase() })).status, 200);
  await nextSecond();
  const b3 = new Browser(v.url);
  const t3 = await b3.login('tess', 'tess-password-1');
  assert.equal((await b3.post('/auth/mfa/totp', { ticket: t3.data.ticket, code: codes[3] })).status, 401);
  // five wrong tries burn the ticket
  for (let i = 0; i < 4; i++) assert.equal((await b3.post('/auth/mfa/totp', { ticket: t3.data.ticket, code: 'aaaaa-bbbbb' })).status, 401);
  const fifth = await b3.post('/auth/mfa/totp', { ticket: t3.data.ticket, code: codes[4] });
  assert.equal(fifth.status, 401);
  assert.match(fifth.data.error, /start again/i);

  // turning it off needs the password
  assert.equal((await tess.post('/auth/totp/disable', { password: 'wrong-password' })).status, 403);
  assert.equal((await tess.post('/auth/totp/disable', { password: 'tess-password-1' })).status, 200);
  assert.equal((await new Browser(v.url).login('tess', 'tess-password-1')).data.user.username, 'tess');
});

test('passkeys: registering, as a second factor, and as a passwordless sign-in', async () => {
  await v.write('CreateLocalUser', { username: 'kim', password: 'kim-password-1' });
  const kim = new Browser(v.url);
  await kim.login('kim', 'kim-password-1');
  const auth = new SoftAuthenticator('127.0.0.1', rpOrigin);

  assert.equal((await kim.post('/auth/passkeys/register/options', { password: 'wrong' })).status, 403);
  const opts = await kim.post('/auth/passkeys/register/options', { password: 'kim-password-1' });
  assert.equal(opts.status, 200);
  const reg = await kim.post('/auth/passkeys/register', { name: 'Test key', response: auth.create(opts.data) });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
  // a registration's challenge is spent
  assert.equal((await kim.post('/auth/passkeys/register', { name: 'Again', response: auth.create(opts.data) })).status, 400);
  const list = await kim.fetch('/auth/passkeys').then((r) => r.json() as Promise<any>);
  assert.deepEqual(
    list.map((p: any) => p.name),
    ['Test key'],
  );

  // second factor
  const b = new Browser(v.url);
  const s1 = await b.login('kim', 'kim-password-1');
  assert.deepEqual(s1.data.second_factor, ['passkey']);
  const ao = await b.post('/auth/mfa/passkey/options', { ticket: s1.data.ticket });
  assert.equal(ao.status, 200);
  const done = await b.post('/auth/mfa/passkey', { ticket: s1.data.ticket, response: auth.get(ao.data) });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.user.username, 'kim');
  // a stale assertion (old counter, spent challenge) fails
  await nextSecond();
  const s2 = await new Browser(v.url).login('kim', 'kim-password-1');
  const stale = await new Browser(v.url).post('/auth/mfa/passkey', { ticket: s2.data.ticket, response: auth.get(ao.data) });
  assert.equal(stale.status, 401);

  // passwordless: a discoverable credential names its user
  const c = new Browser(v.url);
  // without the device's own check (no UV), a passkey alone does not sign in
  const lx = await new Browser(v.url).post('/auth/passkey/options');
  assert.equal(lx.data.userVerification, 'required');
  assert.equal(
    (await new Browser(v.url).post('/auth/passkey/login', { response: auth.get(lx.data, { withHandle: true, noUv: true }) })).status,
    401,
  );
  const lo = await c.post('/auth/passkey/options');
  assert.equal(lo.data.allowCredentials?.length ?? 0, 0);
  const pl = await c.post('/auth/passkey/login', { response: auth.get(lo.data, { withHandle: true }) });
  assert.equal(pl.status, 200, JSON.stringify(pl.data));
  assert.equal((await c.fetch('/auth/me').then((r) => r.json() as Promise<any>)).user.username, 'kim');
  // the session of a passkey alone says so; one that used it as the second step says password, then passkey
  const kimSessions = (await v.read<any[]>('ListUserSessions', { user: 'kim' })).map((x) => `${x.method}+${x.second_factor}`);
  assert.ok(kimSessions.includes('passkey+') && kimSessions.includes('password+passkey'), kimSessions.join(' '));
  // the refused one (no device check) is in the audit log as a failed passkey sign-in
  const refused = (await v.read<{ events: any[] }>('ListAuditEvents', { actions: ['auth.sign_in.failed'], target: 'kim', limit: 50 }))
    .events;
  assert.ok(refused.some((e) => e.details.method === 'passkey' && e.outcome === 'failure'));

  // removing it needs the password
  assert.equal((await kim.post('/auth/passkeys/delete', { id: list[0].id, password: 'nope-nope' })).status, 403);
  assert.equal((await kim.post('/auth/passkeys/delete', { id: list[0].id, password: 'kim-password-1' })).status, 200);
  assert.equal((await new Browser(v.url).login('kim', 'kim-password-1')).data.user.username, 'kim');
});

test('permissions: View on one app, Execute to deploy, Terminal to exec; groups, regex and type-wide grants', async () => {
  // their compose projects on the shared dind carry the run's tag (helpers.ts RUN); the apps keep their names
  for (const name of ['idt-a', 'idt-b', 'idt-re-1', 'idt-re-2'])
    await v.write('CreateApp', { name, config: { server_id: 'local', project_name: `idt-${RUN}-${name.slice(4)}`, compose: APP } });
  await v.write('CreateLocalUser', { username: 'rae', password: 'rae-password-1' });
  const rae = new Browser(v.url);
  await rae.login('rae', 'rae-password-1');
  const visible = async () => (await rae.call('ListApps')).map((s: any) => s.name).sort();
  assert.deepEqual(await visible(), []);

  // View on one app: rae sees that one only, and cannot deploy it
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: 'rae' },
    resource_target: { type: 'App', id: 'idt-a' },
    permission: 'View',
  });
  assert.deepEqual(await visible(), ['idt-a']);
  assert.equal((await rae.call('GetPermission', { target: { type: 'App', id: 'idt-a' } })).level, 'View');
  await assert.rejects(rae.call('DeployApp', { app: 'idt-a' }), /403/);

  // Execute lets them deploy it (running on a server also needs Attach there)
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: 'rae' },
    resource_target: { type: 'App', id: 'idt-a' },
    permission: { level: 'Operate', specific: [] },
  });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: 'rae' },
    resource_target: { type: 'Server', id: 'local' },
    permission: { level: 'View', specific: ['Attach'] },
  });
  const u = await rae.call('DeployApp', { app: 'idt-a' });
  const done = await v.waitUpdate(u.id);
  assert.ok(done.success, v.logsOf(done));
  await assert.rejects(rae.call('UpdateApp', { app: 'idt-a', config: { compose: APP } }), /403/);

  // a container exec needs Terminal (on the app, or on its server)
  let services: any[] = [];
  for (let i = 0; i < 40 && !services[0]?.container?.name; i++) {
    await sleep(500);
    services = await v.read('ListAppServices', { app: 'idt-a' });
  }
  const container = services[0]?.container?.name;
  assert.ok(container, `no container: ${JSON.stringify(services)}`);
  const exec = () =>
    new Promise<{ error?: string; data?: boolean }>((resolve, reject) => {
      const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: rae.cookie() } });
      const t = setTimeout(() => {
        ws.close();
        reject(new Error('no answer to the exec'));
      }, 15_000);
      ws.on('open', () =>
        ws.send(
          JSON.stringify({
            t: 'stream',
            id: 's1',
            kind: 'container_exec',
            params: { app: 'idt-a', container, shell: 'sh', cols: 80, rows: 24 },
          }),
        ),
      );
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.id !== 's1') return;
        clearTimeout(t);
        if (m.t === 'data') ws.send(JSON.stringify({ t: 'close', id: 's1' }));
        ws.close();
        resolve(m.t === 'data' ? { data: true } : { error: m.error });
      });
      ws.on('error', reject);
    });
  const denied = await exec();
  assert.match(denied.error ?? '', /Terminal/);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: 'rae' },
    resource_target: { type: 'App', id: 'idt-a' },
    permission: { level: 'Operate', specific: ['Terminal'] },
  });
  const allowed = await exec();
  assert.equal(allowed.data, true, `exec was refused: ${allowed.error}`);

  // a group's grant counts for its members
  await v.write('CreateUserGroup', { name: 'idt-team' });
  await v.write('AddUserToUserGroup', { user_group: 'idt-team', user: 'rae' });
  await v.write('GrantOnResource', {
    user_target: { type: 'UserGroup', id: 'idt-team' },
    resource_target: { type: 'App', id: 'idt-b' },
    permission: 'View',
  });
  assert.deepEqual(await visible(), ['idt-a', 'idt-b']);
  await v.write('RemoveUserFromUserGroup', { user_group: 'idt-team', user: 'rae' });
  assert.deepEqual(await visible(), ['idt-a']);
  // an Everyone group holds everyone
  await v.write('SetGroupForEveryone', { user_group: 'idt-team', everyone: true });
  assert.deepEqual(await visible(), ['idt-a', 'idt-b']);
  assert.ok((await rae.call('ListUserGroups')).some((g: any) => g.name === 'idt-team'));
  await v.write('SetGroupForEveryone', { user_group: 'idt-team', everyone: false });
  // members set in one call, read back, and the group renamed
  await v.write('SetUsersInUserGroup', { user_group: 'idt-team', users: ['rae', 'tess'] });
  const team = await v.read('GetUserGroup', { user_group: 'idt-team' });
  assert.deepEqual(team.users.sort(), [await idOf('rae'), await idOf('tess')].sort());
  assert.deepEqual(await visible(), ['idt-a', 'idt-b']);
  assert.equal((await rae.call('GetUserGroup', { user_group: team.id })).name, 'idt-team');
  await v.write('RenameUserGroup', { user_group: team.id, name: 'idt-crew' });
  assert.equal((await v.read('GetUserGroup', { user_group: team.id })).name, 'idt-crew');
  await v.write('SetUsersInUserGroup', { user_group: team.id, users: [] });
  // a member only sees the groups they are in
  await assert.rejects(rae.call('GetUserGroup', { user_group: team.id }), /404/);

  // a \regex\ over names
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: 'rae' },
    resource_target: { type: 'App', id: '\\^idt-re-.*\\' },
    permission: 'View',
  });
  assert.deepEqual(await visible(), ['idt-a', 'idt-re-1', 'idt-re-2']);
  const mine = await v.read('ListGrantsOf', { user_target: { type: 'User', id: 'rae' } });
  assert.equal(mine.length, 3);
  // ListPermissions: your own grants
  const own = await rae.call('ListPermissions');
  assert.deepEqual(own.map((x: any) => x.resource_name).sort(), ['\\^idt-re-.*\\', 'idt-a', 'local'].sort());

  // type-wide: View on every app, then taken back
  await v.write('GrantOnType', { user_target: { type: 'User', id: 'rae' }, resource_type: 'App', permission: 'View' });
  assert.deepEqual(await visible(), ['idt-a', 'idt-b', 'idt-re-1', 'idt-re-2']);
  await v.write('GrantOnType', { user_target: { type: 'User', id: 'rae' }, resource_type: 'App', permission: 'None' });
  assert.deepEqual(await visible(), ['idt-a', 'idt-re-1', 'idt-re-2']);

  // a role is bound, never copied: what it grants is the person's while it is bound, as the role is now
  const role = await v.write('CreateRole', { name: 'idt-viewer', all: { App: { level: 'View', specific: ['Logs'] } } });
  await v.write('BindRole', { role: role.id, user_target: { type: 'User', id: 'rae' } });
  assert.deepEqual(await visible(), ['idt-a', 'idt-b', 'idt-re-1', 'idt-re-2']);
  assert.deepEqual((await v.read('FindUser', { user: 'rae' })).all, {}, 'nothing was written onto the person');
  // Logs from the role; Attach comes down from the app's server (apps inherit their server's specifics)
  assert.deepEqual((await rae.call('GetPermission', { target: { type: 'App', id: 'idt-b' } })).specific.sort(), ['Attach', 'Logs']);

  // admins are not given permissions; the groups and roles go
  await assert.rejects(
    v.write('GrantOnResource', {
      user_target: { type: 'User', id: 'admin' },
      resource_target: { type: 'App', id: 'idt-a' },
      permission: 'View',
    }),
    /admin/,
  );
  await v.write('DeleteUserGroup', { user_group: team.id });
  await v.write('DeleteRole', { id: role.id });
});

test('a disabled user is signed out at once, and stays out after being enabled again', async () => {
  await v.write('CreateLocalUser', { username: 'dee', password: 'dee-password-1' });
  const dee = new Browser(v.url);
  await dee.login('dee', 'dee-password-1');
  assert.ok(Array.isArray(await dee.call('ListApps')));
  await sleep(2100);
  await v.write('UpdateUserCreateRights', { user: 'dee', enabled: false });
  await assert.rejects(dee.call('ListApps'), /401/);
  await v.write('UpdateUserCreateRights', { user: 'dee', enabled: true });
  await assert.rejects(dee.call('ListApps'), /401/);
  const fresh = new Browser(v.url);
  await fresh.login('dee', 'dee-password-1');
  assert.ok(Array.isArray(await fresh.call('ListApps')));

  // deleting a user ends them too
  await v.write('DeleteUser', { user: 'dee' });
  await assert.rejects(fresh.call('ListApps'), /401/);
});

test('service users: their API keys authenticate API calls and follow their permissions', async () => {
  const bot = await v.write('CreateServiceUser', { username: 'idt-bot', description: 'CI' });
  assert.equal(bot.service_user, true);
  assert.equal(bot.enabled, true);
  const key = await v.write('CreateApiKeyForServiceUser', { user: bot.id, name: 'ci' });
  assert.match(key.key, /^K-/);
  assert.match(key.secret, /^S-/);
  const call = (name: string, k = key) =>
    fetch(`${v.url}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
      body: '{}',
    });
  const r0 = await call('ListApps');
  assert.equal(r0.status, 200);
  assert.deepEqual(await r0.json(), []);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: 'idt-bot' },
    resource_target: { type: 'App', id: 'idt-b' },
    permission: 'View',
  });
  assert.deepEqual(
    ((await (await call('ListApps')).json()) as any[]).map((s: any) => s.name),
    ['idt-b'],
  );
  assert.equal((await call('ListApps', { ...key, secret: 'S-wrong' })).status, 401);
  const keys = await v.read('ListApiKeysForServiceUser', { user: 'idt-bot' });
  assert.equal(keys.length, 1);
  assert.ok(!JSON.stringify(keys).includes(key.secret));
  await v.write('UpdateServiceUserDescription', { user: 'idt-bot', description: 'Deploys from CI' });
  assert.equal((await v.read('FindUser', { user: 'idt-bot' })).service_description, 'Deploys from CI');
  assert.equal((await v.read('ListUsers', { service_users: 'Only' })).length, 1);
  await v.write('DeleteApiKeyForServiceUser', { key: key.key });
  assert.equal((await call('ListApps')).status, 401);
  // service users cannot sign in
  assert.equal((await new Browser(v.url).login('idt-bot', 'anything-at-all')).status, 401);
});

test('second-factor guesses are limited per account, not only per ticket', async () => {
  await v.write('CreateLocalUser', { username: 'lou', password: 'lou-password-1' });
  const lou = new Browser(v.url);
  await lou.login('lou', 'lou-password-1');
  const en = await lou.post('/auth/totp/enroll', { password: 'lou-password-1' });
  const secret = base32Decode(en.data.secret);
  const s0 = stepNow();
  assert.equal((await lou.post('/auth/totp/confirm', { code: totp(secret, s0) })).status, 200);
  const guess = async (n: number) => {
    await nextSecond();
    const b = new Browser(v.url);
    const t = await b.login('lou', 'lou-password-1');
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await b.post('/auth/mfa/totp', { ticket: t.data.ticket, code: 'zzzzz-zzzzz' })).status);
    return out;
  };
  assert.deepEqual(await guess(5), [401, 401, 401, 401, 401]); // the first ticket burns at five
  assert.deepEqual(await guess(3), [401, 401, 401]); // the eighth wrong answer locks the account
  await nextSecond();
  const c = new Browser(v.url);
  const t = await c.login('lou', 'lou-password-1');
  const r = await c.post('/auth/mfa/totp', { ticket: t.data.ticket, code: totp(secret, s0 + 1) });
  assert.equal(r.status, 429);
  assert.match(r.data.error, /Try again in/);
});
