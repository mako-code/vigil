/**
 * Scans that block updates, against a real Core (its embedded agent on the sandboxed dind), a fake registry on this
 * host and a stand-in scanner image (sg-…-fake-trivy: a busybox that answers --download-db-only and version, and prints
 * the report its cache names for the image it is given, found by the image's `vigil-sg-report` label). Never the real
 * Trivy, its database, or a registry on the network.
 *
 *   - Core's policy: an auto update to a newer tag with fixable critical findings is held up (the Scan stage says why,
 *     the old version keeps running, ImageUpdateBlocked opens, no deploy-failed alert), is not tried again for the same
 *     tag, and Deploy anyway runs it once (Manage on the app, recorded in both Activity);
 *   - an app's own policy: severity, fixable only, an ignore list with an expiry, every deploy or updates only;
 *   - ranking (severity, then a fix, then known exploited), KEV from the scanner's data and from a local list, and the
 *     CSV export.
 *
 *   VIGIL_TEST_RUN=sg1 node --test --test-concurrency=1 packages/core/test/scan-gate.test.ts
 */
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { fakeRegistry, type FakeRegistry } from './fake-registry.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function docker(args: string[], input?: string): string {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      input,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    return `ERR ${(e as { stderr?: string }).stderr ?? (e as Error).message}`;
  }
}
async function until<T>(what: string, f: () => Promise<T> | T, ms = 60_000, every = 500): Promise<NonNullable<T>> {
  const t0 = Date.now();
  for (;;) {
    const x = await f();
    if (x) return x as NonNullable<T>;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(every);
  }
}

const P = `sg-${RUN}-`;
const CACHE = `${P}trivy-cache`;
const SCANNER = `${P}fake-trivy:1`;
const vuln = (id: string, severity: string, fixed?: string, extra: Record<string, unknown> = {}) => ({
  VulnerabilityID: id,
  PkgName: `lib-${id.slice(-4)}`,
  InstalledVersion: '1.0',
  ...(fixed ? { FixedVersion: fixed } : {}),
  Severity: severity,
  Title: `about ${id}`,
  ...extra,
});
const REPORTS: Record<string, unknown[]> = {
  clean: [],
  crit2: [
    vuln('CVE-2026-2001', 'CRITICAL', '1.1'),
    vuln('CVE-2026-2002', 'CRITICAL', '1.2'),
    vuln('CVE-2026-2003', 'HIGH'),
    vuln('CVE-2026-2004', 'LOW', '1.1'),
  ],
  mixed: [vuln('CVE-2026-3001', 'HIGH', '1.1'), vuln('CVE-2026-3002', 'CRITICAL')],
  kev: [
    vuln('CVE-2026-4001', 'MEDIUM', '1.1'),
    vuln('CVE-2026-4002', 'HIGH', undefined, {
      References: ['https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search=CVE-2026-4002'],
    }),
    vuln('CVE-2026-4003', 'HIGH', '2.0', { Title: '=HYPERLINK("x"), with a comma' }),
    vuln('CVE-2026-4004', 'CRITICAL'),
  ],
};

let v: Vigil;
let reg: FakeRegistry;
let localId = '';
let kevDir = '';
const A = () => `${reg.host}/sg/a`;
const B = () => `${reg.host}/sg/b`;
const C = () => `${reg.host}/sg/c`;
const made: { apps: string[]; images: string[] } = { apps: [], images: [] };

/**
 * An image committed from a stopped busybox container. The dind is shared and another suite may prune stopped
 * containers between the create and the commit: tried again a few times.
 */
function commitImage(ref: string, changes: string[], copy?: [string, string]) {
  let last = '';
  for (let i = 0; i < 4; i++) {
    const src = `${P}src-${i}-${Math.random().toString(36).slice(2, 8)}`;
    if (docker(['create', '--name', src, 'busybox:1.37', 'true']).startsWith('ERR')) continue;
    const cp = copy ? docker(['cp', copy[0], `${src}:${copy[1]}`]) : '';
    last = cp.startsWith('ERR') ? cp : docker(['commit', ...changes.flatMap((c) => ['--change', c]), src, ref]);
    docker(['rm', '-f', src]);
    if (!last.startsWith('ERR')) return;
  }
  assert.fail(`could not make ${ref}: ${last}`);
}
/** a busybox carrying the label that names its report */
function image(ref: string, report: string) {
  commitImage(ref, [`LABEL vigil-sg-report=${report}`, 'CMD ["sleep","3600"]']);
  made.images.push(ref);
}

before(async () => {
  reg = await fakeRegistry({ repos: { 'sg/a': ['1.0.0', '1.1.0'], 'sg/b': ['1.0.0', '1.1.0'], 'sg/c': ['1.0.0'] } });
  image(`${A()}:1.0.0`, 'clean');
  image(`${A()}:1.1.0`, 'crit2');
  image(`${B()}:1.0.0`, 'clean');
  image(`${B()}:1.1.0`, 'mixed');
  image(`${C()}:1.0.0`, 'kev');
  const dir = mkdtempSync(join(tmpdir(), `${P}fake-trivy-`));
  const script = join(dir, 'fake-trivy');
  writeFileSync(
    script,
    [
      '#!/bin/sh',
      'case "$1" in',
      '  version) echo \'{"Version":"0.0.0-sg","VulnerabilityDB":{"UpdatedAt":"2026-11-20T00:00:00Z"}}\';;',
      '  image) for a in "$@"; do [ "$a" = "--download-db-only" ] && exit 0; done',
      "    name=$(grep -a -o 'vigil-sg-report[^a-z0-9]*[a-z0-9]*' /scan/image.tar | head -1 | sed 's/.*[^a-z0-9]//')",
      '    f=/root/.cache/trivy/${name:-clean}.json; [ -f "$f" ] || f=/root/.cache/trivy/clean.json; cat "$f";;',
      'esac',
      '',
    ].join('\n'),
  );
  chmodSync(script, 0o755);
  commitImage(SCANNER, ['ENTRYPOINT ["/fake-trivy"]', 'CMD []'], [script, '/fake-trivy']);
  rmSync(dir, { recursive: true, force: true });
  made.images.push(SCANNER);
  docker(['volume', 'create', CACHE]);
  for (const [name, vulns] of Object.entries(REPORTS)) {
    const json = JSON.stringify({ Results: [{ Target: 'sg', Vulnerabilities: vulns }] });
    assert.ok(
      !docker(['run', '--rm', '-i', '-v', `${CACHE}:/c`, 'busybox:1.37', 'sh', '-c', `cat > /c/${name}.json`], json).startsWith('ERR'),
    );
  }
  // a local copy of CISA's list (never fetched): it marks one finding the scanner's data does not
  kevDir = mkdtempSync(join(tmpdir(), `${P}kev-`));
  writeFileSync(join(kevDir, 'kev.json'), JSON.stringify({ vulnerabilities: [{ cveID: 'CVE-2026-4001' }] }));
  v = await startCore({
    env: {
      VIGIL_SCANNER_IMAGE: SCANNER,
      VIGIL_SCANNER_CACHE_VOLUME: CACHE,
      VIGIL_REGISTRY_CACHE_S: '1',
      VIGIL_RESOURCE_POLL_INTERVAL_S: '3600',
      VIGIL_IMAGE_SCAN_EVERY_S: '3600',
      VIGIL_CARE_ONLY: P,
      VIGIL_REGISTRY_ALLOW: reg.host,
      VIGIL_KEV_FILE: join(kevDir, 'kev.json'),
    },
  });
  localId = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local').id;
});

after(async () => {
  for (const id of made.apps) {
    await v.run('DestroyApp', { app: id }).catch(() => {});
    await v.write('DeleteApp', { app: id }).catch(() => {});
  }
  await v?.stop();
  for (const i of made.images) docker(['rmi', '-f', i]);
  docker(['volume', 'rm', '-f', CACHE]);
  if (kevDir) rmSync(kevDir, { recursive: true, force: true });
  await reg?.close();
});

/** a person who signed up, enabled by the admin, signed in */
async function person(name: string) {
  await v.as(name, `${name}-password-1`);
  const u = (await v.read<any[]>('ListUsers')).find((x) => x.username === name);
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: true });
  return { id: u.id as string, ...(await v.as(name, `${name}-password-1`)) };
}
const alertsOf = (type: string, target: { type: string; id: string }) => v.read<any[]>('ListAlerts', { query: { type, target } });
/** an image app's one container */
const containerOf = async (app: string) => (await v.read<any[]>('ListAppServices', { app }))[0]?.container;
const runsOf = async (operation: string, target: { type: string; id: string }) =>
  v.read<any[]>('ListActivity', { operation, target, limit: 50 });

test('policy: an auto update with fixable critical findings is held up, the old version keeps running, and Deploy anyway runs it once', async () => {
  const bob = await person(`${P}bob`);
  // only admins set Core's policy
  await assert.rejects(bob.write('UpdateScanPolicy', { policy: { block_at: 'HIGH' } }), /403/);
  await assert.rejects(v.write('UpdateScanPolicy', { policy: { ignore: '!!! one' } }), /400.*not a vulnerability id/);
  const pol = await v.write('UpdateScanPolicy', { policy: { block_at: 'CRITICAL', fixable_only: true, every_deploy: false, ignore: '' } });
  assert.equal(pol.block_at, 'CRITICAL');
  assert.deepEqual((await v.read('GetScanPolicy', {})).global, pol);

  const d = await v.write('CreateApp', {
    name: `${P}dep`,
    config: {
      source: 'image',
      server_id: 'local',
      verify_s: 2,
      follow_tags: 'app=1.x',
      service: { image: `${A()}:1.0.0`, restart: 'no', stop_timeout_s: 1, command: 'sleep 3600' },
    },
  });
  made.apps.push(d.id);
  const first = await v.run('DeployApp', { app: d.id });
  assert.ok(first.success, v.logsOf(first));
  assert.ok(!first.logs.some((l: any) => l.stage === 'Scan'), 'a plain deploy is not scanned when the policy reaches updates only');
  const before = await containerOf(d.id);
  assert.equal(before.image, `${A()}:1.0.0`);

  assert.deepEqual((await v.write('CheckAppForUpdate', { app: d.id })).services, ['app']);
  assert.equal((await v.read('GetApp', { app: d.id })).info.tag_updates[0].to, '1.1.0');
  await v.write('UpdateApp', { app: d.id, config: { auto_update: true } });
  assert.ok((await v.run('RunAutoUpdates', {})).success);
  const blocked = await until(
    'the held-up auto update',
    async () => {
      const u = (await runsOf('DeployApp', { type: 'App', id: d.id })).find((x) => x.status === 'Complete' && !x.success);
      return u ? v.read('GetRun', { id: u.id }) : null;
    },
    120_000,
  );
  const words = v.logsOf(blocked);
  assert.match(
    words,
    new RegExp(
      `sg/a:1\\.1\\.0 has 2 critical vulnerabilities with fixes \\(CVE-2026-2001, CVE-2026-2002\\); the update was not applied\\. What runs now keeps running\\. Allow it once \\(Deploy anyway\\), ignore them, or change the policy\\.`,
    ),
  );
  assert.equal(blocked.logs.at(-1).stage, 'Scan');
  assert.equal(JSON.parse(blocked.other_data).parent, 'auto-update');
  assert.deepEqual(JSON.parse(blocked.other_data).scan_blocked.images[0].ids, ['CVE-2026-2001', 'CVE-2026-2002']);
  // nothing moved: the saved image, the container
  const cur = await v.read('GetApp', { app: d.id });
  assert.equal(cur.config.service.image, `${A()}:1.0.0`);
  const still = await containerOf(d.id);
  assert.equal(still.image, `${A()}:1.0.0`);
  assert.equal(still.id, before.id, 'the same container keeps running');
  // the alert, and not a deploy-failed one
  const alert = await until(
    'ImageUpdateBlocked',
    async () => (await alertsOf('ImageUpdateBlocked', { type: 'App', id: d.id })).find((a) => !a.resolved),
    20_000,
  );
  assert.equal(alert.level, 'Critical');
  assert.deepEqual(alert.data.ids, ['CVE-2026-2001', 'CVE-2026-2002']);
  assert.equal(alert.data.run_id, blocked.id);
  await sleep(500);
  assert.equal((await alertsOf('AppDeployFailed', { type: 'App', id: d.id })).filter((a) => !a.resolved).length, 0);
  // held: the next auto update pass does not scan the same tag again
  const n = (await runsOf('DeployApp', { type: 'App', id: d.id })).length;
  assert.ok((await v.run('RunAutoUpdates', {})).success);
  await sleep(2500);
  assert.equal((await runsOf('DeployApp', { type: 'App', id: d.id })).length, n, 'not tried again within the day');
  assert.ok((await v.read('GetScanPolicy', { app: d.id })).held);

  // Deploy anyway: Manage on the app (Execute is not enough), once
  const bobId = bob.id;
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: bobId },
    resource_target: { type: 'App', id: d.id },
    permission: 'Operate',
  });
  await assert.rejects(bob.execute('DeployApp', { app: d.id, anyway: blocked.id }), /403/);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: bobId },
    resource_target: { type: 'App', id: d.id },
    permission: 'Manage',
  });
  await v.write('UpdateApp', { app: d.id, config: { auto_update: false } });
  const started = await bob.execute<any>('DeployApp', { app: d.id, anyway: blocked.id });
  const anyway = await v.waitUpdate(started.id);
  assert.ok(anyway.success, v.logsOf(anyway));
  assert.equal(anyway.operator, bob.id);
  assert.match(
    v.logsOf(anyway),
    new RegExp(`${P}bob allowed .*sg/a:1\\.1\\.0 once, with CVE-2026-2001, CVE-2026-2002\\. Held-up run: ${blocked.id}`),
  );
  const inner = await v.read('GetRun', { id: JSON.parse(anyway.other_data).deploy_update });
  assert.ok(inner.success, v.logsOf(inner));
  assert.match(v.logsOf(inner), new RegExp(`Deployed anyway: ${P}bob allowed the run that was held up \\(${blocked.id}\\) once`));
  assert.equal(JSON.parse(inner.other_data).scan_allowed.blocked_update, blocked.id);
  assert.equal((await v.read('GetApp', { app: d.id })).config.service.image, `${A()}:1.1.0`);
  assert.equal((await containerOf(d.id)).image, `${A()}:1.1.0`);
  // once: the second is refused before a run starts (409), and no run is recorded for it
  const tries = (await runsOf('DeployApp', { type: 'App', id: d.id })).length;
  await assert.rejects(
    bob.execute<any>('DeployApp', { app: d.id, anyway: blocked.id }),
    new RegExp(`409.*${P}bob already deployed that run anyway \\(run ${anyway.id}\\)`),
  );
  // a run that was not held up is not one to deploy anyway
  await assert.rejects(v.execute('DeployApp', { app: d.id, anyway: first.id }), /404.*No run of .* held up by a scan with that id/);
  assert.equal((await runsOf('DeployApp', { type: 'App', id: d.id })).length, tries, 'no run recorded for a refused Deploy anyway');
  await until(
    'the alert resolved',
    async () => (await alertsOf('ImageUpdateBlocked', { type: 'App', id: d.id })).find((a) => a.id === alert.id && a.resolved),
    10_000,
  );
});

test('a signed CI deploy held up by "every deploy" leaves the image app as it was; Deploy anyway runs the CI\'s image and saves it', async () => {
  const SECRET = `${P}ci-secret`;
  const sign = (body: string, t = Math.floor(Date.now() / 1000)) =>
    `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;
  await v.write('UpdateScanPolicy', { policy: { block_at: 'CRITICAL', fixable_only: true, every_deploy: true, ignore: '' } });
  try {
    const d = await v.write('CreateApp', {
      name: `${P}ci`,
      config: {
        source: 'image',
        server_id: 'local',
        verify_s: 2,
        service: { image: `${A()}:1.0.0`, restart: 'no', stop_timeout_s: 1, command: 'sleep 3600' },
        webhook_secret: SECRET,
        deploy_on: { ci: true },
      },
    });
    made.apps.push(d.id);
    assert.ok((await v.run('DeployApp', { app: d.id })).success);
    const body = JSON.stringify({ image: '1.1.0' });
    const r = await fetch(`${v.url}/listener/custom/app/${d.id}/deploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-vigil-signature': sign(body) },
      body,
    });
    assert.ok(r.ok, `${r.status} ${await r.text()}`);
    const held = await until(
      'the held-up CI deploy',
      async () => {
        const u = (await runsOf('DeployApp', { type: 'App', id: d.id })).find((x) => x.status === 'Complete' && !x.success);
        return u ? v.read('GetRun', { id: u.id }) : null;
      },
      120_000,
    );
    assert.match(v.logsOf(held), /sg\/a:1\.1\.0 has 2 critical vulnerabilities with fixes .*the deploy did not run/);
    assert.deepEqual(JSON.parse(held.other_data).scan_blocked.rerun, {
      operation: 'DeployApp',
      params: { images: { app: `${A()}:1.1.0` } },
    });
    // nothing saved: the app still names what runs
    assert.equal((await v.read('GetApp', { app: d.id })).config.service.image, `${A()}:1.0.0`);
    assert.equal((await containerOf(d.id)).image, `${A()}:1.0.0`);
    // Deploy anyway replays the CI's image (the params Core recorded), and only then is it saved
    const anyway = await v.run('DeployApp', { app: d.id, anyway: held.id });
    assert.ok(anyway.success, v.logsOf(anyway));
    const inner = await v.read('GetRun', { id: JSON.parse(anyway.other_data).deploy_update });
    // the person who deployed it anyway moved it (the CI's image, recorded by the held-up run)
    assert.match(v.logsOf(inner), /app: .*sg\/a:1\.0\.0 → .*sg\/a:1\.1\.0/);
    assert.equal((await v.read('GetApp', { app: d.id })).config.service.image, `${A()}:1.1.0`);
    assert.equal((await containerOf(d.id)).image, `${A()}:1.1.0`);
    // an image a caller names is of the app's own repository only
    await assert.rejects(v.execute('DeployApp', { app: d.id, image: 'evil.example/a:1.0.0' }), /is not the image .* runs/);
  } finally {
    await v.write('UpdateScanPolicy', { policy: { block_at: 'CRITICAL', fixable_only: true, every_deploy: false, ignore: '' } });
  }
});

test("an app's own policy: severity, fixable only, an ignore list with an expiry, and every deploy", async () => {
  const compose = `services:\n  app:\n    image: ${B()}:1.0.0\n    command: sleep 3600\n`;
  const s = await v.write('CreateApp', {
    name: `${P}app`,
    config: { server_id: 'local', compose: compose, follow_tags: 'app=1.x', pull: false },
  });
  made.apps.push(s.id);
  assert.ok((await v.run('DeployApp', { app: s.id })).success);
  assert.deepEqual((await v.write('CheckAppForUpdate', { app: s.id })).services, ['app']);
  const image = async () =>
    (await v.read<any[]>('ListContainers', { server: 'local' })).find((c) => c.project === `${P}app` && c.service === 'app')?.image;
  const update = () => v.run('DeployApp', { app: s.id, services: ['app'], follow: ['app'] }, 120_000);

  // Core's policy (critical with a fix) lets 1.1.0 through: its critical has no fix. Its own (high or worse, fix or not) does not.
  await v.write('UpdateApp', { app: s.id, config: { scan_policy_own: true, scan_block_severity: 'HIGH', scan_fixable_only: false } });
  const eff = await v.read('GetScanPolicy', { app: s.id });
  assert.deepEqual([eff.own, eff.effective.block_at, eff.effective.fixable_only], [true, 'HIGH', false]);
  let u = await update();
  assert.equal(u.success, false);
  assert.match(
    v.logsOf(u),
    /sg\/b:1\.1\.0 has 2 high or critical vulnerabilities \(CVE-2026-3002, CVE-2026-3001\); the update was not applied\./,
  );
  assert.equal((await v.read('GetApp', { app: s.id })).config.compose, compose, 'the compose file keeps its tag');
  assert.equal(await image(), `${B()}:1.0.0`);
  assert.ok((await alertsOf('ImageUpdateBlocked', { type: 'App', id: s.id })).find((a) => !a.resolved));
  assert.equal((await alertsOf('AppDeployFailed', { type: 'App', id: s.id })).filter((a) => !a.resolved).length, 0);

  // fixable only: the critical without a fix no longer counts
  await v.write('UpdateApp', { app: s.id, config: { scan_fixable_only: true } });
  u = await update();
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /sg\/b:1\.1\.0 has 1 high vulnerability with a fix \(CVE-2026-3001\)/);

  // an ignore entry past its day counts again; a bad line is refused when saved
  await assert.rejects(v.write('UpdateApp', { app: s.id, config: { scan_ignore: 'CVE-2026-3001 someday' } }), /400.*not a date/);
  await v.write('UpdateApp', { app: s.id, config: { scan_ignore: 'CVE-2026-3001 exp:2020-01-31 # until the old release' } });
  u = await update();
  assert.equal(u.success, false, 'an expired ignore holds nothing');
  // one still in force lets it through, and the run says so
  await v.write('UpdateApp', { app: s.id, config: { scan_ignore: '# waiting on upstream\nCVE-2026-3001 exp:2099-12-31' } });
  assert.deepEqual(
    (await v.read('GetScanPolicy', { app: s.id })).entries.map((e: any) => [e.id, e.until, e.reason]),
    [['CVE-2026-3001', '2099-12-31', 'waiting on upstream']],
  );
  u = await update();
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /sg\/b:1\.1\.0: nothing breaks the vulnerability policy \(1 ignored by the policy\)/);
  assert.equal(await image(), `${B()}:1.1.0`);
  await until(
    'the alert resolved',
    async () => (await alertsOf('ImageUpdateBlocked', { type: 'App', id: s.id })).every((a) => a.resolved),
    10_000,
  );

  // updates only: a plain deploy is not scanned; every deploy: it is
  u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success && !u.logs.some((l: any) => l.stage === 'Scan'), v.logsOf(u));
  await v.write('UpdateApp', { app: s.id, config: { scan_every_deploy: true, scan_ignore: '' } });
  u = await v.run('DeployApp', { app: s.id }, 120_000);
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /sg\/b:1\.1\.0 has 1 high vulnerability with a fix \(CVE-2026-3001\); the deploy did not run\./);
  // an app's held-up run, deployed anyway (Manage on the app: the admin here), once
  const anyway = await v.run('DeployApp', { app: s.id, anyway: u.id }, 120_000);
  assert.ok(anyway.success, v.logsOf(anyway));
  assert.match(v.logsOf(anyway), new RegExp(`allowed .*sg/b:1\\.1\\.0 once, with CVE-2026-3001\\. Held-up run: ${u.id}`));
  assert.equal((await v.read('GetRun', { id: JSON.parse(anyway.other_data).deploy_update })).success, true);
  await assert.rejects(
    v.execute('DeployApp', { app: s.id, anyway: u.id }),
    /409.*already deployed that run anyway/,
    'once, refused before a run starts',
  );
  // the override off: Core's policy again (critical with a fix, updates only)
  await v.write('UpdateApp', { app: s.id, config: { scan_policy_own: false } });
  u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success && !u.logs.some((l: any) => l.stage === 'Scan'), v.logsOf(u));
  // the fields travel through a YAML export
  await v.write('UpdateApp', {
    app: s.id,
    config: { scan_policy_own: true, scan_block_severity: 'MEDIUM', scan_ignore: 'CVE-2026-9 exp:2099-01-01 # x' },
  });
  const yaml = (await v.read<any>('ExportResources', { targets: [{ type: 'App', id: s.id }] })).yaml as string;
  assert.match(yaml, /^ {2}scan_block_severity: MEDIUM$/m);
  // a ' #' in a value is quoted, so it stays the value's and is no comment
  assert.match(yaml, /^ {2}scan_ignore: (["'])CVE-2026-9 exp:2099-01-01 # x\1$/m);
});

test('findings ranked by severity, then a fix, then known exploited; KEV from the scan and a local list; CSV export', async () => {
  const u = await v.run('ScanImage', { server: 'local', image: `${C()}:1.0.0` }, 120_000);
  assert.ok(u.success, v.logsOf(u));
  const scan = await v.read('GetImageScan', { server: 'local', image: `${C()}:1.0.0` });
  assert.deepEqual(
    scan.findings.map((f: any) => [f.severity, f.id, !!f.fixed, !!f.kev]),
    [
      ['CRITICAL', 'CVE-2026-4004', false, false],
      ['HIGH', 'CVE-2026-4003', true, false],
      ['HIGH', 'CVE-2026-4002', false, true],
      ['MEDIUM', 'CVE-2026-4001', true, true],
    ],
  );
  assert.equal(scan.kev_list, 'local');
  const csv = await v.read('ExportImageScanCsv', { server: 'local', image: `${C()}:1.0.0` });
  assert.match(csv.filename, /sg_c_1\.0\.0-\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = csv.csv.trim().split('\r\n');
  assert.equal(lines[0], 'severity,id,known_exploited,package,installed,fixed_in,target,title,url');
  assert.equal(lines.length, 5);
  assert.match(lines[1], /^CRITICAL,CVE-2026-4004,,/);
  // a title a spreadsheet would run is written as text, quoted for its comma and quotes
  assert.ok(lines[2].includes(`"'=HYPERLINK(""x""), with a comma"`), lines[2]);
  assert.match(lines[3], /^HIGH,CVE-2026-4002,yes,/);
  // by id too, and only for those who may read the server
  assert.equal((await v.read('ExportImageScanCsv', { id: scan.id })).csv, csv.csv);
  const eve = await person(`${P}eve`);
  await assert.rejects(eve.read('ExportImageScanCsv', { id: scan.id }), /404|403/);
  assert.ok(localId);
});
