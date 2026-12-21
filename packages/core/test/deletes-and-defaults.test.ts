/**
 * What deletes leave behind and what an app does by default, against a real Core (its embedded agent on the dind at
 * tcp://127.0.0.1:23750):
 *   A deployment made with no network is on bridge (its ports published); ports on the host network are said in
 *     the deploy's log
 *   ListActivity filtered to a category's operations (Settings' latest changes read from Core)
 *   Deleting a build removes its folder; deleting a volume's last backup removes the volume's backup folder
 *   Uptime checks wait while an app was never deployed, and while it is stopped on purpose
 *   DestroyApp takes an app down by its project when its compose file no longer reads
 *   Recently viewed forgets a deleted resource
 *   An app rolls back on failure by default; DeleteVolumeBackup takes { backup } as RestoreVolume does; a list's
 *     counts take in the same runs as its latest runs (those of a since-deleted one too)
 * Every Docker object made here is named fxl-<run>-* (P) and removed at the end.
 *
 *   VIGIL_TEST_PORT_BASE=9212 VIGIL_TEST_PORT_COUNT=4 VIGIL_TEST_DATA_PREFIX=/tmp/vigil-fix-live/t- node --test packages/core/test/deletes-and-defaults.test.ts
 */
import { DIND } from './dind.ts';
import { resourceKey, type ResourceType } from '@vigil/shared';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function docker(...args: string[]): string {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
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
const SLEEPER = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
// its Docker names carry the run's tag (helpers.ts RUN): another run's suite on the same dind never meets them
const P = `fxl-${RUN}-`;
const VOL = `${P}vol`;

let v: Vigil;
let sid = '';
const made: { type: string; id: string }[] = [];
const cleanDocker = () => {
  for (const c of docker('ps', '-a', '--format', '{{.Names}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rm', '-f', c);
  for (const i of docker('images', '--format', '{{.Repository}}:{{.Tag}}')
    .split('\n')
    .filter((n) => n.startsWith(P)))
    docker('rmi', '-f', i);
  docker('volume', 'rm', '-f', VOL);
};

before(async () => {
  cleanDocker();
  v = await startCore({ port: 9212, env: { VIGIL_CARE_ONLY: P } });
  sid = (await v.read<any[]>('ListServers'))[0].id;
});
after(async () => {
  for (const m of made.reverse()) {
    if (m.type === 'App') await v.run('DestroyApp', { app: m.id }).catch(() => {});
    if (m.type === 'Deployment') await v.run('DestroyApp', { app: m.id }).catch(() => {});
    await v.write(`Delete${m.type}`, { [resourceKey(m.type as ResourceType)]: m.id }).catch(() => {});
  }
  cleanDocker();
  await v?.stop();
});

test('an app made with nothing said rolls back on failure', async () => {
  const s = await v.write('CreateApp', { name: `${P}defaults`, config: { server_id: 'local', compose: SLEEPER } });
  made.push({ type: 'App', id: s.id });
  assert.equal(s.config.rollback_on_failure, true);
});

test('ListActivity gives a category’s finished changes: named operations, or any whose name holds a word', async () => {
  await v.write('CreateSecret', { name: 'FXL_T_A', value: '1', is_secret: false });
  await v.write('SetSecrets', { changes: [{ name: 'FXL_T_A', value: '2' }] });
  const s = await v.write('CreateApp', { name: `${P}noise`, config: { server_id: 'local', compose: SLEEPER } });
  made.push({ type: 'App', id: s.id });
  const byWord = await v.read<any[]>('ListActivity', { operations_containing: ['Secret'], complete: true, limit: 20 });
  assert.ok(byWord.length >= 2);
  assert.ok(
    byWord.every((u) => u.operation.includes('Secret') && u.status === 'Complete'),
    byWord.map((u) => u.operation).join(','),
  );
  const named = await v.read<any[]>('ListActivity', { operations: ['SetSecrets'], limit: 20 });
  assert.deepEqual([...new Set(named.map((u) => u.operation))], ['SetSecrets']);
  // a word is a word, never a pattern
  assert.deepEqual(await v.read<any[]>('ListActivity', { operations_containing: ['%'], limit: 5 }), []);
  await v.write('DeleteSecret', { name: 'FXL_T_A' });
});

test('deleting a build removes its folder on the server it builds on', { timeout: 240_000 }, async () => {
  const b = await v.write('CreateBuild', { name: `${P}build`, config: { dockerfile: 'FROM busybox:1.37\nCMD ["true"]\n' } });
  const u = await v.run('RunBuild', { build: b.id }, 200_000);
  assert.ok(u.success, v.logsOf(u));
  const dir = join(v.dataDir, 'agent', 'builds', `${P}build`);
  assert.ok(existsSync(dir), `${dir} after the build`);
  await v.write('DeleteBuild', { build: b.id });
  assert.ok(!existsSync(dir), `${dir} after the delete`);
});

test(
  'F-10, F-20: DeleteVolumeBackup takes { backup }; the last backup of a volume takes its folder with it',
  { timeout: 180_000 },
  async () => {
    docker('volume', 'create', VOL);
    docker('run', '--rm', '-v', `${VOL}:/v`, 'busybox:1.37', 'sh', '-c', 'echo hi > /v/a');
    const backupsOf = () => v.read<any[]>('ListVolumeBackups', { server: sid, volume: VOL });
    for (let i = 0; i < 2; i++) {
      const u = await v.run('BackupVolume', { server: sid, volume: VOL });
      assert.ok(u.success, v.logsOf(u));
      await sleep(1100); // a backup's stamp is to the second
    }
    const folder = join(v.dataDir, 'agent', 'volume-backups', VOL);
    const [one, two] = await backupsOf();
    await v.write('DeleteVolumeBackup', { server: sid, backup: one.id });
    assert.ok(existsSync(folder), 'one backup left: the folder stays');
    await v.write('DeleteVolumeBackup', { server: sid, backup: two.id });
    assert.deepEqual(await backupsOf(), []);
    assert.ok(!existsSync(folder), `${folder} after its last backup went`);
  },
);

test(
  'F-13: checks wait while an app was never deployed and while it is stopped on purpose; no CheckFailing opens',
  { timeout: 240_000 },
  async () => {
    const checks = [{ name: 'web', kind: 'http', url: 'http://127.0.0.1:1/', interval_s: 5, timeout_s: 1, retries: 0 }];
    const s = await v.write('CreateApp', { name: `${P}chk`, config: { server_id: 'local', compose: SLEEPER, checks, verify_s: 0 } });
    made.push({ type: 'App', id: s.id });
    const list = () => v.read<any[]>('ListChecks', { app: s.id });
    const open = async () =>
      (await v.read<any[]>('ListAlerts', { query: { resolved: false, type: 'CheckFailing' } })).filter((a) => a.target.id === s.id);
    let c = (await list())[0];
    assert.equal(c.status, 'Held');
    assert.match(c.held, /has not been deployed yet/);
    await sleep(8000);
    assert.equal((await list())[0].last, undefined, 'nothing probed');
    assert.deepEqual(await open(), []);
    // deployed: it is probed (and fails: nothing answers at port 1)
    const d = await v.run('DeployApp', { app: s.id });
    assert.ok(d.success, v.logsOf(d));
    await until('the check to fail', async () => (await list())[0].status === 'Down', 30_000);
    await until('CheckFailing', async () => (await open()).length === 1, 15_000);
    // stopped on purpose: it waits, and what was open closes
    const st = await v.run('StopApp', { app: s.id });
    assert.ok(st.success, v.logsOf(st));
    await until('the check to wait', async () => (await list())[0].status === 'Held', 20_000);
    c = (await list())[0];
    assert.match(c.held, /stopped on purpose/);
    await until('CheckFailing to close', async () => (await open()).length === 0, 20_000);
    await sleep(7000);
    assert.deepEqual(await open(), [], 'it does not open again while stopped');
  },
);

test('DestroyApp takes an app down by its project when its compose file no longer reads', { timeout: 180_000 }, async () => {
  const s = await v.write('CreateApp', { name: `${P}broken`, config: { server_id: 'local', compose: SLEEPER, verify_s: 0 } });
  made.push({ type: 'App', id: s.id });
  const d = await v.run('DeployApp', { app: s.id });
  assert.ok(d.success, v.logsOf(d));
  const running = () => docker('ps', '-a', '--filter', `label=com.docker.compose.project=${P}broken`, '--format', '{{.Names}}');
  assert.ok(running().length > 0);
  await v.write('UpdateApp', { app: s.id, config: { compose: 'services:\n  app:\n    image: [busybox\n' } });
  const u = await v.run('DestroyApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  assert.ok(
    u.logs.some((l: any) => l.stage === 'Take down by project'),
    v.logsOf(u),
  );
  assert.equal(running(), '', 'its containers are gone');
});

test('recently viewed forgets a deleted resource', async () => {
  const p = await v.write('CreateWorkflow', { name: `${P}recent`, config: { steps: [] } });
  await v.write('NoteRecentlyViewed', { target: { type: 'Workflow', id: p.id } });
  const me = async () => ((await (await v.fetch('/auth/me')).json()) as { user: any }).user;
  assert.ok((await me()).recently_viewed.some((x: any) => x.id === p.id));
  await v.write('DeleteWorkflow', { workflow: p.id });
  const u = await me();
  assert.ok(!u.recently_viewed.some((x: any) => x.id === p.id));
  assert.ok(!(u.recents.Workflow ?? []).includes(p.id));
});

test('a list’s counts take in the runs its latest runs show, a since-deleted one’s too', async () => {
  const stage = { kind: 'call', name: 'Wait', call: 'Sleep', params: { duration_ms: 50 } };
  const keep = await v.write('CreateWorkflow', { name: `${P}keep`, config: { steps: [stage] } });
  const gone = await v.write('CreateWorkflow', { name: `${P}gone`, config: { steps: [stage] } });
  made.push({ type: 'Workflow', id: keep.id });
  for (const p of [keep, gone, gone]) assert.ok((await v.run('RunWorkflow', { workflow: p.id })).success);
  await v.write('DeleteWorkflow', { workflow: gone.id });
  const a = await v.read<any>('GetListActivity', { type: 'Workflow', recent: 20 });
  const day = a.recent.filter((r: any) => r.start_ts >= a.from && r.status === 'Complete');
  assert.ok(
    day.some((r: any) => r.target_id === gone.id),
    'the deleted one’s runs are among the latest',
  );
  assert.equal(a.counts.ok + a.counts.failed, day.length, JSON.stringify(a.counts));
  assert.ok(a.counts.today >= day.filter((r: any) => r.start_ts >= a.since).length);
});
