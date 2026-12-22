/**
 * Syncs in YAML, end to end on a real Core: a sync written in the app plans and applies YAML documents; problems name
 * file:line:col in plain words; a secret without a value keeps its stored one; an export read back plans
 * nothing (the round trip); PlanBlueprintFiles needs View on the sync, never applies and shows a reader only what
 * they may read; a managed git sync of several files commits back into the file that declares each resource, keeping
 * its comments, a new resource in its own file and a deleted one's document removed; ApplyBlueprint at a commit.
 *
 * No Docker needed: workflows, secrets, user groups and roles only. Names start fmt-.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { secretValue, startCore, storedSecrets } from './helpers.ts';
import { gitHost } from './git-http.ts';

const git = await gitHost();
const v = await startCore({ port: 9600, approveSignUps: true });
after(async () => {
  await v.stop();
  await git.close();
});

const sleepProc = (name: string, ms: number, extra = '') =>
  `kind: Workflow\nname: ${name}\n${extra}config:\n  steps:\n    - { name: Nap, call: Sleep, params: { duration_ms: ${ms} } }\n`;
const bare = (repo: string) => join(git.root, `${repo}.git`);
/** a file of the repository's branch head, read from the bare repository on disk (never over the test's own server) */
const show = (repo: string, path: string) => execFileSync('git', ['--git-dir', bare(repo), 'show', `HEAD:${path}`], { encoding: 'utf8' });
const lsTree = (repo: string) =>
  execFileSync('git', ['--git-dir', bare(repo), 'ls-tree', '-r', '--name-only', 'HEAD'], { encoding: 'utf8' })
    .trim()
    .split('\n');
const head = (repo: string) => execFileSync('git', ['--git-dir', bare(repo), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

test('a sync written in the app plans and applies YAML, then has nothing left to do', async () => {
  const text = [
    '# the fleet, as YAML',
    sleepProc('fmt-ui-proc', 5, 'description: "1.10"\ntags: [fmt]\n'),
    '---\nkind: Secret\nname: FMT_REGION\nis_secret: false\nvalue: 0800\ndescription: Where it runs',
    '---\nx-base: &b { level: View }\nkind: UserGroup\nname: fmt-ops\nall:\n  Server: *b\n',
    '---\nkind: Role\nname: fmt-deployers\nconfig:\n  all: { Workflow: { level: Operate } }\n  bindings: { groups: [fmt-ops] }\n',
  ].join('\n');
  const s = await v.write('CreateBlueprint', {
    name: 'fmt-ui',
    config: { script_steps: true, file_contents: text, include_secrets: true, manage_user_groups: true },
  });
  const r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(r.info.plan_error, undefined, r.info.plan_error);
  assert.deepEqual(
    r.info.resource_changes.map((d: any) => `${d.kind} ${d.name}`),
    ['Create fmt-ui-proc'],
  );
  assert.equal(r.info.resource_changes[0].file, 'vigil.yaml');
  assert.equal(r.info.resource_changes[0].line, 2);
  assert.deepEqual(
    r.info.secret_changes.map((d: any) => `${d.kind} ${d.name}`),
    ['Create FMT_REGION'],
  );
  assert.deepEqual(r.info.group_changes.map((d: any) => `${d.kind} ${d.target.type} ${d.name}`).sort(), [
    'Create Role fmt-deployers',
    'Create UserGroup fmt-ops',
  ]);
  assert.match(r.info.resource_changes[0].proposed, /^kind: Workflow\nname: fmt-ui-proc\n/);
  const run = await v.run('ApplyBlueprint', { blueprint: s.id });
  assert.ok(run.success, v.logsOf(run));
  const p = await v.read('GetWorkflow', { workflow: 'fmt-ui-proc' });
  // strings stay as written where the schema has text: the description 1.10 and the value 0800
  assert.equal(p.description, '1.10');
  assert.equal(await secretValue(v, 'FMT_REGION'), '0800');
  const g = (await v.read('ListUserGroups')).find((x: any) => x.name === 'fmt-ops');
  assert.ok(g, 'the group was not made');
  // the role, bound to the group the same run made
  const role = (await v.read<any>('ListRoles')).find((x: any) => x.name === 'fmt-deployers');
  assert.ok(role, 'the role was not made');
  const again = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(
    again.info.resource_changes.length + again.info.secret_changes.length + again.info.group_changes.length,
    0,
    JSON.stringify(again.info),
  );
});

test('a blueprint whose files fail to plan is Failed with no changes-waiting alert; changes that wait open it, a failed plan closes it', async () => {
  const pending = async (id: string) =>
    (await v.read<any[]>('ListAlerts', { query: { type: 'BlueprintChangesPending', target: { type: 'Blueprint', id }, resolved: false } }))
      .length;
  const bad = `kind: Workflow\nname: fmt-wait-proc\nconfig:\n  steps: []\n  schedules_enabled: on\n`;
  const s = await v.write('CreateBlueprint', { name: 'fmt-wait', config: { file_contents: bad, alert_while_pending: true } });
  let r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.ok(r.info.plan_error, 'the files planned');
  assert.equal((await v.read<any[]>('ListBlueprints')).find((x) => x.id === s.id)?.state, 'Failed');
  assert.equal(await pending(s.id), 0, 'a blueprint that cannot plan its files said it has changes waiting');
  await v.write('UpdateBlueprint', { blueprint: s.id, config: { file_contents: sleepProc('fmt-wait-proc', 5) } });
  r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(r.info.plan_error, undefined, r.info.plan_error);
  assert.equal(await pending(s.id), 1, 'a change waiting opened no alert');
  await v.write('UpdateBlueprint', { blueprint: s.id, config: { file_contents: bad } });
  await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(await pending(s.id), 0, 'the alert stayed open once the files no longer planned');
});

test('problems name file:line:col in plain words; unknown keys are warnings in the app, errors stop the plan', async () => {
  const s = await v.write('CreateBlueprint', {
    name: 'fmt-bad',
    config: { file_contents: `kind: Workflow\nname: fmt-bad-proc\nconfig:\n  stepz: []\n  schedules_enabled: on\n` },
  });
  let r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.match(r.info.plan_error, /^vigil\.yaml:5:22 {2}schedules_enabled must be true or false, not on$/m);
  const warn = r.info.problems.find((p: any) => p.code === 'err.sync.unknownKeyMaybe');
  assert.deepEqual([warn.level, warn.line, warn.col, warn.params.suggest], ['warning', 4, 3, 'steps']);
  // an unknown reference: what there is, by name
  await v.write('UpdateBlueprint', {
    blueprint: s.id,
    config: { file_contents: 'kind: App\nname: fmt-bad-app\nconfig:\n  server: fmt-nowhere\n' },
  });
  r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.match(r.info.plan_error, /^vigil\.yaml:4:11 {2}There is no server named fmt-nowhere\. Servers: local$/m);
  // a reference inside braces, unquoted, and one declared twice
  await v.write('UpdateBlueprint', {
    blueprint: s.id,
    config: {
      file_contents:
        'kind: NotificationChannel\nname: fmt-a\n---\nkind: NotificationChannel\nname: fmt-b\nconfig:\n  endpoint:\n    type: Slack\n    params: { url: ${{ secrets.FMT_HOOK }} }\n---\nkind: NotificationChannel\nname: fmt-a\n',
    },
  });
  r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.match(
    r.info.plan_error,
    /vigil\.yaml:9:20 {2}A secret reference inside braces or brackets must be in quotes: "\$\{\{ secrets\.FMT_HOOK \}\}"/,
  );
  assert.match(r.info.plan_error, /vigil\.yaml:11:1 {2}Notification channel fmt-a is declared twice, the other is at vigil\.yaml:1/);
  // the plan is refused whole: ApplyBlueprint applies nothing
  const run = await v.run('ApplyBlueprint', { blueprint: s.id });
  assert.equal(run.success, false);
  assert.equal(
    (await v.read('ListNotificationChannels')).find((x: any) => x.name === 'fmt-a'),
    undefined,
  );
  await v.write('DeleteBlueprint', { blueprint: s.id });
});

test('a secret without a value keeps the stored one; with none stored the plan says so', async () => {
  await v.write('CreateSecret', { name: 'FMT_SECRET', value: 'hunter2', is_secret: true });
  const text =
    'kind: Secret\nname: FMT_SECRET\n---\nkind: Secret\nname: FMT_NEW_SECRET\n---\nkind: Secret\nname: FMT_LEVEL\nis_secret: false\nvalue: info\n---\nkind: Secret\nname: FMT_LEVEL\ntarget: server:local\nis_secret: false\nvalue: debug\n';
  const s = await v.write('CreateBlueprint', {
    name: 'fmt-vars',
    config: { file_contents: text, manage_resources: false, include_secrets: true },
  });
  const r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(r.info.plan_error, undefined, r.info.plan_error);
  // a secret with no value anywhere is not made empty: the plan says so and leaves it
  assert.deepEqual(r.info.secret_changes.map((d: any) => `${d.kind} ${d.name}`).sort(), [
    'Create FMT_LEVEL',
    'Create FMT_LEVEL (server:local)',
  ]);
  const warn = r.info.problems.find((p: any) => p.code === 'err.sync.secretHasNoValue');
  assert.equal(warn?.params.name, 'FMT_NEW_SECRET');
  const run = await v.run('ApplyBlueprint', { blueprint: s.id });
  assert.ok(run.success, v.logsOf(run));
  assert.equal(await secretValue(v, 'FMT_SECRET'), 'hunter2', 'the stored secret was replaced');
  assert.equal(await secretValue(v, 'FMT_LEVEL', { target: { type: 'Server', id: 'local' } }), 'debug');
  assert.ok(!(await storedSecrets(v)).some((x: any) => x.name === 'FMT_NEW_SECRET'), 'a secret with no value was made');
  // an export says the secret exists, never its value
  const out = (await v.read('ExportAllResources', { manage_resources: false, include_secrets: true })).yaml as string;
  assert.match(out, /^kind: Secret\nname: FMT_SECRET$/m);
  assert.ok(!out.includes('hunter2'));
});

test('round trip: an export read back by a sync plans nothing (one file, and a file per resource)', async () => {
  const one = await v.read('ExportAllResources', { include_secrets: true, manage_user_groups: true });
  assert.match(one.yaml, /^# yaml-language-server: \$schema=http:\/\/127\.0\.0\.1:\d+\/schema\/vigil\.json\n/);
  const s = await v.write('CreateBlueprint', {
    name: 'fmt-round',
    config: { file_contents: one.yaml, include_secrets: true, manage_user_groups: true },
  });
  const r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(r.info.plan_error, undefined, r.info.plan_error);
  const changes = [...r.info.resource_changes, ...r.info.secret_changes, ...r.info.group_changes].map(
    (d: any) => `${d.kind} ${d.target.type} ${d.name}: ${d.log}`,
  );
  assert.deepEqual(changes, []);
  const files = await v.read('ExportAllResources', { layout: 'files', include_secrets: true });
  const paths = files.files.map((f: any) => f.path);
  assert.ok(paths.includes('workflows/fmt-ui-proc.yaml'), paths.join(', '));
  assert.ok(paths.includes('secrets.yaml'));
  const plan = await v.read('PlanBlueprintFiles', { blueprint: s.id, files: files.files });
  assert.ok(plan.ok, JSON.stringify(plan.problems));
  assert.equal(plan.resource_changes.length + plan.secret_changes.length, 0, JSON.stringify(plan.resource_changes.map((d: any) => d.log)));
  await v.write('DeleteBlueprint', { blueprint: s.id });
});

test('PlanBlueprintFiles: View on the sync, never applies, and a reader sees only what they may read', async () => {
  const s = await v.write('CreateBlueprint', { name: 'fmt-plan', config: { script_steps: true, file_contents: '' } });
  const files = [
    { path: 'vigil/workflows/fmt-planned.yaml', contents: sleepProc('fmt-planned', 7) },
    { path: 'vigil/workflows/fmt-ui-proc.yaml', contents: sleepProc('fmt-ui-proc', 99) },
  ];
  const plan = await v.read('PlanBlueprintFiles', { blueprint: s.id, files });
  assert.deepEqual(
    plan.resource_changes.map((d: any) => `${d.kind} ${d.name}`),
    ['Create fmt-planned', 'Update fmt-ui-proc'],
  );
  assert.ok(plan.changes >= 2);
  assert.equal(
    (await v.read('ListWorkflows')).find((x: any) => x.name === 'fmt-planned'),
    undefined,
    'a plan applied something',
  );
  const bad = await v.read('PlanBlueprintFiles', {
    blueprint: s.id,
    files: [{ path: 'x.yaml', contents: 'kind: Workflow\nname: q\nconfig:\n  schedules_enabled: yes\n' }],
  });
  assert.equal(bad.ok, false);
  assert.deepEqual(
    bad.problems.map((p: any) => p.text),
    ['x.yaml:4:22  schedules_enabled must be true or false, not yes'],
  );

  // a user with no grant on the sync is refused; with View on it, a change to what they cannot read shows no content
  const ann = await v.as('fmt-ann', 'fmt-ann-password');
  await assert.rejects(ann.read('PlanBlueprintFiles', { blueprint: s.id, files }), /403/);
  const users = await v.read('ListUsers');
  const annId = users.find((u: any) => u.username === 'fmt-ann').id;
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: annId },
    resource_target: { type: 'Blueprint', id: s.id },
    permission: 'View',
  });
  const seen = await ann.read<any>('PlanBlueprintFiles', { blueprint: s.id, files });
  const upd = seen.resource_changes.find((d: any) => d.name === 'fmt-ui-proc');
  assert.equal(upd.kind, 'Update');
  assert.equal(upd.current, undefined, 'the current config of a workflow ann cannot read was shown');
  assert.equal(upd.log, '');
  assert.equal(upd.changes, undefined);
  // nor can View on the sync apply anything
  await assert.rejects(ann.execute('ApplyBlueprint', { blueprint: s.id }), /403/);
  await v.write('DeleteBlueprint', { blueprint: s.id });
});

test('a managed git sync of several files commits back into each file, keeping comments; new and deleted resources', async () => {
  const repo = 'fmt/fleet';
  git.repo(repo, {
    main: {
      'README.md': 'infra\n',
      'compose.yaml': 'services:\n  web:\n    image: busybox:1.37\n',
      'vigil/workflows/fmt-git-a.yaml': `# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json\n# the first workflow: keep this comment\n${sleepProc('fmt-git-a', 5, 'description: first   # said on its page\n')}`,
      'vigil/more.yaml': `# two in one file\n${sleepProc('fmt-git-b', 6)}---\n# the third: it goes away\n${sleepProc('fmt-git-c', 7)}`,
    },
  });
  execFileSync('git', ['--git-dir', bare(repo), 'config', 'http.receivepack', 'true']);
  const first = head(repo);
  const s = await v.write('CreateBlueprint', {
    name: 'fmt-git',
    config: { git_provider: `127.0.0.1:${git.port}`, git_https: false, repo, branch: 'main', paths: ['vigil'] },
  });
  let r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(r.info.plan_error, undefined, r.info.plan_error);
  assert.deepEqual(r.info.resource_changes.map((d: any) => `${d.kind} ${d.name}`).sort(), [
    'Create fmt-git-a',
    'Create fmt-git-b',
    'Create fmt-git-c',
  ]);
  const run = await v.run('ApplyBlueprint', { blueprint: s.id });
  assert.ok(run.success, v.logsOf(run));

  // changed in Vigil: one value of a, a new action, c deleted
  const a = await v.read('GetWorkflow', { workflow: 'fmt-git-a' });
  await v.write('UpdateResourceDetails', { target: { type: 'Workflow', id: a.id }, description: 'first, renamed' });
  await v.write('UpdateWorkflow', {
    workflow: a.id,
    config: { schedules: [{ schedule: 'every day at 03:00' }], schedules_enabled: false },
  });
  await v.write('CreateWorkflow', { name: 'fmt-git-new', config: { steps: [{ kind: 'script', source: "log('hi')" }] } });
  const c = await v.read('GetWorkflow', { workflow: 'fmt-git-c' });
  await v.write('DeleteWorkflow', { workflow: c.id });

  await v.write('UpdateBlueprint', { blueprint: s.id, config: { managed: true } });
  const commit = await v.run('SaveToBlueprint', { blueprint: s.id });
  assert.ok(commit.success, v.logsOf(commit));
  assert.notEqual(head(repo), first);

  const fa = show(repo, 'vigil/workflows/fmt-git-a.yaml');
  assert.match(
    fa,
    /^# yaml-language-server: \$schema=https:\/\/vigil\.example\.com\/schema\/vigil\.json\n# the first workflow: keep this comment\n/,
  );
  assert.match(fa, /description: first, renamed {3}# said on its page\n/);
  assert.match(fa, /\n {4}- schedule: every day at 03:00\n/);
  assert.match(fa, /- \{ name: Nap, call: Sleep, params: \{ duration_ms: 5 \} \}/, 'an unchanged flow map was rewritten');
  const more = show(repo, 'vigil/more.yaml');
  assert.match(more, /^# two in one file\nkind: Workflow\nname: fmt-git-b\n/);
  assert.ok(!more.includes('fmt-git-c'), more);
  // a new resource in its own file under the sync's folder
  assert.match(show(repo, 'vigil/workflows/fmt-git-new.yaml'), /^# yaml-language-server: \$schema=.*\nkind: Workflow\nname: fmt-git-new\n/);
  // the compose file beside is someone else's and untouched
  assert.ok(lsTree(repo).includes('compose.yaml'));

  // read again, the files say what Vigil holds
  r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(r.info.plan_error, undefined, r.info.plan_error);
  assert.deepEqual(
    r.info.resource_changes.map((d: any) => `${d.kind} ${d.name}: ${d.log}`),
    [],
  );

  // ApplyBlueprint at the first commit: the files as they were then (c declared again)
  const at = await v.run('ApplyBlueprint', { blueprint: s.id, ref: { kind: 'commit', name: first } });
  assert.ok(at.success, v.logsOf(at));
  assert.match(v.logsOf(at), /Applying the commit/);
  assert.ok(
    (await v.read('ListWorkflows')).find((x: any) => x.name === 'fmt-git-c'),
    'the run at the first commit did not read it',
  );
  const badRef = await v.run('ApplyBlueprint', { blueprint: s.id, ref: { kind: 'commit', name: 'not-a-sha' } });
  assert.equal(badRef.success, false);
});

test('the schema is public, closed by kind, and every export fits it', async () => {
  const r = await fetch(`${v.url}/schema/vigil.json`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control') ?? '', /public/);
  const schema: any = await r.json();
  const app = schema.allOf.find((x: any) => x.if.properties.kind.const === 'App').then;
  assert.equal(app.additionalProperties, false);
  assert.equal(app.properties.config.additionalProperties, false);
  assert.ok(app.properties.config.properties.server, 'server is the word files use');
  assert.equal(app.properties.config.properties.server_id, undefined);
  assert.ok(app.properties.config.properties.verify_s.description, 'no hover words');
  assert.equal(
    (await fetch(`${v.url}/schema/resources.json`)).status === 200 &&
      (await (await fetch(`${v.url}/schema/resources.json`)).text()).startsWith('{"$schema"'),
    false,
  );
});

test('Commit leaves what a colleague pushed and nobody applied yet; a blueprint on the host keeps its folder when it is renamed', async () => {
  const repo = 'fmt/shared';
  git.repo(repo, { main: { 'vigil/mine.yaml': sleepProc('fmt-mine', 1), 'vigil/gone.yaml': sleepProc('fmt-gone', 1) } });
  execFileSync('git', ['--git-dir', bare(repo), 'config', 'http.receivepack', 'true']);
  const config = { git_provider: `127.0.0.1:${git.port}`, git_https: false, repo, branch: 'main', paths: ['vigil'], managed: true };
  await v.write('CreateBlueprint', { name: 'fmt-shared', config });
  assert.ok((await v.run('ApplyBlueprint', { blueprint: 'fmt-shared' })).success);
  git.commit(repo, 'main', { 'vigil/theirs.yaml': sleepProc('fmt-theirs', 1) });
  await v.write('DeleteWorkflow', { workflow: 'fmt-gone' });
  await v.write('UpdateResourceDetails', { target: { type: 'Workflow', id: 'fmt-mine' }, description: 'changed here' });
  const u = await v.run('SaveToBlueprint', { blueprint: 'fmt-shared' });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /stays in them: Workflow fmt-theirs\./);
  const files = lsTree(repo);
  assert.ok(files.includes('vigil/theirs.yaml'), 'the new file was deleted');
  assert.ok(!files.includes('vigil/gone.yaml'), 'what was deleted in Vigil leaves its file');
  assert.match(show(repo, 'vigil/mine.yaml'), /changed here/);

  const folder = (name: string) => join(v.dataDir, 'blueprints', name);
  mkdirSync(folder('fmt-host'), { recursive: true });
  writeFileSync(join(folder('fmt-host'), 'x.yaml'), sleepProc('fmt-host-x', 1));
  await v.write('CreateBlueprint', { name: 'fmt host', config: { files_on_host: true } });
  await v.write('RenameBlueprint', { blueprint: 'fmt host', name: 'fmt house' });
  const r = await v.write('RefreshBlueprintPlan', { blueprint: 'fmt house' });
  assert.deepEqual([r.info.plan_error, r.info.resource_changes.map((d: any) => d.name)], [undefined, ['fmt-host-x']]);
});
