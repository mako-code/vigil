/**
 * Deploy safety, part D: when to deploy (pushes to branches, tags, releases, or only by hand, for every git host
 * webhooks.ts reads), a tag deploying exactly its commit and rolling back to the tag before, each delivery taken once,
 * and the Custom alerter's signed, retried requests.
 *
 * A real Core on 9462 with its agent on the sandboxed dind (tcp://127.0.0.1:23750), and a smart-HTTP git server
 * (git http-backend) on 127.0.0.1. Everything made here is named with its prefix P (sd…, sc…, st…) and removed at the end.
 */
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';

// this file's own prefix, with the run's tag (helpers.ts RUN): the other safety files and other runs on the same
// dind never meet its containers, and its sweep at the end removes only what it made
const P = `st${RUN}-`;
const docker = (...args: string[]) => {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    return `ERR ${(e as { stderr?: string }).stderr ?? (e as Error).message}`;
  }
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'safety',
      GIT_AUTHOR_EMAIL: 'safety@localhost',
      GIT_COMMITTER_NAME: 'safety',
      GIT_COMMITTER_EMAIL: 'safety@localhost',
    },
  }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A smart-HTTP git server over `git http-backend`. */
function gitServer(root: string): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const child = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'safety',
        REMOTE_ADDR: '127.0.0.1',
        REQUEST_METHOD: req.method ?? 'GET',
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: String(req.headers['content-type'] ?? ''),
        HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let started = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (started) return void res.write(chunk);
      head = Buffer.concat([head, chunk]);
      const crlf = head.indexOf('\r\n\r\n');
      const lf = head.indexOf('\n\n');
      const at = crlf >= 0 ? crlf : lf;
      if (at < 0) return;
      for (const line of head.subarray(0, at).toString().split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const k = line.slice(0, i).trim();
        const val = line.slice(i + 1).trim();
        if (k.toLowerCase() === 'status') res.statusCode = parseInt(val, 10);
        else res.setHeader(k, val);
      }
      started = true;
      res.write(head.subarray(at + (crlf >= 0 ? 4 : 2)));
    });
    child.stdout.on('end', () => res.end());
    child.on('error', () => res.end());
  });
}

let v: Vigil;
let scratch = '';
let gitRoot = '';
let gitHttp: Server;
let repoUrl = '';
const commits: Record<string, string> = {};
const apps: string[] = [];

const composeOf = (marker: string, crash = false) =>
  crash
    ? `# release: ${marker}\nservices:\n  web:\n    image: busybox:1.37\n    restart: always\n    command: ["sh", "-c", "exit 1"]\n`
    : `# release: ${marker}\nservices:\n  web:\n    image: busybox:1.37\n    command: ["sh", "-c", "trap 'exit 0' TERM; sleep 3600 & wait"]\n`;

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'safety-scratch-'));
  gitRoot = mkdtempSync(join(tmpdir(), 'safety-git-'));
  const bare = join(gitRoot, 'safety', 'app.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  const work = join(scratch, 'work');
  execFileSync('git', ['init', '-b', 'main', work]);
  const commit = (marker: string, crash = false) => {
    writeFileSync(join(work, 'compose.yaml'), composeOf(marker, crash));
    git(work, 'add', '.');
    git(work, 'commit', '-m', marker);
    return git(work, 'rev-parse', 'HEAD');
  };
  commits['main-1'] = commit('main-1');
  commits['v1.2.3'] = commit('v1.2.3');
  git(work, 'tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  commits['v1.3.0'] = commit('v1.3.0');
  git(work, 'tag', 'v1.3.0');
  commits['v1.4.0-rc1'] = commit('v1.4.0-rc1');
  git(work, 'tag', 'v1.4.0-rc1');
  commits['v2.0.0'] = commit('v2.0.0', true);
  git(work, 'tag', 'v2.0.0');
  commits.nightly = commit('nightly');
  git(work, 'tag', 'nightly');
  commits['main-2'] = commit('main-2');
  git(work, 'push', bare, 'main', '--tags');
  gitHttp = gitServer(gitRoot);
  await new Promise<void>((r) => gitHttp.listen(0, '127.0.0.1', () => r()));
  repoUrl = `http://127.0.0.1:${(gitHttp.address() as { port: number }).port}/safety/app.git`;
  v = await startCore({ port: 9462, env: { VIGIL_RESOURCE_POLL_INTERVAL_S: '3600' } });
});

after(async () => {
  for (const id of apps) await v.run('DestroyApp', { app: id, remove_orphans: true }).catch(() => {});
  await v?.stop();
  await new Promise<void>((r) => (gitHttp ? gitHttp.close(() => r()) : r()));
  for (const c of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rm', '-f', c);
  for (const d of [gitRoot, scratch]) if (d) rmSync(d, { recursive: true, force: true });
});

const SECRET = 'safety-trigger-secret';
const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
const hex = (body: string) => createHmac('sha256', SECRET).update(body).digest('hex');
async function deliver(path: string, body: object, headers: Record<string, string>) {
  const text = JSON.stringify(body);
  const r = await fetch(`${v.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: text });
  return { status: r.status, json: (await r.json()) as any };
}
/** a GitHub delivery, signed, with its own delivery id unless one is given */
const github = (path: string, event: string, body: object, id: string = randomUUID()) =>
  deliver(path, body, { 'x-github-event': event, 'x-github-delivery': id, 'x-hub-signature-256': sign(JSON.stringify(body)) });
const pushBody = (ref: string, after = '1'.repeat(40)) => ({ ref, after, before: '0'.repeat(40), repository: { full_name: 'safety/app' } });
const releaseBody = (tag: string, prerelease = false, action = 'published') => ({
  action,
  release: { tag_name: tag, prerelease, draft: false, target_commitish: 'main' },
  repository: { full_name: 'safety/app' },
});
const appOf = async (id: string) => v.read('GetApp', { app: id });
const deployedMarker = (s: any) => /# release: (\S+)/.exec(s.info.deployed_files?.[0]?.contents ?? '')?.[1];

test('D: pushes to main deploy, other branches do not; a tag deploys exactly its commit; a release deploys, a pre-release only when asked; a failed tag rolls back to the tag before', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}trig`,
    config: {
      server_id: 'local',
      repo: repoUrl,
      branch: 'main',
      webhook_secret: SECRET,
      verify_s: 4,
      rollback_on_failure: true,
      deploy_on: { push: ['main'], tags: ['v*'], releases: true, prereleases: false },
    },
  });
  apps.push(s.id);
  const path = `/listener/github/app/${s.id}/deploy`;
  const urls = await v.read('GetWebhookUrls', { target: { type: 'App', id: s.id } });
  assert.match(urls.summary, /when a tag like v1\.2\.3 is pushed/);
  assert.match(urls.summary, /when a release is published/);
  assert.match(urls.summary, /on every push to main/);
  assert.deepEqual(urls.events.github, ['push', 'release']);
  assert.equal(urls.last_delivery_ts, undefined, 'nothing has arrived yet');

  // a push to main deploys the branch head (deploy if changed, as always)
  const main = await github(path, 'push', pushBody('refs/heads/main'));
  assert.equal(main.status, 202, JSON.stringify(main.json));
  assert.equal(main.json.operation, 'DeployApp');
  const u1 = await v.waitUpdate(main.json.run_id);
  assert.ok(u1.success, v.logsOf(u1));
  assert.equal(deployedMarker(await appOf(s.id)), 'main-2');
  assert.ok((await v.read('GetWebhookUrls', { target: { type: 'App', id: s.id } })).last_delivery_ts, 'a delivery arrived');

  // another branch does not
  const dev = await github(path, 'push', pushBody('refs/heads/dev'));
  assert.equal(dev.status, 200);
  assert.equal(dev.json.ignored, true);
  assert.match(dev.json.reason, /A push to dev/);

  // a tag matching v* deploys that tag's commit, not the branch head
  const tag = await github(path, 'push', pushBody('refs/tags/v1.2.3'));
  assert.equal(tag.status, 202, JSON.stringify(tag.json));
  assert.equal(tag.json.operation, 'DeployApp');
  assert.deepEqual(tag.json.ref, { kind: 'tag', name: 'v1.2.3' });
  const u2 = await v.waitUpdate(tag.json.run_id);
  assert.ok(u2.success, v.logsOf(u2));
  assert.equal(JSON.parse(u2.other_data).ref.name, 'v1.2.3', 'the run keeps the ref');
  assert.equal(u2.commit_hash, commits['v1.2.3']);
  let st = await appOf(s.id);
  assert.equal(st.info.deployed_commit, commits['v1.2.3']);
  assert.equal(deployedMarker(st), 'v1.2.3');
  const hist = await v.read('ListAppDeployHistory', { app: s.id });
  assert.deepEqual(hist[0].ref, { kind: 'tag', name: 'v1.2.3' });
  assert.equal(hist[0].commit, commits['v1.2.3']);

  // nightly does not match v*
  const nightly = await github(path, 'push', pushBody('refs/tags/nightly'));
  assert.equal(nightly.status, 200);
  assert.equal(nightly.json.ignored, true);
  assert.match(nightly.json.reason, /nightly matches none of v\*/);

  // a published release deploys its tag
  const rel = await github(path, 'release', releaseBody('v1.3.0'));
  assert.equal(rel.status, 202, JSON.stringify(rel.json));
  const u3 = await v.waitUpdate(rel.json.run_id);
  assert.ok(u3.success, v.logsOf(u3));
  assert.equal((await appOf(s.id)).info.deployed_commit, commits['v1.3.0']);
  // the same release's other actions run nothing
  assert.equal((await github(path, 'release', releaseBody('v1.3.0', false, 'created'))).json.ignored, true);

  // a pre-release is left alone, until pre-releases are on
  const pre = await github(path, 'release', releaseBody('v1.4.0-rc1', true));
  assert.equal(pre.status, 200);
  assert.match(pre.json.reason, /pre-release/);
  await v.write('UpdateApp', { app: s.id, config: { deploy_on: { push: ['main'], tags: ['v*'], releases: true, prereleases: true } } });
  const pre2 = await github(path, 'release', releaseBody('v1.4.0-rc1', true));
  assert.equal(pre2.status, 202, JSON.stringify(pre2.json));
  assert.ok((await v.waitUpdate(pre2.json.run_id)).success);
  assert.equal((await appOf(s.id)).info.deployed_commit, commits['v1.4.0-rc1']);

  // a tag whose release does not come up rolls back to the tag before it
  const bad = await github(path, 'push', pushBody('refs/tags/v2.0.0'));
  assert.equal(bad.status, 202);
  const u4 = await v.waitUpdate(bad.json.run_id);
  assert.equal(u4.success, false);
  const rb = JSON.parse(u4.other_data).rolled_back;
  assert.equal(rb.ok, true, v.logsOf(u4));
  assert.match(rb.to, /v1\.4\.0-rc1/);
  st = await appOf(s.id);
  assert.equal(st.info.deployed_commit, commits['v1.4.0-rc1'], 'back on the tag before');
  assert.equal(deployedMarker(st), 'v1.4.0-rc1');

  // and a rollback by hand to an earlier tag deploys that tag again
  const h123 = (await v.read('ListAppDeployHistory', { app: s.id })).find((h: any) => h.ref?.name === 'v1.2.3');
  const back = await v.run('RollbackApp', { app: s.id, history_id: h123.id });
  assert.ok(back.success, v.logsOf(back));
  assert.equal(JSON.parse(back.other_data).ref.name, 'v1.2.3');
  assert.equal((await appOf(s.id)).info.deployed_commit, commits['v1.2.3']);

  // manual only: nothing from the git host deploys
  await v.write('UpdateApp', { app: s.id, config: { deploy_on: { push: ['main'], tags: ['v*'], releases: true, manual: true } } });
  for (const [event, body] of [
    ['push', pushBody('refs/heads/main', '2'.repeat(40))],
    ['push', pushBody('refs/tags/v1.3.0')],
    ['release', releaseBody('v1.3.0')],
  ] as const) {
    const r = await github(path, event, body);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ignored, true);
    assert.match(r.json.reason, /only when someone runs it/);
  }
});

test('D: an old config with just a branch behaves as before', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}trig-old`,
    config: { server_id: 'local', repo: repoUrl, branch: 'main', webhook_secret: SECRET, verify_s: 0 },
  });
  apps.push(s.id);
  // the GitHub App's deliveries are off too, until it opts in; and a CI's; and checking for
  // new commits
  assert.deepEqual(s.config.deploy_on, {
    push: [],
    tags: [],
    releases: false,
    prereleases: false,
    manual: false,
    github_app: false,
    ci: false,
    secret_change: false,
    poll: false,
    poll_interval_s: 0,
  });
  const path = `/listener/github/app/${s.id}/deploy`;
  const urls = await v.read('GetWebhookUrls', { target: { type: 'App', id: s.id } });
  assert.equal(urls.summary, `${P}trig-old deploys on every push to main.`);
  const main = await github(path, 'push', pushBody('refs/heads/main'));
  assert.equal(main.status, 202);
  assert.equal(main.json.operation, 'DeployApp');
  assert.ok((await v.waitUpdate(main.json.run_id)).success);
  assert.equal((await github(path, 'push', pushBody('refs/heads/dev'))).json.ignored, true);
  assert.equal((await github(path, 'push', pushBody('refs/tags/v1.2.3'))).json.ignored, true, 'tags were never a trigger');
  assert.equal((await github(path, 'release', releaseBody('v1.3.0'))).json.ignored, true);
  // a body with no event header is read by its shape, as before
  const plain = pushBody('refs/heads/main', '3'.repeat(40));
  const r = await deliver(path, plain, { 'x-hub-signature-256': sign(JSON.stringify(plain)) });
  assert.equal(r.status, 202, JSON.stringify(r.json));
  await v.waitUpdate(r.json.run_id);
});

test('D: each delivery is taken once: a replay (same delivery id, or the same body without one) is refused', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}trig-replay`,
    config: { server_id: 'local', repo: repoUrl, branch: 'main', webhook_secret: SECRET, verify_s: 0 },
  });
  apps.push(s.id);
  const path = `/listener/github/app/${s.id}/refresh`;
  const id = randomUUID();
  const first = await github(path, 'push', pushBody('refs/heads/main'), id);
  assert.equal(first.status, 202);
  const again = await github(path, 'push', pushBody('refs/heads/main', '4'.repeat(40)), id);
  assert.equal(again.status, 409, 'the same delivery id');
  assert.equal(again.json.replay, true);
  // no delivery id (a host that sends none): the body's hash
  const body = pushBody('refs/heads/main', '5'.repeat(40));
  const h = { 'x-hub-signature-256': sign(JSON.stringify(body)) };
  assert.equal((await deliver(path, body, h)).status, 202);
  assert.equal((await deliver(path, body, h)).status, 409);
  // a forged replay is refused before it is even read as one
  assert.equal((await deliver(path, body, { 'x-hub-signature-256': 'sha256=00' })).status, 401);
});

test('D: GitLab, Gitea, Forgejo and Bitbucket tags and releases go through the same triggers', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}trig-hosts`,
    config: {
      server_id: 'local',
      repo: repoUrl,
      branch: 'main',
      webhook_secret: SECRET,
      verify_s: 0,
      deploy_on: { tags: ['v[0-9]*'], releases: true },
    },
  });
  apps.push(s.id);
  const at = (p: string) => `/listener/${p}/app/${s.id}/refresh`;
  // GitLab: Tag Push Hook, Release Hook (token header)
  const gl = (event: string, body: object) =>
    deliver(at('gitlab'), body, { 'x-gitlab-token': SECRET, 'x-gitlab-event': event, 'x-gitlab-event-uuid': randomUUID() });
  const glTag = await gl('Tag Push Hook', {
    object_kind: 'tag_push',
    ref: 'refs/tags/v1.2.3',
    checkout_sha: commits['v1.2.3'],
    after: commits['v1.2.3'],
  });
  assert.equal(glTag.status, 202, JSON.stringify(glTag.json));
  assert.equal(glTag.json.event, 'Tag Push Hook');
  assert.equal(
    (await gl('Tag Push Hook', { object_kind: 'tag_push', ref: 'refs/tags/nightly', checkout_sha: commits.nightly })).json.ignored,
    true,
  );
  assert.equal(
    (await gl('Push Hook', { object_kind: 'push', ref: 'refs/heads/main', after: commits['main-2'] })).json.ignored,
    true,
    'no pushes: only tags and releases',
  );
  assert.equal((await gl('Release Hook', { object_kind: 'release', action: 'create', tag: 'v1.3.0' })).status, 202);
  // Gitea and Forgejo: push (tag ref) and release, HMAC hex
  for (const p of ['gitea', 'forgejo'] as const) {
    const hdr = p === 'gitea' ? 'x-gitea' : 'x-forgejo';
    // each host's own delivery (the same signed body is taken once per app, whatever the path)
    const send = (event: string, body: object) => (
      (body = { ...body, sender: { login: p } }),
      deliver(at(p), body, { [`${hdr}-event`]: event, [`${hdr}-delivery`]: randomUUID(), [`${hdr}-signature`]: hex(JSON.stringify(body)) })
    );
    assert.equal((await send('push', { ref: 'refs/tags/v1.2.3', after: commits['v1.2.3'] })).status, 202, p);
    assert.equal(
      (await send('release', { action: 'published', release: { tag_name: 'v1.4.0-rc1', prerelease: true } })).json.ignored,
      true,
      `${p}: a pre-release`,
    );
    assert.equal(
      (await send('release', { action: 'published', release: { tag_name: 'v1.3.0', prerelease: false } })).status,
      202,
      `${p}: a release`,
    );
  }
  // Bitbucket Cloud: repo:push with a tag change (Bitbucket has no releases)
  const bbBody = { push: { changes: [{ new: { type: 'tag', name: 'v1.2.3', target: { hash: commits['v1.2.3'] } } }] } };
  const bb = await deliver(at('bitbucket'), bbBody, {
    'x-event-key': 'repo:push',
    'x-request-uuid': randomUUID(),
    'x-hub-signature': sign(JSON.stringify(bbBody)),
  });
  assert.equal(bb.status, 202, JSON.stringify(bb.json));
  const bbBranch = { push: { changes: [{ new: { type: 'branch', name: 'main', target: { hash: commits['main-2'] } } }] } };
  assert.equal(
    (
      await deliver(at('bitbucket'), bbBranch, {
        'x-event-key': 'repo:push',
        'x-request-uuid': randomUUID(),
        'x-hub-signature': sign(JSON.stringify(bbBranch)),
      })
    ).json.ignored,
    true,
  );
  // Bitbucket Server: refs_changed for a tag
  const bbs = { changes: [{ ref: { id: 'refs/tags/v1.3.0', displayId: 'v1.3.0', type: 'TAG' }, toHash: commits['v1.3.0'], type: 'ADD' }] };
  assert.equal(
    (
      await deliver(at('bitbucket'), bbs, {
        'x-event-key': 'repo:refs_changed',
        'x-request-id': randomUUID(),
        'x-hub-signature': sign(JSON.stringify(bbs)),
      })
    ).status,
    202,
  );
});

// ------------------------------------------------------------------ the Custom alerter: signed, retried
test("D: the Custom alerter's requests are signed, and a 503 is retried", async () => {
  const got: { path: string; headers: Record<string, any>; body: string }[] = [];
  let flaky = 0;
  const rec = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      got.push({ path: req.url ?? '', headers: req.headers, body });
      if (req.url === '/flaky' && flaky++ === 0) return void res.writeHead(503).end('busy');
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((r) => rec.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(rec.address() as { port: number }).port}`;
  const key = 'safety-alert-signing-key';
  const a = await v.write('CreateNotificationChannel', {
    name: `${P}signed`,
    config: { endpoint: { type: 'Custom', params: { url: `${base}/flaky`, secret: key } }, alert_types: ['Custom'] },
  });
  try {
    const u = await v.run('SendAlert', { message: 'safety signed', channels: [a.id] });
    assert.ok(u.success, v.logsOf(u));
    const tries = got.filter((x) => x.path === '/flaky');
    assert.equal(tries.length, 2, 'the 503 was tried again');
    assert.equal(tries[0].headers['x-vigil-delivery'], tries[1].headers['x-vigil-delivery'], 'one delivery id across tries');
    for (const t of tries) {
      const sig = String(t.headers['x-vigil-signature']);
      const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sig);
      assert.ok(m, sig);
      assert.equal(m![1], t.headers['x-vigil-timestamp']);
      assert.ok(Math.abs(Number(m![1]) - Date.now() / 1000) < 60, 'a fresh timestamp');
      assert.equal(m![2], createHmac('sha256', key).update(`${m![1]}.${t.body}`).digest('hex'), 'the signature verifies');
      assert.equal(JSON.parse(t.body).title, 'safety signed');
    }
    // the key is never shown back: not in the run, not in the deliveries
    assert.ok(!JSON.stringify(u).includes(key));
    const deliveries = await v.read('ListNotificationDeliveries', { channel: a.id });
    assert.ok(deliveries[0].ok);
    // a 4xx is not retried
    await v.write('UpdateNotificationChannel', {
      channel: a.id,
      config: { endpoint: { type: 'Custom', params: { url: `${base}/gone`, secret: key } } },
    });
    rec.removeAllListeners('request');
    rec.on('request', (req, res) => {
      got.push({ path: req.url ?? '', headers: req.headers, body: '' });
      req.resume();
      res.writeHead(410).end();
    });
    const n = got.length;
    const u2 = await v.run('SendAlert', { message: 'safety gone', channels: [a.id] });
    assert.equal(u2.success, false);
    assert.equal(got.length - n, 1);
  } finally {
    await v.write('DeleteNotificationChannel', { channel: a.id });
    rec.close();
  }
  await sleep(10);
});
