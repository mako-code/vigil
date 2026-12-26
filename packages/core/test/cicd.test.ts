/**
 * CI/CD delivery: the CLI bundled into one file and run with a plain `node` against a real Core (--wait, --timeout,
 * --output json|github, exit codes, the job summary), `vigil rollback` and `vigil promote`, an app deployed at an
 * exact commit (from the loopback git host) and with CI-built images, and the vigil/deploy Action's script against a
 * stand-in GitHub API. Every name on the shared dind carries `cli-<run>-`.
 */
import { fileURLToPath } from 'node:url';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { ensure } from './images.ts';
import { dind } from './dind.ts';
import { exitCodeOf, parseDuration, summaryMarkdown } from '../../cli/src/ci.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const P = `cli-${RUN}-`;
const TMP = mkdtempSync(join(tmpdir(), 'vigil-cicd-'));
const BUNDLE = join(TMP, 'vigil.mjs');

let v: Vigil;
let git: GitHost;
let key: { key: string; secret: string };

before(async () => {
  for (const i of ['busybox:1.37', 'busybox:1.36']) assert.ok(ensure(i), `${i} in the dind`);
  // the bundle as a release builds it, written where no checkout is near it
  const { bundle } = (await import(String(new URL('../../cli/build.mjs', import.meta.url)))) as {
    bundle: (o: { version?: string }) => Promise<Uint8Array>;
  };
  writeFileSync(BUNDLE, await bundle({ version: '9.9.9-test' }));
  git = await gitHost();
  v = await startCore({ env: { VIGIL_PULL_POLICY: 'missing', VIGIL_CARE_ONLY: P } });
  key = await v.write('CreateApiKey', { name: `${P}ci` });
});

after(async () => {
  for (const s of await v.read<any[]>('ListApps').catch(() => [])) {
    if (!s.name.startsWith(P)) continue;
    await v.run('DestroyApp', { app: s.id, remove_orphans: true }, 60_000).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
  // anything of ours a failed run left on the dind
  try {
    const left = dind('ps', '-aq', '--filter', `name=${P}`).trim();
    if (left) dind('rm', '-f', ...left.split('\n'));
    for (const n of dind('network', 'ls', '--format', '{{.Name}}')
      .split('\n')
      .filter((x) => x.startsWith(P)))
      dind('network', 'rm', n);
  } catch {}
  await v?.stop();
  await git?.close();
  rmSync(TMP, { recursive: true, force: true });
});

/** The bundle, run by a plain `node` from an empty folder: its exit status, stdout and stderr. */
function cli(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const base = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('GITHUB_') && !k.startsWith('VIGIL_') && k !== 'CI'),
    );
    const child = spawn(process.execPath, [BUNDLE, ...args], {
      cwd: TMP,
      env: { ...base, XDG_CONFIG_HOME: TMP, VIGIL_URL: v.url, VIGIL_API_KEY: key.key, VIGIL_API_SECRET: key.secret, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code: code ?? -1, out, err }));
  });
}
const json = (s: string) => JSON.parse(s);

const sleepy = (name: string, image = 'busybox:1.37', extra: Record<string, unknown> = {}) =>
  v.write('CreateApp', {
    name: `${P}${name}`,
    config: {
      source: 'image',
      server_id: 'local',
      verify_s: 2,
      service: { image, command: 'sleep 3600', stop_timeout_s: 1, restart: 'no' },
      ...extra,
    },
  });

test('ci.ts: durations, exit codes and a summary that holds no markup of Vigil text', () => {
  assert.equal(parseDuration('90'), 90_000);
  assert.equal(parseDuration('10m'), 600_000);
  assert.equal(parseDuration('1h30m'), 5_400_000);
  assert.equal(parseDuration('soon'), undefined);
  assert.equal(parseDuration(''), undefined);
  assert.deepEqual(
    ['success', 'started', 'failure', 'timeout', 'held'].map((s) => exitCodeOf(s as never)),
    [0, 0, 1, 2, 2],
  );
  const md = summaryMarkdown({
    run_id: 'u1',
    operation: 'Deploy',
    target: { type: 'App', name: 'web | <img src=x>' },
    status: 'failure',
    success: false,
    url: 'https://v.example/activity/u1',
    failed_at: 'Verify\n::error::x',
  });
  assert.match(md, /### Vigil: Deploy web \\\| img src=x failed/);
  assert.doesNotMatch(md, /<img/);
  assert.doesNotMatch(md, /\n::error/);
  assert.match(md, /\[u1\]\(https:\/\/v\.example\/activity\/u1\)/);
});

test('the bundle runs on a plain node: --version, --help, ls --output json against a Core', async () => {
  let r = await cli(['--version']);
  assert.equal(r.code, 0);
  assert.equal(r.out.trim(), '9.9.9-test');
  r = await cli(['--help']);
  assert.match(r.out, /vigil app promote <target> --from <source>/);
  await sleepy('ls');
  r = await cli(['ls', 'apps', '--output', 'json']);
  assert.equal(r.code, 0, r.err);
  assert.ok(json(r.out).some((d: any) => d.name === `${P}ls`));
  const channel = await v.write('CreateNotificationChannel', {
    name: `${P}channel`,
    config: { endpoint: { type: 'Browser', params: {} } },
  });
  try {
    for (const type of ['channels', 'NotificationChannel']) {
      const result = await cli(['ls', type, '--output', 'json']);
      assert.equal(result.code, 0, result.err);
      assert.ok(json(result.out).some((item: { id: string }) => item.id === channel.id));
    }
    const detail = await cli(['get', 'channel', channel.name]);
    assert.equal(detail.code, 0, detail.err);
    assert.equal(json(detail.out).id, channel.id);
    const sandboxes = await cli(['ls', 'sandboxes', '--output', 'json']);
    assert.equal(sandboxes.code, 0, sandboxes.err);
    assert.ok(Array.isArray(json(sandboxes.out)));
  } finally {
    await v.write('DeleteNotificationChannel', { channel: channel.id });
  }
  // a refusal is exit 1, said on stderr
  r = await cli(['app', 'deploy', `${P}nothing-here`]);
  assert.equal(r.code, 1);
  assert.match(r.err, /No app named/);
});

test('deploy waits: 0 on success, 1 on a failing deploy, 2 when --timeout ends first; GitHub gets outputs and a summary', async () => {
  const good = `services:\n  app:\n    image: busybox:1.37\n    command: sleep 3600\n`;
  const bad = `services:\n  app:\n    image: busybox:1.37\n    command: sh -c "exit 3"\n    restart: "no"\n`;
  const s = await v.write('CreateApp', {
    name: `${P}wait`,
    config: { server_id: 'local', compose: good, verify_s: 3, links: ['https://wait.example.com'] },
  });
  let r = await cli(['app', 'deploy', s.name, '--output', 'json']);
  assert.equal(r.code, 0, r.err);
  let out = json(r.out);
  assert.equal(out.status, 'success');
  assert.equal(out.url, `${v.url}/activity/${out.run_id}`);
  assert.equal(out.app_url, 'https://wait.example.com');
  // the log went to stderr, so stdout is the JSON alone
  assert.match(r.err, /Compose up/);

  // inside GitHub Actions: the log between stop-commands markers, the step's outputs and the job summary
  const ghOut = join(TMP, 'gh-output');
  const ghSum = join(TMP, 'gh-summary');
  writeFileSync(ghOut, '');
  writeFileSync(ghSum, '');
  await v.write('UpdateApp', { app: s.id, config: { compose: bad } });
  r = await cli(['app', 'deploy', s.name], { GITHUB_ACTIONS: 'true', GITHUB_OUTPUT: ghOut, GITHUB_STEP_SUMMARY: ghSum });
  assert.equal(r.code, 1, r.out + r.err);
  const token = /::stop-commands::([0-9a-f]{32})/.exec(r.out)?.[1];
  assert.ok(token, 'the log is fenced off from workflow commands');
  assert.ok(r.out.indexOf(`::${token}::`) > r.out.indexOf(`::stop-commands::${token}`));
  assert.match(r.out, /::error title=Vigil::Deploy .* failed at Verify/);
  const outputs = readFileSync(ghOut, 'utf8');
  assert.match(outputs, /^update-id=\S+$/m);
  assert.match(outputs, /^status=failure$/m);
  const summary = readFileSync(ghSum, 'utf8');
  assert.match(summary, /### Vigil: Deploy .*wait failed/);
  assert.match(summary, /\| Run in Vigil \| \[/);
  assert.match(summary, /\| Duration \| \d+ s/);

  // a deploy still in its Verify when the wait ends: 2, and it carries on in Vigil
  await v.write('UpdateApp', { app: s.id, config: { compose: good, before_deploy: { path: '', command: 'sleep 8' } } });
  r = await cli(['app', 'deploy', s.name, '--output', 'json', '--timeout', '3s']);
  assert.equal(r.code, 2, r.err);
  out = json(r.out);
  assert.equal(out.status, 'timeout');
  const u = await v.waitUpdate(out.run_id, 90_000);
  assert.ok(u.success, v.logsOf(u));
  await v.write('UpdateApp', { app: s.id, config: { before_deploy: { path: '', command: '' } } });

  // --no-wait: the run's id at once
  r = await cli(['app', 'deploy', s.name, '--no-wait']);
  assert.equal(r.code, 0, r.err);
  await v.waitUpdate(r.out.trim(), 90_000);
});

test('rollback goes to the last successful deploy before the current one that ran something else', async () => {
  const d = await sleepy('rb', 'busybox:1.37');
  assert.ok((await v.run('DeployApp', { app: d.id })).success);
  await v.write('UpdateApp', { app: d.id, config: { service: { ...d.config.service, image: 'busybox:1.36' } } });
  assert.ok((await v.run('DeployApp', { app: d.id })).success);
  // deployed again as it is: the same release, passed over
  assert.ok((await v.run('DeployApp', { app: d.id })).success);
  const r = await cli(['app', 'rollback', d.name, '--output', 'json']);
  assert.equal(r.code, 0, r.err);
  assert.equal(json(r.out).status, 'success');
  assert.match(r.err, /Rolling .*rb back to the deploy of .* \(busybox:1\.37\)/);
  const [back] = await v.read<any[]>('ListAppServices', { app: d.id });
  assert.equal(back.image, 'busybox:1.37');
  // the very image, by its digest
  assert.equal(back.container.image_id, dind('image', 'inspect', 'busybox:1.37', '--format', '{{.Id}}').trim());
  // --to a history id that is not there: refused
  const bad = await cli(['app', 'rollback', d.name, '--to', 'nope']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /has no entry nope/);
});

test('promote deploys exactly what the source ran, by its digest, through the target', async () => {
  const digest = dind('image', 'inspect', 'busybox:1.37', '--format', '{{index .RepoDigests 0}}').trim().split('@')[1]!;
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  const stg = await sleepy('stg', 'busybox:1.37');
  const prod = await sleepy('prod', 'busybox:1.36');
  assert.ok((await v.run('DeployApp', { app: stg.id })).success);
  const hist = await v.read<any[]>('ListAppDeployHistory', { app: stg.id });
  assert.equal(hist[0].digest, digest, 'the history keeps the digest it ran');
  const r = await cli(['app', 'promote', prod.name, '--from', stg.name, '--output', 'json']);
  assert.equal(r.code, 0, r.err);
  const out = json(r.out);
  assert.equal(out.status, 'success');
  const now = await v.read<any>('GetApp', { app: prod.id });
  assert.equal(now.config.service.image, `busybox@${digest}`);
  // the target's own run: its run is the target's
  const u = await v.read<any>('GetRun', { id: out.run_id });
  assert.equal(u.target.id, prod.id);
  // an app that runs a compose file is not promoted from an image app
  const s = await v.write('CreateApp', {
    name: `${P}promote-mixed`,
    config: { server_id: 'local', compose: 'services:\n  a:\n    image: busybox:1.37\n' },
  });
  const mixed = await cli(['app', 'promote', s.name, '--from', stg.name]);
  assert.equal(mixed.code, 1);
  assert.match(mixed.err, /promote between apps of one kind/);
});

test('an app deploys an exact commit of its repository, and CI images of the repository each service runs', async () => {
  const compose = (label: string) =>
    `services:\n  web:\n    image: busybox:\${WEB_TAG}\n    command: sleep 3600\n    labels:\n      vigil.test: ${label}\n`;
  git.repo(`${P}org/app`, { main: { 'compose.yaml': compose('one') }, dev: { 'compose.yaml': compose('two') } });
  const bare = join(git.root, `${P}org/app.git`);
  const [one, two] = execFileSync('git', ['rev-parse', 'main', 'dev'], { cwd: bare, encoding: 'utf8' }).trim().split('\n');
  const s = await v.write('CreateApp', {
    name: `${P}gitapp`,
    config: {
      server_id: 'local',
      git_provider: `127.0.0.1:${git.port}`,
      git_https: false,
      pull: false,
      repo: `${P}org/app`,
      branch: 'main',
      environment: 'WEB_TAG=1.37\n',
      webhook_secret: 'cli-app-secret',
      deploy_on: { ci: true },
    },
  });
  const label = async () => {
    const svc = await v.read<any[]>('ListAppServices', { app: s.id });
    const c = svc.find((x) => x.service === 'web')?.container;
    return { label: c?.labels?.['vigil.test'], image: c?.image };
  };

  // a commit on no branch the app follows (dev's head), fetched by itself, and the images: from the CLI
  let r = await cli(['app', 'deploy', s.name, '--commit', two!, '--images', 'web=busybox:1.36', '--output', 'json']);
  assert.equal(r.code, 0, r.err);
  let out = json(r.out);
  assert.equal(out.commit, two);
  assert.deepEqual(out.ref, { kind: 'commit', name: two });
  assert.deepEqual(out.images, { web: 'busybox:1.36' });
  let u = await v.read<any>('GetRun', { id: out.run_id });
  assert.match(v.logsOf(u), /Deploying the commit [0-9a-f]{12} \(exactly that commit/);
  assert.match(v.logsOf(u), /web: busybox:1\.37 → busybox:1\.36 \(WEB_TAG\)/);
  assert.deepEqual(await label(), { label: 'two', image: 'busybox:1.36' });
  assert.match((await v.read<any>('GetApp', { app: s.id })).config.environment, /^WEB_TAG=1\.36$/m);

  // an older commit of the branch, by its short name, through the API
  u = await v.run('DeployApp', { app: s.id, commit: one!.slice(0, 10) });
  assert.ok(u.success, v.logsOf(u));
  assert.equal(u.commit_hash, one);
  assert.equal((await label()).label, 'one');
  // the history keeps the commit and images: what a promotion hands on
  const hist = await v.read<any[]>('ListAppDeployHistory', { app: s.id });
  assert.equal(hist[1].commit, two);
  assert.deepEqual(hist[1].images, { web: 'busybox:1.36' });

  // another repository's image is refused, from the API (in the run, nothing changed) and from a CI body (400)
  u = await v.run('DeployApp', { app: s.id, images: { web: 'evil.example/busybox:1.36' } });
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /is not the image the service web runs/);
  assert.match((await v.read<any>('GetApp', { app: s.id })).config.environment, /^WEB_TAG=1\.36$/m);
  const body = JSON.stringify({ images: { web: 'evil.example/busybox:1.36' }, commit: one });
  const t = Math.floor(Date.now() / 1000);
  const { createHmac } = await import('node:crypto');
  const sig = `t=${t},v1=${createHmac('sha256', 'cli-app-secret').update(`${t}.${body}`).digest('hex')}`;
  const res = await fetch(`${v.url}/listener/custom/app/${s.id}/deploy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vigil-signature': sig },
    body,
  });
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as { error: string }).error, /is not the image the service web runs/);
  // a bad commit and both a ref and a commit: refused before a run
  await assert.rejects(v.execute('DeployApp', { app: s.id, commit: 'not-a-sha' }), /400/);
  await assert.rejects(v.execute('DeployApp', { app: s.id, commit: one, ref: { kind: 'branch', name: 'dev' } }), /not both/);

  // the CI body takes a commit and an image of its own repository: 202, deployed
  const good = JSON.stringify({ commit: two, images: { web: 'busybox:1.37' } });
  const t2 = Math.floor(Date.now() / 1000) + 1;
  const res2 = await fetch(`${v.url}/listener/custom/app/${s.id}/deploy`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-vigil-signature': `t=${t2},v1=${createHmac('sha256', 'cli-app-secret').update(`${t2}.${good}`).digest('hex')}`,
    },
    body: good,
  });
  assert.equal(res2.status, 202, await res2.clone().text());
  u = await v.waitUpdate(((await res2.json()) as { run_id: string }).run_id, 120_000);
  assert.ok(u.success, v.logsOf(u));
  assert.deepEqual(await label(), { label: 'two', image: 'busybox:1.37' });
});

test('an app whose UI compose names the image takes a CI image in that line; someone with Operate only when CI is on', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}uiapp`,
    config: { server_id: 'local', compose: 'services:\n  app:\n    # the app\n    image: "busybox:1.37"\n    command: sleep 3600\n' },
  });
  const u = await v.run('DeployApp', { app: s.id, images: { app: 'busybox:1.36' } });
  assert.ok(u.success, v.logsOf(u));
  assert.equal(
    (await v.read<any>('GetApp', { app: s.id })).config.compose,
    'services:\n  app:\n    # the app\n    image: "busybox:1.36"\n    command: sleep 3600\n',
  );
  // a person with Operate: refused while the app takes no CI deploys, allowed once it does
  await v.as(`${P}exec`, 'cli-exec-password-1');
  const id = (await v.read<any[]>('ListUsers')).find((x) => x.username === `${P}exec`).id;
  await v.write('UpdateUserCreateRights', { user: id, enabled: true });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id },
    resource_target: { type: 'App', id: s.id },
    permission: 'Operate',
  });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id },
    resource_target: { type: 'Server', id: 'local' },
    permission: 'View',
  });
  const ex = await v.as(`${P}exec`, 'cli-exec-password-1');
  await assert.rejects(ex.execute('DeployApp', { app: s.id, images: { app: 'busybox:1.37' } }), /needs Manage/);
  await v.write('UpdateApp', { app: s.id, config: { deploy_on: { ci: true } } });
  const started = await ex.execute('DeployApp', { app: s.id, images: { app: 'busybox:1.37' } });
  assert.ok((await v.waitUpdate(started.id, 120_000)).success);
  assert.match((await v.read<any>('GetApp', { app: s.id })).config.compose, /image: "busybox:1\.37"/);
});

test('the vigil/deploy Action: a GitHub Deployment, in progress then success or failure, linking the run and the app', async () => {
  const seen: { method: string; path: string; auth: string; body: any }[] = [];
  const gh: Server = createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      seen.push({ method: req.method!, path: req.url!, auth: String(req.headers.authorization), body: b ? JSON.parse(b) : null });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/repos/acme/app/deployments') {
        res.statusCode = 201;
        return res.end(JSON.stringify({ id: 42 }));
      }
      if (req.method === 'POST' && req.url === '/repos/acme/app/deployments/42/statuses') {
        res.statusCode = 201;
        return res.end('{}');
      }
      res.statusCode = 404;
      res.end('{"message":"Not Found"}');
    });
  });
  await new Promise<void>((r) => gh.listen(0, '127.0.0.1', r));
  const api = `http://127.0.0.1:${(gh.address() as AddressInfo).port}`;
  const d = await sleepy('action', 'busybox:1.36', { links: ['https://api.example.com'] });
  const outFile = join(TMP, 'action-output');
  const run = (inputs: Record<string, string>) =>
    new Promise<{ code: number; out: string; err: string }>((resolve) => {
      writeFileSync(outFile, '');
      const base = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith('GITHUB_') && !k.startsWith('VIGIL_') && !k.startsWith('INPUT_')),
      );
      const env = {
        ...base,
        GITHUB_ACTIONS: 'true',
        GITHUB_API_URL: api,
        GITHUB_SERVER_URL: 'https://github.example.com',
        GITHUB_REPOSITORY: 'acme/app',
        GITHUB_RUN_ID: '4821',
        GITHUB_SHA: 'a'.repeat(40),
        GITHUB_OUTPUT: outFile,
        GITHUB_STEP_SUMMARY: join(TMP, 'action-summary'),
        INPUT_URL: v.url,
        INPUT_API_KEY: key.key,
        INPUT_API_SECRET: key.secret,
        INPUT_GITHUB_TOKEN: 'ghs_testtoken',
        INPUT_TIMEOUT: '2m',
        ...inputs,
      };
      const child = spawn(process.execPath, [join(ROOT, 'actions/deploy/deploy.mjs')], {
        cwd: TMP,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (x) => (out += x));
      child.stderr.on('data', (x) => (err += x));
      child.on('close', (code) => resolve({ code: code ?? -1, out, err }));
    });
  try {
    let r = await run({ INPUT_APP: d.name, INPUT_IMAGE: '1.37', INPUT_ENVIRONMENT: 'staging' });
    assert.equal(r.code, 0, r.out + r.err);
    const [made, progress, done] = seen;
    assert.equal(made!.path, '/repos/acme/app/deployments');
    assert.equal(made!.auth, 'Bearer ghs_testtoken');
    assert.equal(made!.body.ref, 'a'.repeat(40));
    assert.equal(made!.body.environment, 'staging');
    assert.equal(progress!.path, '/repos/acme/app/deployments/42/statuses');
    assert.equal(progress!.body.state, 'in_progress');
    assert.equal(progress!.body.log_url, 'https://github.example.com/acme/app/actions/runs/4821');
    assert.equal(done!.body.state, 'success');
    assert.match(done!.body.log_url, new RegExp(`^${v.url}/activity/\\w+`));
    assert.equal(done!.body.environment_url, 'https://api.example.com');
    const outputs = readFileSync(outFile, 'utf8');
    assert.match(outputs, /^status=success$/m);
    assert.match(outputs, /^update-id=\w+$/m);
    assert.match(outputs, /^url=http:\/\/127\.0\.0\.1:\d+\/activity\/\w+$/m);
    assert.equal((await v.read<any>('GetApp', { app: d.id })).config.service.image, 'busybox:1.37');

    // a deploy that fails: the Deployment fails, and so does the step
    seen.length = 0;
    const svc = (await v.read<any>('GetApp', { app: d.id })).config.service;
    await v.write('UpdateApp', { app: d.id, config: { service: { ...svc, command: 'sh -c "exit 4"' }, verify_s: 3 } });
    r = await run({ INPUT_APP: d.name, INPUT_ENVIRONMENT_URL: 'https://override.example.com' });
    assert.equal(r.code, 1, r.out + r.err);
    assert.deepEqual(
      seen.map((x) => x.body?.state ?? 'made'),
      ['made', 'in_progress', 'failure'],
    );
    assert.equal(seen[2]!.body.environment_url, 'https://override.example.com');
    assert.match(readFileSync(outFile, 'utf8'), /^status=failure$/m);

    // one way to sign in: a key beside auth: oidc is refused, and nothing is made (ci-cli.test.ts has auth: oidc itself)
    seen.length = 0;
    r = await run({ INPUT_APP: d.name, INPUT_AUTH: 'oidc' });
    assert.equal(r.code, 1);
    assert.match(r.out, /leave api-key and api-secret out/);
    assert.equal(seen.length, 0);
    // no GitHub Deployment when asked not to; a GitHub that says no does not stop the deploy
    await v.write('UpdateApp', { app: d.id, config: { service: { ...svc, command: 'sleep 3600' } } });
    r = await run({ INPUT_APP: d.name, INPUT_GITHUB_DEPLOYMENT: 'false' });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(seen.length, 0);
    r = await run({ INPUT_APP: d.name, GITHUB_REPOSITORY: 'acme/elsewhere' });
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /::warning title=Vigil::No GitHub Deployment was made/);
  } finally {
    gh.close();
  }
});

test('a wait goes on while Vigil is out of reach for a moment; a promotion hands on the images a redeploy still runs', async () => {
  const app = await sleepy('blip', 'busybox:1.37');
  // in front of Core: no sockets, and the first questions about the run go unanswered
  let refused = 0;
  const front = createServer((q, s) => {
    if (q.url?.endsWith('/GetRun') && refused < 2) {
      refused++;
      return refused === 1 ? void q.socket.destroy() : void s.writeHead(502, { 'content-type': 'text/html' }).end('<h1>Bad gateway</h1>');
    }
    const to = request(`${v.url}${q.url}`, { method: q.method, headers: q.headers }, (r) => {
      s.writeHead(r.statusCode ?? 500, r.headers);
      r.pipe(s);
    });
    q.pipe(to);
  });
  await new Promise<void>((r) => front.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${(front.address() as { port: number }).port}`;
    const r = await cli(['app', 'deploy', app.name, '--output', 'json'], { VIGIL_URL: url });
    assert.equal(r.code, 0, r.err);
    assert.equal(json(r.out).status, 'success');
    assert.equal(refused, 2);
    assert.match(r.err, /Vigil does not answer/);
  } finally {
    front.close();
  }

  const compose = (image: string) => `services:\n  web:\n    image: ${image}\n    command: ["sleep", "3600"]\n    stop_grace_period: 0s\n`;
  const make = (name: string, image: string) =>
    v.write('CreateApp', { name: `${P}${name}`, config: { server_id: 'local', verify_s: 1, compose: compose(image) } });
  const stg = await make('hand-stg', 'busybox:1.36');
  const prod = await make('hand-prod', 'busybox:1.36');
  assert.ok((await v.run('DeployApp', { app: stg.id, images: { web: 'busybox:1.37' } })).success);
  assert.ok((await v.run('DeployApp', { app: stg.id })).success, 'deployed again by hand, with no image given');
  const p = await cli(['app', 'promote', prod.name, '--from', stg.name]);
  assert.equal(p.code, 0, p.err);
  assert.match((await v.read('GetApp', { app: prod.id })).config.compose, /busybox:1\.37/);
  // an image the app no longer runs is not handed on
  await v.write('UpdateApp', { app: stg.id, config: { compose: compose('busybox:1.36') } });
  assert.ok((await v.run('DeployApp', { app: stg.id })).success);
  assert.equal((await v.read<any[]>('ListAppDeployHistory', { app: stg.id }))[0].images, undefined);
  for (const a of [stg, prod, app]) {
    await v.run('DestroyApp', { app: a.id });
    await v.write('DeleteApp', { app: a.id });
  }
});
