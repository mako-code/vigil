/**
 * A blueprint never deletes what its files may still declare, and Commit never writes files that say something else than
 * Vigil: a file with a YAML mistake, an empty one, a Git LFS pointer, a wrong extension, a linked folder and a skipped
 * value each hold the one delete they may speak for, by name, and nothing else; other tools' files hold nothing; an edit
 * reads back as asked, `deploy` and `after` stay, a .json file stays JSON, and what a colleague changed or took out and
 * nobody applied is left alone and named.
 *
 * No Docker needed: workflows and secrets only (one app that is never deployed). Names start bfs-.
 *
 *   node --test packages/core/test/blueprint-files-safety.test.ts
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

const napOf = async (workflow: string) => (await v.read('GetWorkflow', { workflow })).config.steps[0].params.duration_ms;

test('with deletes on, a file that no longer reads holds the delete of what it declared, and nothing else', async () => {
  const tag = 'bfs-del';
  const two = nap('bfs-two', 1, tag);
  const f = await onHost(tag, { 'a/one.yaml': nap('bfs-one', 1, tag), 'a/two.yaml': two }, { delete: true });
  const at = (line: string, says: string) => new RegExp(`a/two\\.yaml${line} {2}${says}`);
  const cases: [string, string | Buffer, RegExp][] = [
    ['an unclosed list', two.replace('[bfs-del]', '[bfs-del'), at(':\\d+:\\d+', 'This is not valid YAML')],
    ['conflict markers', `<<<<<<< HEAD\n${two}=======\n${two}>>>>>>> x\n`, at(':1:1', 'This is not valid YAML')],
    ['a key twice', two.replace('name: bfs-two\n', 'name: bfs-two\nname: bfs-two\n'), at(':3:1', 'name is written twice')],
    ['cut off before its name', 'kind: Workflow\ntags: [\n', at(':\\d+:\\d+', 'This is not valid YAML')],
    ['its kind in capitals', two.replace('kind:', 'Kind:'), at(':1:1', 'This document has no kind')],
    ['another key for its kind', two.replace('kind: Workflow', 'owner: me'), at(':1:1', 'This document has no kind')],
    ['in a list', `- ${two.trimEnd().replace(/\n/g, '\n  ')}\n`, at(':1:1', 'A document here must be a map')],
    ['UTF-16', Buffer.from(`\ufeff${two}`, 'utf16le'), at(':1:\\d+', 'This file is not UTF-8')],
    ['encrypted', Buffer.from([0, 71, 73, 84, 67, 82, 89, 80, 84, 0, 200, 201]), at(':1:1', 'This file is not UTF-8')],
    [
      'a Git LFS pointer',
      'version https://git-lfs.github.com/spec/v1\noid sha256:4d7a\nsize 12\n',
      at(':1:1', 'This is a Git LFS pointer'),
    ],
    ['nothing in it', '', at('', 'This file is empty')],
  ];
  let ms = 1;
  for (const [what, text, says] of cases) {
    // beside it, a change and a delete that nothing speaks against
    f.put('a/two.yaml', two);
    f.put('a/three.yaml', nap('bfs-three', 1, tag));
    assert.ok((await v.run('ApplyBlueprint', { blueprint: tag })).success, what);
    f.put('a/two.yaml', text);
    rmSync(join(f.dir, 'a/three.yaml'));
    f.put('a/one.yaml', nap('bfs-one', ++ms, tag));
    const info = await plan(tag);
    assert.equal(info.plan_error, undefined, what);
    assert.deepEqual(info.resource_changes.map((d: any) => `${d.kind} ${d.name}`).sort(), ['Delete bfs-three', 'Update bfs-one'], what);
    const held = info.problems.filter((p: any) => p.code === 'err.sync.deletesHeld');
    assert.deepEqual([held.length, held[0].params.names, held[0].level], [1, 'bfs-two', 'warning'], what);
    // twice: what the file declared is not forgotten by a run that could not read it
    for (const again of [false, true]) {
      const u = await v.run('ApplyBlueprint', { blueprint: tag });
      assert.ok(u.success, v.logsOf(u));
      assert.match(v.logsOf(u), says, what);
      assert.match(v.logsOf(u), /Not deleted, though the files as read leave it out: bfs-two\./, `${what} ${again}`);
    }
    assert.deepEqual((await names()).sort(), ['bfs-one', 'bfs-two'], what);
    assert.equal(await napOf('bfs-one'), ms, what);
  }
  // the same document under a name that is not read
  rmSync(join(f.dir, 'a/two.yaml'));
  for (const name of ['two.yamll', 'two.yaml.bak', 'two.txt']) {
    f.put(`a/${name}`, two);
    const said = (await plan(tag)).problems.map((p: any) => p.code);
    assert.deepEqual(said, ['err.sync.misnamed', 'err.sync.deletesHeld'], name);
    rmSync(join(f.dir, 'a', name));
  }
  // moved and broken at once: its name stands in the text
  f.put('b.yaml', two.replace('[bfs-del]', '[bfs-del'));
  assert.deepEqual((await plan(tag)).resource_changes, []);
  rmSync(join(f.dir, 'b.yaml'));
  // commented out, it is taken out
  f.put('a/two.yaml', two.replace(/^/gm, '# '));
  assert.ok((await v.run('ApplyBlueprint', { blueprint: tag })).success);
  assert.deepEqual(await names(), ['bfs-one']);
});

test('files of other tools hold nothing up, and files that are not a blueprint’s are not opened', async () => {
  const tag = 'bfs-tools';
  const f = await onHost(tag, { 'a/one.yaml': nap('bfs-o1', 1, tag), 'a/two.yaml': nap('bfs-o2', 1, tag) }, { delete: true });
  const beside: Record<string, string | Buffer> = {
    'chart/templates/deploy.yaml':
      'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{ .Release.Name }}\n  labels:\n    {{- include "x" . | nindent 4 }}\n',
    'chart/templates/role.yaml': '{{- if .Values.on }}\napiVersion: v1\nkind: Role\nmetadata:\n  name: x\n{{- end }}\n',
    'chart/templates/any.yaml': 'kind: {{ .Values.kind }}\nname: {{ .R }}\n  {{- x }}\n',
    'chart/values.yaml': '',
    'k/kustomization.yaml': 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources: [a.yaml]\n',
    'k/a.yaml': 'apiVersion: v1\nkind: Secret\nmetadata: { name: x }\n',
    'ansible/compose.yml': 'services:\n  {% for s in xs %}\n  {{ s }}: { image: x }\n  {% endfor %}\n',
    'compose.yaml': 'services:\n  a: { image: x }\n  a: { image: y }\n',
    'latin.yaml': Buffer.from('# für\nservices: {}\n', 'latin1'),
    'data.json': '',
    'tsconfig.json': '{\n  // ours\n  "strict": true,\n}\n',
    'notes.txt': 'kind: Workflow files go here: a: b\n',
  };
  for (const [p, t] of Object.entries(beside)) f.put(p, t);
  // what Core may not read is no matter either
  for (const p of ['certs/key', 'a/other.txt']) {
    f.put(p, 'k');
    chmodSync(join(f.dir, p), 0);
  }
  f.put('a/one.yaml', nap('bfs-o1', 5, tag));
  rmSync(join(f.dir, 'a/two.yaml'));
  const info = await plan(tag);
  assert.deepEqual([info.plan_error, info.problems], [undefined, []]);
  const u = await v.run('ApplyBlueprint', { blueprint: tag });
  assert.ok(u.success, v.logsOf(u));
  assert.deepEqual([(await names()).filter((n) => /^bfs-o\d/.test(n)), await napOf('bfs-o1')], [['bfs-o1'], 5]);
  // one that names what would be deleted does hold it
  f.put('compose.yaml', 'services:\n  bfs-o1: { image: x }\n  bfs-o1: { image: y }\n');
  rmSync(join(f.dir, 'a/one.yaml'));
  f.put('a/three.yaml', nap('bfs-o3', 1, tag));
  const held = await plan(tag);
  assert.deepEqual(
    held.resource_changes.map((d: any) => `${d.kind} ${d.name}`),
    ['Create bfs-o3'],
  );
  assert.match(held.problems[0].file, /compose\.yaml$/);
});

test('a path that declares nothing yet is no failure, and Commit goes on beside files that cannot be read', async () => {
  const tag = 'bfs-stub';
  const dir = join(v.dataDir, 'bfs', tag);
  const f = await onHost(
    tag,
    { 'a/one.yaml': nap('bfs-s1', 1, tag), 'b/two.yaml': nap('bfs-s2', 1, tag), 'later.yaml': '# secrets come here\n' },
    { paths: [join(dir, 'a'), join(dir, 'b'), join(dir, 'later.yaml')], delete: true, managed: true },
  );
  const say = (id: string, description: string) => v.write('UpdateResourceDetails', { target: { type: 'Workflow', id }, description });
  const commit = async () => {
    const u = await v.run('SaveToBlueprint', { blueprint: tag });
    assert.ok(u.success, v.logsOf(u));
    return v.logsOf(u);
  };
  // one moves to the other folder, a colleague changes one; applied, Vigil's next change is written
  f.put('b/two.yaml', '# moved\n');
  f.put('a/two.yaml', nap('bfs-s2', 1, tag));
  f.put('a/one.yaml', nap('bfs-s1', 7, tag));
  assert.ok((await v.run('ApplyBlueprint', { blueprint: tag })).success);
  await say('bfs-s1', 'mine');
  await commit();
  assert.match(f.read('a/one.yaml'), /duration_ms: 7[\s\S]*description: mine/);
  // a file that cannot be read is not written again somewhere else; the rest is
  for (const text of [
    '',
    nap('bfs-s2', 1, tag).replace('[bfs-stub]', '[bfs-stub'),
    'version https://git-lfs.github.com/spec/v1\noid sha256:4d\n',
  ]) {
    f.put('a/two.yaml', text);
    await say('bfs-s1', `beside ${text.length}`);
    await say('bfs-s2', `hidden ${text.length}`);
    assert.match(await commit(), /may declare it already: Workflow bfs-s2 \(.*a\/two\.yaml/);
    assert.equal(f.read('a/two.yaml'), text);
    assert.match(f.read('a/one.yaml'), new RegExp(`description: beside ${text.length}`));
  }
  // another tool's file that names it is no declaration
  f.put('a/chart.yaml', 'x: bfs-s3\n  {{- y }}\n');
  const tags = [(await v.read<any[]>('ListTags')).find((x) => x.name === tag).id];
  await v.write('CreateWorkflow', { name: 'bfs-s3', config: { steps: [] } });
  await v.write('UpdateResourceDetails', { target: { type: 'Workflow', id: 'bfs-s3' }, tags });
  await commit();
  assert.match(f.read('a/workflows/bfs-s3.yaml'), /name: bfs-s3/);
  // what a colleague took out and nobody applied is not put back
  rmSync(join(f.dir, 'a/two.yaml'));
  assert.match(await commit(), /left as the files say: Workflow bfs-s2\./);
  assert.ok((await v.run('ApplyBlueprint', { blueprint: tag })).success);
  assert.ok(!(await names()).includes('bfs-s2'));
});

test('what a file says in letters that are not UTF-8 text reads as before, and a \ufffd in one is a letter', async () => {
  const tag = 'bfs-odd';
  const f = await onHost(tag, { 'x.yaml': `${nap('bfs-odd1', 1, tag)}description: "old \ufffd name"\n` }, { managed: true });
  await v.write('UpdateResourceDetails', { target: { type: 'Workflow', id: 'bfs-odd1' }, description: 'new \ufffd name' });
  assert.ok((await v.run('SaveToBlueprint', { blueprint: tag })).success);
  assert.match(f.read('x.yaml'), /description: "?new \ufffd name/);
  f.put('x.yaml', Buffer.from(`${nap('bfs-odd1', 3, tag)}description: für\n`, 'latin1'));
  assert.ok((await v.run('ApplyBlueprint', { blueprint: tag })).success);
  assert.equal(await napOf('bfs-odd1'), 3);
});

test('Commit leaves a .json file alone when nothing changed, and JSON when something did', async () => {
  const tag = 'bfs-json';
  const doc = (name: string, more = '') => `{"kind":"Workflow","name":"${name}","tags":["${tag}"],"config":{"steps":[${more}]}}`;
  const files = {
    'plain.json': doc('bfs-j1'),
    'said.json': doc('bfs-j2', '{"name":"n","enabled":true,"call":"Sleep","params":{"duration_ms":1}}'),
    'mark.json': `\ufeff${doc('bfs-j3')}`,
    'comma.json': `{\n  "kind": "Workflow",\n  "name": "bfs-j4",\n  "tags": ["${tag}"],\n}\n`,
  };
  const f = await onHost(tag, files, { managed: true });
  assert.ok((await v.run('SaveToBlueprint', { blueprint: tag })).success);
  for (const [p, t] of Object.entries(files)) assert.equal(f.read(p), t, p);
  for (const n of [1, 2, 3, 4]) await v.write('UpdateResourceDetails', { target: { type: 'Workflow', id: `bfs-j${n}` }, description: 'd' });
  assert.ok((await v.run('SaveToBlueprint', { blueprint: tag })).success);
  for (const p of Object.keys(files)) assert.equal(JSON.parse(f.read(p).replace(/^\ufeff/, '')).description, 'd', p);
  assert.equal(f.read('plain.json').trim().split('\n').length, 1);
  assert.ok(f.read('mark.json').startsWith('\ufeff{'));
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

test('with deletes on, a mistyped `env: base` keeps the value every environment falls back to', async () => {
  const text = (env: string) => `kind: Secret\nname: BFS_BASE\nenv: ${env}\nvalue: a\n---\nkind: Secret\nname: BFS_REST\nvalue: c\n`;
  const f = await onHost('bfs-base', { 's.yaml': text('base') }, { include_secrets: true, manage_resources: false });
  const before = await v.read('ListStoredSecrets');
  // (only the plan: with deletes on it speaks for every secret there is)
  await v.write('UpdateBlueprint', { blueprint: 'bfs-base', config: { delete: true } });
  f.put('s.yaml', text('bsae'));
  const info = await plan('bfs-base');
  const gone = info.secret_changes.filter((d: any) => /BFS_BASE|BFS_REST/.test(d.name));
  assert.deepEqual([gone, info.problems.map((p: any) => p.code)], [[], ['err.sync.noSuchEnv', 'err.sync.valueKept']]);
  assert.ok(before.secrets.some((x: any) => x.name === 'BFS_BASE'));
});

test('with deletes on, a folder of a repository that became a link holds what it declared; any other link is no matter', async () => {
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
  const push = () => {
    g('add', '-A');
    g('commit', '-qm', 'link');
    g('push', '-q', 'origin', 'HEAD:main');
  };
  g('mv', 'vigil/apps', 'shared');
  symlinkSync('../shared', join(work, 'vigil/apps'));
  writeFileSync(join(work, 'vigil/one.yaml'), nap('bfs-l1', 4, 'bfs-link'));
  push();
  const u = await v.run('ApplyBlueprint', { blueprint: 'bfs-link' });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /vigil\/apps {2}This is behind a link to a folder/);
  assert.deepEqual([(await names()).includes('bfs-l2'), await napOf('bfs-l1')], [true, 4]);
  // read again without a fetch, the page says the same
  const { info } = await v.read('GetBlueprint', { blueprint: 'bfs-link' });
  assert.deepEqual([info.resource_changes, info.problems.map((p: any) => p.code)], [[], ['err.sync.linkedFolder', 'err.sync.deletesHeld']]);
  // back where they were, beside a link to a folder of the same tree: taken out, it goes
  rmSync(join(work, 'vigil/apps'));
  g('mv', 'shared', 'vigil/apps');
  symlinkSync('apps', join(work, 'vigil/latest'));
  push();
  assert.ok((await v.run('ApplyBlueprint', { blueprint: 'bfs-link' })).success);
  rmSync(join(work, 'vigil/apps/two.yaml'));
  writeFileSync(join(work, 'vigil/apps/three.yaml'), nap('bfs-l3', 1, 'bfs-link'));
  push();
  assert.ok((await v.run('ApplyBlueprint', { blueprint: 'bfs-link' })).success);
  assert.deepEqual((await names()).filter((n) => n.startsWith('bfs-l')).sort(), ['bfs-l1', 'bfs-l3']);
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
  // applied from a push Vigil had not seen, and changed here before it looks again
  git.commit(repo, 'main', { 'vigil/b.yaml': nap('bfs-ours', 9, 'bfs-shared') });
  assert.ok((await v.run('ApplyBlueprint', { blueprint: 'bfs-shared' })).success);
  await say('bfs-ours', 'later');
  const last = await v.run('SaveToBlueprint', { blueprint: 'bfs-shared' });
  assert.ok(last.success, v.logsOf(last));
  assert.match(show('vigil/b.yaml'), /duration_ms: 9[\s\S]*description: later/);
});
