/**
 * Sign-in providers, end to end: a real Core and a stand-in identity provider on loopback (fake-idp.ts). What a naive
 * implementation gets wrong is tested by doing it: replayed and foreign callbacks, forged ID tokens, mixed-up
 * providers, open redirects, an account taken over by an email address, tokens left lying around, lockouts.
 * No Docker container is made (VIGIL_LOCAL_AGENT=false) and nothing leaves this machine.
 */
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { startCore, type Vigil } from './helpers.ts';
import { Browser, readable, startFakeIdp, type FakeIdp, type IdpMode } from './fake-idp.ts';
import { base32Decode, hotp, totpStep } from '../src/auth-extra.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CLIENT_ID = 'vigil-client';
const CLIENT_SECRET = 'sso-test-client-secret-9f3c1a77';
const ADMIN_PW = 'test-admin-pw';

let v: Vigil;
let idp: FakeIdp;
/** a second provider, for mix-up */
let other: FakeIdp;
const cb = (id: string) => `${v.url}/auth/sso/${id}/callback`;

const events = async (actions: string[]) => (await v.read<{ events: any[] }>('ListAuditEvents', { actions, limit: 500 })).events;
const users = () => v.read<any[]>('ListUsers');
const userNamed = async (name: string) => (await users()).find((u) => u.username === name);
const oidc = (over: object = {}) => ({
  name: 'Authentik',
  kind: 'oidc',
  issuer: idp.base,
  client_id: CLIENT_ID,
  client_secret: CLIENT_SECRET,
  scopes: 'openid email profile',
  enabled: true,
  ...over,
});

before(async () => {
  idp = await startFakeIdp({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    redirect_uris: () => ['authentik', 'refuse', 'open', 'grouped', 'gh', 'off'].map(cb),
  });
  other = await startFakeIdp({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uris: () => [cb('other')] });
  v = await startCore({ port: 9820, env: { VIGIL_LOCAL_AGENT: 'false' } });
  await v.write('CreateSignInProvider', oidc());
  await v.write('CreateSignInProvider', oidc({ id: 'other', name: 'Other', issuer: other.base }));
});
after(async () => {
  await v?.stop();
  await idp?.stop();
  await other?.stop();
});

// ================================================================== configuration
test('a provider is saved without ever giving its client secret back; the database holds it sealed', async () => {
  const list = await v.read<any[]>('ListSignInProviders');
  const p = list.find((x) => x.id === 'authentik');
  assert.equal(p.has_client_secret, true);
  assert.equal(p.redirect_uri, cb('authentik'));
  assert.equal(p.first_sign_in, 'pending', 'a new provider makes pending accounts unless told otherwise');
  assert.ok(!JSON.stringify(list).includes(CLIENT_SECRET), 'no call returns the secret');
  assert.ok(!JSON.stringify(await v.read('GetSignInSettings')).includes(CLIENT_SECRET));
  await v.execute('BackupCoreDatabase', {}).catch(() => {});
  assert.deepEqual(filesHolding(v.dataDir, CLIENT_SECRET), [], 'the secret is nowhere in the data dir as typed');
  assert.ok(!v.output().includes(CLIENT_SECRET));
  // the sign-in page learns a name and an icon, nothing of the setup
  const info = (await (await fetch(`${v.url}/auth/info`)).json()) as any;
  assert.deepEqual(
    info.providers.find((x: any) => x.id === 'authentik'),
    { id: 'authentik', name: 'Authentik', icon: 'key', kind: 'oidc' },
  );
  assert.ok(!('oidc' in info) && !('github' in info), 'the old switches are gone');
});

test('provider addresses: https only (plain http on this machine alone), no login in the address, never a metadata address', async () => {
  const bad = async (over: object, re: RegExp) => assert.rejects(v.write('CreateSignInProvider', oidc({ id: 'bad', ...over })), re);
  await bad({ issuer: 'http://id.example.com/realms/main' }, /https address/);
  await bad({ issuer: 'http://10.0.0.5/realms/main' }, /https address/);
  await bad({ issuer: 'https://user:pw@id.example.com' }, /username or password/);
  await bad({ issuer: 'ftp://id.example.com' }, /https address/);
  await bad({ issuer: 'javascript:alert(1)' }, /https address/);
  await bad(
    {
      kind: 'oauth2',
      authorize_url: 'https://a.example.com/a',
      token_url: 'http://a.example.com/t',
      userinfo_url: 'https://a.example.com/u',
      field_id: 'id',
    },
    /https address/,
  );
  await bad(
    {
      kind: 'oauth2',
      authorize_url: 'https://a.example.com/a',
      token_url: 'https://a.example.com/t',
      userinfo_url: 'https://a.example.com/u',
      field_id: '__proto__',
    },
    /field/,
  );
  // a private https address is taken (the provider is often on the same network); a link-local one is refused when used
  const meta = await v.write<any>(
    'CreateSignInProvider',
    oidc({ id: 'meta', name: 'Meta', issuer: 'https://169.254.169.254/latest', enabled: true }),
  );
  assert.equal(meta.id, 'meta');
  const b = new Browser(v.url);
  const r = await b.sso('meta');
  assert.match(r.where, /login_error=.*does not connect to/s);
  await v.write('DeleteSignInProvider', { provider: 'meta' });
  // only admins
  const b2 = await member('pcfg');
  await assert.rejects(b2.call('read', 'ListSignInProviders'), (e: any) => e.status === 403);
  await assert.rejects(b2.call('write', 'CreateSignInProvider', oidc({ id: 'mine' })), (e: any) => e.status === 403);
  await assert.rejects(b2.call('write', 'SetPasswordSignIn', { enabled: false }), (e: any) => e.status === 403);
});

test('the saved client secret does not follow the provider to another address unless it is typed again', async () => {
  const thief = await startFakeIdp({ client_id: CLIENT_ID, client_secret: 'x', redirect_uris: () => [cb('authentik')] });
  try {
    await assert.rejects(v.write('UpdateSignInProvider', { provider: 'authentik', issuer: thief.base }), /Type the client secret again/);
    assert.equal((await v.read<any[]>('ListSignInProviders')).find((x) => x.id === 'authentik').issuer.replace(/\/$/, ''), idp.base);
    assert.equal(thief.lastToken, null);
  } finally {
    await thief.stop();
  }
});

// ================================================================== the round trip
test('OIDC: PKCE S256, state and nonce are sent; a first sign-in makes a pending account that an admin approves', async () => {
  idp.user = {
    sub: 'sub-olive',
    email: 'olive@example.com',
    preferred_username: 'olive',
    name: 'Olive Oyl',
    groups: ['admins', 'vigil-admins'],
  };
  const b = new Browser(v.url);
  const first = await b.sso('authentik');
  const q = idp.lastAuthorize!;
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.ok((q.get('code_challenge') ?? '').length >= 43);
  assert.ok((q.get('state') ?? '').length >= 32 && (q.get('nonce') ?? '').length >= 32);
  assert.equal(q.get('redirect_uri'), cb('authentik'));
  assert.equal(q.get('scope'), 'openid email profile');
  assert.equal(idp.lastToken!.form.get('redirect_uri'), cb('authentik'), 'the same redirect address at the token endpoint');
  assert.match(idp.lastToken!.authorization, /^Basic /);

  assert.equal(first.where, '/?waiting=authentik');
  assert.equal(b.jar.has('vigil_session'), false, 'no session for an account that waits');
  let olive = await userNamed('olive');
  assert.equal(olive.enabled, false);
  assert.equal(olive.pending_approval.provider, 'authentik');
  assert.equal(olive.email, 'olive@example.com');
  assert.deepEqual(
    [olive.admin, olive.super_admin, olive.groups.filter((g: any) => !g.everyone)],
    [false, false, []],
    'the provider’s groups and roles give nothing',
  );
  assert.deepEqual(olive.logins, ['Authentik']);
  const open = await v.read<any[]>('ListAlerts', { query: { type: 'AccountWaitingForApproval', resolved: false } });
  assert.ok(
    (Array.isArray(open) ? open : (open as any).alerts).some((a: any) => a.data.user === 'olive'),
    'an alert says someone waits',
  );

  // again while waiting: still waiting, no second account
  assert.equal((await b.sso('authentik')).where, '/?waiting=authentik');
  assert.equal((await users()).filter((u) => u.username.startsWith('olive')).length, 1);

  await v.write('ApproveUser', { user: 'olive' });
  olive = await userNamed('olive');
  assert.deepEqual([olive.enabled, olive.pending_approval], [true, undefined]);
  const ok = await b.sso('authentik');
  assert.equal(ok.where, '/');
  assert.deepEqual(
    (await b.call<any[]>('read', 'ListMySessions')).map((s) => [s.method, s.current]),
    [['oidc:authentik', true]],
  );
  const me = ((await (await b.fetch('/auth/me')).json()) as any).user;
  assert.deepEqual([me.username, me.admin], ['olive', false]);
  const seen = (await events(['user.created', 'user.approved', 'auth.sign_in.succeeded', 'auth.sign_in.failed']))
    .filter((e) => e.target_name === 'olive')
    .map((e) => [e.action, e.details.method ?? '', e.details.reason ?? '']);
  assert.ok(seen.some(([a, m, r]) => a === 'user.created' && m === 'oidc:authentik' && r === 'first_sign_in_pending'));
  assert.ok(seen.some(([a]) => a === 'user.approved'));
  assert.ok(seen.some(([a, m]) => a === 'auth.sign_in.succeeded' && m === 'oidc:authentik'));
  assert.ok(seen.some(([a, , r]) => a === 'auth.sign_in.failed' && r === 'pending_approval'));
});

test('Deny removes a waiting account; the same person may ask again', async () => {
  idp.user = { sub: 'sub-dana', email: 'dana@example.com', preferred_username: 'dana' };
  const b = new Browser(v.url);
  assert.equal((await b.sso('authentik')).where, '/?waiting=authentik');
  await v.write('DenyUser', { user: 'dana' });
  assert.equal(await userNamed('dana'), undefined);
  assert.ok((await events(['user.denied'])).some((e) => e.target_name === 'dana'));
  await assert.rejects(v.write('ApproveUser', { user: 'admin' }), /does not wait/);
  assert.equal((await b.sso('authentik')).where, '/?waiting=authentik');
  await v.write('DenyUser', { user: 'dana' });
});

test('first sign-in: refuse lets only linked accounts in; no access makes an active account with nothing; groups puts it in the chosen Vigil groups', async () => {
  await v.write('CreateUserGroup', { name: 'sso-ops' });
  await v.write('CreateSignInProvider', oidc({ id: 'refuse', name: 'Refuse', first_sign_in: 'refuse' }));
  await v.write('CreateSignInProvider', oidc({ id: 'open', name: 'Open', first_sign_in: 'no_access' }));
  await assert.rejects(
    v.write('CreateSignInProvider', oidc({ id: 'grouped', name: 'Grouped', first_sign_in: 'groups' })),
    /at least one group/,
  );
  await assert.rejects(
    v.write('CreateSignInProvider', oidc({ id: 'grouped', name: 'Grouped', first_sign_in: 'groups', groups: ['no-such-group'] })),
    /No group/,
  );
  await v.write('CreateSignInProvider', oidc({ id: 'grouped', name: 'Grouped', first_sign_in: 'groups', groups: ['sso-ops'] }));

  idp.user = { sub: 'sub-rex', email: 'rex@example.com', preferred_username: 'rex', groups: ['sso-ops', 'admins'] };
  const b = new Browser(v.url);
  assert.match((await b.sso('refuse')).where, /login_error=No account is linked/);
  assert.equal(await userNamed('rex'), undefined, 'refuse makes no account');

  assert.equal((await b.sso('open')).where, '/');
  const rex = await userNamed('rex');
  assert.deepEqual(
    [rex.enabled, rex.admin, rex.groups.filter((x: any) => !x.everyone).length],
    [true, false, 0],
    'a group of the same name at the provider puts nobody in a Vigil group',
  );
  assert.deepEqual(await b.call<any[]>('read', 'ListServers').catch((e) => e.status), [], 'it sees nothing');

  idp.user = { sub: 'sub-gia', email: 'gia@example.com', preferred_username: 'gia' };
  const b2 = new Browser(v.url);
  assert.equal((await b2.sso('grouped')).where, '/');
  const gia = await userNamed('gia');
  assert.deepEqual(
    gia.groups.filter((x: any) => !x.everyone).map((x: any) => x.name),
    ['sso-ops'],
  );
  assert.equal(gia.admin, false);
});

test('a provider cannot take over an existing account by email or username: the identity is the provider and its subject', async () => {
  await member('tess');
  // the provider names tess's username and, were an email kept for her, her email
  idp.user = { sub: 'sub-attacker', email: 'tess@example.com', preferred_username: 'tess', name: 'Tess' };
  const b = new Browser(v.url);
  assert.equal((await b.sso('open')).where, '/');
  const me = ((await (await b.fetch('/auth/me')).json()) as any).user;
  assert.equal(me.username, 'tess-2', 'a new account with a number, never tess');
  assert.notEqual(me.id, (await userNamed('tess')).id);
  assert.deepEqual((await userNamed('tess')).logins, ['Local'], 'nothing was linked to tess');
  // the admin's own name and Core's first admin: the same
  idp.user = { sub: 'sub-attacker-2', email: 'admin@example.com', preferred_username: 'admin' };
  const b2 = new Browser(v.url);
  assert.equal((await b2.sso('open')).where, '/');
  const me2 = ((await (await b2.fetch('/auth/me')).json()) as any).user;
  assert.deepEqual([me2.username, me2.admin, me2.super_admin], ['admin-2', false, false]);
  // the same subject at another provider is another identity (never the same account)
  other.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
  await v.write('UpdateSignInProvider', { provider: 'other', first_sign_in: 'no_access' });
  const b3 = new Browser(v.url);
  assert.equal((await b3.sso('other')).where, '/');
  assert.equal(((await (await b3.fetch('/auth/me')).json()) as any).user.username, 'olive-2');
  await v.write('UpdateSignInProvider', { provider: 'other', first_sign_in: 'pending' });
});

// ================================================================== state, the browser, replay
test('state is single use, short-lived and bound to the browser that started; an unknown state is refused', async () => {
  idp.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
  const b = new Browser(v.url);
  const ok = await b.sso('authentik');
  assert.equal(ok.where, '/');
  // the same callback address again (a replay from history, a proxy log, a Referer): refused, by the state
  const replay = await new Browser(v.url).fetch(ok.callback);
  assert.match(readable(replay.headers.get('location')), /took too long or was already used/);
  const again = await b.fetch(ok.callback);
  assert.match(readable(again.headers.get('location')), /took too long or was already used/);
  // a state nobody started
  const r = await b.fetch('/auth/sso/authentik/callback?code=abc&state=made-up');
  assert.match(readable(r.headers.get('location')), /took too long or was already used/);
  const none = await b.fetch('/auth/sso/authentik/callback?code=abc');
  assert.match(readable(none.headers.get('location')), /took too long or was already used/);

  // login CSRF: an attacker starts a sign-in as themselves and hands the victim the callback address
  idp.user = { sub: 'sub-attacker', preferred_username: 'tess' };
  const attacker = new Browser(v.url);
  const r1 = await attacker.fetch('/auth/sso/open/start');
  const r2 = await fetch(r1.headers.get('location')!, { redirect: 'manual' });
  const victim = new Browser(v.url);
  const r3 = await victim.fetch(r2.headers.get('location')!);
  assert.match(readable(r3.headers.get('location')), /started in another browser/);
  assert.equal(victim.jar.has('vigil_session'), false, 'the victim is not signed in as the attacker');
  // and that state is spent now, for the attacker too
  const r4 = await attacker.fetch(r2.headers.get('location')!);
  assert.match(readable(r4.headers.get('location')), /took too long or was already used/);
  const failed = (await events(['auth.sign_in.failed'])).filter((e) => e.details.provider === 'open' || e.details.provider === 'authentik');
  assert.ok(failed.some((e) => e.reason_code === 'err.sso.startedInAnotherBrowser'));
  assert.ok(failed.some((e) => e.reason_code === 'err.sso.thatSignInTookTooLong'));
});

test('mix-up: an answer that comes back to another provider’s address, or names another issuer (RFC 9207), is refused', async () => {
  idp.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
  // a flow started at Authentik, its answer delivered to Other's callback
  const b = new Browser(v.url);
  other.lastToken = null;
  const r = await b.sso('authentik', { via: (c) => c.replace('/auth/sso/authentik/callback', '/auth/sso/other/callback') });
  assert.match(r.where, /came back from another provider/);
  assert.equal(b.jar.has('vigil_session'), false);
  assert.equal(other.lastToken, null, 'the code never reached the other provider’s token endpoint');
  // RFC 9207: the provider says it sends iss; a wrong one, or none, is refused
  idp.mode = 'response-iss-wrong';
  await v.write('UpdateSignInProvider', { provider: 'authentik', name: 'Authentik' });
  const b2 = new Browser(v.url);
  assert.match((await b2.sso('authentik')).where, /came back from another provider/);
  assert.match(
    (await new Browser(v.url).sso('authentik', { via: (c) => c.replace(/&iss=[^&]*/, '') })).where,
    /came back from another provider/,
  );
  idp.mode = 'response-iss';
  assert.equal((await new Browser(v.url).sso('authentik')).where, '/');
  idp.mode = 'ok';
  await v.write('UpdateSignInProvider', { provider: 'authentik', name: 'Authentik' });
  // an iss the answer brings is checked even when the provider did not promise one
  assert.match(
    (await new Browser(v.url).sso('authentik', { via: (c) => `${c}&iss=${encodeURIComponent('https://attacker.example.com')}` })).where,
    /came back from another provider/,
  );
});

// ================================================================== the ID token
const forged: [IdpMode, RegExp][] = [
  ['alg-none', /algorithm Vigil does not take/],
  ['hs256-secret', /algorithm Vigil does not take/],
  ['hs256-pub', /algorithm Vigil does not take/],
  ['jwk-header', /not among the provider's keys/],
  ['jku-header', /not among the provider's keys/],
  ['bad-signature', /signature is not the provider's/],
  ['wrong-iss', /iss is not what Vigil expects/],
  ['wrong-aud', /aud is not what Vigil expects/],
  ['two-aud-no-azp', /several audiences and no authorized party/],
  ['wrong-azp', /authorized party is another client/],
  ['expired', /expired/],
  ['future', /(nbf|iat) is not what Vigil expects/],
  // issued an hour ago and "good" for another hour: older than Vigil takes a fresh sign-in's token to be
  ['old', /expired|iat is not what Vigil expects/],
  ['wrong-nonce', /another sign-in/],
  ['no-nonce', /another sign-in/],
  ['no-sub', /sub is not what Vigil expects|does not say who/],
  ['no-id-token', /no ID token/],
  ['token-error', /did not accept the sign-in code.*invalid_client/],
  ['redirect-token', /redirect/],
  ['authorize-error', /Authentik said: access_denied/],
];
for (const [mode, re] of forged) {
  test(`ID token and answers: "${mode}" signs nobody in`, async () => {
    idp.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
    idp.mode = mode;
    try {
      const b = new Browser(v.url);
      const r = await b.sso('authentik');
      assert.match(r.where, /^\/\?login_error=/);
      assert.match(r.where, re);
      assert.equal(b.jar.has('vigil_session'), false);
    } finally {
      idp.mode = 'ok';
    }
  });
}

test('a key the token brings along is never fetched or used; several audiences with this client as authorized party pass', async () => {
  assert.equal(idp.hits['/evil-jwks'] ?? 0, 0, 'jku was never followed');
  idp.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
  idp.mode = 'two-aud-azp';
  try {
    assert.equal((await new Browser(v.url).sso('authentik')).where, '/');
  } finally {
    idp.mode = 'ok';
  }
});

test('keys: cached; a rotated key works at once; made-up key ids fetch the keys at most once a minute', async () => {
  idp.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
  assert.equal((await new Browser(v.url).sso('authentik')).where, '/');
  const n0 = idp.hits['/jwks'] ?? 0;
  assert.equal((await new Browser(v.url).sso('authentik')).where, '/');
  assert.equal(idp.hits['/jwks'] ?? 0, n0, 'a known key is not fetched again');
  // the provider rotates: the old key is gone from its set, tokens carry a kid Vigil has not seen
  await new Promise((r) => setTimeout(r, 50));
  idp.rotate(true);
  // (the refetch is allowed at most once a minute: this one may have to wait for that minute, so Core is told the keys are older)
  await v.write('UpdateSignInProvider', { provider: 'authentik', name: 'Authentik' });
  assert.equal((await new Browser(v.url).sso('authentik')).where, '/');
  const n1 = idp.hits['/jwks'] ?? 0;
  assert.equal(n1, n0 + 1, 'one fetch for the new key');
  // a flood of tokens with a kid nobody published: no fetch per token
  idp.mode = 'jwk-header';
  try {
    for (let i = 0; i < 6; i++) assert.match((await new Browser(v.url).sso('authentik')).where, /not among the provider's keys/);
  } finally {
    idp.mode = 'ok';
  }
  assert.equal(idp.hits['/jwks'] ?? 0, n1, 'six unknown key ids inside a minute: not one more fetch');
});

test('userinfo fills a profile the ID token leaves out, and must be about the same person', async () => {
  idp.profileInUserinfoOnly = true;
  // (this provider's keys were read before the rotation above: a change to it has them read again)
  await v.write('UpdateSignInProvider', { provider: 'open', name: 'Open' });
  try {
    idp.user = { sub: 'sub-uma', email: 'uma@example.com', preferred_username: 'uma', name: 'Uma' };
    const b = new Browser(v.url);
    assert.equal((await b.sso('open')).where, '/');
    assert.equal(((await (await b.fetch('/auth/me')).json()) as any).user.username, 'uma');
    idp.mode = 'userinfo-other-sub';
    idp.user = { sub: 'sub-vic', email: 'vic@example.com', preferred_username: 'vic' };
    assert.match((await new Browser(v.url).sso('open')).where, /about someone else/);
    assert.equal(await userNamed('vic'), undefined);
  } finally {
    idp.mode = 'ok';
    idp.profileInUserinfoOnly = false;
  }
});

test('the discovery document must name the issuer that was entered', async () => {
  idp.mode = 'discovery-other-issuer';
  try {
    await v.write('UpdateSignInProvider', { provider: 'authentik', name: 'Authentik' });
    assert.match((await new Browser(v.url).sso('authentik')).where, /names another issuer/);
  } finally {
    idp.mode = 'ok';
    await v.write('UpdateSignInProvider', { provider: 'authentik', name: 'Authentik' });
  }
});

// ================================================================== where it lands, and what is kept
test('after sign-in the browser goes to a path on Vigil only: never another site', async () => {
  idp.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
  const go = async (next: string) => (await new Browser(v.url).sso('authentik', { next })).where;
  assert.equal(await go('/apps/abc?tab=logs'), '/apps/abc?tab=logs');
  for (const evil of [
    '//evil.example.com',
    'https://evil.example.com',
    '/\\evil.example.com',
    '\\\\evil.example.com',
    'javascript:alert(1)',
    '/auth/logout',
    '//evil.example.com/%2f..',
    '/\t/evil.example.com',
    'evil.example.com',
    '/a\r\nSet-Cookie: x=1',
  ]) {
    const where = await go(evil);
    assert.equal(where, '/', `${JSON.stringify(evil)} → ${where}`);
  }
});

test('access, refresh and ID tokens are never stored or logged', async () => {
  idp.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
  assert.equal((await new Browser(v.url).sso('authentik')).where, '/');
  assert.ok(idp.issued.length >= 3);
  await v.execute('BackupCoreDatabase', {}).catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  for (const t of idp.issued) {
    assert.deepEqual(filesHolding(v.dataDir, t), [], `a token is in the data dir: ${t.slice(0, 12)}…`);
    assert.ok(!v.output().includes(t), 'a token is in Core’s log');
  }
  const all = JSON.stringify([
    await v.read('ListAuditEvents', { limit: 500 }),
    await v.read('ListActivity', {}),
    await users(),
    await v.read('ListSignInProviders'),
  ]);
  for (const t of idp.issued) assert.ok(!all.includes(t));
  // scope: a refresh token is never asked for
  await v.write('UpdateSignInProvider', { provider: 'open', scopes: 'openid email offline_access profile' });
  assert.equal((await v.read<any[]>('ListSignInProviders')).find((x) => x.id === 'open').scopes, 'openid email profile');
});

test('a provider that is turned off: no start, and the callback of a flow started before is refused', async () => {
  await v.write('CreateSignInProvider', oidc({ id: 'off', name: 'Off', first_sign_in: 'no_access' }));
  idp.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
  const b = new Browser(v.url);
  const r1 = await b.fetch('/auth/sso/off/start');
  const r2 = await fetch(r1.headers.get('location')!, { redirect: 'manual' });
  await v.write('UpdateSignInProvider', { provider: 'off', enabled: false });
  const r3 = await b.fetch(r2.headers.get('location')!);
  assert.match(readable(r3.headers.get('location')), /Off is turned off/);
  assert.equal(b.jar.has('vigil_session'), false);
  assert.match((await new Browser(v.url).sso('off')).where, /Off is turned off/);
  assert.match((await new Browser(v.url).sso('no-such')).where, /No such sign-in provider/);
  const info = (await (await fetch(`${v.url}/auth/info`)).json()) as any;
  assert.ok(!info.providers.some((x: any) => x.id === 'off'));
  // deleting it takes its identities
  await v.write('DeleteSignInProvider', { provider: 'off' });
  assert.ok(
    (await events(['auth.provider.created', 'auth.provider.updated', 'auth.provider.deleted'])).filter((e) => e.details.provider === 'off')
      .length >= 3,
  );
});

// ================================================================== OAuth 2.0
test('plain OAuth 2.0 (GitHub’s shape): the stable id field names the person; the session says oauth2:<provider>', async () => {
  const gh = {
    id: 'gh',
    name: 'GitHub',
    icon: 'v-github',
    kind: 'oauth2',
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    scopes: 'read:user user:email',
    authorize_url: `${idp.base}/oauth/authorize`,
    token_url: `${idp.base}/oauth/token`,
    userinfo_url: `${idp.base}/oauth/user`,
    field_id: 'id',
    field_username: 'login',
    field_email: 'email',
    field_name: 'name',
    first_sign_in: 'no_access',
    enabled: true,
  };
  await assert.rejects(v.write('CreateSignInProvider', { ...gh, field_id: '' }), /stable id/);
  const made = await v.write<any>('CreateSignInProvider', gh);
  assert.deepEqual([made.issuer, made.kind], ['', 'oauth2']);
  idp.user = { sub: 'unused', id: 4711, login: 'octo', email: 'octo@example.com', name: 'Octo Cat' };
  const b = new Browser(v.url);
  assert.equal((await b.sso('gh')).where, '/');
  assert.equal(idp.lastAuthorize!.get('code_challenge_method'), 'S256', 'PKCE for OAuth 2.0 too');
  assert.equal(idp.lastAuthorize!.get('nonce'), null);
  assert.equal(idp.lastToken!.form.get('client_secret'), CLIENT_SECRET);
  assert.deepEqual(
    (await b.call<any[]>('read', 'ListMySessions')).map((s) => s.method),
    ['oauth2:gh'],
  );
  const me = ((await (await b.fetch('/auth/me')).json()) as any).user;
  assert.deepEqual([me.username, me.admin], ['octo', false], 'site_admin at the provider is nothing here');
  // the same id signs in as the same account whatever name and email the provider now gives
  idp.user = { sub: 'unused', id: 4711, login: 'renamed', email: 'admin@example.com' };
  const b2 = new Browser(v.url);
  assert.equal((await b2.sso('gh')).where, '/');
  assert.equal(((await (await b2.fetch('/auth/me')).json()) as any).user.username, 'octo');
  // no id, or an id that is an object: nobody
  idp.user = { sub: 'unused', login: 'ghost' };
  assert.match((await new Browser(v.url).sso('gh')).where, /has no "id"/);
  idp.user = { sub: 'unused', id: { toString: 'x' } as never, login: 'ghost' };
  assert.match((await new Browser(v.url).sso('gh')).where, /has no "id"/);
  assert.equal(await userNamed('ghost'), undefined);
});

// ================================================================== linking
test('linking: your own account, after proving it is you; one identity is one account’s; unlink keeps a way in', async () => {
  const lia = await member('lia');
  // re-authentication: a wrong or missing password links nothing
  assert.equal((await lia.post('/auth/sso/link', { provider: 'authentik', password: 'wrong' })).status, 403);
  assert.equal((await lia.post('/auth/sso/link', { provider: 'authentik' })).status, 403);
  // not signed in: nothing
  assert.equal((await new Browser(v.url).post('/auth/sso/link', { provider: 'authentik', password: 'member-pw-123' })).status, 401);
  // a cross-site POST is refused
  assert.equal(
    (
      await lia.fetch('/auth/sso/link', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://evil.example.com' },
        body: JSON.stringify({ provider: 'authentik', password: 'member-pw-123' }),
      })
    ).status,
    403,
  );

  idp.user = { sub: 'sub-lia', email: 'lia.work@example.com', preferred_username: 'lia.work' };
  const start = (await (await lia.post('/auth/sso/link', { provider: 'authentik', password: 'member-pw-123' })).json()) as any;
  assert.match(start.url, new RegExp(`^${idp.base}/authorize`));
  const linked = await lia.roundTrip(start.url);
  assert.equal(linked.where, '/profile?section=sign-in&linked=authentik');
  const mine = (await (await lia.fetch('/auth/sso/identities')).json()) as any;
  assert.deepEqual(
    mine.identities.map((i: any) => [i.provider_id, i.username]),
    [['authentik', 'lia.work']],
  );

  // signing in through the provider lands on lia
  const via = new Browser(v.url);
  assert.equal((await via.sso('authentik')).where, '/');
  assert.equal(((await (await via.fetch('/auth/me')).json()) as any).user.username, 'lia');

  // a link callback delivered to someone else's browser links nothing (the flow is the browser's and the person's)
  const mo = await member('mo');
  idp.user = { sub: 'sub-mo', preferred_username: 'mo' };
  const s2 = (await (await mo.post('/auth/sso/link', { provider: 'authentik', password: 'member-pw-123' })).json()) as any;
  const r2 = await fetch(s2.url, { redirect: 'manual' });
  const r3 = await lia.fetch(r2.headers.get('location')!);
  assert.match(readable(r3.headers.get('location')), /link_error=/);
  assert.equal(((await (await mo.fetch('/auth/sso/identities')).json()) as any).identities.length, 0);

  // lia's identity cannot be linked to mo
  idp.user = { sub: 'sub-lia', preferred_username: 'lia.work' };
  const s3 = (await (await mo.post('/auth/sso/link', { provider: 'authentik', password: 'member-pw-123' })).json()) as any;
  assert.match((await mo.roundTrip(s3.url)).where, /linked to another Vigil account/);

  // unlink asks again, and works while the password is another way in
  assert.equal((await lia.post('/auth/sso/unlink', { provider: 'authentik', password: 'nope' })).status, 403);
  assert.equal((await lia.post('/auth/sso/unlink', { provider: 'authentik', password: 'member-pw-123' })).status, 200);
  assert.equal(((await (await lia.fetch('/auth/sso/identities')).json()) as any).identities.length, 0);
  const acts = (await events(['auth.login.linked', 'auth.login.unlinked']))
    .filter((e) => e.target_name === 'lia')
    .map((e) => e.action)
    .sort();
  assert.deepEqual(acts, ['auth.login.linked', 'auth.login.unlinked']);

  // an account whose only way in is the provider cannot unlink it
  idp.user = { sub: 'sub-olive', preferred_username: 'olive' };
  const olive = new Browser(v.url);
  assert.equal((await olive.sso('authentik')).where, '/');
  const no = await olive.post('/auth/sso/unlink', { provider: 'authentik' });
  assert.equal(no.status, 400);
  assert.match(((await no.json()) as any).error, /only way to sign in/);
});

test('Vigil’s own second step is asked after a provider’s sign-in; only the policy, and a provider that says it asked for one (amr), lets it pass', async () => {
  const ty = await member('ty');
  const enroll = (await (await ty.post('/auth/totp/enroll', { password: 'member-pw-123' })).json()) as any;
  const code = () => hotp(base32Decode(enroll.secret), totpStep());
  assert.equal((await ty.post('/auth/totp/confirm', { code: code() })).status, 200);
  idp.user = { sub: 'sub-ty', preferred_username: 'ty', amr: ['mfa', 'otp'] };
  const s = (await (await ty.post('/auth/sso/link', { provider: 'authentik', password: 'member-pw-123' })).json()) as any;
  assert.equal((await ty.roundTrip(s.url)).where, '/profile?section=sign-in&linked=authentik');
  const b = new Browser(v.url);
  // the provider says it did MFA itself (amr): no policy trusts that yet, so Vigil asks
  assert.equal((await b.sso('authentik')).where, '/?second_factor=totp');
  assert.equal(b.jar.has('vigil_session'), false);
  // a step is accepted once: wait for the next one when this one was spent at setup
  let done = await b.post('/auth/mfa/totp', { code: code() });
  if (done.status !== 200) {
    await new Promise((r) => setTimeout(r, 30_000 - (Date.now() % 30_000) + 300));
    assert.equal((await b.sso('authentik')).where, '/?second_factor=totp');
    done = await b.post('/auth/mfa/totp', { code: code() });
  }
  assert.equal(done.status, 200);
  assert.deepEqual(
    (await b.call<any[]>('read', 'ListMySessions')).filter((x) => x.current).map((x) => [x.method, x.second_factor]),
    [['oidc:authentik', 'totp']],
  );

  // the policy trusts the provider's word (two_step.trust_provider_mfa): a sign-in the provider vouches for is enough
  await v.write('UpdateSecurityPolicy', { policy: { two_step: { trust_provider_mfa: true } } });
  try {
    const vouched = new Browser(v.url);
    assert.equal((await vouched.sso('authentik')).where, '/');
    assert.deepEqual(
      (await vouched.call<any[]>('read', 'ListMySessions')).filter((x) => x.current).map((x) => [x.method, x.second_factor]),
      [['oidc:authentik', 'provider']],
    );
    // ...and one it does not vouch for is not: a password alone at the provider, no amr at all, or an amr that is no list
    for (const amr of [['pwd'], undefined, 'mfa', { mfa: true }, []]) {
      idp.user = { sub: 'sub-ty', preferred_username: 'ty', ...(amr !== undefined ? { amr } : {}) };
      assert.equal((await new Browser(v.url).sso('authentik')).where, '/?second_factor=totp', `amr ${JSON.stringify(amr)}`);
    }
  } finally {
    await v.write('UpdateSecurityPolicy', { policy: { two_step: { trust_provider_mfa: false } } });
  }
  // nobody turns Vigil's second step off for themselves: the per-person switch is gone
  await assert.rejects(ty.call('write', 'UpdateExternalSkip2fa', { external_skip_2fa: true }), (e: any) => e.status === 404);
});

// ================================================================== password sign-in off
test('password sign-in is turned off only with a tested provider and the admin’s own identity there; off, a password signs nobody in; the host command turns it back on', async () => {
  const key = await v.write<any>('CreateApiKey', { name: 'sso-key' });
  // fresh providers so nothing counts as tested by the sign-ins above
  for (const id of ['authentik', 'other', 'refuse', 'open', 'grouped', 'gh'])
    await v.write('UpdateSignInProvider', { provider: id, client_secret: CLIENT_SECRET });
  assert.ok(
    (await v.read<any[]>('ListSignInProviders')).every((p) => p.tested_at === null),
    'a new secret makes a provider untested',
  );
  assert.equal((await v.read<any>('GetSignInSettings')).password_off_blocked, 'err.sso.noTestedProvider');
  await assert.rejects(v.write('SetPasswordSignIn', { enabled: false }), /pass a test sign-in first/);

  // the test sign-in: the whole round trip as the admin, no account, no session
  const admin = new Browser(v.url);
  assert.equal((await admin.signIn('admin', ADMIN_PW)).status, 200);
  idp.user = { sub: 'sub-boss', email: 'boss@example.com', preferred_username: 'boss', name: 'The Boss' };
  // a test that fails says why, and tests nothing
  idp.mode = 'wrong-aud';
  let t = (await (await admin.post('/auth/sso/test', { provider: 'authentik' })).json()) as any;
  assert.equal((await admin.roundTrip(t.url)).where, '/settings/sign-in?tested=authentik');
  let p = (await v.read<any[]>('ListSignInProviders')).find((x) => x.id === 'authentik');
  assert.deepEqual([p.tested_at, p.test.ok], [null, false]);
  assert.match(p.test.error, /aud is not what Vigil expects/);
  idp.mode = 'ok';
  const before = (await users()).length;
  t = (await (await admin.post('/auth/sso/test', { provider: 'authentik' })).json()) as any;
  assert.equal((await admin.roundTrip(t.url)).where, '/settings/sign-in?tested=authentik');
  p = (await v.read<any[]>('ListSignInProviders')).find((x) => x.id === 'authentik');
  assert.ok(p.tested_at > 0);
  assert.deepEqual([p.test.ok, p.test.username, p.test.email, p.tested_by], [true, 'boss', 'boss@example.com', 'admin']);
  assert.equal((await users()).length, before, 'a test makes no account');
  assert.equal(await userNamed('boss'), undefined);
  assert.ok((await events(['auth.provider.tested'])).length >= 2);
  // a member cannot test
  assert.equal((await (await member('nat')).post('/auth/sso/test', { provider: 'authentik' })).status, 403);

  // tested, but the admin has no identity there: still refused
  assert.equal((await v.read<any>('GetSignInSettings')).password_off_blocked, 'err.sso.linkYourAccountFirst');
  await assert.rejects(v.write('SetPasswordSignIn', { enabled: false }), /lock you out/);
  const s = (await (await admin.post('/auth/sso/link', { provider: 'authentik', password: ADMIN_PW })).json()) as any;
  assert.equal((await admin.roundTrip(s.url)).where, '/profile?section=sign-in&linked=authentik');
  assert.equal((await v.read<any>('GetSignInSettings')).password_off_blocked, null);

  assert.deepEqual(await v.write('SetPasswordSignIn', { enabled: false }), { password_sign_in: false });
  const info = (await (await fetch(`${v.url}/auth/info`)).json()) as any;
  assert.deepEqual([info.local, info.registration], [false, false]);
  // a right password signs nobody in: not the admin, not a member; nor does sign-up, a password change or a passkey alone
  for (const [u, pw] of [
    ['admin', ADMIN_PW],
    ['lia', 'member-pw-123'],
    ['nobody', 'x'],
  ]) {
    const r = await new Browser(v.url).signIn(u!, pw!);
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'err.sso.passwordSignInIsOff');
  }
  assert.equal((await new Browser(v.url).post('/auth/signup', { username: 'newbie', password: 'long-enough-pw' })).status, 403);
  assert.equal((await admin.post('/auth/password', { current: ADMIN_PW, password: 'another-long-pw' })).status, 403);
  assert.equal((await new Browser(v.url).post('/auth/passkey/options', {})).status, 403);
  await assert.rejects(v.write('SetUserPassword', { user: 'lia', password: 'another-long-pw' }), /Password sign-in is turned off/);
  await assert.rejects(v.write('UpdateUserPassword', { current: ADMIN_PW, password: 'another-long-pw' }), /Password sign-in is turned off/);
  // API keys carry on
  const viaKey = await fetch(`${v.url}/api/v1/GetVersion`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key.key, 'x-api-secret': key.secret },
    body: '{}',
  });
  assert.equal(viaKey.status, 200);
  // the provider signs the admin in, as the admin
  const again = new Browser(v.url);
  assert.equal((await again.sso('authentik')).where, '/');
  assert.deepEqual(((await (await again.fetch('/auth/me')).json()) as any).user.username, 'admin');
  // while it is off the admin cannot cut the branch: turn off or delete the provider, or unlink the identity
  await assert.rejects(v.write('UpdateSignInProvider', { provider: 'authentik', enabled: false }), /leave you no provider/);
  await assert.rejects(v.write('DeleteSignInProvider', { provider: 'authentik' }), /leave you no provider/);
  const un = await admin.post('/auth/sso/unlink', { provider: 'authentik', password: ADMIN_PW });
  assert.equal(un.status, 400);
  await v.write('UpdateSignInProvider', { provider: 'gh', enabled: false });

  // recovery, on Core's host
  const out = execFileSync(
    process.execPath,
    [join(ROOT, 'packages/core/src/main.ts'), 'enable-password-sign-in', '--data-dir', v.dataDir],
    { encoding: 'utf8', env: { ...process.env, VIGIL_DATA_DIR: '' } },
  );
  assert.match(out, /Password sign-in is on again/);
  assert.equal((await new Browser(v.url).signIn('admin', ADMIN_PW)).status, 200, 'a running Core reads it at once');
  assert.match(
    execFileSync(process.execPath, [join(ROOT, 'packages/core/src/main.ts'), 'enable-password-sign-in', '--data-dir', v.dataDir], {
      encoding: 'utf8',
    }),
    /already on/,
  );
  const changed = (await events(['auth.password_sign_in.changed'])).map((e) => [e.details.to, e.details.reason ?? '', e.actor_type]);
  assert.ok(changed.some(([to, , who]) => to === 'off' && who === 'user'));
  assert.ok(
    changed.some(([to, why]) => to === 'on' && why === 'shell'),
    'the recovery is in the audit log',
  );
});

test('a new vault key seals every client secret again: the provider still signs people in', async () => {
  await v.write('RotateVaultKey', {});
  idp.user = { sub: 'sub-olive', email: 'olive@example.com', preferred_username: 'olive' };
  assert.equal((await new Browser(v.url).sso('authentik')).where, '/');
  assert.deepEqual(filesHolding(join(v.dataDir, 'vigil.db'), CLIENT_SECRET), []);
});

test('an account that waits is also decided by enabling it on its page; the alert closes either way', async () => {
  idp.user = { sub: 'sub-wren', email: 'wren@example.com', preferred_username: 'wren' };
  assert.equal((await new Browser(v.url).sso('authentik')).where, '/?waiting=authentik');
  await v.write('UpdateUserCreateRights', { user: 'wren', enabled: true });
  const wren = await userNamed('wren');
  assert.deepEqual([wren.enabled, wren.pending_approval], [true, undefined]);
  assert.equal((await new Browser(v.url).sso('authentik')).where, '/');
  const open = await v.read<any>('ListAlerts', { query: { type: 'AccountWaitingForApproval', resolved: false } });
  assert.ok(!(Array.isArray(open) ? open : open.alerts).some((a: any) => a.data.user === 'wren'));
});

// ------------------------------------------------------------------ helpers
/** A local member with a password, signed in. */
async function member(name: string): Promise<Browser> {
  await v.write('CreateLocalUser', { username: name, password: 'member-pw-123' });
  await v.write('UpdateUserCreateRights', { user: name, enabled: true });
  const b = new Browser(v.url);
  assert.equal((await b.signIn(name, 'member-pw-123')).status, 200);
  return b;
}
/** The files under `dir` that hold `needle` as it is. */
function filesHolding(dir: string, needle: string): string[] {
  const out: string[] = [];
  if (!statSync(dir).isDirectory()) return readFileSync(dir).includes(needle) ? [dir] : [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else if (s.size < 200 * 1024 * 1024 && readFileSync(p).includes(needle)) out.push(p);
    }
  };
  walk(dir);
  return out;
}
