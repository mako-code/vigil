/**
 * The folder an app keeps on its server: a rename leaves it where it is, and deleting an app takes its own folder and no
 * other app's. Core's own agent on the dind; the folders are in the Core's temporary data dir.
 *
 *   node --test packages/core/test/app-folders.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIND } from './dind.ts';
import { gitHost } from './git-http.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `afo-${RUN}-`;
const COMPOSE =
  'services:\n  web:\n    image: busybox:1.37\n    command: sleep 3600\n    network_mode: none\n    stop_grace_period: 0s\n    volumes: ["./data:/data"]\n';
let v: Vigil;
const made: string[] = [];
const folder = (name: string, ...more: string[]) => join(v.dataDir, 'agent/apps', `${P}${name}`, ...more);
const ok = (u: any) => assert.ok(u.success, v.logsOf(u));
async function app(name: string, config: Record<string, unknown> = {}): Promise<string> {
  const s = await v.write('CreateApp', {
    name: `${P}${name}`,
    config: { server_id: 'local', source: 'vigil', pull: false, verify_s: 2, compose: COMPOSE, environment: `PW=${name}`, ...config },
  });
  made.push(s.id);
  return s.id;
}
const rename = (id: string, name: string) => v.write('RenameApp', { app: id, name: `${P}${name}` });

before(async () => {
  v = await startCore({});
});
after(async () => {
  for (const id of made) await v?.write('DeleteApp', { app: id }).catch(() => {});
  await v?.stop();
});

test('deleting an app that took over the name of a renamed one leaves the other its folder and files', { timeout: 120_000 }, async () => {
  const first = await app('shop');
  ok(await v.run('DeployApp', { app: first }));
  mkdirSync(folder('shop', 'data'), { recursive: true });
  writeFileSync(folder('shop', 'data', 'orders.db'), 'orders of the first shop');
  await rename(first, 'shop-old');
  const second = await app('shop-new');
  ok(await v.run('DeployApp', { app: second }));
  await rename(second, 'shop');
  await v.write('DeleteApp', { app: second });
  assert.equal(readFileSync(folder('shop', 'data', 'orders.db'), 'utf8'), 'orders of the first shop');
  assert.equal(existsSync(folder('shop-new')), false, 'its own folder, with its env file, is gone');
  ok(await v.run('RestartApp', { app: first }));
});

test('an app renamed after its deploy, or after one that failed, leaves no folder behind', { timeout: 120_000 }, async () => {
  const id = await app('ren');
  ok(await v.run('DeployApp', { app: id }));
  await rename(id, 'ren2');
  await v.write('DeleteApp', { app: id });
  assert.equal(existsSync(folder('ren')), false);

  // its files are written, then an image that is nowhere stops it
  const never = await app('never', { pull: true, compose: COMPOSE.replace('busybox:1.37', '127.0.0.1:1/afo/none:1') });
  assert.equal((await v.run('DeployApp', { app: never })).success, false);
  assert.ok(existsSync(folder('never', '.env')));
  await rename(never, 'never2');
  await v.write('DeleteApp', { app: never });
  assert.equal(existsSync(folder('never')), false);
});

test('a folder another app runs in as files on the host stays', { timeout: 120_000 }, async () => {
  const id = await app('kept');
  ok(await v.run('DeployApp', { app: id }));
  const other = await app('reader', {
    source: 'host',
    directory: folder('kept'),
    compose: '',
    environment: '',
    project_name: `${P}reader`,
  });
  await v.write('DeleteApp', { app: id });
  assert.ok(existsSync(folder('kept', 'compose.yaml')));
  await v.write('DeleteApp', { app: other });
  assert.ok(existsSync(folder('kept', 'compose.yaml')), 'files on the host are never removed');
});

test('a compose file that broke since still lets the app be stopped, started, restarted and deleted', { timeout: 240_000 }, async (t) => {
  const host = await gitHost();
  t.after(() => host.close());
  host.repo('afo/shop', { main: { 'compose.yaml': COMPOSE } });
  const id = await app('broken', {
    source: 'git',
    git_provider: `127.0.0.1:${host.port}`,
    git_https: false,
    repo: 'afo/shop',
    branch: 'main',
    compose: '',
  });
  ok(await v.run('DeployApp', { app: id }));
  const state = () =>
    execFileSync('docker', ['-H', DIND, 'ps', '-a', '--format', '{{.State}}', '--filter', `label=com.docker.compose.project=${P}broken`], {
      encoding: 'utf8',
    }).trim();
  for (const [what, text] of [
    ['not YAML', 'services:\n  web: [unclosed\n'],
    ['a variable that must be set', COMPOSE.replace('busybox:1.37', '${AFO_TAG:?set it}')],
  ]) {
    host.commit('afo/shop', 'main', { 'compose.yaml': text! });
    assert.equal((await v.run('DeployApp', { app: id })).success, false, what);
    ok(await v.run('StopApp', { app: id, timeout_s: 0 }));
    assert.equal(state(), 'exited', what);
    ok(await v.run('StartApp', { app: id, services: ['web'] }));
    const u = await v.run('RestartApp', { app: id });
    ok(u);
    assert.match(v.logsOf(u), /could not be read: restart the project/);
    assert.equal(state(), 'running', what);
  }
  await v.write('DeleteApp', { app: id });
  assert.equal(state(), '', 'nothing of it is left running');
});
