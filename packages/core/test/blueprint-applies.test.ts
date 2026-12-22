/**
 * What a blueprint says it did, it did: roles alone, a channel for something made in the same apply, ******** in an
 * endpoint, a swarm's servers, an app that names no source, `resources` naming what is applied, and a cancelled apply that
 * changes nothing more. Nothing here needs Docker.
 *
 *   node --test packages/core/test/blueprint-applies.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { unifiedDiff } from '../src/modules/sync.ts';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
before(async () => {
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
  await v.write('CreateServer', { name: 'edge 1', config: { address: 'ws://127.0.0.1:1', enabled: false } });
});
after(() => v?.stop());

const make = (name: string, file_contents: string, config: object = {}) =>
  v.write('CreateBlueprint', { name, config: { file_contents, ...config } });
const plan = async (blueprint: string) => {
  const { info } = await v.write('RefreshBlueprintPlan', { blueprint });
  return {
    error: info.plan_error as string | undefined,
    codes: (info.problems ?? []).map((p: any) => p.code) as string[],
    changes: [...(info.resource_changes ?? []), ...(info.secret_changes ?? []), ...(info.group_changes ?? [])].map(
      (d: any) => `${d.kind} ${d.target.type} ${d.name}${d.changes ? `: ${d.changes.join(', ')}` : ''}`,
    ),
  };
};
const apply = async (blueprint: string, more: object = {}) => {
  const u = await v.run('ApplyBlueprint', { blueprint, ...more });
  assert.ok(u.success, v.logsOf(u));
  return v.logsOf(u);
};
const sleeps = (name: string, ms = 1) =>
  `kind: Workflow\nname: ${name}\nconfig: { steps: [{ call: Sleep, params: { duration_ms: ${ms} } }] }\n`;

test('files that declare only a role apply it', async () => {
  await make('roles', 'kind: Role\nname: deployers\nconfig: { all: { App: { level: Operate, specific: [Logs] } } }\n', {
    manage_user_groups: true,
    script_steps: true,
  });
  assert.deepEqual((await plan('roles')).changes, ['Create Role deployers']);
  assert.match(await apply('roles'), /created role deployers/);
  assert.deepEqual((await plan('roles')).changes, []);
});

test('a channel for a workflow and a blueprint of the same files is for those, by id; one made for a name is put right', async () => {
  const text = `kind: NotificationChannel\nname: ops\nconfig:\n  enabled: false\n  endpoint: { type: Slack, params: { url: "********" } }\n  resources: [{ type: Workflow, id: nightly }]\n---\n${sleeps('nightly')}`;
  await make('channels', text);
  await apply('channels');
  const channel = async () => (await v.read<any[]>('ListNotificationChannelsWithConfig')).find((x) => x.name === 'ops').config;
  const id = (await v.read('GetWorkflow', { workflow: 'nightly' })).id;
  assert.deepEqual((await channel()).resources, [{ type: 'Workflow', id }]);
  assert.equal((await channel()).endpoint.params.url, '', 'there was no address for ******** to keep');
  // ******** keeps the address set since, and is no change by itself
  await v
    .write('UpdateNotificationChannel', {
      notification_channel: 'ops',
      config: { endpoint: { type: 'Slack', params: { url: 'https://hooks.example/a' } } },
    })
    .catch(() =>
      v.write('UpdateNotificationChannel', {
        channel: 'ops',
        config: { endpoint: { type: 'Slack', params: { url: 'https://hooks.example/a' } } },
      }),
    );
  assert.deepEqual((await plan('channels')).changes, []);
  // as Vigil 1.1.3 stored it: the name where the id belongs
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.exec(`UPDATE resources SET config = replace(config, '"id":"${id}"', '"id":"nightly"') WHERE type = 'NotificationChannel'`);
  db.close();
  await v.write('UpdateResourceDetails', { target: { type: 'NotificationChannel', id: 'ops' }, description: 'read again' });
  await v.write('UpdateBlueprint', {
    blueprint: 'channels',
    config: { file_contents: text.replace('name: ops\n', 'name: ops\ndescription: read again\n') },
  });
  assert.deepEqual((await plan('channels')).changes, ['Update NotificationChannel ops: config.resources']);
  await apply('channels');
  assert.deepEqual((await channel()).resources, [{ type: 'Workflow', id }]);
  assert.equal((await channel()).endpoint.params.url, 'https://hooks.example/a');
});

test('a swarm, a step for several apps and a blueprint’s tags are written by name, and read back as no change', async () => {
  const tag = await v.write('CreateTag', { name: 'prod' });
  const s = await v.read('GetServer', { server: 'edge 1' });
  await v.write('CreateSwarm', { name: 'sw', config: { server_ids: [s.id] } });
  const ids: string[] = [];
  for (const name of ['one', 'two']) ids.push((await v.write('CreateApp', { name, config: { server_id: s.id } })).id);
  await v.write('CreateWorkflow', { name: 'both', config: { steps: [{ kind: 'call', call: 'DeployApp', params: { apps: ids } }] } });
  await v.write('CreateBlueprint', { name: 'tagged', config: { repo: 'a/b', only_tags: [tag.id] } });
  const { yaml } = await v.read('ExportAllResources', {});
  for (const id of [...ids, tag.id, s.id]) assert.ok(!yaml.includes(id), `an id stands in the export:\n${yaml}`);
  assert.match(yaml, /apps: \[one, two\]/);
  assert.match(yaml, /only_tags: \[prod\]/);
  await make('everything', yaml, { script_steps: true });
  assert.deepEqual((await plan('everything')).changes, []);
});

test('an app that names no source is made as what it declares; one saved already keeps its own, and is told how to change it', async () => {
  const doc = (config: string) => `kind: App\nname: shop\nconfig: { server: edge 1, ${config} }\n`;
  await make('shop', doc('repo: acme/shop, branch: main'));
  await apply('shop');
  const source = async () => (await v.read('GetApp', { app: 'shop' })).config.source;
  assert.equal(await source(), 'git');
  assert.deepEqual((await plan('shop')).changes, []);
  // as an app Vigil 1.1.3 made from this file: written in Vigil, with nothing to deploy
  await v.write('UpdateApp', { app: 'shop', config: { source: 'vigil' } });
  assert.deepEqual(await plan('shop'), { error: undefined, codes: ['err.sync.sourceKept'], changes: [] });
  await v.write('UpdateBlueprint', { blueprint: 'shop', config: { file_contents: doc('source: git, repo: acme/shop, branch: main') } });
  assert.deepEqual((await plan('shop')).changes, ['Update App shop: config.source']);
  // written in Vigil with a repository kept beside: the export says so, or it would read back as one from git
  await v.write('UpdateApp', { app: 'shop', config: { source: 'vigil', compose: 'services: {}' } });
  const { yaml } = await v.read('ExportResources', { targets: [{ type: 'App', id: 'shop' }] });
  assert.match(yaml, /source: vigil/);
  // a managed blueprint's file that leaves the source out is not given one
  const text = `# ours\n${doc('repo: acme/other')}`.replace('name: shop', 'name: other');
  await make('managed', text, { managed: true, only_tags: ['managed'] });
  await v.write('UpdateBlueprint', {
    blueprint: 'managed',
    config: { file_contents: text.replace('name: other\n', 'name: other\ntags: [managed]\n') },
  });
  await apply('managed');
  await v.write('UpdateApp', { app: 'other', config: { branch: 'dev' } });
  assert.ok((await v.run('SaveToBlueprint', { blueprint: 'managed' })).success);
  const saved = (await v.read('GetBlueprint', { blueprint: 'managed' })).config.file_contents;
  assert.match(saved, /^# ours\n/);
  assert.match(saved, /branch: dev/);
  assert.doesNotMatch(saved, /source/);
});

test('a name filled in as the workflow runs passes the plan, which says so', async () => {
  const text =
    'kind: Workflow\nname: clone\nconfig:\n  inputs: [{ name: app, default: one }]\n  steps:\n    - { call: DeployApp, params: { app: "${{ inputs.app }}" } }\n';
  await make('inputs', text, { script_steps: true });
  assert.deepEqual(await plan('inputs'), { error: undefined, codes: ['err.sync.decidedAsItRuns'], changes: ['Create Workflow clone'] });
  await apply('inputs');
  assert.deepEqual(await plan('inputs'), { error: undefined, codes: [], changes: [] });
});

test('`resources` names what is applied: no secret, group or role, and the run says what it left out', async () => {
  await make('some', `${sleeps('n2')}---\n${sleeps('n3')}---\nkind: Secret\nname: LEVEL\nis_secret: false\nvalue: "1"\n`, {
    include_secrets: true,
  });
  const log = await apply('some', { resources: ['n2'] });
  assert.match(log, /created Workflow n2/);
  assert.match(log, /Left out: 1 resource change, 1 secret change\./);
  assert.deepEqual((await plan('some')).changes, ['Create Workflow n3', 'Create Secret LEVEL']);
});

test('a cancelled apply changes nothing more: what its files leave out is not deleted', async () => {
  const files = Array.from({ length: 600 }, (_, i) => sleeps(`many-${i}`)).join('---\n');
  const tags = (t: string) => t.replace(/^(name: many-\d+)$/gm, '$1\ntags: [many]');
  for (let i = 0; i < 3; i++)
    await v.write('CreateWorkflow', { name: `keep-${i}`, tags: [(await v.write('CreateTag', { name: `many${i}` })).id], config: {} });
  await make('many', tags(files), { delete: true, only_tags: ['many'] });
  await v.write('CreateWorkflow', {
    name: 'left',
    tags: [(await v.read<any[]>('ListTags')).find((t) => t.name === 'many')?.id ?? 'many'],
    config: {},
  });
  await v.write('CreateWorkflow', {
    name: 'applies',
    config: { steps: [{ kind: 'call', call: 'ApplyBlueprint', params: { blueprint: 'many' } }] },
  });
  const u = await v.execute('RunWorkflow', { workflow: 'applies' });
  const made = async () => (await v.read<any[]>('ListWorkflows')).filter((w) => w.name.startsWith('many-')).length;
  while (!(await made())) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await v.read('GetBlueprint', { blueprint: 'many' })).state, 'Applying');
  await v.execute('CancelWorkflowRun', { workflow: 'applies' });
  assert.ok((await v.waitUpdate(u.id)).cancelled);
  assert.ok((await made()) < 600, 'it went on after it was cancelled');
  assert.ok(await v.read('GetWorkflow', { workflow: 'left' }), 'and deleted what the files leave out');
  const [run] = await v.read<any[]>('ListActivity', { operation: 'ApplyBlueprint', limit: 1 });
  assert.ok(run.cancelled);
});

test('a diff is cut where it is too large to match line by line, and says how much is missing', () => {
  const lines = (n: number, t: string) => Array.from({ length: n }, (_, i) => `${t}${i}`);
  const t = Date.now();
  const d = unifiedDiff(['same', ...lines(20_000, 'a'), 'end'].join('\n'), ['same', ...lines(20_000, 'b'), 'end'].join('\n'));
  assert.ok(Date.now() - t < 5000);
  assert.ok(d.split('\n').length < 500);
  assert.match(d, /^@@ cut here: 19800 more lines removed, 19800 more lines added$/m);
  // one changed line in a long text is one changed line
  assert.equal(
    unifiedDiff([...lines(20_000, 'a'), 'x', 'e'].join('\n'), [...lines(20_000, 'a'), 'y', 'e'].join('\n')),
    '--- current\n+++ proposed\n a19998\n a19999\n-x\n+y\n e',
  );
});

test('a group that names somebody without an account applies, is said to, and is no change for good', async () => {
  const text = 'kind: UserGroup\nname: crew\nusers: [ghost, admin]\n';
  const { username } = await v.read('GetUser');
  await make('crew', text.replace('admin', username), { manage_user_groups: true, managed: true });
  await apply('crew');
  assert.deepEqual(await plan('crew'), { error: undefined, codes: ['err.sync.groupNamesMissing'], changes: [] });
  // Commit keeps the name: it is reserved for who comes
  assert.ok((await v.run('SaveToBlueprint', { blueprint: 'crew' })).success);
  assert.match((await v.read('GetBlueprint', { blueprint: 'crew' })).config.file_contents, /users: \[ghost, /);
});
