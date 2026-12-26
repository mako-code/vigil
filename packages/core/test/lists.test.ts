/**
 * The list pages' batched reads. GetListActivity: each id's last runs newest first (executions only, never a saved
 * config), the type's latest runs and counts (since a moment the page names, fine and failed by the hour), alerters'
 * deliveries by the hour; GetListLoad: an app's or a deployment's CPU and memory now and over its last readings, and
 * an app's services in their states. Both answer only about what the reader may Read: an id they may not read is left
 * out like one that is not there, and counts and totals leave it out too.
 *
 * Runs a real Core with its agent on the dind at tcp://127.0.0.1:23750; the app and the deployment it starts are its
 * own (compose project rl-<run>-load, container rl-<run>-tick) and removed at the end; it asks no registry for anything.
 */
import { DIND } from './dind.ts';
import { resourceKey, type ResourceType } from '@vigil/shared';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';
import { RUN, startCore } from './helpers.ts';

// no registry is asked for anything: the deployment's image is busybox under a registry address nothing answers on
// (its pull fails at once and the local image is used), and the app pulls nothing (pull off, images local)

// its Docker names carry the run's tag (helpers.ts RUN): another run's suite on the same dind never meets them
const P = `rl-${RUN}-`;
const LOCAL_ONLY = `127.0.0.1:1/${P}busybox:1`;
execFileSync('docker', ['-H', DIND, 'tag', 'busybox:1.37', LOCAL_ONLY]);

const v = await startCore({ approveSignUps: true });
// an alert sink on loopback: /ok answers 200, anything else 500
const sink = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.statusCode = req.url?.startsWith('/ok') ? 200 : 500;
    res.end();
  });
});
await new Promise<void>((r) => sink.listen(0, '127.0.0.1', r));
const sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;
const made: { type: string; id: string }[] = [];
after(async () => {
  for (const m of made.reverse()) {
    if (m.type === 'App') await v.run('DestroyApp', { app: m.id }).catch(() => {});
    await v.write(`Delete${m.type}`, { [resourceKey(m.type as ResourceType)]: m.id }).catch(() => {});
  }
  sink.close();
  try {
    execFileSync('docker', ['-H', DIND, 'rmi', LOCAL_ONLY], { stdio: 'ignore' });
  } catch {}
  await v.stop();
});

const stage = (name: string, call: string, params: object = {}) => ({ steps: [{ kind: 'call', name, call, params }] });
const users = async () => (await v.read<any[]>('ListUsers')).reduce((m, u) => ({ ...m, [u.username]: u.id }), {} as Record<string, string>);
const grant = async (username: string, type: string, id: string) =>
  v.write('GrantOnResource', {
    user_target: { type: 'User', id: (await users())[username] },
    resource_target: { type, id },
    permission: 'View',
  });

test('destination lists include the current reader’s Attach grant and omit unreadable destinations', async () => {
  const local = await v.read('GetServer', { server: 'local' });
  const swarm = await v.write('CreateSwarm', { name: 'rl-swarm', config: { server_ids: [] } });
  made.push({ type: 'Swarm', id: swarm.id });
  const username = 'rl-destinations';
  const reader = await v.as(username, 'rl-destinations-password');
  const user_target = { type: 'User', id: (await users())[username] };
  const none = await reader.read('ListAllResources');
  assert.deepEqual(none.Server, []);
  assert.deepEqual(none.Swarm, []);
  for (const [type, id, call] of [
    ['Server', local.id, 'ListServers'],
    ['Swarm', swarm.id, 'ListSwarms'],
  ] as const) {
    const target = { type, id };
    const query = { names: [id] };
    const [adminRow] = await v.read(call, { query });
    assert.equal(adminRow.can_attach, true);
    assert.equal(adminRow.permission_level, 'Manage');
    assert.equal(adminRow.can_terminal, type === 'Server' ? true : undefined);
    for (const allowed of [false, true, false]) {
      await v.write('GrantOnResource', {
        user_target,
        resource_target: target,
        permission: { level: allowed ? 'Operate' : 'View', specific: allowed ? ['Attach', 'Terminal'] : [] },
      });
      const [row] = await reader.read(call, { query });
      const all = await reader.read('ListAllResources');
      assert.deepEqual(all[type], [row]);
      assert.equal(row.id, id);
      assert.equal(row.can_attach, allowed);
      const grant = await reader.read('GetPermission', { target });
      assert.equal(row.can_attach, grant.specific.includes('Attach'));
      assert.equal(row.permission_level, grant.level);
      assert.equal(row.can_terminal, type === 'Server' ? grant.specific.includes('Terminal') : undefined);
      assert.ok(!('permission' in row));
    }
  }
});

test('GetListActivity: each id’s last runs, the type’s latest runs and counts, as the reader may see them', async () => {
  const quick = await v.write('CreateWorkflow', { name: 'rl-t-quick', config: stage('Wait', 'Sleep', { duration_ms: 250 }) });
  const loop = await v.write('CreateWorkflow', { name: 'rl-t-loop', config: stage('Fail', 'DeployApp', { app: 'rl-t-no-such-stack' }) });
  made.push({ type: 'Workflow', id: quick.id }, { type: 'Workflow', id: loop.id });
  const before = Date.now();
  for (let i = 0; i < 3; i++) assert.ok((await v.run('RunWorkflow', { workflow: quick.id })).success);
  assert.equal((await v.run('RunWorkflow', { workflow: loop.id })).success, false);
  // a saved config makes an update too: it is not a run
  await v.write('UpdateWorkflow', { workflow: quick.id, config: stage('Wait', 'Sleep', { duration_ms: 200 }) });

  const a = await v.read('GetListActivity', { type: 'Workflow', ids: [quick.id, loop.id], per: 2, since: before });
  assert.equal(a.type, 'Workflow');
  assert.deepEqual(Object.keys(a.runs).sort(), [quick.id, loop.id].sort());
  assert.equal(a.runs[quick.id].length, 2, 'per bounds each id’s runs');
  assert.ok(
    a.runs[quick.id].every(
      (r: any) => r.operation === 'RunWorkflow' && r.success && r.status === 'Complete' && r.end_ts >= r.start_ts + 200,
    ),
    JSON.stringify(a.runs[quick.id]),
  );
  assert.ok(a.runs[quick.id][0].start_ts >= a.runs[quick.id][1].start_ts, 'newest first');
  assert.equal(a.runs[quick.id][0].operator_name, 'admin');
  assert.equal(a.runs[loop.id].length, 1);
  assert.equal(a.runs[loop.id][0].success, false);
  // counts: since the moment named, and the last 24 hours by the hour
  assert.equal(a.counts.today, 4, 'four runs since `since`');
  assert.equal(a.counts.ok, 3);
  assert.equal(a.counts.failed, 1);
  assert.equal(a.counts.running, 0);
  assert.equal(a.counts.hours.length, 24);
  assert.equal(
    a.counts.hours.reduce((n: number, h: any) => n + h.ok + h.failed, 0),
    4,
    'every run in one hour',
  );
  assert.ok(a.counts.hours.at(-1).ok === 3 && a.counts.hours.at(-1).failed === 1, 'the runs just made are in the last hour');
  assert.ok(a.counts.median_ms >= 200, `a usual time: ${a.counts.median_ms}`);
  // every workflow they may read (Core seeds its own too)
  assert.equal(a.counts.resources, (await v.read<any[]>('ListWorkflows', { query: { templates: 'Include' } })).length);
  // the type's latest runs carry their target
  assert.equal(a.recent.length, 4);
  assert.ok(
    a.recent.every((r: any) => r.operation === 'RunWorkflow'),
    'runs only: the save is not among them',
  );
  assert.equal(a.recent[0].target_id, loop.id);
  assert.equal(a.recent[0].target_name, 'rl-t-loop');
  // no ids: every one; `since` later than now is now (nothing counted); per is bounded
  const every = await v.read('GetListActivity', { type: 'Workflow', per: 999, since: Date.now() + 86_400_000 });
  assert.ok(every.runs[quick.id] && every.runs[loop.id], 'every workflow when no ids are named');
  assert.equal(every.runs[quick.id].length, 3, 'all three (the bound is 24)');
  assert.equal(every.counts.today, 0);
  await assert.rejects(v.read('GetListActivity', { type: 'Nope' }), /400|resource type/);

  // a reader who may read none of them: nothing, not even counts; an id they may not read is left out
  const reader = await v.as('rl-reader', 'rl-reader-password');
  const none = await reader.read('GetListActivity', { type: 'Workflow', ids: [quick.id, loop.id], since: before });
  assert.deepEqual(none.runs, {});
  assert.deepEqual(none.recent, []);
  assert.equal(none.counts.today, 0);
  assert.equal(none.counts.ok + none.counts.failed, 0);
  assert.equal(none.counts.resources, 0);
  // given View on one, they see that one's runs and counts only
  await grant('rl-reader', 'Workflow', quick.id);
  const one = await reader.read('GetListActivity', { type: 'Workflow', ids: [quick.id, loop.id], since: before });
  assert.deepEqual(Object.keys(one.runs), [quick.id]);
  assert.equal(one.counts.ok, 3);
  assert.equal(one.counts.failed, 0, 'not the one they may not read');
  assert.equal(one.counts.today, 3);
  assert.ok(one.recent.length === 3 && one.recent.every((r: any) => r.target_id === quick.id));
});

test('a cancelled workflow stays cancelled in resource history and never counts as a failure', async () => {
  const { id } = await v.write('CreateWorkflow', { name: 'rl-t-cancelled', config: stage('Wait', 'Sleep', { duration_ms: 30_000 }) });
  made.push({ type: 'Workflow', id });
  const list = () => v.read('GetListActivity', { type: 'Workflow', ids: [id] });
  const before = await list();
  const started = await v.execute('RunWorkflow', { workflow: id });
  const stop = await v.run('CancelWorkflowRun', { workflow: id, run: started.id });
  assert.ok(stop.success, v.logsOf(stop));
  const finished = await v.waitUpdate(started.id, 8000);
  assert.equal(finished.cancelled, true);
  const a = await list();
  const find = (runs: { id: string; cancelled?: boolean }[]) => runs.find((r) => r.id === started.id);
  assert.equal(find(a.runs[id])?.cancelled, true);
  assert.equal(find(a.recent)?.cancelled, true);
  assert.equal(a.counts.failed, before.counts.failed);
  assert.equal(
    a.counts.hours.reduce((n: number, h: { failed: number }) => n + h.failed, 0),
    before.counts.failed,
  );
  assert.equal(
    a.counts.hours.reduce((n: number, h: { cancelled: number }) => n + h.cancelled, 0),
    1,
  );
  assert.equal(a.counts.cancelled, 1);
});

test('GetListActivity for alerters: each one’s deliveries in the last 24 hours by the hour, the latest sends, for readers only', async () => {
  // only a kind of alert nothing here raises, so the tests below are all they send
  const good = await v.write('CreateNotificationChannel', {
    name: 'rl-t-good',
    config: { endpoint: { type: 'Custom', params: { url: `${sinkUrl}/ok` } }, alert_types: ['BuildMachineLeftRunning'] },
  });
  const bad = await v.write('CreateNotificationChannel', {
    name: 'rl-t-bad',
    config: { endpoint: { type: 'Custom', params: { url: `${sinkUrl}/no` } }, alert_types: ['BuildMachineLeftRunning'] },
  });
  made.push({ type: 'NotificationChannel', id: good.id }, { type: 'NotificationChannel', id: bad.id });
  assert.ok((await v.run('TestNotificationChannel', { channel: good.id })).success);
  assert.ok((await v.run('TestNotificationChannel', { channel: good.id })).success);
  assert.equal((await v.run('TestNotificationChannel', { channel: bad.id })).success, false);

  const a = await v.read('GetListActivity', { type: 'NotificationChannel', ids: [good.id, bad.id] });
  assert.equal(a.deliveries[good.id].ok, 2);
  assert.equal(a.deliveries[good.id].failed, 0);
  assert.equal(a.deliveries[bad.id].failed, 1);
  assert.equal(a.deliveries[good.id].hours.length, 24);
  assert.equal(a.deliveries[good.id].hours.at(-1).ok, 2, 'in the last hour');
  assert.equal(a.delivery_counts.sent, 2);
  assert.equal(a.delivery_counts.failed, 1);
  assert.equal(a.recent_deliveries.length, 3);
  assert.equal(a.recent_deliveries[0].alerter_id, bad.id, 'newest first');
  assert.equal(a.recent_deliveries[0].ok, false);
  assert.ok(a.recent_deliveries[0].error, 'a failed send says why');
  // the tests are runs of the alerters too
  assert.equal(a.runs[good.id].length, 2);

  const reader = await v.as('rl-reader-2', 'rl-reader-2-password');
  const none = await reader.read('GetListActivity', { type: 'NotificationChannel', ids: [good.id, bad.id] });
  assert.deepEqual(none.deliveries, {});
  assert.deepEqual(none.recent_deliveries, []);
  assert.deepEqual(none.delivery_counts, { sent: 0, failed: 0 });
  await grant('rl-reader-2', 'NotificationChannel', bad.id);
  const one = await reader.read('GetListActivity', { type: 'NotificationChannel', ids: [good.id, bad.id] });
  assert.deepEqual(Object.keys(one.deliveries), [bad.id]);
  assert.deepEqual(one.delivery_counts, { sent: 0, failed: 1 });
  assert.deepEqual(
    one.recent_deliveries.map((d: any) => d.alerter_id),
    [bad.id],
  );
});

test('GetListLoad: CPU and memory of an app and an image app now and over their readings, an app’s services, readers only', async (t) => {
  const compose =
    'services:\n  app:\n    image: busybox:1.37\n    command: ["sh", "-c", "while true; do :; done"]\n  idle:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
  const other = await v.write('CreateServer', { name: 'another-host', config: { enabled: false, address: 'ws://127.0.0.1:1' } });
  const sameProject = await v.write('CreateApp', {
    name: 'another-app',
    config: { server_id: other.id, project_name: `${P}load`, compose, pull: false },
  });
  t.after(async () => {
    await v.write('DeleteApp', { app: sameProject.id });
    await v.write('DeleteServer', { server: other.id });
  });
  const s = await v.write('CreateApp', { name: `${P}load`, config: { server_id: 'local', compose: compose, pull: false } });
  made.push({ type: 'App', id: s.id });
  const d = await v.write('CreateApp', {
    name: `${P}tick`,
    config: { server_id: 'local', source: 'image', service: { image: LOCAL_ONLY, command: 'sleep 3600', stop_timeout_s: 1 } },
  });
  made.push({ type: 'App', id: d.id });
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  const ud = await v.run('DeployApp', { app: d.id });
  assert.ok(ud.success, v.logsOf(ud));
  // the monitor sees the containers (every 2 s here)
  for (let i = 0; i < 30; i++) {
    const st = (await v.read<any[]>('ListApps')).find((x) => x.id === s.id);
    if (st?.state === 'Running') break;
    await new Promise((r) => setTimeout(r, 500));
  }

  const containers = (await v.read<{ name: string; project?: string; owner?: { id: string } }[]>('ListAllContainers')).filter(
    (c) => c.project === s.name,
  );
  assert.equal(containers.length, 2);
  const owner = await v.read('FindContainerOwner', { server: 'local', container: containers[0].name });
  assert.deepEqual(owner, { type: 'App', id: s.id, name: s.name });
  assert.ok(containers.every((c) => c.owner?.id === s.id));
  const rendered = await v.read('GetAppCompose', { app: s.id });
  assert.equal(rendered.error, undefined);
  assert.match(rendered.config, /busybox:1\.37/);
  assert.deepEqual(rendered.services.map((x: { service_name: string }) => x.service_name).sort(), ['app', 'idle']);
  const projects = await v.read<{ name: string; app_id?: string }[]>('ListComposeProjects', { server: 'local' });
  assert.equal(projects.find((p) => p.name === s.name)?.app_id, s.id);
  const first = await v.read('GetListLoad', { type: 'App', ids: [s.id] });
  const mine = first.items[s.id];
  assert.ok(mine, JSON.stringify(first));
  assert.equal(mine.containers, 2);
  assert.deepEqual(
    mine.services.map((x: any) => [x.name, x.state, x.running]),
    [
      ['app', 'running', 1],
      ['idle', 'running', 1],
    ],
  );
  assert.ok(typeof mine.cpu === 'number' && mine.cpu >= 0, `cpu now: ${mine.cpu}`);
  assert.ok(typeof mine.mem_mb === 'number' && mine.mem_mb > 0, `memory now: ${mine.mem_mb}`);
  assert.ok(mine.points.length >= 1);
  // a reading later adds a point; `since` leaves out what the page has. A read that finds a fresh reading answers from it
  // and reads again behind its answer, so the point the next read finds is the one read meanwhile
  // on a loaded dind a reading can take longer than one interval: read until one more is kept, for up to 30 s
  let second: any;
  for (const until = Date.now() + 30_000; ;) {
    await new Promise((r) => setTimeout(r, 2800));
    second = await v.read('GetListLoad', { type: 'App', ids: [s.id] });
    if (second.items[s.id].points.length >= mine.points.length + 1 || Date.now() > until) break;
  }
  assert.ok(second.items[s.id].points.length >= mine.points.length + 1, 'the readings kept grow');
  const newer = await v.read('GetListLoad', { type: 'App', ids: [s.id], since: mine.points.at(-1)[0] });
  assert.ok(
    newer.items[s.id].points.every((p: number[]) => p[0] > mine.points.at(-1)[0]),
    'only points after since',
  );
  assert.ok(second.total.containers >= 2 && second.total.running >= 1 && second.total.cpu >= 0);
  // the spinning service shows in the app's CPU
  assert.ok(second.items[s.id].cpu > 5, `a busy loop uses CPU: ${second.items[s.id].cpu}`);

  const dep = await v.read('GetListLoad', { type: 'App', ids: [d.id] });
  assert.equal(dep.items[d.id].containers, 1);
  assert.ok(dep.items[d.id].mem_mb > 0);
  await assert.rejects(v.read('GetListLoad', { type: 'Build' }), /400|apps or servers/);

  // a reader with nothing: no items and no totals; with View on the app, the app only
  const reader = await v.as('rl-reader-3', 'rl-reader-3-password');
  const none = await reader.read('GetListLoad', { type: 'App', ids: [s.id] });
  assert.deepEqual(none.items, {});
  assert.equal(none.total.resources, 0);
  assert.equal(none.total.containers, 0);
  assert.deepEqual((await reader.read('GetListLoad', { type: 'App', ids: [d.id] })).items, {});
  await grant('rl-reader-3', 'App', s.id);
  const one = await reader.read('GetListLoad', { type: 'App', ids: [s.id] });
  assert.deepEqual(Object.keys(one.items), [s.id]);
  assert.equal(one.total.resources, 1);
  assert.equal(one.items[s.id].services.length, 2);
  // stopped: no containers running, no figures
  assert.ok((await v.run('StopApp', { app: s.id })).success);
  for (let i = 0; i < 30; i++) {
    const x = (await v.read('GetListLoad', { type: 'App', ids: [s.id] })).items[s.id];
    if (x.containers === 0) {
      assert.equal(x.cpu, null);
      assert.deepEqual(x.points, []);
      assert.deepEqual(
        x.services.map((y: any) => y.state),
        ['exited', 'exited'],
      );
      return;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.fail('the stopped app still had running containers');
});

test('GetListLoad for servers: each one’s last ten minutes from the kept stats, the fleet’s cores, memory and disk, readers only', async () => {
  const local = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local');
  // Core keeps a reading every 15 s: wait for two
  let a: any;
  for (let i = 0; i < 40; i++) {
    a = await v.read('GetListLoad', { type: 'Server', ids: [local.id] });
    if (a.items[local.id]?.points.length >= 2) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const pts = a.items[local.id].points;
  assert.ok(pts.length >= 2 && pts.length <= 40, `points: ${pts.length}`);
  assert.ok(
    pts.every((p: number[]) => p.length === 3 && p[0] > Date.now() - 10 * 60_000 && p[1] >= 0 && p[2] > 0 && p[2] <= 100),
    JSON.stringify(pts),
  );
  assert.ok(pts[0][0] < pts.at(-1)[0], 'oldest first');
  assert.equal(a.total.servers, 1);
  assert.equal(a.total.reachable, 1);
  assert.ok(a.total.cores >= 1 && a.total.cores_used >= 0 && a.total.cores_used <= a.total.cores, JSON.stringify(a.total));
  assert.ok(a.total.mem_total_gb > 0 && a.total.mem_used_gb > 0 && a.total.mem_used_gb <= a.total.mem_total_gb);
  assert.ok(a.total.disk_total_gb > 0);
  assert.ok(a.total.containers >= a.total.containers_running);
  const reader = await v.as('rl-reader-4', 'rl-reader-4-password');
  const none = await reader.read('GetListLoad', { type: 'Server', ids: [local.id] });
  assert.deepEqual(none.items, {});
  assert.equal(none.total.servers, 0);
  assert.equal(none.total.cores, 0);
});
