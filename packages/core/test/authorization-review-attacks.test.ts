/**
 * Ways past a grant, an approval or a proof that a review of 1.1.2 found, each tried again here: a control that is
 * refused, then the way round it. Docker is the dind; names carry the run's tag.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { base32Decode, hotp, totpStep } from '../src/auth-extra.ts';
import { DIND, dind, ensureSwarmManager } from './dind.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `azr-${RUN}`;
const no = { status: 403 };
type Client = Awaited<ReturnType<Vigil['as']>>;
let v: Vigil;
let host = '';
let mal: Client;
let eve: Client;
let boss: Client;
const ids: Record<string, string> = {};
const grant = (who: string, type: string, id: string, level: string, specific: string[] = []) =>
  v.write('GrantOnResource', {
    user_target: { type: 'User', id: ids[who] },
    resource_target: { type, id },
    permission: { level, specific },
  });
const secretGrant = (who: string, pattern: string, level: string, reveal = false) =>
  v.write('SetSecretGrant', { subject: { type: 'User', id: ids[who] }, pattern, level, reveal });
const compose = (n: number, more = '') =>
  `services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "${n}"]\n    stop_grace_period: 0s\n${more}`;
const quietly = (...a: string[]) => {
  try {
    return dind(...a);
  } catch {
    return '';
  }
};

before(async () => {
  host = mkdtempSync(join(tmpdir(), 'vigil-azr-'));
  v = await startCore({ approveSignUps: true, env: { VIGIL_SECRET_REGISTRY_TOKEN: 'core-own-secret-9f31' } });
  mal = await v.as('mal', 'mal-password-1');
  eve = await v.as('eve', 'eve-password-1');
  await v.write('CreateLocalUser', { username: 'boss', password: 'second-admin-pw-1' });
  await v.write('UpdateUserAdmin', { user: 'boss', admin: true });
  boss = await v.as('boss', 'second-admin-pw-1');
  for (const u of await v.read<any[]>('ListUsers')) ids[u.username] = u.id;
  ids.local = (await v.read('GetServer', { server: 'local' })).id;
  await v.write('SetSecretsPolicy', { default_use: 'nobody' });
  await v.write('CreateSecretEnvironment', { name: 'Production' });
});
after(async () => {
  quietly('compose', '-p', `${P}-prot`, 'down', '-t', '0');
  quietly('compose', '-p', `${P}-evt`, 'down', '-t', '0');
  quietly('compose', '-p', `${P}-left`, 'down', '-t', '0');
  quietly('service', 'rm', `${P}-svc`);
  await v?.stop();
  rmSync(host, { recursive: true, force: true });
});

test('Manage on an app without Attach on its server reads, writes and runs nothing on the host', async () => {
  const own = join(host, 'own');
  const other = join(host, 'other');
  for (const d of [own, other]) mkdirSync(d);
  writeFileSync(join(own, 'compose.yaml'), compose(5));
  writeFileSync(join(other, 'secret.txt'), 'HOST-ONLY');
  const app = (await v.write('CreateApp', { name: `${P}-h`, config: { server_id: 'local', source: 'host', directory: own } })).id;
  await grant('mal', 'App', app, 'Manage');
  await mal.write('UpdateApp', { app, config: { directory: other, files: ['secret.txt'] } });
  const seen = await mal.write('RefreshApp', { app });
  assert.ok(!JSON.stringify(seen).includes('HOST-ONLY'));
  assert.match(JSON.stringify(seen.info.repo_errors), /Attach/, 'it says what is missing');
  await assert.rejects(mal.write('WriteAppFile', { app, file_path: 'planted.txt', contents: 'x' }), no);
  await mal.write('UpdateApp', { app, config: { command_wrapper: `id > ${other}/ran.txt; \${{ command }}` } });
  await assert.rejects(mal.read('GetAppCompose', { app }), no);
  await mal.write('DeleteApp', { app });
  assert.deepEqual(readdirSync(other), ['secret.txt'], 'nothing written, nothing run, nothing removed');
});

test('Manage on a build without Attach on its server reads and writes nothing on the host', async () => {
  const dir = join(host, 'build');
  mkdirSync(dir);
  writeFileSync(join(dir, 'secret.txt'), 'HOST-ONLY');
  const build = (
    await v.write('CreateBuild', {
      name: `${P}-b`,
      config: { server_id: 'local', files_on_host: true, build_path: host, dockerfile_path: 'D' },
    })
  ).id;
  await grant('mal', 'Build', build, 'Manage');
  await mal.write('UpdateBuild', { build, config: { build_path: dir, dockerfile_path: 'secret.txt' } });
  await assert.rejects(mal.write('ReadBuildSource', { build }), no);
  await assert.rejects(mal.write('WriteBuildFile', { build, contents: 'x' }), no);
});

test('Manage without Reveal reads no value: not one set again as plain, moved, made plain, exported or named', async () => {
  await secretGrant('mal', 'base:/shop/**', 'Manage');
  await secretGrant('mal', 'base:/mine/**', 'Manage', true);
  const at = { path: '/shop', name: 'KEY' };
  await v.write('CreateSecret', { ...at, value: 'old-value-1' });
  await assert.rejects(mal.write('RevealSecret', at), no);
  // deleted and set again as plain, it stays a secret
  await mal.write('DeleteSecret', at);
  await mal.write('SetSecrets', { changes: [{ ...at, value: 'x', is_secret: false }] });
  await assert.rejects(mal.write('RevealSecret', { ...at, version: 1 }), no);
  await assert.rejects(mal.read('DiffSecretVersions', { ...at, from: 1, to: 3, values: true }), no);
  // moved to where the mover reads
  await assert.rejects(mal.write('MoveSecret', { ...at, to_path: '/mine' }), no);
  await mal.write('MoveSecret', { ...at, to_path: '/shop/deeper' });
  // one of Core's own, through a plain value that refers to it
  await mal.write('SetSecrets', { changes: [{ path: '/shop', name: 'P', value: '${{ secrets.REGISTRY_TOKEN }}', is_secret: false }] });
  await assert.rejects(mal.write('ExportSecrets', { path: '/shop', inherit: false, format: 'json' }), no);
  const admin = await v.write('ExportSecrets', { path: '/shop', inherit: false, format: 'json' });
  assert.equal(admin.values.P, 'core-own-secret-9f31', 'an admin exports it');
  // made plain by someone who may not read what another environment once held
  const k = { path: '/d', name: 'K' };
  await secretGrant('eve', 'base:/d/**', 'Manage', true);
  await secretGrant('eve', 'production:/d/**', 'View');
  await v.write('CreateSecret', { ...k, value: 'base-value' });
  await v.write('SetSecrets', { env: 'production', changes: [{ ...k, value: 'production-old' }] });
  await v.write('SetSecrets', { env: 'production', changes: [{ ...k, remove: true }] });
  await assert.rejects(eve.write('UpdateSecretSettings', { ...k, is_secret: false }), no);
  // a change's words name only what its reader may see
  await v.write('SetSecrets', {
    changes: [
      { path: '/d', name: 'SEEN', value: 'a' },
      { path: '/hidden', name: 'ACQUISITION', value: 'b' },
    ],
  });
  const [change] = await eve.read<any[]>('ListSecretChanges', { limit: 1 });
  assert.match(change.summary, /SEEN/);
  assert.ok(!JSON.stringify(change).includes('ACQUISITION'));
});

test('an export names no value its reader has no grant on', async () => {
  await v.write('CreateSecret', { path: '/hidden', name: 'PARTNER_URL', value: 'https://deal.example', is_secret: false });
  const config = { environment: 'A=${{ secrets.PARTNER_URL }}\n' };
  const app = (await eve.write('CreateApp', { name: `${P}-e`, config })).id;
  const out = await eve.read('ExportResources', { targets: [{ type: 'App', id: app }], include_secrets: true });
  assert.ok(!out.yaml.includes('deal.example'));
  assert.match((await v.read('ExportResources', { targets: [{ type: 'App', id: app }], include_secrets: true })).yaml, /deal\.example/);
});

test(
  'a protected app: Restart runs neither a saved wrapper nor a saved hook; the approved deploy brings them',
  { timeout: 180_000 },
  async () => {
    const app = (await v.write('CreateApp', { name: `${P}-prot`, config: { server_id: 'local', compose: compose(3600) } })).id;
    const first = await v.run('DeployApp', { app });
    assert.ok(first.success, v.logsOf(first));
    await grant('mal', 'App', app, 'Manage', ['Logs']);
    await grant('mal', 'Server', ids.local!, 'View', ['Attach']);
    await v.write('SetApprovalPolicy', { target: { type: 'App', id: app }, required: 1, covers: ['deploy', 'destroy'] });
    assert.equal(((await mal.execute('DeployApp', { app })) as any).approval_request.status, 'pending');
    const ran = join(host, 'wrapper-ran');
    const hook = '    post_start:\n      - command: ["touch", "/hook-ran"]\n';
    await mal.write('UpdateApp', { app, config: { compose: compose(3599, hook), command_wrapper: `touch ${ran}; \${{ command }}` } });
    const r = await v.waitUpdate((await mal.execute<any>('RestartApp', { app })).id);
    assert.ok(r.success, v.logsOf(r));
    await mal.read('GetAppCompose', { app });
    await mal.read('GetAppLog', { app });
    await v.waitUpdate((await mal.execute<any>('PullApp', { app })).id);
    assert.ok(!existsSync(ran), 'the wrapper ran without an approval');
    assert.equal(quietly('exec', `${P}-prot-web-1`, 'ls', '/hook-ran'), '', 'the hook ran without an approval');
    assert.match(dind('inspect', '-f', '{{.Config.Cmd}}', `${P}-prot-web-1`), /3600/);
    const waiting = await v.read<any[]>('ListApprovalRequests', { status: 'pending' });
    for (const w of waiting) await v.write('WithdrawApprovalRequest', { id: w.id }).catch(() => {});
    const asked = (await mal.execute('DeployApp', { app })) as any;
    const { run_id } = await v.write('ApproveRequest', { id: asked.approval_request.id });
    const d = await v.waitUpdate(run_id);
    assert.ok(d.success, v.logsOf(d));
    assert.ok(existsSync(ran), 'approved, the new wrapper runs');
  },
);

test(
  'what waits for approval is used by nothing else: Destroy, Pull, the logs; unchanged, the app’s own hooks run',
  { timeout: 240_000 },
  async () => {
    const name = `${P}-wait`;
    const says = '    pre_stop:\n      - command: ["touch", "/kept/hook"]\n    volumes: ["kept:/kept"]\n';
    const text = (n: number, hook = says) => `${compose(n, hook)}volumes:\n  kept:\n`;
    const app = (await v.write('CreateApp', { name, config: { server_id: 'local', compose: text(3600) } })).id;
    const up = await v.run('DeployApp', { app });
    assert.ok(up.success, v.logsOf(up));
    await grant('mal', 'App', app, 'Manage', ['Logs']);
    await grant('mal', 'Server', ids.local!, 'View', ['Attach']);
    await v.write('SetApprovalPolicy', { target: { type: 'App', id: app }, required: 1, covers: ['deploy'] });
    const kept = () => quietly('run', '--rm', '--pull', 'never', '-v', `${name}_kept:/kept`, 'busybox:1.37', 'ls', '/kept').trim();
    const as = async (call: string) => v.waitUpdate((await mal.execute<any>(call, { app })).id);
    try {
      // nothing saved since: its approved hook runs, as on an app nobody protects
      const stop = await as('StopApp');
      assert.ok(stop.success, v.logsOf(stop));
      assert.equal(kept(), 'hook');
      assert.ok((await as('StartApp')).success);
      // a hook, an env file over a script and a wrapper, saved and not approved
      const mark = join(host, 'waited');
      await mal.write('UpdateApp', {
        app,
        config: {
          compose: text(3600, says.replace('/kept/hook', '/kept/unapproved')),
          env_file: 'wrap.sh',
          environment: `X=1; touch ${mark}\n`,
          command_wrapper: `sh ./wrap.sh; touch ${mark}; \${{ command }}`,
        },
      });
      await assert.rejects(
        mal
          .execute('PullApp', { app })
          .then((r: any) => v.waitUpdate(r.id))
          .then((r) => assert.ok(r.success)),
        'a pull waits for the deploy',
      );
      assert.ok(Array.isArray(await mal.read('GetAppLog', { app })), 'the logs are read all the same');
      await mal.read('GetAppCompose', { app }).catch(() => {});
      const down = await as('DestroyApp');
      assert.ok(down.success, v.logsOf(down));
      assert.match(v.logsOf(down), /no stop or start hook ran/);
      assert.equal(kept(), 'hook', 'an unapproved hook ran in the container');
      assert.ok(!existsSync(mark), 'unapproved text ran on the host');
    } finally {
      quietly('compose', '-p', name, 'down', '-v', '-t', '0');
    }
  },
);

test(
  'an app whose last saver may no longer deploy there keeps its logs, and asks no repository from there',
  { timeout: 120_000 },
  async () => {
    const app = (
      await v.write('CreateApp', {
        name: `${P}-left`,
        config: { server_id: 'local', compose: compose(3600).replace('["sleep", "3600"]', '["sh", "-c", "echo still-here; sleep 3600"]') },
      })
    ).id;
    assert.ok((await v.run('DeployApp', { app })).success);
    await grant('eve', 'App', app, 'Manage');
    await eve.write('UpdateApp', { app, config: { up_args: ['--quiet-pull'] } });
    assert.match(JSON.stringify(await v.read('GetAppLog', { app })), /still-here/);
    assert.equal((await v.read<any[]>('SearchAppLog', { app, terms: ['still-here'] })).length, 1);
    let asked = 0;
    const inside = createServer((_q, s) => (asked++, (s.statusCode = 404), s.end()));
    await new Promise<void>((r) => inside.listen(0, '127.0.0.1', r));
    try {
      const at = `127.0.0.1:${(inside.address() as AddressInfo).port}`;
      await eve.write('UpdateApp', {
        app,
        config: { source: 'git', repo: 'in/side', git_provider: at, git_https: false, deploy_on: { poll: true, push: ['main'] } },
      });
      const r = await eve.execute<any>('CheckForCommits', { app }).then((u) => v.waitUpdate(u.id));
      assert.equal(r.success, false);
      assert.equal(asked, 0, 'the address was asked from the server');
    } finally {
      inside.close();
      await v.write('DeleteApp', { app });
    }
  },
);

test('values sealed before the name was made plain (by 1.1.2) stay behind Reveal: restored and moved too', async () => {
  const at = { path: '/shop', name: 'LEGACY' };
  await v.write('CreateSecret', { ...at, value: 'old-sealed-value' });
  const ts = Date.now();
  await new Promise((r) => setTimeout(r, 10));
  await v.write('SetSecrets', { changes: [{ ...at, remove: true }] });
  // what 1.1.2 left: the name plain, its first version still sealed
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare("UPDATE secrets SET is_secret = 0 WHERE path = '/shop' AND name = 'LEGACY'").run();
  db.close();
  await assert.rejects(mal.write('RevealSecret', { ...at, version: 1 }), no);
  await assert.rejects(mal.write('RestoreEnvironment', { env: '', ts }), no);
  await assert.rejects(mal.write('MoveSecret', { ...at, to_path: '/mine' }), no);
});

test('an approved deploy approves nothing its event sets off', { timeout: 180_000 }, async () => {
  const app = (await v.write('CreateApp', { name: `${P}-evt`, config: { server_id: 'local', compose: compose(3600) } })).id;
  const yaml = `kind: App\nname: ${P}-evt\nconfig:\n  server: local\n  compose: |\n${compose(4242).replace(/^/gm, '    ')}\n`;
  const blueprint = (await v.write('CreateBlueprint', { name: `${P}-bp`, config: { file_contents: yaml, script_steps: true } })).id;
  await v.write('CreateWorkflow', {
    name: `${P}-wf`,
    config: {
      steps: [{ kind: 'call', name: 'apply', call: 'ApplyBlueprint', params: { blueprint } }],
      events: [{ on: 'deployed', type: 'App', names: `${P}-evt`, enabled: true }],
    },
  });
  await v.write('SetApprovalPolicy', { target: { type: 'App', id: app }, required: 1, covers: ['deploy', 'destroy', 'config'] });
  const asked = (await v.execute('DeployApp', { app })) as any;
  const { run_id } = await boss.write('ApproveRequest', { id: asked.approval_request.id });
  const d = await v.waitUpdate(run_id);
  assert.ok(d.success, v.logsOf(d));
  let applied: any;
  for (let i = 0; i < 60 && !applied; i++) {
    await new Promise((r) => setTimeout(r, 500));
    applied = (await v.read<any[]>('ListActivity', { operation: 'ApplyBlueprint' })).find((x) => x.status === 'Complete');
  }
  assert.ok(applied, 'the workflow ran on the event');
  assert.match((await v.read('GetApp', { app })).config.compose, /3600/, 'the config is as it was');
  const waits = await v.read<any[]>('ListApprovalRequests', { target: { type: 'App', id: app }, status: 'pending' });
  assert.deepEqual(
    waits.map((w) => w.operation),
    ['UpdateApp'],
    'the change asks for its own approval',
  );
});

test('break-glass is the person’s own click: a workflow they start still asks', async () => {
  await v.write('CreateSecretEnvironment', { name: 'Guarded', protected: true });
  const file_contents = 'kind: Secret\nname: AZR_PLAIN\nenv: guarded\nis_secret: false\nvalue: from-the-blueprint\n';
  const blueprint = (
    await v.write('CreateBlueprint', { name: `${P}-bg`, config: { include_secrets: true, manage_resources: false, file_contents } })
  ).id;
  const workflow = (
    await v.write('CreateWorkflow', {
      name: `${P}-bgw`,
      config: { steps: [{ kind: 'call', name: 'apply', call: 'ApplyBlueprint', params: { blueprint } }] },
    })
  ).id;
  await v.write('StartBreakGlass', { reason: 'a test of the window', minutes: 5, password: 'test-admin-pw' });
  await v.run('RunWorkflow', { workflow });
  const value = async () =>
    (await v.read('ListStoredSecrets', { env: 'guarded' })).secrets.find((s: any) => s.name === 'AZR_PLAIN')?.values.guarded?.value;
  assert.equal(await value(), undefined, 'the workflow wrote it unasked');
  const own = await v.write('SetSecrets', { env: 'guarded', changes: [{ name: 'AZR_PLAIN', value: 'by hand', is_secret: false }] });
  assert.equal(own.status, 'applied', 'the admin’s own change goes through');
});

test('a password is set or guessed at by a session alone nowhere', async () => {
  const post = (path: string, cookie: string, b: object) =>
    fetch(`${v.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(b) });
  const codes: number[] = [];
  for (let i = 0; i < 8; i++)
    await mal.write('UpdateUserPassword', { current: `guess-${i}`, password: 'attacker-chosen-pw-1' }).catch((e) => codes.push(e.status));
  assert.equal(codes.at(-1), 429, `wrong tries are counted: ${codes}`);
  // an account with an authenticator and no password (signed in through a provider), its session an hour old
  const { secret } = (await (await post('/auth/totp/enroll', eve.cookie, { password: 'eve-password-1' })).json()) as { secret: string };
  const confirmed = await post('/auth/totp/confirm', eve.cookie, { code: hotp(base32Decode(secret), totpStep()) });
  const cookie = (confirmed.headers.get('set-cookie') ?? '').split(';')[0] || eve.cookie;
  const db = new DatabaseSync(
    join(
      v.dataDir,
      readdirSync(v.dataDir).find((f) => /\.(db|sqlite)$/.test(f))!,
    ),
  );
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare('UPDATE users SET password_hash = NULL WHERE id = ?').run(ids.eve!);
  db.prepare('UPDATE sessions SET created_at = created_at - 3600000, signed_in_at = signed_in_at - 3600000 WHERE user_id = ?').run(
    ids.eve!,
  );
  db.close();
  const password = 'a-first-password-1';
  assert.equal((await post('/auth/password', cookie, { password })).status, 403, 'the session alone');
  assert.equal((await post('/api/v1/UpdateUserPassword', cookie, { password })).status, 403, 'through the API');
  const code = hotp(base32Decode(secret), totpStep() + 1);
  assert.equal((await post('/auth/password', cookie, { password, code })).status, 200, 'with a code');
});

test('Inspect on a swarm hides secrets as its logs do', async (t) => {
  if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
  await v.write('CreateSecret', { name: 'AZR_DB', value: 'db-password-7712' });
  const service = `${P}-svc`;
  dind('service', 'create', '--detach', '--name', service, '-e', 'DB=db-password-7712', 'busybox:1.37', 'sleep', '3600');
  const swarm = (await v.write('CreateSwarm', { name: `${P}-sw`, config: { server_ids: ['local'] } })).id;
  const s = await v.read('InspectSwarmService', { swarm, service });
  assert.equal(s.Spec.Name, service);
  let tasks: any[] = [];
  for (let i = 0; i < 40 && !tasks.length; i++) {
    tasks = await v.read<any[]>('ListSwarmTasks', { swarm, service });
    if (!tasks.length) await new Promise((r) => setTimeout(r, 250));
  }
  const task = await v.read('InspectSwarmTask', { swarm, task: tasks[0].id });
  assert.ok(!JSON.stringify([s, task]).includes('db-password-7712'));
  // a config's text is hidden as text, and still reads as base64
  const config = `${P}-cfg`;
  execFileSync('docker', ['-H', DIND, 'config', 'create', config, '-'], {
    input: 'user=app\npassword=db-password-7712\n',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    const c = await v.read('InspectSwarmConfig', { swarm, config });
    assert.match(Buffer.from(c.Spec.Data, 'base64').toString(), /^user=app\npassword=(?!db-password).+\n$/);
  } finally {
    quietly('config', 'rm', config);
  }
});
