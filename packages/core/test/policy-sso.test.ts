/**
 * Sign-in providers and the account lifecycle (sign-in.ts `arrive`): an account a provisioning connection made being
 * linked at its person's first sign-in through the provider an admin marked as that directory (and through no other,
 * and to nobody else), and an invitation accepted through a provider. Against a running Core and the stand-in
 * provider (fake-idp.ts). The provider's `amr` and the policy's trust_provider_mfa: sso.test.ts.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Browser, startFakeIdp, type FakeIdp } from './fake-idp.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { okta } from './scim-fixtures.ts';

const P = `pol-${RUN}`;
const CLIENT = { client_id: 'vigil-test', client_secret: 'policy-sso-client-secret' };
let idp: FakeIdp;
let v: Vigil;
let token = '';

const scim = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${v.url}/scim/v2${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};
const me = (b: Browser) =>
  b
    .fetch('/auth/me')
    .then((r) => r.json() as Promise<any>)
    .then((x) => x.user);
const linked = async (id: string) => ((await v.read('FindUser', { user: id })).identities as any[]).map((i) => i.provider_id);

before(async () => {
  v = await startCore({ port: 9804, env: { VIGIL_LOCAL_AGENT: 'false', VIGIL_SIGN_UPS: 'off' } });
  idp = await startFakeIdp({
    ...CLIENT,
    redirect_uris: () => ['directory', 'other', 'gh'].map((id) => `${v.url}/auth/sso/${id}/callback`),
  });
  const oidc = { kind: 'oidc', issuer: idp.base, ...CLIENT, scopes: 'openid email profile', first_sign_in: 'no_access', enabled: true };
  // the directory that provisions: an admin says so, for this provider alone
  await v.write('CreateSignInProvider', { ...oidc, id: 'directory', name: 'Directory', link_provisioned: true });
  await v.write('CreateSignInProvider', { ...oidc, id: 'other', name: 'Other' });
  await v.write('CreateSignInProvider', {
    id: 'gh',
    name: 'GitHub',
    kind: 'oauth2',
    ...CLIENT,
    authorize_url: `${idp.base}/oauth/authorize`,
    token_url: `${idp.base}/oauth/token`,
    userinfo_url: `${idp.base}/oauth/user`,
    field_id: 'id',
    field_username: 'login',
    field_email: 'email',
    first_sign_in: 'no_access',
    enabled: true,
  });
  // it manages every account (an admin said so): the connection that could take one over
  token = (await v.write('CreateScimConnection', { name: `${P}-idp`, manage_all: true })).token;
});
after(async () => {
  await v?.stop();
  await idp?.stop();
});

test("a provisioned account is linked at its person's first sign-in through the directory's provider, to nobody else, and never through another provider", async () => {
  const name = `${P}-prov@example.com`;
  const made = await scim('POST', '/Users', okta.createUser(name, { given: 'Pia', family: 'Provisioned' }));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id as string;
  // GitHub says the same email, and another OIDC provider too: neither is the directory's word. A new account each
  // (named apart), never the provisioned one
  idp.user = { sub: 'x', id: 4711, login: name.split('@')[0]!, email: name };
  const gh = new Browser(v.url);
  assert.equal((await gh.sso('gh')).where, '/');
  assert.notEqual((await me(gh)).id, id);
  idp.user = { sub: 'sub-elsewhere', email: name, preferred_username: name };
  const elsewhere = new Browser(v.url);
  assert.equal((await elsewhere.sso('other')).where, '/');
  assert.notEqual((await me(elsewhere)).id, id);
  assert.deepEqual(await linked(id), [], 'nothing was linked to the provisioned account');
  // a provider cannot be both: OAuth 2.0 never links what was provisioned, whatever is asked
  assert.equal((await v.write('UpdateSignInProvider', { provider: 'gh', link_provisioned: true })).link_provisioned, false);

  // the directory's provider signs the person in: the provisioned account, linked now
  idp.user = { sub: 'sub-pia', email: name, preferred_username: 'pia', groups: ['vigil-users'] };
  const b = new Browser(v.url);
  assert.equal((await b.sso('directory')).where, '/');
  const who = await me(b);
  assert.deepEqual([who.id, who.username], [id, name]);
  assert.deepEqual(await linked(id), ['directory']);
  assert.deepEqual((await v.read('FindUser', { user: id })).logins, ['Directory']);
  // another identity at the provider with the same email does not get the account that is linked already
  idp.user = { sub: 'sub-impostor', email: name, preferred_username: 'impostor' };
  const imp = new Browser(v.url);
  await imp.sso('directory');
  assert.notEqual((await me(imp))?.id, id);
  // an account that is Vigil's own (not provisioned) is never taken by an email or a name: the admin's
  idp.user = { sub: 'sub-wants-admin', email: 'admin@example.com', preferred_username: 'admin', name: 'admin' };
  const wants = new Browser(v.url);
  await wants.sso('directory');
  const got = await me(wants);
  assert.ok(got === null || (got.username !== 'admin' && !got.admin), JSON.stringify(got));
  // a connection (or whoever holds its token) takes an existing account over and sets its email: that buys no sign-in.
  // An admin's, and a member's with a password of their own
  await v.write('CreateLocalUser', { username: `${P}-local`, password: 'Wq5-local-person-pw!' });
  const adminId = (await scim('GET', okta.findUser('admin'))).body.Resources[0].id as string;
  const localId = (await scim('GET', okta.findUser(`${P}-local`))).body.Resources[0].id as string;
  for (const [id2, mail] of [
    [adminId, 'mallory-a@example.com'],
    [localId, 'mallory-l@example.com'],
  ] as const) {
    const r = await scim('PATCH', `/Users/${id2}`, { Operations: [{ op: 'replace', path: 'emails[type eq "work"].value', value: mail }] });
    assert.equal(r.status, 200);
    assert.equal((await v.read('FindUser', { user: id2 })).managed_by?.startsWith('scim:'), true, 'taken over by the connection');
    idp.user = { sub: `sub-${mail}`, email: mail, preferred_username: mail };
    const m = new Browser(v.url);
    await m.sso('directory');
    const as = await me(m);
    assert.ok(as === null || (as.id !== id2 && !as.admin), `${mail} signed in as ${as?.username}`);
    assert.deepEqual(await linked(id2), []);
  }
  // nor is the super admin renamed from the directory
  assert.equal(
    (await scim('PATCH', `/Users/${adminId}`, { Operations: [{ op: 'replace', path: 'userName', value: 'mallory' }] })).status,
    409,
  );
  assert.equal((await v.read('GetUser')).username, 'admin');
  // deprovisioned: the linked person's session ends, and the provider no longer lets them in
  assert.equal((await scim('PATCH', `/Users/${id}`, okta.deactivate)).body.active, false);
  assert.equal((await b.post('/api/v1/ListApps', {})).status, 401);
  idp.user = { sub: 'sub-pia', email: name, preferred_username: 'pia' };
  assert.match((await new Browser(v.url).sso('directory')).where, /login_error=/);
});

test("an invitation accepted through a provider: the invitation's account, linked to the provider, once; a closed sign-up door does not stop it", async () => {
  const group = await v.write('CreateUserGroup', { name: `${P}-sso-team` });
  const inv = await v.write('CreateInvitation', { username: `${P}-ivy`, groups: [group.id] });
  const tok = inv.link.split('/invite/')[1] as string;
  const page = await fetch(`${v.url}/auth/invite/${tok}`).then((r) => r.json() as Promise<any>);
  assert.deepEqual([page.providers.map((x: any) => x.id).sort(), page.local], [['directory', 'gh', 'other'], true]);
  // the provider's own rule would refuse a newcomer: an invitation is vouched for by an admin, and goes through
  await v.write('UpdateSignInProvider', { provider: 'other', first_sign_in: 'refuse' });
  idp.user = { sub: 'sub-ivy', email: 'ivy.somebody@example.com', preferred_username: 'ivy.somebody', groups: ['platform'] };
  assert.match((await new Browser(v.url).sso('other')).where, /No account is linked/, 'without the invitation: refused');
  const b = new Browser(v.url);
  assert.equal((await b.sso('other', { invite: tok })).where, '/');
  const who = await me(b);
  assert.equal(who.username, `${P}-ivy`, "the name the invitation gave, not the provider's");
  const u = await v.read('FindUser', { user: who.id });
  assert.deepEqual(
    [u.enabled, u.logins, u.has_password, u.groups.filter((g: any) => !g.everyone).map((g: any) => g.name)],
    [true, ['Other'], false, [`${P}-sso-team`]],
  );
  // signing in again is the same account
  const again = new Browser(v.url);
  assert.equal((await again.sso('other')).where, '/');
  assert.equal((await me(again)).id, who.id);
  // the link is spent: a second person with it gets nothing
  idp.user = { sub: 'sub-second', email: 'second@example.com', preferred_username: 'second' };
  assert.match((await new Browser(v.url).sso('other', { invite: tok })).where, /login_error=This invitation can no longer be used/);
  assert.equal((await fetch(`${v.url}/auth/invite/${tok}`)).status, 410);
  assert.equal(
    (await v.read<any[]>('ListUsers')).some((x) => x.username === 'second'),
    false,
  );
  // a made-up token is refused before the provider is ever asked
  assert.match(
    (await new Browser(v.url).sso('other', { invite: 'x'.repeat(40) })).where,
    /login_error=This invitation can no longer be used/,
  );
});
