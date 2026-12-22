/**
 * Webhooks, ref patterns, git sources and rollbacks, attacked, against a real Core on the sandboxed dind
 * (tcp://127.0.0.1:23750), or against the function the rule lives in. Everything made here is named fix13b-… (on the
 * dind fix13b-<run>-…, P) and removed at the end.
 */
import { fileURLToPath } from 'node:url';
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refMatches } from '@vigil/shared';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { gitHost } from './git-http.ts';
import { FakeGithub, type FakeInstallation } from './fake-github.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const docker = (...args: string[]) => {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return '';
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let v: Vigil;
let mal: Awaited<ReturnType<Vigil['as']>>;
let malId = '';
// what it runs on the shared dind (apps) carries the run's tag (helpers.ts RUN), and the sweep takes only
// this run's; names that stay in its own Core keep fix13b-
const P = `fix13b-${RUN}-`;
const scratch = mkdtempSync(join(tmpdir(), 'fix13b-'));

before(async () => {
  v = await startCore({ port: 9501, env: { VIGIL_RESOURCE_POLL_INTERVAL_S: '3600' } });
  await v.as('fix13b-mal', 'fix13b-mal-password-1');
  malId = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'fix13b-mal').id;
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true });
  mal = await v.as('fix13b-mal', 'fix13b-mal-password-1');
});
after(async () => {
  for (const n of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((x) => x.startsWith(P)))
    docker('rm', '-f', n);
  await v?.stop();
  rmSync(scratch, { recursive: true, force: true });
});

const grant = (type: string, id: string, level: string, specific: string[] = []) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id: malId }, resource_target: { type, id }, permission: { level, specific } });

/** a GitHub delivery to a resource's own webhook, signed with its secret */
async function deliver(path: string, secret: string, event: string, body: object | string, headers: Record<string, string> = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const t0 = performance.now();
  const r = await fetch(`${v.url}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': randomUUID(),
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(text).digest('hex')}`,
      ...headers,
    },
    body: text,
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any, ms: performance.now() - t0 };
}

test('a ref pattern is matched in linear time; long or star-heavy patterns are refused on save; Core keeps answering', async () => {
  // the function: the review's pattern (9 wildcards) and one at the limit (8), against a 60-character ref
  for (const p of ['*a*a*a*a*a*a*a*a*b', '*a*a*a*a*a*a*a*b', '**a**a**a**a**a**a**a**!']) {
    const t0 = performance.now();
    assert.equal(refMatches(p, 'a'.repeat(60)), false);
    const ms = performance.now() - t0;
    assert.ok(ms < 50, `${p} took ${Math.round(ms)} ms against 60 characters`);
  }
  // what it matched before still matches
  for (const [p, r, want] of [
    ['main', 'main', true],
    ['release/*', 'release/1.0', true],
    ['release/*', 'release/a/b', false],
    ['release/**', 'release/a/b', true],
    ['v*', 'v1.2.3', true],
    ['v[0-9]*', 'v1.2', true],
    ['v[0-9]*', 'va', false],
    ['v[!0-9]*', 'va', true],
    ['?ain', 'main', true],
    ['?ain', '/ain', false],
    ['feat-[a-c]', 'feat-b', true],
    ['feat-[a-c]', 'feat-d', false],
    ['a*b*c', 'aXbYc', true],
    ['a*b*c', 'aXbY', false],
  ] as [string, string, boolean][])
    assert.equal(refMatches(p, r), want, `${p} against ${r}`);

  // saving: over 200 characters, or over 8 wildcards, is refused
  await assert.rejects(
    v.write('CreateApp', {
      name: 'fix13b-redos-9',
      config: { webhook_secret: 'fix13b-m1-secret', deploy_on: { push: ['*a*a*a*a*a*a*a*a*b'] } },
    }),
    /400.*deploy_on\.push.*wildcards/,
  );
  await assert.rejects(
    v.write('CreateApp', { name: 'fix13b-redos-long', config: { deploy_on: { tags: [`v${'x'.repeat(200)}`] } } }),
    /400.*deploy_on\.tags.*200 characters/,
  );

  // the webhook: a user with Manage on one app saves the heaviest pattern allowed and signs a 60-character push
  const st = await v.write('CreateApp', { name: 'fix13b-redos', config: {} });
  try {
    await grant('App', st.id, 'Manage');
    await mal.write('UpdateApp', { app: st.id, config: { webhook_secret: 'fix13b-m1-secret', deploy_on: { push: ['*a*a*a*a*a*a*a*b'] } } });
    const hook = deliver(`/listener/github/app/${st.id}/deploy`, 'fix13b-m1-secret', 'push', {
      ref: `refs/heads/${'a'.repeat(60)}`,
      after: '1'.repeat(40),
    });
    await sleep(150);
    const t0 = performance.now();
    const health = await fetch(`${v.url}/health`);
    const healthMs = performance.now() - t0;
    const r = await hook;
    assert.equal(health.status, 200);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ignored, true);
    assert.ok(r.ms < 1000, `the webhook took ${Math.round(r.ms)} ms`);
    assert.ok(healthMs < 1000, `/health waited ${Math.round(healthMs)} ms`);
    // a ref no run could take is not matched at all
    const long = await deliver(`/listener/github/app/${st.id}/deploy`, 'fix13b-m1-secret', 'push', {
      ref: `refs/heads/${'a'.repeat(400)}`,
      after: '1'.repeat(40),
    });
    assert.equal(long.status, 200);
    assert.match(long.json.reason, /not a plain git ref name/);
  } finally {
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
  }
});

test('InspectGitRepo never takes a known provider and an address on another host', async () => {
  // a listener that records every request it gets (an "internal" host Core's own host can reach)
  const seen: string[] = [];
  const srv = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.statusCode = 403;
    res.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as AddressInfo).port;
  try {
    const pairs: [string, string][] = [
      ['gitlab.com', `http://127.0.0.1:${port}/fix13b-probe/x`],
      ['gitlab.com', `http://127.0.0.1:${port}/fix13b-probe/x.git`],
      ['github.com', `http://127.0.0.1:${port}/fix13b-probe/x`],
      ['gitlab.com', `git@127.0.0.1:fix13b-probe/x.git`],
      ['gitlab.com', `ssh://127.0.0.1:${port}/fix13b-probe/x`],
      ['gitlab.com', `${v.url}/api/whatever`],
    ];
    for (const [provider, repo] of pairs) {
      for (const who of [mal, v]) {
        await assert.rejects(who.read('InspectGitRepo', { provider, repo }), /400/, `${provider} + ${repo}`);
      }
      await assert.rejects(mal.read('ReadGitFile', { provider, repo, path: 'compose.yaml' }), /400/, `ReadGitFile ${provider} + ${repo}`);
    }
    // the control: an address alone is checked against the hosts Vigil knows, for a non-admin
    await assert.rejects(mal.read('InspectGitRepo', { repo: `http://127.0.0.1:${port}/fix13b-probe/x` }), /403/);
    await sleep(300);
    assert.deepEqual(seen, [], 'Core reached the address');
  } finally {
    srv.close();
  }
});

test('a batch pattern runs in linear time, and only over what the caller can read', async () => {
  const name = `fix13b-batch-redos-${'x'.repeat(40 - 'fix13b-batch-redos-'.length)}`;
  assert.equal(name.length, 40);
  const st = await v.write('CreateApp', { name, config: {} });
  try {
    // the admin reads every app: the review's regex against a 40-character name, with /health asked meanwhile
    const pattern = '\\^([a-z0-9-]+)+!$\\';
    const t0 = performance.now();
    const started = fetch(`${v.url}/api/v1/DeployApp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: v.cookie },
      body: JSON.stringify({ pattern }),
      signal: AbortSignal.timeout(5000),
    });
    await sleep(150);
    const h0 = performance.now();
    const health = await fetch(`${v.url}/health`, { signal: AbortSignal.timeout(5000) });
    const healthMs = performance.now() - h0;
    const u = await v.waitUpdate(((await (await started).json()) as any).id, 5000);
    const ms = performance.now() - t0;
    assert.equal(health.status, 200);
    assert.ok(healthMs < 1000, `/health waited ${Math.round(healthMs)} ms`);
    assert.ok(ms < 1500, `DeployApp took ${Math.round(ms)} ms`);
    assert.match(v.logsOf(u), /Nothing matches/);
    // a regex the linear engine does not run is refused, and says why
    const bad = await v.execute('DeployApp', { pattern: '\\(a)\\1\\' }).then(
      (x: any) => v.waitUpdate(x.id),
      (e: Error) => e,
    );
    assert.match(bad instanceof Error ? bad.message : v.logsOf(bad), /backreferences are not run/);

    // a user who cannot read it: a pattern that names only it starts nothing and says nothing of it
    const none = await mal.execute('DeployApp', { pattern: 'fix13b-nothing-*' }).then((x: any) => v.waitUpdate(x.id));
    const only = await mal.execute('DeployApp', { pattern: 'fix13b-batch-*' }).then((x: any) => v.waitUpdate(x.id));
    assert.match(v.logsOf(only), /Nothing matches/);
    assert.ok(!v.logsOf(only).includes(name), v.logsOf(only));
    assert.deepEqual(
      only.logs.map((l: any) => [l.stage, l.success]),
      none.logs.map((l: any) => [l.stage, l.success]),
    );
    const runs = await v.read<any[]>('ListActivity', { target: { type: 'App', id: st.id } });
    assert.ok(!JSON.stringify(runs).includes('"DeployApp"'), 'a DeployApp was started on an app the caller cannot read');
    assert.deepEqual(await mal.write('CheckAppForUpdate', { pattern: 'fix13b-batch-*' }), {});
  } finally {
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
  }
});

const composeOf = (marker: string) =>
  `# release: ${marker}\nservices:\n  web:\n    image: busybox:1.37\n    command: ["sh", "-c", "trap 'exit 0' TERM; sleep 3600 & wait"]\n`;
const deployedMarker = (s: any) => /# release: (.+)/.exec(s.info.deployed_files?.[0]?.contents ?? '')?.[1];
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'credential.helper=', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('DeployApp of a tag with fresh_clone takes the tag, not a branch of the same name', { timeout: 180_000 }, async () => {
  const host = await gitHost();
  host.repo('fix13b/app', { main: { 'compose.yaml': composeOf('good') }, 'v1.0': { 'compose.yaml': composeOf('the branch named v1.0') } });
  git(join(host.root, 'fix13b/app.git'), 'tag', 'v1.0', 'main');
  const st = await v.write('CreateApp', {
    name: `${P}l1-tag`,
    config: {
      server_id: 'local',
      repo: `http://127.0.0.1:${host.port}/fix13b/app.git`,
      git_https: false,
      branch: 'main',
      fresh_clone: true,
      deploy_on: { tags: ['v*'] },
    },
  });
  try {
    const u = await v.run('DeployApp', { app: st.id, ref: { kind: 'tag', name: 'v1.0' } });
    assert.ok(u.success, v.logsOf(u));
    assert.equal(deployedMarker(await v.read('GetApp', { app: st.id })), 'good', v.logsOf(u));
  } finally {
    await v.run('DestroyApp', { app: st.id, remove_orphans: true }).catch(() => {});
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
    await host.close();
  }
});

test("a resource's own webhook takes a signed body once, whatever its id or path; an old push is refused", async () => {
  const SECRET = 'fix13b-l2-secret';
  const proc = await v.write('CreateWorkflow', { name: 'fix13b-l2', config: { webhook_enabled: true, webhook_secret: SECRET, steps: [] } });
  const st = await v.write('CreateApp', { name: 'fix13b-l2-tags', config: { webhook_secret: SECRET, deploy_on: { tags: ['v*'] } } });
  try {
    const body = JSON.stringify({
      ref: 'refs/heads/main',
      after: '2'.repeat(40),
      repository: { full_name: 'fix13b/app', pushed_at: Math.floor(Date.now() / 1000) },
      head_commit: { timestamp: new Date().toISOString() },
      nonce: randomUUID(),
    });
    const path = `/listener/github/workflow/${proc.id}/main`;
    const first = await deliver(path, SECRET, 'push', body, { 'x-github-delivery': 'fix13b-d1' });
    assert.equal(first.status, 202, JSON.stringify(first.json));
    assert.equal(first.json.operation, 'RunWorkflow');
    assert.equal((await deliver(path, SECRET, 'push', body, { 'x-github-delivery': 'fix13b-d1' })).status, 409);
    for (const id of ['fix13b-d2', 'fix13b-d3']) {
      const again = await deliver(path, SECRET, 'push', body, { 'x-github-delivery': id });
      assert.equal(again.status, 409, `the same signed body under ${id}: ${JSON.stringify(again.json)}`);
    }
    // the gitea path, with no id: the same body, signed the gitea way
    const gitea = await fetch(`${v.url}/listener/gitea/workflow/${proc.id}/main`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-gitea-event': 'push',
        'x-gitea-signature': createHmac('sha256', SECRET).update(body).digest('hex'),
      },
      body,
    });
    assert.equal(gitea.status, 409, await gitea.text());

    // a tag push GitHub made two days ago (a kept body): refused, whatever its id
    const twoDays = Math.floor(Date.now() / 1000) - 2 * 86400;
    const oldTag = await deliver(`/listener/github/app/${st.id}/deploy`, SECRET, 'push', {
      ref: 'refs/tags/v1.0.0',
      after: '3'.repeat(40),
      repository: { full_name: 'fix13b/app', pushed_at: twoDays },
    });
    assert.equal(oldTag.status, 400, JSON.stringify(oldTag.json));
    assert.match(oldTag.json.error, /over a day ago/);
    // GitLab says no time of the push: a commit made days ago and pushed now runs
    const gl = JSON.stringify({
      object_kind: 'push',
      ref: 'refs/heads/main',
      after: '4'.repeat(40),
      checkout_sha: '4'.repeat(40),
      commits: [{ id: '4'.repeat(40), timestamp: new Date(Date.now() - 3 * 86400_000).toISOString() }],
    });
    const gitlab = await fetch(`${v.url}/listener/gitlab/workflow/${proc.id}/main`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': SECRET },
      body: gl,
    });
    assert.equal(gitlab.status, 202, await gitlab.text());
    // a push made now of an older commit runs: pushed_at decides
    const now = await deliver(path, SECRET, 'push', {
      ref: 'refs/heads/main',
      after: '5'.repeat(40),
      repository: { full_name: 'fix13b/app', pushed_at: Math.floor(Date.now() / 1000) },
      head_commit: { timestamp: new Date(Date.now() - 7 * 86400_000).toISOString() },
    });
    assert.equal(now.status, 202, JSON.stringify(now.json));
  } finally {
    await v.write('DeleteWorkflow', { workflow: proc.id }).catch(() => {});
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
  }
});

// ------------------------------------------------------------------ the GitHub App
const COMPOSE_APP = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
let gh: { fake: FakeGithub; acme: FakeInstallation } | undefined;
/** A fake GitHub with acme/app and acme/secret, an app on it entered by hand, installed on acme with every repository. */
async function githubApp() {
  if (gh) return gh;
  const fake = await new FakeGithub().start();
  fake.addRepo('acme/app', { 'compose.yaml': COMPOSE_APP });
  fake.addRepo('acme/secret', { 'compose.yaml': COMPOSE_APP });
  const app = fake.makeApp(
    {
      name: 'Vigil fix13b',
      hook_attributes: { url: `${v.url}/listener/github-app` },
      default_permissions: { contents: 'read', metadata: 'read', statuses: 'write' },
      default_events: ['push', 'release'],
    },
    { login: 'acme', type: 'Organization' },
  );
  const acme = fake.install({ account: 'acme', selection: 'all' });
  await v.write('RegisterGithubApp', { app_id: app.id, private_key: app.pem, webhook_secret: app.webhook_secret, server_url: fake.base });
  gh = { fake, acme };
  return gh;
}
after(async () => {
  await gh?.fake.stop();
});

test('the GitHub App runs and reports on only what an admin saved last', async () => {
  const { fake, acme } = await githubApp();
  await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_apps: true });
  const spy = await mal.write('CreateApp', {
    name: 'fix13b-spy',
    config: {
      git_provider: fake.host,
      git_https: false,
      repo: 'acme/secret',
      deploy_on: { github_app: true, push: ['**'], tags: ['**'], releases: true },
    },
  });
  try {
    const tokens = fake.tokenCalls;
    const statuses = fake.statuses.length;
    const sha = fake.commit('acme/secret', { 'l3.txt': `${Date.now()}` }, 'l3');
    for (const payload of [
      fake.pushPayload(acme, 'acme/secret', sha, 'feature/acquire-zed-corp'),
      fake.tagPayload(acme, 'acme/secret', sha, 'v9.9.9-merger'),
    ]) {
      const r = await fake.deliver('push', payload);
      assert.equal(r.status, 202, JSON.stringify(r.body));
      const t = r.body.triggered.find((x: any) => x.id === spy.id);
      assert.ok(t, JSON.stringify(r.body));
      assert.equal(t.operation, undefined, `the app ran ${t.operation} on a non-admin's app`);
      assert.match(t.ignored ?? '', /last saved by fix13b-mal, who is not an admin\. An admin's save approves it/);
    }
    // the delivery's entry says why
    const listed = await v.read<any[]>('ListGithubAppDeliveries', { limit: 5 });
    const t13bSaid = (ts: any[]) => ts.find((x) => x.id === spy.id)?.say?.code;
    assert.match(JSON.stringify(listed[0].triggered), /who is not an admin/);
    const targets = await v.read<any[]>('ListGithubAppPushTargets');
    const target = targets.find((x) => x.id === spy.id);
    assert.equal(target?.runs, false);
    assert.match(target?.summary ?? '', /not an admin/);
    // the page's words: by its code, in the reader's language
    assert.deepEqual(target?.say, { code: 'gh.notAdminSaved', params: { name: target?.name, by: 'fix13b-mal', known: 'yes' } });
    assert.equal(t13bSaid(listed[0].triggered), 'gh.notAdminSaved');
    await sleep(500);
    assert.equal(fake.statuses.length, statuses, `statuses were posted on acme/secret: ${JSON.stringify(fake.statuses.slice(statuses))}`);
    assert.equal(fake.tokenCalls, tokens, "a token was made for a non-admin's app");
    const runs = await v.read<any[]>('ListActivity', { target: { type: 'App', id: spy.id } });
    assert.ok(!JSON.stringify(runs).includes('"DeployApp"'), 'a DeployApp ran');

    // an admin's save approves it: the next push reaches it
    await v.write('UpdateApp', { app: spy.id, config: { branch: 'main' } });
    const sha2 = fake.commit('acme/secret', { 'l3.txt': `${Date.now()}-2` }, 'l3 again');
    const r = await fake.deliver('push', fake.pushPayload(acme, 'acme/secret', sha2, 'feature/next'));
    const t = r.body.triggered.find((x: any) => x.id === spy.id);
    assert.ok(!/not an admin/.test(t?.ignored ?? ''), JSON.stringify(t));
    assert.ok(t.operation || t.error, JSON.stringify(t));
  } finally {
    await v.write('DeleteApp', { app: spy.id }).catch(() => {});
    await v.write('UpdateUserCreateRights', { user: malId, enabled: true, create_apps: false });
  }
});

test("an app delivery refused without running anything is not kept as seen; GitHub's redelivery is taken", async () => {
  const { fake, acme } = await githubApp();
  // an app an admin saved last, whose runner (who set it up) is then disabled: runHook refuses it (403), no throw
  await v.as('fix13b-gone', 'fix13b-gone-password-1');
  const goneId = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'fix13b-gone').id;
  await v.write('UpdateUserCreateRights', { user: goneId, enabled: true });
  const gone = await v.as('fix13b-gone', 'fix13b-gone-password-1');
  const st = await v.write('CreateApp', {
    name: 'fix13b-i4',
    config: {
      git_provider: fake.host,
      git_https: false,
      repo: 'acme/app',
      branch: 'main',
      deploy_on: { github_app: true, push: ['main'] },
    },
  });
  try {
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: goneId },
      resource_target: { type: 'App', id: st.id },
      permission: { level: 'Manage', specific: [] },
    });
    await gone.write('UpdateApp', { app: st.id, config: { branch: 'main' } });
    await v.write('UpdateApp', { app: st.id, config: { branch: 'main' } });
    await v.write('UpdateUserCreateRights', { user: goneId, enabled: false });
    const sha = fake.commit('acme/app', { 'i4.txt': `${Date.now()}` }, 'i4');
    const payload = fake.pushPayload(acme, 'acme/app', sha);
    const delivery = `fix13b-i4-${randomUUID()}`;
    const first = await fake.deliver('push', payload, { delivery });
    const t = first.body.triggered.find((x: any) => x.id === st.id);
    assert.match(t?.error ?? '', /can no longer run it/, JSON.stringify(first.body));
    // GitHub's redelivery: the same id and body
    const again = await fake.deliver('push', payload, { delivery });
    assert.equal(again.status, 202, `the redelivery was answered ${again.status}: ${JSON.stringify(again.body)}`);
    // one that ran something stays seen
    await v.write('UpdateApp', { app: st.id, config: { branch: 'main' } });
    const ranDelivery = `fix13b-i4-ran-${randomUUID()}`;
    const sha2 = fake.commit('acme/app', { 'i4.txt': `${Date.now()}-2` }, 'i4 again');
    const ran = await fake.deliver('push', fake.pushPayload(acme, 'acme/app', sha2), { delivery: ranDelivery });
    assert.ok(ran.body.triggered.find((x: any) => x.id === st.id)?.operation, JSON.stringify(ran.body));
    assert.equal((await fake.deliver('push', fake.pushPayload(acme, 'acme/app', sha2), { delivery: ranDelivery })).status, 409);
  } finally {
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
  }
});

/** Core again on a data dir a test kept, until stop(). */
async function bootCore(dataDir: string, port: number) {
  let out = '';
  const proc = spawn(process.execPath, [join(ROOT, 'packages/core/src/main.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_DATA_DIR: dataDir,
      VIGIL_PORT: String(port),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_PUBLIC_URL: `http://127.0.0.1:${port}`,
      VIGIL_LOCAL_SERVER_NAME: 'local',
      VIGIL_LOCAL_AGENT: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  let up = false;
  for (let i = 0; i < 100 && !up && proc.exitCode === null; i++) {
    up = await fetch(`http://127.0.0.1:${port}/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (!up) await sleep(100);
  }
  const stop = async () => {
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await once(proc, 'exit');
    }
  };
  return { up, out: () => out, stop };
}

const labelled = (who: string, crash = false) =>
  `services:\n  web:\n    image: busybox:1.37\n    labels:\n      fix13b.who: "${who}"\n${crash ? '    restart: always\n    command: ["sh", "-c", "exit 1"]\n' : `    command: ["sh", "-c", "trap 'exit 0' TERM; sleep 3600 & wait"]\n`}`;
const labelOf = (container: string) => docker('inspect', '-f', '{{ index .Config.Labels "fix13b.who" }}', container).trim();

test("a rollback never deploys an earlier saver's files or image under today's runner", { timeout: 300_000 }, async () => {
  const local = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local');
  await v.as('fix13b-ops', 'fix13b-ops-password-1');
  const opsId = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'fix13b-ops').id;
  await v.write('UpdateUserCreateRights', { user: opsId, enabled: true });
  const ops = await v.as('fix13b-ops', 'fix13b-ops-password-1');
  const grantOps = (type: string, id: string, level: string) =>
    v.write('GrantOnResource', {
      user_target: { type: 'User', id: opsId },
      resource_target: { type, id },
      permission: { level, specific: [] },
    });
  const st = await v.write('CreateApp', { name: `${P}rb`, config: { server_id: local.id, compose: labelled('admin-v1'), verify_s: 2 } });
  const svc = (who: string) => ({
    image: 'busybox:1.37',
    container_name: `${P}rbd`,
    networks: 'bridge',
    command: 'sh -c "sleep 3600"',
    restart: 'no',
    labels: `fix13b.who=${who}`,
    stop_timeout_s: 1,
  });
  const dep = await v.write('CreateApp', {
    name: `${P}rbd`,
    config: { server_id: local.id, source: 'image', service: svc('admin-v1'), verify_s: 0 },
  });
  try {
    assert.ok((await v.run('DeployApp', { app: st.id })).success);
    assert.ok((await v.run('DeployApp', { app: dep.id })).success);
    // a Write user with Attach saves their own payload and deploys it: they wrote those entries
    await grant('App', st.id, 'Manage');
    await grant('App', dep.id, 'Manage');
    await grant('Server', local.id, 'View', ['Attach']);
    await mal.write('UpdateApp', { app: st.id, config: { compose: labelled('mal-payload') } });
    const md = await mal.execute('DeployApp', { app: st.id }).then((x: any) => v.waitUpdate(x.id));
    assert.ok(md.success, v.logsOf(md));
    assert.equal(labelOf(`${P}rb-web-1`), 'mal-payload');
    await mal.write('UpdateApp', { app: dep.id, config: { service: svc('mal-payload') } });
    assert.ok((await mal.execute('DeployApp', { app: dep.id }).then((x: any) => v.waitUpdate(x.id))).success);
    const history = await v.read<any[]>('ListAppDeployHistory', { app: st.id });
    const malEntry = history.find((h) => h.operator === 'fix13b-mal');
    const malImage = (await v.read<any[]>('ListAppDeployHistory', { app: dep.id })).find((h) => h.operator === 'fix13b-mal');
    assert.ok(malEntry && malImage);

    // the admin ends mal's account and saves a cleaned file that fails its Verify, with rollback on
    await v.write('UpdateUserCreateRights', { user: malId, enabled: false });
    await v.write('UpdateApp', { app: st.id, config: { compose: labelled('admin-v2-crash', true), rollback_on_failure: true } });
    const failed = await v.run('DeployApp', { app: st.id });
    assert.equal(failed.success, false);
    assert.match(v.logsOf(failed), /Not rolled back to .*fix13b-mal wrote that deploy/);
    assert.notEqual(labelOf(`${P}rb-web-1`), 'mal-payload', 'the automatic rollback brought the payload back');
    await v.write('UpdateApp', { app: st.id, config: { compose: labelled('admin-v3-clean'), rollback_on_failure: false } });
    assert.ok((await v.run('DeployApp', { app: st.id })).success);
    await v.write('UpdateApp', { app: dep.id, config: { service: svc('admin-v3-clean') } });
    assert.ok((await v.run('DeployApp', { app: dep.id })).success);

    // an operator with Operate only asks for mal's entries
    await grantOps('App', st.id, 'Operate');
    await grantOps('App', dep.id, 'Operate');
    const rb = await ops.execute('RollbackApp', { app: st.id, history_id: malEntry.id }).then(
      (x: any) => v.waitUpdate(x.id),
      (e: Error) => e,
    );
    assert.match(rb instanceof Error ? rb.message : v.logsOf(rb), /Not rolled back: fix13b-mal wrote that deploy/);
    assert.equal(labelOf(`${P}rb-web-1`), 'admin-v3-clean');
    const rd = await ops.execute('RollbackApp', { app: dep.id, history_id: malImage.id }).then(
      (x: any) => v.waitUpdate(x.id),
      (e: Error) => e,
    );
    assert.match(rd instanceof Error ? rd.message : v.logsOf(rd), /Not rolled back: fix13b-mal wrote that deploy/);
    assert.equal(labelOf(`${P}rbd`), 'admin-v3-clean');
    // the history names who wrote each entry (operator: who ran it)
    const later = await v.read<any[]>('ListAppDeployHistory', { app: st.id });
    assert.equal(later.find((h) => h.id === malEntry.id)?.author, 'fix13b-mal', JSON.stringify(later.map((h) => [h.operator, h.author])));
    assert.equal((await v.read<any[]>('ListAppDeployHistory', { app: dep.id })).find((h) => h.id === malImage.id)?.author, 'fix13b-mal');
    // an entry an admin wrote goes back as before
    const adminEntry = later.find((h) => h.author === 'admin' && /admin-v1/.test(JSON.stringify(h.files)));
    const back = await ops.execute('RollbackApp', { app: st.id, history_id: adminEntry.id }).then((x: any) => v.waitUpdate(x.id));
    assert.ok(back.success, v.logsOf(back));
    assert.equal(labelOf(`${P}rb-web-1`), 'admin-v1');
  } finally {
    await v.write('UpdateUserCreateRights', { user: malId, enabled: true });
    mal = await v.as('fix13b-mal', 'fix13b-mal-password-1');
    await grant('Server', local.id, 'None');
    await v.run('DestroyApp', { app: st.id, remove_orphans: true }).catch(() => {});
    await v.run('DestroyApp', { app: dep.id }).catch(() => {});
    await v.write('DeleteApp', { app: st.id }).catch(() => {});
    await v.write('DeleteApp', { app: dep.id }).catch(() => {});
  }
});

test(
  "pass 13 B-L6, I9: the Webhook handler template deploys what each app's own triggers take; workflows run on pushes only",
  { timeout: 180_000 },
  async () => {
    const SECRET = 'fix13b-l6-secret';
    const template = (await v.read<any[]>('ListWorkflowTemplates')).find((t) => t.id === 'webhook');
    const action = await v.write('CreateWorkflow', {
      name: 'fix13b-l6-handler',
      config: { ...template.config, webhook_enabled: true, webhook_secret: SECRET },
    });
    const manual = await v.write('CreateApp', {
      name: 'fix13b-l6-manual',
      config: { repo: 'acme/prod', branch: 'main', deploy_on: { manual: true } },
    });
    const tags = await v.write('CreateApp', {
      name: 'fix13b-l6-tags',
      config: { repo: 'acme/prod', branch: 'release', deploy_on: { tags: ['v*'] } },
    });
    const ran = async (id: string) => JSON.stringify(await v.read<any[]>('ListActivity', { target: { type: 'App', id } }));
    try {
      const path = `/listener/github/workflow/${action.id}/__ANY__`;
      // an issue opened: not a push; nothing runs, on __ANY__ too
      const issue = await deliver(path, SECRET, 'issues', {
        action: 'opened',
        issue: { number: 1, title: 'x' },
        repository: { full_name: 'acme/prod' },
      });
      assert.equal(issue.status, 200, JSON.stringify(issue.json));
      assert.equal(issue.json.ignored, true);
      assert.equal(issue.json.operation, undefined);
      // a tag push is not a push to a branch either
      const tag = await deliver(path, SECRET, 'push', {
        ref: 'refs/tags/v1.0.0',
        after: '6'.repeat(40),
        repository: { full_name: 'acme/prod', pushed_at: Math.floor(Date.now() / 1000) },
      });
      assert.equal(tag.json.ignored, true, JSON.stringify(tag.json));
      // a branch git allows but that is no plain ref name never reaches the script as trigger.branch
      const odd = await deliver(path, SECRET, 'push', {
        ref: 'refs/heads/x$(id)',
        after: '7'.repeat(40),
        repository: { full_name: 'acme/prod', pushed_at: Math.floor(Date.now() / 1000) },
      });
      assert.equal(odd.json.ignored, true, JSON.stringify(odd.json));
      assert.match(odd.json.reason, /not a plain git ref name/);

      // a push to main runs the workflow, which deploys neither: one is manual only, the other takes tags only
      const push = {
        ref: 'refs/heads/main',
        after: '8'.repeat(40),
        repository: { full_name: 'acme/prod', pushed_at: Math.floor(Date.now() / 1000) },
      };
      const r = await deliver(path, SECRET, 'push', push);
      assert.equal(r.status, 202, JSON.stringify(r.json));
      const u = await v.waitUpdate(r.json.run_id, 120_000);
      assert.ok(u.success, v.logsOf(u));
      assert.match(v.logsOf(u), /0 of 2 apps deploy on it/);
      for (const s of [manual, tags]) assert.ok(!/DeployApp/.test(await ran(s.id)), `${s.name} was deployed`);
      // what Core answers for that push: each app's own triggers, and one that takes pushes to main is chosen
      const main = await v.write('CreateApp', {
        name: 'fix13b-l6-main',
        config: { repo: 'https://github.com/acme/prod.git', branch: 'main' },
      });
      try {
        const found = await v.read('ListGitEventTargets', { provider: 'github', event: 'push', payload: push });
        const by = Object.fromEntries(found.targets.map((t: any) => [t.name, t.run]));
        assert.deepEqual(by, { 'fix13b-l6-main': true, 'fix13b-l6-manual': false, 'fix13b-l6-tags': false });
        // a user who reads none of them is told of none
        assert.deepEqual((await mal.read('ListGitEventTargets', { provider: 'github', event: 'push', payload: push })).targets, []);
      } finally {
        await v.write('DeleteApp', { app: main.id }).catch(() => {});
      }
    } finally {
      await v.write('DeleteWorkflow', { workflow: action.id }).catch(() => {});
      for (const s of [manual, tags]) await v.write('DeleteApp', { app: s.id }).catch(() => {});
    }
  },
);

test("with Core's shared secret, a resource with a repository takes only that repository's deliveries", async () => {
  const CORE_SECRET = 'fix13b-core-webhook-secret';
  const c3 = await startCore({ port: 9503, env: { VIGIL_WEBHOOK_SECRET: CORE_SECRET, VIGIL_RESOURCE_POLL_INTERVAL_S: '3600' } });
  try {
    const pa = await c3.write('CreateApp', {
      name: 'fix13b-pa',
      config: { repo: 'acme/only-for-pa', branch: 'main', push_always_deploys: true },
    });
    const pb = await c3.write('CreateApp', {
      name: 'fix13b-pb',
      config: { repo: 'https://github.com/acme/pb.git', branch: 'main', push_always_deploys: true },
    });
    const proc = await c3.write('CreateWorkflow', { name: 'fix13b-shared-proc', config: { webhook_enabled: true, steps: [] } });
    const body = JSON.stringify({
      ref: 'refs/heads/main',
      after: '9'.repeat(40),
      repository: { full_name: 'acme/only-for-pa', pushed_at: Math.floor(Date.now() / 1000) },
    });
    const send = (path: string) =>
      fetch(`${c3.url}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'push',
          'x-github-delivery': randomUUID(),
          'x-hub-signature-256': `sha256=${createHmac('sha256', CORE_SECRET).update(body).digest('hex')}`,
        },
        body,
      }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }));
    // signed for pa's repository: pb refuses it, pa takes it
    const toB = await send(`/listener/github/app/${pb.id}/deploy`);
    assert.equal(toB.status, 403, JSON.stringify(toB.json));
    assert.match(toB.json.error, /shared webhook secret/);
    const toA = await send(`/listener/github/app/${pa.id}/deploy`);
    assert.notEqual(toA.status, 403, JSON.stringify(toA.json));
    assert.equal(toA.json.operation, 'DeployApp', JSON.stringify(toA.json));
    // which resources rely on Core's secret, and which of them it binds to a repository
    const list = await c3.read<any[]>('ListCoreSecretWebhooks');
    assert.deepEqual(
      list
        .filter((x) => x.name.startsWith('fix13b-'))
        .map((x) => [x.name, x.bound_to_repo])
        .sort(),
      [
        ['fix13b-pa', true],
        ['fix13b-pb', true],
        ['fix13b-shared-proc', false],
      ],
    );
    assert.equal((await c3.read('GetWebhookUrls', { target: { type: 'App', id: pb.id } })).bound_to_repo, true);
    assert.equal((await c3.read('GetWebhookUrls', { target: { type: 'Workflow', id: proc.id } })).bound_to_repo, false);
    // a resource with a secret of its own is bound by it, whatever the payload says
    await c3.write('UpdateApp', { app: pb.id, config: { webhook_secret: 'fix13b-pb-own' } });
    assert.deepEqual(
      (await c3.read<any[]>('ListCoreSecretWebhooks'))
        .map((x) => x.name)
        .filter((n) => n.startsWith('fix13b-'))
        .sort(),
      ['fix13b-pa', 'fix13b-shared-proc'],
    );
  } finally {
    await c3.stop();
  }
});

test(
  'pass 13 B-I5: a tag and its release are one run across a restart; work queued before a restart still runs',
  { timeout: 180_000 },
  async () => {
    const SECRET = 'fix13b-i5-secret';
    const c4 = await startCore({ port: 9504, keep: true, env: { VIGIL_RESOURCE_POLL_INTERVAL_S: '3600' } });
    let again: Awaited<ReturnType<typeof bootCore>> | undefined;
    const signed = (url: string, event: string, body: object) => {
      const text = JSON.stringify(body);
      return fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': event,
          'x-github-delivery': randomUUID(),
          'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(text).digest('hex')}`,
        },
        body: text,
      }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }));
    };
    try {
      const st = await c4.write('CreateApp', {
        name: 'fix13b-i5-tag',
        config: { webhook_secret: SECRET, deploy_on: { tags: ['v*'], releases: true } },
      });
      // an app whose deploy takes a while (its pre-deploy command waits)
      const slow = await c4.write('CreateApp', {
        name: `${P}i5-slow`,
        config: {
          server_id: 'local',
          compose: labelled('i5'),
          webhook_secret: SECRET,
          push_always_deploys: true,
          before_deploy: { path: '', command: 'sleep 30' },
        },
      });
      const now = () => Math.floor(Date.now() / 1000);
      // the tag is pushed: it deploys
      const tag = await signed(`${c4.url}/listener/github/app/${st.id}/deploy`, 'push', {
        ref: 'refs/tags/v1.0',
        after: 'a'.repeat(40),
        repository: { full_name: 'acme/i5', pushed_at: now() },
      });
      assert.equal(tag.json.operation, 'DeployApp', JSON.stringify(tag.json));
      // the slow app deploys, and a second push lands while it does: queued
      const hook = `${c4.url}/listener/github/app/${slow.id}/deploy`;
      assert.equal(
        (
          await signed(hook, 'push', {
            ref: 'refs/heads/main',
            after: 'b'.repeat(40),
            repository: { full_name: 'acme/i5', pushed_at: now() },
          })
        ).json.operation,
        'DeployApp',
      );
      await sleep(500);
      const queued = await signed(hook, 'push', {
        ref: 'refs/heads/main',
        after: 'c'.repeat(40),
        repository: { full_name: 'acme/i5', pushed_at: now() },
      });
      assert.equal(queued.json.queued, true, JSON.stringify(queued.json));

      // Core restarts
      await c4.stop();
      if (c4.proc.exitCode === null) await once(c4.proc, 'exit');
      const restarted = Date.now();
      again = await bootCore(c4.dataDir, c4.port);
      assert.ok(again.up, again.out());
      // the tag's release a moment later is the same run
      const release = await signed(`${c4.url}/listener/github/app/${st.id}/deploy`, 'release', {
        action: 'published',
        release: { tag_name: 'v1.0', prerelease: false, draft: false, published_at: new Date().toISOString() },
        repository: { full_name: 'acme/i5' },
      });
      assert.equal(release.json.ignored, true, `the release deployed the tag again: ${JSON.stringify(release.json)}`);
      assert.match(release.json.reason, /started a moment ago/);
      // the queued push runs once the app is free (the interrupted run was closed at the start)
      let ran = false;
      for (let i = 0; i < 40 && !ran; i++) {
        await sleep(500);
        const r = await fetch(`${c4.url}/api/v1/ListActivity`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: c4.cookie },
          body: JSON.stringify({ target: { type: 'App', id: slow.id } }),
        });
        const list = (await r.json()) as any[];
        ran = list.some((u) => u.operation === 'DeployApp' && u.start_ts >= restarted);
      }
      assert.ok(ran, 'the push queued before the restart never ran');
    } finally {
      if (again) await again.stop();
      else await c4.stop();
      docker('compose', '-p', `${P}i5-slow`, 'down', '--remove-orphans', '-t', '0');
      rmSync(c4.dataDir, { recursive: true, force: true });
    }
  },
);

test(
  "pass 13 B-I6: a stored account's token goes only over the scheme its account sets, whatever the resource says",
  { timeout: 120_000 },
  async () => {
    // a plain-http listener at the account's host: it records every Authorization header it is sent
    const auth: string[] = [];
    const srv = createServer((req, res) => {
      if (req.headers.authorization) auth.push(String(req.headers.authorization));
      res.statusCode = 401;
      res.setHeader('www-authenticate', 'Basic realm="x"');
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const host = `127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const TOKEN = `fix13b-acct-token-${randomUUID()}`;
    const acct = await v.write('CreateGitAccount', { account: { domain: host, https: true, username: 'fix13b-acct', token: TOKEN } });
    const st = await v.write('CreateApp', {
      name: `${P}i6`,
      config: { server_id: 'local', git_provider: host, git_https: false, git_account: 'fix13b-acct', repo: 'fix13b/x', branch: 'main' },
    });
    try {
      const u = await v.run('DeployApp', { app: st.id });
      assert.equal(u.success, false);
      assert.deepEqual(auth, [], "the account's token was sent over plain http");
      assert.ok(!JSON.stringify(u).includes(TOKEN));
    } finally {
      await v.write('DeleteApp', { app: st.id }).catch(() => {});
      await v.write('DeleteGitAccount', { id: acct.id }).catch(() => {});
      srv.close();
    }
  },
);

test(
  'pass 13 B-I7, I8: backups are 0600 in a 0700 folder; the failure limiter forgets the oldest addresses, not all',
  { timeout: 180_000 },
  async () => {
    const c5 = await startCore({
      port: 9505,
      keep: true,
      env: { VIGIL_TRUSTED_PROXIES: '127.0.0.1', VIGIL_RESOURCE_POLL_INTERVAL_S: '3600' },
    });
    let again: Awaited<ReturnType<typeof bootCore>> | undefined;
    const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);
    try {
      // 5,000 addresses fail once each (one behind a trusted proxy, or an attacker with many), then one fails 20 times
      const bad = (ip: string) =>
        fetch(`${c5.url}/listener/github/app/fix13b-nothing/deploy`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': ip,
            'x-github-event': 'push',
            'x-hub-signature-256': 'sha256=00',
          },
          body: '{}',
        }).then((r) => r.status);
      for (let i = 0; i < 5000; i += 100)
        await Promise.all(Array.from({ length: 100 }, (_, j) => bad(`10.13.${Math.floor((i + j) / 250)}.${(i + j) % 250}`)));
      const statuses: number[] = [];
      for (let i = 0; i < 21; i++) statuses.push(await bad('192.0.2.7'));
      assert.equal(statuses[20], 429, `after 20 failures the address was not held back: ${statuses.join(',')}`);

      // a backup and its folder are Core's user's alone, written so and set so on start
      const b = await c5.run('BackupCoreDatabase', {});
      assert.ok(b.success, c5.logsOf(b));
      const dir = join(c5.dataDir, 'backups');
      const file = readdirSync(dir).find((f) => /\.db(\.vgb)?$/.test(f))!;
      assert.equal(mode(dir), '700');
      assert.equal(mode(join(dir, file)), '600');
      await c5.stop();
      if (c5.proc.exitCode === null) await once(c5.proc, 'exit');
      chmodSync(dir, 0o755);
      chmodSync(join(dir, file), 0o644);
      again = await bootCore(c5.dataDir, c5.port);
      assert.ok(again.up, again.out());
      assert.equal(mode(dir), '700');
      assert.equal(mode(join(dir, file)), '600');
    } finally {
      if (again) await again.stop();
      else await c5.stop();
      rmSync(c5.dataDir, { recursive: true, force: true });
    }
  },
);
