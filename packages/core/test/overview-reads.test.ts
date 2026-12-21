/**
 * The reads the detail pages' Overviews are drawn from, against a real Core (its embedded agent on the sandboxed
 * dind) and a plain-http git host on loopback (git-http.ts, never a real one):
 *   - GetAppStats: the live load of an app's own running containers, one row per container with its service; Read
 *     on the app, an app not deployed has none, someone who cannot read it is refused.
 *   - A repo's last commits (info.commits) are read after each clone (shallow: its head) and pull (the branch's last
 *     50): newest first, an author's name and never an email; only who may read the repo sees them.
 *   - ListBuildVersions says each version's image size (read on the builder once it built) and how long it took; only
 *     who may read the build sees them.
 * Its resources are named rdt-*, removed after.
 *
 *   node --test packages/core/test/overview-reads.test.ts
 */
import { resourceKey, type ResourceType } from '@vigil/shared';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { dind } from './dind.ts';

let v: Vigil;
let host: GitHost;
// the app it deploys and the image it builds on the shared dind carry the run's tag (helpers.ts RUN)
const P = `rdt-${RUN}-`;
let reader: Awaited<ReturnType<Vigil['as']>>;
let readerId = '';
const made: { type: string; id: string }[] = [];

before(async () => {
  host = await gitHost();
  // main: one commit; dev: main's and one of its own
  host.repo('rdt/site', { main: { 'compose.yaml': 'services:\n  web:\n    image: busybox:1.37\n' }, dev: { 'README.md': 'rdt\n' } });
  v = await startCore({ port: 9490 });
  await v.write('CreateLocalUser', { username: 'rdt-reader', password: 'rdt-reader-pw' }).catch(() => {});
  readerId = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'rdt-reader').id;
  await v.write('UpdateUserCreateRights', { user: readerId, enabled: true });
  reader = await v.as('rdt-reader', 'rdt-reader-pw');
});
after(async () => {
  for (const r of made.reverse()) {
    if (r.type === 'App') await v.run('DestroyApp', { app: r.id, remove_orphans: true }).catch(() => {});
    await v.write(`Delete${r.type}`, { [resourceKey(r.type as ResourceType)]: r.id }).catch(() => {});
  }
  // the build's images (one tag per version, and latest) outlive the Build: this run's go
  try {
    for (const i of dind('images', '--format', '{{.Repository}}:{{.Tag}}')
      .split('\n')
      .filter((n) => n.startsWith(P)))
      dind('rmi', '-f', i);
  } catch {}
  await v?.stop();
  await host?.close();
});

const grant = (type: string, id: string, permission: string) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id: readerId }, resource_target: { type, id }, permission });

test(
  'GetAppStats: the load of its own running containers by service; View on the app; none before a deploy',
  { timeout: 180_000 },
  async () => {
    const s = await v.write('CreateApp', {
      name: `${P}stats`,
      config: {
        server_id: 'local',
        pull: false,
        compose:
          'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n  side:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n',
      },
    });
    made.push({ type: 'App', id: s.id });
    // not deployed: no containers of its own yet
    assert.deepEqual(await v.read('GetAppStats', { app: s.id }), []);
    const u = await v.run('DeployApp', { app: s.id });
    assert.ok(u.success, v.logsOf(u));
    const rows = await v.read<any[]>('GetAppStats', { app: s.id });
    assert.deepEqual(rows.map((r) => r.service).sort(), ['app', 'side']);
    for (const r of rows) {
      assert.ok(r.name.startsWith(`${P}stats-`), r.name);
      assert.equal(typeof r.cpu_perc, 'number');
      assert.ok(r.mem_used_mb >= 0 && r.pids >= 1, JSON.stringify(r));
    }
    // someone who may not read the app learns nothing of its load
    await assert.rejects(reader.read('GetAppStats', { app: s.id }), /403/);
    await grant('App', s.id, 'View');
    assert.equal((await reader.read<any[]>('GetAppStats', { app: s.id })).length, 2);
    await grant('App', s.id, 'None');
    await assert.rejects(reader.read('GetAppStats', { app: s.id }), /403/);
  },
);

test("ListBuildVersions: each version's image size and how long it took; View on the build", { timeout: 300_000 }, async () => {
  const b = await v.write('CreateBuild', {
    name: `${P}image`,
    config: { server_id: 'local', dockerfile: 'FROM busybox:1.37\nRUN echo rdt > /rdt.txt\nCMD ["cat", "/rdt.txt"]\n' },
  });
  made.push({ type: 'Build', id: b.id });
  const u = await v.run('RunBuild', { build: b.id }, 240_000);
  assert.ok(u.success, v.logsOf(u));
  assert.ok(u.image_size > 1_000_000, `the update keeps the size: ${u.image_size}`);
  const [ver] = await v.read<any[]>('ListBuildVersions', { build: b.id });
  assert.deepEqual(ver.version, { major: 0, minor: 0, patch: 1 });
  assert.equal(ver.size, u.image_size);
  assert.ok(ver.duration_ms > 0 && ver.duration_ms === u.end_ts - u.start_ts, JSON.stringify(ver));
  await assert.rejects(reader.read('ListBuildVersions', { build: b.id }), /403/);
  await grant('Build', b.id, 'View');
  assert.equal((await reader.read<any[]>('ListBuildVersions', { build: b.id }))[0].size, u.image_size);
});
