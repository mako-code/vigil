/**
 * A backup or a restore that is cut off: by a lost connection, a restart of Core, a cancel, a killed agent. Nobody is left
 * with half a volume and an app that runs on it, and Core and the agent agree on the backups there are. On the dind, with
 * a standalone agent behind a TCP proxy that can be cut.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentBin, freePort, RUN, startCore, testDataDir, type Vigil } from './helpers.ts';
import { DIND, dind } from './dind.ts';
import { ensure } from './images.ts';

const P = `vc-${RUN}-`;
const BOX = 'busybox:1.37';
const S = { server: 'far' };
const FILES = 20_000;
const VOL = `${P}db`;
const APP = `${P}app`;
const tryDind = (...a: string[]) => {
  try {
    return dind(...a);
  } catch {
    return '';
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => T | Promise<T>, ms = 120_000): Promise<NonNullable<Awaited<T>>> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const r = await f();
    if (r) return r as NonNullable<Awaited<T>>;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

let v: Vigil;
let agent: ChildProcess;
let proxy: Server;
const socks = new Set<Socket>();
let black = false;
const dataDir = testDataDir(0);
const root = mkdtempSync(join(tmpdir(), 'vigil-cut-off-'));
const [agentPort, proxyPort] = [freePort(), freePort()];
let backup: string;
let key: string;

/** the connection between Core and the agent is lost once; both dial and answer again at once */
const cut = () => socks.forEach((s) => s.destroy());
const connected = () => until('the server', async () => (await v.read<any[]>('ListServers')).find((s) => s.name === 'far')?.state === 'Ok');
async function startAgent() {
  agent = spawn(agentBin(), [], {
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_ROOT_DIR: root,
      VIGIL_PORT: String(agentPort),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_CORE_PUBLIC_KEYS: key,
    },
    stdio: 'ignore',
  });
  await until('the agent', () =>
    fetch(`http://127.0.0.1:${agentPort}/health`).then(
      (r) => r.ok,
      () => false,
    ),
  );
}
const count = () => Number(dind('run', '--rm', '-v', `${VOL}:/d`, BOX, 'sh', '-c', 'find /d -type f | wc -l').trim());
const app = () => dind('inspect', '-f', '{{.State.Status}}', APP).trim();
/** what the app saw each time it started */
const starts = () => dind('logs', APP).trim().split('\n');
const half = async () =>
  (await v.read<any[]>('ListAlerts', { query: { type: 'VolumeRestoreIncomplete', resolved: false } })).filter((a) => a.data.volume === VOL);
/** a restore over the volume that stops the app, caught while it fills the volume */
async function restoring(workflow = false) {
  const run = workflow
    ? (await v.execute('RunWorkflow', { workflow: `${P}wf` }),
      await until('its run', async () =>
        (await v.read<any[]>('ListActivity', { limit: 20 })).find((x) => x.operation === 'RestoreVolume' && x.status !== 'Complete'),
      ))
    : await v.execute<any>('RestoreVolume', { ...S, backup, stop: true });
  await until('the restore', async () => (await v.read<any>('GetRun', { id: run.id })).logs.some((l: any) => l.stage === 'Restore'));
  await until('its helper', () => tryDind('ps', '-q', '--filter', 'name=vigil-vol-', '--filter', `volume=${VOL}`).trim());
  return run.id as string;
}

before(async () => {
  ensure(BOX);
  dind('volume', 'create', VOL);
  dind('run', '--rm', '-v', `${VOL}:/d`, BOX, 'sh', '-c', `cd /d; seq 1 ${FILES} | split -l 1 -a 4 - f`);
  dind(
    ...['run', '-d', '--name', APP, '-v', `${VOL}:/d`, BOX, 'sh', '-c'],
    'echo "$(find /d -type f | wc -l)"; trap exit TERM; while :; do sleep 0.2; done',
  );
  proxy = createServer((c) => {
    const u = connect(agentPort, '127.0.0.1');
    for (const [a, b] of [
      [c, u],
      [u, c],
    ] as const) {
      socks.add(a);
      a.on('data', (d) => void (black || b.write(d)));
      a.on('close', () => (socks.delete(a), b.destroy()));
      a.on('error', () => {});
    }
  }).listen(proxyPort, '127.0.0.1');
  v = await startCore({ dataDir, keep: true });
  key = (await v.read<any>('GetCoreInfo')).public_key;
  await startAgent();
  await v.write('CreateServer', { name: 'far', config: { address: `ws://127.0.0.1:${proxyPort}` } });
  await connected();
  const u = await v.run('BackupVolume', { ...S, volume: VOL, stop: true });
  assert.ok(u.success, v.logsOf(u));
  backup = (await v.read<any[]>('ListVolumeBackups', { ...S, volume: VOL }))[0].id;
});
after(async () => {
  await v?.stop();
  agent?.kill('SIGKILL');
  cut();
  proxy?.close();
  tryDind('rm', '-f', APP);
  tryDind('volume', 'rm', '-f', VOL);
  for (const d of [dataDir, root]) rmSync(d, { recursive: true, force: true });
});

test(
  'a lost connection, a cancel or a restart of Core does not end a restore that has cleared the volume',
  { timeout: 400_000 },
  async () => {
    await v.write('CreateWorkflow', {
      name: `${P}wf`,
      config: { steps: [{ kind: 'call', name: 'Restore', call: 'RestoreVolume', params: { ...S, backup, stop: true } }] },
    });
    for (const how of ['lost', 'cancelled', 'Core restarted'] as const) {
      const n = starts().length;
      const id = await restoring(how === 'cancelled');
      if (how === 'lost') cut();
      else if (how === 'cancelled') await v.execute('CancelWorkflowRun', { workflow: `${P}wf` });
      else {
        await v.stop();
        v = await startCore({ dataDir, keep: true });
      }
      const u = await v.waitUpdate(id);
      assert.ok(u.success, `${how}: ${v.logsOf(u)}`);
      assert.match(v.logsOf(u), new RegExp(`Restored ${backup}[\\s\\S]*Started ${APP}`), how);
      assert.equal(count(), FILES, how);
      assert.deepEqual(starts().slice(n), [String(FILES)], `${how}: the app started once, on the whole volume`);
      assert.deepEqual(await half(), []);
      await connected();
    }
  },
);

test('an agent killed in the middle of a restore leaves the app stopped, and says what to do', { timeout: 300_000 }, async () => {
  const n = starts().length;
  const id = await restoring();
  agent.kill('SIGKILL');
  await sleep(500);
  await startAgent();
  const u = await v.waitUpdate(id);
  assert.equal(u.success, false);
  assert.match(
    v.logsOf(u),
    new RegExp(`${VOL} was cleared and holds only part of the backup ${backup}: restore it again\\. Left stopped.*${APP}`),
  );
  assert.ok(count() < FILES);
  await sleep(2000);
  assert.equal(app(), 'exited');
  assert.equal(starts().length, n);
  const [a] = await half();
  assert.deepEqual([a.level, a.data.volume, a.data.backup], ['Critical', VOL, backup]);

  // half a volume never takes the place of a good backup
  const no = await v.run('BackupVolume', { ...S, volume: VOL });
  assert.equal(no.success, false);
  assert.match(v.logsOf(no), /Nothing was backed up/);

  // the next restore fills it, and starts what the first one stopped
  const again = await v.run('RestoreVolume', { ...S, backup });
  assert.ok(again.success, v.logsOf(again));
  assert.equal(app(), 'running');
  assert.deepEqual(starts().slice(n), [String(FILES)]);
  assert.deepEqual(await half(), []);
});

test(
  'a backup made while Core could not hear of it is listed; one nobody knows the end of is not left behind',
  { timeout: 300_000 },
  async () => {
    const dir = join(root, 'volume-backups', VOL);
    const kept = () => readdirSync(dir).filter((f) => /\.tar\.gz/.test(f));
    const listed = async () => (await v.read<any[]>('ListVolumeBackups', { ...S, volume: VOL })).map((b) => b.id.split('/')[1]);
    const run = await v.execute<any>('BackupVolume', { ...S, volume: VOL });
    await until('the copy', async () => (await v.read<any>('GetRun', { id: run.id })).logs.some((l: any) => l.stage === 'Back up'));
    black = true;
    await until('the archive', () => kept().length === 2 && kept().every((f) => !f.endsWith('.part')));
    await sleep(1500);
    black = false;
    cut();
    const u = await v.waitUpdate(run.id);
    assert.ok(u.success, v.logsOf(u));
    assert.equal((await listed()).length, 2);

    await connected();
    const killed = await v.execute<any>('BackupVolume', { ...S, volume: VOL });
    await until('the copy', async () => (await v.read<any>('GetRun', { id: killed.id })).logs.some((l: any) => l.stage === 'Back up'));
    agent.kill('SIGKILL');
    await startAgent();
    const k = await v.waitUpdate(killed.id);
    assert.equal(k.success, false);
    assert.match(v.logsOf(k), /it was stopped meanwhile, or is an older one\. Nothing of it was kept/);
    assert.deepEqual(
      kept()
        .filter((f) => !f.endsWith('.part'))
        .map((f) => f.split('.')[0])
        .sort(),
      (await listed()).sort(),
    );
    assert.equal(existsSync(join(root, 'stopped-containers.json')), false);
  },
);
