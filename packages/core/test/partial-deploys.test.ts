/**
 * A deploy of some services is about those: while the others still run an earlier secret, environment, compose text or
 * commit, the app says so, and Deploy if changed brings them. Core's own agent on the dind, git on loopback.
 *
 *   node --test packages/core/test/partial-deploys.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DIND } from './dind.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `pdp-${RUN}-`;
let v: Vigil;
let host: GitHost;
const apps: string[] = [];
const ok = (u: any) => assert.ok(u.success, v.logsOf(u));
const compose = (label = 'one') =>
  `services:\n${['web', 'worker']
    .map(
      (x) =>
        `  ${x}:\n    image: busybox:1.37\n    command: sleep 3600\n    network_mode: none\n    stop_grace_period: 0s\n    environment:\n      PW: \${PW:-}\n    labels: { rel: "${label}" }\n`,
    )
    .join('')}`;
const see = (name: string, format: string) =>
  execFileSync('docker', ['-H', DIND, 'inspect', '-f', format, `${P}${name}-1`], { encoding: 'utf8' }).trim();
const pw = (name: string) => /PW=([^" ]*)/.exec(see(name, '{{json .Config.Env}}'))?.[1];
const rel = (name: string) => see(name, '{{index .Config.Labels "rel"}}');
async function app(name: string, config: Record<string, unknown>): Promise<string> {
  const s = await v.write('CreateApp', { name: `${P}${name}`, config: { server_id: 'local', pull: false, verify_s: 2, ...config } });
  apps.push(s.id);
  ok(await v.run('DeployApp', { app: s.id }));
  return s.id;
}
const web = (id: string) => v.run('DeployApp', { app: id, services: ['web'] });
const ifChanged = (id: string) => v.run('DeployApp', { app: id, only_if_changed: true });
const changed = async (id: string) => (await v.read<any[]>('ListApps')).find((x) => x.id === id).info.secrets_changed;

before(async () => {
  host = await gitHost();
  v = await startCore({});
});
after(async () => {
  for (const id of apps) await v?.write('DeleteApp', { app: id }).catch(() => {});
  await v?.stop();
  await host?.close();
});

test('a secret that changed: the services left out still run the old value, and the app says so', { timeout: 240_000 }, async () => {
  await v.write('CreateSecret', { path: '/', name: 'PDP_PW', value: 'old-pass-1' });
  const id = await app('sec', { source: 'vigil', compose: compose(), environment: 'PW=${{ secrets.PDP_PW }}' });
  // nothing changed: a deploy of one service leaves nothing to say
  ok(await web(id));
  assert.match(v.logsOf(await ifChanged(id)), /Nothing changed since the last deploy/);
  await v.write('SetSecrets', { changes: [{ name: 'PDP_PW', value: 'new-pass-2' }] });
  ok(await web(id));
  assert.deepEqual([pw('sec-web'), pw('sec-worker')], ['new-pass-2', 'old-pass-1']);
  assert.deepEqual(await changed(id), ['PDP_PW']);
  const u = await ifChanged(id);
  ok(u);
  assert.match(v.logsOf(u), /The value of PDP_PW changed since the last deploy/);
  assert.equal(pw('sec-worker'), 'new-pass-2');
  assert.deepEqual(await changed(id), []);
  assert.match(v.logsOf(await ifChanged(id)), /Nothing changed since the last deploy/);
});

test('so with the environment and the compose text', { timeout: 240_000 }, async () => {
  const id = await app('env', { source: 'vigil', compose: compose(), environment: 'PW=one' });
  await v.write('UpdateApp', { app: id, config: { environment: 'PW=two' } });
  ok(await web(id));
  ok(await web(id));
  assert.match(v.logsOf(await ifChanged(id)), /Its environment changed/);
  assert.equal(pw('env-worker'), 'two');
  await v.write('UpdateApp', { app: id, config: { compose: compose('two') } });
  ok(await web(id));
  assert.deepEqual([rel('env-web'), rel('env-worker')], ['two', 'one']);
  assert.match(v.logsOf(await ifChanged(id)), /The compose files changed/);
  assert.equal(rel('env-worker'), 'two');
});

test('and with a new commit', { timeout: 240_000 }, async () => {
  host.repo('pdp/shop', { main: { 'compose.yaml': compose() } });
  const id = await app('git', {
    source: 'git',
    git_provider: `127.0.0.1:${host.port}`,
    git_https: false,
    repo: 'pdp/shop',
    branch: 'main',
  });
  const first = (await v.read('GetApp', { app: id })).info.deployed_commit;
  host.commit('pdp/shop', 'main', { 'compose.yaml': compose('two') });
  ok(await web(id));
  assert.equal((await v.read('GetApp', { app: id })).info.deployed_commit, first);
  ok(await ifChanged(id));
  assert.equal(rel('git-worker'), 'two');
  assert.notEqual((await v.read('GetApp', { app: id })).info.deployed_commit, first);
});

test('a roll back puts back what each service ran, never what was saved and not deployed', { timeout: 300_000 }, async () => {
  const service = (name: string, rel: string, cmd = 'sleep 3600') =>
    `  ${name}:\n    image: busybox:1.37\n    command: ${cmd}\n    network_mode: none\n    stop_grace_period: 0s\n    labels: { rel: "${rel}" }\n`;
  const files = (web: string, worker: string, cmd?: string) => ({
    compose: `services:\n${service('web', web, cmd)}${service('worker', worker)}`,
  });
  const BAD = 'sh -c "exit 3"';
  const id = await app('back', { source: 'vigil', ...files('one', 'one') });
  // the worker's change is saved, and only web is deployed
  await v.write('UpdateApp', { app: id, config: files('two', 'saved') });
  ok(await web(id));
  assert.deepEqual([rel('back-web'), rel('back-worker')], ['two', 'one']);
  const since = see('back-worker', '{{.State.StartedAt}}');
  await v.write('UpdateApp', { app: id, config: files('three', 'saved', BAD) });
  let u = await web(id);
  assert.equal(u.success, false);
  assert.equal(JSON.parse(u.other_data).rolled_back.ok, true, v.logsOf(u));
  assert.deepEqual([rel('back-web'), rel('back-worker')], ['two', 'one']);
  assert.equal(see('back-worker', '{{.State.StartedAt}}'), since, 'the other one is not touched');
  // the whole app: each goes back to its own
  u = await v.run('DeployApp', { app: id });
  assert.equal(u.success, false);
  assert.equal(JSON.parse(u.other_data).rolled_back.ok, true, v.logsOf(u));
  assert.deepEqual([rel('back-web'), rel('back-worker')], ['two', 'one']);
  assert.match(v.logsOf(await ifChanged(id)), /The compose files changed/);
  // by hand, to that same deploy of web alone
  await v.write('UpdateApp', { app: id, config: files('four', 'four') });
  ok(await v.run('DeployApp', { app: id }));
  assert.deepEqual([rel('back-web'), rel('back-worker')], ['four', 'four']);
  const h = await v.read<any[]>('ListAppDeployHistory', { app: id });
  ok(await v.run('RollbackApp', { app: id, history_id: h[1].id }));
  assert.deepEqual([rel('back-web'), rel('back-worker')], ['two', 'one']);
});
