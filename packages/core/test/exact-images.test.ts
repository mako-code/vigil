/**
 * The images an app really runs: a roll back to exactly the ones that ran, the vulnerability policy over exactly the ones
 * about to, update checks that say when they could not be made, an auto update's wait for each service, and the last of
 * several builds deployed. Two registries of its own on the dind (one with a login) and a stand-in scanner that calls an
 * image bad by its label.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIND, ensureSwarmManager, SWARM_VERIFY_S } from './dind.ts';
import { fakeRegistry, type FakeRegistry } from './fake-registry.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { RUN, runPort, startCore, type Vigil } from './helpers.ts';

const P = `exi-${RUN}-`;
const PUB = `127.0.0.1:${runPort(42100)}`;
const PRIV = `127.0.0.1:${runPort(42100) + 1}`;
const USER = 'exi-user';
const PASS = 'exi-pass-not-a-secret';
/** exi-user:exi-pass-not-a-secret, as `htpasswd -nbB` writes it (written out: the tool is not on every machine) */
const HTPASSWD = 'exi-user:$2y$05$qHSlw5XpmX.ZviA9J.6QbeLRs8HM1TWRRN/8MfcVslO8hywV.1nFO';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const login = mkdtempSync(join(tmpdir(), 'vigil-exi-'));
const docker = (args: string[], input?: string) =>
  execFileSync('docker', ['-H', DIND, ...args], {
    encoding: 'utf8',
    input,
    env: { ...process.env, DOCKER_CONFIG: login },
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  }).trim();
const quietly = (...args: string[]) => {
  try {
    return docker(args);
  } catch {
    return '';
  }
};
const GOOD = 'exec sleep 3600';
/** an image of its own under this name; answers its id */
function image(ref: string, cmd = GOOD, bad = false): string {
  const c = `${P}src-${randomUUID().slice(0, 8)}`;
  docker(['create', '--name', c, 'busybox:1.37', 'true']);
  const change = [`CMD ["sh","-c",${JSON.stringify(cmd)}]`, `LABEL exi=${randomUUID()}`, `LABEL exi-scan=${bad ? 'exi-bad' : 'exi-fine'}`];
  docker(['commit', ...change.flatMap((x) => ['--change', x]), c, ref]);
  docker(['rm', c]);
  return docker(['image', 'inspect', '-f', '{{.Id}}', ref]);
}
function pushed(ref: string, cmd?: string, bad?: boolean): string {
  const id = image(ref, cmd, bad);
  docker(['push', '-q', ref]);
  return id;
}
const runs = (name: string) => quietly('inspect', '-f', '{{.State.Status}} {{.Image}}', `${P}${name}`);

let v: Vigil;
let host: GitHost;
let long: FakeRegistry;
const apps: string[] = [];
async function app(name: string, config: Record<string, unknown>): Promise<string> {
  const s = await v.write('CreateApp', { name: `${P}${name}`, config: { server_id: 'local', verify_s: 2, ...config } });
  apps.push(s.id);
  return s.id;
}
const one = (ref: string) => ({ source: 'image', service: { image: ref, restart: 'no', stop_timeout_s: 0, network: 'none' } });
const service = (name: string, ref: string, more = '') =>
  `  ${name}:\n    image: ${ref}\n    network_mode: none\n    stop_grace_period: 0s\n${more}`;
const ok = (u: any) => assert.ok(u.success, v.logsOf(u));
const info = async (id: string) => (await v.read('GetApp', { app: id })).info;
const deploys = (id: string) => v.read<any[]>('ListActivity', { operation: 'DeployApp', target: { type: 'App', id }, limit: 20 });
/** one pass of the auto updates; the runs it started, finished */
async function autoUpdate(id: string): Promise<any[]> {
  const before = new Set((await deploys(id)).map((x) => x.id));
  await v.run('RunAutoUpdates', {});
  await sleep(700);
  const made = (await deploys(id)).filter((x) => !before.has(x.id));
  return Promise.all(made.map((x) => v.waitUpdate(x.id)));
}

before(async () => {
  docker(['run', '-d', '--name', `${P}reg`, '-p', `${PUB.split(':')[1]}:5000`, 'registry:2']);
  docker([
    ...['run', '-d', '--name', `${P}regauth`, '-p', `${PRIV.split(':')[1]}:5000`, '-e', 'REGISTRY_AUTH=htpasswd'],
    ...['-e', 'REGISTRY_AUTH_HTPASSWD_REALM=exi', '-e', 'REGISTRY_AUTH_HTPASSWD_PATH=/htpasswd', '--entrypoint', 'sh', 'registry:2', '-c'],
    `printf '%s\\n' '${HTPASSWD}' > /htpasswd; exec /entrypoint.sh /etc/docker/registry/config.yml`,
  ]);
  await sleep(2_000);
  docker(['login', PRIV, '-u', USER, '--password-stdin'], PASS);
  // the stand-in scanner: one critical finding with a fix for an image labelled bad
  const report = (vulns: object[]) => JSON.stringify({ Results: [{ Target: 'exi', Vulnerabilities: vulns }] }).replaceAll('"', '\\"');
  const cve = { VulnerabilityID: 'CVE-2026-7001', PkgName: 'x', InstalledVersion: '1', FixedVersion: '2', Severity: 'CRITICAL' };
  const script = `case "$*" in *download-db*) exit 0;; version*) echo '{}';; *) if grep -aq exi-bad /scan/image.tar; then echo "${report([cve])}"; else echo "${report([])}"; fi;; esac`;
  const c = `${P}scanner`;
  docker(['create', '--name', c, 'busybox:1.37', 'true']);
  docker(['commit', '--change', `ENTRYPOINT ${JSON.stringify(['sh', '-c', script, 'trivy'])}`, '--change', 'CMD []', c, `${P}trivy:1`]);
  docker(['rm', c]);
  host = await gitHost();
  // a registry that gives a page of one tag at a time: more of them than Vigil reads
  long = await fakeRegistry({ repos: { 'exi/long': Array.from({ length: 15 }, (_, i) => `1.0.${i + 10}`) }, pageSize: 1 });
  v = await startCore({
    env: {
      VIGIL_PULL_POLICY: 'always',
      VIGIL_RESOURCE_POLL_INTERVAL_S: '3600',
      VIGIL_REGISTRY_CACHE_S: '1',
      VIGIL_SCANNER_IMAGE: `${P}trivy:1`,
      VIGIL_SCANNER_CACHE_VOLUME: `${P}trivy`,
      VIGIL_CARE_ONLY: P,
      VIGIL_REGISTRY_ALLOW: long.host,
    },
  });
});
after(async () => {
  for (const id of apps) {
    await v.run('DestroyApp', { app: id }).catch(() => {});
    await v.write('DeleteApp', { app: id }).catch(() => {});
  }
  await v?.stop();
  await host?.close();
  await long?.close();
  quietly('rm', '-fv', `${P}reg`, `${P}regauth`);
  for (const line of quietly('image', 'ls', '-a', '--digests', '--format', '{{.Repository}} {{.Tag}} {{.ID}}').split('\n')) {
    const [repo, , id] = line.split(' ');
    if (repo && (repo.startsWith(P) || repo.startsWith(PUB) || repo.startsWith(PRIV))) quietly('rmi', '-f', id!);
  }
  quietly('volume', 'rm', '-f', `${P}trivy`);
  rmSync(login, { recursive: true, force: true });
});

test(
  'a failed update goes back to the image that ran, not to the tag that moved, and is not tried again',
  { timeout: 240_000 },
  async () => {
    const at = `${PUB}/exi/roll:latest`;
    const good = pushed(at);
    const id = await app('roll', { ...one(at), auto_update: true });
    ok(await v.run('DeployApp', { app: id }));
    pushed(at, 'exit 3');
    const [failed] = await autoUpdate(id);
    assert.equal(failed.success, false);
    assert.equal(JSON.parse(failed.other_data).rolled_back.ok, true, v.logsOf(failed));
    assert.match(v.logsOf(failed), /app: \S+exi\/roll:latest as it ran then, \S+exi\/roll@sha256:/);
    assert.equal(runs('roll-app-1'), `running ${good}`);
    assert.deepEqual(await autoUpdate(id), [], 'the same broken image is not brought again');
    assert.equal((await info(id)).update_available, true, 'and still said to be there');
    const fixed = pushed(at);
    ok((await autoUpdate(id))[0]);
    assert.equal(runs('roll-app-1'), `running ${fixed}`);
  },
);

test('a roll back by hand runs each service as it ran; one that is gone everywhere is said to be', { timeout: 240_000 }, async () => {
  const [web, db] = [`${PUB}/exi/web:1`, `${PUB}/exi/db:1`];
  const [w1, d1] = [pushed(web), pushed(db)];
  const id = await app('hand', { source: 'vigil', compose: `services:\n${service('web', web)}${service('db', db)}` });
  ok(await v.run('DeployApp', { app: id }));
  pushed(web);
  const d2 = pushed(db);
  ok(await v.run('DeployApp', { app: id }));
  const [, first] = await v.read<any[]>('ListAppDeployHistory', { app: id });
  assert.deepEqual(Object.keys(first.ran).sort(), ['db', 'web']);
  // not on the server any more, still in its registry
  docker(['rmi', '-f', w1]);
  ok(await v.run('RollbackApp', { app: id, history_id: first.id }));
  assert.equal(runs('hand-web-1'), `running ${w1}`);
  assert.equal(runs('hand-db-1'), `running ${d1}`);
  assert.equal((await v.read('GetApp', { app: id })).config.compose.includes('sha256'), false, 'for that run only');
  ok(await v.run('DeployApp', { app: id }));
  assert.equal(runs('hand-db-1'), `running ${d2}`);
  // gone from both
  docker(['rmi', '-f', d1]);
  docker(['stop', '-t', '0', `${P}reg`]);
  let u = await v.run('RollbackApp', { app: id, history_id: first.id });
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /db ran \S+ .*is not on this server and could not be pulled/);
  assert.equal(runs('hand-db-1'), `running ${d2}`, 'nothing was touched');
  docker(['start', `${P}reg`]);
  await sleep(1_500);
  docker(['exec', `${P}reg`, 'rm', '-rf', '/var/lib/registry/docker/registry/v2/repositories/exi/db']);
  u = await v.run('RollbackApp', { app: id, history_id: first.id });
  assert.match(v.logsOf(u), /db ran \S+ .*is gone from its registry and from this server/);
});

test('a roll back to a deploy kept before images were goes by its tag, as before', { timeout: 120_000 }, async () => {
  const at = `${PUB}/exi/legacy:1`;
  pushed(at);
  const id = await app('legacy', { source: 'vigil', compose: `services:\n${service('web', at)}` });
  ok(await v.run('DeployApp', { app: id }));
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare("UPDATE deploy_history SET data = json_remove(data, '$.ran') WHERE target_id = ?").run(id);
  db.close();
  const moved = pushed(at);
  const [entry] = await v.read<any[]>('ListAppDeployHistory', { app: id });
  ok(await v.run('RollbackApp', { app: id, history_id: entry.id }));
  assert.equal(runs('legacy-web-1'), `running ${moved}`);
});

test('a roll back to an image that was built here and is gone since builds it again', { timeout: 180_000 }, async () => {
  const files = (say: string) =>
    `services:\n  web:\n    build:\n      context: .\n      dockerfile_inline: |\n        FROM busybox:1.37\n        RUN echo ${say} > /say\n        CMD ["sleep", "3600"]\n    network_mode: none\n    stop_grace_period: 0s\n`;
  const id = await app('rebuilt', { source: 'vigil', compose_build: true, compose: files('one') });
  const say = () => docker(['exec', `${P}rebuilt-web-1`, 'cat', '/say']);
  ok(await v.run('DeployApp', { app: id }));
  const [first] = await v.read<any[]>('ListAppDeployHistory', { app: id });
  await v.write('UpdateApp', { app: id, config: { compose: files('two') } });
  ok(await v.run('DeployApp', { app: id }));
  assert.equal(say(), 'two');
  quietly('rmi', '-f', first.ran.web.id);
  const u = await v.run('RollbackApp', { app: id, history_id: first.id });
  ok(u);
  assert.equal(say(), 'one');
});

test('a private image app: its update check signs in to its own registry, and so does a roll back', { timeout: 180_000 }, async () => {
  await v.write('CreateRegistryAccount', { account: { domain: PRIV, username: USER, token: PASS } });
  const at = `${PRIV}/exi/priv:1`;
  const first = pushed(at);
  quietly('rmi', '-f', at);
  const id = await app('priv', { ...one(at), registry_account: USER });
  ok(await v.run('DeployApp', { app: id }));
  pushed(at);
  assert.deepEqual((await v.write('CheckAppForUpdate', { app: id })).services, ['app']);
  ok(await v.run('DeployApp', { app: id }));
  const [, entry] = await v.read<any[]>('ListAppDeployHistory', { app: id });
  docker(['rmi', '-f', first]);
  ok(await v.run('RollbackApp', { app: id, history_id: entry.id }));
  assert.equal(runs('priv-app-1'), `running ${first}`);
  const [back] = await v.read<any[]>('ListAppDeployHistory', { app: id });
  assert.equal(back.digest, entry.digest, 'a promotion from it takes what runs');
});

test('a registry that is down is said, and a known update keeps its place in the wait', { timeout: 120_000 }, async () => {
  const at = `${PUB}/exi/out:1`;
  pushed(at);
  const id = await app('out', { ...one(at), check_updates: true });
  ok(await v.run('DeployApp', { app: id }));
  docker(['stop', '-t', '0', `${P}reg`]);
  try {
    const r = await v.write('CheckAppForUpdate', { app: id });
    assert.ok(r.errors?.app, 'not "up to date"');
    const many = await v.write('CheckAppForUpdate', { apps: [id] });
    assert.ok(Object.values<any>(many)[0].error, JSON.stringify(many));
    docker(['start', `${P}reg`]);
    await sleep(1_500);
    pushed(at);
    assert.deepEqual((await v.write('CheckAppForUpdate', { app: id })).services, ['app']);
    const seen = (await info(id)).update_seen;
    docker(['stop', '-t', '0', `${P}reg`]);
    assert.deepEqual((await v.write('CheckAppForUpdate', { app: id })).services, ['app']);
    assert.deepEqual((await info(id)).update_seen, seen);
  } finally {
    quietly('start', `${P}reg`);
    await sleep(1_500);
  }
});

test('an auto update waits for each service from its own newer image; the ones it leaves alone stay', { timeout: 240_000 }, async () => {
  const [web, db] = [`${PUB}/exi/w8:1`, `${PUB}/exi/d8:1`];
  pushed(web);
  const d1 = pushed(db);
  const id = await app('wait', {
    source: 'vigil',
    compose: `services:\n${service('web', web)}${service('db', db)}`,
    auto_update: true,
    auto_update_scope: 'all',
    auto_update_delay_minutes: 60,
    auto_update_except: ['db'],
  });
  ok(await v.run('DeployApp', { app: id }));
  pushed(db);
  assert.deepEqual(await autoUpdate(id), []);
  const edit = (sql: string) => {
    const x = new DatabaseSync(join(v.dataDir, 'vigil.db'));
    x.exec('PRAGMA busy_timeout = 5000');
    x.prepare(`UPDATE resources SET info = ${sql} WHERE id = ?`).run(id);
    x.close();
    // Core keeps the apps it read: a write of another one has it read them again
    return app(`nudge${++nudges}`, { source: 'vigil' });
  };
  let nudges = 0;
  const hours = Date.now() - 2 * 3_600_000;
  // as an earlier Vigil left it: one time for the whole app, from db's newer image
  await edit(`json_set(json_remove(info, '$.update_seen'), '$.first_seen_update', ${hours})`);
  pushed(web);
  assert.deepEqual(await autoUpdate(id), [], "web's hour starts now");
  assert.equal((await info(id)).update_seen.db.at, hours);
  await edit(`json_set(info, '$.update_seen.web.at', ${hours})`);
  const [u] = await autoUpdate(id);
  ok(u);
  assert.equal(runs('wait-db-1'), `running ${d1}`, 'redeploying every service leaves db alone');
});

test(
  'the vulnerability policy judges what is about to run: an edited file, a built image, one a command names',
  { timeout: 300_000 },
  async () => {
    const [fine, bad] = [`${PUB}/exi/scan:1`, `${PUB}/exi/scan:2`];
    const good = pushed(fine);
    pushed(bad, GOOD, true);
    const policy = { scan_policy_own: true, scan_block_severity: 'CRITICAL', scan_every_deploy: true };
    const held = async (id: string, name: string, ref: RegExp) => {
      const u = await v.run('DeployApp', { app: id });
      assert.equal(u.success, false, v.logsOf(u));
      assert.match(v.logsOf(u), ref);
      assert.ok(JSON.parse(u.other_data).scan_blocked, 'held up by the scan');
      return [u, runs(name)] as const;
    };
    // its first deploy, and an edit
    const id = await app('scan', { source: 'vigil', compose: `services:\n${service('web', bad)}`, ...policy });
    assert.equal((await held(id, 'scan-web-1', /exi\/scan:2 has 1 critical/))[1], '');
    await v.write('UpdateApp', {
      app: id,
      config: { compose: `services:\n${service('web', '${IMAGE}')}`, environment: `IMAGE=${fine}\n` },
    });
    ok(await v.run('DeployApp', { app: id }));
    const [clean] = await v.read<any[]>('ListAppDeployHistory', { app: id });
    // the image a CI names, held up: the app keeps its own
    const ci = await v.run('DeployApp', { app: id, images: { web: '2' } });
    assert.equal(ci.success, false, v.logsOf(ci));
    assert.equal((await v.read('GetApp', { app: id })).config.environment, `IMAGE=${fine}\n`);
    assert.equal(runs('scan-web-1'), `running ${good}`);
    // allowed once, then a roll back that is scanned like any deploy
    ok(await v.run('DeployApp', { app: id, anyway: ci.id }));
    const back = await v.run('RollbackApp', { app: id, history_id: clean.id });
    ok(back);
    assert.match(v.logsOf(back), /exi\/scan@sha256:\w+: nothing breaks the vulnerability policy/);
    const [, worse] = await v.read<any[]>('ListAppDeployHistory', { app: id });
    const again = await v.run('RollbackApp', { app: id, history_id: worse.id });
    assert.equal(again.success, false);
    ok(await v.run('DeployApp', { app: id, anyway: again.id }));
    assert.notEqual(runs('scan-web-1'), `running ${good}`, 'Deploy anyway rolls back');

    // built on the server
    const dockerfile = (ref: string) =>
      `    build:\n      context: .\n      dockerfile_inline: "FROM ${ref}"\n    network_mode: none\n    stop_grace_period: 0s\n`;
    const b = await app('made', {
      source: 'vigil',
      compose_build: true,
      compose: `services:\n  web:\n${dockerfile(fine)}`,
      recreate: 'always',
      ...policy,
    });
    ok(await v.run('DeployApp', { app: b }));
    const was = runs('made-web-1');
    assert.match(was, /^running /);
    await v.write('UpdateApp', { app: b, config: { compose: `services:\n  web:\n${dockerfile(bad)}` } });
    assert.equal((await held(b, 'made-web-1', /made-web has 1 critical/))[1], was, 'taken down for an image that was held up');

    // named by a file a command before the deploy writes
    const c = await app('cmd', {
      source: 'vigil',
      compose: `services:\n${service('web', '${IMAGE:?set}')}`,
      env_files: [{ path: 'made.env', track: false }],
      before_deploy: { path: '', command: `echo IMAGE=${bad} > made.env`, shell_mode: true },
      ...policy,
    });
    assert.equal((await held(c, 'cmd-web-1', /exi\/scan:2 has 1 critical/))[1], '');
    await v.write('UpdateApp', {
      app: c,
      config: { before_deploy: { path: '', command: `echo IMAGE=${fine} > made.env`, shell_mode: true } },
    });
    const u = await v.run('DeployApp', { app: c });
    ok(u);
    assert.equal(u.logs.filter((l: any) => l.stage === 'Pre deploy').length, 1, 'the command ran once');
  },
);

test('a secret with a # after a space and quotes of its own is whole in a build argument and a label', { timeout: 120_000 }, async () => {
  const value = 'pass #word "quoted"';
  await v.write('CreateSecret', { path: '/', name: 'EXI_ARG', value });
  const b = await v.write('CreateBuild', {
    name: `${P}args`,
    config: {
      server_id: 'local',
      dockerfile: 'FROM busybox:1.37\nARG GIVEN\nRUN printf %s "$GIVEN" | wc -c > /length\nCMD ["cat", "/length"]\n',
      build_args: 'GIVEN=${{ secrets.EXI_ARG }}\nPLAIN=one # a comment',
      labels: 'exi.arg=${{ secrets.EXI_ARG }}',
    },
  });
  const r = await v.run('RunBuild', { build: b.id });
  assert.ok(r.success, v.logsOf(r));
  const ref = `${P}args:latest`;
  try {
    assert.equal(docker(['run', '--rm', ref]), String(value.length));
    assert.equal(docker(['image', 'inspect', '-f', '{{index .Config.Labels "exi.arg"}}', ref]), value);
    assert.ok(!v.logsOf(r).includes('#word'), 'the value is shown in the log');
  } finally {
    await v.write('DeleteBuild', { build: b.id });
    quietly('rmi', '-f', ref);
  }
});

test('several builds in a row leave the app on the last one, deployed once more', { timeout: 240_000 }, async () => {
  const b = await v.write('CreateBuild', {
    name: `${P}b`,
    config: { server_id: 'local', dockerfile: 'FROM busybox:1.37\nCMD ["sleep","3600"]\n', image_name: `${P}b` },
  });
  ok(await v.run('RunBuild', { build: b.id }));
  const id = await app('built', {
    source: 'image',
    service: { build_id: b.id, redeploy_after_build: true, restart: 'no', stop_timeout_s: 0, network: 'none' },
    pull: false,
    after_deploy: { path: '', command: 'sleep 6', shell_mode: true },
  });
  ok(await v.run('DeployApp', { app: id }));
  for (let i = 0; i < 3; i++) ok(await v.run('RunBuild', { build: b.id }));
  for (let n = 0; n < 100; n++) {
    const all = await deploys(id);
    if (all.length >= 3 && all.every((x) => x.status === 'Complete')) break;
    await sleep(500);
  }
  const image = () => docker(['inspect', '-f', '{{.Config.Image}}', `${P}built-app-1`]);
  assert.equal(image(), `${P}b:0.0.4`);
  assert.equal((await info(id)).deployed_version, '0.0.4');
  assert.equal((await deploys(id)).length, 3, 'the first, the redeploy under way, and one for the last build');
  const versions = (await v.read<any[]>('ListAppDeployHistory', { app: id })).map((x) => [x.version, x.image.split(':').pop()]);
  for (const [version, tag] of versions) assert.equal(version, tag, 'each deploy kept as the version it ran');
  await v.run('DestroyApp', { app: id });
  await v.write('DeleteApp', { app: id });
  await v.write('DeleteBuild', { build: b.id });
});

test('a roll back writes no file whose secrets were taken out', { timeout: 180_000 }, async () => {
  await v.write('CreateSecret', { name: 'EXI_WORD', value: 'busybox' });
  const text = (say: string) =>
    `services:\n  web:\n    image: busybox:1.37\n    network_mode: none\n    stop_grace_period: 0s\n    command: ["sh", "-c", "echo ${say}; exec sleep 3600"]\n`;
  host.repo('exi/red', { main: { 'compose.yaml': text('one') } });
  const environment = 'WORD=${{ secrets.EXI_WORD }}\n';
  const id = await app('red', {
    source: 'git',
    repo: 'exi/red',
    git_provider: `127.0.0.1:${host.port}`,
    git_https: false,
    files: ['compose.yaml'],
    environment,
  });
  ok(await v.run('DeployApp', { app: id }));
  host.commit('exi/red', 'main', { 'compose.yaml': text('two') });
  ok(await v.run('DeployApp', { app: id }));
  const [, first] = await v.read<any[]>('ListAppDeployHistory', { app: id });
  assert.match(first.files[0].contents, /«secret»/);
  ok(await v.run('RollbackApp', { app: id, history_id: first.id }));
  assert.match(quietly('inspect', '-f', '{{.Config.Cmd}}', `${P}red-web-1`), /echo one/);
  // files on the server come from no commit: refused, and nothing is touched
  const dir = mkdtempSync(join(tmpdir(), 'vigil-exi-host-'));
  try {
    const { writeFileSync, readFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'compose.yaml'), text('host'));
    const h = await app('hostred', { source: 'host', directory: dir, files: ['compose.yaml'], environment });
    ok(await v.run('DeployApp', { app: h }));
    const [kept] = await v.read<any[]>('ListAppDeployHistory', { app: h });
    const u = await v.run('RollbackApp', { app: h, history_id: kept.id });
    assert.equal(u.success, false);
    assert.match(v.logsOf(u), /compose\.yaml of that deploy held a secret’s value/);
    assert.equal(readFileSync(join(dir, 'compose.yaml'), 'utf8'), text('host'));
    await assert.rejects(v.write('WriteAppFile', { app: h, file_path: 'compose.yaml', contents: kept.files[0].contents }), /400/);
  } finally {
    // taken down while its files are still there
    const h = (await v.read<any[]>('ListApps')).find((x) => x.name === `${P}hostred`);
    if (h) await v.run('DestroyApp', { app: h.id }).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Deploy if changed sees a new environment and a new secret value, and nothing when nothing is', { timeout: 120_000 }, async () => {
  await v.write('CreateSecret', { name: 'EXI_B', value: 'first-value' });
  const id = await app('env', {
    source: 'vigil',
    compose: `services:\n${service('web', 'busybox:1.37', '    command: ["sleep", "3600"]\n    environment: { A: "${A}", B: "${B}" }\n')}`,
    environment: 'A=1\nB=${{ secrets.EXI_B }}\n',
  });
  const env = (k: string) => docker(['exec', `${P}env-web-1`, 'printenv', k]);
  const changed = () => v.run('DeployApp', { app: id, only_if_changed: true });
  ok(await changed());
  assert.match(v.logsOf(await changed()), /Nothing changed since the last deploy/);
  await v.write('UpdateApp', { app: id, config: { environment: 'A=2\nB=${{ secrets.EXI_B }}\n' } });
  ok(await changed());
  assert.equal(env('A'), '2');
  await v.write('SetSecrets', { changes: [{ name: 'EXI_B', value: 'second-value' }] });
  const u = await changed();
  ok(u);
  assert.match(v.logsOf(u), /The value of EXI_B changed/);
  assert.equal(env('B'), 'second-value');
  assert.match(v.logsOf(await changed()), /Nothing changed since the last deploy/);
});

test('a tag list longer than Vigil reads is not "no newer tag"', async () => {
  const id = await app('long', { ...one(`${long.host}/exi/long:1.0.19`), follow_tags: '*=stable' });
  await v.write('CheckAppForUpdate', { app: id });
  assert.match((await info(id)).tag_errors.app, /more tags of exi\/long than Vigil reads/);
});

/** an app whose every deploy is scanned */
const strict = { scan_policy_own: true, scan_block_severity: 'CRITICAL', scan_every_deploy: true };

test('a service behind a profile is scanned before it starts, however it is named', { timeout: 180_000 }, async () => {
  image(`${P}clean:1`);
  image(`${P}jobs:1`, GOOD, true);
  const compose = `services:\n${service('web', `${P}clean:1`)}${service('jobs', `${P}jobs:1`, '    profiles: [ops]\n')}`;
  const id = await app('ops', { source: 'vigil', compose, pull: false, ...strict });
  ok(await v.run('DeployApp', { app: id }));
  const u = await v.run('DeployApp', { app: id, services: ['jobs'] });
  assert.equal(u.success, false, v.logsOf(u));
  assert.match(v.logsOf(u), /jobs:1 has 1 critical/);
  assert.equal(runs('ops-jobs-1'), '');
  // named in the extra arguments instead
  await v.write('UpdateApp', { app: id, config: { up_args: ['jobs'] } });
  const extra = await v.run('DeployApp', { app: id });
  assert.equal(extra.success, false, v.logsOf(extra));
  assert.equal(runs('ops-jobs-1'), '');
});

test(
  'a roll back works with arguments that pull or build, and with a wrapper around some commands only',
  { timeout: 300_000 },
  async () => {
    for (const [name, config, env] of [
      ['pullarg', { up_args: ['--pull=always'] }, ''],
      ['pullargs', { up_args: ['--pull', 'always', '--build'] }, ''],
      [
        'wrapped',
        { command_wrapper: 'DB_PASSWORD=x [[COMPOSE_COMMAND]]', command_wrapper_for: ['up', 'ps', 'pull'] },
        '    environment:\n      PW: ${DB_PASSWORD:?missing}\n',
      ],
      // one that has words of its own
      ['says', { command_wrapper: 'echo "{ bringing it up"; [[COMPOSE_COMMAND]]', command_wrapper_for: ['up'] }, ''],
    ] as const) {
      const at = `${PUB}/exi/${name}:latest`;
      const good = pushed(at);
      const id = await app(name, { source: 'vigil', auto_update: true, compose: `services:\n${service('web', at, env)}`, ...config });
      ok(await v.run('DeployApp', { app: id }));
      pushed(at, 'exit 3');
      const failed = await v.run('DeployApp', { app: id });
      assert.equal(failed.success, false);
      assert.equal(JSON.parse(failed.other_data).rolled_back.ok, true, v.logsOf(failed));
      assert.equal(runs(`${name}-web-1`), `running ${good}`);
    }
    // and where the files are read through it alone (nothing is watched: `ps` is read as it prints)
    const at = `${PUB}/exi/saysmore:latest`;
    const good = pushed(at);
    const id = await app('saysmore', {
      source: 'vigil',
      verify_s: 0,
      compose: `services:\n${service('web', at, '    environment:\n      PW: ${DB_PASSWORD:?missing}\n')}`,
      command_wrapper: 'echo "{ bringing it up"; DB_PASSWORD=x [[COMPOSE_COMMAND]]; echo done',
      command_wrapper_for: ['up', 'pull'],
    });
    ok(await v.run('DeployApp', { app: id }));
    pushed(at);
    ok(await v.run('DeployApp', { app: id }));
    assert.notEqual(runs('saysmore-web-1'), `running ${good}`);
    const h = await v.read<any[]>('ListAppDeployHistory', { app: id });
    ok(await v.run('RollbackApp', { app: id, history_id: h[1].id }));
    assert.equal(runs('saysmore-web-1'), `running ${good}`);
  },
);

test('one service behind a profile is rolled back to the image it ran', { timeout: 180_000 }, async () => {
  const at = `${PUB}/exi/prof:latest`;
  const good = pushed(at);
  const web = `${PUB}/exi/profweb:1`;
  pushed(web);
  const id = await app('prof', {
    source: 'vigil',
    compose: `services:\n${service('web', web)}${service('jobs', at, '    profiles: [ops]\n')}`,
  });
  ok(await v.run('DeployApp', { app: id }));
  ok(await v.run('DeployApp', { app: id, services: ['jobs'] }));
  pushed(at, 'exit 3');
  const failed = await v.run('DeployApp', { app: id, services: ['jobs'] });
  assert.equal(failed.success, false);
  assert.equal(JSON.parse(failed.other_data).rolled_back.ok, true, v.logsOf(failed));
  assert.equal(runs('prof-jobs-1'), `running ${good}`);
  // taking the app down leaves nothing of it, also what no command of the whole app names
  ok(await v.run('DestroyApp', { app: id }));
  assert.deepEqual([runs('prof-web-1'), runs('prof-jobs-1')], ['', '']);
});

test('on a swarm too, a roll back runs the images that ran', { timeout: 300_000 }, async (t) => {
  if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
  const swarm = await v.write('CreateSwarm', { name: `${P}swarm`, config: { server_ids: ['local'] } });
  const at = `${PUB}/exi/swarm:1`;
  pushed(at);
  const s = await v.write('CreateApp', {
    name: `${P}sw`,
    config: {
      swarm_id: swarm.id,
      server_id: '',
      verify_s: SWARM_VERIFY_S,
      compose: `services:\n  web:\n    image: ${at}\n    stop_grace_period: 0s\n    networks: [none]\nnetworks:\n  none:\n    external: true\n    name: host\n`,
    },
  });
  apps.push(s.id);
  const runsNow = () => docker(['service', 'inspect', '-f', '{{.Spec.TaskTemplate.ContainerSpec.Image}}', `${P}sw_web`]);
  try {
    ok(await v.run('DeployApp', { app: s.id }));
    const first = runsNow();
    assert.match(first, /@sha256:/);
    pushed(at);
    ok(await v.run('DeployApp', { app: s.id }));
    assert.notEqual(runsNow().split('@')[1], first.split('@')[1]);
    const [, entry] = await v.read<any[]>('ListAppDeployHistory', { app: s.id });
    assert.equal(entry.ran.web.digest, first.split('@')[1]);
    ok(await v.run('RollbackApp', { app: s.id, history_id: entry.id }));
    assert.equal(runsNow().split('@')[1], first.split('@')[1]);
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
    await v.write('DeleteSwarm', { swarm: swarm.id }).catch(() => {});
  }
});
