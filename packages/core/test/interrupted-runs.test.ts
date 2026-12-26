/**
 * What a stop of Core cuts off ends as any failed run does: its steps closed, its alert, the workflows that react to it,
 * its commits' status, each once; many at once start their workflows one after another, and one that reacts by
 * deploying never goes round. A disk that is full keeps Core neither from running nor from starting. A real Core on the
 * dind, stopped and started again on its data dir; names carry the run's tag.
 *
 *   node --test packages/core/test/interrupted-runs.test.ts
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { dind } from './dind.ts';
import { fullDiskEnv } from './full-disk.ts';
import { RUN, startCore, testDataDir, type Vigil } from './helpers.ts';

const P = `cut-${RUN}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => Promise<T> | T, ms = 45_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await sleep(200)) {
    const x = await f();
    if (x) return x;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
}
const dataDir = testDataDir(0);
const FULL = join(dataDir, '..', `${P}-disk-is-full`);
const start = () => startCore({ keep: true, dataDir, env: fullDiskEnv(FULL) });
let v: Vigil;
const apps: string[] = [];
before(async () => {
  v = await start();
});
after(async () => {
  rmSync(FULL, { force: true });
  await v?.stop();
  for (const name of apps)
    try {
      dind('compose', '-p', name, 'down', '-t', '0', '--remove-orphans');
    } catch {}
  try {
    // the helper of the backup that was cut off reads on
    for (const id of dind('ps', '-aq', '--filter', `volume=${P}-vol`).split('\n').filter(Boolean)) dind('rm', '-f', id);
    dind('volume', 'rm', '-f', `${P}-vol`);
  } catch {}
  rmSync(dataDir, { recursive: true, force: true });
});
async function end(signal: NodeJS.Signals) {
  if (v.proc.exitCode !== null || v.proc.signalCode !== null) return;
  const gone = new Promise((r) => v.proc.once('exit', r));
  v.proc.kill(signal);
  await gone;
}
/** an app whose deploy waits in Verify for a health check that never passes */
async function stuckApp(name: string, more: object = {}) {
  apps.push(`${P}-${name}`);
  const compose = `services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    stop_grace_period: 0s\n    healthcheck: { test: ["CMD", "false"], interval: 1s, retries: 1000 }\n`;
  return (await v.write('CreateApp', { name: `${P}-${name}`, config: { server_id: 'local', compose, verify_s: 300, ...more } }))
    .id as string;
}
const verifying = (id: string) =>
  until('Verify', async () => (await v.read('GetRun', { id })).logs.some((l: any) => l.stage === 'Verify'), 60_000);
const runsOf = async (operation: string, target: string) =>
  (await v.read<any[]>('ListActivity', { operation, limit: 500 })).filter((r) => r.target.id === target);
const alertsOf = async (type: string, id: string) =>
  (await v.read<any[]>('ListAlerts', { query: { type } })).filter((a) => a.target.id === id);
const flow = async (name: string, config: object) => (await v.write('CreateWorkflow', { name: `${P}-${name}`, config })).id as string;
/** a script that never ends by itself, and does once nobody reads what it prints (its Core was killed) */
const GOES_ON = "for (;;) { log('on'); await new Promise((r) => setTimeout(r, 100)); }";
const nap = (ms: number, name = 'nap') => ({ kind: 'call', name, call: 'Sleep', params: { duration_ms: ms } });

test('a deploy and a workflow cut off close whole, alert once and start the workflows that react', { timeout: 180_000 }, async () => {
  const app = await stuckApp('one');
  const long = await flow('long', {
    steps: [
      nap(1, 'first'),
      {
        kind: 'parallel',
        name: 'both',
        steps: [{ kind: 'script', name: 'script', source: GOES_ON }, nap(1)],
      },
      nap(1, 'after'),
    ],
  });
  // reacts to a failed deploy by deploying the same app again
  const again = await flow('again', {
    steps: [{ kind: 'call', name: 'deploy', call: 'DeployApp', params: { app } }],
    events: [{ on: 'deploy_failed', names: `${P}-one` }],
  });
  const deploy = (await v.execute('DeployApp', { app })).id;
  const run = (await v.execute('RunWorkflow', { workflow: long })).id;
  await verifying(deploy);
  await until('the script', async () => (await v.read('GetRun', { id: run })).logs.some((l: any) => l.stage === 'nap'));
  await sleep(1000);
  await end('SIGKILL');
  v = await start();

  const cut = await v.read('GetRun', { id: deploy });
  assert.deepEqual([cut.status, cut.success], ['Complete', false]);
  assert.ok(
    cut.logs.every((l: any) => l.end_ts),
    'no step of it still runs',
  );
  assert.equal(cut.logs.find((l: any) => l.stage === 'Verify').success, false);
  assert.equal(cut.logs.at(-1).code, 'err.run.deployInterrupted');
  const steps = JSON.parse((await v.read('GetRun', { id: run })).other_data).workflow.steps;
  assert.deepEqual(
    steps.map((s: any) => s.status),
    ['ok', 'failed', 'notrun'],
  );
  assert.deepEqual(
    steps[1].children.map((s: any) => s.status),
    ['failed', 'ok'],
  );
  assert.equal(steps[1].error_said.code, 'err.run.interrupted');

  const alert = await until('its alert', async () => (await alertsOf('AppDeployFailed', app))[0]);
  assert.equal(alert.data.run_id, deploy);
  assert.match(alert.body, /Core restarted during this deploy: the new release was neither checked nor rolled back/);
  assert.match(alert.words.de.body, /weder geprüft noch zurückgerollt/);
  const failed = await until('the workflow’s alert', async () => (await alertsOf('WorkflowFailed', long))[0]);
  assert.match(failed.words.de.body, /währenddessen neu gestartet/);

  // the reaction's own deploy is cut off too: it does not react to itself
  const second = await until('the reaction', async () =>
    (await runsOf('DeployApp', app)).find((r) => r.id !== deploy && r.status !== 'Complete'),
  );
  await verifying(second.id);
  await end('SIGKILL');
  v = await start();
  await until('the second run’s alert', async () => (await alertsOf('AppDeployFailed', app)).some((a) => a.data.run_id === second.id));
  await sleep(3000);
  assert.equal((await runsOf('RunWorkflow', again)).length, 1);
  assert.equal((await runsOf('DeployApp', app)).length, 2);
  assert.equal((await alertsOf('WorkflowFailed', long)).length, 1);

  // and nothing is said a second time at another start
  await v.stop();
  v = await start();
  await sleep(7000);
  assert.equal((await runsOf('RunWorkflow', again)).length, 1);
  assert.equal((await alertsOf('WorkflowFailed', long)).length, 1);
  assert.equal((await alertsOf('WorkflowFailed', again)).length, 1);
});

test('a script’s file, its secrets filled in, does not outlive its Core', { timeout: 60_000 }, async () => {
  const workflow = await flow('file', {
    steps: [{ kind: 'script', name: 'script', source: GOES_ON }],
  });
  const files = () => readdirSync(join(dataDir, 'workflows')).filter((f) => f.endsWith('.mts'));
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    await v.execute('RunWorkflow', { workflow });
    await until('its file', () => files().length);
    await end(signal);
    // stopped, Core takes it along; killed, the next one does
    assert.equal(files().length, signal === 'SIGTERM' ? 0 : 1, signal);
    v = await start();
    assert.deepEqual(files(), []);
  }
});

test('many deploys cut off at once start their workflow one after another', { timeout: 180_000 }, async () => {
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push(await stuckApp(`many${i}`));
  const react = await flow('react', { steps: [nap(1500)], events: [{ on: 'deploy_failed', names: `${P}-many*` }] });
  const deploys = await Promise.all(ids.map(async (app) => (await v.execute('DeployApp', { app })).id));
  await Promise.all(deploys.map(verifying));
  await end('SIGKILL');
  v = await start();
  let runs: any[] = [];
  await until('all four reactions', async () => {
    runs = await runsOf('RunWorkflow', react);
    return runs.length === 4 && runs.every((r) => r.status === 'Complete');
  });
  runs.sort((a, b) => a.start_ts - b.start_ts);
  for (let i = 1; i < 4; i++) assert.ok(runs[i].start_ts >= runs[i - 1].end_ts, 'one began while another ran');
  for (const id of ids) assert.equal((await alertsOf('AppDeployFailed', id)).length, 1);
});

test('a workflow that waits its turn looks again, and waits through another restart', { timeout: 120_000 }, async () => {
  const dir = testDataDir(0);
  // no Docker: the runs are left in the store as a killed Core leaves them
  const again = () => startCore({ keep: true, dataDir: dir, env: { VIGIL_LOCAL_AGENT: 'false' } });
  let c = await again();
  const restart = async (between = () => {}) => {
    await c.stop();
    between();
    c = await again();
  };
  try {
    const server_id = (await c.write('CreateServer', { name: 's1', config: { address: '127.0.0.1:1', enabled: false } })).id;
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push(
        (
          await c.write('CreateApp', {
            name: `a${i}`,
            config: { server_id, compose: 'services:\n  w:\n    image: busybox:1.37\n' },
          })
        ).id,
      );
    const make = async (name: string, names: string) =>
      (await c.write('CreateWorkflow', { name, config: { steps: [nap(4000)], events: [{ on: 'deploy_failed', names }] } })).id as string;
    const react = await make('react', 'a*');
    const off = await make('off', 'a2');
    const gone = await make('gone', 'a2');
    await restart(() => {
      const db = new DatabaseSync(join(dir, 'vigil.db'));
      const add = db.prepare(
        "INSERT INTO runs (id, operation, start_ts, success, status, operator, target_type, target_id, data) VALUES (?, 'DeployApp', ?, 0, 'InProgress', 'u', 'App', ?, ?)",
      );
      const t = Date.now() - 1000;
      for (const [i, id] of ids.entries())
        add.run(`cut${i}`, t + i, id, JSON.stringify({ operator_name: 'admin', target_name: `a${i}`, logs: [] }));
      db.close();
    });
    /** what the cut-off runs started: the workflow and the run it reacts to */
    const reactions = async () =>
      (await c.read<any[]>('ListActivity', { operation: 'RunWorkflow', limit: 100 }))
        .map((r) => [r.target.id, JSON.parse(r.other_data ?? '{}').parent as string])
        .filter(([, parent]) => parent?.startsWith('cut'));
    await until('the first reaction', async () => (await reactions()).length === 1);
    // a1 is deployed by hand while its workflow waits; one workflow is switched off, one deleted
    await c.execute('DeployApp', { app: ids[1] });
    await c.write('UpdateWorkflow', { workflow: off, config: { events: [{ on: 'deploy_failed', names: 'a2', enabled: false }] } });
    await c.write('DeleteWorkflow', { workflow: gone });
    await until('the next reaction', async () => (await reactions()).length === 2);
    const before = c.output();
    await restart();
    await until('the last reaction', async () => (await reactions()).some(([, run]) => run === 'cut4'));
    await sleep(5000);
    assert.deepEqual(
      (await reactions()).sort(([, a], [, b]) => a!.localeCompare(b!)),
      ['cut0', 'cut2', 'cut3', 'cut4'].map((run) => [react, run]),
    );
    const said = before + c.output();
    assert.match(said, /react was not started for a1 that a restart of Core cut off: it was deployed since/);
    assert.match(said, /off was not started for a2 that a restart of Core cut off: the workflow is switched off for it/);
    assert.match(said, /A workflow was not started for a2 that a restart of Core cut off: the workflow was deleted/);
    await restart();
    await sleep(6000);
    assert.equal((await reactions()).length, 4);
  } finally {
    await c.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a volume backup Core stopped in is followed to its end: listed, or its alert opens', { timeout: 120_000 }, async () => {
  dind('volume', 'create', `${P}-vol`);
  // takes no room, and a while to read
  dind('run', '--rm', '-v', `${P}-vol:/v`, 'busybox:1.37', 'sh', '-c', 'truncate -s 20G /v/a');
  const server = (await v.read<any[]>('ListServers'))[0].id;
  const { id } = await v.execute('BackupVolume', { server, volume: `${P}-vol` });
  // a run's record is written every 750 ms
  await sleep(1500);
  await end('SIGKILL');
  v = await start();
  // its agent may have made it meanwhile, or have gone with Core (volume-cut-off.test.ts has each case)
  const run = await until('its end', async () => {
    const r = await v.read('GetRun', { id });
    return r.status === 'Complete' ? r : undefined;
  });
  const listed = await v.read<any[]>('ListVolumeBackups', { server, volume: `${P}-vol` });
  const alerts = await alertsOf('VolumeBackupFailed', server);
  assert.deepEqual(
    [listed.length, alerts.map((a: any) => [a.data.volume, a.data.run_id])],
    run.success ? [1, []] : [0, [[`${P}-vol`, id]]],
  );
});

test(
  'with a full disk, queued work waits, and Core starts and closes what it cut off once there is room',
  { timeout: 180_000 },
  async () => {
    const secret = 'a-signing-secret-0123456789';
    const app = (
      await v.write('CreateApp', {
        name: `${P}-queue`,
        config: {
          server_id: 'local',
          source: 'image',
          pull: false,
          service: { image: 'busybox:1.37', command: 'sleep 3600', stop_timeout_s: 1 },
          verify_s: 6,
          webhook_secret: secret,
          deploy_on: { ci: true },
        },
      })
    ).id;
    apps.push(`${P}-queue`);
    const script = await flow('script', {
      steps: [{ kind: 'script', name: 'script', source: GOES_ON }],
    });
    const first = (await v.execute('DeployApp', { app })).id;
    await verifying(first);
    const run = (await v.execute('RunWorkflow', { workflow: script })).id;
    const body = JSON.stringify({ image: 'busybox:1.36' });
    const t = Math.floor(Date.now() / 1000);
    const queued = await fetch(`${v.url}/listener/custom/app/${app}/deploy`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-vigil-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`,
      },
      body,
    });
    assert.equal(((await queued.json()) as any).queued, true);
    await sleep(1500);
    writeFileSync(FULL, '');
    // the running deploy ends, and the queue tries the one that waits
    await until('the deploy’s end', async () => (await v.read('GetRun', { id: first })).status === 'Complete');
    await sleep(3000);
    assert.equal(v.proc.exitCode, null, v.output().slice(-2000));
    await end('SIGKILL');
    // a session cannot be made on a full disk, so no signing in here: the harness gives up, Core must have answered
    await assert.rejects(start(), /Sign-in failed/);
    rmSync(FULL);
    v = await start();
    const deployed = await until('the queued deploy', async () =>
      (await runsOf('DeployApp', app)).find((r) => r.id !== first && r.status === 'Complete'),
    );
    assert.ok(deployed.success);
    assert.equal((await v.read('GetApp', { app })).config.service.image, 'busybox:1.36');
    assert.equal((await v.read('GetRun', { id: run })).status, 'Complete');
    await until('the workflow’s alert', async () => (await alertsOf('WorkflowFailed', script))[0]);
  },
);

test('a Core started once starts again on a full disk', { timeout: 60_000 }, async () => {
  const once = await startCore({ keep: true, env: fullDiskEnv(FULL) });
  try {
    once.proc.kill('SIGKILL');
    writeFileSync(FULL, '');
    await assert.rejects(startCore({ keep: true, dataDir: once.dataDir, env: fullDiskEnv(FULL) }), /Sign-in failed/);
  } finally {
    rmSync(FULL, { force: true });
    rmSync(once.dataDir, { recursive: true, force: true });
  }
});
