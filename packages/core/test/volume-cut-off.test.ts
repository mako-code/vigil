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
import { recordingAgent, type Recorder } from './go-recorder.ts';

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
  // Seeing a running helper alone can still mean the old volume is intact. Wait for the
  // restore to remove a file that was never in the backup before interrupting it.
  dind('exec', APP, 'touch', '/d/.before-restore');
  const run = workflow
    ? (await v.execute('RunWorkflow', { workflow: `${P}wf` }),
      await until('its run', async () =>
        (await v.read<any[]>('ListActivity', { limit: 20 })).find((x) => x.operation === 'RestoreVolume' && x.status !== 'Complete'),
      ))
    : await v.execute<any>('RestoreVolume', { ...S, backup, stop: true });
  await until('the restore', async () => (await v.read<any>('GetRun', { id: run.id })).logs.some((l: any) => l.stage === 'Restore'));
  const helper = await until('its helper', () => tryDind('ps', '-q', '--filter', 'name=vigil-vol-', '--filter', `volume=${VOL}`).trim());
  dind('exec', helper, 'sh', '-c', 'while test -e /v/.before-restore; do sleep 0.02; done');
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

  // half a volume never takes the place of a good backup, and the refusal names both ways out
  const no = await v.run('BackupVolume', { ...S, volume: VOL });
  assert.equal(no.success, false);
  assert.match(v.logsOf(no), /restore it again\.[\s\S]*dismiss its alert "Volume partly restored"[\s\S]*Nothing was backed up/);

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

test(
  'an app on two half restored volumes starts when both are whole; dismissing the alert says that one is; what a person starts is theirs',
  { timeout: 300_000 },
  async () => {
    const [two, both] = [`${P}two`, `${P}both`];
    const policy = () => dind('inspect', '-f', '{{.HostConfig.RestartPolicy.Name}} {{.State.Status}}', both).trim();
    const open = async (volume: string) =>
      (await v.read<any[]>('ListAlerts', { query: { type: 'VolumeRestoreIncomplete', resolved: false } })).find(
        (a) => a.data.volume === volume,
      );
    /** a restore whose helper is killed while it fills the volume */
    const broken = async (volume: string, id: string) => {
      const run = await v.execute<any>('RestoreVolume', { ...S, backup: id, stop: true });
      // the helper that asks for the room comes first
      await until('the restore', async () => (await v.read<any>('GetRun', { id: run.id })).logs.some((l: any) => l.stage === 'Restore'));
      const helper = await until('its helper', () =>
        tryDind('ps', '-q', '--filter', 'name=vigil-vol-', '--filter', `volume=${volume}`, '--filter', 'status=running').trim(),
      );
      tryDind('rm', '-f', helper);
      const u = await v.waitUpdate(run.id);
      assert.equal(u.success, false, v.logsOf(u));
      return u;
    };
    try {
      dind('volume', 'create', two);
      for (const n of [VOL, two])
        dind('run', '--rm', '-v', `${n}:/d`, BOX, 'sh', '-c', 'cd /d; rm -rf *; seq 1 200000 | split -l 1 -a 4 - f');
      dind('rm', '-f', APP);
      dind(
        ...['run', '-d', '--name', both, '--restart', 'always', '-v', `${VOL}:/a`, '-v', `${two}:/b`, BOX],
        ...['sh', '-c', 'trap exit TERM; while :; do sleep 0.2; done'],
      );
      const ids: Record<string, string> = {};
      for (const n of [VOL, two]) {
        const u = await v.run('BackupVolume', { ...S, volume: n });
        assert.ok(u.success, v.logsOf(u));
        ids[n] = (await v.read<any[]>('ListVolumeBackups', { ...S, volume: n }))[0].id;
      }
      await broken(VOL, ids[VOL]!);
      const second = await broken(two, ids[two]!);
      assert.match(v.logsOf(second), new RegExp(`Left stopped until then: ${both}`));
      // Docker does not start it either when it starts again itself
      assert.equal(policy(), 'unless-stopped exited');
      assert.equal((await open(two)).data.left_stopped, true);

      const one = await v.run('RestoreVolume', { ...S, backup: ids[VOL] });
      assert.ok(one.success, v.logsOf(one));
      assert.match(v.logsOf(one), new RegExp(`${both} stays stopped: ${two} holds only part of a backup`));
      assert.equal(policy(), 'unless-stopped exited');

      // fine as it is: it starts, and the volume is backed up again
      await v.write('CloseAlert', { id: (await open(two)).id });
      await until('the app', () => policy() === 'always running');
      const good = await v.run('BackupVolume', { ...S, volume: two, stop: true });
      assert.ok(good.success, v.logsOf(good));

      // started by hand while it was held: a half is not backed up for that, and nothing holds the app any more
      await broken(two, ids[two]!);
      dind('start', both);
      await until('its own restart policy', () => policy() === 'always running', 20_000);
      const refused = await v.run('BackupVolume', { ...S, volume: two, stop: true });
      assert.match(v.logsOf(refused), /Nothing was backed up/);
      const beside = await v.run('BackupVolume', { ...S, volume: VOL, stop: true });
      assert.match(v.logsOf(beside), new RegExp(`${both} also uses ${two}, which holds only part of the backup[^]*Nothing was stopped`));
      assert.equal(policy(), 'always running');
      // an agent killed in the middle of a backup that stopped it starts it again
      await v.write('CloseAlert', { id: (await open(two)).id });
      const last = await v.execute<any>('BackupVolume', { ...S, volume: two, stop: true });
      await until('the copy', async () => (await v.read<any>('GetRun', { id: last.id })).logs.some((l: any) => l.stage === 'Back up'));
      agent.kill('SIGKILL');
      assert.equal(policy(), 'always exited');
      await startAgent();
      await v.waitUpdate(last.id);
      await until('the app', () => policy() === 'always running');
      await connected();
    } finally {
      tryDind('rm', '-f', both);
      tryDind('volume', 'rm', '-f', two);
    }
  },
);

test(
  'a new volume an agent was killed on is removed again, and the same restore can be asked once more',
  { timeout: 300_000 },
  async () => {
    const fresh = `${P}fresh`;
    const id = (await v.read<any[]>('ListVolumeBackups', { ...S, volume: VOL }))[0].id;
    try {
      const run = await v.execute<any>('RestoreVolume', { ...S, backup: id, target: fresh, new: true });
      await until('the restore', async () => (await v.read<any>('GetRun', { id: run.id })).logs.some((l: any) => l.stage === 'Restore'));
      await until('its helper', () => tryDind('ps', '-q', '--filter', 'name=vigil-vol-', '--filter', `volume=${fresh}`).trim());
      agent.kill('SIGKILL');
      await startAgent();
      const u = await v.waitUpdate(run.id);
      assert.equal(u.success, false);
      assert.match(v.logsOf(u), new RegExp(`The new volume ${fresh} was removed again`));
      assert.equal(tryDind('volume', 'ls', '-q', '--filter', `name=${fresh}`).trim(), '');
      assert.deepEqual(await v.read<any[]>('ListAlerts', { query: { type: 'VolumeRestoreIncomplete', resolved: false } }), []);
      await connected();
      const again = await v.run('RestoreVolume', { ...S, backup: id, target: fresh, new: true });
      assert.ok(again.success, v.logsOf(again));
    } finally {
      tryDind('volume', 'rm', '-f', fresh);
    }
  },
);

test('with an agent of 1.1: what it had filled is whole, and half a volume costs no good backup', { timeout: 180_000 }, async () => {
  const vol = `${P}old`;
  const O = { server: 'old' };
  let old: Recorder | undefined;
  const alerts = async () =>
    (await v.read<any[]>('ListAlerts', { query: { type: 'VolumeRestoreIncomplete', resolved: false } })).filter(
      (a) => a.data.volume === vol,
    );
  const kept = async () => (await v.read<any[]>('ListVolumeBackups', { ...O, volume: vol })).length;
  try {
    dind('volume', 'create', vol);
    old = await recordingAgent({ env: { DOCKER_HOST: DIND } });
    await v.write('CreateServer', { name: 'old', config: { address: old.url } });
    const up = () => until('the old agent', async () => (await v.read<any[]>('ListServers')).find((s) => s.name === 'old')?.state === 'Ok');
    await up();
    const rule = { id: 'r', enabled: false, volumes: vol, schedule_format: 'Cron', schedule: '0 0 3 * * *', keep_last: 1, keep_days: 0 };
    await v.write('UpdateVolumeBackupSettings', { ...O, rules: [{ ...rule, destination: 'local', stop_containers: false }] });
    assert.ok((await v.run('BackupVolume', { ...O, volume: vol, rule: 'r' })).success);
    const id = (await v.read<any[]>('ListVolumeBackups', { ...O, volume: vol }))[0].id;
    old.override['volume.outcome'] = () => {
      throw Object.assign(new Error('Unknown method volume.outcome'), { code: 'unknown_method' });
    };
    const restore = async (steps: [string, boolean][]) => {
      old!.override['volume.restore'] = async (_p, ctx) => {
        for (const [stage, ended] of steps) {
          ctx.emit({ kind: 'stage', stage, command: '' });
          if (ended) ctx.emit({ kind: 'end', success: true });
        }
        await sleep(500);
        old!.cut();
        return new Promise(() => {});
      };
      const u = await v.run('RestoreVolume', { ...O, backup: id, stop: true });
      await up();
      return u;
    };
    const starting = await restore([
      ['Stop containers', true],
      ['Restore', true],
      ['Start containers', false],
    ]);
    assert.equal(starting.success, false);
    assert.match(v.logsOf(starting), /holds the whole backup[\s\S]*Look whether it runs/);
    assert.deepEqual(await alerts(), []);
    const alone = await restore([['Restore', true]]);
    assert.ok(alone.success, v.logsOf(alone));

    const half = await restore([['Restore', false]]);
    assert.match(v.logsOf(half), /may hold only part of the backup/);
    const [a] = await alerts();
    assert.equal(a.data.left_stopped, false);
    const b = await v.run('BackupVolume', { ...O, volume: vol, rule: 'r' });
    assert.match(v.logsOf(b), /only partly restored, so its older backups are kept/);
    assert.equal(await kept(), 2);
    await v.write('CloseAlert', { id: a.id });
    assert.ok((await v.run('BackupVolume', { ...O, volume: vol, rule: 'r' })).success);
    assert.equal(await kept(), 1);
  } finally {
    old?.close();
    tryDind('volume', 'rm', '-f', vol);
  }
});

test('two restores at once on volumes one app uses: it starts when both are through', { timeout: 300_000 }, async () => {
  const [a, b, both] = [`${P}xa`, `${P}xb`, `${P}xapp`];
  try {
    const ids: string[] = [];
    for (const [n, files] of [
      [a, 2000],
      [b, 200_000],
    ] as const) {
      dind('volume', 'create', n);
      dind('run', '--rm', '-v', `${n}:/d`, BOX, 'sh', '-c', `cd /d; seq 1 ${files} | split -l 1 -a 4 - f`);
      const u = await v.run('BackupVolume', { ...S, volume: n });
      assert.ok(u.success, v.logsOf(u));
      ids.push((await v.read<any[]>('ListVolumeBackups', { ...S, volume: n }))[0].id);
    }
    dind(
      ...['run', '-d', '--name', both, '-v', `${a}:/a`, '-v', `${b}:/b`, BOX, 'sh', '-c'],
      'echo "$(find /a /b -type f | wc -l)"; trap exit TERM; while :; do sleep 0.2; done',
    );
    const runs = [];
    for (const backup of ids) runs.push(await v.execute<any>('RestoreVolume', { ...S, backup, stop: true }));
    const said = [];
    for (const r of runs) {
      const u = await v.waitUpdate(r.id);
      assert.ok(u.success, v.logsOf(u));
      said.push(v.logsOf(u));
    }
    assert.equal(dind('inspect', '-f', '{{.State.Status}}', both).trim(), 'running');
    assert.deepEqual([...new Set(dind('logs', both).trim().split('\n'))], ['202000'], said.join('\n'));
  } finally {
    tryDind('rm', '-f', both);
    for (const n of [a, b]) tryDind('volume', 'rm', '-f', n);
  }
});

test('a helper a killed agent had made and not started goes when the agent is back', { timeout: 120_000 }, async () => {
  const vol = `${P}held`;
  const name = `vigil-vol-${RUN.replace(/[^0-9a-f]/g, '0')
    .padEnd(12, '0')
    .slice(0, 12)}`;
  try {
    const run = await v.execute<any>('BackupVolume', { ...S, volume: VOL });
    const helper = await until('its helper', () => tryDind('ps', '-q', '--filter', 'name=vigil-vol-', '--filter', `volume=${VOL}`).trim());
    const label = dind('inspect', '-f', '{{index .Config.Labels "vigil.helper"}}', helper).trim();
    agent.kill('SIGKILL');
    dind('create', '--rm', '--name', name, '--label', `vigil.helper=${label}`, '-v', `${vol}:/v`, BOX, 'true');
    await startAgent();
    await until('the helper to go', () => !tryDind('ps', '-aq', '--filter', `name=${name}`).trim(), 30_000);
    dind('volume', 'rm', vol);
    await v.waitUpdate(run.id);
  } finally {
    tryDind('rm', '-f', name);
    tryDind('volume', 'rm', '-f', vol);
  }
});
