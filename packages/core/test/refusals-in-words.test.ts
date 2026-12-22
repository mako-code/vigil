/**
 * Refusals and failures said in plain words, against a real Core (port 9271) on the shared dind: secrets hidden in
 * inspect, names that clash, a stop during a deploy, a cancelled workflow, an undefined variable, something still in
 * use, unknown config keys, an unreadable compose file, git failures. Everything it makes is named fxc-… (sandboxes
 * vigil-test-fxc-…, never deployed: the name guard needs no msb), and is removed at the end. The git host is the
 * loopback one (git-http.ts): no network.
 *
 *   node --test packages/core/test/refusals-in-words.test.ts
 */
import { resourceKey, type ResourceType } from '@vigil/shared';
import { createHmac } from 'node:crypto';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { whatWentWrong } from '../src/alert-words.ts';

let v: Vigil;
let host: GitHost;
// what it deploys on the shared dind carries the run's tag (helpers.ts RUN): another run's suite never meets it
const P = `fxc-${RUN}-`;
const SECRET = 'fxc-s3cr3t-pw-9921';
const made: { type: string; id: string }[] = [];
const sleeper = (svc: string, extra = '') => `services:\n  ${svc}:\n    image: busybox:1.36\n    command: ["sleep", "3600"]\n${extra}`;

before(async () => {
  v = await startCore({ port: 9271, approveSignUps: true });
  await v.write('CreateSecret', { name: 'FXC_PW', value: SECRET, is_secret: true });
  host = await gitHost();
  host.repo('fxc/app', { main: { 'compose.yaml': sleeper('app') } });
});
after(async () => {
  for (const m of made.reverse()) {
    if (m.type === 'App') await v.run('DestroyApp', { app: m.id }).catch(() => {});
    await v.write(`Delete${m.type}`, { [resourceKey(m.type as ResourceType)]: m.id }).catch(() => {});
  }
  await v.write('DeleteSecret', { name: 'FXC_PW' }).catch(() => {});
  await host?.close();
  await v?.stop();
});

const app = async (name: string, compose: string, extra: object = {}) => {
  const s = await v.write('CreateApp', { name, config: { server_id: 'local', compose, ...extra } });
  made.push({ type: 'App', id: s.id });
  return s;
};

test('container inspect hides resolved secrets (app and server reads)', async () => {
  const s = await app(`${P}sec`, sleeper('web', '    environment:\n      DB_PASSWORD: "${{ secrets.FXC_PW }}"\n'));
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  const viaApp = JSON.stringify(await v.read('InspectAppContainer', { app: s.id, service: 'web' }));
  assert.ok(viaApp.includes('DB_PASSWORD='), 'the variable is listed');
  assert.ok(!viaApp.includes(SECRET), 'InspectAppContainer gave the secret');
  for (const read of ['InspectContainer', 'InspectContainer']) {
    const viaServer = JSON.stringify(await v.read(read, { server: 'local', container: `${P}sec-web-1` }));
    assert.ok(viaServer.includes('DB_PASSWORD=«secret»'), `${read}: ${viaServer.slice(0, 200)}`);
    assert.ok(!viaServer.includes(SECRET), `${read} gave the secret`);
  }
});

test('an app name that slugs like another app on the server is refused, naming it', async () => {
  await app('fxc-dup', sleeper('alpha'));
  await assert.rejects(
    v.write('CreateApp', { name: 'FXC Dup', config: { server_id: 'local', compose: sleeper('beta') } }),
    (e: any) => e.status === 409 && /fxc-dup/.test(e.message) && /compose project fxc-dup/.test(e.message),
  );
  await assert.rejects(
    v.write('CreateApp', { name: 'fxc-other', config: { server_id: 'local', project_name: 'fxc-dup', compose: sleeper('beta') } }),
    /compose project fxc-dup/,
  );
  const other = await app('fxc-dup-2', sleeper('beta'));
  await assert.rejects(v.write('RenameApp', { app: other.id, name: 'FXC_DUP'.replace('_', '-') }), (e: any) => e.status === 409);
  // its own project name makes a different name fine
  const own = await app('FXC dup!', sleeper('gamma'), { project_name: 'fxc-own-project', checkout_dir: 'apps/fxc-own-folder' });
  assert.ok(own.id);
});

test('a renamed app keeps its folder and project (nothing left behind)', async () => {
  const s = await app(`${P}ren`, sleeper('app'));
  assert.ok((await v.run('DeployApp', { app: s.id })).success);
  assert.equal((await v.read('GetApp', { app: s.id })).info.deployed_dir, `apps/${P}ren`);
  await v.write('RenameApp', { app: s.id, name: `${P}ren-renamed` });
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  const agentDir = join(v.dataDir, 'agent', 'apps');
  assert.ok(existsSync(join(agentDir, `${P}ren`, 'compose.yaml')), 'the app still deploys from its own folder');
  assert.ok(!existsSync(join(agentDir, `${P}ren-renamed`)), 'a second folder was made for the new name');
  // and the old name's slug is still taken by it
  await assert.rejects(
    v.write('CreateApp', { name: `${P}ren`, config: { server_id: 'local', compose: sleeper('x') } }),
    new RegExp(`${P}ren`),
  );
});

test('a sandbox whose msb name another sandbox on the server has is refused', async () => {
  const a = await v.write('CreateSandbox', { name: 'vigil-test-fxc SB a', config: { server_id: 'local', image: 'alpine' } });
  made.push({ type: 'Sandbox', id: a.id });
  await assert.rejects(
    v.write('CreateSandbox', { name: 'VIGIL-TEST-FXC-SB-A', config: { server_id: 'local', image: 'alpine' } }),
    (e: any) => e.status === 409 && /vigil-test-fxc-sb-a/.test(e.message),
  );
  await assert.rejects(
    v.write('CreateSandbox', {
      name: 'vigil-test-fxc-other',
      config: { server_id: 'local', image: 'alpine', sandbox_name: 'vigil-test-fxc-sb-a' },
    }),
    /already called vigil-test-fxc-sb-a/,
  );
});

test('a wrong password or code in a re-auth step is 403/400, and the session stays', async () => {
  const pw = 'fxc-reauth-password';
  const u = await v.as('fxc-reauth', pw);
  const post = (path: string, body: object) =>
    fetch(`${v.url}/auth/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: u.cookie },
      body: JSON.stringify(body),
    });
  const wrong = await post('totp/enroll', { password: 'not-the-password' });
  assert.equal(wrong.status, 403);
  assert.match(((await wrong.json()) as any).error, /password is not right/);
  assert.equal((await fetch(`${v.url}/auth/me`, { headers: { cookie: u.cookie } })).status, 200, 'still signed in');
  const ok = await post('totp/enroll', { password: pw });
  assert.equal(ok.status, 200);
  const badCode = await post('totp/confirm', { code: '000000' });
  assert.equal(badCode.status, 400);
  const pwChange = await post('password', { current: 'nope', password: 'fxc-new-password-1' });
  assert.equal(pwChange.status, 403);
  assert.equal((await fetch(`${v.url}/auth/me`, { headers: { cookie: u.cookie } })).status, 200, 'still signed in');
  // no session at all is still 401
  assert.equal(
    (await fetch(`${v.url}/auth/totp/enroll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status,
    401,
  );
});

test('a Stop during a Deploy is refused with 409 naming the app; Deploy ends as it says', async () => {
  const s = await app(`${P}busy`, sleeper('app'));
  const dep = await v.execute('DeployApp', { app: s.id });
  await assert.rejects(
    v.execute('StopApp', { app: s.id }),
    (e: any) => e.status === 409 && new RegExp(`App ${P}busy is deploying`).test(e.message),
  );
  const done = await v.waitUpdate(dep.id);
  assert.ok(done.success, v.logsOf(done));
  assert.equal((await v.read('GetApp', { app: s.id })).state, 'Running');
});

test('a cancelled workflow is Cancelled: not Failed, no failure alert', async () => {
  const proc = await v.write('CreateWorkflow', {
    name: 'fxc-wf',
    config: { steps: [{ kind: 'call', name: 'Wait', call: 'Sleep', params: { duration_ms: 30_000 } }] },
  });
  made.push({ type: 'Workflow', id: proc.id });
  const run = await v.execute('RunWorkflow', { workflow: proc.id });
  await new Promise((r) => setTimeout(r, 800));
  await v.run('CancelWorkflowRun', { workflow: proc.id });
  const u = await v.waitUpdate(run.id, 20_000);
  assert.equal(u.cancelled, true, v.logsOf(u));
  assert.equal(u.success, false);
  assert.equal((await v.read<any[]>('ListWorkflows')).find((x) => x.id === proc.id).state, 'Cancelled');
  await new Promise((r) => setTimeout(r, 500));
  const alerts = (await v.read<any[]>('ListAlerts', { limit: 200 })).filter((a) => a.target.id === proc.id);
  assert.deepEqual(
    alerts.map((a) => a.type),
    [],
    'a cancel opened an alert',
  );
  // nothing has failed in this Core so far: the cancelled run is not counted as a failure
  assert.equal((await v.read('GetActivityTimeline', { hours: 1 })).failed, 0);
});

test('a deploy that refers to an undefined variable stops at Secrets, naming it', async () => {
  const s = await app('fxc-undef', sleeper('app', '    environment:\n      GREETING: "${{ secrets.FXC_NOT_DEFINED }}"\n'));
  const u = await v.run('DeployApp', { app: s.id });
  assert.equal(u.success, false);
  const stage = u.logs.find((l: any) => l.stage === 'Secrets');
  assert.ok(stage && !stage.success, v.logsOf(u));
  assert.match(stage.stderr, /FXC_NOT_DEFINED is not defined, so nothing was deployed/);
  assert.ok(!u.logs.some((l: any) => l.stage === 'Compose up'), 'compose ran');
  const d = await v.write('CreateApp', {
    name: 'fxc-undef-dep',
    config: {
      server_id: 'local',
      source: 'image',
      service: { image: 'busybox:1.36', command: 'sleep 3600' },
      environment: 'X=${{ secrets.FXC_NOT_DEFINED }}',
    },
  });
  made.push({ type: 'App', id: d.id });
  const du = await v.run('DeployApp', { app: d.id });
  assert.equal(du.success, false);
  assert.match(v.logsOf(du), /FXC_NOT_DEFINED is not defined/);
});

test('a server or a build machine still used is not deleted; the 409 names what uses it', async () => {
  const srv = await v.write('CreateServer', { name: 'fxc-srv', config: { address: 'ws://127.0.0.1:18399' } });
  made.push({ type: 'Server', id: srv.id });
  const s = await v.write('CreateApp', { name: 'fxc-on-srv', config: { server_id: srv.id, compose: sleeper('app') } });
  await assert.rejects(
    v.write('DeleteServer', { server: srv.id }),
    (e: any) => e.status === 409 && /fxc-srv is still used by fxc-on-srv\. Move it to another server/.test(e.message),
  );
  await v.write('DeleteApp', { app: s.id });
  await v.write('CreateBuildMachine', { name: 'fxc-machine', machine: { kind: 'agent', address: 'ws://127.0.0.1:9' } });
  const build = await v.write('CreateBuild', {
    name: 'fxc-build',
    config: { build_machine: 'fxc-machine', dockerfile: 'FROM busybox:1.36\n' },
  });
  await assert.rejects(
    v.write('DeleteBuildMachine', { name: 'fxc-machine' }),
    (e: any) => e.status === 409 && /1 build runs on fxc-machine \(fxc-build\)/.test(e.message),
  );
  await v.write('DeleteBuild', { build: build.id });
  await v.write('DeleteBuildMachine', { name: 'fxc-machine' });
  await v.write('DeleteServer', { server: srv.id });
});

test('a refused terminal command is an HTTP 403 before any output', async () => {
  const reader = await v.as('fxc-term-reader', 'fxc-term-reader-pw');
  const r = await fetch(`${v.url}/terminal/run/container`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: reader.cookie },
    body: JSON.stringify({ server: 'local', container: `${P}sec-web-1`, command: 'echo hi' }),
  });
  assert.equal(r.status, 403);
  assert.match(((await r.json()) as any).error, /Terminal/);
  const empty = await v.fetch('/terminal/run/container', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ server: 'local', container: `${P}sec-web-1`, command: '' }),
  });
  assert.equal(empty.status, 400);
});

test('unknown config keys are refused by name; server (as sync files write it) is server_id', async () => {
  await assert.rejects(
    v.write('CreateApp', { name: 'fxc-typo', config: { server_id: 'local', bogus_field: 1, compose: 'x' } }),
    (e: any) => e.status === 400 && /bogus_field/.test(e.message),
  );
  const s = await app('fxc-alias', sleeper('app'), { server_id: undefined, server: 'local' });
  const local = (await v.read<any[]>('ListServers')).find((x) => x.name === 'local');
  assert.equal(s.config.server_id, local.id);
  await assert.rejects(v.write('UpdateApp', { app: s.id, config: { serverr: 'local' } }), /serverr/);
});

test('an unreadable compose file is said on save; parse errors and states read plainly in alerts', async () => {
  const s = await app('fxc-broken', 'services:\n  web:\n    image: busybox\n   bad: [\n');
  assert.ok(s.warnings?.[0]?.includes('does not read'), JSON.stringify(s.warnings));
  const w = whatWentWrong(
    'Pull images failed: failed to parse /private/tmp/vigil-x/agent/apps/rvx-broken/compose.yaml: go-yaml load error in parser (while parsing a block mapping) at L2.C3-L4.C4: did not find expected key',
    { server: 'local' },
  );
  assert.equal(w.words, 'compose.yaml line 4: did not find expected key');
  assert.ok(!w.raw?.includes('/private/tmp'), w.raw);
  const r = whatWentWrong(
    'Pull images failed: failed to resolve reference "localhost:5999/app:1": failed to do request: Head "https://localhost:5999/v2/app/manifests/1": dial tcp [::1]:5999: connect: connection refused',
    { server: 'local' },
  );
  assert.equal(r.words, 'The registry of localhost:5999/app:1 cannot be reached on local (nothing answers at [::1]:5999)');
});

test("git failures are 404 in plain words, without the agent's folders", async () => {
  const provider = `127.0.0.1:${host.port}`;
  await assert.rejects(
    v.read('InspectGitRepo', { provider, repo: 'fxc/nope', https: false }),
    (e: any) => e.status === 404 && /No repository fxc\/nope on 127\.0\.0\.1/.test(e.message),
  );
  await assert.rejects(
    v.read('InspectGitRepo', { provider, repo: 'fxc/app', https: false, branch: 'nope' }),
    (e: any) => e.status === 404 && /has no branch nope/.test(e.message) && !/\.cache/.test(e.message),
  );
  assert.doesNotMatch(v.output(), /RpcError/);
});

test('the username rule names what it takes', async () => {
  const r = await fetch(`${v.url}/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'fxc ünï', password: 'fxc-password-123' }),
  });
  assert.equal(r.status, 400);
  assert.match(((await r.json()) as any).error, /a–z, A–Z, digits and \. _ @ \+ -/);
});

test('a server to use names both permissions it takes', async () => {
  const kim = await v.as('fxc-kim', 'a-long-password-9');
  const id = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'fxc-kim').id;
  const server = (await v.read('GetServer', { server: 'local' })).id;
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id },
    resource_target: { type: 'Server', id: server },
    permission: { level: 'None', specific: ['Attach'] },
  });
  await assert.rejects(kim.write('CreateApp', { name: `${P}kim`, config: { server_id: server, compose: sleeper('a') } }), (e: any) => {
    assert.equal(e.status, 403);
    assert.match(e.message, /You need View and Attach on the server local/);
    return true;
  });
});

test('a signed webhook asked for an action its type does not have is told which it has', async () => {
  const a = await v.write('CreateApp', { name: `${P}hook`, config: { webhook_secret: SECRET } });
  made.push({ type: 'App', id: a.id });
  const t = Math.floor(Date.now() / 1000);
  const mac = createHmac('sha256', SECRET).update(`${t}.{}`).digest('hex');
  const r = await fetch(`${v.url}/listener/custom/app/${a.id}/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vigil-signature': `t=${t},v1=${mac}` },
    body: '{}',
  });
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { error: string }).error, 'An app webhook does deploy or refresh, not build');
});
