/**
 * Importing from Portainer (2.45 and 2.39) end to end: a real Core (its agent on the sandboxed dind,
 * tcp://127.0.0.1:23750) against the stand-in Portainer (fake-portainer.ts). A wrong key stops at the first keyed
 * request (Portainer bans on repeated failures); the preview writes nothing and carries no value; the import makes a
 * stack written in Portainer an app of compose written in Vigil (its running project taken over in place), a git stack
 * an app of its repository, a standalone container an image app, the environments servers, and every value a sealed
 * secret, with an account's password given in the preview sealed and the one not given left out; again, nothing
 * changes; the hand-over sends the git stack's AutoUpdate null with its Env back (2.45: by its source, whose polling
 * stops; 2.39: its username and an empty password); the key and the passwords are nowhere; a self-signed certificate
 * and a huge answer are refused. Everything on the dind is named imp-<run>-… (P) and removed.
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
import { startFakePortainer, type FakePortainer } from './fake-portainer.ts';

const P = `imp-${RUN}-`;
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

let v: Vigil;
let k: FakePortainer;
const project = `${P}shop`;
const GIT_TOKEN = 'ghp_FAKEportainerGitToken42';
const REG_TOKEN = 'FAKE-ghcr-registry-pass-77';
before(async () => {
  // the stack Portainer runs, as it left it on the host (project = stack name)
  docker(
    ['compose', '-p', project, '-f', '-', 'up', '-d'],
    'services:\n  web:\n    image: busybox:1.37\n    command: sh -c "sleep 3600"\n',
  );
  // the standalone container Portainer runs (its image is the one the suite has)
  docker(['run', '-d', '--name', `${P}redis`, 'busybox:1.37', 'sleep', '3600']);
  v = await startCore({});
  k = await startFakePortainer({ prefix: P });
});
after(async () => {
  docker(['compose', '-p', project, 'down', '-t', '1']);
  docker(['rm', '-f', `${P}redis`]);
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
  v.write<any>('ConnectImportSource', { source: 'portainer', address: kk.url, key: kk.key, ...extra });
const counts = async () => ({
  apps: (await v.read<any[]>('ListApps')).length,
  servers: (await v.read<any[]>('ListServers')).length,
  secrets: (await v.read<any>('ListStoredSecrets', { recursive: true })).secrets.length,
  git: (await v.read<any[]>('ListGitAccounts')).length,
  registries: (await v.read<any[]>('ListRegistryAccounts')).length,
  imported: (await v.read<any[]>('ListImportedItems')).length,
});

test('a wrong key stops at the first request that carries it; a metadata address and a person who is not an admin are refused', async () => {
  const before = k.requests.length;
  await assert.rejects(connect({ key: 'ptr_wrong' }), /refused the key/);
  const sent = k.requests.slice(before);
  assert.deepEqual(
    sent.map((r) => [r.path, r.keyed]),
    [
      ['/api/status', false],
      ['/api/users/me', true],
    ],
    'one keyed request, no retry',
  );
  await assert.rejects(connect({ key: '' }), /API key/);
  await assert.rejects(
    v.write('ConnectImportSource', { source: 'portainer', address: 'http://169.254.169.254', key: k.key, plain_http: true }),
    /link-local|metadata/,
  );
  // plain http to another host is asked first, and nothing is sent before
  await assert.rejects(v.write('ConnectImportSource', { source: 'portainer', address: 'http://10.255.255.1:9000', key: k.key }), /409/);
  await v.write('CreateLocalUser', { username: `${P}ada`, password: 'Ada-is-not-admin-9' });
  const ada = await v.as(`${P}ada`, 'Ada-is-not-admin-9');
  await assert.rejects(ada.write('ConnectImportSource', { source: 'portainer', address: k.url, key: k.key }), /403/);
});

test('the preview: stacks, containers, environments, registries and people; nothing written, no value in it', async () => {
  const before = await counts();
  const p = await connect();
  assert.deepEqual([p.source, p.version, p.admin, p.hand_over], ['portainer', '2.45.4', true, 'api']);
  const row = (id: string) => p.rows.find((r: any) => r.id === id);
  assert.deepEqual([row('Server:1').choice, row('Server:1').target_name], ['merge', 'local']);
  assert.deepEqual([row('Server:2').choice, row('Server:2').target_name], ['import', 'edge-box']);
  assert.deepEqual([row('Server:3').choice, row('Server:3').warnings[0].code], ['skip', 'endpointUnsupported']);
  assert.deepEqual([row('App:1').kind, row('App:1').detail.code], ['Stack', 'composeApp']);
  assert.deepEqual([row('App:2').detail.code, row('App:2').hand_over, row('App:2').server_row], ['gitApp', true, 'Server:2']);
  assert.ok(row('App:2').warnings.some((w: any) => w.code === 'extraFilesLeft'));
  // its GitOps polling (every 5m) becomes Check for new commits at the hand-over, said as such
  assert.deepEqual(
    row('App:2').warnings.find((w: any) => w.code === 'pollAtHandOver'),
    { code: 'pollAtHandOver', params: { minutes: 5 } },
  );
  assert.ok(!row('App:2').warnings.some((w: any) => w.code === 'autoUpdateOff'));
  assert.ok(row('App:3').warnings.some((w: any) => w.code === 'swarmNotImported'));
  assert.deepEqual([row('App:1/c0ffee01').kind, row('App:1/c0ffee01').detail.params.image], ['Container', 'redis:7.4']);
  assert.ok(!p.rows.some((r: any) => /c0ffee0[23]/.test(r.id)), 'a compose container and Portainer itself are not apps');
  const git = row('GitAccount:github.com|acme-bot');
  assert.deepEqual([git.ask_token, git.warnings[0].code], [true, 'tokenAsked']);
  assert.ok(row('RegistryAccount:r:ghcr.io|acme-bot') && row('RegistryAccount:r:docker.io|acmehub'));
  assert.ok(!p.rows.some((r: any) => r.id.split('|', 1)[0] === 'RegistryAccount:r:quay.io'), 'a registry with no sign-in is no account');
  assert.ok(row('People:all').warnings.some((w: any) => w.code === 'teamsNotImported' && w.params.n === 1));
  // a stack whose text names a secret of Vigil's can only be left out
  assert.deepEqual([row('App:4').choices, row('App:4').warnings[0].code], [['skip'], 'foreignReference']);
  assert.deepEqual(await counts(), before, 'nothing in Vigil changed');
  assert.equal(k.writes.length, 0);
  const text = JSON.stringify(p);
  for (const s of [k.key, 'FAKE-pt-db-pass', 'FAKE-pt-api-token', 'FAKE-pt-redis-pw'])
    assert.ok(!text.includes(s), `no ${s.slice(0, 10)}… in the preview`);
  await v.write('EndImport', { session: p.session });
});

let session = '';
test('the import: the right apps, servers and accounts; every value a sealed secret; the running project taken over in place', async () => {
  const before = docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`]).trim();
  assert.ok(before, 'the project runs');
  const p = await connect();
  session = p.session;
  // asking for the sneaky stack anyway: a choice the row does not offer is its default (skip)
  const run = await v.run('RunImport', {
    session,
    choices: { 'App:4': { choice: 'import' } },
    tokens: { 'GitAccount:github.com|acme-bot': GIT_TOKEN, 'RegistryAccount:r:ghcr.io|acme-bot': REG_TOKEN },
  });
  const logs = v.logsOf(run);
  assert.equal(run.success, true, logs);
  const shop = await v.read<any>('GetApp', { app: project });
  assert.equal(shop.config.source, 'vigil');
  assert.match(shop.config.compose, /DB_PASSWORD: \$\{DB_PASSWORD\}/);
  assert.equal(shop.config.environment, 'DB_PASSWORD=${{ secrets.DB_PASSWORD }}\nTZ=${{ secrets.TZ }}');
  assert.equal(shop.config.project_name, project);
  assert.deepEqual(
    shop.info.deployed_services.map((x: any) => x.service_name),
    ['web'],
  );
  assert.equal(
    docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`]).trim(),
    before,
    'the container was not touched',
  );
  const blog = await v.read<any>('GetApp', { app: 'blog' });
  assert.deepEqual(
    [
      blog.config.source,
      blog.config.git_provider,
      blog.config.repo,
      blog.config.branch,
      blog.config.directory,
      blog.config.files,
      blog.config.git_account,
    ],
    ['git', 'github.com', 'acme/blog', 'main', 'deploy', ['compose.yaml', 'compose.prod.yaml'], 'acme-bot'],
  );
  const edge = (await v.read<any[]>('ListServers')).find((s) => s.name === 'edge-box');
  assert.ok(edge, 'the agent environment is a server, made ahead of its agent');
  assert.equal(blog.config.server_id, edge.id);
  // nothing comes over turned on: the tool's polling interval is kept for the hand-over, which turns it on
  assert.deepEqual([blog.config.deploy_on.poll, blog.config.deploy_on.poll_interval_s], [false, 300]);
  const redis = await v.read<any>('GetApp', { app: `${P}redis` });
  // taken over by its id, as seen on the server
  const redisId = docker(['inspect', '-f', '{{.Id}}', `${P}redis`]).trim();
  assert.deepEqual(
    [
      redis.config.source,
      redis.config.service.image,
      redis.config.service.ports,
      redis.config.service.volumes,
      redis.config.service.restart,
      redis.info.adopted_container,
    ],
    ['image', 'redis:7.4', '6379:6379', 'redis-data:/data', 'always', redisId],
  );
  // what Portainer calls a container of its own is the shop project's on the server: not taken
  const fake = await v.read<any>('GetApp', { app: `${P}shop-web-1` });
  assert.equal(fake.info.adopted_container, undefined);
  assert.match(logs, /the container imp-.*-shop-web-1 is not taken over/);
  assert.ok(!(await v.read<any[]>('ListApps')).some((a) => a.name === 'sneaky'), 'the sneaky stack stayed out');
  assert.equal(redis.config.environment, 'REDIS_PASSWORD=${{ secrets.REDIS_PASSWORD }}', "the image's own env stays out");
  assert.equal(redis.config.service.labels, 'team=cache');
  const names = (await v.read<any>('ListStoredSecrets', { recursive: true })).secrets.map((x: any) =>
    `${x.path}/${x.name}`.replace('//', '/'),
  );
  for (const n of [`/apps/${project}/DB_PASSWORD`, '/apps/blog/API_TOKEN', `/apps/${P}redis/REDIS_PASSWORD`])
    assert.ok(names.includes(n), `${n} in ${names.join(', ')}`);
  assert.ok((await v.read<any[]>('ListGitAccounts')).some((a) => a.username === 'acme-bot' && a.domain === 'github.com'));
  assert.ok((await v.read<any[]>('ListRegistryAccounts')).some((a) => a.username === 'acme-bot' && a.domain === 'ghcr.io'));
  assert.ok(!(await v.read<any[]>('ListRegistryAccounts')).some((a) => a.username === 'acmehub'), 'no password given: left out');
  assert.match(logs, /acmehub on docker\.io: left out, no password or token given/);
});

test('importing again changes nothing', async () => {
  const before = await counts();
  const p = await connect();
  session = p.session;
  const run = await v.run('RunImport', { session });
  assert.equal(run.success, true, v.logsOf(run));
  assert.match(v.logsOf(run), /0 imported/);
  assert.deepEqual(await counts(), before);
});

test("the hand-over (2.45): the git stack's AutoUpdate null with its Env sent back, by its source, whose polling stops", async () => {
  const env = JSON.parse(JSON.stringify(k.data.stacks[1].Env));
  const run = await v.run('HandOverImport', { session });
  assert.equal(run.success, true, v.logsOf(run));
  const git = k.writes.find((w) => w.method === 'POST');
  assert.equal(git?.path, '/api/stacks/2/git?endpointId=2');
  assert.deepEqual(git?.body, {
    AutoUpdate: null,
    Env: env,
    Prune: true,
    ConfigFilePath: 'deploy/compose.yaml',
    RepositoryReferenceName: 'refs/heads/main',
    AdditionalFiles: ['deploy/compose.prod.yaml', 'other/extra.yaml'],
    SourceID: 7,
  });
  assert.deepEqual(
    k.writes.find((w) => w.method === 'PUT'),
    { method: 'PUT', path: '/api/gitops/sources/7', body: { interval: '' } },
  );
  assert.equal(k.writes.length, 2, 'nothing else: no stack written in Portainer, no container');
  assert.equal(k.data.stacks[1].AutoUpdate, null);
  assert.deepEqual(k.data.stacks[1].Env, env, 'its environment is as it was');
  assert.ok(k.data.stacks[1].GitConfig.Authentication, 'its credentials stay');
  assert.match(v.logsOf(run), /no longer polls/);
  // the polling it stopped there goes on in Vigil: Check for new commits, at the tool's interval
  const blog = await v.read<any>('GetApp', { app: 'blog' });
  assert.deepEqual([blog.config.deploy_on.poll, blog.config.deploy_on.poll_interval_s], [true, 300]);
  assert.match(v.logsOf(run), /blog: Check for new commits is on in Vigil \(every 5 minutes\)/);
});

test("the key and the passwords are nowhere: not in a run, the audit log, Core's output or the database", async () => {
  const runs = await v.read<any[]>('ListActivity', { limit: 500 });
  const full = await Promise.all(
    runs.filter((r) => /Import|Secret|Git|Registry/.test(r.operation)).map((r) => v.read('GetUpdate', { id: r.id }).catch(() => r)),
  );
  const audits = await v.read<any>('ListAuditEvents', { limit: 1000 });
  const everything = [JSON.stringify(runs), JSON.stringify(full), JSON.stringify(audits), v.output()].join('\n');
  const db = dbText(v.dataDir);
  for (const s of [k.key, GIT_TOKEN, REG_TOKEN]) {
    assert.ok(!everything.includes(s), `${s.slice(0, 8)}… is in no run, audit event or log`);
    assert.ok(!db.includes(s), `${s.slice(0, 8)}… is not in the database as typed`);
  }
  for (const s of ['FAKE-pt-db-pass', 'FAKE-pt-api-token', 'FAKE-pt-redis-pw'])
    assert.ok(!db.includes(s), `${s} is not in the database as typed`);
});

test('Portainer 2.39: no sources; the hand-over sends the username again and an empty password, so its credentials stay', async () => {
  const old = await startFakePortainer({ prefix: `${P}239-`, version: '2.39.9', serverName: `${P}239-local` });
  try {
    const p = await connect({}, old);
    assert.equal(p.version, '2.39.9');
    const blog = p.rows.find((r: any) => r.id === 'App:2');
    const run = await v.run('RunImport', {
      session: p.session,
      choices: Object.fromEntries(
        p.rows.filter((r: any) => r.id !== 'App:2' && r.id !== 'Server:2').map((r: any) => [r.id, { choice: 'skip' }]),
      ),
    });
    assert.equal(run.success, true, v.logsOf(run));
    assert.ok(blog);
    const h = await v.run('HandOverImport', { session: p.session });
    assert.equal(h.success, true, v.logsOf(h));
    const git = old.writes.find((w) => w.method === 'POST');
    assert.equal(git?.body.SourceID, undefined);
    assert.deepEqual(
      [git?.body.RepositoryAuthentication, git?.body.RepositoryUsername, git?.body.RepositoryPassword, git?.body.AutoUpdate],
      [true, 'acme-bot', '', null],
    );
    assert.ok(!old.writes.some((w) => w.method === 'PUT'), 'no source to stop');
    assert.ok(old.data.stacks[1].GitConfig.Authentication, 'its credentials stay');
    await v.write('EndImport', { session: p.session });
  } finally {
    await old.close();
  }
});

test('a self-signed Portainer (its 9443): refused with its fingerprint until the person confirms exactly that one; a huge answer is bounded', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-imp-cert-'));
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
      '/CN=portainer.lan',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  const cert = readFileSync(join(dir, 'c.pem'), 'utf8');
  const tk = await startFakePortainer({ prefix: `${P}tls-`, tls: { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert } });
  const hk = await startFakePortainer({ prefix: `${P}huge-`, mode: 'huge' });
  try {
    const r = await v.fetch('/api/v1/ConnectImportSource', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'portainer', address: tk.url, key: tk.key }),
    });
    assert.equal(r.status, 409);
    const body = (await r.json()) as any;
    assert.equal(body.params.fingerprint, new X509Certificate(cert).fingerprint256);
    assert.equal(tk.requests.length, 0, 'the key went nowhere');
    const p = await connect({ fingerprint: body.params.fingerprint }, tk);
    assert.ok(p.rows.length > 5);
    await v.write('EndImport', { session: p.session });
    await assert.rejects(connect({}, hk), /more than 16 MB/);
  } finally {
    await tk.close();
    await hk.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI: vigil import portainer shows the preview and imports with --yes; the key from the environment', async () => {
  const ck = await startFakePortainer({ prefix: `${P}cli-`, serverName: `${P}cli-local` });
  const apiKey = await v.write<{ key: string; secret: string }>('CreateApiKey', { name: 'import cli' });
  const tmp = mkdtempSync(join(tmpdir(), 'vigil-imp-cli-'));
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
    const dry = await cli(['import', 'portainer', '--from', ck.url, '--dry-run'], { VIGIL_IMPORT_KEY: ck.key });
    assert.equal(dry.code, 0, dry.err);
    assert.match(dry.err, /portainer 2\.45\.4 at http:\/\/127\.0\.0\.1:\d+: \d+ found/);
    assert.match(dry.err, /Container imp-.*-cli-redis → App/);
    assert.ok(!`${dry.out}${dry.err}`.includes('FAKE-pt-db-pass'));
    const run = await cli(['import', 'portainer', '--from', ck.url, '--yes', '--only', 'App:1/c0ffee01'], { VIGIL_IMPORT_KEY: ck.key });
    assert.equal(run.code, 0, `${run.out}\n${run.err}`);
    assert.ok((await v.read<any[]>('ListApps')).some((a) => a.name === `${P}cli-redis`));
    assert.ok(!`${run.out}${run.err}`.includes(ck.key));
  } finally {
    await ck.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
