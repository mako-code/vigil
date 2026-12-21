/**
 * Repository search, clone commands, unmanaged kinds and missing objects, against a real Core (its embedded agent on
 * the sandboxed dind), a fake GitHub (fake-github.ts: never the real one) and a plain-http git host on loopback
 * (git-http.ts).
 *   - ListGitRepos refuses an address (URL, scp-style, a host) and never sends it to GitHub's search.
 *   - A repo's first clone runs its after-clone commands once (on_clone only), a pull runs on_pull.
 *   - A sync whose files declare kinds it does not manage says so (info.unmanaged), and stops saying it once it does.
 *   - A container or volume the server does not have is a 404, not a 500 (and the volume's usage too).
 *   - GetPushDelivery: whether a push can reach a resource (its webhook has delivered; the GitHub App), View on it.
 * Its resources are named ux1t-*, removed after.
 *
 *   node --test packages/core/test/git-search-and-not-found.test.ts
 */
import { resourceKey, type ResourceType } from '@vigil/shared';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startCore, type Vigil } from './helpers.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { FakeGithub } from './fake-github.ts';

let v: Vigil;
let host: GitHost;
const fake = new FakeGithub();
const made: { type: string; id: string }[] = [];

before(async () => {
  host = await gitHost();
  host.repo('ux1t/site', { main: { 'compose.yaml': 'services:\n  web:\n    image: busybox:1.37\n', 'README.md': 'ux1t\n' } });
  await fake.start();
  v = await startCore({ port: 9479, env: { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api } });
});
after(async () => {
  for (const r of made.reverse()) await v.write(`Delete${r.type}`, { [resourceKey(r.type as ResourceType)]: r.id }).catch(() => {});
  await v?.stop();
  await host?.close();
  await fake.stop();
});

// Core's public search goes to the GitHub VIGIL_GITHUB_API_URL names: here the fake, never the real one
test('ListGitRepos: an address typed into the search is refused before any search is made', async () => {
  const calls = fake.apiCalls.length;
  for (const q of [
    'http://127.0.0.1:9145/x/site.git',
    'git@gitlab.example.com:team/app.git',
    'https://gitlab.com/team/app',
    'gitlab.example.com/team/app',
    '10.0.0.5:3000/team/app',
    'ssh://git@host/x/y',
    'https:',
  ]) {
    await assert.rejects(v.read('ListGitRepos', { provider: 'github.com', query: q }), /400.*address/, q);
  }
  assert.equal(fake.apiCalls.length, calls, 'nothing was asked of GitHub');
});

test('ListGitRepos searches the configured GitHub once and handles a repository with no pushes', async () => {
  fake.publicRepos.add('ux1t/plain');
  const calls = fake.apiCalls.length;
  const search = () => v.read('ListGitRepos', { provider: 'github.com', query: 'plain' });
  const result = await search();
  assert.deepEqual(result, [
    {
      repo: 'ux1t/plain',
      private: false,
      description: '',
      default_branch: 'main',
      pushed_at: 0,
      stars: 3,
      language: null,
      url: `${fake.base}/ux1t/plain`,
    },
  ]);
  assert.deepEqual(await search(), result);
  assert.deepEqual(fake.apiCalls.slice(calls), ['GET /search/repositories']);
});

test("a workflow's checkout runs its commands once on the first clone, and once after each pull", { timeout: 120_000 }, async () => {
  const cmd = 'test -f compose.yaml\necho ran-once >> .ux1t-runs';
  const wf = await v.write('CreateWorkflow', {
    name: 'ux1t-site-checkout',
    config: {
      steps: [
        {
          kind: 'checkout',
          name: 'Site',
          server: 'local',
          git_provider: `127.0.0.1:${host.port}`,
          git_https: false,
          repo: 'ux1t/site',
          branch: 'main',
          path: 'repos/ux1t-site',
          commands: cmd,
        },
      ],
    },
  });
  made.push({ type: 'Workflow', id: wf.id });
  const c = await v.run('RunWorkflow', { workflow: wf.id });
  assert.ok(c.success, v.logsOf(c));
  const stages = c.logs.map((l: any) => l.stage);
  assert.ok(stages.includes('On clone'), stages.join(', '));
  assert.ok(!stages.includes('On pull'), `a clone runs its commands once: ${stages.join(', ')}`);
  const p = await v.run('RunWorkflow', { workflow: wf.id });
  assert.ok(p.success, v.logsOf(p));
  const pulled = p.logs.map((l: any) => l.stage);
  assert.ok(pulled.includes('On pull') && !pulled.includes('On clone'), pulled.join(', '));
});

test('a sync says what its files declare that it does not manage, and stops once it manages it', async () => {
  const text = 'kind: Secret\nname: UX1T_A\nvalue: one\nis_secret: false\n---\nkind: Secret\nname: UX1T_B\nvalue: two\nis_secret: false\n';
  const s = await v.write('CreateBlueprint', {
    name: 'ux1t-vars',
    config: { file_contents: text, manage_resources: true, include_secrets: false, manage_user_groups: false },
  });
  made.push({ type: 'Blueprint', id: s.id });
  await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  let r = await v.read('GetBlueprint', { blueprint: s.id });
  assert.deepEqual(r.info.unmanaged, { secrets: 2 }, JSON.stringify(r.info.unmanaged));
  assert.equal(r.info.secret_changes.length, 0, 'nothing of what it does not manage is planned');
  await v.write('UpdateBlueprint', { blueprint: s.id, config: { include_secrets: true } });
  await v.write('RefreshBlueprintPlan', { blueprint: s.id });
  r = await v.read('GetBlueprint', { blueprint: s.id });
  assert.deepEqual(r.info.unmanaged, {}, JSON.stringify(r.info.unmanaged));
  assert.equal(r.info.secret_changes.length, 2);
});

test('a container or a volume the server does not have is not found (404), not a failure', async () => {
  await assert.rejects(v.read('InspectContainer', { server: 'local', container: 'ux1t-no-such-container' }), /^Error: 404|404/);
  await assert.rejects(v.read('BrowseVolume', { server: 'local', volume: 'ux1t-no-such-volume', path: '/' }), /404/);
  await assert.rejects(
    v.read('GetVolumeUsage', { server: 'local', volume: 'ux1t-no-such-volume' }),
    /404.*No volume named ux1t-no-such-volume/,
  );
  // a real failure is still one: a name that is no volume name, refused by the server's agent in its words (faults.ts)
  await assert.rejects(
    v.read('BrowseVolume', { server: 'local', volume: '-bad name', path: '/' }),
    /502: The server reported an error: -bad name is not a volume name|400/,
  );
});

test('GetPushDelivery: a push reaches a resource once its webhook has delivered; View on it is needed', async () => {
  const s = await v.write('CreateApp', {
    name: 'ux1t-hook',
    config: { server_id: 'local', compose: 'services:\n  web:\n    image: busybox:1.37\n', webhook_secret: 'ux1t-secret', branch: 'main' },
  });
  made.push({ type: 'App', id: s.id });
  let d = await v.read('GetPushDelivery', { target: { type: 'App', id: s.id } });
  assert.deepEqual(d, { github_app: false, poll: { on: false } }, 'nothing has delivered, there is no app, and nothing checks for commits');
  const body = JSON.stringify({ ref: 'refs/heads/main', after: 'abc123', repository: { full_name: 'ux1t/site' }, ux1t: Date.now() });
  const sig = `sha256=${createHmac('sha256', 'ux1t-secret').update(body).digest('hex')}`;
  const r = await fetch(`${v.url}/listener/github/app/${s.id}/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig, 'x-github-event': 'push' },
    body,
  });
  assert.ok(r.status < 300, `${r.status} ${await r.text()}`);
  d = await v.read('GetPushDelivery', { target: { type: 'App', id: s.id } });
  assert.ok(typeof d.webhook_received_at === 'number' && d.webhook_received_at > Date.now() - 60_000, JSON.stringify(d));
  // someone who cannot read the app learns nothing about it
  await v.write('CreateLocalUser', { username: 'ux1t-nobody', password: 'ux1t-nobody-pw' }).catch(() => {});
  const nobody = await v.as('ux1t-nobody', 'ux1t-nobody-pw');
  await assert.rejects(nobody.read('GetPushDelivery', { target: { type: 'App', id: s.id } }), /403|404/);
  await assert.rejects(v.read('GetPushDelivery', { target: { type: 'Server', id: 'local' } }), /400/);
});
