/**
 * A blueprint never deletes what its files may still declare, and Commit never writes files that say something else than
 * Vigil: a file with a YAML mistake, an empty one, one that is not UTF-8, a wrong extension, a linked folder and a
 * skipped value each hold the deletes and are named; an edit reads back as asked, `deploy` and `after` stay, a .json file
 * stays JSON, and what a colleague changed and nobody applied is left alone and named.
 *
 * No Docker needed: workflows and secrets only (one app that is never deployed). Names start bfs-.
 *
 *   node --test packages/core/test/blueprint-files-safety.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { startCore } from './helpers.ts';
import { gitHost } from './git-http.ts';

const git = await gitHost();
const v = await startCore({});
after(async () => {
  await v.stop();
  await git.close();
});

const nap = (name: string, ms = 1, tag = '') =>
  `kind: Workflow\nname: ${name}\n${tag ? `tags: [${tag}]\n` : ''}config:\n  steps:\n    - name: Nap\n      call: Sleep\n      params: { duration_ms: ${ms} }\n`;
const names = async () => (await v.read<any[]>('ListWorkflows')).map((w) => w.name).filter((n) => n.startsWith('bfs-'));
/** a folder of a blueprint on Core's host, with its files, and the blueprint applied once */
async function onHost(name: string, files: Record<string, string>, config: object = {}) {
  const dir = join(v.dataDir, 'bfs', name);
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  for (const [p, t] of Object.entries(files)) put(p, t);
  const tag = await v.write('CreateTag', { name });
  await v.write('CreateBlueprint', { name, config: { files_on_host: true, paths: [dir], only_tags: [tag.id], ...config } });
  const u = await v.run('ApplyBlueprint', { blueprint: name });
  assert.ok(u.success, v.logsOf(u));
  return { dir, put, read: (p: string) => readFileSync(join(dir, p), 'utf8') };
}
const plan = async (blueprint: string) => (await v.write('RefreshBlueprintPlan', { blueprint })).info;

test('with deletes on, a file that cannot be read in full stops the plan, named with its line, and deletes nothing', async () => {
  const two = nap('bfs-two', 1, 'bfs-del');
  const f = await onHost('bfs-del', { 'a/one.yaml': nap('bfs-one', 1, 'bfs-del'), 'a/two.yaml': two }, { delete: true });
  const cases: [string, string | Buffer, RegExp][] = [
    ['an unclosed list', two.replace('[bfs-del]', '[bfs-del'), /a\/two\.yaml:\d+:\d+ {2}This is not valid YAML/],
    ['conflict markers', `<<<<<<< HEAD\n${two}=======\n${two}>>>>>>> x\n`, /a\/two\.yaml:1:1 {2}This is not valid YAML/],
    ['a key twice', two.replace('name: bfs-two\n', 'name: bfs-two\nname: bfs-two\n'), /a\/two\.yaml:3:1 {2}name is written twice/],
    ['a broken file with no kind', 'name: bfs-two\nconfig: [\n', /a\/two\.yaml:\d+:\d+ {2}This is not valid YAML/],
    ['its kind in capitals', two.replace('kind:', 'Kind:'), /a\/two\.yaml:1:1 {2}This document has no kind/],
    ['its kind line gone', two.replace('kind: Workflow\n', ''), /a\/two\.yaml:1:1 {2}This document has no kind/],
    ['in a list', `- ${two.trimEnd().replace(/\n/g, '\n  ')}\n`, /a\/two\.yaml:1:1 {2}A document here must be a map/],
    ['an unknown kind', two.replace('Workflow', 'Workflows'), /a\/two\.yaml:1:7 {2}Workflows is not a kind/],
    ['UTF-16', Buffer.from(`\ufeff${two}`, 'utf16le'), /a\/two\.yaml:1:1 {2}This file is not UTF-8/],
    ['nothing in it', '', /a\/two\.yaml {2}This file is empty/],
  ];
  for (const [what, text, says] of cases) {
    f.put('a/two.yaml', text);
    const info = await plan('bfs-del');
    assert.match(info.plan_error ?? '', says, what);
    assert.deepEqual(info.resource_changes, [], what);
    const u = await v.run('ApplyBlueprint', { blueprint: 'bfs-del' });
    assert.equal(u.success, false, what);
    assert.ok((await names()).includes('bfs-two'), `${what}: it was deleted`);
  }
  // the same document under a name that is not read
  rmSync(join(f.dir, 'a/two.yaml'));
  for (const name of ['two.yamll', 'two.yaml.bak', 'two.txt']) {
    f.put(`a/${name}`, two);
    assert.match((await plan('bfs-del')).plan_error ?? '', /declares bfs-two, but its name does not end in \.yaml/, name);
    rmSync(join(f.dir, 'a', name));
  }
  // files of other tools beside hold nothing, and a declaration really taken out is deleted
  f.put('compose.yaml', 'name: bfs-two\nservices: { a: { image: x } }\n');
  f.put('tsconfig.json', '{\n  // ours\n  "strict": true,\n}\n');
  f.put('package.json', '{ "name": "bfs-two", "version": "1.0.0" }\n');
  const info = await plan('bfs-del');
  assert.deepEqual([info.plan_error, info.resource_changes.map((d: any) => `${d.kind} ${d.name}`)], [undefined, ['Delete bfs-two']]);
  assert.ok((await v.run('ApplyBlueprint', { blueprint: 'bfs-del' })).success);
  assert.ok(!(await names()).includes('bfs-two'));
  // the whole folder's declarations gone, another tool's file left: not a reason to delete the rest
  rmSync(join(f.dir, 'a'), { recursive: true });
  const u = await v.run('ApplyBlueprint', { blueprint: 'bfs-del' });
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /Nothing is declared there, so nothing is deleted/);
  assert.ok((await names()).includes('bfs-one'));
});

test('with deletes on, a secret’s value whose place is mistyped keeps the stored ones', async () => {
  const secret = (env: string) =>
    `kind: Secret\nname: BFS_KEY\nis_secret: false\nvalue: a\n---\nkind: Secret\nname: BFS_KEY\n${env}\nis_secret: false\nvalue: b\n`;
  await v.write('CreateServer', { name: 'bfs-edge', config: { address: 'ws://127.0.0.1:1', enabled: false } });
  const f = await onHost(
    'bfs-secrets',
    { 's.yaml': secret('target: server:bfs-edge') },
    { include_secrets: true, manage_resources: false },
  );
  await v.write('UpdateBlueprint', { blueprint: 'bfs-secrets', config: { delete: true } });
  for (const bad of ['target: servr:bfs-edge', 'target: server:bfs-edgy', 'env: nowhere']) {
    f.put('s.yaml', secret(bad));
    const info = await plan('bfs-secrets');
    // the rest of the blueprint still applies
    assert.equal(info.plan_error, undefined, bad);
    assert.deepEqual(info.secret_changes, [], bad);
    const kept = info.problems.filter((p: any) => p.code === 'err.sync.valueKept');
    assert.deepEqual([kept.length, kept[0]?.file.split('/').at(-1), kept[0]?.line], [1, 's.yaml', 6], bad);
  }
});

test('with deletes on, a folder of a repository that became a link is named, and deletes nothing', async () => {
  const repo = 'bfs/linked';
  git.repo(repo, { main: { 'vigil/one.yaml': nap('bfs-l1', 1, 'bfs-link'), 'vigil/apps/two.yaml': nap('bfs-l2', 1, 'bfs-link') } });
  const bare = join(git.root, `${repo}.git`);
  const tag = await v.write('CreateTag', { name: 'bfs-link' });
  const config = { git_provider: `127.0.0.1:${git.port}`, git_https: false, repo, branch: 'main', paths: ['vigil'], delete: true };
  await v.write('CreateBlueprint', { name: 'bfs-link', config: { ...config, only_tags: [tag.id] } });
  assert.ok((await v.run('ApplyBlueprint', { blueprint: 'bfs-link' })).success);
  const work = join(v.dataDir, 'bfs-work');
  const g = (...a: string[]) =>
    execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@vigil.invalid', ...a], { stdio: 'pipe' });
  execFileSync('git', ['clone', '-q', bare, work], { stdio: 'pipe' });
  g('mv', 'vigil/apps', 'shared');
  symlinkSync('../shared', join(work, 'vigil/apps'));
  g('add', '-A');
  g('commit', '-qm', 'link');
  g('push', '-q', 'origin', 'HEAD:main');
  const u = await v.run('ApplyBlueprint', { blueprint: 'bfs-link' });
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /vigil\/apps {2}This is a link to a folder/);
  assert.ok((await names()).includes('bfs-l2'));
  // read again without a fetch, the page says the same
  assert.match((await v.read('GetBlueprint', { blueprint: 'bfs-link' })).info.plan_error, /This is a link to a folder/);
});

test('Commit writes what Vigil holds, in YAML that reads back: a step’s first key gone, deploy and after kept', async () => {
  const tag = 'tags: [bfs-commit]\n';
  const f = await onHost(
    'bfs-commit',
    {
      'wf.yaml': `${nap('bfs-steps', 1, 'bfs-commit')}    - enabled: false   # later\n      call: Sleep\n      params: { duration_ms: 2 }\n`,
      'app.yaml': `kind: App\nname: bfs-app\n${tag}deploy: false\nafter: [bfs-other]\nconfig:\n  server: bfs-edge\n  environment:\n    A: b\n  links: [http://x]\n`,
      'j.json': `{\n    "kind": "Workflow",\n    "name": "bfs-json",\n    "tags": ["bfs-commit"],\n    "config": { "steps": [{ "call": "Sleep", "params": { "duration_ms": 1 } }] }\n}\n`,
    },
    { managed: true },
  );
  const { config } = await v.read('GetWorkflow', { workflow: 'bfs-steps' });
  await v.write('UpdateWorkflow', {
    workflow: 'bfs-steps',
    config: {
      steps: [
        { ...config.steps[0], name: '' },
        { ...config.steps[1], enabled: true },
      ],
    },
  });
  await v.write('UpdateApp', { app: 'bfs-app', config: { environment: "A='x y'" } });
  await v.write('UpdateResourceDetails', { target: { type: 'Workflow', id: 'bfs-json' }, description: '[a]' });
  const u = await v.run('SaveToBlueprint', { blueprint: 'bfs-commit' });
  assert.ok(u.success, v.logsOf(u));
  assert.match(
    f.read('wf.yaml'),
    / {4}- call: Sleep\n {6}params: \{ duration_ms: 1 \}\n {4}- call: Sleep\n {6}params: \{ duration_ms: 2 \}\n$/,
  );
  assert.match(f.read('app.yaml'), /deploy: false\nafter: \[bfs-other\]\n/);
  assert.equal(JSON.parse(f.read('j.json')).description, '[a]');
  assert.match(f.read('j.json'), /^\{\n {4}"kind": "Workflow",\n {4}"name": "bfs-json",\n/);
  const info = await plan('bfs-commit');
  assert.deepEqual([info.plan_error, info.resource_changes.map((d: any) => d.log)], [undefined, []]);
  // a file with a mistake in it is not written around: its workflow would be declared twice once it is mended
  f.put('wf.yaml', f.read('wf.yaml').replace('[bfs-commit]', '[bfs-commit'));
  const no = await v.run('SaveToBlueprint', { blueprint: 'bfs-commit' });
  assert.equal(no.success, false);
  assert.match(v.logsOf(no), /Nothing was written: .*wf\.yaml:\d+:\d+ {2}This is not valid YAML/);
});

test('Commit leaves what a colleague changed and nobody applied, and names it; what only Vigil changed is written', async () => {
  const repo = 'bfs/shared';
  const file = (ms: number) => nap('bfs-theirs', ms, 'bfs-shared');
  git.repo(repo, {
    main: { 'vigil/a.yaml': file(1), 'vigil/b.yaml': nap('bfs-ours', 1, 'bfs-shared'), 'vigil/c.yaml': nap('bfs-gone', 1, 'bfs-shared') },
  });
  const bare = join(git.root, `${repo}.git`);
  const show = (p: string) => execFileSync('git', ['--git-dir', bare, 'show', `main:${p}`], { encoding: 'utf8' });
  execFileSync('git', ['--git-dir', bare, 'config', 'http.receivepack', 'true']);
  const tag = await v.write('CreateTag', { name: 'bfs-shared' });
  const config = { git_provider: `127.0.0.1:${git.port}`, git_https: false, repo, branch: 'main', paths: ['vigil'], managed: true };
  await v.write('CreateBlueprint', { name: 'bfs-shared', config: { ...config, only_tags: [tag.id] } });
  assert.ok((await v.run('ApplyBlueprint', { blueprint: 'bfs-shared' })).success);
  git.commit(repo, 'main', { 'vigil/a.yaml': file(2000), 'vigil/c.yaml': nap('bfs-gone', 3, 'bfs-shared') });
  const say = (id: string, description: string) => v.write('UpdateResourceDetails', { target: { type: 'Workflow', id }, description });
  await say('bfs-theirs', 'ours');
  await say('bfs-ours', 'ours');
  await v.write('DeleteWorkflow', { workflow: 'bfs-gone' });
  const u = await v.run('SaveToBlueprint', { blueprint: 'bfs-shared' });
  assert.ok(u.success, v.logsOf(u));
  assert.equal(show('vigil/a.yaml'), file(2000), 'the colleague’s change was taken back');
  assert.match(show('vigil/c.yaml'), /duration_ms: 3/);
  assert.match(show('vigil/b.yaml'), /description: ours/);
  assert.match(v.logsOf(u), /left as the files say: Workflow bfs-theirs \(vigil\/a\.yaml\), Workflow bfs-gone \(vigil\/c\.yaml\)\./);
  // applied, the files' version is Vigil's, and the next change is written again
  assert.ok((await v.run('ApplyBlueprint', { blueprint: 'bfs-shared' })).success);
  await say('bfs-theirs', 'after');
  const again = await v.run('SaveToBlueprint', { blueprint: 'bfs-shared' });
  assert.ok(again.success, v.logsOf(again));
  assert.match(show('vigil/a.yaml'), /duration_ms: 2000[\s\S]*description: after/);
});
