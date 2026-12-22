/**
 * What the Secrets pages read beyond the secret manager's own calls (secrets-manager.test.ts): the most a person may do
 * somewhere in each environment (`may` on ListSecretEnvironments: what the pages offer them), and a secret's runs
 * (ListActivity `mentions`: the Activity whose words name its key, as a whole word, and only those the person may see).
 * No Docker needed.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { RUN, startCore, type Vigil } from './helpers.ts';

let v: Vigil;
type Client = Pick<Vigil, 'read' | 'write'>;
let mia: Client;
let miaId = '';

before(async () => {
  v = await startCore({});
  await v.as(`sui-mia-${RUN}`, 'mia-password-1');
  miaId = (await v.read<any[]>('ListUsers', {})).find((u) => u.username === `sui-mia-${RUN}`).id;
  await v.write('UpdateUserCreateRights', { user: miaId, enabled: true });
  mia = await v.as(`sui-mia-${RUN}`, 'mia-password-1');
  for (const name of ['Staging', 'Production']) await v.write('CreateSecretEnvironment', { name, protected: name === 'Production' });
});
after(async () => {
  await v?.stop();
});

const may = async (c: Client) =>
  Object.fromEntries((await c.read<{ environments: any[] }>('ListSecretEnvironments')).environments.map((e) => [e.slug, e.may]));

test('an admin may write and reveal in every environment', async () => {
  const m = await may(v);
  for (const slug of ['base', 'staging', 'production']) assert.deepEqual(m[slug], { level: 'Manage', reveal: true }, slug);
});

test('everyone may use the unprotected environments (the default grant), never a protected one', async () => {
  const m = await may(mia);
  assert.equal(m.base.level, 'Operate');
  assert.equal(m.staging.level, 'Operate');
  assert.equal(m.base.reveal, false);
  // `*` never reaches a protected environment
  assert.equal(m.production.level, 'None');
});

test('a key for chosen resources may use what its person may, and changes nothing', async () => {
  const app = await v.write<any>('CreateApp', { name: `sui-app-${RUN}`, config: { server_id: 'local', compose: 'services: {}\n' } });
  const k = await v.write<any>('CreateApiKey', { name: 'sui key', access: 'Manage', resources: [{ type: 'App', id: app.id }] });
  const read = async (name: string) =>
    (
      await fetch(`${v.url}/api/v1/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
        body: '{}',
      })
    ).json() as any;
  const m = Object.fromEntries((await read('ListSecretEnvironments')).environments.map((e: any) => [e.slug, e.may]));
  assert.deepEqual(
    [m.base, m.staging, m.production.level],
    [{ level: 'Operate', reveal: false }, { level: 'Operate', reveal: false }, 'None'],
  );
  await v.write('DeleteApp', { app: app.id });
});

test('a grant that names a folder of an environment counts for that environment, Reveal with it', async () => {
  await v.write('SetSecretGrant', { subject: { type: 'User', id: miaId }, pattern: 'production:/shop/**', level: 'Manage', reveal: true });
  const m = await may(mia);
  assert.deepEqual(m.production, { level: 'Manage', reveal: true });
  // and only there
  assert.equal(m.staging.reveal, false);
  const g = (await v.read<any[]>('ListSecretGrants')).find((x) => x.pattern === 'production:/shop/**');
  await v.write('DeleteSecretGrant', { id: g.id });
  assert.equal((await may(mia)).production.level, 'None');
});

test("a secret's runs: the Activity that name its key as a whole word, for whoever may see them", async () => {
  await v.write('CreateSecret', { path: '/shop', name: 'TOKEN', value: 'sui-one-1' });
  await v.write('CreateSecret', { path: '/shop', name: 'TOKEN_2', value: 'sui-two-2' });
  await v.write('SetSecrets', { env: 'staging', changes: [{ path: '/shop', name: 'TOKEN', value: 'sui-one-staging' }], source: 'api' });
  const all = await v.read<{ secrets: unknown[] }>('ListStoredSecrets');
  assert.deepEqual(await v.read('CountStoredSecrets'), { total: all.secrets.length });
  const runs = await v.read<any[]>('ListActivity', { mentions: '/shop/TOKEN', limit: 50 });
  assert.ok(runs.length >= 2, `${runs.length} runs`);
  // never the one of /shop/TOKEN_2 (the key is a prefix of it)
  const words = await Promise.all(
    runs.map((u) => v.read<any>('GetRun', { id: u.id }).then((x) => x.logs.map((l: any) => l.stdout).join(' '))),
  );
  assert.ok(
    words.every((w) => /\/shop\/TOKEN(?![A-Za-z0-9_.-])/.test(w)),
    words.join(' | '),
  );
  assert.ok(!words.some((w) => w.includes('/shop/TOKEN_2')), 'a run of /shop/TOKEN_2 is among them');
  const two = await v.read<any[]>('ListActivity', { mentions: '/shop/TOKEN_2', limit: 50 });
  assert.equal(two.length, 1);
  // a list never carries what they said
  assert.ok(runs.every((u) => u.logs.every((l: any) => l.stdout === '')));
  // a member sees no System Update, however it is asked for
  assert.equal((await mia.read<any[]>('ListActivity', { mentions: '/shop/TOKEN', limit: 50 })).length, 0);
});
