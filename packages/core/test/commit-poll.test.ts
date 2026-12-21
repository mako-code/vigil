/**
 * Check for new commits (deploy_on.poll, modules/commit-poll.ts), against a real Core with its embedded agent on the
 * sandboxed dind (tcp://127.0.0.1:23750):
 *
 *   - what moved, as a pure function (changesOf): the first check notes, a moved head or a new tag runs, the newest of
 *     several tags or releases only;
 *   - a plain git repository on loopback (git-http.ts), read with the agent's git ls-remote: turning it on runs nothing
 *     and writes nothing to Activity; a new commit deploys once; nothing new runs nothing; a tag rule takes only its
 *     tags, exactly that tag's commit; a push a webhook delivered first is not deployed again;
 *   - the GitHub App (fake-github.ts): its API with an installation token for that repository, never in an address; a
 *     release; the app's own checking for what takes its pushes (SetGithubAppPolling), its commit marked;
 *   - who may: Check now needs Operate; the app's checking is for admins.
 *
 * Its own Core; apps and compose projects named cpoll-<run>-… (P), removed after. No network: git and GitHub are on
 * loopback.
 */
import { DIND } from './dind.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { FakeGithub } from './fake-github.ts';
import { changesOf } from '../src/modules/commit-poll.ts';
import { effectiveTriggers } from '@vigil/shared';

const P = `cpoll-${RUN}-`;
const docker = (...args: string[]) => {
  try {
    return execFileSync('docker', ['-H', DIND, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return '';
  }
};
const COMPOSE = (msg: string) =>
  `services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    environment:\n      MSG: "${msg}"\n`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let v: Vigil;
let git: GitHost;
const fake = new FakeGithub();
const made: string[] = [];

before(async () => {
  git = await gitHost();
  await fake.start();
  v = await startCore({ env: { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api }, approveSignUps: true });
});
after(async () => {
  for (const s of await v.read<any[]>('ListApps').catch(() => [])) {
    if (s.name.startsWith(P)) await v.run('DestroyApp', { app: s.id }).catch(() => {});
  }
  for (const p of made) docker('compose', '-p', p, 'down', '--remove-orphans', '-t', '0');
  await v?.stop();
  await git?.close();
  await fake.stop();
});

/** a git app on the loopback host, deploying on its server; its compose project named for the test */
async function gitApp(name: string, repo: string, deploy_on: Record<string, unknown>, o: Record<string, unknown> = {}) {
  made.push(`${P}${name}`);
  return v.write<any>('CreateApp', {
    name: `${P}${name}`,
    config: {
      source: 'git',
      server_id: 'local',
      git_provider: `127.0.0.1:${git.port}`,
      git_https: false,
      repo,
      branch: 'main',
      verify_s: 0,
      deploy_on,
      ...o,
    },
  });
}
const deploys = async (app: string) =>
  (await v.read<any[]>('ListActivity', { target: { type: 'App', id: app }, operation: 'DeployApp' })).sort(
    (a, b) => a.start_ts - b.start_ts,
  );
const pollOf = async (app: string) => (await v.read<any>('GetPushDelivery', { target: { type: 'App', id: app } })).poll;
/** the DeployApp runs after `n`, once there are `want`, finished */
async function newDeploys(app: string, n: number, want = 1) {
  for (let i = 0; i < 150; i++) {
    const xs = await deploys(app);
    if (xs.length >= n + want) return Promise.all(xs.slice(n).map((u) => v.waitUpdate(u.id)));
    await sleep(200);
  }
  throw new Error(`no new deploy of ${app}`);
}

// ------------------------------------------------------------------ what moved (pure)
test('what moved: the first check only notes; a moved head or a new tag runs; of several tags or releases, the newest', () => {
  const t = effectiveTriggers({ push: ['main', 'release/*'], tags: ['v*'], releases: true }, 'main');
  const a = '1'.repeat(40);
  const b = '2'.repeat(40);
  const first = changesOf(undefined, { heads: { main: a, dev: b }, tags: { 'v1.0.0': a, other: b } }, t, 'main');
  assert.deepEqual(first.moved, [], 'nothing moves on the first check');
  assert.deepEqual(first.keep.heads, { main: a }, 'only the branches its triggers take are kept');
  assert.deepEqual(first.keep.tags, { 'v1.0.0': a });
  const next = changesOf(
    first.keep,
    {
      heads: { main: b, dev: a, 'release/2': a },
      tags: { 'v1.0.0': a, 'v1.9.0': b, 'v1.10.0': b, other: a },
      releases: [
        { id: 7, tag: 'v1.9.0', prerelease: false, draft: false, at: 1 },
        { id: 8, tag: 'v1.10.0', prerelease: false, draft: false, at: 2 },
      ],
    },
    t,
    'main',
  );
  assert.deepEqual(
    next.moved.map((m) => [m.kind, m.ref]),
    [
      ['push', 'main'],
      ['push', 'release/2'],
      ['tag', 'v1.10.0'],
      ['release', 'v1.10.0'],
    ],
    'its branch first, a new branch its patterns take, the newest tag by version, the newest release',
  );
  // nothing new: nothing moved
  assert.deepEqual(changesOf(next.keep, { heads: { main: b, 'release/2': a }, tags: next.keep.tags, releases: [] }, t, 'main').moved, []);
  // a pre-release runs only with prereleases; a draft never
  const pre = changesOf(
    next.keep,
    {
      heads: next.keep.heads,
      tags: next.keep.tags,
      releases: [
        { id: 9, tag: 'v2.0.0-rc.1', prerelease: true, draft: false, at: 3 },
        { id: 10, tag: 'v2.0.0', prerelease: false, draft: true, at: 4 },
      ],
    },
    t,
    'main',
  );
  assert.deepEqual(pre.moved, []);
});

// ------------------------------------------------------------------ a plain git repository
test('plain git: turning it on runs nothing; a new commit deploys once, as a push; nothing new runs nothing', async () => {
  git.repo('cp/web', { main: { 'compose.yaml': COMPOSE('one') } });
  const s = await gitApp('web', 'cp/web', { poll: true, poll_interval_s: 60 });
  const before = (await v.read<any[]>('ListActivity', { target: { type: 'App', id: s.id } })).length;
  // the schedule's first check notes where main is, within seconds, and starts nothing
  let p: any;
  for (let i = 0; i < 100 && !(p = await pollOf(s.id))?.checked_at; i++) await sleep(200);
  assert.ok(p?.checked_at, `the first check ran: ${JSON.stringify(p)}`);
  assert.equal(p.on, true);
  assert.equal(p.via, 'poll');
  assert.equal(p.every_s, 60);
  assert.equal(p.noted, true);
  assert.equal(p.error, undefined, p.error);
  assert.equal(
    (await v.read<any[]>('ListActivity', { target: { type: 'App', id: s.id } })).length,
    before,
    'a check on the schedule writes nothing to Activity',
  );
  assert.equal((await deploys(s.id)).length, 0);

  // a new commit: Check now hands it to runHook, which deploys it as whoever saved the app
  const sha = git.commit('cp/web', 'main', { 'compose.yaml': COMPOSE('two') });
  const check = await v.run('CheckForCommits', { app: s.id });
  assert.ok(check.success, v.logsOf(check));
  assert.match(v.logsOf(check), new RegExp(`main moved to ${sha.slice(0, 7)}: DeployApp started`));
  const [u] = await newDeploys(s.id, 0);
  assert.ok(u.success, v.logsOf(u));
  assert.equal(JSON.parse(u.other_data ?? '{}').parent, 'webhook:poll', 'its run is a push’s');
  assert.match(docker('inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', `${P}web-app-1`), /MSG=two/);
  assert.ok((await pollOf(s.id)).found_at, 'when it last found something is kept');

  // nothing new: no deploy
  const again = await v.run('CheckForCommits', { app: s.id });
  assert.match(v.logsOf(again), /Nothing moved since the last check/);
  await sleep(1500);
  assert.equal((await deploys(s.id)).length, 1, 'an unchanged commit deploys nothing');
});

test('plain git: a tag rule takes only its tags, and deploys exactly that tag; a push to main is no tag', async () => {
  git.repo('cp/tags', { main: { 'compose.yaml': COMPOSE('t0') } });
  const s = await gitApp('tags', 'cp/tags', { tags: ['v*'], poll: true });
  const first = await v.run('CheckForCommits', { app: s.id });
  assert.ok(first.success, v.logsOf(first));
  assert.match(v.logsOf(first), /The first check notes where each branch and tag is/);

  git.commit('cp/tags', 'main', { 'compose.yaml': COMPOSE('t1') });
  const tagged = git.tag('cp/tags', 'v1.0.0', 'main', 'the first release');
  git.tag('cp/tags', 'nightly-1');
  const check = await v.run('CheckForCommits', { app: s.id });
  assert.match(v.logsOf(check), new RegExp(`The tag v1\\.0\\.0 is new at ${tagged.slice(0, 7)}: DeployApp started`), v.logsOf(check));
  assert.doesNotMatch(v.logsOf(check), /nightly-1|main moved/, 'a tag its patterns do not match, and a push, run nothing');
  const [u] = await newDeploys(s.id, 0);
  assert.ok(u.success, v.logsOf(u));
  assert.deepEqual(JSON.parse(u.other_data).ref, { kind: 'tag', name: 'v1.0.0' }, 'exactly the tag');
  assert.equal((await v.read<any>('GetApp', { app: s.id })).info.deployed_commit, tagged);
  assert.match(docker('inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', `${P}tags-app-1`), /MSG=t1/);

  git.commit('cp/tags', 'main', { 'compose.yaml': COMPOSE('t2') });
  const quiet = await v.run('CheckForCommits', { app: s.id });
  assert.match(v.logsOf(quiet), /Nothing moved since the last check/);
  await sleep(1000);
  assert.equal((await deploys(s.id)).length, 1);
});

test('a push its webhook delivered first is not deployed again when a check finds it', async () => {
  git.repo('cp/dup', { main: { 'compose.yaml': COMPOSE('d0') } });
  const secret = 'cpoll-webhook-secret';
  const s = await gitApp('dup', 'cp/dup', { poll: true }, { webhook_secret: secret });
  await v.run('CheckForCommits', { app: s.id });
  const next = (await pollOf(s.id)).next_at;
  assert.ok(next, 'the manual check scheduled the next check');
  const sha = git.commit('cp/dup', 'main', { 'compose.yaml': COMPOSE('d1') });
  const body = JSON.stringify({
    ref: 'refs/heads/main',
    after: sha,
    repository: { full_name: 'cp/dup', pushed_at: Math.floor(Date.now() / 1000) },
    head_commit: { id: sha, timestamp: new Date().toISOString() },
  });
  const r = await fetch(`${v.url}/listener/github/app/${s.id}/deploy`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': `cpoll-${Date.now()}`,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
    body,
  });
  assert.equal(r.status, 202, await r.clone().text());
  const [u] = await newDeploys(s.id, 0);
  assert.ok(u.success, v.logsOf(u));
  assert.equal((await pollOf(s.id)).next_at, next, 'deploy state updates keep the existing poll schedule');
  const check = await v.run('CheckForCommits', { app: s.id });
  assert.match(
    v.logsOf(check),
    new RegExp(`main moved to ${sha.slice(0, 7)}: nothing runs\\. main at ${sha.slice(0, 7)} came by webhook already`),
  );
  await sleep(1000);
  assert.equal((await deploys(s.id)).length, 1, 'one push, one deploy');
});

// ------------------------------------------------------------------ the GitHub App
test('the GitHub App: its API with a token for that repository (never in an address); a new commit and a release deploy', async () => {
  fake.makeApp(
    {
      name: 'Vigil poll',
      default_permissions: { contents: 'read', metadata: 'read', statuses: 'write' },
      default_events: ['push', 'release'],
    },
    { login: 'acme', type: 'Organization' },
  );
  fake.install({ account: 'acme' });
  fake.addRepo('acme/polled', { 'compose.yaml': COMPOSE('a0') });
  await v.write('RegisterGithubApp', {
    app_id: fake.app!.id,
    private_key: fake.app!.pem,
    webhook_secret: fake.app!.webhook_secret,
    server_url: fake.base,
  });
  made.push(`${P}gh`);
  const s = await v.write<any>('CreateApp', {
    name: `${P}gh`,
    config: {
      source: 'git',
      server_id: 'local',
      git_provider: fake.host,
      git_https: false,
      repo: 'acme/polled',
      branch: 'main',
      verify_s: 0,
      deploy_on: { push: ['main'], releases: true, poll: true },
    },
  });
  const first = await v.run('CheckForCommits', { app: s.id });
  assert.match(v.logsOf(first), /acme\/polled, read through the GitHub App/, v.logsOf(first));
  const sha = fake.commit('acme/polled', { 'compose.yaml': COMPOSE('a1') }, 'a1');
  const check = await v.run('CheckForCommits', { app: s.id });
  assert.match(v.logsOf(check), new RegExp(`main moved to ${sha.slice(0, 7)}: DeployApp started`), v.logsOf(check));
  const [u] = await newDeploys(s.id, 0);
  assert.ok(u.success, v.logsOf(u));
  assert.ok(fake.apiCalls.includes('GET /repos/acme/polled/git/matching-refs/heads'), fake.apiCalls.join('\n'));
  assert.ok(
    fake.apiCalls.includes('GET /repos/acme/polled/releases?per_page=20') || fake.apiCalls.includes('GET /repos/acme/polled/releases'),
  );
  for (const c of fake.apiCalls) assert.doesNotMatch(c, /gh[pousr]_|access_token=|token=/, `no token in an address: ${c}`);
  for (const t of fake.tokens) assert.ok(!v.output().includes(t.token), 'no token in Core’s log');

  // a release, published after the last check: exactly its tag
  fake.release('acme/polled', 'v2.0.0');
  const rel = await v.run('CheckForCommits', { app: s.id });
  assert.match(v.logsOf(rel), /The release v2\.0\.0 is new at [0-9a-f]{7}: DeployApp started/, v.logsOf(rel));
  const [, r2] = await newDeploys(s.id, 0, 2);
  assert.ok(r2.success, v.logsOf(r2));
  assert.deepEqual(JSON.parse(r2.other_data).ref, { kind: 'tag', name: 'v2.0.0' });
});

test('the app’s own checking: everything that takes its pushes is checked as its push, its commit marked; admins only', async () => {
  made.push(`${P}ghapp`);
  fake.addRepo('acme/apppoll', { 'compose.yaml': COMPOSE('b0') });
  const s = await v.write<any>('CreateApp', {
    name: `${P}ghapp`,
    config: {
      source: 'git',
      server_id: 'local',
      git_provider: fake.host,
      git_https: false,
      repo: 'acme/apppoll',
      branch: 'main',
      verify_s: 0,
      deploy_on: { github_app: true },
    },
  });
  assert.equal((await pollOf(s.id)).on, false, 'off until the app’s checking is on');
  await assert.rejects(v.execute('CheckForCommits', { app: s.id }), /409/, 'nothing to check while it is off');
  const joe = await v.as('cpoll-joe', 'cpoll-joe-password-1');
  await assert.rejects(joe.write('SetGithubAppPolling', { on: true }), /403/);
  await v.write('SetGithubAppPolling', { on: true });
  assert.equal((await v.read<any>('GetGithubApp')).poll, true);
  const p = await pollOf(s.id);
  assert.equal(p.on, true);
  assert.equal(p.via, 'github-app');
  await v.run('CheckForCommits', { app: s.id });
  const sha = fake.commit('acme/apppoll', { 'compose.yaml': COMPOSE('b1') }, 'b1');
  const check = await v.run('CheckForCommits', { app: s.id });
  assert.match(v.logsOf(check), /DeployApp started/, v.logsOf(check));
  const [u] = await newDeploys(s.id, 0);
  assert.ok(u.success, v.logsOf(u));
  for (let i = 0; i < 50 && !fake.statuses.some((x) => x.sha === sha && x.state === 'success'); i++) await sleep(200);
  assert.deepEqual(
    fake.statuses.filter((x) => x.sha === sha && x.context === `vigil/app/${P}ghapp`).map((x) => x.state),
    ['pending', 'success'],
    'its commit is marked as a delivered push’s is',
  );
  await v.write('SetGithubAppPolling', { on: false });
  assert.equal((await pollOf(s.id)).on, false);
});

// ------------------------------------------------------------------ who may
test('Check now needs Operate on the app; what it stands at, View', async () => {
  git.repo('cp/who', { main: { 'compose.yaml': COMPOSE('w0') } });
  const s = await gitApp('who', 'cp/who', { poll: true });
  const ann = await v.as('cpoll-ann', 'cpoll-ann-password-1');
  const annId = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'cpoll-ann').id;
  await assert.rejects(ann.read('GetPushDelivery', { target: { type: 'App', id: s.id } }), /403|404/);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: annId },
    resource_target: { type: 'App', id: s.id },
    permission: { level: 'View', specific: [] },
  });
  assert.equal((await ann.read<any>('GetPushDelivery', { target: { type: 'App', id: s.id } })).poll.on, true);
  await assert.rejects(ann.execute('CheckForCommits', { app: s.id }), /403/);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: annId },
    resource_target: { type: 'App', id: s.id },
    permission: { level: 'Operate', specific: [] },
  });
  const u = await ann.execute<any>('CheckForCommits', { app: s.id });
  assert.ok((await v.waitUpdate(u.id)).success);
  // a setting out of its range is refused with what it takes
  await assert.rejects(v.write('UpdateApp', { app: s.id, config: { deploy_on: { poll_interval_s: 30 } } }), /60 seconds or more/);
});
