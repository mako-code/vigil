/**
 * What a review of 1.1.2 found a person would lose: resources deleted because their files could not be read, containers
 * nobody owns, a run of someone else's cancelled, a recovery announced that did not happen or never announced, and a
 * Core that ended with a full disk. A real Core on the dind; names carry the run's tag.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { dind } from './dind.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `rel-${RUN}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => Promise<T> | T, ms = 45_000): Promise<NonNullable<T>> {
  const t0 = Date.now();
  for (;;) {
    const x = await f();
    if (x) return x;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}
let v: Vigil;
let dir = '';
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vigil-rel-'));
  v = await startCore({ keep: true });
});
after(async () => {
  for (const p of ['cut', 'slow'])
    try {
      dind('compose', '-p', `${P}-${p}`, 'down', '-t', '0', '--remove-orphans');
    } catch {}
  try {
    dind('rm', '-f', `${P}-flood`);
  } catch {}
  await v?.stop();
  if (v) rmSync(v.dataDir, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});
const app = (name: string, sleepFor = 3600) => ({
  name: `${P}-${name}`,
  config: {
    server_id: 'local',
    compose: `services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "${sleepFor}"]\n    stop_grace_period: 0s\n`,
  },
});

test('a blueprint whose path cannot be read, or holds nothing, deletes nothing and says so', async () => {
  const at = (name: string) => join(dir, name);
  const yaml = (name: string) => `kind: Swarm\nname: ${P}-${name}\ntags: [${P}]\nconfig:\n  servers: []\n`;
  for (const name of ['prod', 'staging']) {
    mkdirSync(at(name));
    writeFileSync(join(at(name), 'a.yaml'), yaml(name));
  }
  writeFileSync(join(at('staging'), 'b.yaml'), yaml('extra'));
  const blueprint = (
    await v.write('CreateBlueprint', {
      name: `${P}-bp`,
      config: { files_on_host: true, only_tags: [P], paths: [at('prod'), at('staging')], delete: true },
    })
  ).id;
  const names = async () =>
    (await v.read<any[]>('ListSwarms'))
      .map((s) => s.name)
      .filter((n) => n.startsWith(P))
      .sort();
  const apply = () => v.run('ApplyBlueprint', { blueprint });
  const all = [`${P}-extra`, `${P}-prod`, `${P}-staging`];
  const first = await apply();
  assert.ok(first.success, v.logsOf(first));
  assert.deepEqual(await names(), all);
  renameSync(at('prod'), at('away'));
  const partly = await apply();
  assert.equal(partly.success, false, 'a run that could not read every path is no success');
  assert.match(v.logsOf(partly), /nothing is deleted/);
  assert.deepEqual(await names(), all);
  // there again and empty, as the folder a disk is mounted on reads without the disk
  mkdirSync(at('prod'));
  const unmounted = await apply();
  assert.equal(unmounted.success, false);
  assert.match(v.logsOf(unmounted), /prod: No blueprint file is there/);
  assert.deepEqual(await names(), all);
  rmSync(at('prod'), { recursive: true });
  renameSync(at('away'), at('prod'));
  // every folder there and empty, as a mount that is gone leaves it
  await v.write('UpdateBlueprint', { blueprint, config: { paths: [at('empty')] } });
  mkdirSync(at('empty'));
  assert.equal((await apply()).success, false);
  assert.deepEqual(await names(), all);
  // read whole, what the files leave out goes
  await v.write('UpdateBlueprint', { blueprint, config: { paths: [at('prod'), at('staging')] } });
  rmSync(join(at('staging'), 'b.yaml'));
  const last = await apply();
  assert.ok(last.success, v.logsOf(last));
  assert.deepEqual(await names(), [`${P}-prod`, `${P}-staging`]);
});

test(
  'an app is not deleted from under its deploy, and one cancelled as it comes up leaves no container',
  { timeout: 120_000 },
  async () => {
    const made = await v.write('CreateApp', {
      ...app('cut'),
      config: {
        ...app('cut').config,
        verify_s: 60,
        compose: app('cut').config.compose.replace(
          'stop_grace',
          'healthcheck: { test: ["CMD", "false"], interval: 1s, retries: 100 }\n    stop_grace',
        ),
      },
    });
    // started by a workflow, whose cancel reaches the deploy
    const workflow = (
      await v.write('CreateWorkflow', {
        name: `${P}-cutter`,
        config: { steps: [{ kind: 'call', name: 'deploy', call: 'DeployApp', params: { app: made.id } }] },
      })
    ).id;
    const { id } = await v.execute<any>('RunWorkflow', { workflow });
    await until('its container', () => dind('ps', '-q', '--filter', `label=com.docker.compose.project=${P}-cut`).trim());
    await assert.rejects(v.write('DeleteApp', { app: made.id }), { status: 409 });
    await v.execute('CancelWorkflowRun', { workflow, run: id });
    await v.waitUpdate(id);
    const deploys = async () => (await v.read<any[]>('ListActivity', { operation: 'DeployApp' })).filter((r) => r.target.id === made.id);
    await until('the deploy’s end', async () => (await deploys()).every((r) => r.status === 'Complete'));
    assert.ok((await deploys())[0].cancelled, 'it was cancelled');
    await v.write('DeleteApp', { app: made.id });
    assert.equal(dind('ps', '-aq', '--filter', `label=com.docker.compose.project=${P}-cut`).trim(), '', 'its containers went with it');
    const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM deploy_history WHERE target_id = ?').get(made.id)!.n, 0);
    db.close();
  },
);

test('cancelling a workflow stops the runs it started, never someone else’s of the same one', async () => {
  const wait = { kind: 'call', name: 'wait', call: 'Sleep', params: { duration_ms: 20_000 } };
  const inner = (await v.write('CreateWorkflow', { name: `${P}-in`, config: { steps: [wait] } })).id;
  const outer = (
    await v.write('CreateWorkflow', {
      name: `${P}-out`,
      config: { steps: [{ kind: 'call', name: 'inner', call: 'RunWorkflow', params: { workflow: inner } }] },
    })
  ).id;
  const own = await v.execute<any>('RunWorkflow', { workflow: inner });
  const above = await v.execute<any>('RunWorkflow', { workflow: outer });
  const runs = async () => (await v.read<any[]>('ListActivity', { operation: 'RunWorkflow' })).filter((r) => r.target.id === inner);
  await until('both runs of it', async () => (await runs()).filter((r) => r.status !== 'Complete').length === 2);
  await v.execute('CancelWorkflowRun', { workflow: outer, run: above.id });
  await v.waitUpdate(above.id, 10_000);
  await until('the inner run’s end', async () => (await runs()).find((r) => r.id !== own.id)?.status === 'Complete');
  assert.notEqual((await v.read('GetRun', { id: own.id })).status, 'Complete', 'the run someone started by hand goes on');
  assert.equal((await v.read<any[]>('ListWorkflows')).find((w) => w.id === inner).state, 'Running', 'and the workflow says so');
  await v.execute('CancelWorkflowRun', { workflow: inner, run: own.id });
});

test('a browser that does not keep up with a log has it ended, with the reason', { timeout: 90_000 }, async () => {
  const WebSocket = (await import('ws')).default;
  dind(
    'run',
    '-d',
    '--name',
    `${P}-flood`,
    'busybox:1.37',
    'sh',
    '-c',
    'sleep 3; yes a-line-of-a-chatty-log-that-goes-on-and-on | head -c 120000000; sleep 60',
  );
  const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: v.cookie } });
  await new Promise((res, rej) => (ws.on('open', res), ws.on('error', rej)));
  let end: any;
  let closed = false;
  ws.on('close', () => (closed = true));
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.t === 'end' && m.id === 'log') end = m;
  });
  ws.send(
    JSON.stringify({ t: 'stream', id: 'log', kind: 'container_logs', params: { server: 'local', container: `${P}-flood`, tail: 1 } }),
  );
  await sleep(1000);
  ws.pause();
  await sleep(12_000);
  ws.resume();
  await until('its end', () => end || closed, 30_000);
  assert.equal(end?.code, 'err.ws.connectionTooSlow');
  ws.terminate();
});

test(
  'a check that still fails after a restart is not said to have recovered; one that recovers in maintenance is said after it',
  { timeout: 150_000 },
  async () => {
    const sent: { type: string; resolved: boolean }[] = [];
    let up = true;
    const site = createServer((_q, s) => ((s.statusCode = up ? 200 : 500), s.end('ok')));
    const sink: Server = createServer((q, s) => {
      let body = '';
      q.on('data', (d) => (body += d));
      q.on('end', () => {
        const b = JSON.parse(body);
        const a = b.alert ?? b;
        sent.push({ type: a.type, resolved: !!a.resolved });
        s.end('{}');
      });
    });
    const listen = (s: Server) => new Promise<number>((r) => s.listen(0, '0.0.0.0', () => r((s.address() as AddressInfo).port)));
    const [sitePort, sinkPort] = [await listen(site), await listen(sink)];
    const count = (resolved: boolean) => sent.filter((a) => a.type === 'CheckFailing' && a.resolved === resolved).length;
    try {
      await v.write('CreateNotificationChannel', {
        name: `${P}-ch`,
        config: {
          enabled: true,
          endpoint: { type: 'Custom', params: { url: `http://127.0.0.1:${sinkPort}/` } },
          alert_types: ['CheckFailing'],
        },
      });
      const checks = [{ name: 'site', kind: 'http', url: `http://127.0.0.1:${sitePort}/`, interval_s: 10, timeout_s: 2, retries: 0 }];
      const slow = await v.write('CreateApp', { ...app('slow'), config: { ...app('slow').config, checks } });
      const d = await v.run('DeployApp', { app: slow.id });
      assert.ok(d.success, v.logsOf(d));
      up = false;
      await v.run('RunCheck', { app: slow.id });
      await until('the alert', () => count(false) === 1);
      await v.stop();
      v = await startCore({ keep: true, dataDir: v.dataDir });
      const probes = async () => {
        const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
        const n = db.prepare('SELECT COUNT(*) AS n FROM check_results').get()!.n as number;
        db.close();
        return n;
      };
      const before = await probes();
      await until('two probes by the new Core', async () => (await probes()) >= before + 2, 60_000);
      assert.deepEqual([count(false), count(true)], [1, 0], 'still down: neither recovered nor new');
      const now = new Date(Date.now() - 60_000);
      const window = {
        enabled: true,
        schedule_type: 'Daily',
        hour: now.getUTCHours(),
        minute: now.getUTCMinutes(),
        duration_minutes: 30,
        timezone: 'UTC',
      };
      await v.write('UpdateServer', { server: 'local', config: { maintenance_windows: [window] } });
      up = true;
      await v.run('RunCheck', { app: slow.id });
      await sleep(3000);
      assert.equal(count(true), 0, 'held while the window is open');
      await v.write('UpdateServer', { server: 'local', config: { maintenance_windows: [] } });
      await until('the recovery, once the window is over', () => count(true) === 1, 20_000);
    } finally {
      site.close();
      sink.close();
    }
  },
);
