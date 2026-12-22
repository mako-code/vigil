/**
 * An account with no password and no code (it signs in through a provider) changes how it
 * signs in only in the ten minutes after a sign-in. A real Core and the stand-in identity provider (fake-idp.ts); time
 * passes by moving the session's own row back in the database, as the rule reads nothing else.
 *
 *   - just signed in: a passkey, an authenticator, a first password and another provider's link all go through;
 *   - eleven minutes later the same session is refused each of them (403, `err.authExtra.signInAgainFirst`), on the
 *     routes and through the API, and after a restart of Core as well (the time is in the row, not in memory);
 *   - an API key is no sign-in, and a cookie sent beside a key proves nothing;
 *   - the session that carries on after a passkey was added is as old as the sign-in was: adding one does not buy
 *     another ten minutes;
 *   - a touch of a passkey or security key the account has is a proof too: with one, nobody signs out and in again;
 *   - an account with a password is asked for it as before, however fresh its session.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { startCore, type Vigil } from './helpers.ts';
import { Browser, startFakeIdp, type FakeIdp } from './fake-idp.ts';
import { SoftAuthenticator } from './soft-authenticator.ts';

const CLIENT_ID = 'vigil-client';
const CLIENT_SECRET = 'fresh-test-client-secret-4c1e88a2';
const AGAIN = 'err.authExtra.signInAgainFirst';
const MIN = 60_000;

let v: Vigil;
let idp: FakeIdp;
let second: FakeIdp;
const cb = (id: string) => `${v.url}/auth/sso/${id}/callback`;

before(async () => {
  idp = await startFakeIdp({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uris: () => [cb('work')] });
  second = await startFakeIdp({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uris: () => [cb('second')] });
  v = await startCore({ keep: true, env: { VIGIL_LOCAL_AGENT: 'false' } });
  const provider = (id: string, issuer: string) => ({
    id,
    name: id,
    kind: 'oidc',
    issuer,
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    scopes: 'openid email profile',
    enabled: true,
    // a first sign-in makes an active account with no access: nobody has to approve it
    first_sign_in: 'no_access',
  });
  await v.write('CreateSignInProvider', provider('work', idp.base));
  await v.write('CreateSignInProvider', provider('second', second.base));
});
after(async () => {
  await v?.stop();
  await idp?.stop();
  await second?.stop();
  // `keep` (the restart below needs the data dir): removed here
  if (v) (await import('node:fs')).rmSync(v.dataDir, { recursive: true, force: true });
});

/** A person who signs in through the provider and has nothing else: their browser, signed in just now. */
async function throughProvider(name: string): Promise<Browser> {
  idp.user = { sub: `sub-${name}`, email: `${name}@example.com`, preferred_username: name };
  const b = new Browser(v.url);
  assert.equal((await b.sso('work')).where, '/');
  return b;
}
const post = async (b: Browser, path: string, body: object = {}, headers: Record<string, string> = {}) => {
  const r = await b.fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, data: (text ? JSON.parse(text) : null) as any };
};
/** the id of the session a browser holds (the token's `jti`: the cookie is a signed token that names its row) */
const sessionOf = (b: Browser) => JSON.parse(Buffer.from(b.jar.get('vigil_session')!.split('.')[1]!, 'base64url').toString()).jti as string;
/** Time passes for one session: its row says it signed in (and was made) that long ago. */
function age(b: Browser, ms: number) {
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  try {
    const at = Date.now() - ms;
    const done = db.prepare('UPDATE sessions SET signed_in_at = ?, created_at = ? WHERE id = ?').run(at, at, sessionOf(b));
    assert.equal(done.changes, 1);
  } finally {
    db.close();
  }
}
const row = (id: string) => {
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
  try {
    return db.prepare('SELECT created_at, signed_in_at, revoked_at FROM sessions WHERE id = ?').get(id) as {
      created_at: number;
      signed_in_at: number;
      revoked_at: number | null;
    };
  } finally {
    db.close();
  }
};

test('just signed in, an account with no password and no code may add a passkey; eleven minutes later it is told to sign in again', async () => {
  const pia = await throughProvider('pia');
  const me = (await (await pia.fetch('/auth/me')).json()) as any;
  assert.deepEqual([me.user.username, me.user.has_password, !!me.user.totp_enabled], ['pia', false, false]);
  const key = new SoftAuthenticator('127.0.0.1', v.url);

  // nine minutes after the sign-in: still the person who signed in
  age(pia, 9 * MIN);
  const opts = await post(pia, '/auth/passkeys/register/options');
  assert.equal(opts.status, 200, JSON.stringify(opts.data));
  const before = sessionOf(pia);
  const added = await post(pia, '/auth/passkeys/register', { name: 'Laptop', response: key.create(opts.data) });
  assert.equal(added.status, 200, JSON.stringify(added.data));

  // the browser carries on in a new session (every other one ended). It is as old as the sign-in was: made now,
  // signed in nine minutes ago. So two minutes on, this session is past the ten too
  const carried = sessionOf(pia);
  assert.notEqual(carried, before);
  assert.ok(row(before).revoked_at, 'the session the change was made with ended');
  const r = row(carried);
  assert.ok(Date.now() - r.created_at < 5_000, 'the new session was made just now');
  assert.ok(Date.now() - r.signed_in_at >= 9 * MIN && Date.now() - r.signed_in_at < 10 * MIN, 'and signed in when the old one was');
  assert.equal((await post(pia, '/auth/passkeys/register/options')).status, 200, 'still inside the ten minutes');
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.prepare('UPDATE sessions SET signed_in_at = signed_in_at - ? WHERE id = ?').run(2 * MIN, carried);
  db.close();
  const late = await post(pia, '/auth/passkeys/register/options');
  assert.deepEqual([late.status, late.data.code, late.data.params], [403, AGAIN, { minutes: 10 }]);
  assert.match(late.data.error, /^Sign in again first\./);

  // every other way to change how the account signs in says the same: an authenticator, a first password (by the
  // page's route and through the API), another provider, removing the passkey
  const keys = (await (await pia.fetch('/auth/passkeys')).json()) as any[];
  for (const [path, body] of [
    ['/auth/totp/enroll', {}],
    ['/auth/password', { password: 'a-first-password-91' }],
    ['/api/v1/UpdateUserPassword', { password: 'a-first-password-91' }],
    ['/auth/sso/link', { provider: 'second' }],
    ['/auth/passkeys/delete', { id: keys[0].id }],
  ] as const) {
    const no = await post(pia, path, body);
    assert.deepEqual([path, no.status, no.data.code], [path, 403, AGAIN]);
  }
  assert.equal(((await (await pia.fetch('/auth/me')).json()) as any).user.has_password, false, 'no password was set');
  // unless she touches the passkey she has: a key of the account's own is a proof too, so someone who signs in through
  // a provider and has one need not sign out and in again (the old session, eleven minutes after its sign-in)
  const challenge = await post(pia, '/auth/proof/options');
  assert.equal(challenge.status, 200, JSON.stringify(challenge.data));
  const byTouch = await post(pia, '/auth/sso/link', { provider: 'second', assertion: key.get(challenge.data) });
  assert.equal(byTouch.status, 200, JSON.stringify(byTouch.data));
  assert.match(byTouch.data.url, new RegExp(`^${second.base}/authorize`));
  // (the touch was for that one change: the next still asks)
  assert.equal((await post(pia, '/auth/totp/enroll')).data.code, AGAIN);
  // what the session may otherwise do is untouched: it is still signed in
  assert.equal(((await (await pia.fetch('/auth/me')).json()) as any).user.username, 'pia');

  // the refused first password is in the audit log as denied
  const denied = (await v.read<{ events: any[] }>('ListAuditEvents', { actions: ['auth.password.changed'], limit: 50 })).events.filter(
    (e) => e.actor_name === 'pia',
  );
  assert.deepEqual(
    denied.map((e) => [e.outcome, e.reason_code]),
    [
      ['denied', AGAIN],
      ['denied', AGAIN],
    ],
  );

  // signing in again is the proof: the same person, a new sign-in (the provider, then the passkey pia now has as a
  // second step), and the change goes through
  idp.user = { sub: 'sub-pia', email: 'pia@example.com', preferred_username: 'pia' };
  const again = new Browser(v.url);
  assert.equal((await again.sso('work')).where, '/?second_factor=passkey');
  const ask = await post(again, '/auth/mfa/passkey/options');
  assert.equal(ask.status, 200, JSON.stringify(ask.data));
  assert.equal((await post(again, '/auth/mfa/passkey', { response: key.get(ask.data) })).status, 200);
  assert.equal((await post(again, '/auth/passkeys/register/options')).status, 200);
  const start = await post(again, '/auth/sso/link', { provider: 'second' });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.match(start.data.url, new RegExp(`^${second.base}/authorize`));
});

test('the time is in the session’s row: a restart of Core changes nothing, and an API key or a cookie beside one is no sign-in', async () => {
  const sam = await throughProvider('sam');
  age(sam, 11 * MIN);
  assert.equal((await post(sam, '/auth/passkeys/register/options')).data.code, AGAIN);
  const fresh = await throughProvider('sam');

  // Core restarts: the old session is still too old, the fresh one still fresh (nothing was kept in memory)
  await v.stop();
  v = await startCore({ keep: true, dataDir: v.dataDir, env: { VIGIL_LOCAL_AGENT: 'false' } });
  // (the restarted Core listens on another port: the same cookies, sent there)
  const moved = (b: Browser) => Object.assign(new Browser(v.url), { jar: b.jar });
  const old = moved(sam);
  const now = moved(fresh);
  assert.equal((await post(old, '/auth/passkeys/register/options')).data.code, AGAIN);
  assert.equal((await post(now, '/auth/passkeys/register/options')).status, 200);

  // an API key of sam's, whole (Manage, everywhere): it is not a sign-in, so it changes nothing about how sam signs in
  const made = (await post(now, '/api/v1/CreateApiKey', { name: 'sam-cli' })).data as { key: string; secret: string };
  const withKey = { 'x-api-key': made.key, 'x-api-secret': made.secret };
  const none = new Browser(v.url);
  for (const path of ['/auth/passkeys/register/options', '/auth/totp/enroll']) {
    const no = await post(none, path, {}, withKey);
    assert.deepEqual([path, no.status, no.data.code], [path, 403, AGAIN]);
  }
  const viaApi = await post(none, '/api/v1/UpdateUserPassword', { password: 'a-first-password-91' }, withKey);
  assert.deepEqual([viaApi.status, viaApi.data.code], [403, AGAIN]);
  // the key's request with sam's fresh cookie beside it: the key signed the request in, the cookie proves nothing
  const beside = await post(now, '/auth/passkeys/register/options', {}, withKey);
  assert.deepEqual([beside.status, beside.data.code], [403, AGAIN]);
  // and someone else's fresh session is nobody's proof but theirs
  const other = await throughProvider('tom');
  const borrowed = await fetch(`${v.url}/auth/passkeys/register/options`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `vigil_session=${other.jar.get('vigil_session')}`, ...withKey },
    body: '{}',
  });
  assert.equal(((await borrowed.json()) as any).code, AGAIN);
});

test('an account with a password or a code is asked for it as before, whatever its session’s age', async () => {
  await v.write('CreateLocalUser', { username: 'kim', password: 'kim-password-1' });
  const kim = new Browser(v.url);
  assert.equal((await kim.post('/auth/login', { username: 'kim', password: 'kim-password-1' })).status, 200);
  // a fresh session alone is not the proof for an account that has a password
  const bare = await post(kim, '/auth/passkeys/register/options');
  assert.deepEqual([bare.status, bare.data.code], [403, 'err.authExtra.thatPasswordIsNotRight']);
  // and an old session with the password is
  age(kim, 3 * 60 * MIN);
  assert.equal((await post(kim, '/auth/passkeys/register/options', { password: 'kim-password-1' })).status, 200);
  assert.equal((await post(kim, '/auth/totp/enroll', { password: 'kim-password-1' })).status, 200);
});

test('break-glass and handing the super admin role on ask an account with no password for what it has: a recent sign-in, or a touch of its own key', async () => {
  // uma signs in through the provider only, and is an admin: no password and no code to give
  const uma = await throughProvider('uma');
  await v.write('UpdateUserAdmin', { user: 'uma', admin: true });
  const glass = (b: Browser, p: object = {}) =>
    post(b, '/api/v1/StartBreakGlass', { reason: 'production is down and the approvers are asleep', minutes: 1, ...p });
  const endIt = (b: Browser) => post(b, '/api/v1/EndBreakGlass', {});
  const asks = async (b: Browser) => (await post(b, '/api/v1/GetBreakGlass')).data.asks;
  assert.deepEqual(await asks(uma), { password: false, code: false, key: false, recent: true });
  // just signed in, that is her proof: she is no longer told to set a password first
  const fresh = await glass(uma);
  assert.equal(fresh.status, 200, JSON.stringify(fresh.data));
  assert.equal((await endIt(uma)).status, 200);
  // eleven minutes later the session alone is not: she signs in again first
  age(uma, 11 * MIN);
  const late = await glass(uma);
  assert.deepEqual([late.status, late.data.code], [403, AGAIN]);

  // with a passkey on the account, that is its second step and the proof: a touch of it, however old the session.
  // The sign-in alone no longer is, however fresh
  const again = await throughProvider('uma');
  const key = new SoftAuthenticator('127.0.0.1', v.url);
  const o = await post(again, '/auth/passkeys/register/options');
  assert.equal((await post(again, '/auth/passkeys/register', { name: 'Laptop', response: key.create(o.data) })).status, 200);
  assert.deepEqual(await asks(again), { password: false, code: false, key: true, recent: false });
  assert.equal(
    (await glass(again)).data.code,
    'err.authExtra.confirmItIsYouFirst',
    'a fresh sign-in is no proof for an account with a key',
  );
  age(again, 11 * MIN);
  const touched = await glass(again, { assertion: key.get((await post(again, '/auth/proof/options')).data) });
  assert.equal(touched.status, 200, JSON.stringify(touched.data));
  // the same answer starts nothing a second time (its challenge is spent), and the rules beside the proof stand
  assert.equal((await endIt(again)).status, 200);
  const spent = await glass(again, { assertion: key.get({ challenge: 'c3BlbnQ', allowCredentials: [] }) });
  assert.deepEqual([spent.status, spent.data.code], [403, 'err.authExtra.thatKeyDidNotProveIt']);
  const short = await post(again, '/api/v1/StartBreakGlass', {
    reason: 'x',
    minutes: 1,
    assertion: key.get((await post(again, '/auth/proof/options')).data),
  });
  assert.equal(short.status, 400, 'a window still needs a reason');

  // ---- the super admin role: handed to uma with the password alone (the first admin has no authenticator)…
  const first = await post(new Browser(v.url), '/auth/login', { username: 'admin', password: 'test-admin-pw' });
  assert.equal(first.status, 200);
  const handed = await v.write<any>('TransferSuperAdmin', { to: 'uma', password: 'test-admin-pw' });
  assert.equal(handed.super_admin.username, 'uma');
  // …and uma, who has no password and no code, hands it on with a touch, with no password set first
  await v.write('CreateLocalUser', { username: 'vic', password: 'vic-password-1' });
  const vic = new Browser(v.url);
  assert.equal((await vic.post('/auth/login', { username: 'vic', password: 'vic-password-1' })).status, 200);
  const vicKey = new SoftAuthenticator('127.0.0.1', v.url);
  const vo = await post(vic, '/auth/passkeys/register/options', { password: 'vic-password-1' });
  assert.equal((await post(vic, '/auth/passkeys/register', { name: 'Vic', response: vicKey.create(vo.data) })).status, 200);
  const makeAdmin = await post(again, '/api/v1/UpdateUserAdmin', { user: 'vic', admin: true });
  assert.equal(makeAdmin.status, 200, JSON.stringify(makeAdmin.data));
  const bare = await post(again, '/api/v1/TransferSuperAdmin', { to: 'vic' });
  assert.deepEqual([bare.status, bare.data.code], [403, 'err.authExtra.confirmItIsYouFirst'], 'a session alone hands nothing on');
  assert.deepEqual((await post(again, '/api/v1/GetSuperAdminHandover')).data.asks, {
    password: false,
    code: false,
    key: true,
    recent: false,
  });
  const on = await post(again, '/api/v1/TransferSuperAdmin', {
    to: 'vic',
    assertion: key.get((await post(again, '/auth/proof/options')).data),
  });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  assert.equal(on.data.super_admin.username, 'vic');
});

test('a wrong code is called a wrong code, also on an account with a password', async () => {
  const said = async (p: object) =>
    (
      (await (
        await v.fetch('/api/v1/RestoreCoreDatabase', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ file: 'vigil-none.db.vgb', ...p }),
        })
      ).json()) as any
    ).error;
  assert.equal(await said({ code: '123456' }), 'That code is not right');
  assert.equal(await said({ password: 'not-the-password' }), 'That password is not right');
});
