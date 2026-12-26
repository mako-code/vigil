/**
 * Blueprints end to end (workflows have their own file, workflows.test.ts): export → edit → plan → ApplyBlueprint → empty
 * plan, delete mode, block-scalar strings with backslashes, variables, files on the host, a git sync, all in sync YAML.
 *
 * Runs a real Core on 9132 with its agent on the dind at tcp://127.0.0.1:23750; every app is named wa-*, its compose project wa-<run>-*.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYamlDocs } from '@vigil/shared/sync-format';
import { RUN, startCore, storedSecrets } from './helpers.ts';
import { gitHost } from './git-http.ts';

// a git host on loopback for the git sync (never a real one): one YAML file that declares a workflow, with a compose
// file, a JSON file and a .toml file beside it that declare nothing a sync reads
const git = await gitHost();
git.repo('wa/fleet', {
  master: {
    'README.md': 'test data\n',
    'vigil/workflows/wa-git-wf.yaml':
      'kind: Workflow\nname: wa-git-wf\nconfig:\n  steps:\n    - { name: Nap, call: Sleep, params: { duration_ms: 5 } }\n',
    'vigil/compose.yaml': 'services:\n  web:\n    image: busybox:1.37\n',
    'vigil/data.json': '{"arr":[{"subtab":{"val":1}},{"subtab":{"val":2}}]}\n',
    'vigil/old.toml': '${{ secrets.workflow }}\nname = "wa-toml-wf"\n',
    'other/elsewhere.yaml': 'kind: Workflow\nname: wa-not-read\n',
  },
});
const v = await startCore({ port: 9132, approveSignUps: true });
const APPS = ['wa-p1', 'wa-p2', 'wa-bad', 'wa-new'];
// the compose project each deployed app makes on the shared dind carries the run's tag (helpers.ts RUN), so another
// run's suite never meets it; the apps keep their names, which the patterns, plans and exports below are about
const project = (app: string) => `wa-${RUN}-${app.slice(3)}`;
after(async () => {
  for (const name of APPS) {
    const s = await v.read('GetApp', { app: name }).catch(() => null);
    if (!s) continue;
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
  await v.stop();
  await git.close();
});

const sleeper = (svc: string) => `services:\n  ${svc}:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n`;
/** text as a YAML block scalar's lines, indented */
const indent = (text: string, n: number) =>
  text
    .trimEnd()
    .split('\n')
    .map((l) => ' '.repeat(n) + l)
    .join('\n');

before(async () => {
  for (const n of ['wa-p1', 'wa-p2'])
    await v.write('CreateApp', { name: n, config: { server_id: 'local', project_name: project(n), compose: sleeper('app') } });
  await v.write('CreateSecret', { name: 'WA_SECRET', value: 'wa-very-secret-value', is_secret: true });
});

test('sync round trip: export, edit, plan, ApplyBlueprint, empty plan; delete mode; raw strings; variables', async () => {
  const p1 = await v.read('GetApp', { app: 'wa-p1' });
  await v.write('UpdateResourceDetails', { target: { type: 'App', id: p1.id }, description: 'first words' });
  const { yaml } = await v.read('ExportAllResources', {});
  assert.match(yaml, /^kind: App\nname: wa-p1\ndescription: first words\n/m);
  assert.match(yaml, /^ {2}server: local$/m);
  assert.match(yaml, /^kind: Workflow\n(?:.*\n)*? {2}steps:\n/m);
  assert.match(yaml, /^tags: \[system\]$/m);
  assert.ok(!yaml.includes('server_id'), 'ids leaked into the export');

  // the export, unchanged, plans nothing
  const sync = await v.write('CreateBlueprint', { name: 'wa-sync', config: { script_steps: true, file_contents: yaml } });
  let s = await v.write('RefreshBlueprintPlan', { blueprint: sync.id });
  assert.deepEqual(
    s.info.resource_changes.map((d: any) => `${d.kind} ${d.name}: ${d.changes ?? ''}`),
    [],
  );
  assert.equal(s.info.plan_error, undefined);

  // change a description and add an app (deploy on creation)
  const edited =
    yaml.replace('description: first words', 'description: second words') +
    `---\nkind: App\nname: wa-new\ntags: [wa]\ndeploy: true\nconfig:\n  server: local\n  project_name: ${project('wa-new')}\n  compose: |\n${indent(sleeper('fresh'), 4)}\n`;
  await v.write('WriteBlueprintFile', { blueprint: sync.id, contents: edited });
  s = await v.read('GetBlueprint', { blueprint: sync.id });
  const diffs = s.info.resource_changes
    .map((d: any) => `${d.kind} ${d.target.type} ${d.name}${d.changes ? ` ${d.changes.join(',')}` : ''}`)
    .sort();
  assert.deepEqual(diffs, ['Create App wa-new', 'Update App wa-p1 description']);
  const upd = s.info.resource_changes.find((d: any) => d.kind === 'Update');
  assert.match(upd.log, /-description: first words\n\+description: second words/);
  assert.equal(s.info.pending_deploy.to_deploy, 1);
  assert.equal(s.state, 'Pending');

  const run = await v.run('ApplyBlueprint', { blueprint: sync.id });
  assert.ok(run.success, v.logsOf(run));
  assert.match(v.logsOf(run), /created App wa-new/);
  assert.match(v.logsOf(run), /deployed app wa-new in round 1 \(deploy on creation/);
  assert.equal((await v.read('GetApp', { app: 'wa-p1' })).description, 'second words');
  const fresh = await v.read('GetApp', { app: 'wa-new' });
  const local = (await v.read('ListServers')).find((x: any) => x.name === 'local');
  assert.equal(fresh.config.server_id, local.id);
  s = await v.read('GetBlueprint', { blueprint: sync.id });
  assert.equal(s.info.resource_changes.length, 0, JSON.stringify(s.info.resource_changes.map((d: any) => [d.name, d.changes])));
  assert.equal(s.info.pending_deploy.to_deploy, 0);
  assert.equal(s.state, 'Ok');
  assert.ok(s.info.last_synced_at >= run.start_ts);

  // delete mode: the app dropped from the file goes (its containers first: deleting an app leaves them)
  assert.ok((await v.run('DestroyApp', { app: 'wa-new' })).success);
  await v.write('UpdateBlueprint', { blueprint: sync.id, config: { delete: true, only_tags: ['wa'] } });
  await v.write('WriteBlueprintFile', { blueprint: sync.id, contents: edited.slice(0, edited.indexOf('---\nkind: App\nname: wa-new\n')) });
  s = await v.read('GetBlueprint', { blueprint: sync.id });
  assert.deepEqual(
    s.info.resource_changes.map((d: any) => `${d.kind} ${d.name}`),
    ['Delete wa-new'],
  );
  const del = await v.run('ApplyBlueprint', { blueprint: sync.id });
  assert.ok(del.success, v.logsOf(del));
  await assert.rejects(v.read('GetApp', { app: 'wa-new' }), /404/);
  assert.equal((await v.read('GetBlueprint', { blueprint: sync.id })).info.resource_changes.length, 0);

  // a block scalar keeps backslashes as written; secrets come along when asked
  await v.write('UpdateBlueprint', { blueprint: sync.id, config: { delete: false, only_tags: [], include_secrets: true } });
  const raw = `kind: App\nname: wa-raw\nconfig:\n  server: local\n  compose: |\n    services:\n      x:\n        image: busybox:1.37\n        command: ["sh", "-c", "echo a\\b"]\n---\nkind: Secret\nname: WA_PLAIN\nvalue: one\nis_secret: false\n---\nkind: Secret\nname: WA_SECRET\nvalue: changed\n`;
  await v.write('WriteBlueprintFile', { blueprint: sync.id, contents: raw });
  s = await v.read('GetBlueprint', { blueprint: sync.id });
  const create = s.info.resource_changes.find((d: any) => d.name === 'wa-raw');
  assert.ok(create.proposed.includes('echo a\\b'), create.proposed);
  assert.deepEqual(s.info.secret_changes.map((d: any) => `${d.kind} ${d.name}`).sort(), ['Create WA_PLAIN', 'Update WA_SECRET']);
  assert.ok(!JSON.stringify(s.info.secret_changes).includes('wa-very-secret-value'), 'a secret leaked into the plan');

  // one app at a time
  const only = await v.run('ApplyBlueprint', { blueprint: sync.id, resource_type: 'App', resources: ['wa-raw'] });
  assert.ok(only.success, v.logsOf(only));
  const k = await v.read('GetApp', { app: 'wa-raw' });
  assert.ok(k.config.compose.includes('echo a\\b'));
  assert.equal(
    (await storedSecrets(v)).find((x: any) => x.name === 'WA_PLAIN'),
    undefined,
    'a resource-only run wrote secrets',
  );
  await v.write('DeleteApp', { app: k.id });

  // A run ID like p1d puts "wa-p1" in wa-p2's project name. Check the resource names.
  const exportedNames = (text: string) => parseYamlDocs(text).docs.map((doc) => doc.get('name'));
  const one = await v.read('ExportResources', { targets: [{ type: 'App', id: 'wa-p2' }] });
  assert.match(one.yaml, /^# yaml-language-server: \$schema=.*\/schema\/vigil\.json\nkind: App\nname: wa-p2\n/);
  assert.deepEqual(exportedNames(one.yaml), ['wa-p2']);

  // managed commit into the sync itself (UI mode)
  await v.write('UpdateBlueprint', { blueprint: sync.id, config: { managed: true, include_secrets: false, only_tags: ['system'] } });
  const commit = await v.run('SaveToBlueprint', { blueprint: sync.id });
  assert.ok(commit.success, v.logsOf(commit));
  const after = await v.read('GetBlueprint', { blueprint: sync.id });
  assert.match(after.config.file_contents, /^kind: Workflow\nname: Global auto update$/m);
  assert.ok(!exportedNames(after.config.file_contents).includes('wa-p1'));
  assert.equal(after.info.resource_changes.length, 0);
});

test('a sync reads files on the host, and a managed sync commits back to its file', async () => {
  const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'wa-sync-host-'));
  writeFileSync(
    join(dir, 'a.yaml'),
    'kind: Workflow\nname: wa-from-host\ndescription: declared on disk\nconfig:\n  steps:\n    - { name: Nap, call: Sleep, params: { duration_ms: 5 } }\n',
  );
  const s = await v.write('CreateBlueprint', { name: 'wa-host', config: { files_on_host: true, paths: [dir] } });
  let r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.deepEqual(
    r.info.resource_changes.map((d: any) => `${d.kind} ${d.name}`),
    ['Create wa-from-host'],
  );
  assert.ok((await v.run('ApplyBlueprint', { blueprint: s.id })).success);
  const p = await v.read('GetWorkflow', { workflow: 'wa-from-host' });
  assert.equal(p.config.steps[0].kind, 'call');
  assert.equal(p.config.steps[0].params.duration_ms, 5);
  assert.ok((await v.run('RunWorkflow', { workflow: p.id })).success);

  // managed: the current state goes back into the first resource path
  const file = join(dir, 'managed.yaml');
  await v.write('UpdateBlueprint', { blueprint: s.id, config: { managed: true, paths: [file], only_tags: ['system'] } });
  const c = await v.run('SaveToBlueprint', { blueprint: s.id });
  assert.ok(c.success, v.logsOf(c));
  assert.match(readFileSync(file, 'utf8'), /^kind: Workflow\nname: Global auto update$/m);
  r = await v.read('GetBlueprint', { blueprint: s.id });
  assert.equal(r.info.resource_changes.length, 0);
  await v.write('DeleteWorkflow', { workflow: p.id });
});

test('a git sync clones a git repo through the local agent and reads its YAML', async () => {
  const s = await v.write('CreateBlueprint', {
    name: 'wa-git',
    config: { git_provider: `127.0.0.1:${git.port}`, git_https: false, repo: 'wa/fleet', branch: 'master', paths: ['vigil'] },
  });
  const r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(r.info.plan_error, undefined, r.info.plan_error);
  assert.match(r.info.pending_commit ?? '', /^[0-9a-f]{7,}$/);
  // the folder is walked for .yaml, .yml and .json: the .toml is never read; the compose file and the JSON declare
  // nothing and are left out without a word
  const read = (r.info.repo_files ?? []).map((f: any) => f.path);
  assert.ok(!read.some((p: string) => p.endsWith('.toml')), read.join(', '));
  const { files } = await v.read('GetBlueprintFiles', { blueprint: s.id });
  assert.deepEqual(
    files.map((f: any) => f.path),
    ['vigil/workflows/wa-git-wf.yaml'],
  );
  assert.deepEqual(r.info.problems, []);
  assert.deepEqual(
    r.info.resource_changes.map((d: any) => `${d.kind} ${d.name}`),
    ['Create wa-git-wf'],
  );
  const listed = (await v.read('ListBlueprints')).find((x: any) => x.name === 'wa-git');
  assert.equal(listed.info.source, 'git');
  assert.equal(listed.state, 'Pending');
});

test('a sync manages variables and user groups, and their export plans nothing', async () => {
  await v.as('wa-bob', 'wa-bob-password');
  // a permission's id between backslashes is a pattern: one permission per app it matches
  const text = String.raw`kind: Secret
name: WA_REGION
value: eu-central
description: Where it runs
is_secret: false
---
kind: UserGroup
name: wa-ops
everyone: false
users: [wa-bob]
all:
  Server: View
  App: { level: Operate, specific: [Logs] }
permissions:
  - { target: { type: App, id: '\^wa-p[12]$\' }, level: Manage }
`;
  const s = await v.write('CreateBlueprint', {
    name: 'wa-people',
    config: { file_contents: text, manage_resources: false, include_secrets: true, manage_user_groups: true },
  });
  let r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.equal(r.info.plan_error, undefined, r.info.plan_error);
  assert.deepEqual(
    r.info.secret_changes.map((d: any) => `${d.kind} ${d.name}`),
    ['Create WA_REGION'],
  );
  assert.deepEqual(
    r.info.group_changes.map((d: any) => `${d.kind} ${d.name}`),
    ['Create wa-ops'],
  );
  const run = await v.run('ApplyBlueprint', { blueprint: s.id });
  assert.ok(run.success, v.logsOf(run));
  assert.equal((await storedSecrets(v)).find((x: any) => x.name === 'WA_REGION')?.values.base.value, 'eu-central');
  const group = (await v.read('ListUserGroups')).find((g: any) => g.name === 'wa-ops');
  assert.ok(group, 'the group was not made');
  r = await v.read('GetBlueprint', { blueprint: s.id });
  assert.equal(r.info.group_changes.length + r.info.secret_changes.length, 0, JSON.stringify(r.info.group_changes));

  // what the export says about them is what the sync declares: nothing to do
  const { yaml: out } = await v.read('ExportAllResources', { manage_resources: false, include_secrets: true, manage_user_groups: true });
  assert.match(out, /^kind: UserGroup\nname: wa-ops$/m);
  assert.match(out, /type: App,? *\n?\s*id: wa-p1/);
  const again = await v.write('CreateBlueprint', {
    name: 'wa-people-2',
    config: { file_contents: out, manage_resources: false, include_secrets: true, manage_user_groups: true },
  });
  r = await v.write('RefreshBlueprintPlan', { blueprint: again.id });
  assert.deepEqual(
    [...r.info.secret_changes, ...r.info.group_changes].map((d: any) => `${d.kind} ${d.name}`),
    [],
  );

  // delete mode takes away what the file drops
  await v.write('UpdateBlueprint', {
    blueprint: s.id,
    config: {
      delete: true,
      file_contents: out
        .split('\n---\n')
        .filter((b: string) => !/^name: (wa-ops|WA_REGION)$/m.test(b))
        .join('\n---\n'),
    },
  });
  r = await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  assert.ok(r.info.group_changes.some((d: any) => d.kind === 'Delete' && d.name === 'wa-ops'));
  assert.ok(r.info.secret_changes.some((d: any) => d.kind === 'Delete' && d.name === 'WA_REGION'));
  assert.ok((await v.run('ApplyBlueprint', { blueprint: s.id })).success);
  assert.equal(
    (await v.read('ListUserGroups')).find((g: any) => g.name === 'wa-ops'),
    undefined,
  );
});
