/**
 * An app of files on the host: its folder is someone's own, and Vigil writes no compose file or env file of theirs there,
 * whatever it deploys: a release that is rolled back by itself, by hand, or that no longer has the file.
 *
 *   node --test packages/core/test/host-folder-files.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIND } from './dind.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `hff-${RUN}-`;
let v: Vigil;
let root = '';
const apps: string[] = [];
const ok = (u: any) => assert.ok(u.success, v.logsOf(u));
const compose = (rel: string, command = 'sleep 3600') =>
  `# mine: ${rel}\nservices:\n  web:\n    image: busybox:1.37\n    command: ${JSON.stringify(['sh', '-c', command])}\n    network_mode: none\n    stop_grace_period: 0s\n    environment: { V: "\${V:-none}" }\n    volumes: ["./data:/data"]\n    labels: { rel: "${rel}" }\n`;
const see = (name: string, format: string) =>
  execFileSync('docker', ['-H', DIND, 'inspect', '-f', format, `${P}${name}-web-1`], { encoding: 'utf8' }).trim();
const rel = (name: string) => see(name, '{{.State.Status}} {{index .Config.Labels "rel"}}');
const mount = (name: string) => see(name, '{{(index .Mounts 0).Source}}');
const env = (name: string) => /"V=([^"]*)"/.exec(see(name, '{{json .Config.Env}}'))?.[1];
/** every file in a folder with its text */
const all = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { withFileTypes: true, recursive: true })
      .filter((x) => x.isFile())
      .map((x) => [join(x.parentPath, x.name).slice(dir.length + 1), readFileSync(join(x.parentPath, x.name), 'utf8')]),
  );
async function app(name: string, files: Record<string, string>, config: Record<string, unknown> = {}) {
  const dir = join(root, name);
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'more'));
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  const s = await v.write('CreateApp', {
    name: `${P}${name}`,
    config: { server_id: 'local', source: 'host', directory: dir, files: ['compose.yaml'], pull: false, verify_s: 2, ...config },
  });
  apps.push(s.id);
  ok(await v.run('DeployApp', { app: s.id }));
  return { id: s.id as string, dir };
}

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'vigil-hff-'));
  v = await startCore({});
});
after(async () => {
  for (const id of apps) await v?.write('DeleteApp', { app: id }).catch(() => {});
  await v?.stop();
  rmSync(root, { recursive: true, force: true });
});

test('a deploy that fails is rolled back, and the edited files stay as they are', { timeout: 240_000 }, async () => {
  const more = 'services:\n  web:\n    environment: { MORE: "1" }\n';
  const { id, dir } = await app(
    'auto',
    { 'compose.yaml': compose('one'), 'more/extra.yaml': more },
    { files: ['compose.yaml', 'more/extra.yaml'] },
  );
  const at = mount('auto');
  writeFileSync(join(dir, 'compose.yaml'), compose('two', 'exit 3'));
  writeFileSync(join(dir, 'more/extra.yaml'), `# edited\n${more}`);
  const before = all(dir);
  const u = await v.run('DeployApp', { app: id });
  assert.equal(u.success, false);
  assert.equal(JSON.parse(u.other_data).rolled_back.ok, true, v.logsOf(u));
  assert.equal(rel('auto'), 'running one');
  assert.equal(mount('auto'), at, 'the same project folder');
  assert.deepEqual(all(dir), before);
  // what runs is the release put back, and the edit is what the next deploy brings
  const info = (await v.read('GetApp', { app: id })).info;
  assert.deepEqual(
    info.deployed_files.map((f: any) => [f.path, f.contents.split('\n')[0]]),
    [
      ['compose.yaml', '# mine: one'],
      ['more/extra.yaml', 'services:'],
    ],
  );
  writeFileSync(join(dir, 'compose.yaml'), compose('three'));
  const next = await v.run('DeployApp', { app: id, only_if_changed: true });
  ok(next);
  assert.match(v.logsOf(next), /The compose files changed/);
  assert.equal(rel('auto'), 'running three');
});

test('a roll back by hand writes neither the compose file nor an env file of theirs', { timeout: 240_000 }, async () => {
  const { id, dir } = await app('hand', { 'compose.yaml': compose('one') }, { environment: 'V=from Vigil' });
  assert.equal(env('hand'), 'from Vigil');
  // the environment moves out of Vigil, into a file of their own
  await v.write('UpdateApp', { app: id, config: { environment: '' } });
  writeFileSync(join(dir, '.env'), 'V=their own\n');
  writeFileSync(join(dir, 'compose.yaml'), compose('two'));
  ok(await v.run('DeployApp', { app: id }));
  assert.equal(env('hand'), 'their own');
  const before = all(dir);
  const [, first] = await v.read<any[]>('ListAppDeployHistory', { app: id });
  ok(await v.run('RollbackApp', { app: id, history_id: first.id }));
  assert.deepEqual([rel('hand'), env('hand')], ['running one', 'from Vigil']);
  assert.deepEqual(all(dir), before);
  ok(await v.run('RestartApp', { app: id }));
  assert.equal(rel('hand'), 'running one');
  // and again to that release, now the one before the last
  const [now] = await v.read<any[]>('ListAppDeployHistory', { app: id });
  assert.deepEqual(
    now.files.map((f: any) => f.path),
    ['compose.yaml'],
  );
});
