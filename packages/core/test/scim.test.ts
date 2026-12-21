/**
 * SCIM 2.0 at /scim/v2 (scim.ts), against a running Core, with the requests Okta and Microsoft Entra ID send
 * (scim-fixtures.ts). What must hold: a token that is good for provisioning and nothing else; deprovisioning that
 * ends sessions and keys at once and never deletes; the super admin and an admin's own decision out of the provider's
 * reach; and no way for a provider to touch a group, a role or a permission: those are Vigil's.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import type { AuditEvent } from '@vigil/shared';
import { Browser } from './fake-oidc.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { entra, okta } from './scim-fixtures.ts';

const P = `pol-${RUN}`;
const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let v: Vigil;
let token = '';
let conn = '';

interface Answer {
  status: number;
  body: any;
  type: string;
  headers: Headers;
}
async function scim(
  method: string,
  path: string,
  body?: unknown,
  o: { token?: string | null; headers?: Record<string, string> } = {},
): Promise<Answer> {
  const t = o.token === undefined ? token : o.token;
  const r = await fetch(`${v.url}/scim/v2${path}`, {
    method,
    headers: {
      ...(t ? { authorization: `Bearer ${t}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/scim+json' } : {}),
      ...o.headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null, type: r.headers.get('content-type') ?? '', headers: r.headers };
}
const events = async (prefix: string) =>
  (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { groups: ['scim'], limit: 200 })).events
    .filter((e) => e.action.startsWith(prefix))
    .reverse();
const keyGet = (k: { key: string; secret: string }) =>
  fetch(`${v.url}/api/v1/GetVersion`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
    body: '{}',
  }).then((r) => r.status);
/** a person with a password, signed in, with an API key and an open socket */
async function local(username: string) {
  const password = `Hs6-scim-person-${Math.random().toString(36).slice(2, 8)}!`;
  const made = await v.write('CreateLocalUser', { username, password });
  const b = new Browser(v.url);
  assert.equal((await b.login(username, password)).status, 200);
  const key = await b.call('CreateApiKey', { name: `${username}-key` });
  const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: b.cookie(), origin: v.url } });
  const closed = new Promise<number>((r) => ws.on('close', (c) => r(c)));
  await new Promise<void>((r) => ws.on('message', (m) => JSON.parse(String(m)).t === 'hello' && r()));
  return { id: made.id as string, b, key: key as { key: string; secret: string }, closed, password };
}

before(async () => {
  v = await startCore({ port: 9803, env: { VIGIL_LOCAL_AGENT: 'false' } });
  // the directory of this install: it manages every account (a connection reaches only what it made unless an admin says so)
  const made = await v.write('CreateScimConnection', { name: `${P}-okta`, manage_all: true });
  token = made.token;
  conn = made.connection.id;
});
after(async () => {
  await v?.stop();
});

test('a connection: its token is shown once and kept as a hash; the address and the discovery documents answer', async () => {
  assert.match(token, /^vscim_[\w-]{40,}$/);
  const listed = await v.read('ListScimConnections');
  assert.equal(listed.base_url, `${v.url}/scim/v2`);
  assert.deepEqual(
    listed.connections.map((c: any) => [c.name, c.token_hint, c.users]),
    [[`${P}-okta`, token.slice(0, 10), 0]],
  );
  assert.ok(!JSON.stringify(listed).includes(token));
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
  const rows = JSON.stringify(db.prepare('SELECT * FROM scim_connections').all());
  db.close();
  assert.ok(!rows.includes(token) && !rows.includes(token.slice(12)), 'the token is nowhere in the database');
  await assert.rejects(v.write('CreateScimConnection', { name: `${P}-okta` }), /409/);
  const cfg = await scim('GET', '/ServiceProviderConfig');
  assert.deepEqual(
    [cfg.status, cfg.type.split(';')[0], cfg.body.patch.supported, cfg.body.bulk.supported, cfg.body.filter.maxResults],
    [200, 'application/scim+json', true, false, 200],
  );
  const types = await scim('GET', '/ResourceTypes');
  // users only: there is no Group resource to find
  assert.deepEqual(
    types.body.Resources.map((t: any) => [t.id, t.endpoint]),
    [['User', '/Users']],
  );
  assert.deepEqual(
    (await scim('GET', '/Schemas')).body.Resources.map((s: any) => s.name),
    ['User'],
  );
  assert.equal((await scim('GET', '/ResourceTypes/Group')).status, 404);
  assert.equal((await scim('GET', `/Schemas/${USER}`)).body.attributes.find((a: any) => a.name === 'userName').required, true);
  assert.equal((await scim('GET', '/Nothing')).status, 404);
  assert.deepEqual(
    (await events('scim.token.created')).map((e) => [e.actor_name, e.target_name]),
    [['admin', `${P}-okta`]],
  );
});

test('a SCIM token is good at /scim/v2 and nowhere else; nothing else is good at /scim/v2', async () => {
  const bearer = { authorization: `Bearer ${token}` };
  const J = { 'content-type': 'application/json' };
  // the API, by every way a credential is carried
  assert.equal(
    (await fetch(`${v.url}/api/v1/GetVersion`, { method: 'POST', headers: { ...J, ...bearer }, body: '{}' })).status,
    401,
    'the token as a bearer',
  );
  assert.equal(
    (await fetch(`${v.url}/api/v1/ListUsers`, { method: 'POST', headers: { ...J, 'x-api-key': token, 'x-api-secret': token }, body: '{}' }))
      .status,
    401,
  );
  assert.equal(
    (await fetch(`${v.url}/api/v1/ListUsers`, { method: 'POST', headers: { ...J, cookie: `vigil_session=${token}` }, body: '{}' })).status,
    401,
  );
  assert.deepEqual(await fetch(`${v.url}/auth/me`, { headers: bearer }).then((r) => r.json()), { user: null });
  // MCP, downloads, a terminal command, the socket
  assert.equal(
    (
      await fetch(`${v.url}/mcp`, {
        method: 'POST',
        headers: { ...J, ...bearer, accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      })
    ).status,
    401,
  );
  assert.equal((await fetch(`${v.url}/audit-export/audit-x.csv`, { headers: bearer })).status, 401);
  assert.equal(
    (await fetch(`${v.url}/terminal/run`, { method: 'POST', headers: { ...J, ...bearer }, body: '{"command":"id"}' })).status,
    401,
  );
  assert.equal((await fetch(`${v.url}/volume-data/backup/download?id=x`, { headers: bearer })).status, 401);
  const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { 'x-api-key': token, 'x-api-secret': token } });
  assert.equal(
    await new Promise<number | undefined>(
      (r) => (ws.on('unexpected-response', (_q, res) => r(res.statusCode)), ws.on('open', () => r(200)), ws.on('error', () => {})),
    ),
    401,
  );
  // the other way round: an admin's session, and an admin's whole API key, are nobody at /scim/v2
  const k = await v.write('CreateApiKey', { name: `${P}-admin-key` });
  const others: Record<string, string>[] = [
    { cookie: v.cookie },
    { 'x-api-key': k.key, 'x-api-secret': k.secret },
    { authorization: `Bearer ${v.cookie.split('=')[1]}` },
    { authorization: `Bearer ${k.key}:${k.secret}` },
    { authorization: `Basic ${Buffer.from(`${k.key}:${k.secret}`).toString('base64')}` },
  ];
  for (const headers of others) {
    const r = await scim('GET', '/Users', undefined, { token: null, headers });
    assert.deepEqual([r.status, r.body.schemas, r.body.status], [401, [ERROR], '401'], JSON.stringify(Object.keys(headers)));
  }
  assert.equal((await scim('GET', '/Users', undefined, { token: null })).headers.get('www-authenticate'), 'Bearer realm="vigil-scim"');
  assert.equal((await scim('GET', '/Users', undefined, { token: `${token}x` })).status, 401);
  const denied = await events('scim.request.denied');
  assert.ok(denied.length >= 1 && denied.every((e) => e.outcome === 'denied'), 'said in the audit log (once a minute for an address)');
  assert.ok(!JSON.stringify(denied).includes(token));
});

test('Okta: find, create, read, push a profile, deactivate; a provisioned account has no password and waits for single sign-on', async () => {
  const name = `${P}.okta.user@okta.local`;
  const none = await scim('GET', okta.findUser(name));
  assert.deepEqual([none.status, none.body.totalResults, none.body.Resources, none.body.startIndex], [200, 0, [], 1]);
  const made = await scim('POST', '/Users', okta.createUser(name, { given: 'Olga', family: 'Okta' }));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual(
    [
      made.body.userName,
      made.body.active,
      made.body.externalId,
      made.body.name.givenName,
      made.body.emails[0].value,
      made.body.displayName,
      made.body.meta.resourceType,
    ],
    [name, true, '00ujl29u0le5T6Aj10h7', 'Olga', name, 'Olga Okta', 'User'],
  );
  assert.equal(made.body.meta.location, `${v.url}/scim/v2/Users/${made.body.id}`);
  assert.ok(!('password' in made.body));
  const id = made.body.id as string;
  // in Vigil: enabled (the directory vouches), marked as the connection's, and with no password to sign in with
  const u = await v.read('FindUser', { user: name });
  assert.deepEqual([u.enabled, u.managed_by, u.has_password, u.display_name, u.email], [true, `scim:${conn}`, false, 'Olga Okta', name]);
  assert.equal((await new Browser(v.url).login(name, '1mz050nq')).status, 401, 'the password Okta sent was not kept');
  // found now, read by id, and a second create is a conflict
  assert.deepEqual(
    (await scim('GET', okta.findUser(name))).body.Resources.map((r: any) => r.id),
    [id],
  );
  assert.deepEqual((await scim('GET', okta.findUser(name.toUpperCase()))).body.totalResults, 1, 'userName matches whatever its case');
  assert.equal((await scim('GET', `/Users/${id}`)).body.userName, name);
  const dup = await scim('POST', '/Users', okta.createUser(name));
  assert.deepEqual([dup.status, dup.body.scimType], [409, 'uniqueness']);
  // a profile push
  const put = await scim('PUT', `/Users/${id}`, okta.putUser(id, name, { given: 'Olga', family: 'Renamed' }));
  assert.deepEqual([put.status, put.body.name.familyName, put.body.displayName, put.body.active], [200, 'Renamed', 'Olga Renamed', true]);
  // deactivated in Okta, and activated again there
  const off = await scim('PATCH', `/Users/${id}`, okta.deactivate);
  assert.deepEqual([off.status, off.body.active], [200, false]);
  assert.equal((await v.read('FindUser', { user: name })).enabled, false);
  assert.deepEqual(
    [(await scim('PATCH', `/Users/${id}`, okta.reactivate)).body.active, (await v.read('FindUser', { user: name })).enabled],
    [true, true],
    'what the directory turned off, the directory turns on',
  );
  assert.deepEqual(
    (await events('scim.user')).filter((e) => e.target_id === id).map((e) => [e.action, e.actor_type, e.actor_name]),
    [
      ['scim.user.created', 'scim', `${P}-okta`],
      ['scim.user.updated', 'scim', `${P}-okta`],
      ['scim.user.deactivated', 'scim', `${P}-okta`],
      ['scim.user.updated', 'scim', `${P}-okta`],
    ],
  );
});

test('deprovisioning ends access at once: the account Okta matched loses its session, its socket and its API key', async () => {
  const name = `${P}-leaver`;
  const person = await local(name);
  // Okta finds the account that was here before it, and from then manages it
  const found = await scim('GET', okta.findUser(name));
  assert.equal(found.body.totalResults, 1);
  const id = found.body.Resources[0].id as string;
  assert.equal(id, person.id);
  assert.equal(await keyGet(person.key), 200);
  const t0 = Date.now();
  const off = await scim('PATCH', `/Users/${id}`, okta.deactivate);
  assert.deepEqual([off.status, off.body.active], [200, false]);
  assert.equal(
    await Promise.race([person.closed, sleep(1500).then(() => -1)]),
    4401,
    `the socket closed ${Date.now() - t0} ms after the PATCH`,
  );
  assert.equal((await person.b.post('/api/v1/ListApps')).status, 401);
  assert.equal(await keyGet(person.key), 401);
  assert.equal((await person.b.login(name, person.password)).status, 403);
  const u = await v.read('FindUser', { user: name });
  assert.deepEqual([u.enabled, u.managed_by], [false, `scim:${conn}`]);
  // back in the directory: the account signs in again, the key stays off until someone turns it on
  await scim('PATCH', `/Users/${id}`, okta.reactivate);
  assert.equal((await person.b.login(name, person.password)).status, 200);
  assert.equal(await keyGet(person.key), 401);
});

test('Entra: its capitals, its string booleans and its extra schemas are read; DELETE deactivates and hides, never deletes', async () => {
  const name = `${P}_entra_ab6490ee@contoso.example`;
  const ext = '0a21f0f2-8d2a-4f8e-bf98-7363c4aed4ef';
  assert.equal((await scim('GET', entra.findUser(name))).body.totalResults, 0);
  const made = await scim('POST', '/Users', entra.createUser(name, ext));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id as string;
  assert.deepEqual(
    [made.body.externalId, made.body.name.formatted, made.body.emails[0].value],
    [ext, 'givenName familyName', `${name.split('@')[0]}@testuser.com`],
  );
  assert.deepEqual(
    (await scim('GET', entra.findByExternalId(ext))).body.Resources.map((r: any) => r.id),
    [id],
  );
  // "Replace", a filtered email path, an enterprise attribute and a title Vigil does not keep
  const up = await scim('PATCH', `/Users/${id}`, entra.updateUser);
  assert.deepEqual([up.status, up.body.emails[0].value, up.body.name.familyName], [200, 'updatedEmail@microsoft.com', 'updatedFamilyName']);
  // "False" is false
  const off = await scim('PATCH', `/Users/${id}`, entra.disable);
  assert.deepEqual([off.status, off.body.active], [200, false]);
  assert.equal((await scim('PATCH', `/Users/${id}`, entra.enable)).body.active, true);
  assert.equal(
    (
      await scim('PATCH', `/Users/${id}`, {
        schemas: entra.disable.schemas,
        Operations: [{ op: 'Replace', path: 'active', value: 'maybe' }],
      })
    ).status,
    400,
  );
  // the person holds something when the directory deletes them
  const password = 'Gd3-entra-person-pw!';
  await v.write('SetUserPassword', { user: id, password });
  const b = new Browser(v.url);
  assert.equal((await b.login(name, password)).status, 200);
  await b.call('CreateWorkflow', { name: `${P}-entra-job` });
  assert.equal((await scim('DELETE', `/Users/${id}`)).status, 204);
  // gone for the provider...
  assert.equal((await scim('GET', `/Users/${id}`)).status, 404);
  assert.equal((await scim('GET', entra.findUser(name))).body.totalResults, 0);
  assert.equal((await scim('DELETE', `/Users/${id}`)).status, 404);
  // ...and still an account in Vigil: deactivated, signed out, holding what it held, for an admin to hand on
  const u = await v.read('FindUser', { user: name });
  assert.deepEqual([u.enabled, u.id], [false, id]);
  assert.equal((await b.post('/api/v1/ListApps')).status, 401);
  assert.deepEqual(
    (await v.read('ListUserHoldings', { user: id })).resources.map((r: any) => r.name),
    [`${P}-entra-job`],
  );
  // the directory makes the same person again: the same account comes back, with what it held
  const again = await scim('POST', '/Users', entra.createUser(name, ext));
  assert.deepEqual([again.status, again.body.id, again.body.active], [201, id, true]);
  assert.deepEqual(
    (await events('scim.user')).filter((e) => e.target_id === id).map((e) => e.action),
    ['scim.user.created', 'scim.user.updated', 'scim.user.deactivated', 'scim.user.updated', 'scim.user.deleted', 'scim.user.created'],
  );
  // the deactivation itself is the account's own event, by the connection
  const disabled = (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: ['user.disabled'], limit: 50 })).events.filter(
    (e) => e.target_id === id,
  );
  assert.deepEqual(
    disabled.map((e) => [e.actor_type, e.actor_name]),
    [
      ['scim', `${P}-okta`],
      ['scim', `${P}-okta`],
    ],
  );
});

test("the provider cannot remove the last admin or the super admin, and does not undo an admin's deactivation", async () => {
  const sup = (await scim('GET', okta.findUser('admin'))).body.Resources[0];
  assert.equal(sup.userName, 'admin');
  for (const [method, body] of [
    ['PATCH', okta.deactivate],
    ['PATCH', entra.disable],
    ['PUT', okta.putUser(sup.id, 'admin', { given: 'A', family: 'B', active: false })],
    ['DELETE', undefined],
  ] as const) {
    const r = await scim(method, `/Users/${sup.id}`, body);
    assert.deepEqual([r.status, r.body.schemas, r.body.scimType], [409, [ERROR], 'mutability'], `${method} on the super admin`);
    assert.match(r.body.detail, /super admin/);
  }
  const me = await v.read('GetUser');
  assert.deepEqual([me.enabled, me.super_admin], [true, true]);
  assert.equal((await v.read<any[]>('ListUsers')).length > 0, true, "the admin's own session is untouched");
  // another admin is the provider's to deprovision (one admin stays)
  const adm = await local(`${P}-admin2`);
  await v.write('UpdateUserAdmin', { user: adm.id, admin: true });
  assert.equal((await scim('PATCH', `/Users/${adm.id}`, okta.deactivate)).body.active, false);
  // an admin deactivated someone in Vigil (an incident): the directory's next push does not bring them back
  const held = await local(`${P}-contained`);
  await scim('PATCH', `/Users/${held.id}`, {
    schemas: okta.deactivate.schemas,
    Operations: [{ op: 'replace', value: { displayName: 'Contained Person' } }],
  });
  await v.write('DeactivateUser', { user: held.id, reason: 'incident 42' });
  const back = await scim('PATCH', `/Users/${held.id}`, okta.reactivate);
  assert.deepEqual([back.status, back.body.scimType], [409, 'mutability']);
  assert.match(back.body.detail, /deactivated in Vigil by an admin/);
  assert.equal((await scim('PATCH', `/Users/${held.id}`, entra.enable)).status, 409);
  // a whole-profile push says active: true as it always does: taken without the flag
  const put = await scim(
    'PUT',
    `/Users/${held.id}`,
    okta.putUser(held.id, `${P}-contained`, { given: 'Still', family: 'Contained', active: true }),
  );
  assert.deepEqual([put.status, put.body.active, put.body.name.familyName], [200, false, 'Contained']);
  assert.equal((await v.read('FindUser', { user: held.id })).enabled, false);
  assert.equal((await held.b.login(`${P}-contained`, held.password)).status, 403);
  // service users are not the directory's
  const bot = await v.write('CreateServiceUser', { username: `${P}-svc` });
  assert.equal((await scim('GET', `/Users/${bot.id}`)).status, 404);
  assert.equal((await scim('GET', okta.findUser(`${P}-svc`))).body.totalResults, 0);
  assert.equal((await scim('POST', '/Users', okta.createUser(`${P}-svc`))).status, 409);
});

test('no groups: a provider changes no group, role or permission; what a person may do is decided in Vigil alone', async () => {
  const ann = await local(`${P}-ann`);
  // a group and a role of Vigil's own, with ann in neither
  const own = await v.write('CreateUserGroup', { name: `${P}-deployers` });
  const proc = await v.write('CreateWorkflow', { name: `${P}-scim-job` });
  const role = await v.write('CreateRole', {
    name: `${P}-scim-runners`,
    targets: [{ resource_type: 'Workflow', resource_id: proc.id, level: 'Operate', specific: [] }],
  });
  await v.write('BindRole', { role: role.id, user_target: { type: 'UserGroup', id: own.id } });
  const level = async () => (await ann.b.call('GetPermission', { target: { type: 'Workflow', id: proc.id } })).level;
  assert.equal(await level(), 'None');
  // every way a provider pushes groups: there is no such endpoint
  for (const [method, path, body] of [
    ['GET', '/Groups', undefined],
    ['GET', okta.findGroup(`${P}-deployers`), undefined],
    ['POST', '/Groups', okta.createGroup(`${P}-deployers`)],
    ['POST', '/Groups', okta.createGroup(`${P} New From Okta`)],
    ['GET', `/Groups/${own.id}`, undefined],
    ['PUT', `/Groups/${own.id}`, { displayName: 'taken', members: [{ value: ann.id }] }],
    ['PATCH', `/Groups/${own.id}`, { Operations: [{ op: 'add', path: 'members', value: [{ value: ann.id }] }] }],
    ['DELETE', `/Groups/${own.id}`, undefined],
  ] as const) {
    const r = await scim(method, path, body);
    assert.deepEqual([r.status, r.body.schemas], [404, [ERROR]], `${method} ${path}`);
  }
  // nor does a user resource carry groups, roles or an admin flag in: what it sends of them is passed over
  const made = await scim('POST', '/Users', {
    ...okta.createUser(`${P}-wants-more`),
    groups: [{ value: own.id }],
    roles: [{ value: 'admin' }],
    admin: true,
    super_admin: true,
    entitlements: [{ value: 'admin' }],
  });
  assert.equal(made.status, 201);
  assert.ok(!('groups' in made.body) && !('roles' in made.body));
  const u = await v.read('FindUser', { user: made.body.id });
  assert.deepEqual([u.admin, u.super_admin, u.groups, u.roles, u.capabilities], [false, false, [], [], []]);
  await scim('PATCH', `/Users/${ann.id}`, {
    Operations: [
      { op: 'add', path: 'groups', value: [{ value: own.id }] },
      { op: 'replace', path: 'roles', value: [{ value: role.id }] },
      { op: 'replace', value: { admin: true, groups: [{ value: own.id }] } },
    ],
  });
  assert.deepEqual((await v.read('GetUserGroup', { user_group: own.id })).users, [], 'the group is as it was');
  assert.equal(
    (await v.read<any[]>('ListUserGroups')).some((g) => g.name === `${P} New From Okta`),
    false,
  );
  assert.deepEqual([await level(), (await v.read('FindUser', { user: ann.id })).admin], ['None', false]);
  // an admin puts ann in the group, in Vigil: that is what gives the role
  await v.write('AddUserToUserGroup', { user_group: own.id, user: ann.id });
  assert.equal(await level(), 'Operate');
});

test('filters, pages and what is not supported', async () => {
  const all = await scim('GET', '/Users');
  assert.ok(
    all.body.totalResults >= 5 && all.body.Resources.length === all.body.totalResults && all.body.itemsPerPage === all.body.totalResults,
  );
  const page = await scim('GET', '/Users?startIndex=2&count=2');
  assert.deepEqual(
    [page.body.startIndex, page.body.itemsPerPage, page.body.Resources.length, page.body.totalResults],
    [2, 2, 2, all.body.totalResults],
  );
  assert.deepEqual(
    page.body.Resources.map((r: any) => r.id),
    all.body.Resources.slice(1, 3).map((r: any) => r.id),
  );
  assert.deepEqual(
    [(await scim('GET', '/Users?count=0')).body.Resources, (await scim('GET', '/Users?count=0')).body.totalResults],
    [[], all.body.totalResults],
  );
  assert.equal((await scim('GET', '/Users?startIndex=9999')).body.Resources.length, 0);
  assert.equal((await scim('GET', '/Users?count=100000')).body.Resources.length <= 200, true);
  for (const bad of [
    'userName co "adm"',
    'userName eq "a" or userName eq "b"',
    'nickName eq "x"',
    'userName eq admin',
    'meta.created gt "2020"',
  ]) {
    const r = await scim('GET', `/Users?filter=${encodeURIComponent(bad)}`);
    assert.deepEqual([r.status, r.body.scimType], [400, 'invalidFilter'], bad);
  }
  assert.equal(
    (await scim('GET', `/Users?filter=${encodeURIComponent('urn:ietf:params:scim:schemas:core:2.0:User:userName eq "admin"')}`)).body
      .totalResults,
    1,
  );
  // a body that is no JSON object, an unknown operation
  assert.equal((await scim('POST', '/Users', [1, 2])).status, 400);
  assert.equal((await scim('POST', '/Users', { schemas: [USER] })).status, 400);
  assert.equal((await scim('POST', '/Users', { schemas: [USER], userName: 'not a name!' })).status, 400);
  const u = (await scim('GET', okta.findUser('admin'))).body.Resources[0];
  assert.equal((await scim('PATCH', `/Users/${u.id}`, { Operations: [{ op: 'move', path: 'userName', value: 'x' }] })).status, 400);
  assert.equal((await scim('PATCH', `/Users/${u.id}`, { Operations: 'replace' })).status, 400);
  // a name that is someone else's
  assert.deepEqual(
    (await scim('PATCH', `/Users/${u.id}`, { Operations: [{ op: 'replace', path: 'userName', value: `${P}-ann` }] })).body.scimType,
    'uniqueness',
  );
  // two connections see the same accounts; a deleted one's token is nobody
  const other = await v.write('CreateScimConnection', { name: `${P}-entra`, manage_all: true });
  assert.equal((await scim('GET', okta.findUser('admin'), undefined, { token: other.token })).body.totalResults, 1);
  await v.write('DeleteScimConnection', { id: other.connection.id });
  assert.equal((await scim('GET', '/Users', undefined, { token: other.token })).status, 401);
});

test('wrong tokens from an address wait; a right token is never held up by them; a deleted connection leaves its accounts to Vigil', async () => {
  const wrong = () => scim('GET', '/Users', undefined, { token: `vscim_${'x'.repeat(43)}` });
  // ten wrong ones from an address (those of the tests above count too), then it waits
  const got: number[] = [];
  for (let i = 0; i < 12; i++) got.push((await wrong()).status);
  const first = got.indexOf(429);
  assert.ok(first >= 0 && first <= 10, got.join(' '));
  assert.ok(got.slice(0, first).every((x) => x === 401) && got.slice(first).every((x) => x === 429), got.join(' '));
  assert.equal((await wrong()).headers.get('retry-after'), '60');
  // the provider itself, from the same address, still gets through
  assert.equal((await scim('GET', '/Users?count=1')).status, 200);
  // deleting the connection: the token is dead, and the accounts it managed are Vigil's own from now
  const out = await v.write('DeleteScimConnection', { id: conn });
  assert.ok(out.users >= 3, JSON.stringify(out));
  assert.ok([401, 429].includes((await scim('GET', '/Users')).status));
  assert.equal((await v.read('FindUser', { user: `${P}-leaver` })).managed_by, undefined);
  assert.equal((await v.read('ListScimConnections')).connections.length, 0);
  assert.deepEqual((await events('scim.token.deleted')).map((e) => e.target_name).sort(), [`${P}-entra`, `${P}-okta`].sort());
});
