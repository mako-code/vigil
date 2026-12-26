/**
 * The API's names: every call answers by its name, in its kind; the calls on one thing name it by its word
 * (`UpdateApp { app }`, `SetUserPassword { user }`, `RenameTag { tag }`…); a workflow's steps and an alerter's alert
 * types hold only names Vigil knows. Run on its own Core; nothing on the dind is made (no app is deployed).
 */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { ALERT_TYPES } from '@vigil/shared';
import { startCore, type Vigil } from './helpers.ts';

const P = 'cmp-fn-';
let v: Vigil;
before(async () => {
  v = await startCore({});
});
after(async () => {
  await v?.stop();
});

test('GetCoreInfo returns the fields advertised to API clients', async () => {
  const response = await fetch(`${v.url}/openapi.json`);
  assert.equal(response.status, 200);
  const doc = (await response.json()) as {
    components: { schemas: { CoreInfoResult: { properties: Record<string, unknown>; required: string[] } } };
  };
  const schema = doc.components.schemas.CoreInfoResult;
  const info = await v.read('GetCoreInfo');
  assert.equal(typeof info.agent_image, 'string');
  assert.ok(info.agent_image.endsWith(`:${info.version}`));
  assert.deepEqual(
    schema.required.filter((key) => !(key in info)),
    [],
  );
  assert.deepEqual(
    Object.keys(info).filter((key) => !(key in schema.properties)),
    [],
  );
});

test('each call answers by its name, in its kind; an unknown name is not found', async () => {
  const doc = (await (await fetch(`${v.url}/openapi.json`)).json()) as { paths: Record<string, { post: { tags: string[] } }> };
  const has = (kind: string, name: string) => !!doc.paths[`/api/v1/${name}`]?.post.tags.includes(kind);
  for (const n of [
    'ListContainers',
    'ListImages',
    'ListImageHistory',
    'ListNetworks',
    'ListVolumes',
    'InspectContainer',
    'InspectImage',
    'InspectNetwork',
    'InspectVolume',
    'BrowseVolume',
    'ReadVolumeFile',
    'GetVolumeUsage',
    'GetAgentInformation',
    'ListAllContainers',
    'ListAppDeployHistory',
    'GetSandboxStats',
    'ListGitAccounts',
    'GetGitAccount',
    'ListRegistryAccounts',
    'ListGitAccountsFromConfig',
    'ListRegistryAccountsFromConfig',
    'GetWebhookUrls',
  ])
    assert.ok(has('read', n), `read ${n}`);
  for (const n of [
    'WriteVolumeFile',
    'CreateVolumeFolder',
    'MoveVolumeFile',
    'DeleteVolumeFile',
    'CreateGitAccount',
    'UpdateRegistryAccount',
  ])
    assert.ok(has('write', n), `write ${n}`);
  for (const n of ['RollbackApp', 'SaveToBlueprint']) assert.ok(has('execute', n), `execute ${n}`);
  // a name Vigil does not have answers 404
  const r = await v.fetch('/api/v1/NoSuchCall', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 404);
});

test("the calls on one resource name it by its type's word; `id` is not one of their params", async () => {
  const s = await v.write('CreateApp', { name: `${P}web`, config: { server_id: 'local', compose: 'services: {}\n' } });
  await v.write('UpdateApp', { app: `${P}web`, config: { verify_s: 5 } });
  assert.equal((await v.read('GetApp', { app: s.id })).config.verify_s, 5);
  // the dispatcher names the param it misses (params.ts)
  await assert.rejects(v.write('UpdateApp', { id: s.id, config: { verify_s: 6 } }), /400: app is required/);
  await assert.rejects(v.read('GetApp', { id: s.id }), /400: app is required/);
  const copy = await v.write('CopyApp', { app: s.id, name: `${P}web-2` });
  const renamed = await v.write('RenameApp', { app: copy.id, name: `${P}web-3` });
  assert.equal(renamed.name, `${P}web-3`);
  // a config field that is not one is refused by name
  await assert.rejects(v.write('UpdateApp', { app: s.id, config: { verify_secs: 5 } }), /verify_secs/);
  await v.write('DeleteApp', { app: renamed.id });
  await v.write('DeleteApp', { app: s.id });
  const d = await v.write('CreateApp', {
    name: `${P}api`,
    config: {
      server_id: 'local',
      source: 'image',
      service: { image: 'nginx:1.27', stop_timeout_s: 3 },
      registry_account: '',
      scan_block_severity: 'CRITICAL',
    },
  });
  assert.equal(d.config.service.stop_timeout_s, 3);
  assert.equal(d.config.scan_block_severity, 'CRITICAL');
  // GetWebhookUrls takes the target
  const urls = await v.read('GetWebhookUrls', { target: { type: 'App', id: d.id } });
  assert.match(urls.providers.github.deploy, /\/listener\/github\/app\//);
  await assert.rejects(v.read('GetWebhookUrls', { type: 'App', id: d.id }), /400/);
  await v.write('DeleteApp', { app: d.id });
});

test('users, groups, tags and service users are named by their own word', async () => {
  const u = await v.write('CreateLocalUser', { username: `${P}ada`, password: 'cmp-fn-password-1' });
  await v.write('SetUserPassword', { user: `${P}ada`, password: 'cmp-fn-password-2' });
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: true });
  await assert.rejects(v.write('UpdateUserAdmin', { user_id: u.id, admin: false }), /400: user is required/);
  const g = await v.write('CreateUserGroup', { name: `${P}ops` });
  await v.write('RenameUserGroup', { user_group: g.id, name: `${P}ops-2` });
  assert.equal((await v.read('GetUserGroup', { user_group: `${P}ops-2` })).id, g.id);
  await v.write('DeleteUserGroup', { user_group: `${P}ops-2` });
  await v.write('CreateTag', { name: `${P}prod` });
  await v.write('RenameTag', { tag: `${P}prod`, name: `${P}production` });
  assert.equal((await v.read('GetTag', { tag: `${P}production` })).name, `${P}production`);
  await v.write('DeleteTag', { tag: `${P}production` });
  const su = await v.write('CreateServiceUser', { username: `${P}ci` });
  await v.write('UpdateServiceUserDescription', { user: su.username, description: 'the CI' });
  const k = await v.write('CreateApiKeyForServiceUser', { user: su.username, name: 'ci' });
  assert.ok(k.key);
  assert.equal((await v.read('ListApiKeysForServiceUser', { user: su.username })).length, 1);
  await v.write('DeleteUser', { user: su.username });
  await v.write('DeleteUser', { user: u.id });
});

test('a workflow step calls only an execution Vigil has; an unknown name is refused by name', async () => {
  const stage = (call: string) => ({ steps: [{ kind: 'call', name: 'one', call, params: {} }] });
  await assert.rejects(
    v.write('CreateWorkflow', { name: `${P}p1`, config: stage('DeployStak') }),
    /400.*DeployStak is not an execution Vigil knows/,
  );
  const p = await v.write('CreateWorkflow', { name: `${P}p1`, config: stage('RollbackApp') });
  await assert.rejects(v.write('UpdateWorkflow', { workflow: p.id, config: stage('Nope') }), /Nope is not an execution Vigil knows/);
  // PullImage and CreateContainer are executions without EXECUTIONS meta: still executions
  await v.write('UpdateWorkflow', { workflow: p.id, config: stage('PullImage') });
  await v.write('DeleteWorkflow', { workflow: p.id });
});

test('an alerter takes only alert types Vigil raises; None is not one', async () => {
  const types = await v.read<string[]>('ListAlertTypes');
  assert.ok(!types.includes('None'));
  assert.deepEqual(types, [...ALERT_TYPES]);
  const endpoint = { type: 'Custom', params: { url: 'https://hooks.example.com/cmp-fn' } };
  await assert.rejects(
    v.write('CreateNotificationChannel', {
      name: `${P}a1`,
      config: { endpoint, alert_types: ['AppStateChange', 'AppStateChnage', 'None'] },
    }),
    /400.*AppStateChnage, None are not alert types/,
  );
  const a = await v.write('CreateNotificationChannel', {
    name: `${P}a1`,
    config: { enabled: false, endpoint, alert_types: ['AppStateChange'] },
  });
  assert.deepEqual(a.config.alert_types, ['AppStateChange']);
  await assert.rejects(
    v.write('UpdateNotificationChannel', { channel: a.id, config: { alert_types: ['ServerVersion'] } }),
    /ServerVersion is not an alert type/,
  );
  await v.write('DeleteNotificationChannel', { channel: a.id });
});

test('the public API reference negotiates compression and revalidates unchanged content', async () => {
  const request = (encoding: string, tag?: string) =>
    fetch(v.url + '/openapi.json', {
      headers: {
        'Accept-Encoding': encoding,
        ...(tag ? { 'If-None-Match': tag } : {}),
      },
    });
  const first = await request('identity');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-encoding'), null);
  const original = await first.text();
  assert.ok(JSON.parse(original).openapi);
  const tag = first.headers.get('etag');
  assert.ok(tag?.startsWith('W/"'));
  assert.equal(first.headers.get('cache-control'), 'no-cache');
  assert.match(first.headers.get('vary') ?? '', /Accept-Encoding/i);

  await Promise.all(
    ['br', 'gzip', 'br', 'gzip'].map(async (encoding) => {
      const compressed = await request(encoding);
      assert.equal(compressed.status, 200);
      assert.equal(compressed.headers.get('content-encoding'), encoding);
      assert.equal(compressed.headers.get('etag'), tag);
      assert.ok(Number(compressed.headers.get('content-length')) < Buffer.byteLength(original));
      assert.equal(await compressed.text(), original);
    }),
  );

  for (const [encoding, choice] of [
    ['br;q=0,gzip', 'gzip'],
    ['gzip;q=0.2,br;q=0.9', 'br'],
    ['gzip;q=0,br;q=0', null],
  ] as const) {
    const changed = await request(encoding, '"stale"');
    assert.equal(changed.headers.get('content-encoding'), choice);
    assert.equal(await changed.text(), original);
  }
  for (const match of ['*', tag!, `"stale", ${tag!.slice(2)}`]) {
    const res = await request('gzip', match);
    assert.equal(res.status, 304);
    assert.equal(res.headers.get('etag'), tag);
    assert.equal(await res.text(), '');
  }
  const unacceptable = await request('identity;q=0, *;q=0');
  assert.equal(unacceptable.status, 406);
  assert.equal(await unacceptable.text(), '');
});
