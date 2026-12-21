/**
 * Importing from Arcane (3.1 and 2.17) end to end: a real Core (its agent on the sandboxed dind,
 * tcp://127.0.0.1:23750) against the stand-in Arcane (fake-arcane.ts). The routes of each generation (3.x /api/agents
 * with PATCH, 2.17 /api/environments with PUT); the preview writes nothing and carries no value; the import makes
 * projects apps (a git-synced one of its repository), the agents servers, the global variables secrets in
 * /shared/arcane (a secret one, which Arcane returns blank, left out and said), every value sealed; the running
 * project is taken over in place; again, nothing changes; the hand-over turns the sync's auto sync and the project's
 * webhooks off and nothing else; the key is nowhere. Everything on the dind is named ima-<run>-… (P) and removed.
 */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startCore, type Vigil } from './helpers.ts';
import { DIND, RUN } from './dind.ts';
import { startFakeArcane, type FakeArcane } from './fake-arcane.ts';

const P = `ima-${RUN}-`;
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
let k: FakeArcane;
const project = `${P}shop`;
const GIT_TOKEN = 'FAKE-arcane-gitea-token-1234';
before(async () => {
  docker(
    ['compose', '-p', project, '-f', '-', 'up', '-d'],
    'services:\n  web:\n    image: busybox:1.37\n    command: sh -c "sleep 3600"\n',
  );
  v = await startCore({});
  k = await startFakeArcane({ prefix: P });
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
  v.write<any>('ConnectImportSource', { source: 'arcane', address: kk.url, key: kk.key, ...extra });
const counts = async () => ({
  apps: (await v.read<any[]>('ListApps')).length,
  servers: (await v.read<any[]>('ListServers')).length,
  secrets: (await v.read<any>('ListStoredSecrets', { recursive: true })).secrets.length,
  git: (await v.read<any[]>('ListGitAccounts')).length,
  imported: (await v.read<any[]>('ListImportedItems')).length,
});

test('a wrong key is refused at the first request that carries it', async () => {
  const before = k.requests.length;
  await assert.rejects(connect({ key: 'arc_wrong' }), /refused the key/);
  assert.equal(k.requests.slice(before).filter((r) => r.keyed).length, 1, 'one keyed request, no retry');
});

test("the preview (3.1): projects, the sync's repository, agents, global variables; nothing written, no value in it", async () => {
  const before = await counts();
  const p = await connect();
  assert.deepEqual([p.source, p.version, p.admin], ['arcane', '3.1.1', true]);
  const row = (id: string) => p.rows.find((r: any) => r.id === id);
  assert.deepEqual([row('Server:0').kind, row('Server:0').choice, row('Server:0').target_name], ['Agent', 'merge', 'local']);
  assert.equal(row('Server:e2').choice, 'import');
  assert.deepEqual([row('App:0/p1').detail.code, row('App:0/p1').hand_over ?? false], ['composeApp', false]);
  assert.deepEqual(
    [row('App:0/p2').detail.code, row('App:0/p2').detail.params.repo, row('App:0/p2').hand_over],
    ['gitApp', 'team/wiki', true],
  );
  assert.deepEqual([row('App:e2/p3').hand_over, row('App:e2/p3').warnings.some((w: any) => w.code === 'extraFilesLeft')], [true, true]);
  // its auto sync (every 60 minutes) becomes Check for new commits at the hand-over, said as such
  assert.deepEqual(
    row('App:0/p2').warnings.find((w: any) => w.code === 'pollAtHandOver'),
    { code: 'pollAtHandOver', params: { minutes: 60 } },
  );
  const shared = row('SharedEnv:global');
  assert.deepEqual([shared.target_name, shared.detail.params.n], ['/shared/arcane', 2]);
  assert.ok(shared.warnings.some((w: any) => w.code === 'valueMasked' && w.params.name === 'SMTP_PASSWORD'));
  assert.ok(row('GitAccount:git.acme.lan|deploy').ask_token);
  assert.ok(row('RegistryAccount:r:ghcr.io|acme-bot').ask_token);
  assert.equal(row('People:all').detail.params.n, 3);
  // a project whose compose names a secret of Vigil's can only be left out
  assert.deepEqual([row('App:0/p9').choices, row('App:0/p9').warnings[0].code], [['skip'], 'foreignReference']);
  assert.ok(
    k.requests.some((r) => r.path.startsWith('/api/agents/0/projects')),
    'the 3.x routes',
  );
  assert.deepEqual(await counts(), before);
  const text = JSON.stringify(p);
  for (const s of [k.key, 'FAKE-arc-db-pass', 'FAKE-arc-wiki-secret', 'Europe/Berlin'])
    assert.ok(!text.includes(s), `no ${s.slice(0, 10)}… in the preview`);
  await v.write('EndImport', { session: p.session });
});

let session = '';
test('the import: apps, servers, the git account with its token sealed, the globals shared; the running project taken over in place', async () => {
  const before = docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`]).trim();
  const p = await connect();
  session = p.session;
  const run = await v.run('RunImport', { session, tokens: { 'GitAccount:git.acme.lan|deploy': GIT_TOKEN } });
  const logs = v.logsOf(run);
  assert.equal(run.success, true, logs);
  const shop = await v.read<any>('GetApp', { app: project });
  assert.equal(shop.config.source, 'vigil');
  assert.equal(
    shop.config.environment,
    "ORG=${{ secrets['/shared/arcane/ORG'] }}\nDB_PASSWORD=${{ secrets.DB_PASSWORD }}\nTZ=${{ secrets.TZ }}",
  );
  assert.deepEqual(
    shop.info.deployed_services.map((x: any) => x.service_name),
    ['web'],
  );
  assert.equal(
    docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`]).trim(),
    before,
    'the container was not touched',
  );
  const wiki = await v.read<any>('GetApp', { app: 'wiki' });
  assert.deepEqual(
    [wiki.config.source, wiki.config.git_provider, wiki.config.repo, wiki.config.directory, wiki.config.files, wiki.config.git_account],
    ['git', 'git.acme.lan', 'team/wiki', 'stacks/wiki', ['compose.yaml'], 'deploy'],
  );
  // nothing comes over turned on: the sync's interval is kept for the hand-over
  assert.deepEqual([wiki.config.deploy_on.poll, wiki.config.deploy_on.poll_interval_s], [false, 3600]);
  assert.ok((await v.read<any[]>('ListServers')).some((s) => s.name === 'nas'));
  const names = (await v.read<any>('ListStoredSecrets', { recursive: true })).secrets.map((x: any) =>
    `${x.path}/${x.name}`.replace('//', '/'),
  );
  for (const n of ['/shared/arcane/TZ', '/shared/arcane/ORG', `/apps/${project}/DB_PASSWORD`, '/apps/wiki/WIKI_SECRET'])
    assert.ok(names.includes(n), `${n} in ${names.join(', ')}`);
  assert.ok(!names.includes('/shared/arcane/SMTP_PASSWORD'), 'a blank secret variable is not made up');
  assert.ok((await v.read<any[]>('ListGitAccounts')).some((a) => a.username === 'deploy' && a.domain === 'git.acme.lan'));
  const db = dbText(v.dataDir);
  for (const s of [k.key, GIT_TOKEN, 'FAKE-arc-db-pass', 'FAKE-arc-wiki-secret'])
    assert.ok(!db.includes(s), `${s.slice(0, 10)}… is not in the database as typed`);
});

test("importing again changes nothing; the hand-over turns the sync's auto sync and the project's webhooks off, nothing else", async () => {
  const before = await counts();
  const p = await connect();
  session = p.session;
  const again = await v.run('RunImport', { session });
  assert.match(v.logsOf(again), /0 imported/);
  assert.deepEqual(await counts(), before);
  const run = await v.run('HandOverImport', { session });
  assert.equal(run.success, true, v.logsOf(run));
  assert.deepEqual(k.writes.map((w) => `${w.method} ${w.path} ${JSON.stringify(w.body)}`).sort(), [
    'PATCH /api/agents/0/gitops/syncs/s1 {"autoSync":false}',
    'PATCH /api/agents/0/webhooks/w0 {"enabled":false}',
    'PATCH /api/agents/e2/webhooks/w1 {"enabled":false}',
  ]);
  assert.equal(k.data.syncs['0']![0].autoSync, false);
  assert.equal(k.data.syncs['0']![0].repositoryId, 'r1', 'the sync is kept as it was');
  assert.equal(k.data.webhooks['0']![1].enabled, true, "another target's webhook is left alone");
  // what Arcane stopped syncing by itself, Vigil now checks for new commits, at the sync's interval
  const wiki = await v.read<any>('GetApp', { app: 'wiki' });
  assert.deepEqual([wiki.config.deploy_on.poll, wiki.config.deploy_on.poll_interval_s], [true, 3600]);
  assert.match(v.logsOf(run), /wiki: Check for new commits is on in Vigil \(every 60 minutes\)/);
  const audits = await v.read<any>('ListAuditEvents', { limit: 1000 });
  const runs = await v.read<any[]>('ListActivity', { limit: 500 });
  const everything = [JSON.stringify(audits), JSON.stringify(runs), v.output()].join('\n');
  for (const s of [k.key, GIT_TOKEN]) assert.ok(!everything.includes(s), `${s.slice(0, 8)}… is in no run, audit event or log`);
  await v.write('EndImport', { session });
});

test('Arcane 2.17: the environments routes, and the hand-over PUTs the sync as it was with auto sync off', async () => {
  const old = await startFakeArcane({ prefix: `${P}217-`, version: '2.17.0', serverName: `${P}217-local` });
  try {
    const p = await connect({}, old);
    assert.equal(p.version, '2.17.0');
    assert.equal(p.rows.find((r: any) => r.id === 'Server:0').kind, 'Environment');
    assert.ok(old.requests.some((r) => r.path.startsWith('/api/environments/0/projects')));
    const keep = new Set(['App:0/p2', 'Server:0']);
    const run = await v.run('RunImport', {
      session: p.session,
      choices: Object.fromEntries(p.rows.filter((r: any) => !keep.has(r.id)).map((r: any) => [r.id, { choice: 'skip' }])),
    });
    assert.equal(run.success, true, v.logsOf(run));
    const h = await v.run('HandOverImport', { session: p.session });
    assert.equal(h.success, true, v.logsOf(h));
    const put = old.writes.find((w) => w.path.endsWith('/gitops/syncs/s1'));
    assert.equal(put?.method, 'PUT');
    assert.equal(put?.body.autoSync, false);
    assert.deepEqual(
      [put?.body.repositoryId, put?.body.branch, put?.body.composePath, put?.body.id, put?.body.lastSyncCommit],
      ['r1', 'main', 'stacks/wiki/compose.yaml', undefined, undefined],
    );
    assert.equal(old.data.syncs['0']![0].repositoryId, 'r1', 'its settings came through the PUT');
    await v.write('EndImport', { session: p.session });
  } finally {
    await old.close();
  }
});
