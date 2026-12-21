/**
 * Against a real Core (its embedded agent on the sandboxed dind) and a fake registry on this host (never a real one):
 *   - follow_tags on an app: a UI compose text and an app variable rewritten, then deployed;
 *   - an auto update held to its update windows: found, shown and alerted on outside them, deployed inside one;
 *   - the new fields through a YAML export and a sync;
 *   - a container's processes (Processes on the server), TagImage and CommitContainer (Manage on the server);
 *   - scheduled image scans and ImageVulnerabilities, with a stand-in scanner image (g1-fake-trivy: a busybox that
 *     prints a report it reads from its cache volume), never the real Trivy database;
 *   - autoheal: an unhealthy container restarted, one with vigil.autoheal=false left alone.
 * Every Docker object made here is named g1-<run>-* (P; or the fake registry's 127.0.0.1:PORT/g1/*) and removed at the end.
 *
 *   VIGIL_TEST_PORT_BASE=22200 VIGIL_TEST_PORT_COUNT=50 VIGIL_TEST_DATA_PREFIX=/tmp/vigil-g1- node --test --test-concurrency=1 packages/core/test/follow-tags.test.ts
 */
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseYamlDocs, yamlDocument } from '@vigil/shared/sync-format';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { fakeRegistry, type FakeRegistry } from './fake-registry.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function docker(args: string[], input?: string): string {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      timeout: 60_000,
      input,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    return `ERR ${(e as { stderr?: string }).stderr || (e as Error).message}`;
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

// its Docker names carry the run's tag (helpers.ts RUN): another run's suite on the same dind never meets them
const P = `g1-${RUN}-`;
const CACHE = `${P}trivy-cache`;
const SCANNER = `${P}fake-trivy:1`;
const VULN = JSON.stringify({
  Results: [
    {
      Target: 'g1',
      Vulnerabilities: [
        {
          VulnerabilityID: 'CVE-2026-0001',
          PkgName: 'libg1',
          InstalledVersion: '1.0',
          FixedVersion: '1.1',
          Severity: 'HIGH',
          Title: 'a fixable high one',
        },
        { VulnerabilityID: 'CVE-2026-0002', PkgName: 'libg1', InstalledVersion: '1.0', Severity: 'CRITICAL', Title: 'no fix yet' },
        {
          VulnerabilityID: 'CVE-2026-0003',
          PkgName: 'libg2',
          InstalledVersion: '2.0',
          FixedVersion: '2.1',
          Severity: 'LOW',
          Title: 'a low one',
        },
      ],
    },
  ],
});
const CLEAN = JSON.stringify({
  Results: [
    {
      Target: 'g1',
      Vulnerabilities: [
        { VulnerabilityID: 'CVE-2026-0003', PkgName: 'libg2', InstalledVersion: '2.0', FixedVersion: '2.1', Severity: 'LOW' },
      ],
    },
  ],
});
const writeReport = (json: string) =>
  docker(['run', '--rm', '-i', '-v', `${CACHE}:/c`, 'busybox:1.37', 'sh', '-c', 'cat > /c/report.json'], json);

let v: Vigil;
let reg: FakeRegistry;
let IMG = '';
let localId = '';
const made: { apps: string[]; images: string[]; containers: string[] } = { apps: [], images: [], containers: [] };

before(async () => {
  reg = await fakeRegistry({
    repos: { 'g1/app': ['1.9.0', '1.10.0', '1.10.1-rc1', '2.0.0', 'latest'] },
    private: { 'g1/secret': ['1.0.0', '1.1.0'] },
  });
  IMG = `${reg.host}/g1/app`;
  // the images the deploys run: busybox under the fake registry's names (the pull from dind fails, the local one runs)
  for (const t of ['1.9.0', '1.10.0', '1.10.1-rc1', '1.11.0']) {
    assert.doesNotMatch(docker(['tag', 'busybox:1.37', `${IMG}:${t}`]), /^ERR/);
    made.images.push(`${IMG}:${t}`);
  }
  // the stand-in scanner: answers --download-db-only and version, and prints the report in its cache
  const dir = mkdtempSync(join(tmpdir(), `${P}fake-trivy-`));
  const source = `${P}fake-trivy-src`;
  try {
    const script = join(dir, 'fake-trivy');
    writeFileSync(
      script,
      '#!/bin/sh\ncase "$1" in\n  version) echo \'{"Version":"0.0.0-g1","VulnerabilityDB":{"UpdatedAt":"2026-11-19T00:00:00Z"}}\';;\n  image) for a in "$@"; do [ "$a" = "--download-db-only" ] && exit 0; done; cat /root/.cache/trivy/report.json;;\nesac\n',
    );
    chmodSync(script, 0o755);
    docker(['rm', '-f', source]);
    assert.doesNotMatch(docker(['create', '--name', source, 'busybox:1.37', 'true']), /^ERR/);
    assert.doesNotMatch(docker(['cp', script, `${source}:/fake-trivy`]), /^ERR/);
    assert.doesNotMatch(docker(['commit', '--change', 'ENTRYPOINT ["/fake-trivy"]', '--change', 'CMD []', source, SCANNER]), /^ERR/);
  } finally {
    docker(['rm', '-f', source]);
    rmSync(dir, { recursive: true, force: true });
  }
  made.images.push(SCANNER);
  assert.doesNotMatch(docker(['volume', 'create', CACHE]), /^ERR/);
  assert.doesNotMatch(writeReport(VULN), /^ERR/);
  v = await startCore({
    // autoheal and the scheduled scans look only at this file's own containers (P): the dind is shared
    // the fake registry is a LAN registry an operator listed (private and plain http only when listed)
    env: {
      VIGIL_SCANNER_IMAGE: SCANNER,
      VIGIL_SCANNER_CACHE_VOLUME: CACHE,
      VIGIL_IMAGE_SCAN_EVERY_S: '3600',
      VIGIL_REGISTRY_CACHE_S: '1',
      VIGIL_RESOURCE_POLL_INTERVAL_S: '3600',
      VIGIL_CARE_ONLY: P,
      VIGIL_REGISTRY_ALLOW: reg.host,
    },
  });
  localId = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local').id;
});

after(async () => {
  // The registry is already listening if Docker setup or Core startup fails.
  try {
    for (const id of made.apps) {
      await v.run('DestroyApp', { app: id }).catch(() => {});
      await v.write('DeleteApp', { app: id }).catch(() => {});
    }
    if (localId) await v.write('UpdateServer', { server: localId, config: { scan_images: false, autoheal: false } }).catch(() => {});
  } finally {
    await reg?.close();
    await v?.stop();
    for (const c of made.containers) docker(['rm', '-f', c]);
    for (const i of made.images) docker(['rmi', i]);
    docker(['volume', 'rm', '-f', CACHE]);
  }
});

const alertsOf = (type: string, target: { type: string; id: string }) => v.read<any[]>('ListAlerts', { query: { type, target } });
/** the runs of an operation on the local server since a time, each read whole (with its logs) */
const runsSince = async (operation: string, since: number) => {
  const list = await v.read<any[]>('ListActivity', { operation, target: { type: 'Server', id: localId }, limit: 100 });
  return Promise.all(list.filter((x) => x.start_ts >= since).map((x) => v.read('GetRun', { id: x.id })));
};

// ------------------------------------------------------------------ apps
test('follow_tags on an image app: auto update waits out the delay, then sets its image to the newer tag and redeploys', async () => {
  const d = await v.write('CreateApp', {
    name: `${P}follow-img`,
    config: {
      source: 'image',
      server_id: 'local',
      follow_tags: '*=1.x',
      pull: false,
      service: { image: `${IMG}:1.10.0`, command: 'sleep 3600' },
    },
  });
  made.apps.push(d.id);
  const first = await v.run('DeployApp', { app: d.id });
  assert.ok(first.success, v.logsOf(first));
  reg.repos['g1/app'].push('1.11.0');
  // the tag list Core keeps a moment (VIGIL_REGISTRY_CACHE_S=1)
  await sleep(1100);
  await v.write('UpdateApp', { app: d.id, config: { auto_update: true, auto_update_delay_minutes: 60 } });
  assert.ok((await v.run('RunAutoUpdates', {})).success);
  const cur = await until('the new tag to be detected', async () => {
    const current = await v.read('GetApp', { app: d.id });
    return current.info.tag_updates?.[0]?.to === '1.11.0' ? current : null;
  });
  assert.equal(cur.info.tag_updates?.[0]?.to, '1.11.0', JSON.stringify(cur.info.tag_updates));
  assert.equal(cur.config.service.image, `${IMG}:1.10.0`, 'the delay holds it');
  await v.write('UpdateApp', { app: d.id, config: { auto_update_delay_minutes: 0 } });
  assert.ok((await v.run('RunAutoUpdates', {})).success);
  // The new image is written before the rollout. The first deployment's timestamp
  // is already set, so wait for a later successful deployment before checking its alert.
  const before = cur.info.last_deployed_at;
  assert.ok(before);
  await until(
    'the auto update to finish',
    async () => {
      const x = await v.read('GetApp', { app: d.id });
      return x.config.service.image === `${IMG}:1.11.0` && x.info.last_deployed_at > before;
    },
    60_000,
  );
  await until('AppAutoUpdated', async () => (await alertsOf('AppAutoUpdated', { type: 'App', id: d.id }))[0], 20_000);
  await v.write('UpdateApp', { app: d.id, config: { auto_update: false } });
  await v.run('DestroyApp', { app: d.id }).catch(() => {});
});

test('an auto update held to its windows: outside them the newer tag is found, shown and alerted on, and waits; inside one it deploys', async () => {
  const d = await v.write('CreateApp', {
    name: `${P}window`,
    config: {
      source: 'image',
      server_id: 'local',
      follow_tags: '*=1.x',
      pull: false,
      service: { image: `${IMG}:1.10.0`, command: 'sleep 3600' },
    },
  });
  made.apps.push(d.id);
  const first = await v.run('DeployApp', { app: d.id });
  assert.ok(first.success, v.logsOf(first));
  if (!reg.repos['g1/app'].includes('1.11.0')) reg.repos['g1/app'].push('1.11.0');
  await sleep(1100);
  // a window that opens in six hours (UTC), for half an hour
  const at = (ms: number) => new Date(Date.now() + ms);
  const win = (t: Date, duration_minutes: number) => ({
    name: 'nightly',
    schedule_type: 'Daily',
    hour: t.getUTCHours(),
    minute: t.getUTCMinutes(),
    duration_minutes,
    timezone: 'UTC',
    enabled: true,
  });
  const later = at(6 * 3600_000);
  await v.write('UpdateApp', { app: d.id, config: { auto_update: true, auto_update_windows: [win(later, 30)] } });
  assert.ok((await v.run('RunAutoUpdates', {})).success);
  let cur = await until('the update found', async () => {
    const x = await v.read('GetApp', { app: d.id });
    return x.info.update_waits_for_window ? x : null;
  });
  assert.equal(cur.info.tag_updates?.[0]?.to, '1.11.0', 'the newer tag is found');
  assert.equal(cur.config.service.image, `${IMG}:1.10.0`, 'and waits for the window');
  assert.equal(Math.floor(cur.info.next_window_at / 60_000), Math.floor(later.getTime() / 60_000), 'when the next window opens');
  // alerted on, as for an app that does not update itself, and said to wait for its window
  const alert = await until(
    'AppImageUpdateAvailable',
    async () => (await alertsOf('AppImageUpdateAvailable', { type: 'App', id: d.id }))[0],
    20_000,
  );
  assert.equal(alert.data.window, true, JSON.stringify(alert.data));
  assert.equal((await alertsOf('AppAutoUpdated', { type: 'App', id: d.id })).length, 0);
  // a window open now (it opened five minutes ago, for an hour): the update deploys
  await v.write('UpdateApp', { app: d.id, config: { auto_update_windows: [win(at(-5 * 60_000), 60)] } });
  assert.ok((await v.run('RunAutoUpdates', {})).success);
  cur = await until(
    'the auto update in its window',
    async () => {
      const x = await v.read('GetApp', { app: d.id });
      return x.config.service.image === `${IMG}:1.11.0` ? x : null;
    },
    60_000,
  );
  cur = await until('the wait said no more', async () => {
    const x = await v.read('GetApp', { app: d.id });
    return x.info.update_waits_for_window ? null : x;
  });
  assert.equal(cur.info.next_window_at, undefined);
  await v.write('UpdateApp', { app: d.id, config: { auto_update: false } });
  await v.run('DestroyApp', { app: d.id }).catch(() => {});
});

test('follow_tags on an app: a UI compose text and an app variable get the new tag, then deploy', async () => {
  const compose = `services:\n  app:\n    # pinned by hand\n    image: ${IMG}:1.9.0\n    command: sleep 3600\n  var:\n    image: ${IMG}:\${G1_VAR_TAG}\n    command: sleep 3600\n`;
  const s = await v.write('CreateApp', {
    name: `${P}follow-app`,
    config: { server_id: 'local', compose: compose, environment: 'G1_VAR_TAG=1.9.0\n', follow_tags: 'app=1.x\nvar=1.10.x', pull: false },
  });
  made.apps.push(s.id);
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  const services = (await v.write('CheckAppForUpdate', { app: s.id })).services.sort();
  assert.deepEqual(services, ['app', 'var']);
  const item = (await v.read<any[]>('ListApps')).find((x) => x.id === s.id);
  const tags = Object.fromEntries(item.info.tag_updates.map((t: any) => [t.service, t]));
  assert.deepEqual([tags.app.from, tags.app.to, tags.app.apply], ['1.9.0', '1.11.0', 'compose']);
  assert.deepEqual([tags.var.from, tags.var.to, tags.var.apply, tags.var.variable], ['1.9.0', '1.10.0', 'env', 'G1_VAR_TAG']);
  // only the tags found, only for those services
  const bad = await v.run('DeployApp', { app: s.id, follow: ['nope'] });
  assert.equal(bad.success, false);
  assert.match(v.logsOf(bad), /nope has no newer tag Vigil can set/);
  const d = await v.run('DeployApp', { app: s.id, services: ['app', 'var'], follow: ['app', 'var'] });
  assert.ok(d.success, v.logsOf(d));
  assert.match(v.logsOf(d), /app: 1\.9\.0 → 1\.11\.0 in the compose file/);
  const cfg = (await v.read('GetApp', { app: s.id })).config;
  assert.equal(cfg.compose, compose.replace(`${IMG}:1.9.0`, `${IMG}:1.11.0`), 'only the tag changed; the comment stays');
  assert.equal(cfg.environment, 'G1_VAR_TAG=1.10.0\n');
  const images = (await v.read<any[]>('ListContainers', { server: 'local' }))
    .filter((c) => c.project === `${P}follow-app`)
    .map((c) => `${c.service}=${c.image}`)
    .sort();
  assert.deepEqual(images, [`app=${IMG}:1.11.0`, `var=${IMG}:1.10.0`]);
  await assert.rejects(v.write('UpdateApp', { app: s.id, config: { follow_tags: 'app=whenever' } }), /400.*not a rule/);
});

test('the new fields travel through a YAML export and a sync', async () => {
  const d = await v.write('CreateApp', {
    name: `${P}follow`,
    config: { source: 'image', server_id: 'local', follow_tags: '*=1.x', service: { image: `${IMG}:1.9.0` } },
  });
  made.apps.push(d.id);
  const s = (await v.read<any[]>('ListApps')).find((x) => x.name === `${P}follow-app`);
  await v.write('UpdateServer', { server: localId, config: { scan_alert_severity: 'CRITICAL', autoheal_after_s: 300 } });
  const { yaml } = await v.read('ExportResources', {
    targets: [
      { type: 'App', id: d.id },
      { type: 'App', id: s.id },
      { type: 'Server', id: localId },
    ],
  });
  assert.match(yaml, /^ {2}follow_tags: "\*=1\.x"$/m);
  assert.match(yaml, /^ {2}follow_tags: \|-?\n {4}app=1\.x\n {4}var=1\.10\.x$/m);
  assert.match(yaml, /^ {2}scan_alert_severity: CRITICAL$/m);
  assert.match(yaml, /^ {2}autoheal_after_s: 300$/m);
  // the image app's document (its image written alone), renamed and without its checks, read back by a sync
  const doc = parseYamlDocs(yaml)
    .docs.map((x) => x.toJS() as any)
    .find((x) => x.kind === 'App' && x.name === `${P}follow`)!;
  assert.equal(doc.config.image, `${IMG}:1.9.0`, 'the shorthand: image alone');
  delete doc.config.checks;
  const copy = yamlDocument({ ...doc, name: `${P}follow-copy` });
  const sync = await v.write('CreateBlueprint', { name: `${P}sync`, config: { script_steps: true, file_contents: copy } });
  const run = await v.run('ApplyBlueprint', { blueprint: sync.id });
  assert.ok(run.success, v.logsOf(run));
  const c = await v.read('GetApp', { app: `${P}follow-copy` });
  made.apps.push(c.id);
  assert.equal(c.config.follow_tags, '*=1.x');
  assert.equal(c.config.source, 'image');
  assert.equal(c.config.service.image, `${IMG}:1.9.0`);
  await v.write('DeleteBlueprint', { blueprint: sync.id }).catch(() => {});
  await v.write('UpdateServer', { server: localId, config: { scan_alert_severity: 'HIGH', autoheal_after_s: 120 } });
});

// ------------------------------------------------------------------ processes, tag, commit
test('a container: its processes need Processes on the server; Add a tag and Save as an image need Manage', async () => {
  // the image app of the test above, running: its container named as the app
  const d = (await v.read<any[]>('ListApps')).find((x) => x.name === `${P}follow`);
  const name = `${P}follow`;
  await v.write('UpdateApp', {
    app: d.id,
    config: { pull: false, service: { image: `${IMG}:1.9.0`, container_name: name, command: 'sleep 3600' } },
  });
  const up = await v.run('DeployApp', { app: d.id });
  assert.ok(up.success, v.logsOf(up));
  const procs = await v.read<any[]>('ListContainerProcesses', { server: 'local', container: name });
  assert.ok(
    procs.some((p) => p.cmd.join(' ') === 'sleep 3600'),
    JSON.stringify(procs),
  );
  assert.ok(procs.every((p) => Number.isInteger(p.pid)));
  await assert.rejects(v.read('ListContainerProcesses', { server: 'local', container: 'x;rm -rf /' }), /400/);
  // a reader without Processes, an executor without Write
  await v.as(`${P}ann`, `${P}ann-password`);
  const ann = (await v.read<any[]>('ListUsers')).find((x) => x.username === `${P}ann`);
  await v.write('UpdateUserCreateRights', { user: ann.id, enabled: true });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: ann.id },
    resource_target: { type: 'Server', id: localId },
    permission: { level: 'Operate', specific: ['Logs'] },
  });
  const as = await v.as(`${P}ann`, `${P}ann-password`);
  await assert.rejects(as.read('ListContainerProcesses', { server: 'local', container: name }), /403/);
  // refused before a run starts
  await assert.rejects(as.execute('TagImage', { server: 'local', image: `${IMG}:1.9.0`, target: `${P}tagged:1` }), /403/);
  assert.ok(docker(['image', 'inspect', `${P}tagged:1`]).startsWith('ERR'), 'nothing was tagged');
  // strict references, no shell
  for (const target of ['g1 x:1', 'g1:$(id)', 'G1:UPPER', '-g1:1', 'g1@sha256:abc']) {
    const bad = await v.run('TagImage', { server: 'local', image: `${IMG}:1.9.0`, target });
    assert.equal(bad.success, false, target);
    assert.match(v.logsOf(bad), /name:tag Docker accepts/, target);
  }
  const t = await v.run('TagImage', { server: 'local', image: `${IMG}:1.9.0`, target: `${P}tagged:1` });
  assert.ok(t.success, v.logsOf(t));
  made.images.push(`${P}tagged:1`);
  assert.ok(!docker(['image', 'inspect', `${P}tagged:1`]).startsWith('ERR'));
  const cm = await v.run('CommitContainer', { server: 'local', container: name, target: `${P}saved:snap` });
  assert.ok(cm.success, v.logsOf(cm));
  made.images.push(`${P}saved:snap`);
  assert.match(v.logsOf(cm), new RegExp(`${P}follow saved as ${P}saved:snap`));
  assert.ok(!docker(['image', 'inspect', `${P}saved:snap`]).startsWith('ERR'));
  await assert.rejects(as.execute('CommitContainer', { server: 'local', container: name, target: `${P}saved:2` }), /403/);
});

// ------------------------------------------------------------------ scheduled scans
test('scheduled scans: the images in use are scanned, fixable findings at the severity open ImageVulnerabilities, a clean scan resolves it', async () => {
  docker(['rm', '-f', `${P}scan-target`]);
  assert.ok(!docker(['run', '-d', '--name', `${P}scan-target`, 'busybox:1.37', 'sleep', '3600']).startsWith('ERR'));
  made.containers.push(`${P}scan-target`);
  await sleep(3000);
  await v.write('UpdateServer', { server: localId, config: { scan_images: true, scan_alert_severity: 'HIGH' } });
  // busybox runs under several names here (the fake registry's too): one scan for the image, under one of them
  const busybox = docker(['image', 'inspect', 'busybox:1.37', '--format', '{{.Id}}']);
  const alert = await until(
    'ImageVulnerabilities on busybox',
    async () => {
      for (const a of await alertsOf('ImageVulnerabilities', { type: 'Server', id: localId })) {
        if (a.resolved) continue;
        const scan = await v.read('GetImageScan', { id: a.data.scan_id }).catch(() => null);
        if (scan?.image_id === busybox) return a;
      }
      return null;
    },
    300_000,
    2000,
  );
  assert.equal(alert.level, 'Warning', 'a fixable high one; the critical one has no fix');
  assert.equal(alert.data.fixable, 1);
  assert.deepEqual(alert.data.counts, { HIGH: 1 });
  assert.equal(alert.title, `1 fixable high or worse vulnerability in ${alert.data.image} on local`);
  const scheduled = (await runsSince('ScanImage', 0)).filter((u: any) => JSON.parse(u.other_data ?? '{}').parent === 'scheduled-scan');
  assert.ok(scheduled.length >= 1, 'the scan was a scheduled one');
  // a later scan that is clean (the low one does not count) resolves it
  assert.ok(!writeReport(CLEAN).startsWith('ERR'));
  const scan = await until(
    'a scan by hand between the scheduled ones',
    async () => {
      try {
        return await v.run('ScanImage', { server: 'local', image: alert.data.image }, 300_000);
      } catch (e) {
        if (/409/.test((e as Error).message)) return null;
        throw e;
      }
    },
    300_000,
    250,
  );
  assert.ok(scan.success, v.logsOf(scan));
  const closed = await until(
    'resolved',
    async () => (await alertsOf('ImageVulnerabilities', { type: 'Server', id: localId })).find((a) => a.id === alert.id && a.resolved),
    20_000,
  );
  assert.match(closed.title, /has no fixable high or worse vulnerabilities now/);
  await v.write('UpdateServer', { server: localId, config: { scan_images: false } });
  await until(
    'the pass to stop',
    async () => !(await v.read<any[]>('ListServers')).find((s) => s.id === localId)?.busy?.scanning,
    300_000,
    2000,
  ).catch(() => {});
});

// ------------------------------------------------------------------ autoheal
test('autoheal: an unhealthy container is restarted (a run that says why), one labelled vigil.autoheal=false is not', async () => {
  // other streams share this dind: this Core's autoheal looks only at this run's P containers (VIGIL_CARE_ONLY)
  for (const [name, label] of [
    [`${P}sick`, []],
    [`${P}sick-kept`, ['--label', 'vigil.autoheal=false']],
  ] as const) {
    docker(['rm', '-f', name]);
    assert.ok(
      !docker([
        'run',
        '-d',
        '--name',
        name,
        ...label,
        '--health-cmd',
        'false',
        '--health-interval',
        '1s',
        '--health-retries',
        '1',
        'busybox:1.37',
        'sleep',
        '3600',
      ]).startsWith('ERR'),
    );
    made.containers.push(name);
  }
  await until(
    'both unhealthy',
    () =>
      docker(['ps', '--filter', 'health=unhealthy', '--filter', `name=${P}sick`, '--format', '{{.Names}}'])
        .split('\n')
        .filter(Boolean).length === 2,
    60_000,
    1000,
  );
  const started = Date.now();
  await v.write('UpdateServer', { server: localId, config: { autoheal: true, autoheal_after_s: 10, autoheal_max_per_hour: 1 } });
  try {
    const full = await until(
      'the restart',
      async () =>
        (await runsSince('RestartContainer', started)).find((x: any) => x.status === 'Complete' && v.logsOf(x).includes(`${P}sick `)) ??
        null,
      90_000,
      1000,
    );
    assert.ok(full.success, v.logsOf(full));
    assert.match(v.logsOf(full), new RegExp(`Vigil restarted ${P}sick after 10 s unhealthy \\(1 of at most 1 this hour\\)`));
    assert.equal(JSON.parse(full.other_data ?? '{}').parent, 'autoheal');
    // the labelled one was left alone, and the capped one is not restarted again
    await sleep(15_000);
    const mine = await runsSince('RestartContainer', started);
    assert.ok(!mine.some((x: any) => v.logsOf(x).includes(`${P}sick-kept`)), 'vigil.autoheal=false');
    assert.equal(mine.filter((x: any) => v.logsOf(x).includes(`${P}sick `)).length, 1, 'at most one an hour');
  } finally {
    await v.write('UpdateServer', { server: localId, config: { autoheal: false } });
  }
});
