/**
 * What a push starts: each branch and tag of it, whenever its commits were made, on every git host; two refs building at
 * once; a tag that moved; a roll back to a branch deleted since; a commit's status while its deploy waits. A git host on
 * loopback, a stand-in GitHub, and the dind.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { FakeGithub } from './fake-github.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { dind } from './dind.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `ptd-${RUN}-`;
const SECRET = 'ptd-hook-secret';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => Promise<T> | T, ms = 60_000): Promise<NonNullable<T>> {
  for (const t0 = Date.now(); ; await sleep(400)) {
    const x = await f();
    if (x) return x as NonNullable<T>;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
  }
}
const compose = (say: string) =>
  `services:\n  web:\n    image: busybox:1.37\n    network_mode: none\n    stop_grace_period: 0s\n    command: ["sh", "-c", "echo ${say}; exec sleep 3600"]\n`;

let v: Vigil;
let host: GitHost;
const fake = new FakeGithub();
const apps: string[] = [];
const git = (repo: string, ...a: string[]) => execFileSync('git', a, { cwd: join(host.root, `${repo}.git`), encoding: 'utf8' }).trim();
const from = (repo: string) => ({ repo, branch: 'main', git_provider: `127.0.0.1:${host.port}`, git_https: false, webhook_secret: SECRET });
async function app(name: string, config: Record<string, unknown>): Promise<string> {
  const s = await v.write('CreateApp', {
    name: `${P}${name}`,
    config: { server_id: 'local', source: 'git', files: ['compose.yaml'], verify_s: 1, ...config },
  });
  apps.push(s.id);
  return s.id;
}
type Host = 'github' | 'gitlab' | 'gitea' | 'forgejo' | 'bitbucket';
async function push(from: Host, path: string, body: object, o: { event?: string; id?: string } = {}) {
  const raw = JSON.stringify(body);
  const sig = createHmac('sha256', SECRET).update(raw).digest('hex');
  const id = o.id ?? randomUUID();
  const headers: Record<Host, Record<string, string>> = {
    github: { 'x-hub-signature-256': `sha256=${sig}`, 'x-github-event': o.event ?? 'push', 'x-github-delivery': id },
    gitlab: { 'x-gitlab-token': SECRET, 'x-gitlab-event': o.event ?? 'Push Hook', 'x-gitlab-event-uuid': id },
    gitea: { 'x-gitea-signature': sig, 'x-gitea-event': o.event ?? 'push', 'x-gitea-delivery': id },
    forgejo: { 'x-forgejo-signature': sig, 'x-forgejo-event': o.event ?? 'push', 'x-forgejo-delivery': id },
    bitbucket: { 'x-hub-signature': `sha256=${sig}`, 'x-event-key': o.event ?? 'repo:push', 'x-request-uuid': id },
  };
  const r = await fetch(`${v.url}/listener/${from}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers[from] },
    body: raw,
  });
  return { status: r.status, body: (await r.json()) as any };
}
const nowS = () => Math.floor(Date.now() / 1000);
const runs = (operation: string, target: { type: string; id: string }) => v.read<any[]>('ListActivity', { operation, target, limit: 20 });
const idle = (operation: string, target: { type: string; id: string }, n: number) =>
  until(`${n} finished ${operation}`, async () => {
    const all = await runs(operation, target);
    return all.length >= n && all.every((x) => x.status === 'Complete') ? all : null;
  });
const deployed = async (id: string) => (await v.read('GetApp', { app: id })).info.deployed_commit as string;

before(async () => {
  host = await gitHost();
  await fake.start();
  v = await startCore({ env: { VIGIL_RESOURCE_POLL_INTERVAL_S: '3600', VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api } });
});
after(async () => {
  for (const id of apps) {
    await v.run('DestroyApp', { app: id }).catch(() => {});
    await v.write('DeleteApp', { app: id }).catch(() => {});
  }
  await v?.stop();
  await host?.close();
  await fake.stop();
  for (const line of dind('image', 'ls', '--format', '{{.Repository}}:{{.Tag}}').split('\n'))
    if (line.startsWith(P))
      try {
        dind('rmi', '-f', line);
      } catch {
        // another tag of it took it along
      }
});

test('a push of commits made days ago deploys: only a push the host says is old is refused', async () => {
  host.repo('ptd/old', { main: { 'compose.yaml': compose('old') } });
  const id = await app('old', from('ptd/old'));
  const c = git('ptd/old', 'rev-parse', 'main');
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const commits = [{ id: c, timestamp: old }];
  const repository = { full_name: 'ptd/old' };
  const refs = { ref: 'refs/heads/main', before: 'b'.repeat(40), after: c };
  const bodies: Record<Host, object> = {
    gitlab: { object_kind: 'push', ...refs, checkout_sha: c, commits, project: { path_with_namespace: 'ptd/old' } },
    gitea: { ...refs, head_commit: commits[0], commits, repository, n: 1 },
    forgejo: { ...refs, head_commit: commits[0], commits, repository, n: 2 },
    bitbucket: { push: { changes: [{ new: { type: 'branch', name: 'main', target: { hash: c, date: old } }, old: null }] }, repository },
    github: { ...refs, head_commit: commits[0], repository: { ...repository, pushed_at: nowS() } },
  };
  for (const [from, body] of Object.entries(bodies) as [Host, object][]) {
    const r = await push(from, `app/${id}/deploy`, body);
    assert.equal(r.status, 202, `${from}: ${JSON.stringify(r.body)}`);
  }
  const stale = { ...refs, repository: { ...repository, pushed_at: nowS() - 2 * 86_400 } };
  assert.equal((await push('github', `app/${id}/deploy`, stale)).status, 400);
});

test('everything one Bitbucket push moved is read: a branch that is not the first, and a tag beside it', async () => {
  host.repo('ptd/bb', { main: { 'compose.yaml': compose('bb') } });
  const id = await app('bb', { ...from('ptd/bb'), deploy_on: { push: ['main'], tags: ['v*'] } });
  const c = host.tag('ptd/bb', 'v1.0.0');
  const change = (type: string, name: string) => ({ new: { type, name, target: { hash: c } }, old: null });
  const body = {
    push: { changes: [change('branch', 'feature-x'), change('branch', 'main'), change('tag', 'v1.0.0')] },
    repository: { full_name: 'ptd/bb' },
  };
  const r = await push('bitbucket', `app/${id}/deploy`, body);
  assert.equal(r.status, 202, JSON.stringify(r.body));
  assert.equal(r.body.changes.length, 3);
  assert.equal(r.body.changes[0].ignored, true);
  const all = await idle('DeployApp', { type: 'App', id }, 2);
  assert.equal(all.length, 2, 'the branch and the tag, once each');
  assert.equal((await push('bitbucket', `app/${id}/deploy`, body)).status, 409, 'the delivery is taken once');
  const seen = await v.read('ListGitEventTargets', { provider: 'bitbucket', event: 'repo:push', payload: body });
  assert.deepEqual(
    seen.targets.filter((t: any) => t.id === id).map((t: any) => [t.run, t.ref?.name]),
    [
      [true, undefined],
      [true, 'v1.0.0'],
    ],
  );
});

test('a tag moved to another commit deploys again at once; its release does not', async () => {
  host.repo('ptd/tag', { main: { 'compose.yaml': compose('one') } });
  const id = await app('tag', { ...from('ptd/tag'), deploy_on: { tags: ['v*'], releases: true } });
  const at = (c: string) => ({
    ref: 'refs/tags/v1.0.0',
    after: c,
    head_commit: { id: c },
    repository: { full_name: 'ptd/tag', pushed_at: nowS() },
  });
  const one = host.tag('ptd/tag', 'v1.0.0');
  await v.waitUpdate((await push('github', `app/${id}/deploy`, at(one))).body.run_id);
  const release = {
    action: 'published',
    release: { tag_name: 'v1.0.0', target_commitish: 'main', published_at: new Date().toISOString() },
    repository: { full_name: 'ptd/tag' },
  };
  assert.match((await push('github', `app/${id}/deploy`, release, { event: 'release' })).body.reason, /started a moment ago/);
  const two = host.commit('ptd/tag', 'main', { 'compose.yaml': compose('two') });
  git('ptd/tag', 'tag', '-f', 'v1.0.0', two);
  const r = await push('github', `app/${id}/deploy`, at(two));
  assert.equal(r.status, 202, JSON.stringify(r.body));
  await v.waitUpdate(r.body.run_id);
  assert.equal(await deployed(id), two);
});

test('GitLab: a branch forced back and pushed again deploys each time; the same push told twice does not', async () => {
  host.repo('ptd/gl', { main: { 'compose.yaml': compose('one') } });
  const id = await app('gl', from('ptd/gl'));
  const a = git('ptd/gl', 'rev-parse', 'main');
  const b = host.commit('ptd/gl', 'main', { 'compose.yaml': compose('two') });
  const move = async (x: string, y: string, o: { id?: string } = {}) => {
    git('ptd/gl', 'update-ref', 'refs/heads/main', y);
    const body = {
      object_kind: 'push',
      ref: 'refs/heads/main',
      before: x,
      after: y,
      checkout_sha: y,
      project: { path_with_namespace: 'ptd/gl' },
    };
    const r = await push('gitlab', `app/${id}/deploy`, body, o);
    if (r.body.run_id) await v.waitUpdate(r.body.run_id);
    return r.status;
  };
  assert.equal(await move(a, b, { id: 'first' }), 202);
  assert.equal(await move(a, b), 409, 'told twice');
  assert.equal(await move(b, a), 202);
  assert.equal(await move(a, b, { id: 'first' }), 409, 'an old event sent again');
  assert.equal(await move(a, b), 202);
  assert.equal(await deployed(id), b);
});

test('a tag and its branch pushed together are both built; a newer push of a branch takes the place of its build', async () => {
  host.repo('ptd/build', { main: { Dockerfile: 'FROM busybox:1.37\n' } });
  const b = await v.write('CreateBuild', {
    name: `${P}b`,
    config: {
      server_id: 'local',
      ...from('ptd/build'),
      image_name: `${P}b`,
      deploy_on: { push: ['main'], tags: ['v*'] },
      before_build: { path: '', command: 'sleep 3', shell_mode: true },
    },
  });
  const target = { type: 'Build', id: b.id };
  const c = host.tag('ptd/build', 'v1');
  let n = 0;
  const send = (ref: string) =>
    push('github', `build/${b.id}/build`, { ref, after: c, n: n++, repository: { full_name: 'ptd/build', pushed_at: nowS() } });
  await send('refs/tags/v1');
  await sleep(500);
  assert.equal((await send('refs/heads/main')).body.queued, true);
  const both = await idle('RunBuild', target, 2);
  assert.deepEqual(
    both.map((x) => x.success),
    [true, true],
  );
  await send('refs/heads/main');
  await sleep(500);
  await send('refs/heads/main');
  const all = await idle('RunBuild', target, 4);
  assert.equal(all.filter((x) => !x.success).length, 1, 'the older build of the same branch gave way');
  await v.write('DeleteBuild', { build: b.id });
});

test('a roll back needs the commit alone: its branch and its tag are gone, and so is the checkout', async () => {
  host.repo('ptd/gone', { main: { 'compose.yaml': compose('main') } });
  const id = await app('gone', from('ptd/gone'));
  git('ptd/gone', 'branch', 'release/1', 'main');
  const one = host.commit('ptd/gone', 'release/1', { 'compose.yaml': compose('release') });
  git('ptd/gone', 'tag', 'v1', one);
  for (const ref of [{ kind: 'branch', name: 'release/1' }, { kind: 'tag', name: 'v1' }, undefined]) {
    const u = await v.run('DeployApp', { app: id, ...(ref ? { ref } : {}) });
    assert.ok(u.success, v.logsOf(u));
  }
  git('ptd/gone', 'branch', '-D', 'release/1');
  git('ptd/gone', 'tag', '-d', 'v1');
  const [, tag, branch] = await v.read<any[]>('ListAppDeployHistory', { app: id });
  let u = await v.run('RollbackApp', { app: id, history_id: branch.id });
  assert.ok(u.success, v.logsOf(u));
  assert.equal(await deployed(id), one);
  // the configured branch renamed too, and a fresh clone, from a host that serves a commit by its name as GitHub does
  git('ptd/gone', 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  git('ptd/gone', 'branch', '-m', 'main', 'trunk');
  await v.write('UpdateApp', { app: id, config: { fresh_clone: true } });
  u = await v.run('RollbackApp', { app: id, history_id: tag.id });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /main is no longer in the repository/);
});

test('a commit pushed while its app deploys is marked too: waiting, then how it went', async () => {
  const a = fake.makeApp(
    { name: 'ptd app', default_permissions: { contents: 'read', metadata: 'read', statuses: 'write' }, default_events: ['push'] },
    { login: 'acme', type: 'Organization' },
  );
  const i = fake.install({ account: 'acme' });
  const one = fake.addRepo('acme/st', { 'compose.yaml': compose('one') });
  await v.write('RegisterGithubApp', {
    app_id: a.id,
    private_key: a.pem,
    webhook_secret: a.webhook_secret,
    server_url: fake.base,
    api_url: fake.api,
  });
  await app('st', {
    repo: 'acme/st',
    branch: 'main',
    git_provider: new URL(fake.base).host,
    git_https: false,
    deploy_on: { push: ['main'], github_app: true },
    after_deploy: { path: '', command: 'sleep 3', shell_mode: true },
  });
  const url = `${v.url}/listener/github-app`;
  await fake.deliver('push', fake.pushPayload(i, 'acme/st', one), { url });
  const two = fake.commit('acme/st', { 'compose.yaml': compose('two') });
  const queued = await fake.deliver('push', fake.pushPayload(i, 'acme/st', two), { url });
  assert.equal(queued.body.triggered[0].queued, true);
  const of = (sha: string) => fake.statuses.filter((x) => x.sha === sha).map((x) => x.state);
  await until('the waiting commit marked', () => of(two).includes('success'));
  assert.deepEqual(of(two), ['pending', 'pending', 'success']);
  assert.deepEqual(of(one), ['pending', 'success']);
});
