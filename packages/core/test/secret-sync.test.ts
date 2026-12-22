/**
 * Secret syncs against a running Core and a fake GitHub that holds Actions secrets and opens what it is sent, as only
 * GitHub can. Each test is one a naive implementation fails: a permission asked for too early, a value sent in the
 * open or written down, drift not seen, a name removed that Vigil never pushed.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AuditEvent, SecretSyncDetail } from '@vigil/shared';
import { APP_PERMISSIONS } from '../src/modules/github-app.ts';
import { FakeGithub } from './fake-github.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `ssy-${RUN}-`;
const U = RUN.replace(/\W/g, '').toUpperCase();
const ENV = `ssy${RUN.replace(/\W/g, '').toLowerCase()}`;
const REPO = 'acme/shop';
let v: Vigil;
const fake = new FakeGithub();
type Detail = SecretSyncDetail & {
  access: { needed: Record<string, string>; missing: string[]; covered: boolean; settings_url: string };
  run?: { written: string[]; removed: string[]; left: string[] };
};
const everything = (core: Vigil) =>
  readdirSync(core.dataDir)
    .filter((f) => /\.db(-wal)?$/.test(f))
    .map((f) => readFileSync(join(core.dataDir, f)).toString('latin1'))
    .join('\n') + core.output();
const audits = async (action: string) =>
  (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: [action], limit: 200 })).events;
const states = (d: Detail) => Object.fromEntries(d.items.map((i) => [i.name, i.state]));
const set = (name: string, value: string, o: { env?: string; path?: string; is_secret?: boolean } = {}) =>
  v.write('SetSecrets', { env: o.env ?? ENV, changes: [{ path: o.path ?? '/shop', name, value, is_secret: o.is_secret ?? true }] });
const asked = () => fake.tokens.flatMap((t) => Object.keys(t.permissions));
let installation: ReturnType<FakeGithub['install']>;
let manifest: any;

before(async () => {
  await fake.start();
  fake.addRepo(REPO, { 'compose.yaml': 'services: {}\n' });
  fake.addRepo('acme/other', { 'compose.yaml': 'services: {}\n' });
  v = await startCore({ env: { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api, VIGIL_LOCAL_AGENT: 'false' } });
  // the app as Vigil's manifest makes it: its default permissions and nothing more
  manifest = (await v.write('StartGithubAppManifest', { name: 'Vigil sync test', org: 'acme' })).manifest;
  const app = fake.makeApp(manifest, { login: 'acme', type: 'Organization' });
  installation = fake.install({ account: 'acme', selection: 'selected', repos: [REPO] });
  await v.write('RegisterGithubApp', { app_id: app.id, private_key: app.pem, webhook_secret: app.webhook_secret, server_url: fake.base });
  await v.write('CreateSecretEnvironment', { name: `${P}env`, slug: ENV });
  await set(`DB_URL_${U}`, `postgres://shop:pw-${RUN}@db/shop`);
  await set(`API_KEY_${U}`, `key-${RUN}-first`);
  await set(`lower_${U}`, 'a plain one', { is_secret: false });
});
after(async () => {
  await v?.stop();
  await fake.stop();
});

test("with no sync, nothing asks GitHub for more than the app has: not the manifest, not a token, not the app's page", async () => {
  assert.deepEqual(APP_PERMISSIONS, { contents: 'read', metadata: 'read', statuses: 'write' });
  assert.deepEqual(
    Object.keys(manifest.default_permissions).sort(),
    ['contents', 'metadata', 'statuses'],
    "the manifest asks for a sync's permissions",
  );
  assert.equal(/secrets|environments|variables/.test(JSON.stringify(manifest)), false);
  const status = await v.read('GetGithubApp');
  assert.equal(
    /"secrets"|"environments"/.test(JSON.stringify(status.permissions)),
    false,
    "the app's page lists a sync's permissions while no sync is on",
  );
  await v.read('ListGithubAppRepos', {});
  assert.deepEqual(await v.read('ListSecretSyncs'), []);
  assert.equal(
    asked().some((p) => p === 'secrets' || p === 'environments'),
    false,
    "a token was asked for with a sync's permissions while no sync is on",
  );
});

let sync: Detail;
test("a sync is an admin's; making one pushes nothing, and says what it needs when the app lacks it", async () => {
  await v.write('CreateLocalUser', { username: `${P}joe`, password: `joe-Pw-${RUN}-9!x` });
  const joe = await v.as(`${P}joe`, `joe-Pw-${RUN}-9!x`);
  await assert.rejects(joe.read('ListSecretSyncs', {}), /403/);
  await assert.rejects(joe.write('CreateSecretSync', { name: 'x', config: {} }), /403/);
  await assert.rejects(joe.write('ApplySecretSync', { sync: 'x' }), /403/);
  await assert.rejects(
    v.write('CreateSecretSync', { name: `${P}bad`, config: { source: { environment: 'no-such-env' }, dest: { repository: REPO } } }),
    /404/,
  );
  await assert.rejects(
    v.write('CreateSecretSync', { name: `${P}bad`, config: { source: { environment: ENV }, dest: { repository: 'not a repo' } } }),
    /400/,
  );
  await assert.rejects(
    v.write('CreateSecretSync', {
      name: `${P}bad`,
      config: { source: { environment: ENV }, dest: { repository: REPO }, rename: { A: 'GITHUB_TOKEN' } },
    }),
    /400/,
  );

  sync = await v.write<Detail>('CreateSecretSync', {
    name: `${P}shop`,
    config: { source: { environment: ENV, path: '/shop' }, dest: { repository: REPO }, rename: { [`API_KEY_${U}`]: `SHOP_API_KEY_${U}` } },
  });
  assert.deepEqual(states(sync), { [`DB_URL_${U}`]: 'new', [`SHOP_API_KEY_${U}`]: 'new', [`LOWER_${U}`]: 'new' });
  assert.equal(sync.pending, 3);
  assert.deepEqual(fake.secretNames(REPO), [], 'making a sync pushed');
  // the installation has not granted Secrets: the push says what is missing and where to grant it, and sends nothing
  const access = await v.read('GetSecretSyncAccess', { repository: REPO });
  assert.deepEqual([access.needed, access.missing, access.covered], [{ secrets: 'write' }, ['secrets'], true]);
  await assert.rejects(
    v.write('ApplySecretSync', { sync: sync.id }),
    (e: Error) => /409/.test(e.message) && /needs secrets/.test(e.message) && e.message.includes('/permissions'),
  );
  assert.deepEqual(fake.secretNames(REPO), []);
  // a repository the app is not installed on
  const other = await v.write<Detail>('CreateSecretSync', {
    name: `${P}elsewhere`,
    config: { source: { environment: ENV, path: '/shop' }, dest: { repository: 'acme/other' } },
  });
  await assert.rejects(v.write('ApplySecretSync', { sync: other.id }), /not installed on acme\/other/);
  await v.write('DeleteSecretSync', { sync: other.id });
});

test("Apply seals each value to the repository's key: GitHub opens them, and Vigil keeps and says no value", async () => {
  // the owner ticks Secrets: write on the app and accepts it on the installation
  installation.permissions.secrets = 'write';
  const before = fake.tokens.length;
  const done = await v.write<Detail>('ApplySecretSync', { sync: sync.id });
  assert.deepEqual(done.run!.written.sort(), [`DB_URL_${U}`, `LOWER_${U}`, `SHOP_API_KEY_${U}`].sort());
  assert.equal(fake.secretValue(REPO, `DB_URL_${U}`), `postgres://shop:pw-${RUN}@db/shop`);
  assert.equal(fake.secretValue(REPO, `SHOP_API_KEY_${U}`), `key-${RUN}-first`);
  assert.equal(fake.secretValue(REPO, `LOWER_${U}`), 'a plain one');
  assert.deepEqual([...new Set(Object.values(states(done)))], ['in_sync']);
  assert.deepEqual([done.pending, done.drift], [0, 0]);
  // the token: for this repository alone, with Secrets and nothing else
  const minted = fake.tokens.slice(before);
  assert.ok(minted.length >= 1);
  // (one more reads the repository's id, with Metadata: read, which the app has anyway)
  for (const t of minted)
    assert.ok(
      t.repos?.length === 1 &&
        t.repos[0] === REPO &&
        ['{"secrets":"write"}', '{"metadata":"read"}'].includes(JSON.stringify(t.permissions)),
      "a sync's token reaches further than its repository's secrets",
    );
  assert.ok(minted.some((t) => t.permissions.secrets === 'write'));
  // what went over the wire was sealed: the stored box is not the value, and two pushes of one value differ
  const box = fake.secrets.get(REPO)!.get(`DB_URL_${U}`)!.encrypted_value;
  assert.equal(Buffer.from(box, 'base64').toString('latin1').includes('postgres://'), false);
  // never written down: Activity and the audit log name the secrets, the database and the log hold no token
  const pushed = (await audits('secret_sync.pushed')).find((e) => e.details.sync === `${P}shop`)!;
  assert.deepEqual([pushed.details.dest, pushed.details.count, (pushed.details.names as string[]).length], [REPO, 3, 3]);
  const said = JSON.stringify([await v.read('ListActivity', { limit: 100 }), await v.read('ListAuditEvents', { limit: 300 }), done]);
  for (const value of [`pw-${RUN}`, `key-${RUN}-first`])
    assert.equal(said.includes(value), false, `${value} is in Activity, the audit log or the answer`);
  const disk = everything(v);
  for (const t of fake.tokens) assert.equal(disk.includes(t.token), false, 'an installation token was written down');
  // nothing waits: a second Apply writes nothing
  const calls = fake.apiCalls.filter((c) => c.startsWith('PUT ')).length;
  const again = await v.write<Detail>('ApplySecretSync', { sync: sync.id });
  assert.deepEqual(again.run!.written, []);
  assert.equal(fake.apiCalls.filter((c) => c.startsWith('PUT ')).length, calls);
});

test('drift: a value changed in Vigil, one changed on GitHub, one deleted there, one GitHub has that Vigil never pushed', async () => {
  let clock = Date.now() + 60_000;
  fake.secretClock = () => clock;
  await set(`API_KEY_${U}`, `key-${RUN}-second`);
  fake.setSecretByHand(REPO, `DB_URL_${U}`);
  fake.secrets.get(REPO)!.delete(`LOWER_${U}`);
  fake.setSecretByHand(REPO, 'SOMEONE_ELSES');
  // before anyone looks, Vigil knows only its own side
  const stale = await v.read<Detail>('GetSecretSync', { sync: sync.id });
  assert.equal(states(stale)[`SHOP_API_KEY_${U}`], 'changed');
  const d = await v.write<Detail>('CheckSecretSync', { sync: sync.id });
  assert.deepEqual(states(d), {
    [`DB_URL_${U}`]: 'drifted',
    [`SHOP_API_KEY_${U}`]: 'changed',
    [`LOWER_${U}`]: 'missing',
    SOMEONE_ELSES: 'unmanaged',
  });
  assert.deepEqual([d.pending, d.drift], [3, 2]);
  assert.equal((await v.read<any[]>('ListSecretSyncs')).find((s) => s.id === sync.id).drift, 2);
  // Apply one name only, then the rest: GitHub has Vigil's values again, and the stranger is untouched
  clock += 60_000;
  const one = await v.write<Detail>('ApplySecretSync', { sync: sync.id, names: [`LOWER_${U}`] });
  assert.deepEqual(one.run!.written, [`LOWER_${U}`]);
  assert.equal(states(one)[`DB_URL_${U}`], 'drifted');
  const rest = await v.write<Detail>('ApplySecretSync', { sync: sync.id });
  assert.deepEqual(rest.run!.written.sort(), [`DB_URL_${U}`, `SHOP_API_KEY_${U}`].sort());
  assert.equal(fake.secretValue(REPO, `SHOP_API_KEY_${U}`), `key-${RUN}-second`);
  assert.equal(fake.secretValue(REPO, `DB_URL_${U}`), `postgres://shop:pw-${RUN}@db/shop`, 'a secret changed on GitHub was not put back');
  assert.equal(fake.secrets.get(REPO)!.get('SOMEONE_ELSES')!.encrypted_value, '', 'a secret Vigil never pushed was written');
  assert.deepEqual([rest.pending, rest.drift, states(rest).SOMEONE_ELSES], [0, 0, 'unmanaged']);
});

test('prune removes only what Vigil pushed; without it the name is left and said', async () => {
  await v
    .write('DeleteSecret', { path: '/shop', name: `lower_${U}` })
    .catch(() => v.write('SetSecrets', { env: ENV, changes: [{ path: '/shop', name: `lower_${U}`, remove: true }] }));
  const d = await v.write<Detail>('CheckSecretSync', { sync: sync.id });
  assert.equal(states(d)[`LOWER_${U}`], 'removed');
  assert.equal(d.pending, 0, 'a removed name waits though prune is off');
  await v.write('ApplySecretSync', { sync: sync.id });
  assert.ok(fake.secretNames(REPO).includes(`LOWER_${U}`), 'a name was removed without prune');
  const cfg = { source: d.source, dest: d.dest, rename: d.rename, prune: true };
  const pruning = await v.write<Detail>('UpdateSecretSync', { sync: sync.id, config: cfg });
  assert.equal(pruning.pending, 1);
  const done = await v.write<Detail>('ApplySecretSync', { sync: sync.id });
  assert.deepEqual(done.run!.removed, [`LOWER_${U}`]);
  assert.deepEqual(
    fake.secretNames(REPO).sort(),
    [`DB_URL_${U}`, `SHOP_API_KEY_${U}`, 'SOMEONE_ELSES'].sort(),
    'prune removed a secret Vigil never pushed, or left its own',
  );
});

test("a repository's environment: its own permission, its own key, and a clear word when the environment is not there", async () => {
  const env = await v.write<Detail>('CreateSecretSync', {
    name: `${P}prod`,
    config: { source: { environment: ENV, path: '/shop' }, dest: { repository: REPO, environment: 'production' }, prefix: 'PROD_' },
  });
  assert.deepEqual(env.access.needed, { environments: 'write' });
  await assert.rejects(v.write('ApplySecretSync', { sync: env.id }), /needs environments/);
  installation.permissions.environments = 'write';
  await assert.rejects(v.write('ApplySecretSync', { sync: env.id }), /no environment named production/);
  fake.addEnvironment(REPO, 'production');
  const before = fake.tokens.length;
  const done = await v.write<Detail>('ApplySecretSync', { sync: env.id });
  assert.deepEqual(done.run!.written.sort(), [`PROD_API_KEY_${U}`, `PROD_DB_URL_${U}`].sort());
  assert.equal(fake.secretValue(REPO, `PROD_API_KEY_${U}`, 'production'), `key-${RUN}-second`);
  assert.equal(fake.secretValue(REPO, `PROD_API_KEY_${U}`), undefined, "an environment's secret landed in the repository's");
  for (const t of fake.tokens.slice(before)) assert.deepEqual(t.permissions, { environments: 'write' });
  // a name GitHub does not take (Vigil's names may hold a dot) is said, never sent, and holds nothing else up
  await set(`has.dot_${U}`, 'x');
  const odd = await v.write<Detail>('CheckSecretSync', { sync: env.id });
  assert.equal(states(odd)[`PROD_HAS.DOT_${U}`], 'unusable');
  assert.equal(odd.pending, 0);
  const before2 = fake.apiCalls.length;
  await v.write('ApplySecretSync', { sync: env.id });
  assert.equal(
    fake.apiCalls.slice(before2).some((c) => c.startsWith('PUT ')),
    false,
    'a name GitHub does not take was sent',
  );
  // a rename gives it one
  const fixed = await v.write<Detail>('UpdateSecretSync', {
    sync: env.id,
    config: { source: odd.source, dest: odd.dest, prefix: 'PROD_', rename: { [`has.dot_${U}`]: `PROD_HAS_DOT_${U}` } },
  });
  assert.equal(states(fixed)[`PROD_HAS_DOT_${U}`], 'new');
});

test("the last sync removed says that GitHub keeps the app's permission, and where to take it away", async () => {
  const all = await v.read<{ id: string }[]>('ListSecretSyncs');
  assert.ok(all.length >= 2);
  for (const s of all.slice(1)) {
    const r = await v.write<any>('DeleteSecretSync', { sync: s.id });
    assert.deepEqual([r.last, r.permissions_url], [false, undefined], 'said while a sync is left');
  }
  const last = await v.write<any>('DeleteSecretSync', { sync: all[0]!.id });
  assert.equal(last.last, true);
  // the app's own permissions page on GitHub: no API drops a permission, a person does it there
  assert.match(last.permissions_url, /\/settings\/apps\/[^/]+\/permissions$/);
  assert.ok(last.permissions_url.startsWith(fake.base));
});

test('secrets that give one GitHub name are both shown and neither is pushed, whatever was pushed there before', async () => {
  const config = (more: object = {}) => ({
    source: { environment: ENV, path: '/clash', recursive: true },
    dest: { repository: REPO },
    prune: true,
    ...more,
  });
  const put = (path: string, name: string, value: string) => set(`${name}_${U}`, value, { path });
  await put('/clash', 'CL_KEY', 'upper');
  const made = await v.write<Detail>('CreateSecretSync', { name: `${P}clash`, config: config() });
  await v.write('ApplySecretSync', { sync: made.id });
  assert.equal(fake.secretValue(REPO, `CL_KEY_${U}`), 'upper');
  // the same name in capitals, one renamed onto another's, one name in two folders
  await v.write('SetSecrets', { env: ENV, changes: [{ path: '/clash', name: `cl_key_${U}`, value: 'lower' }] });
  await put('/clash', 'CL_STRIPE', 's');
  await put('/clash', 'CL_OTHER', 'o');
  await put('/clash/api', 'CL_TOKEN', 'api-token');
  await put('/clash/web', 'CL_TOKEN', 'web-token');
  await put('/clash/web', 'CL_FINE', 'fine');
  // the folder's own wins over the same name further down, as it always did
  await put('/clash', 'CL_NEAR', 'near');
  await put('/clash/api', 'CL_NEAR', 'far');
  // further down in another folder is not under it
  await put('/clash/api', 'CL_DEEP', 'api');
  await put('/clash/web/admin', 'CL_DEEP', 'admin');
  // under it in each of two folders is
  await put('/clash/web', 'CL_TREE', 'web');
  await put('/clash/web/admin', 'CL_TREE', 'admin');
  const rename = { [`CL_STRIPE_${U}`]: `CL_OTHER_${U}` };
  const d = await v.write<Detail>('UpdateSecretSync', { sync: made.id, config: config({ rename }) });
  const rows = d.items.filter((i) => i.name.startsWith('CL_')).map((i) => [i.name, i.source, i.state, i.clashes_with ?? []]);
  const pair = (gh: string, a: string, b: string) => [
    [`${gh}_${U}`, a, 'clash', [b]],
    [`${gh}_${U}`, b, 'clash', [a]],
  ];
  const sorted = (l: unknown[]) => l.map((x) => JSON.stringify(x)).sort();
  assert.deepEqual(
    sorted(rows),
    sorted([
      ...pair('CL_KEY', `/clash/CL_KEY_${U}`, `/clash/cl_key_${U}`),
      ...pair('CL_OTHER', `/clash/CL_OTHER_${U}`, `/clash/CL_STRIPE_${U}`),
      ...pair('CL_TOKEN', `/clash/api/CL_TOKEN_${U}`, `/clash/web/CL_TOKEN_${U}`),
      ...pair('CL_DEEP', `/clash/api/CL_DEEP_${U}`, `/clash/web/admin/CL_DEEP_${U}`),
      [`CL_TREE_${U}`, `/clash/web/CL_TREE_${U}`, 'new', []],
      [`CL_TREE_${U}`, `/clash/web/admin/CL_TREE_${U}`, 'covered', [`/clash/web/CL_TREE_${U}`]],
      [`CL_FINE_${U}`, `/clash/web/CL_FINE_${U}`, 'new', []],
      [`CL_NEAR_${U}`, `/clash/CL_NEAR_${U}`, 'new', []],
      [`CL_NEAR_${U}`, `/clash/api/CL_NEAR_${U}`, 'covered', [`/clash/CL_NEAR_${U}`]],
    ]),
  );
  assert.equal(d.pending, 3);
  const done = await v.write<Detail>('ApplySecretSync', { sync: made.id });
  assert.deepEqual(
    [[...done.run!.written].sort(), done.run!.removed],
    [[`CL_FINE_${U}`, `CL_NEAR_${U}`, `CL_TREE_${U}`], []],
    'and nothing pushed before is taken away',
  );
  assert.equal(fake.secretValue(REPO, `CL_NEAR_${U}`), 'near');
  assert.equal(fake.secretValue(REPO, `CL_KEY_${U}`), 'upper');
  await v.write('DeleteSecretSync', { sync: made.id });
});
