/**
 * Importing from Komodo end to end: a real Core (its agent on the sandboxed dind, tcp://127.0.0.1:23750) against the
 * stand-in Komodo (fake-komodo.ts). The preview writes nothing; the import makes the right things with every value a
 * sealed secret and `[[VAR]]` rewritten; again, it changes nothing; a running compose project is taken over in place
 * (its container untouched); the hand-over turns Komodo's auto update off; the key is never in a run, the audit log,
 * Core's output or the database; a metadata address, an unconfirmed self-signed certificate and a huge answer are
 * refused; a person who is not an admin is refused. Everything on the dind is named imk-<run>-… (P) and removed.
 */
import { fileURLToPath } from 'node:url';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startCore, type Vigil } from './helpers.ts';
import { DIND, RUN } from './dind.ts';
import { startFakeKomodo, type FakeKomodo } from './fake-komodo.ts';

const P = `imk-${RUN}-`;
const docker = (args: string[], input?: string) => {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    return '';
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let v: Vigil;
let k: FakeKomodo;
const project = `${P}shop`;
before(async () => {
  // a running compose project, as Komodo left it on the server (the agent's server is Core's local one)
  docker(
    ['compose', '-p', project, '-f', '-', 'up', '-d'],
    'services:\n  web:\n    image: busybox:1.37\n    command: sh -c "sleep 3600"\n',
  );
  v = await startCore({});
  k = await startFakeKomodo({ prefix: P, serverName: 'local' });
});
after(async () => {
  docker(['compose', '-p', project, 'down', '-t', '1']);
  await k?.close();
  await v?.stop();
});

function dbText(dir: string): string {
  const db = new DatabaseSync(join(dir, 'vigil.db'));
  try {
    db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  } catch {}
  db.close();
  return ['vigil.db', 'vigil.db-wal']
    .filter((f) => existsSync(join(dir, f)))
    .map((f) => readFileSync(join(dir, f)).toString('latin1'))
    .join('\n');
}
const connect = (extra: object = {}, kk = k) =>
  v.write<any>('ConnectImportSource', { source: 'komodo', address: kk.url, key: kk.key, secret: kk.secret, ...extra });
const counts = async () => ({
  apps: (await v.read<any[]>('ListApps')).length,
  workflows: (await v.read<any[]>('ListWorkflows')).length,
  builds: (await v.read<any[]>('ListBuilds')).length,
  channels: (await v.read<any[]>('ListNotificationChannels')).length,
  servers: (await v.read<any[]>('ListServers')).length,
  blueprints: (await v.read<any[]>('ListBlueprints')).length,
  secrets: (await v.read<any>('ListStoredSecrets', { recursive: true })).secrets.length,
  git: (await v.read<any[]>('ListGitAccounts')).length,
  registries: (await v.read<any[]>('ListRegistryAccounts')).length,
  tags: (await v.read<any[]>('ListTags')).length,
  imported: (await v.read<any[]>('ListImportedItems')).length,
});

test('a person who is not an admin may not import, nor see a session', async () => {
  await v.write('CreateLocalUser', { username: `${P}ada`, password: 'Ada-is-not-admin-9' });
  const ada = await v.as(`${P}ada`, 'Ada-is-not-admin-9');
  await assert.rejects(ada.write('ConnectImportSource', { source: 'komodo', address: k.url, key: k.key, secret: k.secret }), /403/);
  await assert.rejects(ada.read('ListImportedItems'), /403/);
  await assert.rejects(ada.execute('RunImport', { session: 'imp_x' }), /403/);
  assert.equal(k.requests.length, 0, 'nothing was asked of Komodo');
});

test('an address where cloud metadata answers is refused, and nothing is sent there', async () => {
  for (const address of ['http://169.254.169.254', 'http://[fd00:ec2::254]:80', 'http://metadata.google.internal']) {
    // plain http to another host is asked about first; said, the address itself is what is refused
    await assert.rejects(
      v.write('ConnectImportSource', { source: 'komodo', address, key: k.key, secret: k.secret }),
      /plain http/,
      address,
    );
    await assert.rejects(
      v.write('ConnectImportSource', { source: 'komodo', address, key: k.key, secret: k.secret, plain_http: true }),
      /link-local|metadata|not in DNS/,
      address,
    );
  }
  await assert.rejects(
    v.write('ConnectImportSource', { source: 'komodo', address: 'https://u:p@komodo.lan', key: k.key, secret: k.secret }),
    /username or password/,
  );
  await assert.rejects(connect({ key: '' }), /key and its secret/);
  await assert.rejects(connect({ secret: 'wrong' }), /refused the key/);
});

test('the preview: every kind found and what it becomes, nothing written in Vigil, no value in it', async () => {
  const before = await counts();
  const runs = (await v.read<any[]>('ListActivity', { limit: 500 })).length;
  const p = await connect();
  assert.equal(p.source, 'komodo');
  assert.equal(p.version, '2.3.4');
  assert.equal(p.admin, true);
  assert.ok(p.session.startsWith('imp_'));
  const kinds = new Set(p.rows.map((r: any) => r.kind));
  for (const kind of [
    'Server',
    'Stack',
    'Deployment',
    'Build',
    'Builder',
    'Repo',
    'Procedure',
    'Action',
    'ResourceSync',
    'Alerter',
    'Variable',
    'Git account',
    'Registry account',
    'Tag',
    'User',
  ])
    assert.ok(kinds.has(kind), kind);
  // the Komodo server called local is Vigil's local server
  const server = p.rows.find((r: any) => r.kind === 'Server');
  assert.deepEqual([server.choice, server.target_name], ['merge', 'local']);
  assert.deepEqual(await counts(), before, 'nothing in Vigil changed');
  assert.equal((await v.read<any[]>('ListActivity', { limit: 500 })).length, runs, 'no run recorded');
  const text = JSON.stringify(p);
  for (const s of [
    k.secret,
    k.key,
    'FAKE-s3cret-db-pass',
    'tok_live_FAKE',
    'ghp_FAKEgit',
    'FAKEslackSecret',
    'hunter2-FAKE',
    'npm_FAKEbuild',
    'FAKEpushover',
  ])
    assert.ok(!text.includes(s), `no ${s} in the preview`);
  // the session is the person's: the preview again, and gone once ended
  assert.equal((await v.read('GetImportPreview', { session: p.session })).rows.length, p.rows.length);
  await v.write('EndImport', { session: p.session });
  await assert.rejects(v.read('GetImportPreview', { session: p.session }), /404/);
});

let session = '';
test('the import: the right things made, every value a sealed secret, [[VAR]] rewritten, the running project taken over in place', async () => {
  const before = docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`]).trim();
  assert.ok(before, 'the project runs');
  // the monitor knows it (the import reads it again itself, too)
  const p = await connect();
  session = p.session;
  const choices = { [p.rows.find((r: any) => r.kind === 'ResourceSync').id]: { choice: 'import' } };
  const run = await v.run('RunImport', { session, choices });
  const logs = v.logsOf(run);
  assert.equal(run.success, true, logs);
  // the app of the UI stack: compose written in Vigil, its [[VAR]] a secret's reference, no value in its config
  const shop = await v.read<any>('GetApp', { app: project });
  assert.equal(shop.config.source, 'vigil');
  assert.match(shop.config.compose, /\$\{\{ secrets\.DB_PASSWORD \}\}/);
  assert.equal(
    shop.config.environment,
    'API_TOKEN=${{ secrets.API_TOKEN }}\nTZ=${{ secrets.TZ }}\nDATABASE_URL=postgres://shop:${{ secrets.DB_PASSWORD }}@db:5432/shop\nEMPTY=',
  );
  assert.equal(shop.config.secret_path, `/apps/${project}`);
  assert.equal(shop.config.auto_update, false);
  assert.equal(shop.config.project_name, project);
  // taken over in place: Vigil says it runs, the container is the one that ran before
  assert.match(logs, /taken over in place/);
  assert.deepEqual(
    shop.info.deployed_services.map((x: any) => x.service_name),
    ['web'],
  );
  assert.equal(
    docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`]).trim(),
    before,
    'the container was not touched',
  );
  // the git stack and the image deployment
  const blog = await v.read<any>('GetApp', { app: 'blog' });
  assert.deepEqual([blog.config.source, blog.config.repo, blog.config.git_account], ['git', 'acme/blog', 'acme-bot']);
  const redis = await v.read<any>('GetApp', { app: 'redis-cache' });
  // no container redis-cache runs on the server: nothing is remembered to take over (a container is
  // remembered by its id, once it was seen to be a lone one)
  assert.deepEqual([redis.config.source, redis.config.service.image, redis.info.adopted_container], ['image', 'redis:7.4', undefined]);
  const api = await v.read<any>('GetApp', { app: 'api' });
  const build = await v.read<any>('GetBuild', { build: 'api' });
  assert.equal(api.config.service.build_id, build.id);
  assert.equal(build.config.secret_args, "NPM_TOKEN=${{ secrets['/builds/api/NPM_TOKEN'] }}");
  // workflows: a procedure of calls (its schedule off), an action's script off, a repo's checkout
  const nightly = await v.read<any>('GetWorkflow', { workflow: 'nightly' });
  assert.equal(nightly.config.schedules_enabled, false);
  assert.equal(nightly.config.steps[0].call, 'RunBuild');
  const cleanup = await v.read<any>('GetWorkflow', { workflow: 'cleanup' });
  assert.equal(cleanup.config.steps[0].kind, 'script');
  assert.equal(cleanup.config.steps[0].enabled, false);
  assert.match(cleanup.config.steps[0].source, /^\/\/ Imported from Komodo/);
  const scripts = await v.read<any>('GetWorkflow', { workflow: 'scripts' });
  assert.deepEqual([scripts.config.steps[0].kind, scripts.config.steps[0].server], ['checkout', 'local']);
  const gitops = await v.read<any>('GetBlueprint', { blueprint: 'gitops' });
  assert.deepEqual([gitops.config.managed, gitops.config.delete], [false, false]);
  const slack = await v.read<any>('GetNotificationChannel', { channel: 'ops-slack' });
  assert.equal(slack.config.endpoint.params.url, "${{ secrets['/notifications/ops-slack/URL'] }}");
  // the secrets, by name, in base
  const names = (await v.read<any>('ListStoredSecrets', { recursive: true })).secrets.map((x: any) =>
    `${x.path}/${x.name}`.replace('//', '/'),
  );
  for (const n of [
    '/DB_PASSWORD',
    '/API_URL',
    '/SMTP_PASSWORD',
    `/apps/${project}/API_TOKEN`,
    '/apps/redis-cache/REDIS_PASSWORD',
    '/builds/api/NPM_TOKEN',
    '/notifications/ops-slack/URL',
    '/notifications/phone/TOKEN',
    '/workflows/scripts/BACKUP_KEY',
  ])
    assert.ok(names.includes(n), `${n} in ${names.join(', ')}`);
  // accounts, the build machine, the tag
  assert.ok((await v.read<any[]>('ListGitAccounts')).some((a) => a.username === 'acme-bot' && a.domain === 'github.com'));
  assert.ok((await v.read<any[]>('ListBuildMachines')).some((m) => m.name === 'aws-builder' || m.machine?.name === 'aws-builder'));
  assert.ok((await v.read<any[]>('ListTags')).some((t) => t.name === 'prod'));
  // one run, and its audit event
  const ev =
    (await v.read<any>('ListAuditEvents', { action: 'import.completed' })).events ??
    (await v.read<any>('ListAuditEvents', { action: 'import.completed' }));
  const list = Array.isArray(ev) ? ev : ev.events;
  assert.ok(list.some((e: any) => e.action === 'import.completed' && e.run_id === run.id));
});

test('importing again changes nothing: every row was imported before', async () => {
  const before = await counts();
  const p = await connect();
  session = p.session;
  const done = p.rows.filter((r: any) => r.done);
  assert.ok(done.length >= 20, `${done.length} rows imported before`);
  const run = await v.run('RunImport', { session });
  assert.equal(run.success, true, v.logsOf(run));
  assert.match(v.logsOf(run), /0 imported/);
  assert.deepEqual(await counts(), before);
});

test('the hand-over: Komodo is told to stop updating, polling and running what came over', async () => {
  const run = await v.run('HandOverImport', { session });
  assert.equal(run.success, true, v.logsOf(run));
  const stack = k.writes.find((w) => w.type === 'UpdateStack' && w.params.id === k.data.stacks[0]!._id.$oid);
  assert.deepEqual(stack?.params.config, { auto_update: false, poll_for_updates: false, webhook_enabled: false });
  assert.equal(k.data.stacks[0]!.config.auto_update, false, 'the fake took it');
  assert.ok(k.writes.some((w) => w.type === 'UpdateProcedure' && w.params.config.schedule_enabled === false));
  assert.ok(k.writes.some((w) => w.type === 'UpdateDeployment'));
  // never a delete or a destroy
  assert.ok(k.writes.every((w) => w.type.startsWith('Update')));
  const items = await v.read<any[]>('ListImportedItems');
  assert.ok(items.some((i) => i.kind === 'Stack' && i.handed_over_at));
});

test("the key is nowhere: not in a run, the audit log, Core's output or the database; values sealed at rest", async () => {
  const runs = await v.read<any[]>('ListActivity', { limit: 500 });
  const full = await Promise.all(
    runs.filter((r) => /Import|Secret|Git|Registry/.test(r.operation)).map((r) => v.read('GetUpdate', { id: r.id }).catch(() => r)),
  );
  const audits = await v.read<any>('ListAuditEvents', { limit: 1000 });
  const everything = [JSON.stringify(runs), JSON.stringify(full), JSON.stringify(audits), v.output(), dbText(v.dataDir)].join('\n');
  for (const s of [k.key, k.secret]) assert.ok(!everything.includes(s), `the key's ${s.slice(0, 6)}… is nowhere`);
  const db = dbText(v.dataDir);
  for (const s of [
    'FAKE-s3cret-db-pass',
    'tok_live_FAKE51',
    'ghp_FAKEgit',
    'ghp_FAKEregistry',
    'FAKEslackSecretXYZ',
    'hunter2-FAKE-redis',
    'npm_FAKEbuildSecret',
    'FAKEpushoverToken',
    'komodo-webhook-secret',
  ])
    assert.ok(!db.includes(s), `${s} is not in the database as typed`);
});

test('a self-signed Komodo: refused with its fingerprint until the person confirms exactly that one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-imk-cert-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(dir, 'k.pem'),
      '-out',
      join(dir, 'c.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=komodo.lan',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  const cert = readFileSync(join(dir, 'c.pem'), 'utf8');
  const tk = await startFakeKomodo({ prefix: `${P}tls-`, tls: { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert } });
  try {
    const r = await v.fetch('/api/v1/ConnectImportSource', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'komodo', address: tk.url, key: tk.key, secret: tk.secret }),
    });
    assert.equal(r.status, 409);
    const body = (await r.json()) as any;
    assert.equal(body.code, 'err.import.certificate');
    assert.equal(body.params.fingerprint, new X509Certificate(cert).fingerprint256);
    assert.equal(tk.requests.length, 0, 'the key went nowhere');
    const p = await connect({ fingerprint: body.params.fingerprint }, tk);
    assert.ok(p.rows.length > 10);
    await v.write('EndImport', { session: p.session });
  } finally {
    await tk.close();
  }
});

test('a huge answer is bounded: refused, and Core carries on', async () => {
  const hk = await startFakeKomodo({ prefix: `${P}huge-`, mode: 'huge' });
  try {
    await assert.rejects(connect({}, hk), /more than 16 MB/);
    assert.ok((await v.read<any[]>('ListServers')).length >= 1, 'Core answers');
  } finally {
    await hk.close();
  }
});

test("a key that is not an admin's: masked secret variables are not imported, said in the preview", async () => {
  const nk = await startFakeKomodo({ prefix: `${P}na-`, admin: false });
  try {
    const p = await connect({}, nk);
    assert.equal(p.admin, false);
    assert.ok(p.notes.some((n: any) => n.code === 'notAdmin'));
    const db = p.rows.find((r: any) => r.id === 'Variable:DB_PASSWORD');
    assert.equal(db.choice, 'skip');
    await v.write('EndImport', { session: p.session });
    await sleep(10);
  } finally {
    await nk.close();
  }
});

test('the CLI: vigil import komodo shows the preview (names only), imports with --yes, hands over; the secret is never an argument', async () => {
  const ck = await startFakeKomodo({ prefix: `${P}cli-`, serverName: `${P}cli-edge` });
  const apiKey = await v.write<{ key: string; secret: string }>('CreateApiKey', { name: 'import cli' });
  const tmp = mkdtempSync(join(tmpdir(), 'vigil-imk-cli-'));
  const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
  const cli = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string; err: string }>((res) => {
      const p = spawn(process.execPath, [join(ROOT, 'packages/cli/src/main.ts'), ...args], {
        cwd: tmp,
        env: {
          ...process.env,
          VIGIL_URL: v.url,
          VIGIL_API_KEY: apiKey.key,
          VIGIL_API_SECRET: apiKey.secret,
          XDG_CONFIG_HOME: tmp,
          NO_COLOR: '1',
          ...env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      p.stdout!.on('data', (d) => (out += d));
      p.stderr!.on('data', (d) => (err += d));
      p.on('exit', (code) => res({ code: code ?? 1, out, err }));
    });
  try {
    const dry = await cli(['import', 'komodo', '--from', ck.url, '--source-key', ck.key, '--dry-run'], { VIGIL_IMPORT_SECRET: ck.secret });
    assert.equal(dry.code, 0, dry.err);
    assert.match(dry.err, /komodo 2\.3\.4 at http:\/\/127\.0\.0\.1:\d+: 24 found/);
    assert.match(dry.err, /import {2}Stack imk-.*-cli-shop → App/);
    assert.ok(!`${dry.out}${dry.err}`.includes('FAKE-s3cret-db-pass'), 'no value in the preview');
    assert.equal(ck.writes.length, 0);
    const run = await cli(
      [
        'import',
        'komodo',
        '--from',
        ck.url,
        '--source-key',
        ck.key,
        '--yes',
        '--hand-over',
        '--skip',
        `Alerter:${ck.data.alerters[1]!._id.$oid}`,
      ],
      { VIGIL_IMPORT_SECRET: ck.secret },
    );
    assert.equal(run.code, 0, `${run.out}\n${run.err}`);
    assert.match(run.out + run.err, /imported/);
    assert.ok(ck.writes.some((w) => w.type === 'UpdateStack'));
    assert.ok(!(await v.read<any[]>('ListNotificationChannels')).some((c) => c.name === 'phone-komodo-komodo'), 'a skipped row stays out');
    assert.ok(!`${run.out}${run.err}`.includes(ck.secret));
  } finally {
    await ck.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
